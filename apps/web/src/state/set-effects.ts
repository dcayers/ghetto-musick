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
 * than a request per edit, `saveClip` compares a clip as it is here with the row
 * the server last confirmed and sends the difference, one request at a time
 * per clip, until the two agree. A clip moved ten times while a request was
 * open is one more request and not ten, and an add undone before the server
 * answered is followed by the delete it now needs. When the server refuses,
 * the clip goes back to the confirmed row.
 *
 * A clip on a song that is still being added waits for the song to have a row.
 * One whose song is taken out loses its own row with it. Undo gives it a new
 * one, and whatever the server still says about the old one is not acted on.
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
  answered,
  connectEffectHistory,
  forgetHistoryEntry,
  idNow,
  inTime,
  isTempId,
  itemOnServer,
  openOrderWrite,
  recordEffectEdit,
  rowIdOf,
  settleSaveState,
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

const isInSet = (setItemId: string): boolean =>
  useWorkspace.getState().set.items.some((item) => item.id === setItemId);

const isAway = (effectId: string): boolean => away.some((effect) => effect.id === effectId);

const onItem = (effect: SetEffect, setItemId: string): SetEffect =>
  setItemId === effect.setItemId ? effect : { ...effect, setItemId };

/** A clip, on the row its song has now. */
const onItemNow = (effect: SetEffect): SetEffect => onItem(effect, idNow(effect.setItemId));

