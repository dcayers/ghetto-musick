import type { BlendAudio, BlendLevels, ChannelMix, TrackSound } from "./blend-audio.js";
import type { Box, ButtonAddress, CcAddress, DeckButton, DeckProfile, PanelControl, ResolvedBlend } from "./deck-profile.js";
import { DECK_BUTTONS, PANEL_CONTROLS, partBox, resolveBlend, resolvePanel } from "./deck-profile.js";
import { createDeckState, messageOf, place } from "./deck-state.js";
import type { DeckState } from "./deck-state.js";
import { COUNT_IN } from "./lesson-runner.js";
import type { DeckStepTarget, RunMode } from "./lesson-runner.js";
import { DEGREES_PER_SECOND_AT_33, GUESS_CUT_IN } from "./scratch-engine.js";
import { READY } from "./step-status.js";
import type { OwnStepTarget, StepStatus } from "./step-status.js";
import { loadCutIns, previousOf, takesOf, withTakes } from "./takes.js";
import type { StorageLike, TracePoint } from "./takes.js";
import { EQ_CENTRE, cameThrough, laneRole, otherSide, pulledBack, scoreTransition, spinExample } from "./transition-engine.js";
import type {
  ButtonKey,
  CutIns,
  LaneControl,
  LaneKey,
  LaneSample,
  PlatterKey,
  PressSample,
  SharedLane,
  Side,
  StateTarget,
  TakeLanes,
  Transition,
  TransitionControl,
  TransitionResult,
  TurnSample,
} from "./transition-engine.js";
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
 * the example (while watching) or those real controls (during a take). Some
 * lessons also use the FX paddles, the loop buttons, the crossfader or a
 * record; a take records those too, and the page's sound follows them.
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

/** A lesson can also be opened at the tempo of a transition the player planned, within reason. */
const PLANNED_TEMPOS = [60, 200] as const;

/** How near the moving example counts as on it, while it is drawn on the picture. */
const GUIDE_WITHIN: Readonly<Record<LaneControl | SharedLane, number>> = { fader: 0.12, low: 0.08, mid: 0.08, high: 0.08, filter: 0.08, crossfader: 0.1, "fx.depth": 0.1 };

/** The effect's level until the page has seen the FX Depth knob. */
const DEFAULT_DEPTH = 0.7;

/** A record under the motor reports many times in this long; one standing still, not at all. */
const TURNING_MS = 300;

const FX_BUTTONS: readonly PanelControl[] = PANEL_CONTROLS.filter((name) => name.startsWith("fx."));

/** Pulled back further than this, a record is being spun: enough to stop asking for it. */
const SPUN = 90;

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
  /** Buttons and paddles going down and up, in a lesson with presses. */
  presses: PressSample[];
  comparePresses: readonly PressSample[] | null;
  /** How far each record has turned, in a lesson that pulls one back. */
  platters: Partial<Record<PlatterKey, TurnSample[]>>;
  comparePlatters: Readonly<Partial<Record<PlatterKey, readonly TurnSample[]>>> | null;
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

interface QuickMove {
  readonly key: string;
  readonly at: number;
  readonly label: string;
}

/** The lesson's presses, cuts and spins, and in such a lesson its moves made in one go, in time order. */
function quickMoves(lesson: Transition): QuickMove[] {
  const events: QuickMove[] = [...(lesson.presses ?? []), ...(lesson.cuts ?? []), ...(lesson.spins ?? []).map((x) => ({ key: x.key, label: x.label, at: x.from }))];
  if (events.length === 0) return events;
  const quick = lesson.moves.filter((m) => m.length <= 0.5).map((m) => ({ key: m.key, label: m.label, at: m.mid }));
  return [...events, ...quick].sort((a, b) => a.at - b.at);
}

/**
 * How the page's own tracks sound in a lesson. A little lower with the riff
 * on top, so an echo or a tight loop does not clip, and lower again with a
 * crossfader throw, where both kicks can land together at full.
 */
export const soundOf = (lesson: Transition): TrackSound => ({
  effect: lesson.effect ?? null,
  riff: lesson.riff ?? false,
  level: lesson.cuts ? 0.55 : lesson.riff ? 0.7 : 0.8,
});

