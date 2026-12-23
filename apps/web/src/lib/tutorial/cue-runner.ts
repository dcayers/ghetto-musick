import type { CueAudio, CueSound } from "./cue-audio.js";
import {
  createChase,
  createNudgeReader,
  deckControl,
  matchNow,
  pickGoal,
  platterAfter,
  roleOf,
  scorePresses,
  scoreTempo,
  sliderPct,
  sliderPlace,
} from "./cue-engine.js";
import type { Chase, CueButton, CueCheck, CueControl, CueLesson, CueResult, DriftSample, Heard, MatchNow, PlatterReading, PressEvent, PressResult } from "./cue-engine.js";
import { CUE_LESSONS, cueLessonById } from "./cue-lessons.js";
import { loadCueOptions, loadCueTakes, saveCueOptions, saveCueTakes } from "./cue-takes.js";
import type { CueAids, CueOptions, CueTake, CueTakeFile } from "./cue-takes.js";
import type { MirrorTarget } from "./deck-mirror.js";
import { partBox } from "./deck-profile.js";
import type { Box, ButtonAddress, DeckProfile, PlayableDeck } from "./deck-profile.js";
import { createDeckState, messageOf, place } from "./deck-state.js";
import type { ControlState, DeckState } from "./deck-state.js";
import { COUNT_IN } from "./lesson-runner.js";
import type { RunMode } from "./lesson-runner.js";
import { NOT_SEEN, READY } from "./step-status.js";
import type { StepStatus } from "./step-status.js";
import { previousOf, takesOf, withTakes } from "./takes.js";
import type { StorageLike } from "./takes.js";

/**
 * Running a cueing or timing lesson: the example, the count-in, the take, and
 * what is kept. The same shape as the other lessons' runners: no drawing and
 * no React, every MIDI message handed in, `tick` once a frame.
 *
 * A take of three of the lessons is which buttons went down and when. A take
 * of the fourth is what the tempo slider and the platter did to a track the
 * page plays, so there the runner also keeps the model of that track.
 *
 * Time is the audio clock's, and a press is placed at the moment its sound is
 * heard, so the presses and the music sit on one timeline.
 *
 * Read-only towards the deck: messages come in, nothing goes back.
 */

export const CUE_TEMPOS: readonly { readonly bpm: number; readonly label: string }[] = [
  { bpm: 100, label: "Steady" },
  { bpm: 124, label: "Club" },
];

/** How long the slider has to be still, in ms, before a turn that waited for it starts. */
export const SLIDER_REST = 600;
/** The beat from which a tempo take can be ended early. */
export const FINISH_FROM = 8;
const DEGREES_PER_SECOND = 200; // a record at 33 1/3
const GUIDE_WITHIN = 0.025; // how near the example's slider counts as on it

export interface CueSnapshot {
  readonly lesson: CueLesson;
  readonly deckId: string;
  readonly bpm: number;
  readonly mode: RunMode;
  /**
   * "Your turn" was pressed before the tempo slider's place was known. The
   * take starts by itself once the slider has moved and come to rest. `mode`
   * is still "idle"; nothing else should be started or picked meanwhile.
   */
  readonly waiting: boolean;
  /** A tempo take has run long enough to be ended with `finish`. */
  readonly canFinish: boolean;
  /** This lesson's saved takes on this deck profile, oldest first. */
  readonly takes: readonly CueTake[];
  /** Which saved take is on show. */
  readonly shownId: number | null;
  /** The scored take on show; set without `shownId` for a take in which nothing came through, which is not kept. */
  readonly result: CueResult | null;
  /** What else came through during the take on show. */
  readonly heard: Heard;
  readonly takesNote: string;
  readonly audioError: string;
  readonly options: CueOptions;
}

/** The take on show or being played. Mutated in place; read it every frame. */
export interface CueLive {
  /** Every press and release, for the graph. */
  presses: readonly PressEvent[];
  /** The score so far, or the shown take's. */
  scored: PressResult | null;
  /** The tempo lesson: the player's track against the steady one. */
  drift: readonly DriftSample[];
  /** Whether there is a take to draw at all; without one the graph shows the example alone. */
  hasTake: boolean;
  /** The take before it at the same tempo, to draw faintly. */
  compare: CueTake | null;
}

