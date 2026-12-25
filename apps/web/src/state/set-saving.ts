/**
 * Saving the open set: its songs, and the effects on them.
 *
 * An edit is on screen at once, and is told to the server here. All of them wait
 * in one line and go one at a time. So there are only ever two versions of the
 * set to think of: `there`, which is what the server last said it has, and that
 * with the edits in the line made to it, which is what is on screen.
 *
 * ## What is sent
 *
 * What to send is worked out when an edit's turn comes, from what it changes and
 * from `there` (`editsFor`). A song that is dragged or trimmed, an effect that is
 * nudged and one thing that is added go to their own routes. Everything that
 * takes more than one edit, and a song that is taken out, goes as one list that is
 * done whole or not at all (ADR-0020), and says how each row was last seen. So no
 * step is ever half done, and nothing has to be put right afterwards.
 *
 * ## When no answer comes
 *
 * The edit stays on screen, and is sent again after a pause that grows. As a list,
 * whichever way it went first: a route of its own is not told what it expects.
 * So it cannot be done twice. The second is refused for finding the set another
 * one, and the refusal brings the set. If that is what the edit would have left
 * (`madeBy`), the first had arrived, and it is done.
 *
 * ## When the answer is no
 *
 * The edit is taken back, the set is shown as the server has it, and the edits
 * behind it in the line stay as long as they still fit that (`holds`). So do the
 * steps back and forward: see `stacksOn`. One message says all of it. Nothing is
 * tried again by itself.
 */

import { adaptSet, adaptSetItem, mergeTracks } from "../lib/adapt.js";
import { ApiError } from "../lib/api.js";
import {
  MAX_SET_EDITS,
  SetEditsError,
  addSetItem,
  applySetEdits,
  getSet,
  reorderSetItem,
  trimSetItem,
  type SetDetail,
  type SetEdit,
} from "../lib/set-api.js";
import {
  createSetEffect,
  deleteSetEffect,
  listSetEffects,
  updateSetEffect,
  type SetEffect,
} from "../lib/set-effects-api.js";
import type { WorkspaceSetItem } from "../lib/workspace-data.js";
import {
  applied,
  editsFor,
  holds,
  inverse,
  isSameSet,
  madeBy,
  named,
  sentAsOne,
  straysOf,
  withPlacesFor,
  type SetChange,
  type SetRows,
} from "./set-change.js";
import {
  NotAskedError,
  announceOnce,
  applySetName,
  byAge,
  closeSet,
  forgetHistoryEntry,
  handOver,
  idNow,
  inTime,
  isNotFound,
  mayBeDone,
  nameRow,
  reasonOf,
  setIsQuiet,
  settleSaveState,
  stopStandingIn,
  titleOf,
  touchesSet,
  trackSelectedIn,
  useWorkspace,
  type HistoryEntry,
  type WorkspaceState,
} from "./workspace.js";

/** What is said of an edit that could not be saved. */
export interface Words {
  /** "join Opus", to go after "Could not". */
  readonly attempt: string;
  /** What is so instead, "it is still in two parts", or null when that goes without saying. */
  readonly instead?: string | null;
  /** How to try it again, as a sentence, or null when it cannot be done any more. */
  readonly again?: () => string | null;
}

/** One edit in the line. */
interface Job {
  change: SetChange;
  readonly words: Words;
  /** The entry of the undo stack that it saves, or null for a step back or forward. */
  readonly entryId: number | null;
  /** That step. */
  readonly step: { readonly direction: "undo" | "redo"; readonly entry: HistoryEntry } | null;
  /** The last edit made before it, or by it. Newer ones were made on top of it. */
  readonly since: number;
  /**
   * Whether it cuts a song in two, or makes one of two parts. What is done to the
   * song after that is done to another one than there was, so none of it stands
   * when this is refused.
   */
  readonly isCut: boolean;
  /** Whether it has been sent and not been answered. It may have been done. */
  isUnheard: boolean;
  /** Hears whether it was done. */
  readonly hear: (isDone: boolean) => void;
}

/** Something else that is to be told to the set in its turn: its name. */
interface Errand {
  readonly run: () => Promise<void>;
  readonly hear: (isDone: boolean) => void;
}

/** The line, with the one that is being sent at its head. */
let line: (Job | Errand)[] = [];

/** The set as the server has it. Only to be asked while there is a line: see `add`. */
let there: SetRows = { items: [], effects: [] };

/** Counts every write to the set, as the server does. Null until that has said it. */
let version: number | null = null;

/** The rows of the effects that were made here, by the id they have on screen. */
const effectRows = new Map<string, string>();

/** Whether the server may have something else than `there`, so that the set is to be read. */
let isDoubted = false;
let isReading = false;

