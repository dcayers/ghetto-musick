import type { DeckProfile, ResolvedDeck } from "./deck-profile.js";
import { resolveDeck } from "./deck-profile.js";
import { createDeckState, messageOf, place } from "./deck-state.js";
import type { DeckState } from "./deck-state.js";
import { LESSONS, lessonById } from "./lessons.js";
import type { ScratchAudio } from "./scratch-audio.js";
import { createTickCounter, isFaderOpen, scoreAttempt } from "./scratch-engine.js";
import type { FaderCal, FaderSample, Lesson, PlatterSample, ScoreResult } from "./scratch-engine.js";
import { loadCutIns, loadSound, loadTakes, previousOf, saveCutIns, saveSound, saveTakes, takesOf, thin, withTakes } from "./takes.js";
import type { CutInFile, SoundOptions, StorageLike, Take, TakeFile, TracePoint } from "./takes.js";

/**
 * Running a lesson: the example, the count-in, the take, and what is kept.
 *
 * No drawing and no React here. The page hands this every MIDI message and
 * calls `tick` once a frame; it reads `getSnapshot` for what changes rarely
 * (which lesson, which take is on show) and `live` for what changes every
 * frame (the take being played).
 *
 * Time is the audio clock's. Clicks are scheduled on it, and a platter
 * message is placed at the moment its sound is heard (`heardTime`), so a
 * stroke and the click it was played against sit on one timeline.
 *
 * Read-only towards the deck: messages come in, nothing goes back.
 */

export type RunMode = "idle" | "demo" | "take";

/** Clicks before a take or an example starts. */
export const COUNT_IN = 4;

export const TEMPOS: readonly { readonly bpm: number; readonly label: string }[] = [
  { bpm: 60, label: "Slow" },
  { bpm: 75, label: "Medium" },
  { bpm: 90, label: "Fast" },
];

/**
 * The mixer's contour knob decides where along the crossfader a deck's sound
 * starts, and MIDI does not report it. Until the player shows the page, it
 * guesses this far in from the end where the deck is silent. The page's own
 * scratch sound uses the same point, so the guess is right for anyone
 * listening to the page.
 */
export const GUESS_CUT_IN = 0.05;

/** How far inside the cut-in the example's fader hand rests when open. */
const REST_INSIDE = 0.12;

export interface RunnerSnapshot {
  readonly lesson: Lesson;
  readonly deckId: string;
  readonly bpm: number;
  readonly mode: RunMode;
  /** This lesson's saved takes on this deck profile, oldest first. */
  readonly takes: readonly Take[];
  /** Which saved take is on show. */
  readonly shownId: number | null;
  /** The scored take on show; set without `shownId` for a take too thin to keep. */
  readonly result: ScoreResult | null;
  readonly takesNote: string;
  readonly audioError: string;
  /** Where the chosen deck's sound starts on the crossfader. */
  readonly cal: FaderCal;
  /** Whether the chosen deck can be heard through the crossfader now; null until it has moved. */
  readonly crossfaderOpen: boolean | null;
  readonly sound: SoundOptions;
}

/** The take on show or being played. Mutated in place; read it every frame. */
export interface RunnerLive {
  samples: PlatterSample[];
  faderSamples: FaderSample[];
  /** The cut-in the take on show was judged with. */
  faderCal: FaderCal | null;
  /** The take before it at the same tempo, to draw faintly. */
  compare: readonly TracePoint[] | null;
  /** The crossfader, 0 to 1 along its scale, once it has moved. */
  crossfader: number | null;
}

/** A step's target, resolved to the picture part it is drawn on for the chosen deck. */
export interface DeckStepTarget {
  /** Which of the lesson's steps it belongs to. */
  readonly index: number;
  readonly part: string;
  readonly at: number;
  readonly within?: number;
  readonly hint: string;
}

