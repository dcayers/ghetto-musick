import type { BlendAudio, BlendLevels, ChannelMix } from "./blend-audio.js";
import type { CcAddress, DeckProfile, ResolvedBlend } from "./deck-profile.js";
import { resolveBlend } from "./deck-profile.js";
import { createDeckState, messageOf, place } from "./deck-state.js";
import type { DeckState } from "./deck-state.js";
import { COUNT_IN } from "./lesson-runner.js";
import type { DeckStepTarget, RunMode } from "./lesson-runner.js";
import { previousOf, takesOf, withTakes } from "./takes.js";
import type { StorageLike, TracePoint } from "./takes.js";
import { EQ_CENTRE, LANE_ROLES, laneRole, scoreTransition } from "./transition-engine.js";
import type { LaneControl, LaneKey, LaneSample, Side, TakeLanes, Transition, TransitionControl, TransitionResult } from "./transition-engine.js";
import { loadTransitionOptions, loadTransitionTakes, saveTransitionOptions, saveTransitionTakes } from "./transition-takes.js";
import type { TransitionOptions, TransitionTake, TransitionTakeFile } from "./transition-takes.js";
import { TRANSITIONS, transitionById } from "./transitions.js";

/**
 * Running a transition lesson: the example, the count-in, the take, and what
 * is kept. The same shape as the scratch lessons' runner (`lesson-runner.ts`):
 * no drawing and no React, every MIDI message handed in, `tick` once a frame.
 *
 * What differs is what is listened to and what is played. A take records the
 * places of the channel faders and knobs the lesson names, over the bars, and
 * the page plays two tracks of its own through a small mixer that follows
 * the example (while watching) or those real controls (during a take).
 *
 * Time is the audio clock's, and a control's move is placed at the moment its
 * sound is heard, so the moves and the music sit on one timeline.
 *
 * Read-only towards the deck: messages come in, nothing goes back.
 */

export const TRANSITION_TEMPOS: readonly { readonly bpm: number; readonly label: string }[] = [
  { bpm: 100, label: "Steady" },
  { bpm: 124, label: "Club" },
];

/** How near the moving example counts as on it, while it is drawn on the picture. */
const GUIDE_WITHIN: Readonly<Record<LaneControl, number>> = { fader: 0.12, low: 0.08, high: 0.08, filter: 0.08 };

const SIDES: readonly Side[] = ["out", "in"];

export interface TransitionSnapshot {
  readonly lesson: Transition;
  /** The deck whose track is going out, and the one whose track is coming in. */
  readonly outDeckId: string;
  readonly inDeckId: string;
  readonly bpm: number;
  readonly mode: RunMode;
  /** This lesson's saved takes on this deck profile, oldest first. */
  readonly takes: readonly TransitionTake[];
  /** Which saved take is on show. */
  readonly shownId: number | null;
  /** The scored take on show; set without `shownId` for a take in which nothing moved, which is not kept. */
  readonly result: TransitionResult | null;
  readonly takesNote: string;
  readonly audioError: string;
  readonly options: TransitionOptions;
}

/** The take on show or being played. Mutated in place; read it every frame. */
export interface TransitionLive {
  lanes: Partial<Record<LaneKey, LaneSample[]>>;
  /** The take before it at the same tempo, to draw faintly. */
  compare: TakeLanes | null;
}

/** Where the example has one control at a beat, as the picture takes it. */
export interface GuideTarget {
  readonly part: string;
  readonly at: number;
  readonly within: number;
}

/** Bar and beat, counting from 1, and which moves are being made. */
export interface BarCount {
  readonly text: string;
  /** "now: incoming fader up", or "". */
  readonly doing: string;
}

/** Where a beat is in the lesson, as a DJ counts it. */
export function barCount(lesson: Transition, beat: number): BarCount {
  if (beat < 0) return { text: `Count-in ${Math.floor(beat) + COUNT_IN + 1}`, doing: "" };
  if (beat >= lesson.beats) return { text: "Done", doing: "" };
  const bar = Math.floor(beat / 4) + 1;
  const moving = lesson.moves.filter((m) => beat >= m.from - 1 && beat <= m.to + 0.5).map((m) => m.label.toLowerCase());
  return {
    text: `Bar ${bar} of ${lesson.bars} · beat ${Math.floor(beat % 4) + 1}`,
    doing: moving.length ? `now: ${[...new Set(moving)].join(", ")}` : "",
  };
}