/** Whether the last try came to nothing, and the next one is waited for. */
let isStuck = false;

/** Between two tries, while the server is away. */
const PAUSE_MS = { first: 1_000, most: 30_000 };
let pause = PAUSE_MS.first;

/** Which set is open, counting up. What was sent for another is not heard of here. */
let opened = 0;
let isAtWork = false;

/** The last edit that was saved, or as much of it as was, when it is made in several goes. */
let saved: { readonly entryId: number; readonly change: SetChange } | null = null;

/** What the store of the effects does for this one: it cannot be imported back. */
export interface EffectClips {
  readonly shown: () => readonly SetEffect[];
  readonly show: (effects: readonly SetEffect[]) => void;
  /** Whether every effect of the set is known here. */
  readonly areKnown: () => boolean;
  /** Reads them, again if that has failed before. Resolves to why they are not known now. */
  readonly learn: () => Promise<unknown>;
}

let clips: EffectClips | null = null;

/** Called once, by the store of the effects. */
export function connectEffects(effects: EffectClips): void {
  clips = effects;
}

/** The set as it is on screen. */
export const setNow = (): SetRows => ({
  items: useWorkspace.getState().set.items,
  effects: clips?.shown() ?? [],
});

/** The effects that go with the songs that are being shown, until they are on screen. */
let coming: readonly SetEffect[] | null = null;

const isSameSong = (a: WorkspaceSetItem, b: WorkspaceSetItem): boolean =>
  a.id === b.id &&
  a.trackId === b.trackId &&
  (a.notes ?? null) === (b.notes ?? null) &&
  (a.inSeconds ?? null) === (b.inSeconds ?? null) &&
  (a.outSeconds ?? null) === (b.outSeconds ?? null);

/** Shows the songs and their effects as one, along with anything else that has changed. */
export function showSet(
  { items, effects }: SetRows,
  others: (state: WorkspaceState) => Partial<WorkspaceState> = () => ({}),
): void {
  coming = effects;
  try {
    useWorkspace.setState((state) => {
      const held = new Map(state.set.items.map((item) => [item.id, item]));
      const next = items.map((item) => {
        const here = held.get(item.id);
        return here !== undefined && isSameSong(here, item) ? here : item;
      });
      const isAsIs =
        next.length === state.set.items.length &&
        next.every((item, index) => item === state.set.items[index]);
      return {
        ...(isAsIs
          ? {}
          : {
              set: { ...state.set, items: next },
              selectedTrackId: trackSelectedIn(state, next),
            }),
        ...others(state),
      };
    });
  } finally {
    coming = null;
  }
  clips?.show(effects);
}

/** The songs of the open set have changed on screen, and nobody else has been told of it. */
export function showEffectsOnSongs(): void {
  const { items, effects } = setNow();
  const isIn = new Set(items.map(({ id }) => id));
  clips?.show(coming ?? effects.filter(({ setItemId }) => isIn.has(setItemId)));
}

/* ------------------------------------------------------------ the line -- */

/** Whether an edit to the set is unsent or unanswered. */
export const hasUnsavedEdits = (): boolean => line.length > 0;

/** The same, or it is not known what the server has, and the set is to be read. */
export const isSetOpen = (): boolean => line.length > 0 || isDoubted || isReading;

/** Whether the server does not answer, and is tried again after a pause. */
export const isSetStuck = (): boolean => isStuck;

/** Whether every effect in the set is known here. */
export const areEffectsKnown = (): boolean => clips?.areKnown() ?? true;

let waiting: (() => void)[] = [];

/** Resolves when there is news of what is being saved. */
export const nextAnswer = (): Promise<void> => new Promise((resolve) => waiting.push(resolve));

function tellWaiting(): void {
  const all = waiting;
  waiting = [];
  for (const hear of all) hear();
}

/** Has the set read before anything else is sent: what the server has of it is not known. */
export function doubtSet(): void {
  isDoubted = true;
  void work();
}

/** Another set has been opened, or none is. */
export function startOver(): void {
  const left = line;
  opened += 1;
  line = [];
  version = null;
  effectRows.clear();
  saved = null;
  isDoubted = false;
  isReading = false;
  isStuck = false;
  isAtWork = false;
  pause = PAUSE_MS.first;
  for (const { hear } of left) hear(false);
  tellWaiting();
}

/** The version of the set that has been opened, where it was read with it. */
export function knowVersion(read: number | undefined): void {
  version = read ?? null;
}

function add(one: Job | Errand, before: SetRows): void {
  // With nothing open, what is on screen is what the server has.
  if (line.length === 0) there = before;
  line.push(one);
  void work();
}

/**
 * Has an edit saved that is on screen already. `before` is the set it was made
 * to. Resolves to whether the server has taken it. Why not has been said.
 */