export interface LessonRunner {
  readonly profile: DeckProfile;
  readonly deckState: DeckState;
  readonly live: RunnerLive;
  /** The chosen deck, with its roles looked up. */
  readonly resolved: ResolvedDeck;
  getSnapshot(): RunnerSnapshot;
  subscribe(listener: () => void): () => void;
  pickLesson(id: string): void;
  setDeck(id: string): void;
  setBpm(bpm: number): void;
  setSound(patch: Partial<SoundOptions>): Promise<void>;
  start(mode: "demo" | "take"): Promise<void>;
  stop(): void;
  showTake(id: number): void;
  forgetTakes(): void;
  /** The crossfader is where this deck's sound starts: judge the fader with that from now on. */
  setCutInHere(): void;
  useGuessedCutIn(): void;
  /** One MIDI message from the deck, with the time the browser stamped it. */
  onMidi(data: ArrayLike<number>, timeStamp: number): void;
  /**
   * Once a frame. Schedules what is due on the audio clock and ends a take
   * that has run its length. Returns the beat being heard now, or null while idle.
   */
  tick(perfNow: number): number | null;
  /** The beat heard at a moment of `performance.now()`, or null while idle. Negative during the count-in. */
  beatAt(perfMs: number): number | null;
  /** How far the chosen deck's record has turned from where it started, in degrees. */
  recordDegrees(): number;
  /** The beat within the lesson: the example loops, a take does not. */
  loopBeat(beat: number): number;
  /** Where the example's fader hand is at `openness` 0 (shut) to 1 (resting open), along the crossfader's scale. */
  exampleFaderAt(openness: number): number;
  /** The crossfader value at which the chosen deck's sound starts. */
  cutInPlace(): number;
  /** A value along a part's scale as the picture draws it, turned round where the profile says so. */
  drawn(part: string, value: number): number;
  /** The steps' targets for this lesson and deck. */
  stepTargets(): DeckStepTarget[];
  dispose(): void;
}

export interface LessonRunnerOptions {
  readonly profile: DeckProfile;
  readonly storage: StorageLike | null;
  /** Makes the sound engine on first use. A press must have happened first, or the browser keeps it silent. */
  readonly createAudio: () => Promise<ScratchAudio>;
  readonly lessonId?: string;
  /** `performance.now()`, for a test to stand in for. */
  readonly now?: () => number;
  /** The date, for a test to stand in for. */
  readonly today?: () => Date;
}