/** Bar and beat, counting from 1, and what comes next. */
export interface CueCount {
  readonly text: string;
  readonly doing: string;
}

/** What the picture should ask for. `key` changes when it has to be asked again, though the parts may be the same. */
export interface CueTargets {
  readonly key: string;
  readonly targets: readonly MirrorTarget[];
}

/** The match at this moment, in the tempo lesson. */
export interface LiveMatch extends MatchNow {
  readonly tempo: number;
  readonly apart: number;
}

export interface CueRunner {
  readonly profile: DeckProfile;
  readonly deckState: DeckState;
  readonly live: CueLive;
  getSnapshot(): CueSnapshot;
  subscribe(listener: () => void): () => void;
  pickLesson(id: string): void;
  setDeck(id: string): void;
  setBpm(bpm: number): void;
  setOptions(patch: Partial<CueOptions>): void;
  start(mode: "demo" | "take"): Promise<void>;
  /** Stop the example or the take, or stop waiting for the slider. */
  stop(): void;
  /** End a tempo take early, and score it: "That's matched". */
  finish(): void;
  showTake(id: number): void;
  forgetTakes(): void;
  /** One MIDI message from the deck, with the time the browser stamped it. */
  onMidi(data: ArrayLike<number>, timeStamp: number): void;
  /**
   * Once a frame. Reads the platter, schedules clicks and the example's
   * presses on the audio clock, moves the player's track, and ends an example
   * or a take that has run its length. Returns the beat being heard now, or
   * null while idle.
   */
  tick(perfNow: number): number | null;
  /** The beat heard at a moment of `performance.now()`, or null while idle. Negative during the count-in. */
  beatAt(perfMs: number): number | null;
  /** The beats the run on now lasts; the example of the tempo lesson is shorter than a take. */
  length(): number;
  /** The picture part a control is drawn on, for the deck as chosen. */
  partOf(control: CueControl): string;
  /** The parts the lesson is about. */
  focusParts(): string[];
  /** The part of the picture to show: the chosen deck, or only its buttons. */
  view(): Box;
  /** Where a beat is in the lesson, and what is next. */
  count(beat: number): CueCount;
  /** Beside each step: ready, what to do, or not seen yet. Empty while running. */
  stepStatuses(): StepStatus[];
  /** What to press or where to put the slider now; `beat` is null while idle. */
  targets(beat: number | null): CueTargets;
  /** The parts the example is pressing at a beat. */
  examplePresses(beat: number | null): string[];
  /** How far the example's record has turned at a beat, in degrees; null when it is stopped or there is none. */
  exampleTurn(beat: number | null): number | null;
  /** How the two tracks stand, in the tempo lesson once they both play; else null. */
  match(beat: number | null): LiveMatch | null;
  /** Whether the run on now, or the next one, gives both tracks the same kick. */
  sameKick(): boolean;
  /** Whether the platter is turning, and what the nudge reader has learned. For checking a deck. */
  platter(): { readonly turning: boolean; readonly own: number | null; readonly followsSlider: boolean | null };
  dispose(): void;
}

export interface CueRunnerOptions {
  readonly profile: DeckProfile;
  readonly storage: StorageLike | null;
  /** Makes the sound engine on first use. A press must have happened first, or the browser keeps it silent. */
  readonly createAudio: () => Promise<CueAudio>;
  readonly lessonId?: string;
  /** `performance.now()`, for a test to stand in for. */
  readonly now?: () => number;
  /** The date, for a test to stand in for. */
  readonly today?: () => Date;
  /** 0 to 1, for a test to stand in for: picks how far off a tempo take starts. */
  readonly random?: () => number;
}

/** Which of the page's sounds goes with a lesson. */
const soundOf = (lesson: CueLesson): CueSound =>
  lesson.kind === "tempo" ? "tempo" : lesson.pads ? "hot-cues" : lesson.controls.includes("deck.loop") ? "loops" : "start";

const checksOf = (lesson: CueLesson): CueCheck[] => lesson.steps.flatMap((step) => step.checks ?? []);

