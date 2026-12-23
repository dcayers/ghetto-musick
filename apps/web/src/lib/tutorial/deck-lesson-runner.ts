import type { DeckProfile } from "./deck-profile.js";
import type { MirrorTarget } from "./deck-mirror.js";
import { createDeckState, messageOf } from "./deck-state.js";
import type { ControlState, DeckState } from "./deck-state.js";
import { WITHIN, createFindRound, createMixerRound, pickFindRound, summariseFind, summariseMixer } from "./deck-lesson-engine.js";
import type { Channel, FindItem, FindRound, FindSummary, MixerAsk, MixerItem, MixerRound, MixerStatus, MixerSummary, Random } from "./deck-lesson-engine.js";
import { CLOSE_UPS, DECK_LESSONS, deckLessonById } from "./deck-lessons.js";
import type { CloseUp, DeckLesson, FindArea, FindLesson, MixerLesson, MixerSet } from "./deck-lessons.js";
import { readTakeFile, writeTakeFile } from "./takes.js";
import type { LoadedTakesOf, StorageLike, TakeFileOf } from "./takes.js";

/**
 * Running a "Know your deck" lesson: a round of prompts, and what is kept of
 * it. The same shape as the other lessons' runners: no drawing and no React,
 * every MIDI message handed in, `tick` once a frame.
 *
 * What differs is that there is no beat and no sound. A round waits for the
 * player: a move can answer a prompt, and only `go` opens the next one.
 *
 * Read-only towards the hardware: it listens, and never sends anything.
 *
 * Ported from docs/spikes/midi-probe (deck-lesson.js, the page around the
 * engine).
 */

/* ----------------------------------------------------------- saved rounds -- */

export const DECK_ROUNDS_KEY = "flowgraph.tutorial.deck-rounds.v1";
/** Kept per area or set, per deck profile. */
export const MAX_ROUNDS = 40;

interface SavedRoundBase {
  readonly id: number;
  /** When it was finished, as an ISO date. */
  readonly at: string;
  /** The area or the set it was played on. */
  readonly group: string;
}
export interface SavedFindRound extends SavedRoundBase {
  readonly lesson: "find";
  readonly items: readonly FindItem[];
}
export interface SavedMixerRound extends SavedRoundBase {
  readonly lesson: "mixer";
  readonly channel: Channel;
  readonly items: readonly MixerItem[];
}
export type SavedRound = SavedFindRound | SavedMixerRound;
export type DeckRoundFile = TakeFileOf<SavedRound>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFindItem(value: unknown): value is FindItem {
  if (!isRecord(value)) return false;
  const { part, ms, wrongs, hinted, skipped, first } = value;
  return (
    typeof part === "string" &&
    (ms === null || typeof ms === "number") &&
    Array.isArray(wrongs) &&
    wrongs.every((wrong) => typeof wrong === "string") &&
    [hinted, skipped, first].every((flag) => typeof flag === "boolean")
  );
}

function isMixerItem(value: unknown): value is MixerItem {
  if (!isRecord(value)) return false;
  const { key, shown, hinted, ms, places } = value;
  return (
    typeof key === "string" &&
    typeof shown === "boolean" &&
    typeof hinted === "boolean" &&
    typeof ms === "number" &&
    Array.isArray(places) &&
    places.length > 0 &&
    places.every((p: unknown) => isRecord(p) && typeof p.part === "string" && typeof p.at === "number" && typeof p.now === "number")
  );
}

/** A round whose numbers can be worked out again: anything less would fail when it is shown. */
function isSavedRound(value: unknown): value is SavedRound {
  if (!isRecord(value)) return false;
  const { id, at, group, lesson, channel, items } = value;
  if (typeof id !== "number" || typeof at !== "string" || typeof group !== "string" || !Array.isArray(items)) return false;
  if (lesson === "find") return items.length > 0 && items.every(isFindItem);
  if (lesson !== "mixer" || (channel !== 1 && channel !== 2) || !items.every(isMixerItem)) return false;
  return items.some((item) => item.shown) && items.some((item) => !item.shown);
}

export function loadDeckRounds(storage: StorageLike | null): LoadedTakesOf<SavedRound> {
  const { file, note } = readTakeFile(storage, DECK_ROUNDS_KEY, isSavedRound);
  return { file, note: note && "This browser would not open its saved rounds, so the list starts empty." };
}

