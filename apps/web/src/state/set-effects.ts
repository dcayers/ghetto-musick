/**
 * The effect clips of the open set — ADR-0015, ADR-0016.
 *
 * A store of its own beside the workspace's, following it: the clips are
 * edited at the rate of a drag, and nothing that draws the graph should
 * render for that. It shares the workspace's one undo, its announcer and its
 * idea of what is selected, and hands Play the clips each time they change.
 *
 * ## Saving
 *
 * An edit is applied here at once and the server is told afterwards. Rather
 * than a request per edit, `save` compares a clip as it is here with the row
 * the server last confirmed and sends the difference, one request at a time
 * per clip, until the two agree. A clip moved ten times while a request was
 * open is one more request and not ten, and an add undone before the server
 * answered is followed by the delete it now needs. When the server refuses,
 * the clip goes back to the confirmed row.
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

import { ApiError } from "../lib/api.js";
import {
  createSetEffect,
  deleteSetEffect,
  listSetEffects,
  updateSetEffect,
  type EffectKind,
  type EffectPatch,
  type SetEffect,
} from "../lib/set-effects-api.js";
import { EFFECT_LABEL } from "../lib/set-effects.js";
import { setSetEffects } from "./playback.js";
import {
  connectEffectHistory,
  forgetHistoryEntry,
  isTempId,
  recordEffectEdit,
  trackSetWrite,
  useWorkspace,
  type EditKind,
  type EffectOp,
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
  /** At most one, and never at the same time as a track or a transition. */
  selectedEffectId: string | null;
  selectEffect: (effectId: string | null) => void;
  /** Adds a clip. Returns its id, or null when it could not (and has said why). */
  create: (effect: NewEffect) => string | null;
  /** Changes a clip. False when that would change nothing. */
  update: (effectId: string, patch: EffectPatch) => boolean;
  remove: (effectId: string) => void;
  tryOut: (effect: SetEffect | null) => void;
}

/* ---------------------------------------------------------------- rows -- */

/** Each clip as the server last confirmed it, by this store's id. */
const rows = new Map<string, SetEffect>();

/**
 * Clips whose song is not in the set just now.
 *
 * Removing a song deletes its effects on the server. They are kept here: the
 * server may refuse the removal, and the DJ may undo it, and either way they
 * go back on. A song put back by an undo is a new set item, which is what
 * `restore` is told about.
 */
let away: readonly SetEffect[] = [];

/** What a set item is called now, for one that an undo re-created. */
const renamedItems = new Map<string, string>();

function itemNow(itemId: string): string {
  const next = renamedItems.get(itemId);
  return next === undefined ? itemId : itemNow(next);
}

/** The order clips were first seen in, which is the order they are stacked in. */
const seen = new Map<string, number>();

function orderOf(effectId: string): number {
  const order = seen.get(effectId) ?? seen.size;
  seen.set(effectId, order);
  return order;
}

const everyEffect = (): readonly SetEffect[] => [...useSetEffects.getState().effects, ...away];

const find = (effectId: string): SetEffect | null =>
  everyEffect().find((effect) => effect.id === effectId) ?? null;

const isAway = (effectId: string): boolean => away.some((effect) => effect.id === effectId);

/** Publishes the clips, with those whose song is not in the set put aside. */
function publish(effects: readonly SetEffect[]): void {
  const inSet = new Set(useWorkspace.getState().set.items.map((item) => item.id));
  const next = effects
    .filter((effect) => inSet.has(effect.setItemId))
    .sort((a, b) => orderOf(a.id) - orderOf(b.id));
  away = effects.filter((effect) => !inSet.has(effect.setItemId));

  useSetEffects.setState((state) => {
    const isSame =
      next.length === state.effects.length &&
      next.every((effect, index) => effect === state.effects[index]);
    const isSelectedGone =
      state.selectedEffectId !== null &&
      !next.some((effect) => effect.id === state.selectedEffectId);
    return {
      ...(isSame ? {} : { effects: next }),
      ...(isSelectedGone ? { selectedEffectId: null } : {}),
    };
  });
}

/** Puts a clip as it should be, or takes it away. */
function put(effectId: string, effect: SetEffect | null): void {
  const others = everyEffect().filter((other) => other.id !== effectId);
  publish(effect === null ? others : [...others, effect]);
}