/** Every control a lesson names, whether to press, to move or to look at. */
const controlsOf = (lesson: CueLesson): CueControl[] => [
  ...(lesson.kind === "tempo" ? (["deck.tempo", "deck.platter"] as const) : lesson.listen),
  ...checksOf(lesson).flatMap((check) => ("show" in check ? [check.control, check.show] : [check.control])),
];

type Controls = ReadonlyMap<string, ButtonAddress>;

/**
 * Where one deck's controls are, by role.
 *
 * Throws for a control the map or the picture does not have, so a profile put
 * together wrongly fails here and not in the middle of a take. The platter and
 * the buttons `DeckProfile` has roles for are not enough for these lessons
 * (they need every pad, the mode buttons and the tempo slider), so roles are
 * looked up by the probe's own ids: "deck.pad3" on deck 1 is "deck1.pad3".
 */
function controlsOn(profile: DeckProfile, deck: PlayableDeck): Controls {
  const out = new Map<string, ButtonAddress>();
  for (const role of new Set<CueControl>(["deck.platter", "deck.tempo", "deck.pad1", ...CUE_LESSONS.flatMap(controlsOf)])) {
    const controlId = deckControl(role, deck.id);
    const part = profile.map.controls.find((c) => c.id === controlId)?.part ?? null;
    if (part === null || !(part in profile.layout.parts)) throw new Error(`${profile.name}: "${controlId}" is needed for the cueing lessons, and is not on the map and the picture.`);
    out.set(role, { controlId, part });
  }
  return out;
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000;

export function createCueRunner({
  profile,
  storage,
  createAudio,
  lessonId,
  now = () => performance.now(),
  today = () => new Date(),
  random = Math.random,
}: CueRunnerOptions): CueRunner {
  const firstLesson = CUE_LESSONS[0];
  const firstDeck = profile.decks[0];
  if (!firstLesson || !firstDeck) throw new Error(`${profile.name} has no deck to play a lesson on.`);

  const deckState = createDeckState(profile.map);
  const decks = new Map(profile.decks.map((deck) => [deck.id, controlsOn(profile, deck)]));

  let lesson = (lessonId ? cueLessonById(lessonId) : null) ?? firstLesson;
  let deckId = firstDeck.id;
  let bpm = CUE_TEMPOS[0]?.bpm ?? 100;
  let mode: RunMode = "idle";
  let beatSec = 60 / bpm;
  /** Audio-clock time of beat 0. */
  let startCtx = 0;
  let nextClick = 0;
  let nextHit = 0; // the example's next press to play
  let result: CueResult | null = null;
  let heard: Heard = {};
  let shownId: number | null = null;
  let audioError = "";
  let canFinish = false;
  /** "Your turn" was pressed before the slider's place was known: the place last seen, and since when it has been there. */
  let waiting: { value: number | null; since: number } | null = null;
  /** Goes up with every start and stop, so a start that was still waiting for the sound knows it was overtaken. */
  let runs = 0;

  let audio: CueAudio | null = null;
  let audioStarting: Promise<CueAudio> | null = null;
  let disposed = false;

  const loaded = loadCueTakes(storage);
  let takeFile: CueTakeFile = loaded.file;
  let takesNote = loaded.note;
  let options = loadCueOptions(storage);

  const live: CueLive = { presses: [], scored: null, drift: [], hasTake: false, compare: null };

  /* What only a run needs. */
  let events: PressEvent[] = [];
  /** The beat of a press -> when it arrived, to look the platter up by. */
  let stamps = new Map<number, number>();
  let platterLog: PlatterReading[] = [];
  let unknownNotes = 0;
  let goal = 0; // where the slider matches, in percent
  let aids: { -readonly [K in keyof CueAids]: CueAids[K] } = { see: false, guide: false, sameKick: false };
  let drift: DriftSample[] = [];
  let chase: Chase | null = null;
  let chasedTo = 0; // the beat the model has been moved on to

  const listeners = new Set<() => void>();
  let snapshot: CueSnapshot | null = null;
  const emit = () => {
    snapshot = null;
    for (const listener of listeners) listener();
  };
  const isBusy = () => mode !== "idle" || waiting !== null;

  /* -------------------------------------------------------- the controls -- */

  const addressOf = (role: CueControl): ButtonAddress => {
    const address = decks.get(deckId)?.get(role);
    if (!address) throw new Error(`${profile.name}: no "${role}" on deck ${deckId}.`);
    return address;
  };
  const partOf = (role: CueControl): string => addressOf(role).part;
  const controlOf = (role: CueControl): ControlState => {
    const control = deckState.byId.get(addressOf(role).controlId);
    if (!control) throw new Error(`${profile.name}: no "${role}" on deck ${deckId}.`);
    return control;
  };
  /** The tempo slider in percent, or null when it has not moved in this visit. */
  const sliderNow = (): number | null => {
    const value = controlOf("deck.tempo").now;
    return value === null ? null : sliderPct(value);
  };
  /** The channel each deck's pads send on: notes there that the map does not know are pads in another mode. */
  const padChannelOf = (): number | null => {
    const { controlId } = addressOf("deck.pad1");
    return profile.map.controls.find((c) => c.id === controlId)?.messages[0]?.channel ?? null;
  };

  let anythingHeard = false;
  const down = new Set<string>(); // buttons held, by control id
  const padModes = new Map<string, string>(); // deck id -> the last pad-mode button pressed on it in this visit

  /* --------------------------------------------------------- the platter -- */

  let nudges = createNudgeReader();
  let platterStamp = -Infinity; // when the last platter message arrived
  let recent: PlatterReading[] = []; // its last moments, to tell whether it is turning
  let nudged = 0; // seconds of music the hand has moved the track by, waiting to be played

  /**
   * Take a reading of the platter. Called for its messages, up to a hundred a
   * second, and on each frame once they have stopped, which is what a platter
   * at rest looks like.
   */
  const readPlatter = (ms: number) => {
    const last = recent[recent.length - 1];
    if (last && ms < last.ms + 10) return;
    const reading: PlatterReading = { ms, ticks: controlOf("deck.platter").pos };
    recent.push(reading);
    while (recent.length > 2 && ms - (recent[1]?.ms ?? ms) > 200) recent.shift();
    nudged += nudges.update(reading.ticks, ms, sliderNow());
    if (mode === "take") platterLog.push(reading);
  };
  const isTurning = (): boolean => {
    const a = recent[0];
    const b = recent[recent.length - 1];
    if (!a || !b || b.ms - a.ms <= 100) return false;
    return Math.abs(b.ticks - a.ticks) / (b.ms - a.ms) > 0.5; // a quarter of playing speed
  };
  const forgetPlatter = () => {
    nudges = createNudgeReader();
    recent = [];
    nudged = 0;
  };

  /* ------------------------------------------------------------ the takes -- */

  const lessonTakes = () => takesOf(takeFile, profile.id, lesson.id);

  const clearShown = () => {
    live.presses = [];
    live.scored = null;
    live.drift = [];
    live.hasTake = false;
    live.compare = null;
    result = null;
    heard = {};
    shownId = null;
  };

  const show = (take: CueTake) => {
    clearShown();
    shownId = take.id;
    result = take.result;
    live.hasTake = true;
    live.compare = previousOf(lessonTakes(), take);
    if (take.kind === "presses") {
      live.presses = take.presses;
      live.scored = take.result;
      heard = take.heard;
    } else {
      live.drift = take.drift.map(([beat, tempo, apart]) => ({ beat, tempo, apart }));
    }
  };

  const showLatest = () => {
    const mine = lessonTakes();
    const latest = mine[mine.length - 1];
    if (latest) show(latest);
  };

  /* ------------------------------------------------------------ the clock -- */

  const beatHeardAt = (perfMs: number): number => (audio ? (audio.heardTime(perfMs) - startCtx) / beatSec : 0);
  const length = (): number => (mode === "demo" && lesson.kind === "tempo" ? lesson.exampleBeats : lesson.beats);

  const ensureAudio = async (): Promise<CueAudio> => {
    if (audio) {
      await audio.resume();
      return audio;
    }
    audioStarting ??= createAudio();
    try {
      const made = await audioStarting;
      if (disposed) made.close();
      else audio = made;
      return made;
    } finally {
      audioStarting = null;
    }
  };

  /* ----------------------------------------------------- running a lesson -- */

  const stop = () => {
    runs++;
    mode = "idle";
    waiting = null;
    canFinish = false;
    chase = null;
    audio?.stopSession();
    emit();
  };

  const start = async (next: "demo" | "take"): Promise<void> => {
    if (mode !== "idle") return;
    const run = ++runs;
    waiting = null;
    let engine: CueAudio;
    try {
      engine = await ensureAudio(); // even if the turn has to wait: only a click may turn the sound on
    } catch (cause) {
      audioError = `Could not start the sound, and a lesson keeps time by it: ${cause instanceof Error ? cause.message : String(cause)}`;
      emit();
      return;
    }
    if (disposed || run !== runs) return;
    audioError = "";

    const slider = sliderNow();
    if (next === "take" && lesson.kind === "tempo" && slider === null) {
      // Its place is unknown until it moves, and this lesson plays a track with it.
      waiting = { value: null, since: 0 };
      emit();
      return;
    }

    mode = next;
    beatSec = 60 / bpm;
    startCtx = engine.currentTime + 0.2 + COUNT_IN * beatSec;
    nextClick = -COUNT_IN;
    nextHit = 0;
    events = [];
    stamps = new Map();
    platterLog = [];
    unknownNotes = 0;
    nudged = 0;
    canFinish = false;
    aids = { see: false, guide: false, sameKick: options.sameKick };
    if (next === "take") {
      // Keep the last take at this tempo on the graph, faintly, to play against.
      const before = [...lessonTakes()].reverse().find((take) => take.bpm === bpm) ?? null;
      clearShown();
      live.hasTake = true;
      live.compare = before;
      live.presses = events;
      goal = pickGoal(slider ?? 0, random);
    }
    chase = null;
    chasedTo = 0;
    if (lesson.kind === "tempo") {
      const demo = next === "demo";
      chase = createChase({ goal: demo ? lesson.example.goal : goal, slider: demo ? lesson.sliderAt(0) : (slider ?? 0) });
      drift = [{ beat: 0, tempo: chase.tempo(), apart: 0 }];
      if (next === "take") live.drift = drift;
    }
    engine.setOn(options);
    engine.startSession({ sound: soundOf(lesson), bpm, beatZero: startCtx, sameKick: options.sameKick, rate: 1 + (chase?.tempo() ?? 0) / 100 });
    emit();
  };

  /** Start the turn that was asked for once the slider has moved and come to rest. */
  const checkWaiting = (perfNow: number) => {
    if (!waiting) return;
    const value = controlOf("deck.tempo").now;
    if (value === null) return;
    if (value !== waiting.value) waiting = { value, since: perfNow };
    else if (perfNow - waiting.since > SLIDER_REST) void start("take");
  };

  const finishTake = () => {
    const at = today();
    const base = { id: at.getTime(), at: at.toISOString(), lesson: lesson.id, deck: deckId, bpm };
    let take: CueTake;
    let nothingCame: boolean;
    if (lesson.kind === "tempo") {
      const scored = scoreTempo(drift, lesson, bpm);
      nothingCame = !scored.moved;
      take = { ...base, kind: "tempo", result: scored, goal: round3(goal), aids, drift: drift.map((s) => [round3(s.beat), round3(s.tempo), round3(s.apart)] as const) };
    } else {
      // Only the platter can say which way a Start/Stop press went.
      const readsMotor = lesson.controls.includes("deck.startStop");
      const scored = scorePresses(events, lesson, bpm, (press) => {
        const stamp = stamps.get(press.beat);
        return readsMotor && stamp !== undefined ? platterAfter(platterLog, stamp) : null;
      });
      nothingCame = scored.pressed === 0;
      heard = { unknownNotes };
      live.scored = scored;
      take = { ...base, kind: "presses", result: scored, presses: events.map((e) => ({ ...e, beat: round3(e.beat) })), heard };
    }
    result = take.result;
    // A take in which nothing came through is shown, and not kept.
    if (!nothingCame) {
      takeFile = withTakes(takeFile, profile.id, lesson.id, [...lessonTakes(), take]);
      takesNote = saveCueTakes(storage, takeFile);
      shownId = take.id;
    }
    stop();
  };

  /** A button went down or up in a take: keep it if the lesson listens for it, and let the page's sound act on it. */
  const record = (role: string, on: boolean, stamp: number) => {
    if (mode !== "take" || !audio || lesson.kind === "tempo") return;
    const control = lesson.listen.find((c: CueButton) => c === role);
    if (!control) return;
    const beat = beatHeardAt(stamp);
    events.push({ beat, control, on });
    if (!on) return;
    stamps.set(beat, stamp);
    live.scored = scorePresses(events, lesson, bpm);
    audio.press(control, audio.currentTime + 0.003, beat);
  };

  /** Move the player's track on: the example's hand, or the real slider and platter. */
  const chaseOn = (engine: CueAudio) => {
    if (!chase || lesson.kind !== "tempo") return;
    const beat = (engine.currentTime - startCtx) / beatSec;
    if (beat <= chasedTo) return;
    const demo = mode === "demo";
    const slider = demo ? lesson.sliderAt(beat) : (sliderNow() ?? 0);
    const nudge = demo ? lesson.nudgedBy(beat) - lesson.nudgedBy(chasedTo) : nudged / beatSec;
    const { rate, base } = chase.step(beat - chasedTo, slider, nudge);
    chasedTo = beat;
    engine.setRate(rate, base, engine.currentTime + chase.catchBeats * beatSec);
    if (beat - (drift[drift.length - 1]?.beat ?? 0) >= 0.12) drift.push({ beat, tempo: chase.tempo(), apart: chase.apart() });
  };

  /* ------------------------------------------------ what the steps ask for -- */

  /** How a step's check stands; an empty state when there is nothing to say yet. */
  const judge = (check: CueCheck): StepStatus => {
    if ("at" in check) {
      const at = place(controlOf(check.control));
      if (at === null) return { text: NOT_SEEN, state: "unknown" };
      return Math.abs(at - check.at) <= check.within ? { text: READY, state: "met" } : { text: check.hint, state: "wanted" };
    }
    if (check.is === "still") {
      if (isTurning()) return { text: check.hint, state: "wanted" };
      return anythingHeard ? { text: "Stopped.", state: "met" } : { text: "", state: "" };
    }
    const padMode = padModes.get(deckId);
    if (padMode === check.control) return { text: READY, state: "met" };
    return { text: check.hint, state: padMode === undefined ? "unknown" : "wanted" };
  };

  const targetsAt = (beat: number | null): (MirrorTarget & { beat?: number })[] => {
    if (mode === "idle") {
      return checksOf(lesson).flatMap((check): MirrorTarget[] => {
        if ("at" in check) return [{ part: partOf(check.control), at: check.at, within: check.within }];
        const { state } = judge(check);
        return state === "wanted" || state === "unknown" ? [{ part: partOf(check.is === "still" ? check.show : check.control) }] : [];
      });
    }
    if (beat === null) return [];
    const demo = mode === "demo";
    if (lesson.kind === "tempo") {
      // In a take this is the answer, so it is off unless asked for.
      if (!demo && !options.answer) return [];
      const nudging = demo && lesson.example.nudges.some((n) => beat >= n.from - 0.5 && beat < n.to);
      return [
        { part: partOf("deck.tempo"), at: sliderPlace(demo ? lesson.sliderAt(beat) : goal), within: GUIDE_WITHIN },
        ...(nudging ? [{ part: partOf("deck.platter") }] : []),
      ];
    }
    if (!demo && !options.guide) return [];
    const next = lesson.nextAt(beat);
    // `beat` only makes the key new for each hit, so the same button twice running asks for a new press.
    return next && next.beat - beat <= 4 ? [{ part: partOf(next.control), beat: next.beat }] : [];
  };

  // Opening the page on a lesson shows its last take, as picking the lesson does.
  showLatest();

  return {
    profile,
    deckState,
    live,

    getSnapshot() {
      snapshot ??= {
        lesson,
        deckId,
        bpm,
        mode,
        waiting: waiting !== null,
        canFinish,
        takes: lessonTakes(),
        shownId,
        result,
        heard,
        takesNote,
        audioError,
        options,
      };
      return snapshot;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    pickLesson(id) {
      const next = cueLessonById(id);
      if (!next || next === lesson || isBusy()) return;
      lesson = next;
      clearShown();
      showLatest();
      emit();
    },

    setDeck(id) {
      if (!decks.has(id) || id === deckId || isBusy()) return;
      deckId = id;
      forgetPlatter();
      emit();
    },

    setBpm(next) {
      if (isBusy() || !CUE_TEMPOS.some((t) => t.bpm === next)) return;
      bpm = next;
      emit();
    },

    setOptions(patch) {
      options = { ...options, ...patch };
      saveCueOptions(storage, options);
      audio?.setOn(options);
      emit();
    },

    start,

    stop() {
      if (isBusy()) stop();
    },

    finish() {
      if (mode === "take" && canFinish) finishTake();
    },

    showTake(id) {
      const take = lessonTakes().find((t) => t.id === id);
      if (!take || isBusy()) return;
      show(take);
      emit();
    },

    forgetTakes() {
      if (isBusy()) return;
      takeFile = withTakes(takeFile, profile.id, lesson.id, []);
      takesNote = saveCueTakes(storage, takeFile);
      clearShown();
      emit();
    },

    onMidi(data, timeStamp) {
      const message = messageOf(data);
      const owners = deckState.handle(message, now());
      anythingHeard = true;
      if (!owners) {
        // Pads in another mode may send notes that were never recorded.
        if (mode === "take" && message.type === "note" && message.value > 0 && message.channel === padChannelOf()) unknownNotes++;
        return;
      }
      for (const control of owners) {
        if (control.cat === "platter") {
          if (control === controlOf("deck.platter") && message.type === "cc") {
            platterStamp = timeStamp;
            readPlatter(timeStamp);
          }
          continue;
        }
        if (control.cat !== "button") continue;
        const wasDown = down.has(control.id);
        if (control.held) down.add(control.id);
        else down.delete(control.id);
        if (control.held) {
          for (const deck of profile.decks) {
            const pressed = roleOf(control.id, deck.id);
            if (pressed?.startsWith("deck.mode")) padModes.set(deck.id, pressed);
          }
        }
        const role = roleOf(control.id, deckId);
        if (!role || control.held === wasDown) continue; // the other deck, or a button repeating itself
        if (role === "deck.startStop" && control.held) nudges.disturb(timeStamp);
        record(role, control.held, timeStamp);
      }
    },

    tick(perfNow) {
      // The platter is read all the time, so its own speed is known before a take begins.
      if (perfNow - platterStamp > 30) readPlatter(perfNow);
      checkWaiting(perfNow);
      if (mode === "idle" || !audio) {
        nudged = 0; // made while nothing was playing
        return null;
      }
      const engine = audio;
      const beat = beatHeardAt(perfNow);
      const beats = length();
      const soon = engine.currentTime + 0.15;
      while (startCtx + nextClick * beatSec < soon) {
        const wanted = nextClick < 0 ? options.countInClicks : options.clickThrough;
        if (wanted && nextClick < beats) engine.click(startCtx + nextClick * beatSec, ((nextClick % 4) + 4) % 4 === 0);
        nextClick++;
      }
      if (mode === "demo" && lesson.kind === "presses") {
        for (let hit = lesson.hits[nextHit]; hit && startCtx + hit.beat * beatSec < soon; hit = lesson.hits[++nextHit]) {
          engine.press(hit.control, Math.max(engine.currentTime, startCtx + hit.beat * beatSec), hit.beat);
        }
      }
      chaseOn(engine);
      nudged = 0;
      if (mode === "take" && lesson.kind === "tempo" && beat >= 0) {
        if (options.see) aids.see = true;
        if (options.answer) aids.guide = true;
      }
      if (mode === "demo" && beat > beats + 0.5) {
        stop();
        return null;
      }
      if (mode === "take" && beat > beats + 0.35) {
        finishTake();
        return null;
      }
      if (!canFinish && mode === "take" && lesson.kind === "tempo" && beat >= FINISH_FROM) {
        canFinish = true;
        emit();
      }
      return beat;
    },

    beatAt: (perfMs) => (mode === "idle" || !audio ? null : beatHeardAt(perfMs)),
    length,
    partOf,
    focusParts: () => [...new Set((lesson.kind === "tempo" ? controlsOf(lesson) : [...lesson.controls, ...checksOf(lesson).map((c) => c.control)]).map(partOf))],

    view() {
      // Everything on the deck, and a margin for the labels round it.
      const boxes = profile.map.controls.flatMap((c) => {
        const part = c.part !== null && roleOf(c.id, deckId) ? profile.layout.parts[c.part] : undefined;
        return part ? [partBox(part)] : [];
      });
      const x = Math.min(...boxes.map((b) => b.x)) - 18;
      const right = Math.max(...boxes.map((b) => b.x + b.w)) + 18;
      const bottom = Math.max(...boxes.map((b) => b.y + b.h)) + 20;
      let y = Math.min(...boxes.map((b) => b.y)) - 28;
      const platter = profile.layout.parts[partOf("deck.platter")];
      // Only the buttons: from the platter's lower edge, so it can still be told where they are.
      if (lesson.view === "buttons" && platter) {
        const edge = partBox(platter);
        y = edge.y + edge.h - 53;
      }
      return { x, y, w: right - x, h: bottom - y };
    },

    count(beat) {
      const beats = length();
      if (beat < 0) return { text: `Count-in ${Math.max(1, Math.floor(beat) + COUNT_IN + 1)}`, doing: "" };
      if (beat >= beats) return { text: "Done", doing: "" };
      const text = `Bar ${Math.floor(beat / 4) + 1} of ${beats / 4} · beat ${Math.floor(beat % 4) + 1}`;
      if (lesson.kind === "tempo") {
        const says = lesson.example.says.find((s) => beat >= s.from && beat < s.to)?.text ?? "";
        return { text, doing: mode === "demo" ? says : "listen, move the slider, then nudge" };
      }
      const next = mode === "demo" || options.guide ? lesson.nextAt(beat) : null;
      if (!next) return { text, doing: "" };
      const left = Math.ceil(next.beat - beat);
      return { text, doing: left <= 0 ? `${next.name}: now` : `${next.name} in ${left}` };
    },

    stepStatuses: () =>
      lesson.steps.map((step): StepStatus => {
        const [check] = step.checks ?? [];
        return mode === "idle" && check ? judge(check) : { text: "", state: "" };
      }),

    targets(beat) {
      const found = targetsAt(beat);
      return { key: JSON.stringify(found), targets: found.map(({ part, at, within }) => ({ part, ...(at === undefined ? {} : { at }), ...(within === undefined ? {} : { within }) })) };
    },

    examplePresses(beat) {
      if (mode !== "demo" || beat === null || lesson.kind === "tempo") return [];
      return [...new Set(lesson.hits.filter((h) => beat >= h.beat && beat < h.beat + 0.3).map((h) => partOf(h.control)))];
    },

    exampleTurn(beat) {
      if (mode !== "demo" || beat === null || beat < 0) return null;
      let turned: number | null = null; // beats it has been turning for
      if (lesson.kind === "tempo") turned = beat + lesson.nudgedBy(beat);
      else if (lesson.controls.includes("deck.startStop")) {
        for (const hit of lesson.hits) if (hit.beat <= beat) turned = hit.free ? null : beat - hit.beat;
      }
      return turned === null ? null : (turned * beatSec * DEGREES_PER_SECOND) % 360;
    },

    match(beat) {
      if (!chase || lesson.kind !== "tempo" || beat === null || beat < 0) return null;
      const at = { tempo: chase.tempo(), apart: chase.apart() };
      return { ...matchNow(at, lesson, bpm), ...at };
    },

    sameKick: () => (mode === "idle" ? options.sameKick : aids.sameKick),
    platter: () => ({ turning: isTurning(), own: nudges.own(), followsSlider: nudges.followsSlider }),

    dispose() {
      disposed = true;
      mode = "idle";
      waiting = null;
      listeners.clear();
      audio?.close();
      audio = null;
    },
  };
}