/** Publishes the clips, with those whose song is not in the set put aside. */
function publish(all: readonly SetEffect[]): void {
  // A clip laid on a song that was still being added follows it to its row.
  // One whose song was taken out does not: `restore` has to make it again.
  const effects = all.map((effect) => onItem(effect, rowIdOf(effect.setItemId)));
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

/** The save in progress for a clip. */
interface Save {
  /** Resolves to why it was refused, or null. */
  running: Promise<unknown>;
  /**
   * The row it was saving went when its song was taken out of the set, and the
   * clip has been given a new one. Whatever the server still answers is about
   * the old row, so it is not acted on.
   */
  isOvertaken: boolean;
  /** The song it is asking for a new row on, while that request is open. */
  makingOn: string | null;
}

const saving = new Map<string, Save>();

/** How many times each clip has been asked to be saved. */
const asked = new Map<string, number>();

/** The undo entries the server has not agreed to yet, by clip. */
const unsettled = new Map<string, Set<number>>();
/** The newest entry it has agreed to. A later edit may be folded into it. */
const settled = new Map<string, number>();

/** Brings the server to where a clip is here. Resolves once it is, or has refused. */
async function saveClip(effectId: string): Promise<SaveOutcome> {
  const turn = (asked.get(effectId) ?? 0) + 1;
  asked.set(effectId, turn);
  let save = saving.get(effectId);
  if (save === undefined) {
    const { setId } = useSetEffects.getState();
    if (setId === null) return { isLatest: true, refusal: null };
    useWorkspace.setState({ saveState: "saving" });
    const started: Save = {
      running: Promise.resolve(null),
      isOvertaken: false,
      makingOn: null,
    };
    saving.set(effectId, started);
    started.running = sync(setId, effectId, started).finally(() => {
      if (saving.get(effectId) === started) saving.delete(effectId);
      settleSaveState();
    });
    save = started;
  }
  const refusal = await save.running;
  if (save.isOvertaken) return { isLatest: false, refusal: null };
  // One more look: a change made in the moment between the last comparison
  // and this one finished with nobody left to send it.
  if (refusal === null && isUnsaved(effectId)) return saveClip(effectId);
  return { isLatest: asked.get(effectId) === turn, refusal };
}

/** The clip there should be a row for: none while its song is out of the set. */
const wantedRow = (effectId: string): SetEffect | null =>
  isAway(effectId) ? null : find(effectId);

function isUnsaved(effectId: string): boolean {
  if (useSetEffects.getState().setId === null) return false;
  const here = wantedRow(effectId);
  const row = rows.get(effectId);
  // Its row goes with its song, and there is nothing to send. Unless it was
  // moved to that song a moment before, and its row is still on another.
  if (isAway(effectId) && row?.setItemId === find(effectId)?.setItemId) return false;
  if (here === null || row === undefined) return (here === null) !== (row === undefined);
  return difference(row, here) !== null;
}

async function sync(setId: string, effectId: string, self: Save): Promise<unknown> {
  const isOpen = () => useSetEffects.getState().setId === setId && !self.isOvertaken;
  while (isOpen() && isUnsaved(effectId)) {
    const wanted = wantedRow(effectId);
    const row = rows.get(effectId);
    // Its row has to name a set item, and the server is still making this one.
    if (wanted !== null && isTempId(wanted.setItemId)) {
      const itemId = await itemOnServer(wanted.setItemId);
      // Never added, which has been said, and `takeBack` has put the clip back
      // where it was. One it knew of no edit to is still on that song, however
      // it has been changed since. It must not be taken for one that went out
      // of the set with its song: that would delete the row it has on another.
      const isLeftOver = itemId === null && find(effectId)?.setItemId === wanted.setItemId;
      if (isLeftOver && isOpen()) backToRow(effectId);
      continue;
    }
    // It went with a song it had been moved to a moment before, and has a row
    // on the one it came from. The server may yet refuse to take that song out.
    const removal = isAway(effectId) ? openOrderWrite() : null;
    if (removal !== null) {
      await removal;
      continue;
    }
    const sent = [...(unsettled.get(effectId) ?? [])];
    try {
      if (wanted === null) {
        await answered(() => deleteSetEffect(setId, row!.id), "set");
        if (isOpen()) rows.delete(effectId);
        if (isOpen()) settle(effectId, sent);
        continue;
      }
      self.makingOn = row === undefined ? wanted.setItemId : null;
      const answer =
        row === undefined
          ? await answered(() => createSetEffect(setId, wanted), "set")
          : await answered(() => updateSetEffect(setId, row.id, difference(row, wanted)!), "set");
      self.makingOn = null;
      if (!isOpen()) return null;
      rows.set(effectId, answer);
      settle(effectId, sent);
      // The answer is what was stored, times rounded. Unless the clip has
      // been changed again since, in which case that is the newer claim.
      if (find(effectId) === wanted) put(effectId, { ...answer, id: effectId });
    } catch (error) {
      self.makingOn = null;
      if (!isOpen()) return null;
      // `restore` drops a row whose song has been put back on a new one.
      const isDropped = row !== undefined && !rows.has(effectId);
      const isGone = isDropped || (error instanceof ApiError && error.status === 404);
      if (isGone && row !== undefined) rows.delete(effectId);
      // Already deleted is what was being asked for.
      if (isGone && wanted === null) continue;
      // It was moved off a song that has been taken out since, and its row went
      // with that song before the move got there. It needs a row of its own.
      const isMove = row !== undefined && row.setItemId !== wanted?.setItemId;
      if (isGone && isMove && !isInSet(row.setItemId)) continue;
      // Changed again since: that one gets a try of its own. So does one whose
      // song has been taken out, which mostly leaves nothing to say.
      if (wantedRow(effectId) !== wanted) continue;
      backToRow(effectId);
      return error ?? new Error("The server refused the change.");
    }
  }
  return null;
}

/** Puts a clip as the server last confirmed it, which may be nowhere. */
function backToRow(effectId: string): void {
  const row = rows.get(effectId);
  put(effectId, row === undefined ? null : { ...row, id: effectId });
}

/** Notes that the server has agreed to these edits, whatever it says to the next. */
function settle(effectId: string, entries: readonly number[]): void {
  for (const entry of entries) {
    unsettled.get(effectId)?.delete(entry);
    settled.set(effectId, entry);
  }
}

/** Drops the undo entries of a clip's edits that the server never took. */
function forgetUnsettled(effectId: string): void {
  for (const entry of unsettled.get(effectId) ?? []) forgetHistoryEntry(entry);
  unsettled.delete(effectId);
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
    saveClip(effectId).then(({ isLatest, refusal }) => {
      if (!isLatest) return;
      if (refusal === null) {
        settle(effectId, [...(unsettled.get(effectId) ?? [])]);
        return;
      }
      // An entry for an edit the server refused would offer to undo something
      // that never happened.
      forgetUnsettled(effectId);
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

/** Lets go of every clip, and of all that is known of how they are saved. */
function forget(): void {
  rows.clear();
  away = [];
  seen.clear();
  saving.clear();
  asked.clear();
  unsettled.clear();
  settled.clear();
}

/** Starts over for a set, or for none. */
function open(setId: string | null): void {
  forget();
  useSetEffects.setState({
    setId,
    status: setId === null ? "ready" : "loading",
    effects: [],
    trial: null,
    selectedEffectId: null,
  });
  if (setId !== null) load(setId);
}

/** The read in progress, or the last one. Never rejects: see `status`. */
let reading: Promise<void> = Promise.resolve();

/** Reads a set's effects. `isQuiet` leaves saying that it failed to the caller. */
function load(setId: string, isQuiet = false): void {
  useSetEffects.setState({ status: "loading" });
  reading = read(setId, isQuiet);
}

async function read(setId: string, isQuiet: boolean): Promise<void> {
  const isOpen = () => useSetEffects.getState().setId === setId;
  try {
    const items = await inTime(() => listSetEffects(setId));
    if (!isOpen()) return;
    take(items);
  } catch (error) {
    if (!isOpen()) return;
    useSetEffects.setState({ status: "failed" });
    if (isQuiet) return;
    const reason = error instanceof Error && error.message ? ` ${error.message}` : "";
    useWorkspace.getState().announceFailure(`Could not load this set's effects.${reason}`);
  }
}

/** Shows the set's effects as they have been read. */
function take(items: readonly SetEffect[]): void {
  const byAge = [...items].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
  for (const effect of byAge) {
    rows.set(effect.id, effect);
    orderOf(effect.id);
  }
  useSetEffects.setState({ status: "ready" });
  publish(byAge);
}

/** Whether the server has just the effects that are here, each as it is here. */
function isAsShown(items: readonly SetEffect[]): boolean {
  const { effects } = useSetEffects.getState();
  const byRow = new Map(effects.map((effect) => [rows.get(effect.id)?.id, effect]));
  return (
    items.length === effects.length &&
    items.every((item) => {
      const here = byRow.get(item.id);
      return here !== undefined && difference(item, here) === null;
    })
  );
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

  create: (given) => {
    // The song may have been named by the server since its id was taken from
    // the screen. The same goes for a move to it.
    const input = { ...given, setItemId: idNow(given.setItemId) };
    const { source, set: open, announceFailure } = useWorkspace.getState();
    const { setId, status } = get();
    if (!open.items.some((item) => item.id === input.setItemId)) return null;
    const title = titleOn(input.setItemId);
    if (source === "live") {
      if (setId === null) return null;
      // An effect added before the list arrived could be on it too.
      if (status !== "ready") {
        if (status === "failed") load(setId);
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
    const to = onItemNow({ ...from, ...patch } as SetEffect);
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

connectEffectHistory({
  isSaving: () => saving.size > 0,

  readAgain: async () => {
    const { setId, status } = useSetEffects.getState();
    // They were never read in the first place, and that is what will do it.
    if (setId === null || status !== "ready") return { isNew: false, take: () => {} };
    const items = await inTime(() => listSetEffects(setId));
    return {
      isNew: !isAsShown(items),
      take: () => {
        forget();
        take(items);
      },
    };
  },

  show: ({ effectId, to }: EffectOp) => put(effectId, to === null ? null : onItemNow(to)),

  send: async ({ effectId }) => {
    const { isLatest, refusal } = await saveClip(effectId);
    if (!isLatest) return;
    if (refusal !== null) throw refusal;
    unsettled.delete(effectId);
  },

  known: () => {
    const status = () => useSetEffects.getState().status;
    if (status() === "ready") return null;
    return (async () => {
      if (status() === "loading") await reading;
      const { setId } = useSetEffects.getState();
      if (status() === "failed" && setId !== null) {
        // Whoever asked says what comes of it when this fails as well.
        load(setId, true);
        await reading;
      }
      return status() === "ready";
    })();
  },

  restore: async (itemId) => {
    const isGone = (row: SetEffect) =>
      row.setItemId !== itemId && idNow(row.setItemId) === itemId;
    // Deleted here just before its song was taken out. The row went with the
    // song, whatever the server still says to deleting it.
    for (const [id, row] of rows) if (isGone(row) && find(id) === null) rows.delete(id);

    const back = away.filter((effect) => idNow(effect.setItemId) === itemId);
    if (back.length === 0) return null;
    // Their rows went with the song, so each is made again. A save that was
    // still open for one of those rows has nothing left to save.
    for (const { id } of back) {
      const row = rows.get(id);
      // Moved here from another song, which still has the row.
      if (row !== undefined && !isGone(row)) continue;
      const open = saving.get(id);
      // Or it is being given one there, which is still to be heard of. The
      // save goes on from that row to this song.
      const makingOn = open?.makingOn ?? null;
      if (makingOn !== null && idNow(makingOn) !== itemId) continue;
      rows.delete(id);
      if (open !== undefined) open.isOvertaken = true;
      saving.delete(id);
    }
    publish(everyEffect().map(onItemNow));

    let lost = 0;
    // One after another, so they are as old as each other in the same order
    // and stack the same way after a reload.
    for (const { id } of back) {
      const { refusal } = await saveClip(id);
      if (refusal === null) unsettled.delete(id);
      else {
        lost += 1;
        forgetUnsettled(id);
      }
    }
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
    for (const { id } of returning) {
      if (!isAway(id)) trackSetWrite(saveClip(id).then(() => {}));
    }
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