/** The fields an edit can change that are not what they were; null when none is. */
function difference(from: SetEffect, to: SetEffect): EffectPatch | null {
  const patch: EffectPatch = {
    ...(from.setItemId === to.setItemId ? {} : { setItemId: to.setItemId }),
    ...(from.startSeconds === to.startSeconds ? {} : { startSeconds: to.startSeconds }),
    ...(from.durationSeconds === to.durationSeconds
      ? {}
      : { durationSeconds: to.durationSeconds }),
    ...(sameParams(from.params, to.params) ? {} : { params: to.params }),
  };
  return Object.keys(patch).length === 0 ? null : patch;
}

/** Settings are flat objects of numbers and one word. */
function sameParams(a: SetEffect["params"], b: SetEffect["params"]): boolean {
  if (a === b) return true;
  const other = b as Record<string, unknown>;
  return Object.entries(a).every(([key, value]) => other[key] === value);
}

/* -------------------------------------------------------------- saving -- */

interface SaveOutcome {
  /**
   * False when the clip was changed again before this was done. The later
   * change took over, and how it went is for its own caller to report.
   */
  readonly isLatest: boolean;
  /** What the server said when it refused, or null when it agreed. */
  readonly refusal: unknown;
}

/** The save in progress for each clip. Resolves to why it was refused, or null. */
const saving = new Map<string, Promise<unknown>>();

/** How many times each clip has been asked to be saved. */
const asked = new Map<string, number>();

/** The undo entries the server has not agreed to yet, by clip. */
const unsettled = new Map<string, Set<number>>();
/** The newest entry it has agreed to. A later edit may be folded into it. */
const settled = new Map<string, number>();

/** Brings the server to where a clip is here. Resolves once it is, or has refused. */
async function save(effectId: string): Promise<SaveOutcome> {
  const turn = (asked.get(effectId) ?? 0) + 1;
  asked.set(effectId, turn);
  let running = saving.get(effectId);
  if (running === undefined) {
    const { setId } = useSetEffects.getState();
    if (setId === null) return { isLatest: true, refusal: null };
    useWorkspace.setState({ saveState: "saving" });
    running = sync(setId, effectId);
    saving.set(effectId, running);
    void running.then(() => {
      if (saving.get(effectId) === running) saving.delete(effectId);
      if (saving.size > 0) return;
      useWorkspace.setState((state) => (state.saveState === "saving" ? { saveState: "saved" } : {}));
    });
  }
  const refusal = await running;
  // One more look: a change made in the moment between the last comparison
  // and this one finished with nobody left to send it.
  if (refusal === null && isUnsaved(effectId)) return save(effectId);
  return { isLatest: asked.get(effectId) === turn, refusal };
}

function isUnsaved(effectId: string): boolean {
  if (isAway(effectId) || useSetEffects.getState().setId === null) return false;
  const here = find(effectId);
  const row = rows.get(effectId);
  if (here === null || row === undefined) return (here === null) !== (row === undefined);
  return difference(row, here) !== null;
}

async function sync(setId: string, effectId: string): Promise<unknown> {
  const isOpen = () => useSetEffects.getState().setId === setId;
  while (isOpen() && isUnsaved(effectId)) {
    const wanted = find(effectId);
    const row = rows.get(effectId);
    try {
      if (wanted === null) {
        await deleteSetEffect(setId, row!.id);
        if (isOpen()) rows.delete(effectId);
        continue;
      }
      const answer =
        row === undefined
          ? await createSetEffect(setId, wanted)
          : await updateSetEffect(setId, row.id, difference(row, wanted)!);
      if (!isOpen()) return null;
      rows.set(effectId, answer);
      // The answer is what was stored, times rounded. Unless the clip has
      // been changed again since, in which case that is the newer claim.
      if (find(effectId) === wanted) put(effectId, { ...answer, id: effectId });
    } catch (error) {
      if (!isOpen()) return null;
      const isGone = error instanceof ApiError && error.status === 404;
      if (isGone && row !== undefined) rows.delete(effectId);
      // Already deleted is what was being asked for.
      if (isGone && wanted === null) continue;
      // Its song has been taken out of the set, and the row went with it. It
      // is kept for the undo, and there is nothing to tell anyone.
      if (isAway(effectId)) return null;
      // Changed again since: that one gets a try of its own.
      if (find(effectId) !== wanted) continue;
      const kept = rows.get(effectId);
      put(effectId, kept === undefined ? null : { ...kept, id: effectId });
      return error ?? new Error("The server refused the change.");
    }
  }
  return null;
}