export interface TransitionRunner {
  readonly profile: DeckProfile;
  readonly deckState: DeckState;
  readonly live: TransitionLive;
  /** Both decks of the transition, with their roles looked up. */
  readonly blend: ResolvedBlend;
  getSnapshot(): TransitionSnapshot;
  subscribe(listener: () => void): () => void;
  pickLesson(id: string): void;
  /** Choose which deck's track goes out; the other one's comes in. */
  setOutDeck(id: string): void;
  setBpm(bpm: number): void;
  setOptions(patch: Partial<TransitionOptions>): void;
  start(mode: "demo" | "take"): Promise<void>;
  stop(): void;
  showTake(id: number): void;
  forgetTakes(): void;
  /** One MIDI message from the deck, with the time the browser stamped it. */
  onMidi(data: ArrayLike<number>, timeStamp: number): void;
  /**
   * Once a frame. Schedules clicks on the audio clock, sets the page's mixer,
   * and ends an example or a take that has run its length. Returns the beat
   * being heard now, or null while idle.
   */
  tick(perfNow: number): number | null;
  /** The beat heard at a moment of `performance.now()`, or null while idle. Negative during the count-in. */
  beatAt(perfMs: number): number | null;
  /** The picture part a lesson's control is drawn on, for the decks as chosen. */
  partOf(control: TransitionControl): string;
  /** The steps' resting targets for this lesson and these decks. */
  stepTargets(): DeckStepTarget[];
  /** Where the example has each of the lesson's controls at a beat. */
  guideTargets(beat: number): GuideTarget[];
  /** What the page's own mixer is set to, or null while nothing plays. */
  mixLevels(): BlendLevels | null;
  dispose(): void;
}