/** The part of the unit a lesson shows: the mixer, and any of the parts it points at that lie outside it. */
export function viewFor(profile: DeckProfile, parts: readonly string[]): Box {
  const whole = profile.layout.view;
  const mixer = profile.mixerView ?? whole;
  let [x0, y0, x1, y1] = [mixer.x, mixer.y, mixer.x + mixer.w, mixer.y + mixer.h];
  for (const id of parts) {
    const part = profile.layout.parts[id];
    if (!part) continue;
    const b = partBox(part);
    if (b.x >= mixer.x && b.y >= mixer.y && b.x + b.w <= mixer.x + mixer.w && b.y + b.h <= mixer.y + mixer.h) continue;
    x0 = Math.min(x0, b.x - 24);
    y0 = Math.min(y0, b.y - 24);
    x1 = Math.max(x1, b.x + b.w + 24);
    y1 = Math.max(y1, b.y + b.h + 24);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Where a beat is in the lesson, as a DJ counts it. */
export function barCount(lesson: Transition, beat: number): BarCount {
  if (beat < 0) return { text: `Count-in ${Math.floor(beat) + COUNT_IN + 1}`, doing: "" };
  if (beat >= lesson.beats) return { text: "Done", doing: "" };
  const bar = Math.floor(beat / 4) + 1;
  const quick = quickMoves(lesson);
  const moving = lesson.moves.filter((m) => !quick.some((q) => q.key === m.key) && beat >= m.from - 1 && beat <= m.to + 0.5).map((m) => m.label.toLowerCase());
  let doing = moving.length ? `now: ${[...new Set(moving)].join(", ")}` : "";
  // A press, a cut or a spin is over in a moment, so it is counted in.
  const next = quick.filter((q) => beat >= q.at - 4 && beat < q.at + 0.5);
  const first = next[0];
  if (first) {
    const left = Math.ceil(first.at - beat);
    const names = next.filter((q) => q.at === first.at).map((q) => q.label.toLowerCase());
    doing = `${left > 0 ? `in ${left}` : "now"}: ${names.join(" and ")}${doing && first.at - beat > 1 ? ` · ${doing}` : ""}`;
  }
  return { text: `Bar ${bar} of ${lesson.bars} · beat ${Math.floor(beat % 4) + 1}`, doing };
}

export interface TransitionRunner {
  readonly profile: DeckProfile;
  readonly deckState: DeckState;
  readonly live: TransitionLive;
  /** Both decks of the transition, with their roles looked up. */
  readonly blend: ResolvedBlend;
  getSnapshot(): TransitionSnapshot;
  subscribe(listener: () => void): () => void;
  /** Open a lesson, at the tempo of a transition the player planned if one is given. */
  pickLesson(id: string, bpm?: number): void;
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
  /** How each control should be before starting, for this lesson and these decks. One with no place says how it stands itself. */
  stepTargets(): (DeckStepTarget | OwnStepTarget)[];
  /** The part of the unit this lesson shows. */
  view(): Box;
  /** Where the example has each of the lesson's controls at a beat. */
  guideTargets(beat: number): GuideTarget[];
  /** The parts to press or pull back now: from two beats before until made, or three beats after. */
  dueParts(beat: number): string[];
  /** The controls the example is holding down at a beat, by id in the map. Empty unless it is playing. */
  examplePressed(beat: number | null): ReadonlySet<string>;
  /** In a lesson that pulls a record back: which one, and how far the example's has turned at a beat. */
  exampleRecord(beat: number): { readonly part: string; readonly degrees: number } | null;
  /** Whether the player has shown FlowGraph where both decks' sound starts on the crossfader. */
  cutInsShown(): boolean;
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

const sideOf = (key: PlatterKey): Side => (key === "out.platter" ? "out" : "in");
const isCc = (data: ArrayLike<number>): boolean => ((data[0] ?? 0) & 0xf0) === 0xb0;

/** A record held still, as a playing speed: not nothing, which would let it play on. */
const STILL = 0.0001;

/** A record's samples thinned for keeping: 32 a beat is plenty to draw, and the score is worked out before this. */
function thinned(samples: readonly TurnSample[]): TracePoint[] {
  const out: TracePoint[] = [];
  let next = -Infinity;
  for (const s of samples) {
    if (s.beat < next) continue;
    out.push([round3(s.beat), Math.round(s.deg)]);
    next = s.beat + 1 / 32;
  }
  return out;
}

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

  const live: TransitionLive = { lanes: {}, compare: null, presses: [], comparePresses: null, platters: {}, comparePlatters: null };

  /** Which FX buttons were lit when a paddle last came on, or null when none has. */
  let lastLit: readonly number[] | null = null;
  /** The example's presses already made in this run. */
  const fired = new Set<string>();
  /** The player's record as the page's sound needs it: where it was a frame ago, and when it last went back. */
  const hand = { pos: null as number | null, at: 0, backAt: 0 };

  const listeners = new Set<() => void>();
  let snapshot: TransitionSnapshot | null = null;
  const emit = () => {
    snapshot = null;
    for (const listener of listeners) listener();
  };

  /* -------------------------------------------------------- the controls -- */

  const laneAddress = (key: LaneKey): CcAddress => {
    const { side, role } = laneRole(key);
    return blend[side][role];
  };
  const buttonAddress = (key: ButtonKey): ButtonAddress => {
    const [side, button] = key.split(".") as [Side, DeckButton];
    return blend[side].buttons[button];
  };
  const platterAddress = (key: PlatterKey): CcAddress => blend[key === "out.platter" ? "out" : "in"].platter;
  const isPanel = (name: string): name is PanelControl => (PANEL_CONTROLS as readonly string[]).includes(name);
  const isButton = (name: string): name is ButtonKey => (DECK_BUTTONS as readonly string[]).includes(name.split(".")[1] ?? "");
  const partOf = (control: TransitionControl): string => {
    if (isPanel(control)) return resolvePanel(profile, control).part;
    if (control === "out.platter" || control === "in.platter") return platterAddress(control).part;
    if (isButton(control)) return buttonAddress(control).part;
    return laneAddress(control).part;
  };
  const stateOf = (address: { readonly controlId: string }) => deckState.byId.get(address.controlId) ?? null;

  /** Where each deck's sound starts on the crossfader, as shown to the scratch lessons. Read afresh for each run. */
  let cals = loadCutIns(storage)[profile.id] ?? {};
  const readCals = () => {
    cals = loadCutIns(storage)[profile.id] ?? {};
  };
  const cutIns = (): CutIns => ({ out: cals[blend.out.deck.id]?.cutIn ?? GUESS_CUT_IN, in: cals[blend.in.deck.id]?.cutIn ?? GUESS_CUT_IN });
  /** Whether the crossfader runs the other way from the usual, from what the player showed or the mixer's own switch. */
  const crossfaderReversed = (): boolean => {
    for (const deck of profile.decks) {
      const cal = cals[deck.id];
      if (cal) return cal.closedEnd !== deck.silentEnd;
    }
    const reverse = stateOf(resolvePanel(profile, "front.xfReverse"));
    return reverse !== null && place(reverse) === 1;
  };
  /**
   * A lane's place as its control has it, and back: it is its own inverse.
   * Only the crossfader differs, whose lane runs from the outgoing track's
   * end (0) whichever deck that is.
   */
  const turned = (key: LaneKey, at: number): number => (key !== "crossfader" || (blend.out.deck.silentEnd === 1) !== crossfaderReversed() ? at : 1 - at);

  /** Where a lane's control is now, from the mixer, or null when it has not moved in this visit. */
  const livePlace = (key: LaneKey): number | null => {
    const control = stateOf(laneAddress(key));
    const at = control ? place(control) : null;
    return at === null ? null : turned(key, at);
  };

  /** Where a control sits when the lesson does not move it and the page has not seen it. */
  const restPlace = (key: LaneKey): number => lesson.rest?.[key] ?? (key === "crossfader" ? 0.5 : key === "fx.depth" ? DEFAULT_DEPTH : EQ_CENTRE);

  /** The buttons and paddles this lesson listens to: its own, and the same ones on the other deck, so a press on the wrong one is seen. */
  const heardButtons = (): ButtonKey[] => {
    const own = new Set<ButtonKey>((lesson.presses ?? []).map((p) => p.control));
    if (own.has("out.loop")) own.add("out.loopDouble"); // to put right a halving too many; not scored
    return [...new Set([...own].flatMap((name) => [name, otherSide(name)]))];
  };

  /* ------------------------------------------------------------ the takes -- */

  const lessonTakes = () => takesOf(takeFile, profile.id, lesson.id);

  const clearShown = () => {
    live.lanes = {};
    live.presses = [];
    live.platters = {};
    compareWith(null);
    result = null;
    shownId = null;
  };

  const samplesOf = (lanes: TransitionTake["lanes"]): Partial<Record<LaneKey, LaneSample[]>> => {
    const out: Partial<Record<LaneKey, LaneSample[]>> = {};
    for (const key of lesson.laneKeys) out[key] = (lanes[key] ?? []).map(([beat, value]) => ({ beat, value }));
    return out;
  };

  const turnsOf = (take: TransitionTake): Partial<Record<PlatterKey, TurnSample[]>> =>
    Object.fromEntries(Object.entries(take.platters ?? {}).map(([key, points]) => [key, points.map(([beat, deg]) => ({ beat, deg }))]));

  /** Put an earlier take on the graph, faintly. */
  function compareWith(take: TransitionTake | null) {
    live.compare = take ? samplesOf(take.lanes) : null;
    live.comparePresses = take?.presses ?? null;
    live.comparePlatters = take ? turnsOf(take) : null;
  }

  const show = (take: TransitionTake) => {
    shownId = take.id;
    live.lanes = samplesOf(take.lanes);
    live.presses = [...(take.presses ?? [])];
    live.platters = turnsOf(take);
    compareWith(previousOf(lessonTakes(), take));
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
   * example, and follows the mixer in a take. The example's presses are
   * placed exactly, a little ahead; the player's are made as they arrive.
   */
  const mixTo = (engine: BlendAudio, beat: number) => {
    engine.setTracksOn(options.tracks);
    const at = (key: LaneKey): number => {
      const used = lesson.laneKeys.includes(key);
      if (mode === "demo") return used ? lesson.at(key, Math.max(0, beat)) : restPlace(key);
      return livePlace(key) ?? (used ? lesson.startAt(key) : restPlace(key));
    };
    if (mode === "demo") {
      for (const p of lesson.presses ?? []) {
        // A paddle is a switch the next frame reads; a button is placed on the beat itself.
        if (fired.has(p.key) || beat < p.at - (p.control.endsWith("paddle") ? 0 : 0.1)) continue;
        fired.add(p.key);
        engine.press(p.control, p.on, engine.currentTime + Math.max(0, p.at - beat) * beatSec);
      }
      for (const s of lesson.spins ?? []) {
        if (beat < s.from) continue;
        const perBeat = (spinExample(s, beat + 0.02) - spinExample(s, beat)) / 0.02;
        // Once let go, the example's record stays where it stopped.
        engine.spin(sideOf(s.control), Math.max(STILL, perBeat / beatSec / DEGREES_PER_SECOND_AT_33));
      }
    }
    engine.mixShared({ crossfader: at("crossfader"), cutIn: cutIns(), depth: at("fx.depth") });
    for (const side of SIDES) {
      const placeOf = (control: LaneControl): number => at(`${side}.${control}`);
      const channel: ChannelMix = { fader: placeOf("fader"), low: placeOf("low"), high: placeOf("high"), filter: placeOf("filter") };
      engine.mix(side, channel);
    }
  };

  /** Play the player's own record: backwards while they pull it, and on again once it is let go. */
  const followRecord = (engine: BlendAudio) => {
    const spin = lesson.spins?.[0];
    if (!spin || mode !== "take") return;
    const side = sideOf(spin.control);
    const pos = stateOf(platterAddress(spin.control))?.pos ?? 0;
    const at = now();
    if (hand.pos !== null && at > hand.at) {
      const degrees = (pos - hand.pos) / blend[side].ticksPerDegree;
      const speed = degrees / ((at - hand.at) / 1000) / DEGREES_PER_SECOND_AT_33;
      const spinning = engine.isSpinning(side);
      if (speed < (spinning ? -0.1 : -0.5)) {
        engine.spin(side, -speed);
        hand.backAt = at;
      } else if (spinning) {
        // Coming to rest, or picked up by the motor again.
        engine.spin(side, at - hand.backAt > 150 ? 0 : STILL);
      }
    }
    hand.pos = pos;
    hand.at = at;
  };

  /** A button or paddle changed: keep it if it is one of the lesson's, and play it. */
  const onButton = (controlId: string, held: boolean, stamp: number) => {
    // A paddle's own note comes after the six that say which FX buttons are lit.
    if (held && SIDES.some((side) => blend[side].buttons.paddle.controlId === controlId)) {
      lastLit = FX_BUTTONS.flatMap((name, i) => ((stateOf(resolvePanel(profile, name))?.now ?? 0) > 0 ? [i + 1] : []));
    }
    if (mode !== "take" || !audio) return;
    for (const control of heardButtons()) {
      if (buttonAddress(control).controlId !== controlId) continue;
      const beat = beatHeardAt(stamp);
      const last = [...live.presses].reverse().find((p) => p.control === control);
      if (beat > lesson.beats + 0.3 || (last?.on ?? false) === held) continue; // said again, not changed
      live.presses.push({ beat, control, on: held, ...(control.endsWith(".paddle") && held ? { lit: lastLit } : {}) });
      audio.press(control, held, audio.currentTime);
    }
  };

  /** How a target that is not a place stands: a paddle that should be off, or a record that should be turning. */
  const ownStatus = (target: StateTarget): StepStatus => {
    if (target.control.endsWith(".startStop")) {
      // The page hears a record turn, so this is never unknown.
      const record = stateOf(platterAddress(target.control === "out.startStop" ? "out.platter" : "in.platter"));
      return record && now() - record.lastAt < TURNING_MS ? { text: READY, state: "met" } : { text: target.hint, state: "wanted" };
    }
    const paddle = stateOf(buttonAddress(target.control));
    if (!paddle || paddle.now === null) return { text: "Flick it on and off once, so FlowGraph can see it.", state: "unknown" };
    if (paddle.held) return { text: target.hint, state: "wanted" };
    if (lastLit?.length === 0) return { text: "No FX button was lit when the paddle came on. Light the one with your effect, then flick the paddle again.", state: "wanted" };
    return { text: lastLit ? `${READY} FX ${lastLit.join(" and FX ")} was lit.` : READY, state: "met" };
  };

  /* ----------------------------------------------------- running a lesson -- */

  const stop = () => {
    mode = "idle";
    audio?.stopTracks();
    emit();
  };

  const finishTake = () => {
    const scored = scoreTransition(live.lanes, lesson, bpm, { presses: live.presses, platters: live.platters, cutIn: cutIns() });
    result = scored;
    // A take in which nothing came through is shown, and not kept.
    if (cameThrough(scored)) {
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
        ...(lesson.presses ? { presses: live.presses.map((p) => ({ ...p, beat: round3(p.beat) })) } : {}),
        ...(lesson.spins ? { platters: Object.fromEntries(Object.entries(live.platters).map(([key, samples]) => [key, thinned(samples)])) } : {}),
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

    pickLesson(id, planned) {
      const next = transitionById(id);
      if (!next || mode !== "idle") return;
      if (planned !== undefined && planned >= PLANNED_TEMPOS[0] && planned <= PLANNED_TEMPOS[1] && planned !== bpm) {
        bpm = planned;
        emit();
      }
      if (next === lesson) return;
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
      readCals();
      fired.clear();
      beatSec = 60 / bpm;
      startCtx = engine.currentTime + 0.2 + COUNT_IN * beatSec;
      nextClick = -COUNT_IN;
      if (next === "take") {
        // Keep the last take at this tempo on the graph, faintly, to play against.
        const before = [...lessonTakes()].reverse().find((t) => t.bpm === bpm);
        clearShown();
        compareWith(before ?? null);
        // The mixer only reports what moves, so each lane starts from where its control was last seen.
        for (const key of lesson.laneKeys) {
          const at = livePlace(key);
          live.lanes[key] = at === null ? [] : [{ beat: -COUNT_IN, value: at, seed: true }];
        }
        for (const control of heardButtons()) {
          if (control.endsWith(".paddle") && stateOf(buttonAddress(control))?.held) live.presses.push({ beat: -COUNT_IN, control, on: true, seed: true });
        }
        for (const spin of lesson.spins ?? []) live.platters[spin.control] = [];
        hand.pos = null;
      }
      // Started a bar before bar 1, so the outgoing track is already playing through the count-in.
      engine.setTracksOn(options.tracks);
      engine.startTracks(startCtx - COUNT_IN * beatSec, bpm, soundOf(lesson));
      if (next === "take") for (const p of live.presses) engine.press(p.control, p.on, engine.currentTime);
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
      if (!owners) return;
      for (const c of owners) if (c.cat === "button") onButton(c.id, c.held, timeStamp);
      if (mode !== "take" || !audio) return;
      for (const [key, samples] of Object.entries(live.platters) as [PlatterKey, TurnSample[]][]) {
        const platter = data.length > 0 && isCc(data) ? owners.find((c) => c.id === platterAddress(key).controlId) : undefined;
        if (!platter) continue;
        const beat = beatHeardAt(timeStamp);
        if (beat >= 0 && beat <= lesson.beats + 0.3) samples.push({ beat, deg: platter.pos / blend[sideOf(key)].ticksPerDegree });
      }
      // A control that moved is kept if it is one of this lesson's lanes.
      for (const key of lesson.laneKeys) {
        const { controlId } = laneAddress(key);
        const control = owners.find((c) => c.id === controlId);
        const value = control ? place(control) : null;
        if (value === null) continue;
        const beat = beatHeardAt(timeStamp);
        if (beat <= lesson.beats + 0.3) (live.lanes[key] ??= []).push({ beat, value: turned(key, value) });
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
      followRecord(engine);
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
      const out: (DeckStepTarget | OwnStepTarget)[] = [];
      lesson.steps.forEach((step, index) => {
        for (const target of step.targets ?? []) {
          const part = partOf(target.control);
          if ("at" in target) {
            const at = target.control === "crossfader" ? turned("crossfader", target.at) : target.at;
            out.push({ index, part, at, within: target.within, hint: target.hint });
          } else out.push({ index, part, own: ownStatus(target) });
        }
      });
      return out;
    },

    view: () => viewFor(profile, [...lesson.highlight, ...lesson.steps.flatMap((step) => (step.targets ?? []).map((t) => t.control))].map(partOf)),

    guideTargets(beat) {
      const b = Math.min(lesson.beats, Math.max(0, beat));
      return lesson.laneKeys.map((key) => ({ part: laneAddress(key).part, at: turned(key, lesson.at(key, b)), within: GUIDE_WITHIN[laneRole(key).control] }));
    },

    dueParts(beat) {
      const out = new Set<string>();
      const due = (at: number) => beat >= at - 2 && beat < at + (mode === "demo" ? 0 : 3);
      for (const p of lesson.presses ?? []) {
        const made = mode === "take" && live.presses.some((x) => !x.seed && x.control === p.control && x.on === p.on && x.beat >= p.at - 2);
        if (due(p.at) && !made) out.add(partOf(p.control));
      }
      for (const s of lesson.spins ?? []) {
        const back = pulledBack(live.platters[s.control] ?? []).at(-1)?.back ?? 0;
        if (due(s.from) && !(mode === "take" && back > SPUN)) out.add(partOf(s.control));
      }
      return [...out];
    },

    examplePressed(beat) {
      const ids = new Set<string>();
      if (mode !== "demo" || beat === null) return ids;
      for (const p of lesson.presses ?? []) {
        if (!p.on || beat < p.at) continue;
        const up = lesson.presses?.find((x) => x.control === p.control && !x.on && x.at > p.at)?.at ?? p.at + 0.4;
        if (beat < up) ids.add(buttonAddress(p.control).controlId);
      }
      return ids;
    },

    exampleRecord(beat) {
      const spin = lesson.spins?.[0];
      if (!spin) return null;
      const forward = Math.min(beat, spin.from) * beatSec * DEGREES_PER_SECOND_AT_33;
      return { part: partOf(spin.control), degrees: (forward - spinExample(spin, beat)) % 360 };
    },

    cutInsShown() {
      const shown = loadCutIns(storage)[profile.id] ?? {};
      return SIDES.every((side) => shown[blend[side].deck.id] !== undefined);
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
