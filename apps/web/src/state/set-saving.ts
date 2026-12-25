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
 * from `there` (`editsFor`). It goes as one list that is done whole or not at all
 * (ADR-0020), and that says how what it changes was last seen. So no step is ever
 * half done, nothing has to be put right afterwards, and what another window has
 * done is not written over.
 *
 * ## When no answer comes
 *
 * The edit stays on screen, and is sent again after a pause that grows. It has a
 * key, the same each time, and the server does what comes with one key once. So it
 * cannot be done twice, whichever of the requests gets there first or last, and
 * nobody has to work out here whether it was done.
 *
 * ## When the answer is no
 *
 * The edit is taken back, the set is shown as the server has it, and the edits
 * behind it in the line stay as long as they still fit that (`holds`). So do the
 * steps back and forward: see `stacksOn`. One card says all of it, and names every
 * edit that is gone (`taken-back.ts`). Nothing is tried again by itself.
 */

import { adaptSet, mergeTracks } from "../lib/adapt.js";
import { ApiError, isUnauthenticated } from "../lib/api.js";
import {
  MAX_EFFECTS_PER_SET,
  SetEditsError,
  applySetEdits,
  getSet,
  type SetDetail,
  type SetEdit,
  type SetEditsResult,
} from "../lib/set-api.js";
import { listSetEffects, type SetEffect } from "../lib/set-effects-api.js";
import type { WorkspaceSetItem } from "../lib/workspace-data.js";
import {
  applied,
  editsFor,
  holds,
  inverse,
  isSameSet,
  named,
  sentAsOne,
  straysAfter,
  straysOf,
  withPlacesFor,
  type SetChange,
  type SetRows,
} from "./set-change.js";
import {
  NOTHING_LOST,
  SHOWN_AS_IT_IS,
  isSaved,
  lostText,
  namesOf,
  sayTakenBack,
  type Cause,
  type Lost,
  type Mention,
  type TakenBack,
} from "./taken-back.js";
import {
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
  /** What the server knows the edit by, however often it is sent. */
  readonly key: string;
  /** Which of the edits made here it is, counting up. */
  readonly made: number;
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

/** The rows of the effects that were made here, by the id they have on screen. */
const effectRows = new Map<string, string>();
const rowOf = (effectId: string): string => effectRows.get(effectId) ?? effectId;
/** Effects as the server has them, by the ids that they have on screen. */
function byIdHere(effects: readonly SetEffect[]): SetEffect[] {
  const here = new Map([...effectRows].map(([id, row]) => [row, id]));
  return effects.map((row) => ({ ...row, id: here.get(row.id) ?? row.id }));
}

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
/** How many edits have been made here, to any set. */
let made = 0;
let isAtWork = false;

/** The last edit that was saved, or as much of it as was, when it is made in several goes. */
let saved: { readonly entryId: number; readonly change: SetChange } | null = null;

/** The entry of the last undo that there was no room for in the set, until it is undone. */
let waitsForRoom: number | null = null;

/**
 * Whether an edit is still to be undone and has not been for want of room, so that
 * what makes room for it goes under it on the undo stack.
 */
export const isWaitingForRoom = (entryId: number): boolean => entryId === waitsForRoom;

/** The same edit has another place in the history now. */
export function waitForRoomAs(entryId: number): void {
  waitsForRoom = entryId;
}

/** What the store of the effects does for this one: it cannot be imported back. */
export interface EffectClips {
  readonly shown: () => readonly SetEffect[];
  readonly show: (effects: readonly SetEffect[]) => void;
  /** Whether every effect of the set is known here. */
  readonly areKnown: () => boolean;
  /** Told when they are, by an answer that came before they had been read. */
  readonly areHeardOf: () => void;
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
  effectRows.clear();
  saved = null;
  waitsForRoom = null;
  isDoubted = false;
  isReading = false;
  isStuck = false;
  isAtWork = false;
  pause = PAUSE_MS.first;
  for (const { hear } of left) hear(false);
  tellWaiting();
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
    made += 1;
    add({ ...about, key: crypto.randomUUID(), made, change, isUnheard: false, hear }, before);
  });
}