/** Saves an edit the DJ made here, and takes it back out loud if it is refused. */
function persist(effectId: string, entryId: number | null, attempt: string): void {
  if (useWorkspace.getState().source !== "live") {
    useWorkspace.setState({ saveState: "unsaved" });
    return;
  }
  if (entryId !== null && settled.get(effectId) !== entryId) {
    unsettled.set(effectId, (unsettled.get(effectId) ?? new Set()).add(entryId));
  }
  trackSetWrite(
    save(effectId).then(({ isLatest, refusal }) => {
      if (!isLatest) return;
      const entries = unsettled.get(effectId);
      if (refusal === null) {
        for (const entry of entries ?? []) settled.set(effectId, entry);
        unsettled.delete(effectId);
        return;
      }
      // An entry for an edit the server refused would offer to undo something
      // that never happened.
      for (const entry of entries ?? []) forgetHistoryEntry(entry);
      unsettled.delete(effectId);
      const isGone = refusal instanceof ApiError && refusal.status === 404;
      const reason = isGone
        ? " It is no longer in the set — it may have been removed in another window."
        : refusal instanceof Error && refusal.message
          ? ` ${refusal.message.replace(/\.$/, "")}.`
          : "";
      useWorkspace.getState().announceFailure(`Could not ${attempt}.${reason}`);
    }),
  );
}

/* ------------------------------------------------------------- loading -- */

/** Starts over for a set, or for none. */
function open(setId: string | null): void {
  rows.clear();
  away = [];
  renamedItems.clear();
  seen.clear();
  saving.clear();
  asked.clear();
  unsettled.clear();
  settled.clear();
  useSetEffects.setState({
    setId,
    status: setId === null ? "ready" : "loading",
    effects: [],
    trial: null,
    selectedEffectId: null,
  });
  if (setId !== null) void load(setId);
}

async function load(setId: string): Promise<void> {
  const isOpen = () => useSetEffects.getState().setId === setId;
  try {
    const items = await listSetEffects(setId);
    if (!isOpen()) return;
    const byAge = [...items].sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    );
    for (const effect of byAge) {
      rows.set(effect.id, effect);
      orderOf(effect.id);
    }
    useSetEffects.setState({ status: "ready" });
    publish(byAge);
  } catch (error) {
    if (!isOpen()) return;
    useSetEffects.setState({ status: "failed" });
    const reason = error instanceof Error && error.message ? ` ${error.message}` : "";
    useWorkspace.getState().announceFailure(`Could not load this set's effects.${reason}`);
  }
}

/* --------------------------------------------------------------- store -- */

let newSeq = 0;

function titleOn(setItemId: string): string {
  const { set, tracks } = useWorkspace.getState();
  const trackId = set.items.find((item) => item.id === setItemId)?.trackId;
  return tracks.find((track) => track.id === trackId)?.title ?? "that track";
}

/** "echo", mid-sentence; EQ is an abbreviation and stays as it is. */
const inWords = (kind: EffectKind): string =>
  kind === "eq" ? EFFECT_LABEL.eq : EFFECT_LABEL[kind].toLowerCase();

export const useSetEffects = create<SetEffectsState>((set, get) => ({
  setId: null,
  status: "ready",
  effects: [],
  trial: null,
  selectedEffectId: null,

  selectEffect: (effectId) => {
    if (effectId !== null) useWorkspace.getState().clearSelection();
    set({ selectedEffectId: effectId });
  },

  create: (input) => {
    const { source, set: open, announceFailure } = useWorkspace.getState();
    const { setId, status } = get();
    if (!open.items.some((item) => item.id === input.setItemId)) return null;
    const title = titleOn(input.setItemId);
    if (source === "live") {
      // Its row would have to name a set item the server has not made yet.
      if (setId === null || isTempId(input.setItemId)) {
        announceFailure(`${title} is still being added to the set — try again in a moment.`);
        return null;
      }
      // An effect added before the list arrived could be on it too.
      if (status !== "ready") {
        if (status === "failed") {
          set({ status: "loading" });
          void load(setId);
        }
        announceFailure("This set's effects are still loading — try again in a moment.");
        return null;
      }
    }

    newSeq += 1;
    const now = new Date().toISOString();
    const effect: SetEffect = {
      ...input,
      id: `new-effect-${newSeq}`,
      setId: setId ?? open.id,
      createdAt: now,
      updatedAt: now,
    };
    put(effect.id, effect);
    const entryId = recordEffectEdit("add-effect", `Add ${EFFECT_LABEL[effect.kind]} to ${title}`, {
      op: "changeEffect",
      effectId: effect.id,
      from: null,
      to: effect,
    });
    persist(effect.id, entryId, `add the ${inWords(effect.kind)} to ${title}`);
    return effect.id;
  },

  update: (effectId, patch) => {
    const from = get().effects.find((effect) => effect.id === effectId);
    if (from === undefined) return false;
    // The settings given are the clip's own kind's: the controls that make
    // them are drawn from its kind.
    const to = { ...from, ...patch } as SetEffect;
    const changed = difference(from, to);
    if (changed === null) return false;

    const { kind, verb } = editOf(changed);
    const title = titleOn(to.setItemId);
    const label = EFFECT_LABEL[from.kind];
    put(effectId, to);
    const entryId = recordEffectEdit(
      kind,
      `${verb} ${label} ${changed.setItemId === undefined ? "on" : "to"} ${title}`,
      { op: "changeEffect", effectId, from, to },
    );
    persist(effectId, entryId, `${verb.toLowerCase()} the ${inWords(from.kind)} on ${title}`);
    return true;
  },

  remove: (effectId) => {
    const from = get().effects.find((effect) => effect.id === effectId);
    if (from === undefined) return;
    const title = titleOn(from.setItemId);
    put(effectId, null);
    const entryId = recordEffectEdit(
      "remove-effect",
      `Remove ${EFFECT_LABEL[from.kind]} from ${title}`,
      { op: "changeEffect", effectId, from, to: null },
    );
    persist(effectId, entryId, `remove the ${inWords(from.kind)} from ${title}`);
  },

  tryOut: (effect) => {
    if (get().trial !== effect) set({ trial: effect });
  },
}));