export function saveEdit(
  change: SetChange,
  before: SetRows,
  about: Pick<Job, "words" | "entryId" | "step" | "since" | "isCut">,
): Promise<boolean> {
  return new Promise((hear) => {
    const last = line.at(-1);
    const isWaiting = last !== undefined && last !== line[0] && "change" in last;
    // A held key asks for a dozen of these, and only the last of them has to be sent.
    if (isWaiting && about.entryId !== null && last.entryId === about.entryId) {
      line[line.length - 1] = {
        ...last,
        ...about,
        change: sentAsOne(named(last.change), named(change)),
        hear: (isDone) => {
          last.hear(isDone);
          hear(isDone);
        },
      };
      return;
    }
    add({ ...about, change, isUnheard: false, hear }, before);
  });
}

/** Runs something else that changes the set in its turn. It says itself how that went. */
export const inSetTurn = (send: () => Promise<boolean>): Promise<boolean> =>
  new Promise((hear) => {
    const run = async () => {
      const isDone = await send();
      if (isDone && version !== null) version += 1;
      hear(isDone);
    };
    add({ run, hear }, setNow());
  });

/** Sees to the line until there is nothing left to do. */
async function work(): Promise<void> {
  if (isAtWork) return;
  isAtWork = true;
  const set = opened;
  // So that whoever adds to the line is done with what goes with it.
  await Promise.resolve();
  if (set !== opened) return;
  while (isSetOpen()) {
    const [first] = line;
    if (isDoubted || first === undefined) await look();
    else if ("run" in first) {
      await first.run();
      if (set === opened) line.shift();
    } else await send(first);
    if (set !== opened) return;
    settleSaveState();
    tellWaiting();
    if (isStuck) {
      await new Promise((resolve) => setTimeout(resolve, pause));
      if (set !== opened) return;
      pause = Math.min(2 * pause, PAUSE_MS.most);
    }
  }
  isAtWork = false;
  setIsQuiet();
  tellWaiting();
}

/** There was an answer. */
function isAnswered(): void {
  isStuck = false;
  pause = PAUSE_MS.first;
}

/* ------------------------------------------------------------- sending -- */

async function send(job: Job): Promise<void> {
  const { setId } = useWorkspace.getState();
  const set = opened;
  if (setId === null) return;

  const rowOf = (id: string) => effectRows.get(id) ?? id;
  let change = named(job.change);
  let edits = editsFor(change, there, rowOf);
  const isList = () => {
    const [edit] = edits;
    const isNoted = edit?.op === "updateItem" && "notes" in edit.changes;
    return job.isUnheard || edits.length > 1 || edit?.op === "removeItem" || isNoted;
  };
  // A list says what is on the songs that it touches, and a song that is taken out
  // takes that along: an undo could not put back what was never read.
  if (isList() && clips !== null && !areEffectsKnown()) {
    const error = await clips.learn();
    if (set !== opened) return;
    if (!areEffectsKnown()) {
      if (isNotFound(error)) return setIsGone();
      if (mayBeDone(error) || job.isUnheard) {
        isStuck = true;
        return;
      }
      const reason = `The effects in this set could not be read.${reasonOf(error)}`;
      return refuse(job, new Error(reason));
    }
    isAnswered();
    change = named(job.change);
    edits = editsFor(change, there, rowOf);
  }
  if (edits.length === 0) return done(job, there);
  if (edits.length > MAX_SET_EDITS) {
    const most = `No more than ${MAX_SET_EDITS} changes can be saved at once.`;
    return refuse(job, new NotAskedError(most));
  }

  const isNew = edits.every(({ op }) => op === "addItem" || op === "addEffect");
  if (isList() && isNew && version === null) {
    isDoubted = true;
    return;
  }
  try {
    if (isList()) {
      const expected = isNew ? version : null;
      const answer = await inTime(() => applySetEdits(setId, edits, expected), "set", true);
      if (set !== opened) return;
      isAnswered();
      return done(job, answer, new Map(Object.entries(answer.ids)));
    }
    // Asked again when it is answered: the effects can have been read meanwhile.
    const wanted = () => applied(change, there);
    const [now, got] = await inTime(
      () => sendAlone(setId, edits[0]!, wanted, rowOf),
      "set",
      true,
    );
    if (set !== opened) return;
    isAnswered();
    if (version !== null) version += 1;
    done(job, now, got);
  } catch (error) {
    if (set !== opened) return;
    const isBusy = error instanceof SetEditsError && error.code === "busy";
    if (mayBeDone(error) || isBusy) {
      job.isUnheard ||= !isBusy;
      isStuck = true;
      return;
    }
    const now = await whatIsThere(job, setId, error);
    if (set !== opened) return;
    if (now === "away") {
      isStuck = true;
      return;
    }
    isAnswered();
    if (now === "gone") return setIsGone();
    const got = job.isUnheard && now !== null ? madeBy(change, there, now.rows) : null;
    // The first one had arrived.
    if (got !== null) return done(job, now!.detail, got);
    // It may have been done before it was refused, and then the set is another one.
    if (now === null && (job.isUnheard || isNotFound(error))) isDoubted = true;
    refuse(job, error, now, edits);
  }
}

