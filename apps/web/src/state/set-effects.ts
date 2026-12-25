/**
 * The effect clips of the open set — ADR-0015, ADR-0016.
 *
 * A store of its own beside the workspace's, following it: the clips are
 * edited at the rate of a drag, and nothing that draws the graph should
 * render for that. It shares the workspace's one undo, its announcer and its
 * idea of what is selected, and hands Play the clips each time they change.
 *
 * An edit is one to the set like any other (`editSet`): it is shown here at once,
 * and `state/set-saving.ts` tells the server.
 *
 * ## Ids
 *
 * `id` is this store's name for a clip and stays the same for as long as the
 * page is open. A clip read from the server goes by its row's id; one made
 * here gets an id of its own and keeps it, though its row has another. The
 * selection, the undo stack and a drag in progress can all hold an id without
 * being told when the server answers, or that an undo has made a new row.
 */

import { create } from "zustand";

import {
  listSetEffects,
  type EffectKind,
  type EffectPatch,
  type SetEffect,
} from "../lib/set-effects-api.js";
import { EFFECT_LABEL } from "../lib/set-effects.js";
import { setSetEffects } from "./playback.js";
import { difference, effectChange, newEffectId } from "./set-change.js";
import { connectEffects, effectsAreRead } from "./set-saving.js";
import {
  announceOnce,
  editSet,
  idNow,
  inTime,
  useWorkspace,
  type EditKind,
  type RowChange,
} from "./workspace.js";

/** A clip that does not exist yet: all of it but what is given to it here. */
export type NewEffect<E = SetEffect> = E extends SetEffect
  ? Omit<E, "id" | "setId" | "createdAt" | "updatedAt">
  : never;

export type EffectsStatus =
  /** Being read. Nothing can be added until it has been: see `create`. */
  | "loading"
  | "ready"
  | "failed";

interface SetEffectsState {
  /** The set the effects are of, or null for the demo and with no set open. */
  setId: string | null;
  status: EffectsStatus;
  /** Every effect on a song in the set, oldest first. */
  effects: readonly SetEffect[];
  /**
   * A clip as it would be, while it is dragged or one of its sliders is held:
   * drawn and heard in place of the one with its id, or beside them all when
   * it has an id of its own. Nothing is saved until the edit is made.
   */
  trial: SetEffect | null;
  /** The rest of a group, while they are carried along with `trial`. */
  trialOthers: readonly SetEffect[];
  /**
   * The effects that are selected, never at the same time as a track or a
   * transition. In the order they were picked in.
   */
  selectedEffectIds: readonly string[];
  /**
   * The one of them that was picked last, which is what a thing that is about
   * one effect goes by: Play from here, the length of a stretch.
   */
  selectedEffectId: string | null;
  /** Selects one effect and lets go of the rest, or of all of them. */
  selectEffect: (effectId: string | null) => void;
  /** Selects those of these that there are. The last, or `primary`, is the one picked last. */
  selectEffects: (effectIds: readonly string[], primary?: string) => void;
  /** Adds an effect to the selection, or takes it out again. */
  toggleEffect: (effectId: string) => void;
  /** Adds a clip. Returns its id, or null when it could not (and has said why). */
  create: (effect: NewEffect) => string | null;
  /** The same for several, as one edit. None are added when it could not. */
  createAll: (effects: readonly NewEffect[], verb?: AddVerb) => readonly string[];
  /** Changes a clip. False when that would change nothing. */
  update: (effectId: string, patch: EffectPatch) => boolean;
  /** The same for several, as one edit. */
  updateAll: (changes: readonly EffectChange[]) => boolean;
  remove: (effectId: string) => void;
  /** The same for several, as one edit. */
  removeAll: (effectIds: readonly string[], verb?: "Remove" | "Cut") => void;
  tryOut: (effect: SetEffect | null, others?: readonly SetEffect[]) => void;
}

/** How clips come to be added, as the step back is called. */
export type AddVerb = "Add" | "Copy" | "Duplicate" | "Paste";

export interface EffectChange {
  readonly effectId: string;
  readonly patch: EffectPatch;
}

const NONE: readonly never[] = [];

/* ---------------------------------------------------------------- rows -- */

/** The order clips were first seen in, which is the order they are stacked in. */
const seen = new Map<string, number>();

