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
 * the clip goes back to the confirmed row. When it does not answer at all, that
 * row may not be what it has, and a clip that has been changed since is sent as
 * it is now, whatever that is (`unheard`).
 *
 * Several clips can be changed as one edit. Each is saved by itself, and when
 * one of them is refused the others go back as well (`giveUp`), those that the
 * server had agreed to included: a group that is half moved is not something
 * the DJ did. An edit made to one of them since stands.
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
import { splitEffect } from "../lib/timeline-split.js";
import { effectOps, leaveSongOut, sameParams, without } from "./effect-history.js";
import { setSetEffects } from "./playback.js";
import {
  answered,
  connectEffectHistory,
  doubtSet,
  hasLeftServer,
  idNow,
  inTime,
  isEntryUndone,
  isTempId,
  isYetToBeSent,
  itemOnServer,
  leaveEffectOut,
  mayBeDone,
  onPartAgain,
  openOrderWrite,
  recordEffectEdit,
  recordEffectLeft,
  rowIdOf,
  settleSaveState,
  songNow,
  takeEffectBack,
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

/**
 * Songs that an undo is putting back, by any id they have had. What was on one
 * is shown with it at once, and is among those that are away until `restore` can
 * make it again. Should the server refuse the song, it goes as it came.
 */
const returning = new Set<string>();

/** Whether a song is known by the id it had before it was taken out, and is on its way back. */
const isReturning = (setItemId: string): boolean =>
  rowIdOf(setItemId) !== idNow(setItemId) &&
  [...returning].some((id) => idNow(id) === idNow(setItemId));

/** The order clips were first seen in, which is the order they are stacked in. */
const seen = new Map<string, number>();

function orderOf(effectId: string): number {
  const order = seen.get(effectId) ?? seen.size;
  seen.set(effectId, order);
  return order;
}

const everyEffect = (): readonly SetEffect[] => [
  ...useSetEffects.getState().effects.filter(({ id }) => !isAway(id)),
  ...away,
];

const find = (effectId: string): SetEffect | null =>
  everyEffect().find((effect) => effect.id === effectId) ?? null;

const isInSet = (setItemId: string): boolean =>
  useWorkspace.getState().set.items.some((item) => item.id === setItemId);

const isAway = (effectId: string): boolean => away.some((effect) => effect.id === effectId);

const onItem = (effect: SetEffect, setItemId: string): SetEffect =>
  setItemId === effect.setItemId ? effect : { ...effect, setItemId };

/** A clip, on the row its song has now. One that is away stays so: see `returning`. */
const onItemNow = (effect: SetEffect): SetEffect => {
  const { setItemId } = effect;
  return onItem(effect, isReturning(setItemId) ? rowIdOf(setItemId) : idNow(setItemId));
};

/** Publishes the clips, with those whose song is not in the set put aside. */
function publish(all: readonly SetEffect[]): void {
  // A clip laid on a song that was still being added follows it to its row.
  // One whose song was taken out does not, and is only shown on it when that is
  // put back: `restore` has to make it again.
  const effects = all.map((effect) => onItem(effect, rowIdOf(effect.setItemId)));
  const inSet = new Set(useWorkspace.getState().set.items.map((item) => item.id));
  // Several can be new at once, and a sort compares them in an order of its own.
  for (const { id } of effects) orderOf(id);
  away = effects.filter((effect) => !inSet.has(effect.setItemId));
  const shown = new Map(useSetEffects.getState().effects.map((effect) => [effect.id, effect]));
  const back = away.flatMap((effect): readonly SetEffect[] => {
    const itemId = idNow(effect.setItemId);
    if (!isReturning(effect.setItemId) || !inSet.has(itemId)) return NONE;
    const [now, here] = [onItem(effect, itemId), shown.get(effect.id)];
    return [here !== undefined && difference(here, now) === null ? here : now];
  });
  const next = [...effects.filter((effect) => inSet.has(effect.setItemId)), ...back].sort(
    (a, b) => orderOf(a.id) - orderOf(b.id),
  );

  useSetEffects.setState((state) => {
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

/** Puts a clip as it should be, or takes it away. */
function put(effectId: string, effect: SetEffect | null): void {
  const others = everyEffect().filter((other) => other.id !== effectId);
  publish(effect === null ? others : [...others, effect]);
}

/** What a change to the set that is being shown does to the clips, until it is on screen. */
let goingAlong: readonly EffectOp[] = [];

/** Shows a change to the set, and what comes of the clips with it, as one. */
function showTogether(ops: readonly EffectOp[], showSet: () => void): void {
  goingAlong = ops;
  try {
    // `follow` takes them, where that changes the songs.
    showSet();
  } finally {
    goingAlong = [];
  }
}

/** Puts every clip some ops are about where they lead to. */
function showOps(ops: readonly EffectOp[]): void {
  const changed = new Map(ops.map(({ effectId, to }) => [effectId, to]));
  publish([
    ...everyEffect().filter((effect) => !changed.has(effect.id)),
    ...[...changed.values()].flatMap((to) => (to === null ? [] : [onItemNow(to)])),
  ]);
}

/** All the fields that an edit can change. */
const all = ({ setItemId, startSeconds, durationSeconds, params }: SetEffect): EffectPatch => ({
  setItemId,
  startSeconds,
  durationSeconds,
  params,
});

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

/* -------------------------------------------------------------- saving -- */

/**
 * Clips the server was asked something about and never answered for, that have
 * been changed here since. It may have done what was asked, so what it last
 * confirmed says nothing: the clip is sent as it is now in any case. Null for
 * one that had a row, and otherwise the clip that it was asked to make.
 */
const unheard = new Map<string, SetEffect | null>();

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
  /**
   * The request that is open, and what comes of its answer. Null while it waits
   * for something else, which can be for a song that is still to be added.
   */
  asking: Promise<unknown> | null;
}

const saving = new Map<string, Save>();

/**
 * What a clip that has to be made waits for first: the one before it in its
 * group. Made in the order they are in, they stack the same way after a reload.
 */
const madeAfter = new Map<string, Promise<unknown>>();

/** One edit the DJ made here, to one clip or to several. */
interface Edit {
  /** Counts up, so the one with the higher number is the newer. */
  readonly seq: number;
  /** The undo entry it went into, which can hold older ones as well. */
  readonly entryId: number | null;
  /** What it did to each clip. An older edit that is refused is taken out of them. */
  ops: readonly EffectOp[];
  /** "move 3 effects", to say that it could not be done. */
  readonly attempt: string;
  /** What has become of a group, "all of them are back where they were". */
  readonly outcome: string | null;
}

/** The edits the server has not agreed to yet, by clip. */
const unsettled = new Map<string, Set<Edit>>();
/**
 * Clips whose row may still have something in it that has been taken back
 * here, each as it was to be put back. What is refused next does not leave them
 * as their row says.
 */
const owed = new Map<string, SetEffect | null>();

/** All that a clip can be on the server by now, besides what that last confirmed. */
const mayBe = new Map<string, SetEffect[]>();
/** Those that are owed something, and that the DJ has been told so of. */
const told = new Set<string>();

/**
 * Brings the server to where a clip is here. Resolves to null once it is, or to
 * why it was refused. What was not saved has been taken back and said by then:
 * see `sayNotSaved`.
 */
async function saveClip(effectId: string): Promise<unknown> {
  let save = saving.get(effectId);
  if (save === undefined) {
    const { setId } = useSetEffects.getState();
    if (setId === null) return null;
    useWorkspace.setState({ saveState: "saving" });
    const started: Save = {
      running: Promise.resolve(null),
      isOvertaken: false,
      makingOn: null,
      asking: null,
    };
    saving.set(effectId, started);
    started.running = sync(setId, effectId, started).finally(() => {
      if (saving.get(effectId) === started) saving.delete(effectId);
      settleSaveState();
    });
    save = started;
  }
  const refusal = await save.running;
  if (save.isOvertaken) return null;
  // One more look: a change made in the moment between the last comparison
  // and this one finished with nobody left to send it.
  if (refusal === null && isUnsaved(effectId)) return saveClip(effectId);
  return refusal;
}

/**
 * Saves several clips at once. Gives how each went, by clip, as `saveClip` does.
 *
 * Whatever order they are given in, each new one waits for one that is under
 * it. In any other order two could wait for each other, and for ever: the first
 * wait can still be on when the same clips are saved again.
 */
function saveTogether(effectIds: readonly string[]): ReadonlyMap<string, Promise<unknown>> {
  let before: Promise<unknown> | null = null;
  const saves = new Map<string, Promise<unknown>>();
  for (const effectId of [...effectIds].sort((a, b) => orderOf(a) - orderOf(b))) {
    const isNew = !rows.has(effectId) && wantedRow(effectId) !== null;
    if (isNew && before !== null) madeAfter.set(effectId, before);
    const saved = saveClip(effectId);
    if (isNew) before = saved;
    saves.set(effectId, saved);
  }
  return saves;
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
  if (unheard.has(effectId)) return true;
  if (here === null || row === undefined) return (here === null) !== (row === undefined);
  return difference(row, here) !== null;
}

async function sync(setId: string, effectId: string, self: Save): Promise<unknown> {
  const isOpen = () => useSetEffects.getState().setId === setId && !self.isOvertaken;
  while (isOpen() && isUnsaved(effectId)) {
    const wanted = wantedRow(effectId);
    const row = rows.get(effectId);
    const turn = row === undefined ? madeAfter.get(effectId) : undefined;
    if (turn !== undefined) {
      await turn;
      madeAfter.delete(effectId);
      continue;
    }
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
    self.asking = ask(setId, effectId, self);
    const refusal = await self.asking;
    self.asking = null;
    if (refusal !== null) return refusal;
  }
  // Nothing is sent for one whose song is out of the set, so nothing has been
  // agreed to either. It is saved when the song is back.
  if (isOpen() && !isAway(effectId)) settleAll(effectId);
  return null;
}

/**
 * Asks the server for the next thing there is to ask of it about a clip.
 * Resolves to why it was refused, when that has been seen to here, or to null:
 * there may be more to ask.
 */
async function ask(setId: string, effectId: string, self: Save): Promise<unknown> {
  const isOpen = () => useSetEffects.getState().setId === setId && !self.isOvertaken;
  const wanted = wantedRow(effectId);
  const row = rows.get(effectId);
  const sent = [...(unsettled.get(effectId) ?? [])];
  const isUnheard = unheard.has(effectId);
  const asked = unheard.get(effectId);
  try {
    if (row === undefined && asked) {
      // Not made a second time, and not left there if it is not wanted.
      const made = await rowMadeFor(setId, asked);
      if (!isOpen()) return null;
      unheard.delete(effectId);
      if (made !== undefined) rows.set(effectId, made);
      return null;
    }
    if (wanted === null) {
      if (row !== undefined) await answered(() => deleteSetEffect(setId, row.id), "set");
      if (!isOpen()) return null;
      rows.delete(effectId);
      unheard.delete(effectId);
      settle(effectId, sent);
      return null;
    }
    self.makingOn = row?.setItemId === wanted.setItemId ? null : wanted.setItemId;
    const answer =
      row === undefined
        ? await answered(() => createSetEffect(setId, wanted), "set")
        : await answered(
            () => updateSetEffect(setId, row.id, isUnheard ? all(wanted) : difference(row, wanted)!),
            "set",
          );
    self.makingOn = null;
    if (!isOpen()) return null;
    rows.set(effectId, answer);
    unheard.delete(effectId);
    settle(effectId, sent);
    // The answer is what was stored, times rounded. Unless the clip has
    // been changed again since, in which case that is the newer claim.
    if (find(effectId) === wanted) put(effectId, { ...answer, id: effectId });
    return null;
  } catch (error) {
    self.makingOn = null;
    if (!isOpen()) return null;
    // `restore` drops a row whose song has been put back on a new one.
    const isDropped = row !== undefined && !rows.has(effectId);
    const isMove = row !== undefined && row.setItemId !== wanted?.setItemId;
    // The song it was to go to can be what was not found.
    const isSongGone =
      isMove && wanted !== null && !isDropped && isNotFound(error)
        ? await isOnServer(setId, row.id)
        : false;
    if (!isOpen()) return null;
    const isGone = isDropped || (isNotFound(error) && !isSongGone);
    if (isGone) {
      rows.delete(effectId);
      unheard.delete(effectId);
    }
    // Already deleted is what was being asked for.
    if (isGone && wanted === null) return null;
    // It was moved off a song that has been taken out since, and its row went
    // with that song before the move got there. It needs a row of its own.
    if (isGone && isMove && !isInSet(row.setItemId)) return null;
    // Or it was to be deleted before that, and was: only nobody said so.
    if (isGone && isUnheard) return null;
    // One that was not done leaves what became of the one before as it was, and
    // the set may have been read since that.
    if (mayBeDone(error)) {
      unheard.set(effectId, row === undefined ? (asked ?? wanted) : null);
      if (wanted !== null) mayBe.set(effectId, [...(mayBe.get(effectId) ?? []), wanted]);
    } else if (unheard.has(effectId)) doubtSet();
    // Changed again since: that one gets a try of its own. So does one whose
    // song has been taken out, which mostly leaves nothing to say.
    if (wantedRow(effectId) !== wanted) return null;
    // Its song has been taken out and put back since, and the row went with it.
    // Unless it had left the song before that: see `restore`.
    const isRowLost = row !== undefined && hasNewRow(row.setItemId);
    if (isRowLost && !unheard.has(effectId)) rows.delete(effectId);
    const isWaitedFor = !isGone && isYetToBeSent(effectId);
    // Nobody took it off: it was to go with its song, and comes back with that.
    const isAsked = owed.has(effectId) || unsettledOf(effectId).length > 0;
    const isWithSong = wanted === null && isAway(effectId) && !isAsked;
    const isGoneOnWith = owed.has(effectId) && isToBeGoneOnWith(effectId, owed.get(effectId)!);
    if (!isWaitedFor && !isWithSong && !isGoneOnWith) backToRow(effectId);
    // Done with here, so that putting it right can be asked for already.
    if (saving.get(effectId) === self) saving.delete(effectId);
    const refusal = isSongGone
      ? new Error(SONG_GONE)
      : (error ?? new Error("The server refused the change."));
    if (row === undefined && restoring.has(effectId)) unmade.add(effectId);
    else {
      const hasNoRow = row === undefined || isRowLost;
      sayNotSaved(effectId, refusal, { wanted, hasNoRow, isWaitedFor });
    }
    return refusal;
  }
}

const SONG_GONE =
  "That song is no longer in the set — it may have been removed in another window.";

/**
 * Whether the server still has a row. Taken to be so when that cannot be read:
 * an edit to a row that has gone is refused and said, and an effect that is
 * made a second time is not.
 */
async function isOnServer(setId: string, rowId: string): Promise<boolean> {
  try {
    return (await inTime(() => listSetEffects(setId))).some(({ id }) => id === rowId);
  } catch {
    return true;
  }
}

/** The row the server has made for a clip without saying so, if there is one. */
async function rowMadeFor(setId: string, asked: SetEffect): Promise<SetEffect | undefined> {
  const known = new Set([...rows.values()].map((row) => row.id));
  const read = await inTime(() => listSetEffects(setId));
  return read.find((row) => !known.has(row.id) && isMadeFor(row, asked));
}

const isMadeFor = (row: SetEffect, asked: SetEffect): boolean =>
  row.kind === asked.kind && isInPlace(row, asked);

/** The server rounds the times that it stores. */
const isSameTime = (a: number, b: number): boolean => Math.abs(a - b) < 0.01;

/** Puts a clip as the server last confirmed it, which may be nowhere. */
function backToRow(effectId: string): void {
  const row = rows.get(effectId);
  put(effectId, row === undefined ? null : { ...onItemNow(row), id: effectId });
}

/** The edits to a clip that the server has not agreed to, oldest first. */
const unsettledOf = (effectId: string): readonly Edit[] =>
  [...(unsettled.get(effectId) ?? [])].sort(bySeq);

const bySeq = (a: Edit, b: Edit): number => a.seq - b.seq;

/** Notes that the server has agreed to these edits, whatever it says to the next. */
function settle(effectId: string, edits: readonly Edit[]): void {
  for (const edit of edits) unsettled.get(effectId)?.delete(edit);
}

/** Notes that the server has a clip just as it is here. */
function settleAll(effectId: string): void {
  unsettled.delete(effectId);
  owed.delete(effectId);
  mayBe.delete(effectId);
  told.delete(effectId);
}

/** Leaves a clip that is gone for good out of the edits the server never took. */
function forgetUnsettled(effectId: string): void {
  for (const edit of unsettledOf(effectId)) {
    leaveEffectOut(edit.entryId, effectId);
    edit.ops = edit.ops.filter((op) => op.effectId !== effectId);
  }
}

/** Saves an edit the DJ made here, and takes it back out loud if it is refused. */
function persist(given: Omit<Edit, "seq">): void {
  if (useWorkspace.getState().source !== "live") {
    useWorkspace.setState({ saveState: "unsaved" });
    return;
  }
  editSeq += 1;
  const edit: Edit = { ...given, seq: editSeq };
  for (const { effectId } of edit.ops) {
    unsettled.set(effectId, (unsettled.get(effectId) ?? new Set()).add(edit));
  }
  track(saveTogether(edit.ops.map((op) => op.effectId)).values());
}

/** Counts saves as open work until all of them are done. */
const track = (saves: Iterable<Promise<unknown>>): void =>
  trackSetWrite(Promise.all(saves).then(() => {}));

let editSeq = 0;

/** Clips that `restore` is making again, which says for all of them how it went. */
const restoring = new Set<string>();
/** Those of them that the server would not make. */
const unmade = new Set<string>();
/**
 * The undo entry of the step that is being sent, which the workspace reports on,
 * and the clips whose part in it is still to be answered.
 */
let stepInHand: { readonly entryId: number; readonly effectIds: Set<string> } | null = null;

/** What there is to know of a clip that was refused, besides what its row says. */
interface Refused {
  /** The clip as it was to be, or null for one that was to be deleted. */
  readonly wanted: SetEffect | null;
  /** Whether it has no row to go back to, though it may have been there before. */
  readonly hasNoRow: boolean;
  /** Whether a step has put it where it is, and is still to send that. */
  readonly isWaitedFor: boolean;
}

/**
 * Gives up what was to be saved of a clip that has been put back to its row,
 * and says what that was. Says nothing where another clip of the same group was
 * refused first.
 */
function sayNotSaved(effectId: string, refusal: unknown, left: Refused): void {
  // No edit may be waiting for it: what is sent when its song is back in the set
  // was asked for before that. A step says for itself what it could not do.
  const wanted = isInHand(effectId) ? undefined : left.wanted;
  const isAsked = owed.has(effectId);
  const owedAs = isAsked ? owed.get(effectId) : wanted;
  const refused = giveUp(effectId, refusal, left);
  if (refused.length > 0) {
    sayRefused(
      refused.filter(({ entryId }) => entryId === null || entryId !== stepInHand?.entryId),
      refusal,
    );
  } else if (owedAs !== undefined && !isAsked && isAway(effectId)) {
    // Still with its song, and the row it has on another can be left there.
    doubtSet();
  } else if (owedAs !== undefined) {
    sayItStays(effectId, owedAs, refusal);
  }
}

const isNotFound = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 404;

/** Says which edits were not saved, newest first, and why. */
function sayRefused(refused: readonly Edit[], refusal: unknown): void {
  const [newest, ...older] = refused;
  if (newest === undefined) return;
  // An older edit to the one clip is part of how it came to be where it was. An
  // older one to a group has put clips back that the newest has not been near.
  const said = [newest, ...older.filter((edit) => edit.outcome !== null)].map(
    ({ attempt, outcome }) =>
      `Could not ${attempt}${outcome === null ? "" : `, so ${outcome}`}.`,
  );
  const reason = reasonFor(refusal, newest.outcome === null ? "It" : "One of them");
  useWorkspace.getState().announceFailure(`${[...new Set(said)].join(" ")}${reason}`);
}

function reasonFor(refusal: unknown, it: string): string {
  if (isNotFound(refusal)) {
    return ` ${it} is no longer in the set — it may have been removed in another window.`;
  }
  return refusal instanceof Error && refusal.message
    ? ` ${refusal.message.replace(/\.$/, "")}.`
    : "";
}

/**
 * Takes back every edit to a clip that the server had not agreed to when it
 * refused one: the clip is what it was before all of them. An edit that was to
 * other clips as well goes back on those too.
 *
 * Returns the edits, newest first. None when they have been given up already.
 */
function giveUp(
  effectId: string,
  refusal: unknown,
  { hasNoRow, isWaitedFor }: Refused,
): readonly Edit[] {
  const refused = unsettledOf(effectId);
  const start = refused[0] === undefined ? undefined : opOn(refused[0], effectId)?.from;
  // Its row is not what it was, so it is put as it was and the server told.
  // Unless there is no such clip any more: see `sayRefused`. One that was there
  // before all of them and has no row went with a song, and is made again. And
  // one whose row is somewhere else is moved from there: it can be on the second
  // half of a split that has been refused since.
  const wasOwed = owed.delete(effectId) && !isNotFound(refusal);
  const row = rows.get(effectId);
  const isElsewhere = start != null && row !== undefined && !isInPlace(row, onItemNow(start));
  const isLeft = start != null && (hasNoRow || isElsewhere);
  const isOwed = start !== undefined && !isWaitedFor && (wasOwed || isLeft);
  if (isOwed) put(effectId, start === null ? null : onItemNow(start));

  const others = new Set<string>();
  const newestFirst = [...refused].reverse();
  for (const edit of newestFirst) {
    for (const op of edit.ops) unsettled.get(op.effectId)?.delete(edit);
    for (const op of edit.ops) {
      const isOther = op.effectId !== effectId;
      takeOut(op, {
        entryId: edit.entryId,
        since: edit.entryId ?? Infinity,
        isNewer: (held) => held.seq > edit.seq,
        isMore: refused.some((held) => held.entryId === edit.entryId && held.seq < edit.seq),
        isShown: isOther || isWaitedFor,
      });
      if (isOther) others.add(op.effectId);
    }
  }
  putRight(isOwed ? [effectId, ...others] : [...others]);
  return newestFirst;
}

/** Whether a song has another row than this by now: it was taken out, and has been put back. */
const hasNewRow = (setItemId: string): boolean => {
  const now = idNow(setItemId);
  return now !== setItemId && !isTempId(now);
};

/** Whether a row is where a clip is, as near as the server stores times. */
const isInPlace = (row: SetEffect, clip: SetEffect): boolean =>
  row.setItemId === clip.setItemId &&
  isSameTime(row.startSeconds, clip.startSeconds) &&
  isSameTime(row.durationSeconds, clip.durationSeconds);

/** Whether a clip is one of those that a step is sending, and has yet to hear of. */
const isInHand = (effectId: string): boolean => stepInHand?.effectIds.has(effectId) ?? false;

/** Whether an edit has been undone, by a step that need not have been answered. */
const isUndone = ({ entryId }: Edit): boolean => entryId !== null && isEntryUndone(entryId);

const opOn = (edit: Edit, effectId: string): EffectOp | undefined =>
  edit.ops.find((op) => op.effectId === effectId);

/**
 * Takes a refused edit to one clip out of the undo stack, out of the edits that
 * are still to be answered, and, with `isShown`, off the screen.
 */
function takeOut(
  op: EffectOp,
  {
    isNewer,
    isShown,
    ...place
  }: {
    readonly entryId: number | null;
    readonly since: number;
    readonly isMore?: boolean;
    readonly isNewer: (edit: Edit) => boolean;
    readonly isShown: boolean;
  },
): void {
  const { effectId } = op;
  const left = takeEffectBack(op, find(effectId), place);
  const standing = without(op);
  // Those that are still open for another of their clips as well.
  const open = new Set([...unsettled.values()].flatMap((edits) => [...edits]));
  const newer = [...open]
    .filter((edit) => isNewer(edit) && opOn(edit, effectId) !== undefined)
    .sort(bySeq);
  for (const edit of newer) {
    const { next } = isUndone(edit) ? standing.aside() : standing;
    edit.ops = edit.ops.flatMap((held) => (held.effectId === effectId ? (next(held) ?? []) : [held]));
    if (opOn(edit, effectId) === undefined) unsettled.get(effectId)?.delete(edit);
  }
  if (isShown) put(effectId, left === null ? null : onItemNow(left));
}

/** Brings the server back to where these clips have been put, as far as it is not there. */
function putRight(effectIds: readonly string[]): void {
  const apart = effectIds.filter((id) => saving.has(id) || isUnsaved(id));
  // One on a song that is out of the set has to wait until that is back.
  for (const id of effectIds) if (apart.includes(id) || isAway(id)) owed.set(id, find(id));
  if (apart.length === 0) return;
  track(saveTogether(apart).values());
}

/**
 * Says that a clip could not be put right, and is as the server has it.
 *
 * No edit says that it is there. So that is put on the undo stack as a step of
 * its own, which is also the way to try it again: a song that an undo takes out
 * would otherwise take the clip along, and no step would bring that back.
 */
function sayItStays(effectId: string, owedAs: SetEffect | null, refusal: unknown): void {
  const wanted = owedAs && onItemNow(owedAs);
  const here = find(effectId);
  // Its row is on a song that is being taken out, and may be on screen again by
  // now. What comes of that says whether it can still be put right, or is to be
  // made again elsewhere. As it is when that song has gone already, and the row
  // with it.
  const row = rows.get(effectId);
  const isLeaving = isAway(effectId) || (row !== undefined && isTempId(idNow(row.setItemId)));
  const removal = isLeaving ? openOrderWrite() : null;
  const isSongGone = here !== null && isAway(effectId) && hasLeftServer(here.setItemId);
  // Unless it never got there: then its row is on the song it was to leave.
  if (isSongGone && row !== undefined && hasLeftServer(row.setItemId)) rows.delete(effectId);
  if (removal !== null || isSongGone) {
    put(effectId, wanted);
    owed.set(effectId, wanted);
    track([Promise.resolve(removal).then(() => saveClip(effectId))]);
    return;
  }
  if (isToBeGoneOnWith(effectId, wanted)) {
    put(effectId, wanted);
    owed.set(effectId, wanted);
    doubtSet();
    return;
  }
  const clip = wanted ?? here;
  // It is where it was to be, as far as is known here.
  if (clip === null || (wanted && here && difference(wanted, here) === null)) return;
  const what = `the ${inWords(clip.kind)}`;
  const song = titleOn(clip.setItemId);
  const said =
    wanted === null
      ? `Could not take ${what} off ${song} again.`
      : `Could not put ${what} on ${song} back as it was.`;
  const op: EffectOp = { op: "changeEffect", effectId, from: wanted, to: here };
  const next = recordEffectLeft(...nameOf(op), op) ? " Undo will try it again." : "";
  useWorkspace.getState().announceFailure(`${said}${reasonFor(refusal, "It")}${next}`);
}

/**
 * Whether a clip that is owed its way back is shown as it is to be all the same,
 * and gone on with once the set has been read. So it is when nobody can say
 * where the server has it: that was away, and would take it later. See `toBe`.
 */
const isToBeGoneOnWith = (effectId: string, wanted: SetEffect | null): boolean =>
  unheard.has(effectId) && (wanted === null || isInSet(idNow(wanted.setItemId)));

/** Sends what is owed to clips, and resolves to whether the server has taken it all. */
async function goOn(effectIds: readonly string[]): Promise<boolean> {
  const saves = saveTogether(effectIds);
  track(saves.values());
  const refusals = new Map<string, unknown>();
  await Promise.all(
    [...saves].map(async ([effectId, save]) => {
      const refusal = await save;
      if (refusal !== null) refusals.set(effectId, refusal);
    }),
  );
  if (refusals.size > 0) sayNotYetSaved(refusals);
  return refusals.size === 0;
}

/**
 * Says, once, that some clips are still not as they are shown, although the set
 * could be read. What was refused for good is owed nothing, and has been said.
 */
function sayNotYetSaved(refusals: ReadonlyMap<string, unknown>): void {
  const news = [...refusals.keys()].filter((id) => owed.has(id) && !told.has(id));
  const clips = news.flatMap((id) => {
    told.add(id);
    return owed.get(id) ?? rows.get(id) ?? [];
  });
  if (clips.length === 0) return;
  // One that has been taken off is not shown, and what it was on need not be.
  const isOff = news.every((id) => owed.get(id) === null);
  const what = `${theEffects(clips)}${isOff ? " taken off just now" : songText("on", clips)}`;
  const [is, it] = clips.length === 1 ? ["is", "it"] : ["are", "they"];
  const state = isOff ? "still there on the server" : `not saved yet as ${it} ${is} shown here`;
  const reason = reasonFor([...refusals.values()][0], "One of them");
  useWorkspace
    .getState()
    .announceFailure(
      `${what.charAt(0).toUpperCase()}${what.slice(1)} ${is} ${state}.${reason} That is tried again until it is saved, so there is nothing to press.`,
    );
}

/** What one change to one clip is called on the undo stack. */
function nameOf({ from, to }: EffectOp): [EditKind, string] {
  if (from === null) return ["add-effect", `Add ${effectsText([to!])}${songText("to", [to!])}`];
  if (to === null) {
    return ["remove-effect", `Remove ${effectsText([from])}${songText("from", [from])}`];
  }
  const { kind, verb } = editOf([difference(from, to) ?? {}]);
  const word = from.setItemId === to.setItemId ? "on" : "to";
  return [kind, `${verb} ${effectsText([to])}${songText(word, [to])}`];
}

/* ------------------------------------------------------------- loading -- */

/** Lets go of every clip, and of all that is known of how they are saved. */
function forget(): void {
  rows.clear();
  unheard.clear();
  away = [];
  seen.clear();
  saving.clear();
  madeAfter.clear();
  restoring.clear();
  unmade.clear();
  unsettled.clear();
  owed.clear();
  mayBe.clear();
  told.clear();
  returning.clear();
}

/** Starts over for a set, or for none. */
function open(setId: string | null): void {
  forget();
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
    take(asRead(items));
  } catch (error) {
    if (!isOpen()) return;
    useSetEffects.setState({ status: "failed" });
    if (isQuiet) return;
    const reason = error instanceof Error && error.message ? ` ${error.message}` : "";
    useWorkspace.getState().announceFailure(`Could not load this set's effects.${reason}`);
  }
}

/** A clip as it was read, by the id that it has here. */
interface Reading {
  readonly id: string;
  readonly row: SetEffect;
}

/**
 * The clips as they were read, in the order they were made. One whose row is
 * `known` keeps the id it has here: it stays selected, and is heard on where it
 * is just playing.
 */
function asRead(
  items: readonly SetEffect[],
  known: ReadonlyMap<string, string> = new Map(),
): readonly Reading[] {
  const read = new Set(items.map(({ id }) => id));
  return [...items]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map((row) => {
      // Unless that is the id of another row, which it had before this one.
      const own = known.get(row.id) ?? row.id;
      return { id: read.has(own) ? row.id : own, row };
    });
}

/** Shows the clips as they were read, but for those that are still to be put right. */
function take(
  read: readonly Reading[],
  owing: ReadonlyMap<string, SetEffect | null> = new Map(),
): void {
  for (const { id, row } of read) {
    rows.set(id, row);
    orderOf(id);
  }
  for (const [id, wanted] of owing) owed.set(id, wanted);
  useSetEffects.setState({ status: "ready" });
  publish(asOwed(read, owing));
}

/** The clips as they were read, with those that are owed something as they are to be. */
function asOwed(
  read: readonly Reading[],
  owing: ReadonlyMap<string, SetEffect | null>,
): readonly SetEffect[] {
  const isRead = (id: string) => read.some((clip) => clip.id === id);
  return [
    ...read.flatMap(({ id, row }): readonly SetEffect[] => {
      const wanted = owing.get(id);
      if (wanted === null) return NONE;
      if (wanted !== undefined) return [onItemNow({ ...wanted, id })];
      return [id === row.id ? row : { ...row, id }];
    }),
    ...[...owing].flatMap(([id, wanted]): readonly SetEffect[] =>
      wanted === null || isRead(id) ? NONE : [onItemNow(wanted)],
    ),
  ];
}

/**
 * What the clips of a set that has been read are to be, given the songs in it.
 * One that is owed its way back is not as the server has it, but as it is here:
 * unless another window has changed it since, or has taken it or its song away.
 */
function toBe(
  items: readonly SetEffect[],
  songs: ReadonlySet<string>,
): {
  readonly read: readonly Reading[];
  readonly owing: ReadonlyMap<string, SetEffect | null>;
} {
  const known = new Map([...rows].map(([id, row]) => [row.id, id]));
  for (const id of owed.keys()) {
    const asked = unheard.get(id);
    if (rows.has(id) || !asked) continue;
    const made = items.find((row) => !known.has(row.id) && isMadeFor(row, asked));
    if (made !== undefined) known.set(made.id, id);
  }
  const read = asRead(items, known);
  const isStillOwed = ([id, wanted]: readonly [string, SetEffect | null]): boolean => {
    if (saving.has(id) || (wanted !== null && !songs.has(idNow(wanted.setItemId)))) return false;
    const row = read.find((clip) => clip.id === id)?.row;
    if (row === undefined) return wanted !== null && !rows.has(id);
    const sent = [rows.get(id), unheard.get(id), ...(mayBe.get(id) ?? [])];
    return sent.some((clip) => clip && isInPlace(row, clip) && sameParams(row.params, clip.params));
  };
  return { read, owing: new Map([...owed].filter(isStillOwed)) };
}

/** Whether these are just the effects that are here, each as it is here. */
function isAsShown(clips: readonly SetEffect[]): boolean {
  const { effects } = useSetEffects.getState();
  return (
    clips.length === effects.length &&
    clips.every((clip) => {
      const here = effects.find(({ id }) => id === clip.id);
      return here !== undefined && difference(clip, here) === null;
    })
  );
}

/* --------------------------------------------------------------- store -- */

let newSeq = 0;

/** What a clip that is made here is called, whatever row it comes to have. */
function newId(): string {
  newSeq += 1;
  return `new-effect-${newSeq}`;
}

function titleOn(setItemId: string): string {
  const { tracks } = useWorkspace.getState();
  const { trackId } = songNow(idNow(setItemId)) ?? {};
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
        id: newId(),
        setId: setId ?? open.id,
        createdAt: now,
        updatedAt: now,
      }),
    );
    const word = verb === "Add" ? "to" : "on";
    commit({
      kind: "add-effect",
      label: `${verb} ${effectsText(effects)}${songText(word, effects)}`,
      ops: effects.map((effect) => ({
        op: "changeEffect",
        effectId: effect.id,
        from: null,
        to: effect,
      })),
      attempt: `${verb.toLowerCase()} ${theEffects(effects)}${songText(word, effects)}`,
      outcome: "none of them was added",
    });
    return effects.map((effect) => effect.id);
  },

  update: (effectId, patch) => get().updateAll([{ effectId, patch }]),

  updateAll: (changes) => {
    const ops = changes.flatMap(({ effectId, patch }): readonly EffectOp[] => {
      const from = get().effects.some(({ id }) => id === effectId) ? find(effectId) : null;
      if (from === null) return NONE;
      // The settings given are the clip's own kind's: the controls that make
      // them are drawn from its kind.
      const moved = onItemNow({ ...from, ...patch } as SetEffect);
      const isStaying = idNow(moved.setItemId) === idNow(from.setItemId);
      const to = isStaying ? onItem(moved, from.setItemId) : moved;
      return difference(from, to) === null ? NONE : [{ op: "changeEffect", effectId, from, to }];
    });
    const [first] = ops;
    if (first === undefined) return false;

    const effects = ops.map((op) => op.to!);
    const changed = ops.map((op) => difference(op.from!, op.to!)!);
    const { kind, verb } = editOf(changed);
    const isToAnother = changed.some((patch) => patch.setItemId !== undefined);
    commit({
      kind,
      label: `${verb} ${effectsText(effects)}${songText(isToAnother ? "to" : "on", effects)}`,
      ops,
      attempt: `${verb.toLowerCase()} ${theEffects(effects)}${songText("on", effects)}`,
      outcome: "all of them are back where they were",
    });
    return true;
  },

  remove: (effectId) => get().removeAll([effectId]),

  removeAll: (effectIds, verb = "Remove") => {
    const effects = get().effects.flatMap(({ id }) => (effectIds.includes(id) ? find(id)! : []));
    if (effects.length === 0) return;
    commit({
      kind: "remove-effect",
      label: `${verb} ${effectsText(effects)}${songText("from", effects)}`,
      ops: effects.map((from) => ({
        op: "changeEffect",
        effectId: from.id,
        from,
        to: null,
      })),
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

/** Shows an edit, puts it on the undo stack as one step, and saves it. */
function commit({
  kind,
  label,
  ops,
  attempt,
  outcome,
}: {
  readonly kind: EditKind;
  readonly label: string;
  readonly ops: readonly EffectOp[];
  readonly attempt: string;
  readonly outcome: string;
}): void {
  showOps(ops);
  const entryId = recordEffectEdit(kind, label, ops);
  persist({ entryId, ops, attempt, outcome: ops.length === 1 ? null : outcome });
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

/* ------------------------------------------------------------- history -- */

connectEffectHistory({
  isSaving: () => saving.size > 0,

  readAgain: async () => {
    const { setId, status } = useSetEffects.getState();
    // They were never read in the first place, and that is what will do it.
    if (setId === null || status !== "ready") {
      const nothing = { isNew: () => false, take: () => {}, putRight: null };
      return { isOn: () => true, isSavedHere: () => false, among: () => nothing };
    }
    const items = await inTime(() => listSetEffects(setId));
    const isOpen = () => useSetEffects.getState().setId === setId;
    return {
      among: (songs) => {
        const { read, owing } = toBe(items, songs);
        return {
          isNew: () => isOpen() && !isAsShown(asOwed(read, owing)),
          take: () => {
            // Those of a set that is not open any more are nobody's here.
            if (!isOpen()) return;
            const saidOf = [...told].filter((id) => owing.has(id));
            forget();
            for (const id of saidOf) told.add(id);
            take(read, owing);
          },
          putRight:
            owing.size === 0
              ? null
              : () => {
                  // The server has said by now where it has them.
                  for (const id of owing.keys()) {
                    const row = read.find((clip) => clip.id === id)?.row;
                    if (row !== undefined) rows.set(id, row);
                    unheard.delete(id);
                    mayBe.delete(id);
                  }
                  return goOn([...owing.keys()]);
                },
        };
      },
      isOn: (itemId) => {
        // One that is there only until it has been put back is not to stay.
        const leaving = new Set(
          [...owed].flatMap(([id, wanted]) =>
            wanted?.setItemId === itemId || saving.has(id) ? [] : (rows.get(id)?.id ?? []),
          ),
        );
        return items.some(({ id, setItemId }) => setItemId === itemId && !leaving.has(id));
      },
      isSavedHere: (itemId) =>
        [...rows].some(
          ([id, row]) =>
            saving.has(id) && items.some((is) => is.id === row.id && is.setItemId === itemId),
        ),
    };
  },

  show: (ops, showSet, back = NONE) => {
    for (const id of back) returning.add(id);
    if (showSet !== undefined) showTogether(ops, showSet);
    showOps(ops);
  },

  showBack: (ops, since, showSet) => {
    const open = new Set([...unsettled.values()].flatMap((edits) => [...edits]));
    for (const edit of open) {
      const isNewer = edit.entryId !== null && edit.entryId > since;
      if (isNewer) edit.ops = edit.ops.map(onPartAgain(ops));
    }
    const back = ops.flatMap(({ op, effectId, from, to }): readonly EffectOp[] => {
      const here = find(effectId);
      if (here === null || from === null || to === null) return NONE;
      const isLeft = here.setItemId === onItemNow(to).setItemId;
      return isLeft ? [{ op, effectId, from: here, to: onItem(here, from.setItemId) }] : NONE;
    });
    showTogether(back, showSet);
  },

  follow: () => {
    const returning = away.filter(({ setItemId }) => isInSet(rowIdOf(setItemId)));
    showOps(goingAlong);
    // The server refused to remove their song. An edit made just before the
    // removal may still have to be sent.
    for (const { id } of returning) {
      if (!isAway(id)) track([saveClip(id)]);
    }
  },

  save: (ops) => putRight(ops.map((op) => op.effectId)),

  send: async (ops, entryId) => {
    const effectIds = new Set(ops.map((op) => op.effectId));
    stepInHand = { entryId, effectIds };
    try {
      const saves = saveTogether([...effectIds]);
      await Promise.all(
        [...saves].map(async ([effectId, save]) => {
          const refusal = await save;
          if (refusal !== null) throw refusal;
          effectIds.delete(effectId);
        }),
      );
    } finally {
      stepInHand = null;
    }
  },

  takeBack: (ops, since) => {
    const isNewer = ({ entryId }: Edit) => entryId !== null && entryId > since;
    for (const op of ops) takeOut(op, { entryId: null, since, isNewer, isShown: true });
    putRight(ops.map((op) => op.effectId));
  },

  leaveOut: (isOnIt) => {
    const { past } = useWorkspace.getState();
    const strays = new Map<string, SetEffect | null>();
    const open = [...new Set([...unsettled.values()].flatMap((edits) => [...edits]))].sort(bySeq);
    for (const edit of open) {
      const entry = past.find(({ id }) => id === edit.entryId);
      const left = leaveSongOut(edit.ops, isOnIt, strays, ({ effectId, from }) => {
        // It was put on the song by an edit that has been answered. The entry
        // of this one says by now where it was before that.
        const op = entry && effectOps(entry).find((held) => held.effectId === effectId);
        if (op !== undefined) return isOnIt(from) ? op.from : from;
        // The entry is gone, and with it the edits before this one that were
        // folded into it: the clip is where it was before the first of those.
        const isFolded = (held: Edit) => held.entryId === edit.entryId && held.seq < edit.seq;
        const folded = open.filter((held) => edit.entryId !== null && isFolded(held));
        const start = folded.flatMap((held) => opOn(held, effectId) ?? [])[0]?.from;
        for (const held of folded) {
          held.ops = held.ops.filter((other) => other.effectId !== effectId);
          unsettled.get(effectId)?.delete(held);
        }
        return start === undefined ? from : start;
      });
      for (const { effectId } of edit.ops) {
        if (!left.some((op) => op.effectId === effectId)) unsettled.get(effectId)?.delete(edit);
      }
      edit.ops = left;
    }
  },

  recordLeft: (ops) => {
    const left = ops.flatMap(({ op, effectId, to }): readonly EffectOp[] => {
      const [wanted, here] = [to && onItemNow(to), find(effectId)];
      // One that is not there is not left behind: the edit that was to add it was
      // refused too. One that is still being put right is a step only if that is
      // refused as well, and is said then. See `sayItStays`.
      if (here === null || owed.has(effectId)) return NONE;
      const isThere = wanted !== null && difference(wanted, here) === null;
      return isThere ? NONE : [{ op, effectId, from: wanted, to: here }];
    });
    return left.map((op) => recordEffectLeft(...nameOf(op), op)).includes(true);
  },

  countUnheard: (effectIds) => {
    const { items } = useWorkspace.getState().set;
    return useSetEffects.getState().effects.filter((effect) => {
      const item = items.find(({ id }) => id === effect.setItemId);
      const { startSeconds, durationSeconds } = effect;
      const isOutside =
        startSeconds >= (item?.outSeconds ?? Infinity) ||
        startSeconds + durationSeconds <= (item?.inSeconds ?? 0);
      return effectIds.has(effect.id) && isOutside;
    }).length;
  },

  areOff: async (itemId) => {
    // Those on a song that is being taken out come back if that is refused, and so
    // does one that is being deleted.
    const isAsked = (id: string) => (unsettled.get(id)?.size ?? 0) > 0;
    const staying = [...everyEffect().map(({ id }) => id), ...[...unsettled.keys()].filter(isAsked)];
    const open = [...saving.keys()];
    for (;;) {
      const runs = open.flatMap((id) => saving.get(id)?.running ?? []);
      if (runs.length === 0) break;
      await Promise.all(runs);
    }
    return !staying.some((id) => {
      const isUnheard = open.includes(id) && unheard.has(id);
      return isUnheard || rows.get(id)?.setItemId === itemId;
    });
  },

  bringOff: async (itemId) => {
    const mayBeOnIt = (id: string) => {
      const here = wantedRow(id);
      const isElsewhere = here !== null && here.setItemId !== itemId;
      return isElsewhere && rows.has(id) && unheard.get(id) === null;
    };
    const ids = [...unheard.keys()].filter(mayBeOnIt);
    putRight(ids);
    for (;;) {
      const open = ids.flatMap((id) => saving.get(id)?.asking ?? []);
      if (open.length === 0) break;
      await Promise.all(open);
    }
    // One that is on its way to a song that is still to be added may be waiting
    // for the very removal this is for. It is sent after that in any case, and
    // is given a new row then if it has lost the one it had.
    return !ids.some((id) => mayBeOnIt(id) && !saving.has(id));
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
    for (const id of returning) if (idNow(id) === itemId) returning.delete(id);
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
      // It may have left the song before that was taken out, without anybody
      // saying so. The row is asked for first, and a new one made if it is gone.
      if (unheard.get(id) === null) continue;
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

    for (const { id } of back) {
      // One that is owed its way back is said by itself, and has a step of its own.
      if (!owed.has(id)) restoring.add(id);
      madeAfter.delete(id);
    }
    const ids = back.map(({ id }) => id);
    await Promise.all(saveTogether(ids).values());
    // One that has a row was made, and what was refused is a change made to it
    // since. That has been said.
    for (const id of ids) restoring.delete(id);
    const missing = ids.filter((id) => unmade.delete(id));
    const lost = missing.length;
    for (const id of missing) {
      forgetUnsettled(id);
      settleAll(id);
    }
    if (lost === 0) return null;
    return `Put ${titleOn(itemId)} back, but could not restore ${
      lost === back.length ? (lost === 1 ? "its effect" : "its effects") : `${lost} of its effects`
    }.`;
  },

  endReturn: () => returning.clear(),

  split: (itemId, secondId, atSeconds) =>
    useSetEffects
      .getState()
      .effects.filter((effect) => effect.setItemId === itemId)
      .flatMap((from): readonly EffectOp[] => {
        const { first, second } = splitEffect(from, atSeconds);
        const op = "changeEffect";
        if (second === null) return NONE;
        const to = { ...from, ...second, setItemId: secondId } as SetEffect;
        if (first === null) return [{ op, effectId: from.id, from, to }];

        const cut = { op, effectId: from.id, from, to: { ...from, ...first } as SetEffect } as const;
        // Left there by a split that was refused, when it could not be deleted.
        const isThere = useSetEffects
          .getState()
          .effects.some((effect) => effect.kind === to.kind && difference(effect, to) === null);
        if (isThere) return [cut];

        const id = newId();
        const now = new Date().toISOString();
        return [
          cut,
          { op, effectId: id, from: null, to: { ...to, id, createdAt: now, updatedAt: now } },
        ];
      }),

  isAnyUnheard: () => unheard.size > 0,

  isSavingOn: (itemId) => {
    const isOn = (effect: SetEffect | null | undefined) =>
      effect != null && idNow(effect.setItemId) === itemId;
    const open = [...saving.keys()];
    return (
      open.some((id) => isOn(rows.get(id)) || isOn(find(id))) ||
      // One of a group can have been answered for, and still be put back with the others.
      open.flatMap(unsettledOf).some(({ ops }) =>
        ops.some(({ effectId, from, to }) => [from, to, find(effectId)].some(isOn)),
      )
    );
  },

  join: (firstId, secondId) =>
    useSetEffects
      .getState()
      .effects.filter((effect) => effect.setItemId === secondId)
      .map((from) => ({
        op: "changeEffect",
        effectId: from.id,
        from,
        to: { ...from, setItemId: firstId } as SetEffect,
      })),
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