/** The set as it was when an edit was refused, where that is known or has to be. */
async function whatIsThere(
  job: Job,
  setId: string,
  error: unknown,
): Promise<Read | "gone" | "away" | null> {
  const current = error instanceof SetEditsError ? error.current : null;
  if (current !== null) return { rows: asShown(current), detail: current };
  // Another window has taken something away, and what else is not known. Or an
  // earlier try got there, and this one was turned down for something else.
  if (!isNotFound(error) && !job.isUnheard) return null;
  try {
    return await read(setId);
  } catch (reason) {
    if (isNotFound(reason)) return "gone";
    return mayBeDone(reason) ? "away" : null;
  }
}

/**
 * Sends one edit to the route of its own that it has. Resolves to the set as the
 * server has it after that, from what was asked for and what it stored, and to the
 * row that a new one got.
 */
async function sendAlone(
  setId: string,
  edit: SetEdit,
  wanted: () => SetRows,
  rowOf: (effectId: string) => string,
): Promise<readonly [SetRows, ReadonlyMap<string, string>?]> {
  const { items, effects } = wanted();
  const placeOf = (id: string) => items.findIndex((item) => item.id === id);
  const withSong = (id: string, row: SetRows["items"][number]): SetRows => {
    const now = wanted();
    return {
      items: now.items.map((item) => (item.id === id ? row : item)),
      effects: now.effects.map((held) =>
        held.setItemId === id ? { ...held, setItemId: row.id } : held,
      ),
    };
  };
  const withEffect = (id: string, row: SetEffect): SetRows => {
    const now = wanted();
    return { ...now, effects: now.effects.map((held) => (held.id === id ? { ...row, id } : held)) };
  };

  switch (edit.op) {
    case "addItem": {
      const id = edit.ref!;
      const { inSeconds, outSeconds, ...song } = edit.item;
      const points = { ...(inSeconds ? { inSeconds } : {}), ...(outSeconds ? { outSeconds } : {}) };
      const row = adaptSetItem(
        await addSetItem(setId, { ...song, ...points, position: placeOf(id) }),
      );
      return [withSong(id, row), new Map([[id, row.id]])];
    }
    case "moveItem": {
      const id = edit.itemId as string;
      await reorderSetItem(setId, id, placeOf(id));
      return [wanted()];
    }
    case "updateItem": {
      const id = edit.itemId as string;
      const { inSeconds = null, outSeconds = null } = items[placeOf(id)]!;
      return [withSong(id, adaptSetItem(await trimSetItem(setId, id, { inSeconds, outSeconds })))];
    }
    case "addEffect": {
      const id = edit.ref!;
      const asked = effects.find((held) => held.id === id)!;
      const row = await createSetEffect(setId, asked);
      return [withEffect(id, row), new Map([[id, row.id]])];
    }
    case "updateEffect": {
      const { id } = effects.find((held) => rowOf(held.id) === edit.effectId)!;
      const changes = edit.changes as Parameters<typeof updateSetEffect>[2];
      return [withEffect(id, await updateSetEffect(setId, rowOf(id), changes))];
    }
    case "removeEffect":
      // Gone already is what was asked for.
      await deleteSetEffect(setId, edit.effectId as string).catch((error: unknown) => {
        if (!isNotFound(error)) throw error;
        // And nothing was written, or something that is not known here.
        version = null;
      });
      return [wanted()];
    case "removeItem":
      throw new Error("A song is taken out with a list.");
  }
}

/**
 * Has a song that is taken out take the effects along that were read since. The
 * step back is to bring them back with it.
 */
function withAllOnIt(job: Job): void {
  const { items, effects } = job.change;
  const gone = new Set(named(job.change).items.flatMap(({ id, to }) => (to === null ? [id] : [])));
  const known = new Set(effects.map(({ id }) => id));
  const others = there.effects
    .filter(({ id, setItemId }) => gone.has(setItemId) && !known.has(id))
    .map((from) => ({ id: from.id, from, to: null, order: null }));
  if (others.length === 0) return;
  job.change = { items, effects: [...effects, ...others] };
  const direction = job.step?.direction ?? "redo";
  const more = { items: [], effects: others };
  const { effects: added } = direction === "undo" ? inverse(more) : more;
  const about = job.step?.entry.id ?? job.entryId;
  const complete = (entry: HistoryEntry): HistoryEntry =>
    entry.id === about
      ? { ...entry, change: { ...entry.change, effects: [...entry.change.effects, ...added] } }
      : entry;
  useWorkspace.setState(({ past, future }) => ({
    past: past.map(complete),
    future: future.map(complete),
  }));
}