/** Write every round back. Returns a note for the player when the browser refuses. */
export const saveDeckRounds = (storage: StorageLike | null, file: DeckRoundFile): string =>
  writeTakeFile(storage, DECK_ROUNDS_KEY, file) && "This browser would not save the rounds. They will be gone when the page closes.";

/** The numbers of a saved round, whichever lesson it is from. */
export const summariseRound = (round: SavedRound): FindSummary | MixerSummary => (round.lesson === "find" ? summariseFind(round) : summariseMixer(round));

/* --------------------------------------------------------- what is on show -- */

/** The last thing the player did that is worth a word about. */
export type RoundNote =
  | { readonly type: "found" | "wrong" | "putback" | "set" | "other"; readonly part: string; readonly controlId: string }
  /** A button the control map has no name for. */
  | { readonly type: "unknown" };

interface TurnBase {
  /** Which prompt of the round this is, from 1. */
  readonly number: number;
  readonly size: number;
  readonly answered: boolean;
  /** May the picture give the answer away? */
  readonly lit: boolean;
  readonly note: RoundNote | null;
}
/** The control being asked for. */
export interface FindTurn extends TurnBase {
  readonly kind: "find";
  readonly item: FindItem;
}
/** The setting being asked for. */
export interface MixerTurn extends TurnBase {
  readonly kind: "mixer";
  readonly channel: Channel;
  readonly ask: MixerAsk;
  /** Whether it can be checked yet. Brought up to date once a frame. */
  readonly status: MixerStatus;
  /** Where the controls were when it was checked, once it has been. */
  readonly item: MixerItem | null;
}
export type RoundTurn = FindTurn | MixerTurn;

export interface DeckLessonSnapshot {
  readonly lesson: DeckLesson;
  readonly mode: "idle" | "round";
  /** The area (find the control) or the set (read the mixer) chosen. */
  readonly groupId: string;
  /** The mixer channel a round of "read the mixer" is played on. */
  readonly channel: Channel;
  /** The prompt on show, or null while idle. */
  readonly turn: RoundTurn | null;
  /** Every round kept of this lesson and group, oldest first. */
  readonly rounds: readonly SavedRound[];
  /** The finished round whose numbers are on show. */
  readonly shownId: number | null;
  /** Something the player should be told about their saved rounds, or "". */
  readonly roundsNote: string;
}

/** The areas or sets of a lesson. */
export const groupsOf = (lesson: DeckLesson): readonly (FindArea | MixerSet)[] => (lesson.id === "find" ? lesson.areas : lesson.sets);

/** What the picture should show. */
export interface DeckPicture {
  readonly closeUp: CloseUp;
  /** The parts in play, or null while nothing may stand out: they would give the answer away. */
  readonly focus: readonly string[] | null;
  readonly targets: readonly MirrorTarget[];
  /** The one control to find, once it is no secret. Settings have their targets, which sit where the control should go. */
  readonly ring: { readonly part: string; readonly found: boolean } | null;
}

/** The part of the unit in play, and what may be lit on it. */
export function pictureOf({ lesson, groupId, turn }: Pick<DeckLessonSnapshot, "lesson" | "groupId" | "turn">): DeckPicture {
  let closeUp: CloseUp = CLOSE_UPS.mixer;
  if (lesson.id === "find" && groupId === "front") closeUp = CLOSE_UPS.front;
  // A deck's close-up follows the prompt, which names the deck anyway.
  else if (lesson.id === "find" && (groupId === "deck" || groupId === "pads")) {
    closeUp = turn?.kind === "find" && turn.item.part.startsWith("deck2.") ? CLOSE_UPS.deck2 : CLOSE_UPS.deck1;
  }
  if (turn?.kind === "mixer") {
    const { places } = turn.ask;
    return { closeUp, focus: places.map((p) => p.part), targets: turn.lit ? places.map((p) => ({ ...p, within: WITHIN })) : [], ring: null };
  }
  if (turn?.lit) {
    const { part, skipped } = turn.item;
    return { closeUp, focus: [part], targets: [], ring: { part, found: turn.answered && !skipped } };
  }
  return { closeUp, focus: null, targets: [], ring: null };
}

/* -------------------------------------------------------------- the runner -- */

const HOT_MS = 350; // how long a part stays lit after its last message