export interface TransitionRunnerOptions {
  readonly profile: DeckProfile;
  readonly storage: StorageLike | null;
  /** Makes the sound engine on first use. A press must have happened first, or the browser keeps it silent. */
  readonly createAudio: () => Promise<BlendAudio>;
  readonly lessonId?: string;
  /** `performance.now()`, for a test to stand in for. */
  readonly now?: () => number;
  /** The date, for a test to stand in for. */
  readonly today?: () => Date;
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000;

export function createTransitionRunner({
  profile,
  storage,
  createAudio,
  lessonId,
  now = () => performance.now(),
  today = () => new Date(),
}: TransitionRunnerOptions): TransitionRunner {
  const firstLesson = TRANSITIONS[0];
  const firstDeck = profile.decks[0];
  if (!firstLesson || !firstDeck) throw new Error(`${profile.name} has no deck to play a lesson on.`);

  const deckState = createDeckState(profile.map);
  // Resolved once, so a profile put together wrongly fails here and not mid-take.
  const blends = new Map(profile.decks.map((deck) => [deck.id, resolveBlend(profile, deck.id)]));

  let lesson = (lessonId ? transitionById(lessonId) : null) ?? firstLesson;
  let blend = blends.get(firstDeck.id) ?? resolveBlend(profile, firstDeck.id);
  let bpm = TRANSITION_TEMPOS[0]?.bpm ?? 100;
  let mode: RunMode = "idle";
  let beatSec = 60 / bpm;
  /** Audio-clock time of beat 0. */
  let startCtx = 0;
  let nextClick = 0;
  let result: TransitionResult | null = null;
  let shownId: number | null = null;
  let audioError = "";

  let audio: BlendAudio | null = null;
  let audioStarting: Promise<BlendAudio> | null = null;
  let disposed = false;

  const loaded = loadTransitionTakes(storage);
  let takeFile: TransitionTakeFile = loaded.file;
  let takesNote = loaded.note;
  let options = loadTransitionOptions(storage);

  const live: TransitionLive = { lanes: {}, compare: null };

  const listeners = new Set<() => void>();
  let snapshot: TransitionSnapshot | null = null;
  const emit = () => {
    snapshot = null;
    for (const listener of listeners) listener();
  };

  /* -------------------------------------------------------- the controls -- */

  const addressOf = (side: Side, control: LaneControl): CcAddress => blend[side][LANE_ROLES[control]];
  const laneAddress = (key: LaneKey): CcAddress => {
    const { side, control } = laneRole(key);
    return addressOf(side, control);
  };
  const partOf = (control: TransitionControl): string => (control === "crossfader" ? blend.out.crossfader.part : laneAddress(control).part);

  /** Where a control is now, from the mixer, or null when it has not moved in this visit. */
  const livePlace = (address: CcAddress): number | null => {
    const control = deckState.byId.get(address.controlId);
    return control ? place(control) : null;
  };

  /* ------------------------------------------------------------ the takes -- */

  const lessonTakes = () => takesOf(takeFile, profile.id, lesson.id);

  const clearShown = () => {
    live.lanes = {};
    live.compare = null;
    result = null;
    shownId = null;
  };

  const samplesOf = (lanes: TransitionTake["lanes"]): Partial<Record<LaneKey, LaneSample[]>> => {
    const out: Partial<Record<LaneKey, LaneSample[]>> = {};
    for (const key of lesson.laneKeys) out[key] = (lanes[key] ?? []).map(([beat, value]) => ({ beat, value }));
    return out;
  };

  const show = (take: TransitionTake) => {
    shownId = take.id;
    live.lanes = samplesOf(take.lanes);
    const before = previousOf(lessonTakes(), take);
    live.compare = before ? samplesOf(before.lanes) : null;
    result = take.result;
  };

  const showLatest = () => {
    const mine = lessonTakes();
    const latest = mine[mine.length - 1];
    if (latest) show(latest);
  };

  /* ------------------------------------------------------------ the clock -- */

  const beatHeardAt = (perfMs: number): number => (audio ? (audio.heardTime(perfMs) - startCtx) / beatSec : 0);

  const ensureAudio = async (): Promise<BlendAudio> => {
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
   * Set the page's mixer to the example (while watching) or to the real mixer
   * (in a take). A control the lesson does not use rests at the middle in the
   * example, and follows the mixer in a take.
   */
  const mixTo = (engine: BlendAudio, beat: number) => {
    engine.setTracksOn(options.tracks);
    for (const side of SIDES) {
      const placeOf = (control: LaneControl): number => {
        const key: LaneKey = `${side}.${control}`;
        const used = lesson.laneKeys.includes(key);
        if (mode === "demo") return used ? lesson.at(key, Math.max(0, beat)) : EQ_CENTRE;
        return livePlace(addressOf(side, control)) ?? (used ? lesson.startAt(key) : EQ_CENTRE);
      };
      const channel: ChannelMix = { fader: placeOf("fader"), low: placeOf("low"), high: placeOf("high"), filter: placeOf("filter") };
      engine.mix(side, channel);
    }
  };

  /* ----------------------------------------------------- running a lesson -- */

  const stop = () => {
    mode = "idle";
    audio?.stopTracks();
    emit();
  };

  const finishTake = () => {
    const scored = scoreTransition(live.lanes, lesson, bpm);
    result = scored;
    // A take in which nothing came through is shown, and not kept.
    if (scored.moves.some((m) => m.touched)) {
      const at = today();
      const lanes: Partial<Record<LaneKey, TracePoint[]>> = {};
      for (const key of lesson.laneKeys) lanes[key] = (live.lanes[key] ?? []).map((s): TracePoint => [round3(s.beat), round3(s.value)]);
      const take: TransitionTake = {
        id: at.getTime(),
        at: at.toISOString(),
        lesson: lesson.id,
        decks: { out: blend.out.deck.id, in: blend.in.deck.id },
        bpm,
        result: scored,
        lanes,
      };
      takeFile = withTakes(takeFile, profile.id, lesson.id, [...lessonTakes(), take]);
      takesNote = saveTransitionTakes(storage, takeFile);
      shownId = take.id;
    }
    stop();
  };

  // Opening the page on a lesson shows its last take, as picking the lesson does.
  showLatest();

  return {
    profile,
    deckState,
    live,
    get blend() {
      return blend;
    },

    getSnapshot() {
      snapshot ??= {
        lesson,
        outDeckId: blend.out.deck.id,
        inDeckId: blend.in.deck.id,
        bpm,
        mode,
        takes: lessonTakes(),
        shownId,
        result,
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
      const next = transitionById(id);
      if (!next || next === lesson || mode !== "idle") return;
      lesson = next;
      clearShown();
      showLatest();
      emit();
    },

    setOutDeck(id) {
      const next = blends.get(id);
      if (!next || next === blend || mode !== "idle") return;
      blend = next;
      emit();
    },

    setBpm(next) {
      if (mode !== "idle" || !TRANSITION_TEMPOS.some((t) => t.bpm === next)) return;
      bpm = next;
      emit();
    },

    setOptions(patch) {
      options = { ...options, ...patch };
      saveTransitionOptions(storage, options);
      emit();
    },

    async start(next) {
      if (mode !== "idle") return;
      let engine: BlendAudio;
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
      startCtx = engine.currentTime + 0.2 + COUNT_IN * beatSec;
      nextClick = -COUNT_IN;
      if (next === "take") {
        // Keep the last take at this tempo on the graph, faintly, to play against.
        const before = [...lessonTakes()].reverse().find((t) => t.bpm === bpm);
        clearShown();
        live.compare = before ? samplesOf(before.lanes) : null;
        // The mixer only reports what moves, so each lane starts from where its control was last seen.
        for (const key of lesson.laneKeys) {
          const at = livePlace(laneAddress(key));
          live.lanes[key] = at === null ? [] : [{ beat: -COUNT_IN, value: at, seed: true }];
        }
      }
      // Started a bar before bar 1, so the outgoing track is already playing through the count-in.
      engine.setTracksOn(options.tracks);
      engine.startTracks(startCtx - COUNT_IN * beatSec, bpm);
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
      takesNote = saveTransitionTakes(storage, takeFile);
      clearShown();
      emit();
    },

    onMidi(data, timeStamp) {
      // Everything goes to the picture, buttons included.
      const owners = deckState.handle(messageOf(data), now());
      if (!owners || mode !== "take" || !audio) return;
      // A control that moved is kept if it is one of this lesson's lanes.
      for (const key of lesson.laneKeys) {
        const { controlId } = laneAddress(key);
        const control = owners.find((c) => c.id === controlId);
        const value = control ? place(control) : null;
        if (value === null) continue;
        const beat = beatHeardAt(timeStamp);
        if (beat <= lesson.beats + 0.3) (live.lanes[key] ??= []).push({ beat, value });
      }
    },

    tick(perfNow) {
      if (mode === "idle" || !audio) return null;
      const engine = audio;
      const beat = beatHeardAt(perfNow);
      while (startCtx + nextClick * beatSec < engine.currentTime + 0.15) {
        const inCountIn = nextClick < 0;
        const wanted = inCountIn ? options.countInClicks : options.clickThrough;
        if (wanted && nextClick < lesson.beats) engine.click(startCtx + nextClick * beatSec, ((nextClick % 4) + 4) % 4 === 0);
        nextClick++;
      }
      // The page's mixer follows what is due now; it reaches the speakers one output delay later, as the clicks do.
      mixTo(engine, (engine.currentTime - startCtx) / beatSec);
      // The example plays once through: a transition has an end, where a scratch loops.
      if (mode === "demo" && beat > lesson.beats + 1) {
        stop();
        return null;
      }
      if (mode === "take" && beat > lesson.beats + 0.35) {
        finishTake();
        return null;
      }
      return beat;
    },

    beatAt: (perfMs) => (mode === "idle" || !audio ? null : beatHeardAt(perfMs)),
    partOf,

    stepTargets() {
      const out: DeckStepTarget[] = [];
      lesson.steps.forEach((step, index) => {
        for (const target of step.targets ?? []) {
          out.push({ index, part: partOf(target.control), at: target.at, within: target.within, hint: target.hint });
        }
      });
      return out;
    },

    guideTargets(beat) {
      const b = Math.min(lesson.beats, Math.max(0, beat));
      return lesson.laneKeys.map((key) => ({ part: laneAddress(key).part, at: lesson.at(key, b), within: GUIDE_WITHIN[laneRole(key).control] }));
    },

    mixLevels: () => audio?.levels() ?? null,

    dispose() {
      disposed = true;
      mode = "idle";
      listeners.clear();
      audio?.close();
      audio = null;
    },
  };
}