/* ------------------------------------------------------------- reading -- */

type Contents = SetDetail & { readonly effects?: readonly SetEffect[] };

/** The set as the server has it, and all it said of it. */
interface Read {
  readonly rows: SetRows;
  readonly detail: Contents;
}

/** What the server says it has, by the ids that the effects have on screen. */
function asShown(detail: Contents, got: ReadonlyMap<string, string> = new Map()): SetRows {
  const { items } = adaptSet(detail).set;
  // They were never read in the first place, and that is what will show them.
  if (detail.effects === undefined || !areEffectsKnown()) {
    return { items, effects: there.effects };
  }
  const known = new Map([...effectRows, ...got].map(([id, row]) => [row, id]));
  const effects = [...detail.effects]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map((row) => ({ ...row, id: known.get(row.id) ?? row.id }));
  return { items, effects };
}

async function read(setId: string): Promise<Read> {
  const [detail, effects] = await Promise.all([
    inTime(() => getSet(setId)),
    clips !== null && areEffectsKnown() ? inTime(() => listSetEffects(setId)) : undefined,
  ]);
  const all = effects === undefined ? detail : { ...detail, effects };
  return { rows: asShown(all), detail: all };
}

/** Reads the set, and shows what the server has where that is not what is here. */
async function look(): Promise<void> {
  const { setId } = useWorkspace.getState();
  const set = opened;
  isDoubted = false;
  if (setId === null) return;
  if (line.length === 0) there = setNow();
  isReading = true;
  try {
    const now = await read(setId);
    // An answer that came too late may be from after it.
    if (set !== opened || isDoubted) return;
    isAnswered();
    showName(setId, now.detail);
    const [first] = line;
    if (first !== undefined && "change" in first && first.isUnheard) {
      const change = named(first.change);
      const got = madeBy(change, there, now.rows);
      if (got !== null) return done(first, now.detail, got);
      if (!holds(change, now.rows)) return refuse(first, null, now);
    }
    const { isOther, isLost, taken } = take(now.rows, now.detail, null);
    if (!isOther && taken === 0) return;
    const { announce, announceFailure } = useWorkspace.getState();
    const rest = `${andTaken(taken)}${isLost ? LOST : ""}`;
    const text = "The server has the set differently from how it was shown here, so it was read again.";
    if (rest === "") announce(text);
    else announceFailure(`${text}${rest}`);
  } catch (error) {
    if (set !== opened) return;
    if (isNotFound(error)) return setIsGone();
    isDoubted = true;
    isStuck = true;
  } finally {
    if (set === opened) isReading = false;
  }
}

function setIsGone(): void {
  const { set, announceFailure } = useWorkspace.getState();
  closeSet();
  announceFailure(
    `${set.name} is no longer there: it has been deleted, so it was closed. Open another set, or create one.`,
  );
}

function showName(setId: string, { set: { name } }: SetDetail): void {
  const { set, announceFailure } = useWorkspace.getState();
  if (set.name === name) return;
  applySetName(setId, name);
  announceFailure(
    `The server has this set under the name ${name}, so that is what it is called here now.`,
  );
}

/** The effects of the open set have been read for the first time. */
export function effectsAreRead(effects: readonly SetEffect[]): void {
  there = { ...there, effects };
  for (const job of line) if ("change" in job) withAllOnIt(job);
  let rows = there;
  for (const job of line) if ("change" in job) rows = applied(named(job.change), rows);
  clips?.show(rows.effects);
}

/* ------------------------------------------------------- what came of it -- */

const LOST = " Undo cannot take back your earlier changes to that part.";

const andTaken = (count: number): string => {
  if (count === 0) return "";
  return count === 1
    ? " What you have done to it since is taken back as well."
    : ` The ${count} things you have done to it since are taken back as well.`;
};

/**
 * The server has done an edit. `now` is the set as it has it, or all that it says
 * of it, with the rows that the new ones `got`.
 */