export interface DeckLessonRunner {
  readonly profile: DeckProfile;
  readonly deckState: DeckState;
  getSnapshot(): DeckLessonSnapshot;
  subscribe(listener: () => void): () => void;
  /** Show another lesson. Does nothing during a round, or for a lesson there is not. */
  pickLesson(id: string): void;
  /** Choose the area or the set. */
  pickGroup(id: string): void;
  setChannel(channel: Channel): void;
  /** Start a round. */
  start(): void;
  /** The main button: check a setting, or go on to the next prompt. */
  go(): void;
  /** Show on the picture where the control is, or where it should go. */
  hint(): void;
  /** Give up on this control and see where it is. */
  skip(): void;
  /** End the round without keeping it. */
  stop(): void;
  showRound(id: number): void;
  /** Forget every round kept of this lesson and group. */
  forgetRounds(): void;
  /** One MIDI message from the deck, with the time the browser stamped it. */
  onMidi(data: ArrayLike<number>, timeStamp: number): void;
  /** Once a frame. Notices when the setting asked for becomes ready to check. */
  tick(): void;
  /** Whether a control should be lit as moving. */
  isHot(control: ControlState, perfNow: number): boolean;
  dispose(): void;
}

export interface DeckLessonRunnerOptions {
  readonly profile: DeckProfile;
  readonly storage: StorageLike | null;
  readonly lessonId?: string;
  /** `performance.now()`, for a test to stand in for. */
  readonly now?: () => number;
  /** The date, for a test to stand in for. */
  readonly today?: () => Date;
  /** Chooses and orders the prompts, for a test to stand in for. */
  readonly random?: Random;
}

type Running =
  | { readonly kind: "find"; readonly round: FindRound }
  | { readonly kind: "mixer"; readonly round: MixerRound };

const isOver = ({ round }: Running): boolean => round.phase === "done";
const round3 = (x: number): number => Math.round(x * 1000) / 1000;
const statusKeyOf = ({ unknown, moved, ready }: MixerStatus): string => `${unknown.join()}|${moved}|${ready}`;