function orderOf(effectId: string): number {
  const order = seen.get(effectId) ?? seen.size;
  seen.set(effectId, order);
  return order;
}

/** Puts these on screen. One that says what it said already stays the object that it was. */
function show(effects: readonly SetEffect[]): void {
  // Several can be new at once, and a sort compares them in an order of its own.
  for (const { id } of effects) orderOf(id);
  useSetEffects.setState((state) => {
    const shown = new Map(state.effects.map((effect) => [effect.id, effect]));
    const next = effects
      .map((effect) => {
        const here = shown.get(effect.id);
        return here !== undefined && difference(here, effect) === null ? here : effect;
      })
      .sort((a, b) => orderOf(a.id) - orderOf(b.id));
    const isSame =
      next.length === state.effects.length &&
      next.every((effect, index) => effect === state.effects[index]);
    const isHere = (id: string) => next.some((effect) => effect.id === id);
    return {
      ...(isSame ? {} : { effects: next }),
      ...(state.selectedEffectIds.every(isHere)
        ? {}
        : selectionOf(state.selectedEffectIds.filter(isHere), state.selectedEffectId)),
    };
  });
}

/** These as the selection, with one of them the primary: the last, unless it is given. */
function selectionOf(
  effectIds: readonly string[],
  primary: string | null = null,
): Pick<SetEffectsState, "selectedEffectId" | "selectedEffectIds"> {
  const isIn = primary !== null && effectIds.includes(primary);
  return {
    selectedEffectIds: effectIds,
    selectedEffectId: isIn ? primary : (effectIds.at(-1) ?? null),
  };
}

/* ------------------------------------------------------------- loading -- */

/** Starts over for a set, or for none. */
function open(setId: string | null): void {
  seen.clear();
  useSetEffects.setState({
    setId,
    status: setId === null ? "ready" : "loading",
    effects: [],
    trial: null,
    trialOthers: NONE,
    ...selectionOf(NONE),
  });
  if (setId !== null) load(setId);
}

/** The read in progress, or the last one. Resolves to what went wrong, or null. */
let reading: Promise<unknown> = Promise.resolve(null);

/** Reads a set's effects. `isQuiet` leaves saying that it failed to the caller. */
function load(setId: string, isQuiet = false): void {
  useSetEffects.setState({ status: "loading" });
  reading = read(setId, isQuiet);
}