export function createLessonRunner({
  profile,
  storage,
  createAudio,
  lessonId,
  now = () => performance.now(),
  today = () => new Date(),
}: LessonRunnerOptions): LessonRunner {
  const firstLesson = LESSONS[0];
  const firstDeck = profile.decks[0];
  if (!firstLesson || !firstDeck) throw new Error(`${profile.name} has no deck to play a lesson on.`);

  const deckState = createDeckState(profile.map);
  const decks = profile.decks.map((deck) => ({ resolved: resolveDeck(profile, deck.id), counter: createTickCounter() }));
  const flipped = new Set(profile.flipped ?? []);

  let lesson = (lessonId ? lessonById(lessonId) : null) ?? firstLesson;
  let deck = decks[0] ?? { resolved: resolveDeck(profile, firstDeck.id), counter: createTickCounter() };
  let bpm = TEMPOS[0]?.bpm ?? 60;
  let mode: RunMode = "idle";
  let beatSec = 60 / bpm;
  /** Audio-clock time of beat 0. */
  let startCtx = 0;
  let nextClick = 0;
  /** The example's fader cuts are scheduled on the audio clock up to this cycle. */
  let nextEdgeCycle = 0;
  /** Platter position that counts as "where the record started". */
  let zeroTicks = 0;
  let exampleSounding = false;
  let result: ScoreResult | null = null;
  let shownId: number | null = null;
  let audioError = "";

  let audio: ScratchAudio | null = null;
  let audioStarting: Promise<ScratchAudio> | null = null;
  let disposed = false;

  const loaded = loadTakes(storage);
  let takeFile: TakeFile = loaded.file;
  let takesNote = loaded.note;
  let cutIns: CutInFile = loadCutIns(storage);
  // The hands' sound always starts off: it needs a press before the browser will play anything.
  let sound: SoundOptions = { ...loadSound(storage), handsSound: false };

  const live: RunnerLive = { samples: [], faderSamples: [], faderCal: null, compare: null, crossfader: null };

  const listeners = new Set<() => void>();
  let snapshot: RunnerSnapshot | null = null;
  const emit = () => {
    snapshot = null;
    for (const listener of listeners) listener();
  };

  /* ------------------------------------------ where the sound starts -- */

  const calFor = (deckId: string): FaderCal => {
    const saved = cutIns[profile.id]?.[deckId];
    if (saved) return saved;
    const silentEnd = profile.decks.find((d) => d.id === deckId)?.silentEnd ?? 1;
    return { closedEnd: silentEnd, cutIn: GUESS_CUT_IN, guess: true };
  };
  const cal = () => calFor(deck.resolved.deck.id);
  const liveFaderOpen = (): boolean | null => (live.crossfader === null ? null : isFaderOpen(live.crossfader, cal()));
  /** The gate for the sound made from the player's hands: the real crossfader, in a lesson that uses it. */
  const handsGate = () => !lesson.fader || liveFaderOpen() !== false;

  const exampleFaderAt = (openness: number): number => {
    const c = cal();
    const open = c.closedEnd === 1 ? 1 - c.cutIn - REST_INSIDE : c.cutIn + REST_INSIDE;
    return c.closedEnd + (open - c.closedEnd) * openness;
  };

  /* ------------------------------------------------------- the takes -- */

  const lessonTakes = () => takesOf(takeFile, profile.id, lesson.id);

  const clearShown = () => {
    live.samples = [];
    live.faderSamples = [];
    live.faderCal = null;
    live.compare = null;
    result = null;
    shownId = null;
  };

  const show = (take: Take) => {
    shownId = take.id;
    live.samples = take.trace.map(([beat, deg]) => ({ beat, deg }));
    live.faderSamples = (take.faderTrace ?? []).map(([beat, value]) => ({ beat, value }));
    live.faderCal = take.result.fader?.cal ?? null;
    live.compare = previousOf(lessonTakes(), take)?.trace ?? null;
    result = take.result;
  };

  const showLatest = () => {
    const mine = lessonTakes();
    const latest = mine[mine.length - 1];
    if (latest) show(latest);
  };

  /* ------------------------------------------------------- the clock -- */

  const beatHeardAt = (perfMs: number): number => (audio ? (audio.heardTime(perfMs) - startCtx) / beatSec : 0);
  const loopBeat = (beat: number): number => (beat < 0 || mode !== "demo" ? beat : beat % lesson.beats);
  const demoSoundOn = () => (mode === "demo" && sound.exampleSound) || (mode === "take" && sound.exampleInTake);

  const ensureAudio = async (): Promise<ScratchAudio> => {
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

  /**
   * Schedule the example's fader cuts on the audio clock, a little ahead, so
   * they land exactly where the lesson puts them rather than on the next
   * screen refresh.
   */
  const scheduleExampleFader = (engine: ScratchAudio) => {
    if (!lesson.fader) return;
    const ahead = (engine.currentTime + 0.3 - startCtx) / beatSec;
    const events: (readonly [number, 0 | 1])[] = [];
    while (nextEdgeCycle * lesson.fader.cycle < ahead) {
      const c = nextEdgeCycle * lesson.fader.cycle;
      const inTake = mode !== "take" || c < lesson.beats;
      if (c >= 0 && inTake) {
        for (const [from, to] of lesson.fader.open) {
          events.push([startCtx + (c + from) * beatSec, 1], [startCtx + (c + to) * beatSec, 0]);
        }
      }
      nextEdgeCycle++;
    }
    engine.scheduleGate(events);
  };

  /* ------------------------------------------------- running a lesson -- */

  const stop = () => {
    mode = "idle";
    if (audio) {
      audio.setRecord(0, 0, 0);
      audio.setGate(handsGate());
    }
    exampleSounding = false;
    emit();
  };

  const finishTake = () => {
    const fader = lesson.fader && live.faderCal ? { samples: live.faderSamples, cal: live.faderCal } : null;
    const scored = scoreAttempt(live.samples, lesson, beatSec * 1000, fader);
    result = scored;
    // A take with no scratch in it is shown, and not kept.
    if (scored.made.length >= 2) {
      const at = today();
      const take: Take = {
        id: at.getTime(),
        at: at.toISOString(),
        lesson: lesson.id,
        deck: deck.resolved.deck.id,
        bpm,
        result: scored,
        trace: thin(live.samples),
        ...(fader ? { faderTrace: live.faderSamples.map((s): TracePoint => [Math.round(s.beat * 1000) / 1000, Math.round(s.value * 127) / 127]) } : {}),
      };
      takeFile = withTakes(takeFile, profile.id, lesson.id, [...lessonTakes(), take]);
      takesNote = saveTakes(storage, takeFile);
      shownId = take.id;
    }
    stop();
  };

  const onPlatter = (ticks: number, stamp: number) => {
    const degrees = (ticks - zeroTicks) / deck.resolved.ticksPerDegree;
    if (mode === "take" && audio) {
      const beat = beatHeardAt(stamp);
      // Until the count-in ends, wherever the record rests is the starting point.
      if (beat < -0.1) zeroTicks = ticks;
      else if (beat <= lesson.beats + 0.3) live.samples.push({ beat, deg: degrees });
    }
    if (sound.handsSound && audio && !demoSoundOn()) audio.setRecord((ticks - zeroTicks) / deck.resolved.ticksPerDegree, 0, 1);
  };

  const onCrossfader = (value: number, stamp: number) => {
    const wasOpen = liveFaderOpen();
    live.crossfader = value;
    if (mode === "take" && audio && lesson.fader) {
      const beat = beatHeardAt(stamp);
      if (beat <= lesson.beats + 0.3) live.faderSamples.push({ beat, value });
    }
    const isOpen = liveFaderOpen();
    if (wasOpen === isOpen) return;
    if (sound.handsSound && audio && !demoSoundOn()) audio.setGate(handsGate());
    emit();
  };

  return {
    profile,
    deckState,
    live,
    get resolved() {
      return deck.resolved;
    },

    getSnapshot() {
      snapshot ??= {
        lesson,
        deckId: deck.resolved.deck.id,
        bpm,
        mode,
        takes: lessonTakes(),
        shownId,
        result,
        takesNote,
        audioError,
        cal: cal(),
        crossfaderOpen: liveFaderOpen(),
        sound,
      };
      return snapshot;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    pickLesson(id) {
      const next = lessonById(id);
      if (!next || next === lesson || mode !== "idle") return;
      lesson = next;
      clearShown();
      showLatest();
      audio?.setGate(handsGate());
      emit();
    },

    setDeck(id) {
      const next = decks.find((d) => d.resolved.deck.id === id);
      if (!next || next === deck || mode !== "idle") return;
      deck = next;
      zeroTicks = deck.counter.position;
      audio?.setGate(handsGate());
      emit();
    },

    setBpm(next) {
      if (mode !== "idle" || !TEMPOS.some((t) => t.bpm === next)) return;
      bpm = next;
      emit();
    },

    async setSound(patch) {
      sound = { ...sound, ...patch };
      saveSound(storage, sound);
      emit();
      if (patch.handsSound === true) {
        try {
          const engine = await ensureAudio();
          zeroTicks = deck.counter.position;
          if (!demoSoundOn()) engine.setGate(handsGate());
        } catch (cause) {
          audioError = `Could not start the sound: ${cause instanceof Error ? cause.message : String(cause)}`;
          sound = { ...sound, handsSound: false };
          emit();
        }
      } else if (patch.handsSound === false && !demoSoundOn()) {
        audio?.setRecord(0, 0, 0);
      }
    },

    async start(next) {
      if (mode !== "idle") return;
      let engine: ScratchAudio;
      try {
        engine = await ensureAudio();
      } catch (cause) {
        audioError = `Could not start the sound, and a lesson keeps time by it: ${cause instanceof Error ? cause.message : String(cause)}`;
        emit();
        return;
      }
      if (disposed || mode !== "idle") return;
      audioError = "";
      mode = next;
      beatSec = 60 / bpm;
      startCtx = engine.currentTime + 0.15 + COUNT_IN * beatSec;
      nextClick = -COUNT_IN;
      nextEdgeCycle = 0;
      exampleSounding = false;
      if (next === "take") {
        // Keep the last take at this tempo on the graph, faintly, to play against.
        const before = [...lessonTakes()].reverse().find((t) => t.bpm === bpm)?.trace ?? null;
        clearShown();
        live.compare = before;
        zeroTicks = deck.counter.position;
        if (lesson.fader) {
          live.faderCal = cal();
          // The crossfader only reports when it moves, so the take starts from wherever it was last seen.
          if (live.crossfader !== null) live.faderSamples.push({ beat: -COUNT_IN, value: live.crossfader });
        }
      }
      emit();
    },

    stop() {
      if (mode !== "idle") stop();
    },

    showTake(id) {
      const take = lessonTakes().find((t) => t.id === id);
      if (!take || mode !== "idle") return;
      show(take);
      emit();
    },

    forgetTakes() {
      if (mode !== "idle") return;
      takeFile = withTakes(takeFile, profile.id, lesson.id, []);
      takesNote = saveTakes(storage, takeFile);
      clearShown();
      emit();
    },

    setCutInHere() {
      const at = live.crossfader;
      if (at === null || mode !== "idle") return;
      // With any contour the deck is silent only near one end, so the nearer end is the silent one.
      const closedEnd = at >= 0.5 ? 1 : 0;
      const shown: FaderCal = { closedEnd, cutIn: closedEnd === 1 ? 1 - at : at, at: today().toISOString() };
      cutIns = { ...cutIns, [profile.id]: { ...cutIns[profile.id], [deck.resolved.deck.id]: shown } };
      saveCutIns(storage, cutIns);
      if (audio && !demoSoundOn()) audio.setGate(handsGate());
      emit();
    },

    useGuessedCutIn() {
      if (mode !== "idle") return;
      const { [deck.resolved.deck.id]: _dropped, ...rest } = cutIns[profile.id] ?? {};
      cutIns = { ...cutIns, [profile.id]: rest };
      saveCutIns(storage, cutIns);
      if (audio && !demoSoundOn()) audio.setGate(handsGate());
      emit();
    },

    onMidi(data, timeStamp) {
      const message = messageOf(data);
      // Everything goes to the picture first, buttons included.
      const owners = deckState.handle(message, now());
      if (message.type !== "cc" || !owners) return;
      for (const d of decks) {
        const { platter } = d.resolved;
        if (message.channel === platter.channel && message.number === platter.number) {
          const ticks = d.counter.push(message.value);
          if (d === deck) onPlatter(ticks, timeStamp);
          return;
        }
      }
      const crossfader = owners.find((c) => c.id === deck.resolved.crossfader.controlId);
      const value = crossfader ? place(crossfader) : null;
      if (value !== null) onCrossfader(value, timeStamp);
    },

    tick(perfNow) {
      if (mode === "idle" || !audio) return null;
      const engine = audio;
      const beat = beatHeardAt(perfNow);
      const last = mode === "take" ? lesson.beats : Infinity;
      while (startCtx + nextClick * beatSec < engine.currentTime + 0.15) {
        if (sound.clicks && nextClick < last) engine.click(startCtx + nextClick * beatSec, ((nextClick % 4) + 4) % 4 === 0);
        nextClick++;
      }
      if (demoSoundOn()) {
        if (!exampleSounding) {
          // Take over the gate from the hands: start from the example's fader and schedule its cuts.
          exampleSounding = true;
          engine.setGate(true);
          nextEdgeCycle = Math.max(0, Math.floor((engine.currentTime - startCtx) / beatSec / (lesson.fader?.cycle ?? 1)));
        }
        scheduleExampleFader(engine);
        // The engine renders what is due now; it reaches the speakers one output delay later, as the clicks do.
        const b = loopBeat((engine.currentTime - startCtx) / beatSec);
        const playing = b >= 0 && b < lesson.beats;
        engine.setRecord(playing ? lesson.position(b) : 0, playing ? lesson.velocity(b) / beatSec : 0, 1);
      } else {
        if (exampleSounding) {
          exampleSounding = false;
          engine.setGate(handsGate());
        }
        if (!sound.handsSound) engine.setRecord(0, 0, 0);
      }
      if (mode === "take" && beat > lesson.beats + 0.35) {
        finishTake();
        return null;
      }
      return beat;
    },

    beatAt: (perfMs) => (mode === "idle" || !audio ? null : beatHeardAt(perfMs)),
    recordDegrees: () => (deck.counter.position - zeroTicks) / deck.resolved.ticksPerDegree,
    loopBeat,
    exampleFaderAt,
    cutInPlace() {
      const c = cal();
      return c.closedEnd === 1 ? 1 - c.cutIn : c.cutIn;
    },
    drawn: (part, value) => (flipped.has(part) ? 1 - value : value),

    stepTargets() {
      const c = cal();
      const out: DeckStepTarget[] = [];
      lesson.steps.forEach((step, index) => {
        for (const target of step.targets ?? []) {
          // "faderRest": open, just inside where the sound starts; "faderShut": at the silent end.
          const at = target.at === "faderRest" ? exampleFaderAt(1) : target.at === "faderShut" ? c.closedEnd : target.at;
          // Shut is met anywhere in the silent stretch; a hair less, so its edge does not count.
          const within = target.at === "faderShut" ? c.cutIn * 0.99 : target.within;
          out.push({ index, part: deck.resolved.partOf(target.role), at, hint: target.hint, ...(within === undefined ? {} : { within }) });
        }
      });
      return out;
    },

    dispose() {
      disposed = true;
      mode = "idle";
      listeners.clear();
      audio?.close();
      audio = null;
    },
  };
}