export function createDeckLessonRunner({
  profile,
  storage,
  lessonId,
  now = () => performance.now(),
  today = () => new Date(),
  random = Math.random,
}: DeckLessonRunnerOptions): DeckLessonRunner {
  const firstLesson = DECK_LESSONS[0];
  if (!firstLesson) throw new Error("There are no lessons about the deck.");

  const deckState = createDeckState(profile.map);
  let lesson: DeckLesson = (lessonId ? deckLessonById(lessonId) : null) ?? firstLesson;
  /** The group chosen in each lesson, kept while the other one is on show. */
  const chosen = new Map(DECK_LESSONS.map((l) => [l.id, groupsOf(l)[0]?.id ?? ""]));
  let channel: Channel = 1;
  let running: Running | null = null;
  let note: RoundNote | null = null;
  let shownId: number | null = null;

  const loaded = loadDeckRounds(storage);
  let file: DeckRoundFile = loaded.file;
  let roundsNote = loaded.note;

  const listeners = new Set<() => void>();
  let snapshot: DeckLessonSnapshot | null = null;
  let shownStatus = "";
  const emit = () => {
    snapshot = null;
    for (const listener of listeners) listener();
  };

  const groupId = (): string => chosen.get(lesson.id) ?? "";
  const areaOf = (l: FindLesson): FindArea | null => l.areas.find((a) => a.id === groupId()) ?? null;
  const setOf = (l: MixerLesson): MixerSet | null => l.sets.find((s) => s.id === groupId()) ?? null;
  const ofLesson = (): readonly SavedRound[] => file[profile.id]?.[lesson.id] ?? [];
  const mine = (): SavedRound[] => ofLesson().filter((r) => r.group === groupId());

  /** Replace the rounds of this lesson and group, keeping only the newest, and write them back. */
  const keep = (rounds: readonly SavedRound[]) => {
    const others = ofLesson().filter((r) => r.group !== groupId());
    file = { ...file, [profile.id]: { ...file[profile.id], [lesson.id]: [...others, ...rounds.slice(-MAX_ROUNDS)] } };
    roundsNote = saveDeckRounds(storage, file);
  };

  const finish = (done: Running) => {
    const date = today();
    const before = mine();
    // Two rounds never share an id, even if the clock is put back.
    const id = Math.max(date.getTime(), ...before.map((r) => r.id + 1));
    const base = { id, at: date.toISOString(), group: groupId() };
    const saved: SavedRound =
      done.kind === "find"
        ? { ...base, lesson: "find", items: [...done.round.items] }
        : {
            ...base,
            lesson: "mixer",
            channel: done.round.channel,
            items: done.round.items.map((i) => ({ ...i, places: i.places.map((p) => ({ part: p.part, at: round3(p.at), now: round3(p.now) })) })),
          };
    keep([...before, saved]);
    running = null;
    shownId = id;
  };

  const turnOf = (r: Running): RoundTurn | null => {
    const answered = r.round.phase === "answered";
    if (r.kind === "find") {
      const item = r.round.item();
      return item && { kind: "find", number: r.round.items.length, size: r.round.size, answered, lit: r.round.lit, note, item };
    }
    const { round } = r;
    const status = round.status();
    return {
      kind: "mixer",
      number: round.index + 1,
      size: round.size,
      answered,
      lit: round.lit,
      note,
      channel: round.channel,
      ask: round.ask(),
      status,
      item: answered ? round.item() : null,
    };
  };

  return {
    profile,
    deckState,

    getSnapshot() {
      if (!snapshot) {
        const turn = running && turnOf(running);
        shownStatus = turn?.kind === "mixer" ? statusKeyOf(turn.status) : "";
        snapshot = { lesson, mode: running ? "round" : "idle", groupId: groupId(), channel, turn, rounds: mine(), shownId, roundsNote };
      }
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    pickLesson(id) {
      const next = deckLessonById(id);
      if (running || !next || next === lesson) return;
      lesson = next;
      shownId = null;
      emit();
    },
    pickGroup(id) {
      if (running || id === groupId() || !groupsOf(lesson).some((g) => g.id === id)) return;
      chosen.set(lesson.id, id);
      shownId = null;
      emit();
    },
    setChannel(next) {
      if (running || next === channel) return;
      channel = next;
      emit();
    },

    start() {
      if (running) return;
      if (lesson.id === "find") {
        const area = areaOf(lesson);
        if (!area) return;
        const before = mine().filter((r): r is SavedFindRound => r.lesson === "find");
        running = { kind: "find", round: createFindRound(pickFindRound(area, lesson.size, before, random), deckState) };
      } else {
        const set = setOf(lesson);
        if (!set) return;
        running = { kind: "mixer", round: createMixerRound(set, channel, deckState, random) };
      }
      running.round.start(now());
      note = null;
      shownId = null;
      emit();
    },

    go() {
      if (!running) return;
      const at = now();
      if (running.round.phase === "answered") {
        running.round.next(at);
        note = null;
        if (isOver(running)) finish(running);
      } else if (running.kind === "mixer" && running.round.check(at)) note = null;
      emit();
    },
    hint() {
      if (!running) return;
      running.round.hint();
      emit();
    },
    skip() {
      if (running?.kind !== "find") return;
      running.round.skip(now());
      note = null;
      emit();
    },
    stop() {
      if (!running) return;
      running = null;
      note = null;
      emit();
    },

    showRound(id) {
      if (running || !mine().some((r) => r.id === id)) return;
      shownId = id;
      emit();
    },
    forgetRounds() {
      if (running) return;
      keep([]);
      shownId = null;
      emit();
    },

    onMidi(data, timeStamp) {
      const message = messageOf(data);
      const owners = deckState.handle(message, timeStamp);
      if (!running) return;
      const event = running.kind === "find" ? running.round.hear(owners, message, timeStamp) : running.round.hear(owners, message);
      const owner = owners?.[0];
      if (!owner) {
        // A press the map has no name for is worth a word, once; it is never an answer.
        const isPress = message.type === "note" && message.value > 0;
        if (running.kind !== "find" || running.round.phase !== "open" || !isPress || note?.type === "unknown") return;
        note = { type: "unknown" };
      } else {
        if (!event || event.type === "again") return;
        // A control that keeps moving says the same thing again; there is nothing new to show.
        if (note && note.type !== "unknown" && note.type === event.type && note.part === event.part) return;
        note = { type: event.type, part: event.part, controlId: owner.id };
      }
      emit();
    },

    tick() {
      // Messages can come a thousand a second, so what they add up to is looked at once a frame.
      if (running?.kind === "mixer" && snapshot && statusKeyOf(running.round.status()) !== shownStatus) emit();
    },

    /*
     * During a round only what a hand has really moved lights up: a resting
     * knob that twitches would otherwise light by itself, and could give the
     * answer away. The platters stay dark, so a running motor does not hold
     * them lit.
     */
    isHot(control, perfNow) {
      if (control.cat === "platter") return false;
      if (control.held) return true;
      return perfNow - control.lastAt < HOT_MS && (!running || running.round.hasMoved(control.id));
    },

    dispose() {
      running = null;
      listeners.clear();
    },
  };
}