/** Runs something else that changes the set in its turn. It says itself how that went. */
export const inSetTurn = (send: () => Promise<boolean>): Promise<boolean> =>
  new Promise((hear) => {
    add({ run: () => send().then(hear), hear }, setNow());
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
    // What has to be known first is what became of an edit that is out.
    const isOut = first !== undefined && "change" in first && first.isUnheard;
    if (first === undefined || (isDoubted && !isOut)) await look();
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

  const edits = editsFor(named(job.change), there, rowOf, areEffectsKnown());
  if (edits.length === 0) return done(job);
  try {
    const answer = await inTime(() => applySetEdits(setId, job.key, edits));
    if (set !== opened) return;
    isAnswered();
    done(job, answer);
  } catch (error) {
    if (set !== opened) return;
    const refusal = error instanceof SetEditsError ? error : null;
    // Who turns this one away before it gets there knows nothing of the one before it.
    const isUnheard = mayBeDone(error) || (refusal === null && job.isUnheard);
    if (isUnheard || refusal?.code === "busy") {
      job.isUnheard ||= isUnheard;
      isStuck = true;
      return;
    }
    isAnswered();
    if (refusal !== null && isNotFound(refusal) && refusal.index === null) return setIsGone();
    const news = [refuse(job, error, edits)];
    // Whoever is signed out is turned away whatever it is, so the rest need not ask.
    while (isUnauthenticated(error) && line[0] !== undefined && "change" in line[0]) {
      news.push(refuse(line[0], error));
    }
    sayTakenBack(news, made);
  }
}

/**
 * Has the step back from a song that was taken out bring back what was on it then.
 * That can be more than was known here, or another: the server has said what it was.
 */
function keepRemoved(job: Job, { effects }: SetEditsResult["removed"]): void {
  if (effects.length === 0) return;
  const gone = new Map(byIdHere(effects).map((row) => [row.id, row]));
  const about = job.step?.entry.id ?? job.entryId;
  const side = job.step?.direction === "undo" ? "to" : "from";
  const complete = (entry: HistoryEntry): HistoryEntry => {
    if (entry.id !== about) return entry;
    const known = entry.change.effects.map((row) => {
      const was = gone.get(row.id);
      gone.delete(row.id);
      return was === undefined ? row : { ...row, [side]: was };
    });
    const others = [...gone.values()].map((was) => ({
      ...{ id: was.id, from: null, to: null, order: null },
      [side]: was,
    }));
    return { ...entry, change: { ...entry.change, effects: [...known, ...others] } };
  };
  useWorkspace.setState(({ past, future }) => ({
    past: past.map(complete),
    future: future.map(complete),
  }));
}

/* ------------------------------------------------------------- reading -- */

type Contents = SetDetail & { readonly effects?: readonly SetEffect[] };

/** What the server says it has, by the ids that the effects have on screen. */
function asShown(detail: Contents): SetRows {
  const { items } = adaptSet(detail).set;
  if (detail.effects === undefined) return { items, effects: there.effects };
  const inOrder = [...detail.effects].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
  return { items, effects: byIdHere(inOrder) };
}

async function read(setId: string): Promise<Contents> {
  const [detail, effects] = await Promise.all([
    inTime(() => getSet(setId)),
    clips !== null && areEffectsKnown() ? inTime(() => listSetEffects(setId)) : undefined,
  ]);
  return effects === undefined ? detail : { ...detail, effects };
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
    showName(setId, now);
    sayOther(
      take(now, null),
      "The server has the set differently from how it was shown here, so it was read again.",
      "the server has the set differently from how it was shown here",
    );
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
  clips?.show(hearOf(byIdHere(effects)).effects);
}

/**
 * Hears for the first time what effects there are, and gives what is to be on
 * screen. They were there all along, so a song that waits to be taken out takes
 * along what is on it. Not one that was added here and is taken back: nothing was
 * on that, and whatever is now is of another window.
 */
function hearOf(effects: readonly SetEffect[]): SetRows {
  there = { ...there, effects };
  let rows = there;
  for (const job of line) {
    if (!("change" in job)) continue;
    const change = named(job.change);
    const isKnown = new Set(change.effects.map(({ id }) => id));
    const isOut = new Set(change.items.flatMap(({ id, to }) => (to === null ? [id] : [])));
    const others = rows.effects
      .filter(({ id, setItemId }) => isOut.has(setItemId) && !isKnown.has(id))
      .map((from) => ({ id: from.id, from, to: null, order: null }));
    if (others.length > 0 && job.step?.direction !== "undo") {
      job.change = { ...change, effects: [...change.effects, ...others] };
    }
    rows = applied(named(job.change), rows);
  }
  return rows;
}

/* ------------------------------------------------------- what came of it -- */

function mentionOf({ words: { attempt }, change, made }: Job): Mention {
  const { items, effects } = named(change);
  const rows = [...items, ...effects].filter(({ from }) => from !== null).map(({ id }) => id);
  return { attempt, set: opened, made, rows };
}

/** Why edits are taken back that no longer go with the set. */
const unfit = (why: string): Cause => {
  const start = ` ${why[0]!.toUpperCase()}${why.slice(1)}, so`;
  return { one: `${start} it no longer fits.`, many: `${start} they no longer fit.` };
};
const CHANGED = unfit("another window has changed the set too");

/** The edits that went along with one that was refused, as a sentence. */
function andTaken(taken: readonly Job[]): string {
  if (taken.length === 0) return "";
  const names = namesOf(taken.map(({ words }) => words.attempt));
  return taken.length === 1
    ? ` What you have done to it since is taken back as well: ${names}.`
    : ` The ${taken.length} things you have done to it since are taken back as well: ${names}.`;
}

/** How to go about it once more after an edit was taken back, or nothing when it cannot be done. */
function howAgain({ words: { again }, change }: Job): string | null {
  if (again !== undefined) return again();
  return isStillThere(change, setNow()) ? "Do it again if you still want that." : null;
}

/**
 * Says that the set was found otherwise than it was shown. `text` says that alone,
 * and `why` why the edits that were taken back over it could not stay.
 */
function sayOther({ isOther, lost, taken }: Taken, text: string, why: string): void {
  const { announce, announceFailure } = useWorkspace.getState();
  const [first] = taken;
  if (first !== undefined) {
    // What was said when they were shown is not so any more.
    announce(null);
    const again = howAgain(first);
    const what = { edits: taken.map(mentionOf), cause: unfit(why), isOther: true, lost };
    const alone = [
      `Could not ${first.words.attempt}: ${why}, so it no longer fits.`,
      SHOWN_AS_IT_IS,
      again === null ? "" : ` ${again}`,
      lostText(lost),
    ].join("");
    sayTakenBack([{ ...what, text: taken.length === 1 ? alone : null, isParticular: false }], made);
  } else if (isOther) {
    const rest = lostText(lost);
    if (rest === "") announce(text);
    else announceFailure(`${text}${rest}`);
  }
}

/**
 * The server has done an edit, the first time that it came or at another. Without
 * an answer there was nothing to tell it.
 */
function done(job: Job, answer: SetEditsResult | null = null): void {
  const change = named(job.change);
  const wanted = applied(change, there);
  for (const [id, row] of Object.entries(answer?.ids ?? {})) {
    if (change.items.some((song) => song.id === id)) nameRow(id, row);
    else effectRows.set(id, row);
  }
  if (answer !== null) keepRemoved(job, answer.removed);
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
  if (job.step?.entry.id === waitsForRoom) waitsForRoom = null;
  const taken = take(answer, null);
  isSaved(mentionOf(job));
  sayOther(
    taken,
    "Another window has changed the set too, so it is shown as it is there now.",
    "another window has changed the set too",
  );
  job.hear(true);
}

/** The server has turned an edit down. Takes it back, and gives what there is to say of that. */
function refuse(job: Job, error: unknown, edits: readonly SetEdit[] = []): TakenBack {
  const { announce } = useWorkspace.getState();
  const now = error instanceof SetEditsError ? error.current : null;
  const before = there;
  const rows = now === null ? before : asShown(now);
  const lacking = songLacking(error, edits, rows);
  const full = roomLacking(job, error, rows);
  const isHopeless = lacking !== null || isWrong(error);
  const changed = whatChanged(job, error, edits, before, rows);
  const why = lacking ?? full?.why ?? changed;
  const said = isUnauthenticated(error) ? SIGNED_OUT : reasonOf(error);
  line.shift();
  const { isOther, lost, taken } = take(now, job, isHopeless);

  // What was said when it was shown is not so any more.
  announce(null);
  const { attempt, instead, again } = job.words;
  const { step } = job;
  const { past, future } = useWorkspace.getState();
  const stack = step?.direction === "undo" ? past : future;
  const at = step === null ? -1 : stack.findIndex(({ id }) => id === step.entry.id);
  const button = step?.direction === "undo" ? "Undo" : "Redo";
  const isLeft = isStillThere(job.change, setNow());
  const isNext = at !== -1 && at === stack.length - 1;
  if (step?.entry.id === waitsForRoom) waitsForRoom = null;
  if (full !== null && isNext && button === "Undo") waitsForRoom = step!.entry.id;
  const next = () => {
    if (step === null) {
      const canAgain = why !== null && isLeft && !isHopeless;
      const more = canAgain ? "Do it again if you still want that." : null;
      const sentence = again === undefined ? more : again();
      if (sentence === null) return "";
      if (full === null) return ` ${sentence}`;
      const then = again === undefined ? "do it again" : `${sentence[0]!.toLowerCase()}${sentence.slice(1, -1)}`;
      return ` Take ${full.what} off to make room, then ${then}.`;
    }
    if (at === -1) return ` It can no longer be ${button === "Undo" ? "undone" : "redone"}.`;
    if (!isNext) return " What you have done since is kept, and Undo takes that back first.";
    if (full !== null) {
      return button === "Undo"
        ? ` Take ${full.what} off ${full.from} to make room, and Undo will try it again.`
        : ` Take ${full.what} off to make room, then do it again by hand: a new edit leaves nothing to redo.`;
    }
    return ` ${isOther || taken.length > 0 ? "" : "Nothing changed; "}${button} will try it again.`;
  };
  const text = [
    why !== null
      ? `Could not ${attempt}: ${why}.`
      : `Could not ${attempt}${instead && !isOther && isLeft ? `, so ${instead}` : ""}.${said}`,
    isOther ? SHOWN_AS_IT_IS : "",
    andTaken(taken),
    next(),
    lostText(lost),
  ].join("");
  job.hear(false);

  const cause =
    lacking !== null ? NOT_IN_LIBRARY : full !== null ? FULL : changed !== null ? CHANGED : { one: said, many: said };
  const mentions = [job, ...taken].map(mentionOf);
  // A step has a card of its own, or shares one that says as much of it.
  const isParticular = why !== null || step !== null;
  const isDropped = step !== null && at === -1;
  const all: Lost = {
    isUndo: lost.isUndo || (isDropped && button === "Undo"),
    isRedo: lost.isRedo || (isDropped && button === "Redo"),
  };
  return { edits: mentions, text, cause, isParticular, isOther, lost: all };
}

const SIGNED_OUT = " You are signed out. Sign in again to go on.";
const NOT_IN_LIBRARY: Cause = {
  one: " It is no longer in your library.",
  many: " The songs are no longer in your library.",
};
const NO_ROOM = ` A set can hold at most ${MAX_EFFECTS_PER_SET} effects, so take some off to make room.`;
const FULL: Cause = { one: NO_ROOM, many: NO_ROOM };

/**
 * What there was no room for in a set that is full of effects, as a reason, and what
 * has to be taken off for it, and from where. Null when that is not why.
 */
function roomLacking(
  job: Job,
  error: unknown,
  now: SetRows,
): { readonly why: string; readonly what: string; readonly from: string } | null {
  if (!(error instanceof SetEditsError) || error.code !== "effect-limit") return null;
  const { items, effects } = named(job.change);
  // One that comes back has another id by now than it says itself.
  const songs = [...items.map(({ id, to }) => ({ id, trackId: to?.trackId })), ...now.items];
  const added = effects.flatMap(({ from, to }) => (from === null && to !== null ? [to] : []));
  const trackIds = added.map(
    ({ setItemId }) => songs.find(({ id, trackId }) => id === setItemId && trackId)?.trackId ?? "",
  );
  const titles = [...new Set(trackIds)].map((id) => titleOf(useWorkspace.getState(), id));
  const more = added.length === 1 ? "another effect" : `${added.length} more effects`;
  const gone = effects.filter(({ to }) => to === null).length;
  const excess = now.effects.length + added.length - gone - MAX_EFFECTS_PER_SET;
  const why = `there is no room for ${more} on ${namesOf(titles)}, because a set can hold at most ${MAX_EFFECTS_PER_SET}`;
  // Unless the server has said what there is, it cannot be counted here.
  if (error.current === null || excess < 1) return { why, what: "some effects", from: "other songs" };
  return excess === 1
    ? { why, what: "an effect", from: "another song" }
    : { why, what: `${excess} effects`, from: "other songs" };
}

/** Whether the server would not take an edit at any time, whatever becomes of the set. */
const isWrong = (error: unknown): boolean =>
  error instanceof ApiError && [400, 413, 422].includes(error.status);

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

/** What another window has done, where that is why an edit was refused. Null when it is not. */
function whatChanged(
  job: Job,
  error: unknown,
  edits: readonly SetEdit[],
  before: SetRows,
  now: SetRows,
): string | null {
  if (!(error instanceof SetEditsError)) return null;
  if (error.code !== "changed" && error.code !== "not-found") return null;
  const edit = edits[error.index ?? -1];
  const isJoin = job.isCut && edits.some(({ op }) => op === "removeItem");
  const isLeaving = (id: unknown) => edits.some((one) => one.op === "removeItem" && one.itemId === id);
  const titleOn = (itemId: string | undefined) => {
    const item = before.items.find((held) => held.id === itemId);
    const title = titleOf(useWorkspace.getState(), item?.trackId ?? "");
    // The one that stays is the first of the two, and the one that goes the second.
    return isJoin ? `the ${isLeaving(itemId) ? "second" : "first"} part of ${title}` : title;
  };
  const isGone = (itemId: unknown): itemId is string =>
    typeof itemId === "string" && !now.items.some((item) => item.id === itemId);
  const takenOut = (itemId: string) => `another window has taken ${titleOn(itemId)} out of the set`;
  if (edit === undefined) return "another window has changed the set since";
  if ("effectId" in edit) {
    const row = before.effects.find(({ id }) => rowOf(id) === edit.effectId);
    const effect = `an effect on ${titleOn(row?.setItemId)}`;
    if (!now.effects.some(({ id }) => id === row?.id)) return `another window has removed ${effect}`;
    const onto = "changes" in edit ? edit.changes.setItemId : undefined;
    return isGone(onto) ? takenOut(onto) : `another window has changed ${effect} since`;
  }
  if ("after" in edit && isGone(edit.after)) return takenOut(edit.after);
  if ("before" in edit && error.field === "before") {
    return isGone(edit.before)
      ? takenOut(edit.before)
      : "another window has changed the order of the songs there since";
  }
  if (edit.op === "addItem") return "another window has changed the set since";
  const id = (edit.op === "addEffect" ? edit.effect.setItemId : edit.itemId) as string;
  const song = titleOn(id);
  const next = before.items[before.items.findIndex((item) => item.id === id) + 1]?.id;
  const count = (rows: SetRows) => rows.effects.filter(({ setItemId }) => setItemId === id).length;
  if (isGone(id)) return `another window has taken ${song} out of the set`;
  switch (error.field) {
    case "inSeconds":
    case "outSeconds":
      return `another window has trimmed ${song} since`;
    case "notes":
      return `another window has changed the notes on ${song} since`;
    case "nextItemId":
      return isGone(next) ? takenOut(next) : `another window has changed what comes after ${song} since`;
    case "effectIds":
      return count(now) > count(before)
        ? `another window has put an effect on ${song} since`
        : `another window has taken an effect off ${song} since`;
    default:
      return `another window has changed ${song} since`;
  }
}

/** Gives a newer change what a refused one started from, and what is left of that for the next. */
function inherit(gone: SetChange, change: SetChange): { left: SetChange; newer: SetChange } {
  const items = handOver(gone.items, change.items);
  const effects = handOver(gone.effects, change.effects);
  return {
    left: { items: items.left, effects: effects.left },
    newer: { items: items.newer, effects: effects.newer },
  };
}

/** What became of the edits and the steps when the set was shown anew. */
interface Taken {
  /** Whether the server had it otherwise than it was thought to. */
  readonly isOther: boolean;
  readonly lost: Lost;
  /** The edits that no longer went with it. */
  readonly taken: readonly Job[];
}

/**
 * Takes what the server has for the set, or `there` where it has not said, and shows
 * it with the edits on it that are still to be sent. `refused` is the one that has
 * just been turned down. As a step it can be tried again, unless that `isHopeless`:
 * left on top, it would be in the way of every edit before it.
 */
function take(
  detail: Contents | null,
  refused: Job | null,
  isHopeless = false,
): Taken {
  const now = detail === null ? there : asShown(detail);
  if (detail?.effects !== undefined && !areEffectsKnown()) {
    hearOf(now.effects);
    clips?.areHeardOf();
  }
  const isOther = !isSameSet(there, now);
  const itemTracks = detail === null ? [] : adaptSet(detail).itemTracks;
  there = now;
  // An edit that says the same thing again stands, and starts from where the
  // refused one did.
  let gone = refused === null || refused.isCut ? null : named(refused.change);
  const without = (change: SetChange): SetChange => {
    if (gone === null) return change;
    const { left, newer } = inherit(gone, change);
    gone = left;
    return newer;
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
  const lost = isOther || failed.length > 0 ? stacksOn(rows, refused, failed) : NOTHING_LOST;
  showSet(rows, ({ tracks }) => {
    const held = new Set(tracks.map(({ id }) => id));
    const missing = itemTracks.filter(({ id }) => !held.has(id));
    return missing.length === 0 ? {} : { tracks: mergeTracks(tracks, missing) };
  });
  for (const job of taken) job.hear(false);
  return { isOther, lost, taken };
}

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
 * where they did, and drops the others. Returns whether any was dropped of either,
 * besides those of the edits that `failed`.
 *
 * The newest leads back from what is there. The one before it leads back from
 * where that comes out, and so on. So each is tried on the set as it would be
 * when its turn came.
 */
function stacksOn(
  now: SetRows,
  refused: Job | null,
  failed: readonly Job[],
): Lost {
  const failedIds = new Set(failed.map(({ entryId }) => entryId));
  // What becomes of the step that was refused is said apart.
  const own = refused?.step?.entry.id;
  let gone = refused === null || refused.isCut ? null : named(refused.change);
  let isUndo = false;
  let isRedo = false;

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
    if (isFailed) {
      // The later goes of the same edit have been given it, see `take`.
      for (const job of line) {
        if (gone === null || !("change" in job) || job.entryId !== entry.id) continue;
        gone = inherit(gone, named(job.change)).left;
      }
      return entry;
    }
    let change = withPlacesFor(strays, named(entry.change));
    strays = straysAfter(strays, change, true);
    if (gone !== null && refused !== null && entry.id > refused.since) {
      const { left, newer } = inherit(gone, change);
      gone = left;
      change = newer;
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
      isUndo ||= !hasFailed && entry.id !== own;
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
        isRedo ||= entry.id !== own;
        continue;
      }
      rows = applied(change, rows);
    }
    ahead.unshift(entry);
  }
  useWorkspace.setState({ past: left, future: ahead });
  return { isUndo, isRedo };
}