function done(
  job: Job,
  now: SetRows | Contents,
  got: ReadonlyMap<string, string> = new Map(),
): void {
  const change = named(job.change);
  const wanted = applied(change, there);
  for (const { id } of change.items) if (got.has(id)) nameRow(id, got.get(id)!);
  for (const { id } of change.effects) if (got.has(id)) effectRows.set(id, got.get(id)!);
  if (job.entryId !== null) {
    const isMore = saved?.entryId === job.entryId;
    saved = { entryId: job.entryId, change: isMore ? sentAsOne(saved!.change, change) : change };
  }
  line.shift();
  // As it was to be, by the ids that the server has given.
  there = {
    items: wanted.items.map((item) => ({ ...item, id: idNow(item.id) })),
    effects: wanted.effects.map((effect) => ({ ...effect, setItemId: idNow(effect.setItemId) })),
  };
  const detail = "set" in now ? now : null;
  const { isOther, isLost, taken } = take(detail ? asShown(detail) : (now as SetRows), detail, null);
  if (isOther || taken > 0) {
    const { announce, announceFailure } = useWorkspace.getState();
    const text = `Another window has changed the set too, so it is shown as it is there now.${andTaken(taken)}`;
    if (isLost) announceFailure(`${text}${LOST}`);
    else announce(text);
  }
  announceOnce(job.words.attempt, null);
  job.hear(true);
}

/** The server has turned an edit down. Takes it back, and says so. */
function refuse(
  job: Job,
  error: unknown,
  now: Read | null = null,
  edits: readonly SetEdit[] = [],
): void {
  const { announce } = useWorkspace.getState();
  const rows = now?.rows ?? there;
  const lacking = songLacking(error, edits, rows);
  const isHopeless = lacking !== null || isWrong(error);
  const why = now === null ? lacking : (lacking ?? whatChanged(job, error, edits, there, rows));
  line.shift();
  const { isOther, isLost, taken } = take(rows, now?.detail ?? null, job, isHopeless);

  // What was said when it was shown is not so any more.
  announce(null);
  const { attempt, instead, again } = job.words;
  const { step } = job;
  const { past, future } = useWorkspace.getState();
  const stack = step?.direction === "undo" ? past : future;
  const at = step === null ? -1 : stack.findIndex(({ id }) => id === step.entry.id);
  const button = step?.direction === "undo" ? "Undo" : "Redo";
  const isLeft = isStillThere(job.change, setNow());
  const next = () => {
    if (step === null) {
      const canAgain = why !== null && isLeft && !isHopeless;
      const more = canAgain ? "Do it again if you still want that." : null;
      const sentence = again === undefined ? more : again();
      return sentence === null ? "" : ` ${sentence}`;
    }
    if (at === -1) return ` It can no longer be ${button === "Undo" ? "undone" : "redone"}.`;
    if (at === stack.length - 1) {
      const isUntouched = !isOther && taken === 0 && !job.isUnheard;
      return ` ${isUntouched ? "Nothing changed; " : ""}${button} will try it again.`;
    }
    return " What you have done since is kept, and Undo takes that back first.";
  };
  const text = [
    why !== null
      ? `Could not ${attempt}: ${why}.`
      : `Could not ${attempt}${instead && !isOther && isLeft ? `, so ${instead}` : ""}.${reasonOf(error)}`,
    isOther ? " The set is shown as it is there now." : "",
    andTaken(taken),
    next(),
    isLost ? LOST : "",
  ].join("");
  announceOnce(attempt, text);
  job.hear(false);
}

/** Whether the server would not take an edit at any time, whatever becomes of the set. */
const isWrong = (error: unknown): boolean =>
  error instanceof NotAskedError ||
  (error instanceof ApiError && [400, 413, 422].includes(error.status));

/** The song that was to go in the set and is not in the library any more, as a reason. */
function songLacking(error: unknown, edits: readonly SetEdit[], now: SetRows): string | null {
  if (!(error instanceof SetEditsError) || !isNotFound(error)) return null;
  const edit = edits[error.index ?? -1];
  if (edit?.op !== "addItem") return null;
  // It can be the song that it was to come after that is gone.
  const { after } = edit;
  if (typeof after === "string" && !now.items.some(({ id }) => id === after)) return null;
  return `${titleOf(useWorkspace.getState(), edit.item.trackId)} is no longer in your library`;
}

/** Whether there still is something that the same change could be made to. */
function isStillThere(change: SetChange, { items, effects }: SetRows): boolean {
  const { items: songs, effects: moved } = named(change);
  // On one that is there, or that comes with it.
  const hasSong = (id: string | undefined) =>
    id === undefined || [...items, ...songs].some((item) => item.id === id);
  const were = [...songs, ...moved].filter(({ from }) => from !== null).map(({ id }) => id);
  const are = were.filter((id) => [...items, ...effects].some((row) => row.id === id));
  return (
    (were.length === 0 || are.length > 0) && moved.every(({ to }) => hasSong(to?.setItemId))
  );
}