async function read(setId: string, isQuiet: boolean): Promise<unknown> {
  const isOpen = () => useSetEffects.getState().setId === setId;
  try {
    const items = await inTime(() => listSetEffects(setId));
    if (!isOpen()) return null;
    useSetEffects.setState({ status: "ready" });
    announceOnce("load this set's effects", null);
    // In the order they were made, which is the one they are stacked in.
    effectsAreRead(
      [...items].sort(
        (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
      ),
    );
    return null;
  } catch (error) {
    if (!isOpen()) return null;
    useSetEffects.setState({ status: "failed" });
    if (!isQuiet) {
      const reason = error instanceof Error && error.message ? ` ${error.message}` : "";
      const text = `Could not load this set's effects.${reason}`;
      announceOnce("load this set's effects", text);
    }
    return error;
  }
}

/* --------------------------------------------------------------- store -- */

function titleOn(setItemId: string): string {
  const { tracks, set } = useWorkspace.getState();
  const { trackId } = set.items.find(({ id }) => id === idNow(setItemId)) ?? {};
  return tracks.find((track) => track.id === trackId)?.title ?? "that track";
}

/** "echo", mid-sentence; EQ is an abbreviation and stays as it is. */
const inWords = (kind: EffectKind): string =>
  kind === "eq" ? EFFECT_LABEL.eq : EFFECT_LABEL[kind].toLowerCase();

/** "Echo", or "3 effects". */
export const effectsText = (effects: readonly SetEffect[]): string =>
  effects.length === 1 ? EFFECT_LABEL[effects[0]!.kind] : `${effects.length} effects`;

/** The same mid-sentence: "the echo", or "3 effects". */
const theEffects = (effects: readonly SetEffect[]): string =>
  effects.length === 1 ? `the ${inWords(effects[0]!.kind)}` : effectsText(effects);

/** The song all of these are on, or null when they are on several. */
function songOf(effects: readonly SetEffect[]): string | null {
  const [first, ...others] = effects;
  if (first === undefined) return null;
  return others.every((effect) => effect.setItemId === first.setItemId)
    ? titleOn(first.setItemId)
    : null;
}

/** " on Opus", with the word given, or nothing for effects on several songs. */
function songText(word: string, effects: readonly SetEffect[]): string {
  const title = songOf(effects);
  return title === null ? "" : ` ${word} ${title}`;
}

export const useSetEffects = create<SetEffectsState>((set, get) => ({
  setId: null,
  status: "ready",
  effects: [],
  trial: null,
  trialOthers: NONE,
  selectedEffectIds: NONE,
  selectedEffectId: null,

  selectEffect: (effectId) => get().selectEffects(effectId === null ? NONE : [effectId]),

  selectEffects: (effectIds, primary) => {
    // They can have been undone while a box was drawn around them.
    const here = new Set(get().effects.map((effect) => effect.id));
    const ids = [...new Set(effectIds)].filter((id) => here.has(id));
    if (ids.length > 0) useWorkspace.getState().clearSelection();
    set(selectionOf(ids, primary));
  },

  toggleEffect: (effectId) => {
    const { selectedEffectIds, selectEffects } = get();
    const others = selectedEffectIds.filter((id) => id !== effectId);
    selectEffects(others.length < selectedEffectIds.length ? others : [...others, effectId]);
  },

  create: (given) => get().createAll([given])[0] ?? null,

  createAll: (given, verb = "Add") => {
    const { source, set: open, announceFailure } = useWorkspace.getState();
    const { setId, status } = get();
    // A song may have been named by the server since its id was taken from the
    // screen. The same goes for a move to it.
    const wanted = given
      .map((effect) => ({ ...effect, setItemId: idNow(effect.setItemId) }))
      .filter(({ setItemId }) => open.items.some((item) => item.id === setItemId));
    if (wanted.length === 0) return NONE;
    if (source === "live") {
      if (setId === null) return NONE;
      // An effect added before the list arrived could be on it too.
      if (status !== "ready") {
        if (status === "failed") load(setId);
        announceFailure("This set's effects are still loading — try again in a moment.");
        return NONE;
      }
    }

    const now = new Date().toISOString();
    const effects = wanted.map(
      (input): SetEffect => ({
        ...input,
        id: newEffectId(),
        setId: setId ?? open.id,
        createdAt: now,
        updatedAt: now,
      }),
    );
    const word = verb === "Add" ? "to" : "on";
    commit({
      kind: "add-effect",
      label: `${verb} ${effectsText(effects)}${songText(word, effects)}`,
      effects: effects.map((effect) => effectChange(effect.id, null, effect)),
      attempt: `${verb.toLowerCase()} ${theEffects(effects)}${songText(word, effects)}`,
      outcome: "none of them was added",
    });
    return effects.map((effect) => effect.id);
  },

  update: (effectId, patch) => get().updateAll([{ effectId, patch }]),

  updateAll: (changes) => {
    const { items } = useWorkspace.getState().set;
    const made = changes.flatMap(({ effectId, patch }) => {
      const from = get().effects.find(({ id }) => id === effectId);
      if (from === undefined) return [];
      const setItemId = idNow(patch.setItemId ?? from.setItemId);
      // The settings given are the clip's own kind's: the controls that make
      // them are drawn from its kind.
      const to = { ...from, ...patch, setItemId } as SetEffect;
      const changed = difference(from, to);
      return changed === null || !items.some(({ id }) => id === setItemId)
        ? []
        : [{ from, to, changed }];
    });
    if (made.length === 0) return false;

    const effects = made.map(({ to }) => to);
    const changed = made.map((one) => one.changed);
    const { kind, verb } = editOf(changed);
    const isToAnother = changed.some((patch) => patch.setItemId !== undefined);
    commit({
      kind,
      label: `${verb} ${effectsText(effects)}${songText(isToAnother ? "to" : "on", effects)}`,
      effects: made.map(({ from, to }) => effectChange(from.id, from, to)),
      attempt: `${verb.toLowerCase()} ${theEffects(effects)}${songText("on", effects)}`,
      outcome: "all of them are back where they were",
    });
    return true;
  },

  remove: (effectId) => get().removeAll([effectId]),

  removeAll: (effectIds, verb = "Remove") => {
    const effects = get().effects.filter(({ id }) => effectIds.includes(id));
    if (effects.length === 0) return;
    commit({
      kind: "remove-effect",
      label: `${verb} ${effectsText(effects)}${songText("from", effects)}`,
      effects: effects.map((from) => effectChange(from.id, from, null)),
      attempt: `${verb.toLowerCase()} ${theEffects(effects)}${songText("from", effects)}`,
      outcome: "all of them are back",
    });
  },

  tryOut: (effect, others = NONE) => {
    const { trial, trialOthers } = get();
    if (trial === effect && trialOthers === others) return;
    set({ trial: effect, trialOthers: effect === null ? NONE : others });
  },
}));

/** Makes an edit to some clips. `outcome` is what is so when they are not saved. */
function commit({
  kind,
  label,
  effects,
  attempt,
  outcome,
}: {
  readonly kind: EditKind;
  readonly label: string;
  readonly effects: readonly RowChange<SetEffect>[];
  readonly attempt: string;
  readonly outcome: string;
}): void {
  const instead = effects.length === 1 ? null : outcome;
  editSet({ kind, label, effects, words: { attempt, instead } });
}

/** What an edit is called. A clip cut to fit a shorter song was still moved. */
function editOf(changed: readonly EffectPatch[]): { kind: EditKind; verb: string } {
  if (changed.some(({ params }) => params !== undefined)) {
    return { kind: "adjust-effect", verb: "Change" };
  }
  const isStretch = ({ setItemId, durationSeconds }: EffectPatch) =>
    setItemId === undefined && durationSeconds !== undefined;
  // Only one is stretched at a time. A group with one cut to fit was moved.
  return changed.length === 1 && changed.every(isStretch)
    ? { kind: "stretch-effect", verb: "Stretch" }
    : { kind: "move-effect", verb: "Move" };
}

/** The effects with those being tried out in their places among them. */
export function withTrial({
  effects,
  trial,
  trialOthers,
}: Pick<SetEffectsState, "effects" | "trial" | "trialOthers">): readonly SetEffect[] {
  if (trial === null) return effects;
  const tried = new Map([trial, ...trialOthers].map((effect) => [effect.id, effect]));
  const shown = effects.map((effect) => {
    const instead = tried.get(effect.id);
    tried.delete(effect.id);
    return instead ?? effect;
  });
  return [...shown, ...tried.values()];
}

connectEffects({
  shown: () => useSetEffects.getState().effects,
  show,
  areKnown: () => useSetEffects.getState().status === "ready",
  learn: async () => {
    const status = () => useSetEffects.getState().status;
    if (status() === "loading") await reading;
    const { setId } = useSetEffects.getState();
    if (status() === "failed" && setId !== null) {
      // Whoever asked says what comes of it when this fails as well.
      load(setId, true);
    }
    return reading;
  },
});

/* ------------------------------------------------------------ following -- */

useSetEffects.subscribe((state, previous) => {
  if (
    state.effects === previous.effects &&
    state.trial === previous.trial &&
    state.trialOthers === previous.trialOthers
  ) {
    return;
  }
  setSetEffects(withTrial(state));
});

const liveSetId = ({ source, setId }: { source: string; setId: string | null }) =>
  source === "live" ? setId : null;

useWorkspace.subscribe((state, previous) => {
  if (state.setId !== previous.setId || state.source !== previous.source) {
    open(liveSetId(state));
  }

  const picked =
    (state.selectedTrackId !== null && state.selectedTrackId !== previous.selectedTrackId) ||
    (state.selectedTransitionId !== null &&
      state.selectedTransitionId !== previous.selectedTransitionId);
  // A press on the empty canvas lets go of whatever was selected, and with
  // nothing in it to let go of all that changes is this list.
  const cleared =
    state.multiSelectedTrackIds !== previous.multiSelectedTrackIds &&
    state.multiSelectedTrackIds.length === 0;
  if ((picked || cleared) && useSetEffects.getState().selectedEffectId !== null) {
    useSetEffects.setState(selectionOf(NONE));
  }
});

open(liveSetId(useWorkspace.getState()));