/** What an edit is called. A clip cut to fit a shorter song was still moved. */
function editOf(changed: EffectPatch): { kind: EditKind; verb: string } {
  if (changed.params !== undefined) return { kind: "adjust-effect", verb: "Change" };
  if (changed.setItemId === undefined && changed.durationSeconds !== undefined) {
    return { kind: "stretch-effect", verb: "Stretch" };
  }
  return { kind: "move-effect", verb: "Move" };
}

/** The effects with the one being tried out in its place among them. */
export function withTrial(
  effects: readonly SetEffect[],
  trial: SetEffect | null,
): readonly SetEffect[] {
  if (trial === null) return effects;
  return effects.some((effect) => effect.id === trial.id)
    ? effects.map((effect) => (effect.id === trial.id ? trial : effect))
    : [...effects, trial];
}

/* ------------------------------------------------------------- history -- */

const onItemNow = (effect: SetEffect): SetEffect => {
  const setItemId = itemNow(effect.setItemId);
  return setItemId === effect.setItemId ? effect : { ...effect, setItemId };
};

connectEffectHistory({
  show: ({ effectId, to }: EffectOp) => put(effectId, to === null ? null : onItemNow(to)),

  send: async ({ effectId }) => {
    const { isLatest, refusal } = await save(effectId);
    if (!isLatest) return;
    if (refusal !== null) throw refusal;
    unsettled.delete(effectId);
  },

  restore: async (previousId, itemId) => {
    renamedItems.set(previousId, itemId);
    const back = away.filter((effect) => effect.setItemId === previousId);
    if (back.length === 0) return null;
    // Their rows went with the song, so each is made again.
    for (const effect of back) rows.delete(effect.id);
    publish(everyEffect().map(onItemNow));

    let lost = 0;
    // One after another, so they are as old as each other in the same order
    // and stack the same way after a reload.
    for (const effect of back) if ((await save(effect.id)).refusal !== null) lost += 1;
    if (lost === 0) return null;
    return `Put ${titleOn(itemId)} back, but could not restore ${
      lost === back.length ? (lost === 1 ? "its effect" : "its effects") : `${lost} of its effects`
    }.`;
  },
});

/* ------------------------------------------------------------ following -- */

useSetEffects.subscribe((state, previous) => {
  if (state.effects === previous.effects && state.trial === previous.trial) return;
  setSetEffects(withTrial(state.effects, state.trial));
});

const liveSetId = ({ source, setId }: { source: string; setId: string | null }) =>
  source === "live" ? setId : null;

useWorkspace.subscribe((state, previous) => {
  if (state.setId !== previous.setId || state.source !== previous.source) {
    open(liveSetId(state));
  } else if (state.set.items !== previous.set.items) {
    const returning = away;
    publish(everyEffect());
    // The server refused to remove their song. An edit made just before the
    // removal may still have to be sent.
    for (const effect of returning) if (!isAway(effect.id)) void save(effect.id);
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
    useSetEffects.setState({ selectedEffectId: null });
  }
});

open(liveSetId(useWorkspace.getState()));