/**
 * What another window has done, where that is why an edit was refused. Null when it
 * is not. Only that something has changed, when the list may have been done and
 * changed since: what was found then need not be what stood in the way.
 */
function whatChanged(
  job: Job,
  error: unknown,
  edits: readonly SetEdit[],
  before: SetRows,
  now: SetRows,
): string | null {
  const isList = error instanceof SetEditsError;
  const isChanged = isList && error.code === "changed";
  if (error !== null && !isChanged && (isList || !isNotFound(error))) return null;
  if (error === null || job.isUnheard) {
    return "another window has changed the set while it was being saved";
  }
  const edit = edits[isList ? (error.index ?? -1) : 0];
  const titleOn = (itemId: string | undefined) => {
    const item = before.items.find((held) => held.id === itemId);
    return titleOf(useWorkspace.getState(), item?.trackId ?? "");
  };
  const isGone = (itemId: unknown) =>
    typeof itemId === "string" && !now.items.some((item) => item.id === itemId);
  if (edit !== undefined && "effectId" in edit) {
    const row = before.effects.find(({ id }) => (effectRows.get(id) ?? id) === edit.effectId);
    const effect = `an effect on ${titleOn(row?.setItemId)}`;
    if (!now.effects.some(({ id }) => id === row?.id)) return `another window has removed ${effect}`;
    const onto = "changes" in edit ? edit.changes.setItemId : undefined;
    if (isGone(onto)) return `another window has taken ${titleOn(onto as string)} out of the set`;
    return `another window has changed ${effect} since`;
  }
  if (edit?.op === "addEffect" && isGone(edit.effect.setItemId)) {
    return `another window has taken ${titleOn(edit.effect.setItemId as string)} out of the set`;
  }
  if (edit === undefined || !("itemId" in edit)) return "another window has changed the set since";
  const id = edit.itemId as string;
  const title = titleOn(id);
  // The one that stays is the first of the two, and the one that goes the second.
  const isJoin = job.isCut && edits.some(({ op }) => op === "removeItem");
  const part = edit.op === "removeItem" ? "second" : "first";
  const song = isJoin ? `the ${part} part of ${title}` : title;
  const count = (rows: SetRows) => rows.effects.filter(({ setItemId }) => setItemId === id).length;
  if (isGone(id)) return `another window has taken ${song} out of the set`;
  switch (isList ? error.field : null) {
    case "inSeconds":
    case "outSeconds":
      return `another window has trimmed ${song} since`;
    case "notes":
      return `another window has changed the notes on ${song} since`;
    case "nextItemId":
      return `another window has changed what comes after ${song} since`;
    case "effectIds":
      return count(now) > count(before)
        ? `another window has put an effect on ${song} since`
        : `another window has taken an effect off ${song} since`;
    default:
      return `another window has changed ${song} since`;
  }
}

/**
 * Takes what the server has for the set, and shows it with the edits on it that
 * are still to be sent. `refused` is the one that has just been turned down. As a
 * step it can be tried again, unless that `isHopeless`: left on top, it would be in
 * the way of every edit before it.
 */
function take(
  now: SetRows,
  detail: Contents | null,
  refused: Job | null,
  isHopeless = false,
): { readonly isOther: boolean; readonly isLost: boolean; readonly taken: number } {
  if (detail !== null) version = detail.set.version;
  const isOther = !isSameSet(there, now);
  const itemTracks = detail === null ? [] : adaptSet(detail).itemTracks;
  there = now;
  // An edit that says the same thing again stands, and starts from where the
  // refused one did.
  let gone = refused === null || refused.isCut ? null : named(refused.change);
  const without = (change: SetChange): SetChange => {
    if (gone === null) return change;
    const [items, effects] = [
      handOver(gone.items, change.items),
      handOver(gone.effects, change.effects),
    ];
    gone = { items: items.left, effects: effects.left };
    return { items: items.newer, effects: effects.newer };
  };

  let rows = now;
  let strays = refused === null ? [] : straysOf(named(refused.change));
  const taken: Job[] = [];
  line = line.filter((job) => {
    if (!("change" in job)) return true;
    const change = withPlacesFor(strays, named(job.change));
    const fits = [without(change), change].find((one) => holds(one, rows));
    job.change = fits ?? change;
    strays = straysAfter(strays, job.change, fits !== undefined);
    if (fits === undefined) {
      taken.push(job);
      return false;
    }
    rows = applied(fits, rows);
    return true;
  });

  const failed = refused === null ? taken : [...taken, refused];
  if (isHopeless) forgetHistoryEntry(refused?.step?.entry.id ?? null);
  else if (refused !== null) putBack(refused);
  for (const { change } of failed) stopStandingIn(change.items);
  const isLost = (isOther || failed.length > 0) && stacksOn(rows, refused, failed);
  showSet(rows, ({ tracks }) => {
    const held = new Set(tracks.map(({ id }) => id));
    const missing = itemTracks.filter(({ id }) => !held.has(id));
    return missing.length === 0 ? {} : { tracks: mergeTracks(tracks, missing) };
  });
  for (const job of taken) job.hear(false);
  return { isOther, isLost, taken: taken.length };
}

/** The same after one more edit, that stands or that is taken back too. */
const straysAfter = (
  strays: ReturnType<typeof straysOf>,
  change: SetChange,
  isStanding: boolean,
): ReturnType<typeof straysOf> => {
  const own = straysOf(change);
  if (!isStanding) return [...strays, ...own];
  return strays.filter(({ id }) => !own.some((row) => row.id === id));
};

/** Puts the entry of a refused step back on the stack that it came from. */
function putBack({ step, since }: Job): void {
  if (step === null) return;
  const { direction, entry } = step;
  useWorkspace.setState((state) => {
    const [past, future] = [state.past, state.future].map((entries) =>
      entries.filter(({ id }) => id !== entry.id),
    ) as [HistoryEntry[], HistoryEntry[]];
    if (direction === "undo") return { past: byAge([...past, entry]), future };
    // A new edit is what empties the redo stack, and there has been one.
    const isCovered = past.some(({ id }) => id > since);
    return { past, future: isCovered ? future : [...future, entry] };
  });
}

/**
 * What there is of an edit that was made in several goes, a key that was held,
 * when one of them has failed: those that are saved and those still in the line.
 */
function restOf(entryId: number): SetChange | null {
  const goes = line.flatMap((job) =>
    "change" in job && job.entryId === entryId ? [named(job.change)] : [],
  );
  if (saved?.entryId === entryId) goes.unshift(named(saved.change));
  return goes.length === 0 ? null : goes.reduce(sentAsOne);
}

/**
 * Leaves the steps back and forward that still lead from the set as it is to
 * where they did, and drops the others. Returns whether any was dropped besides
 * those of the edits that `failed`.
 *
 * The newest leads back from what is there. The one before it leads back from
 * where that comes out, and so on. So each is tried on the set as it would be
 * when its turn came.
 */
function stacksOn(
  now: SetRows,
  refused: Job | null,
  failed: readonly Job[],
): boolean {
  const failedIds = new Set(failed.map(({ entryId }) => entryId));
  // What becomes of the step that was refused is said apart.
  const own = refused?.step?.entry.id;
  let gone = refused === null || refused.isCut ? null : named(refused.change);
  let isLost = false;

  const { past, future } = useWorkspace.getState();
  // Oldest first, as they were made: see `take`.
  let strays: ReturnType<typeof straysOf> = [];
  let unmet = [...failed].sort((a, b) => a.since - b.since);
  const standing = past.map((entry) => {
    if (!touchesSet(entry)) return entry;
    // The rows of a failed edit are astray for all that was made on top of it.
    const isFailed = failedIds.has(entry.id);
    for (const job of unmet.filter(({ since }) => since < entry.id)) {
      strays = straysAfter(strays, named(job.change), false);
    }
    unmet = unmet.filter(({ since }) => since >= entry.id);
    if (isFailed) return entry;
    let change = withPlacesFor(strays, named(entry.change));
    strays = straysAfter(strays, change, true);
    if (gone !== null && refused !== null && entry.id > refused.since) {
      const [items, effects] = [
        handOver(gone.items, change.items),
        handOver(gone.effects, change.effects),
      ];
      gone = { items: items.left, effects: effects.left };
      change = { items: items.newer, effects: effects.newer };
    }
    return { ...entry, change: { ...entry.change, ...change } };
  });

  let rows = now;
  const left: HistoryEntry[] = [];
  for (const entry of standing.reverse()) {
    if (!touchesSet(entry)) {
      left.unshift(entry);
      continue;
    }
    const hasFailed = failedIds.has(entry.id);
    const change = hasFailed ? restOf(entry.id) : named(entry.change);
    if (change === null || !holds(inverse(change), rows)) {
      isLost ||= !hasFailed && entry.id !== own;
      continue;
    }
    rows = applied(inverse(change), rows);
    left.unshift(hasFailed ? { ...entry, change: { ...entry.change, ...change } } : entry);
  }

  rows = now;
  const ahead: HistoryEntry[] = [];
  for (const entry of [...future].reverse()) {
    if (touchesSet(entry)) {
      const change = named(entry.change);
      if (!holds(change, rows)) {
        isLost ||= entry.id !== own;
        continue;
      }
      rows = applied(change, rows);
    }
    ahead.unshift(entry);
  }
  useWorkspace.setState({ past: left, future: ahead });
  return isLost;
}
