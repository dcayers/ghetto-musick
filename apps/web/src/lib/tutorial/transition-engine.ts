import { DECK_BUTTONS } from "./deck-profile.js";
import type { DeckButton, PanelControl } from "./deck-profile.js";
import { GUESS_CUT_IN, RATINGS, isFaderOpen } from "./scratch-engine.js";
import type { LessonRole, Rating } from "./scratch-engine.js";

/**
 * The maths of a transition lesson: what the example does with the mixer over
 * the bars, and how a take compares with it. No browser or audio in here.
 *
 * Ported from the spike in docs/spikes/midi-probe (transition-engine.js),
 * where every band and threshold was settled. `transition-parity.test.ts`
 * holds the two to the same scorecard, so nothing here may be retuned on its
 * own.
 *
 * A transition lesson is one of FlowGraph's transition recipes (a technique
 * and a length in bars) turned into moves on the mixer: a channel fader
 * coming up, a bass EQ swapped, a fader going down. Each move is a lane of
 * key points: a control's place (0 to 1 along its scale) at a beat.
 *
 * Lanes are named by side and control, never by channel or MIDI number:
 * "out.fader" is the channel fader of the track going out, "in.low" the bass
 * EQ of the one coming in. The deck profile says which control plays each.
 * Two lanes belong to neither track: "crossfader", whose place here runs from
 * the outgoing track's end (0) to the incoming track's end (1) whichever deck
 * that is, and "fx.depth".
 *
 * Besides moves, a lesson can ask for three quicker things, each at a beat:
 *   presses  a button or an FX paddle going down or up ("out.loop")
 *   cuts     the crossfader thrown across, timed by when each track is heard
 *   spins    a record pulled back
 * A lesson without them scores exactly as it did before they existed.
 */

/** Where an EQ or filter knob's centre detent sits: it sends 64 of 127. */
export const EQ_CENTRE = 64 / 127;

/** A move counts as started, half done and done at these shares of the way. */
const STARTED = 0.15;
const HALF = 0.5;
const DONE = 0.8;

/* ------------------------------------------------------------------ types -- */

/** The track going out, or the one coming in. */
export type Side = "out" | "in";
export type LaneControl = "fader" | "low" | "mid" | "high" | "filter";
/** A lane on one of the two tracks' channels. */
export type ChannelLane = `${Side}.${LaneControl}`;
/** A lane that belongs to neither track. */
export type SharedLane = "crossfader" | "fx.depth";
export type LaneKey = ChannelLane | SharedLane;
/** A button or FX paddle, by whose track it is on. */
export type ButtonKey = `${Side}.${DeckButton}`;
/** A record, by whose track it plays. */
export type PlatterKey = `${Side}.platter`;

/** What a transition lesson may point at: a lane's control, a button, a record, or something on the panel. */
export type TransitionControl = LaneKey | ButtonKey | PlatterKey | PanelControl;

const SIDES: readonly string[] = ["out", "in"];
const BUTTONS: readonly string[] = DECK_BUTTONS;

/** The role each lane control is in a deck profile. */
export const LANE_ROLES: Readonly<Record<LaneControl, LessonRole>> = {
  fader: "channelFader",
  low: "bassEq",
  mid: "midEq",
  high: "highEq",
  filter: "filter",
};
const SHARED_ROLES: Readonly<Record<SharedLane, LessonRole>> = { crossfader: "crossfader", "fx.depth": "fxDepth" };

export const isShared = (key: string): key is SharedLane => Object.hasOwn(SHARED_ROLES, key);

/** A lane's side and the role its control plays on that side's deck. One that belongs to neither is the same on both. */
export function laneRole(key: LaneKey): { side: Side; control: LaneControl | SharedLane; role: LessonRole } {
  if (isShared(key)) return { side: "out", control: key, role: SHARED_ROLES[key] };
  const [side, control] = key.split(".") as [Side, LaneControl];
  return { side, control, role: LANE_ROLES[control] };
}

/** The same button on the other track. */
export const otherSide = (key: ButtonKey): ButtonKey => key.replace(/^(out|in)/, (side) => (side === "out" ? "in" : "out")) as ButtonKey;

/** A control's place at a beat. */
export type KeyPoint = readonly [beat: number, place: number];

/** Where a control should rest before a take starts. */
export interface PlaceTarget {
  control: TransitionControl;
  /** 0 to 1 along the control's scale. */
  at: number;
  within: number;
  hint: string;
}

/**
 * How something with no resting place should be before a take starts: an FX
 * paddle off, or the record that a Start/Stop belongs to turning.
 */
export interface StateTarget {
  control: `${Side}.paddle` | `${Side}.startStop`;
  hint: string;
}

export type TransitionTarget = PlaceTarget | StateTarget;

export interface TransitionStep {
  text: string;
  targets?: readonly TransitionTarget[];
  /** The beats this step's moves run over; it is shown as current from the lesson's `lead` before them. */
  during?: readonly [from: number, to: number];
}

/** What to say when a move was not made, by how it went wrong. */
export interface MoveAdvice {
  alreadyThere: string;
  notMoved: string;
  notFinished: string;
}

export interface MoveSpec {
  key: string;
  lane: LaneKey;
  /** The beats the example's change starts and ends. */
  from: number;
  to: number;
  label: string;
  /** The target in words: "half up at the start of bar 3". */
  target: string;
  advice: MoveAdvice;
  /** Made in one go, so it is timed like a swap and has no length to match. */
  quick?: true;
}

/** Two moves that should happen together: a bass swap. */
export interface PairSpec {
  key: string;
  out: string;
  in: string;
  label: string;
  target: string;
}

/** How near counts as on target, and as close. */
export type Band = readonly [good: number, close: number];

/** A button or an FX paddle going down (on) or up, at a beat. */
export interface PressSpec {
  key: string;
  control: ButtonKey;
  on: boolean;
  at: number;
  /** This press's own band in beats, where the lesson's is not the one to hold it to. */
  bands?: Band;
  label: string;
  /** What the button's extra presses are listed under, where several presses share it. */
  group?: string;
  target: string;
  advice: { missing: string; alreadyOn?: string; late: string; early: string; extra?: string };
}

/** The crossfader thrown across, at a beat. */
export interface CutSpec {
  key: string;
  lane: "crossfader";
  at: number;
  label: string;
  target: string;
  advice: { alreadyOver: string; notMoved: string; notFinished: string; late: string; early: string; slow: string };
}

/** A record pulled back between two beats. */
export interface SpinSpec {
  key: string;
  control: PlatterKey;
  from: number;
  to: number;
  degrees: number;
  label: string;
  target: string;
  advice: { missing: string; small: string; late: string; early: string };
}

export interface Bands {
  /** A fade's halfway point, in beats. */
  ramp: Band;
  /** The swap's halfway point and how far apart its two knobs were, in beats. A lesson with pairs or a quick move needs it. */
  swap?: Band;
  /** A fade's length, as a share of the example's. */
  length: Band;
  /** A press, in beats. A lesson with presses needs it. */
  press?: Band;
  /** When a cut lets the incoming track in, and how long both tracks were heard, in beats. A lesson with cuts needs both. */
  cut?: Band;
  clean?: Band;
  /** When a pull began, in beats, and how far short of the example's it fell, in turns. A lesson with spins needs both. */
  spin?: Band;
  size?: Band;
}

export type AdviceKind = "late" | "early" | "slow" | "quick" | "together" | "gap";

/** One row of the graph: a title, and its lanes (each with a line dash), its buttons (each with a name) or a record. */
export interface PlotRow {
  title: string;
  lanes: readonly (readonly [lane: LaneKey, dash: readonly number[]])[];
  presses?: readonly (readonly [control: ButtonKey, name: string])[];
  record?: PlatterKey;
}

/** An effect the page's own sound can put on a track while its paddle is on. */
export type EffectKind = "echo" | "reverb";

export interface TransitionSpec {
  id: string;
  number: number;
  /** The recipe's technique, as FlowGraph names it (packages/contracts/src/graph.ts). */
  technique: string;
  name: string;
  title: string;
  blurb: string;
  /** The recipe's planned length. */
  bars: number;
  /** Lay a tune over the page's outgoing track, so what is done to it is heard. */
  riff?: true;
  /** What the page's own sound plays while a paddle is on. */
  effect?: EffectKind;
  /** Where a control that has no lane sits, for the example's sound. */
  rest?: Readonly<Partial<Record<LaneKey, number>>>;
  /** How many beats before its moves a step is shown as current: 4 unless given. */
  lead?: number;
  steps: readonly TransitionStep[];
  note: string;
  /** The example, as key points per lane. */
  lanes: Readonly<Partial<Record<LaneKey, readonly KeyPoint[]>>>;
  /** The changes a take is scored on. */
  moves: readonly MoveSpec[];
  pairs: readonly PairSpec[];
  presses?: readonly PressSpec[];
  cuts?: readonly CutSpec[];
  spins?: readonly SpinSpec[];
  bands: Bands;
  /** Coaching by move or pair key. */
  advice: Readonly<Record<string, Partial<Record<AdviceKind, string>>>>;
  nextStep: string;
  /** The controls to light on the picture. */
  highlight: readonly TransitionControl[];
  plot: readonly PlotRow[];
}

export interface Move extends MoveSpec {
  fromValue: number;
  toValue: number;
  /** The beat the example's move is half done. */
  mid: number;
  length: number;
}

export interface Transition extends Omit<TransitionSpec, "moves"> {
  beats: number;
  laneKeys: readonly LaneKey[];
  moves: readonly Move[];
  /** The example's place for a lane at a beat. */
  at(lane: LaneKey, beat: number): number;
  /** The lane's place before the take starts: where its control should rest. */
  startAt(lane: LaneKey): number;
  /** The step to show as current at a beat: from `lead` beats before its moves until a beat after. -1 between them. */
  stepAt(beat: number): number;
}

/**
 * One reading of a control during a take. Each value holds until the next.
 * The first may be a seed: where the control was last seen before the take,
 * not a move.
 */
export interface LaneSample {
  beat: number;
  value: number;
  seed?: boolean;
}

export type TakeLanes = Readonly<Partial<Record<LaneKey, readonly LaneSample[]>>>;

/** One change of a button or paddle during a take. */
export interface PressSample {
  beat: number;
  control: ButtonKey;
  on: boolean;
  /** A paddle already on as the take began: not a press. */
  seed?: boolean;
  /** For a paddle switching on, which FX buttons the unit said were lit: [1, 4]. Null when it did not say. */
  lit?: readonly number[] | null;
}

/** Where a record was during a take: degrees from wherever it began, forward positive. */
export interface TurnSample {
  beat: number;
  deg: number;
}

/** How far in from its silent end of the crossfader each track starts to be heard. */
export type CutIns = Readonly<Record<Side, number>>;

/** What a take holds beside its lanes, for lessons with presses, cuts or spins. */
export interface TakeEvents {
  presses?: readonly PressSample[];
  platters?: Readonly<Partial<Record<PlatterKey, readonly TurnSample[]>>>;
  cutIn?: CutIns;
}

export interface PressResult {
  key: string;
  label: string;
  done: boolean;
  beat: number | null;
  /** In beats against the example: positive is late. */
  offset: number | null;
  /** Not pressed, because it was on from the start. */
  alreadyOn: boolean;
  /** Not pressed, but the other deck's was. */
  otherDeck: boolean;
  /** Presses beyond those asked for, counted once per control, on its last press. */
  extra: number;
  lit?: readonly number[];
}

export interface CutResult {
  key: string;
  label: string;
  touched: boolean;
  alreadyOver: boolean;
  done: boolean;
  offset: number | null;
  /** How long both tracks were heard, in beats. */
  both: number | null;
}

export interface SpinResult {
  key: string;
  label: string;
  touched: boolean;
  done: boolean;
  offset: number | null;
  /** How far back it was pulled. */
  degrees: number;
}

export interface MoveResult {
  key: string;
  label: string;
  /** The control moved in this move's window. */
  touched: boolean;
  /** How far along the move the control already was as the example's move began; null when not known. */
  startShare: number | null;
  alreadyThere: boolean;
  /** The furthest it got, 0 to 1. */
  reached: number;
  done: boolean;
  /** Its halfway point relative to the example's, in beats: positive is late. */
  halfOffset: number | null;
  /** How long the move took, in beats. */
  length: number | null;
  idealLength: number;
}

export interface PairResult {
  key: string;
  label: string;
  /** Positive: the incoming one came in before the outgoing one went, so both were in together. */
  overlap: number | null;
  offset: number | null;
}

export interface TransitionResult {
  lesson: string;
  bpm: number;
  moves: MoveResult[];
  pairs: PairResult[];
  /** Only for a lesson that asks for them. */
  presses?: PressResult[];
  cuts?: CutResult[];
  spins?: SpinResult[];
}

export interface TransitionStat {
  key: string;
  label: string;
  value: string;
  target: string;
  /** How far the number is from the example's, in its own unit, so two takes can be compared. */
  distance: number;
  unit: "beats" | "share" | "turns" | "presses" | "state";
  rating: Rating;
  /** The move was not made. */
  missing?: true;
  /** The move this number is about, where it is about one. */
  move?: string;
  /** False for a number that is shown and coached but does not hold a take back. Absent counts. */
  counts?: boolean;
  /** What to work on if this is the number chosen. */
  say?: string;
}

export interface TransitionSummary {
  complete: boolean;
  headline: string;
  focus: string;
  stats: TransitionStat[];
}

/* ----------------------------------------------------------------- lesson -- */

function valueOn(keys: readonly KeyPoint[], beat: number): number {
  const first = keys[0];
  if (!first) return 0;
  if (beat <= first[0]) return first[1];
  for (let i = 1; i < keys.length; i++) {
    const [b1, v1] = keys[i] as KeyPoint;
    if (beat <= b1) {
      const [b0, v0] = keys[i - 1] as KeyPoint;
      return b1 === b0 ? v1 : v0 + ((v1 - v0) * (beat - b0)) / (b1 - b0);
    }
  }
  return (keys[keys.length - 1] as KeyPoint)[1];
}

/** Build a lesson from its recipe. Throws for a recipe that cannot be played or scored. */
export function defineTransition(spec: TransitionSpec): Transition {
  const beats = spec.bars * 4;
  const lanes = spec.lanes as Readonly<Record<string, readonly KeyPoint[] | undefined>>;
  for (const [key, keys] of Object.entries(lanes)) {
    const [side = "", control = ""] = key.split(".");
    if (!isShared(key) && (!SIDES.includes(side) || !Object.hasOwn(LANE_ROLES, control))) throw new Error(`Unknown lane "${key}"`);
    if (!keys?.length) throw new Error(`Lane "${key}" has no key points`);
    for (let i = 1; i < keys.length; i++) {
      if ((keys[i] as KeyPoint)[0] < (keys[i - 1] as KeyPoint)[0]) throw new Error(`Lane "${key}" goes back in time`);
    }
  }
  const { bands } = spec;
  const needs = (what: string, band: Band | undefined) => {
    if (!band) throw new Error(`Lesson "${spec.id}" has ${what} and no band to time it by`);
  };
  if (spec.pairs.length > 0) needs("a pair", bands.swap);
  if (spec.moves.some((m) => m.quick)) needs("a quick move", bands.swap);
  for (const p of spec.presses ?? []) {
    const [side = "", control = ""] = p.control.split(".");
    if (!SIDES.includes(side) || !BUTTONS.includes(control)) throw new Error(`Unknown button "${p.control}"`);
    needs("a press", p.bands ?? bands.press);
  }
  for (const c of spec.cuts ?? []) {
    if (!lanes[c.lane]) throw new Error(`Cut "${c.key}" is on a lane the lesson does not have`);
    needs("a cut", bands.cut);
    needs("a cut", bands.clean);
  }
  if (spec.spins?.length) {
    needs("a spin", bands.spin);
    needs("a spin", bands.size);
  }
  const lead = spec.lead ?? 4;
  const keysOf = (lane: LaneKey): readonly KeyPoint[] => {
    const keys = lanes[lane];
    if (!keys) throw new Error(`The lesson has no lane "${lane}"`);
    return keys;
  };
  const moves = spec.moves.map((m): Move => {
    const keys = lanes[m.lane];
    if (!keys) throw new Error(`Move "${m.key}" is on a lane the lesson does not have`);
    const from = valueOn(keys, m.from);
    const to = valueOn(keys, m.to);
    if (Math.abs(to - from) < 0.1) throw new Error(`Move "${m.key}" hardly moves`);
    return { ...m, fromValue: from, toValue: to, mid: (m.from + m.to) / 2, length: m.to - m.from };
  });
  return {
    ...spec,
    beats,
    laneKeys: Object.keys(spec.lanes) as LaneKey[],
    moves,
    pairs: spec.pairs,
    at: (lane, beat) => valueOn(keysOf(lane), beat),
    startAt: (lane) => (keysOf(lane)[0] as KeyPoint)[1],
    stepAt: (beat) => {
      let current = -1;
      spec.steps.forEach((s, i) => {
        if (s.during && beat >= s.during[0] - lead && beat < s.during[1] + 1) current = i;
      });
      return current;
    },
  };
}

/* ---------------------------------------------------------------- scoring -- */

/** A lane of the take as a step function: the value at a beat, or null before anything is known. */
function heldAt(samples: readonly LaneSample[], beat: number): number | null {
  let v: number | null = null;
  for (const s of samples) {
    if (s.beat > beat) break;
    v = s.value;
  }
  return v;
}

/**
 * Where a take crossed a share of the way through one move. Searches from
 * `start` to `end` (beats), returning the first beat the move's progress is
 * at least `share`, or null if it never got there. Progress before anything
 * is known counts as none.
 */
function firstReach(samples: readonly LaneSample[], move: Move, share: number, start: number, end: number): number | null {
  const progress = (v: number | null) => (v === null ? -Infinity : (v - move.fromValue) / (move.toValue - move.fromValue));
  if (progress(heldAt(samples, start)) >= share) return start;
  for (const s of samples) {
    if (s.beat <= start) continue;
    if (s.beat > end) break;
    if (progress(s.value) >= share) return s.beat;
  }
  return null;
}

/**
 * Pair the presses a lesson asks of one control with the ones the player
 * made, in order, so that as many as possible are paired and the total time
 * between them is smallest. In order, because three presses each two beats
 * late are three late presses, not one missed and two early.
 * Returns, for each asked-for beat, the index of its press or null.
 */
function pairInOrder(asked: readonly number[], made: readonly number[]): (number | null)[] {
  interface Best {
    readonly pairs: number;
    readonly cost: number;
    readonly take: "both" | "asked" | "made" | null;
  }
  const memo = new Map<number, Best>();
  const best = (i: number, j: number): Best => {
    if (i === asked.length || j === made.length) return { pairs: 0, cost: 0, take: null };
    const key = i * 1000 + j;
    const known = memo.get(key);
    if (known) return known;
    const paired = best(i + 1, j + 1);
    const both: Best = { pairs: paired.pairs + 1, cost: paired.cost + Math.abs((made[j] as number) - (asked[i] as number)), take: "both" };
    const others: Best[] = [
      { ...best(i + 1, j), take: "asked" },
      { ...best(i, j + 1), take: "made" },
    ];
    const winner = others.reduce((a, b) => (b.pairs > a.pairs || (b.pairs === a.pairs && b.cost < a.cost - 1e-9) ? b : a), both);
    memo.set(key, winner);
    return winner;
  };
  const out: (number | null)[] = asked.map(() => null);
  for (let i = 0, j = 0; i < asked.length && j < made.length; ) {
    const { take } = best(i, j);
    if (take === "both") out[i++] = j++;
    else if (take === "asked") i++;
    else j++;
  }
  return out;
}

/** The presses of a take against the lesson's. `events` in time order. */
function scorePresses(events: readonly PressSample[], presses: readonly PressSpec[]): PressResult[] {
  const real = events.filter((e) => !e.seed);
  const results = new Map<string, PressResult>();
  const groups = new Map<string, PressSpec[]>();
  for (const p of presses) {
    const id = `${p.control} ${p.on}`;
    groups.set(id, [...(groups.get(id) ?? []), p]);
  }
  for (const asked of groups.values()) {
    asked.sort((a, b) => a.at - b.at);
    const { control, on } = asked[0] as PressSpec;
    let made = real.filter((e) => e.control === control && e.on === on);
    if (!on) {
      // Letting go only counts after the press it ends: a paddle switched off in the count-in is not the lesson's.
      const firstDown = results.get(presses.find((p) => p.control === control && p.on)?.key ?? "");
      if (firstDown?.done && firstDown.beat !== null) {
        const { beat } = firstDown;
        made = made.filter((e) => e.beat > beat);
      }
    }
    const pairs = pairInOrder(
      asked.map((p) => p.at),
      made.map((e) => e.beat),
    );
    asked.forEach((p, i) => {
      const index = pairs[i] ?? null;
      const e = index === null ? null : (made[index] ?? null);
      const wrong = real.some((x) => x.control === otherSide(control) && x.on === on && Math.abs(x.beat - p.at) <= 4);
      results.set(p.key, {
        key: p.key,
        label: p.label,
        done: e !== null,
        beat: e ? e.beat : null,
        offset: e ? e.beat - p.at : null,
        alreadyOn: e === null && on && events.some((x) => x.seed === true && x.control === control && x.on),
        otherDeck: e === null && wrong,
        // Ones in the count-in are the player settling in.
        extra: i === asked.length - 1 ? made.filter((x, j) => x.beat >= 0 && !pairs.includes(j)).length : 0,
        ...(e?.lit ? { lit: e.lit } : {}),
      });
    });
  }
  return presses.map((p) => results.get(p.key) as PressResult);
}

/**
 * A crossfader thrown from the outgoing track's end (0) to the incoming
 * track's (1). What counts is what is heard: the cut is timed at the moment
 * the incoming track is let in, and it is clean if the outgoing one goes at
 * the same moment. Both come from where each track's sound starts on the
 * fader (`cutIn`, see scratch-engine.ts), because with a sharp contour both
 * are heard along nearly the whole travel.
 */
function scoreCut(samples: readonly LaneSample[], cut: CutSpec, cutIn: CutIns, beats: number): CutResult {
  const inHeard = (v: number) => isFaderOpen(v, { closedEnd: 0, cutIn: cutIn.in });
  const outHeard = (v: number) => isFaderOpen(v, { closedEnd: 1, cutIn: cutIn.out });
  const touched = samples.some((s, j) => !s.seed && (j === 0 || s.value !== samples[j - 1]?.value));
  const rest = heldAt(samples, 0);
  const alreadyOver = rest !== null && inHeard(rest);
  // Every moment the incoming track is let in; the one nearest the beat is the cut.
  let open = alreadyOver;
  let at: number | null = null;
  for (const s of samples) {
    if (s.beat <= 0) continue;
    const now = inHeard(s.value);
    if (now && !open && (at === null || Math.abs(s.beat - cut.at) < Math.abs(at - cut.at))) at = s.beat;
    open = now;
  }
  const from = at;
  const gone = from === null ? null : (samples.find((s) => s.beat >= from && !outHeard(s.value))?.beat ?? null);
  return {
    key: cut.key,
    label: cut.label,
    touched,
    alreadyOver,
    done: at !== null && gone !== null && gone <= beats + 0.3,
    offset: at === null ? null : at - cut.at,
    both: at === null || gone === null ? null : gone - at,
  };
}

/** A pull shorter than this is a nudge, not a spin; and a pull is timed from this far into it. */
const SPIN_LEAST = 90;
const SPIN_BEGUN = 15;

/** How far back the example has pulled the record at a beat, in degrees: hard at first, then slowing as it spins out. */
export function spinExample(spin: Pick<SpinSpec, "from" | "to" | "degrees">, beat: number): number {
  const u = Math.min(1, Math.max(0, (beat - spin.from) / (spin.to - spin.from)));
  return spin.degrees * (1 - (1 - u) ** 2);
}

/** How far a record has come back from the furthest forward it has been, in degrees. */
export function pulledBack(samples: readonly TurnSample[]): { beat: number; back: number }[] {
  let top = -Infinity;
  return samples.map(({ beat, deg }) => {
    top = Math.max(top, deg);
    return { beat, back: top - deg };
  });
}

/**
 * The biggest pull back in a take of the outgoing record. The record may be
 * turning with the motor or standing still: a pull is measured from the
 * furthest forward it had got, and it began when it was last `SPIN_BEGUN`
 * short of that, so a small nudge while waiting does not start the clock.
 */
function scoreSpin(samples: readonly TurnSample[], spin: SpinSpec): SpinResult {
  let peak = -1;
  let degrees = 0;
  pulledBack(samples).forEach((s, i) => {
    if (peak === -1 || s.back > degrees) {
      peak = i;
      degrees = s.back;
    }
  });
  const degAt = (i: number) => (samples[i] as TurnSample).deg;
  let began: number | null = null;
  if (degrees >= SPIN_LEAST) {
    const top = degAt(peak) + degrees;
    let i = peak;
    while (i > 0 && degAt(i) < top - SPIN_BEGUN) i--;
    began = (samples[i] as TurnSample).beat;
  }
  const moved = samples.length > 1 && samples.some((s) => Math.abs(s.deg - degAt(0)) > 5);
  return {
    key: spin.key,
    label: spin.label,
    touched: moved,
    done: began !== null,
    offset: began === null ? null : began - spin.from,
    degrees: Math.round(degrees),
  };
}

/**
 * Score one take.
 *
 * `events` holds what a lesson with presses, cuts or spins also needs.
 *
 * For each move: the beat it started, was half done and was done, each
 * relative to the example, and how far it got. A move is looked for from
 * halfway since the previous move on its lane to halfway to the next, so two
 * moves on one fader do not steal each other's crossings.
 */
export function scoreTransition(
  lanes: TakeLanes,
  lesson: Transition,
  bpm: number,
  { presses = [], platters = {}, cutIn = { out: GUESS_CUT_IN, in: GUESS_CUT_IN } }: TakeEvents = {},
): TransitionResult {
  const moves = lesson.moves.map((move): MoveResult => {
    const samples = lanes[move.lane] ?? [];
    const onLane = lesson.moves.filter((m) => m.lane === move.lane).sort((a, b) => a.mid - b.mid);
    const i = onLane.indexOf(move);
    const earlier = onLane[i - 1];
    const later = onLane[i + 1];
    const start = earlier ? (earlier.mid + move.mid) / 2 : -Infinity;
    const end = later ? (move.mid + later.mid) / 2 : Infinity;
    // Where the take was as the example's move began: a fader already up is a different mistake from a late one.
    const before = heldAt(samples, Math.max(start, move.from - 0.25));
    const startShare = before === null ? null : (before - move.fromValue) / (move.toValue - move.fromValue);
    const from = Math.max(start, -8);
    const began = firstReach(samples, move, STARTED, from, end);
    const half = firstReach(samples, move, HALF, from, end);
    const done = firstReach(samples, move, DONE, from, end);
    let reached = startShare ?? 0;
    for (const s of samples) {
      if (s.beat < from || s.beat > end) continue;
      reached = Math.max(reached, (s.value - move.fromValue) / (move.toValue - move.fromValue));
    }
    // Moved in its window: a seed only says where the control rested, and a repeat of the same place is no move.
    const touched = samples.some((s, j) => s.beat >= from && s.beat <= end && !s.seed && (j === 0 || s.value !== samples[j - 1]?.value));
    return {
      key: move.key,
      label: move.label,
      touched,
      startShare,
      alreadyThere: startShare !== null && startShare >= HALF,
      reached: Math.min(1, Math.max(0, reached)),
      done: done !== null,
      // Relative to the example, in beats: positive is late.
      halfOffset: half === null ? null : half - move.mid,
      // From started to done is the middle part of a move, so scale it up to the whole move's length.
      length: began !== null && done !== null ? (done - began) / (DONE - STARTED) : null,
      idealLength: move.length,
    };
  });
  const byKey = new Map(moves.map((m) => [m.key, m]));
  const pairs = lesson.pairs.map((p): PairResult => {
    const a = byKey.get(p.out);
    const b = byKey.get(p.in);
    if (!a || !b) throw new Error(`Pair "${p.key}" names a move the lesson does not have`);
    const both = a.halfOffset !== null && b.halfOffset !== null;
    return {
      key: p.key,
      label: p.label,
      overlap: both ? (a.halfOffset as number) - (b.halfOffset as number) : null,
      offset: both ? ((a.halfOffset as number) + (b.halfOffset as number)) / 2 : null,
    };
  });
  const result: TransitionResult = { lesson: lesson.id, bpm, moves, pairs };
  if (lesson.presses) result.presses = scorePresses(presses, lesson.presses);
  if (lesson.cuts) result.cuts = lesson.cuts.map((c) => scoreCut(lanes[c.lane] ?? [], c, cutIn, lesson.beats));
  if (lesson.spins) result.spins = lesson.spins.map((x) => scoreSpin(platters[x.control] ?? [], x));
  return result;
}

/* -------------------------------------------------------------- scorecard -- */

export { RATINGS };

const band = (distance: number, good: number, close: number): Rating => (distance <= good ? 0 : distance <= close ? 1 : 2);

const beatsText = (b: number): string => {
  const r = Math.round(Math.abs(b) * 4) / 4;
  return `${r} beat${r === 1 ? "" : "s"}`;
};
/** A length the way a DJ counts it: bars once it is a bar or more. */
const lengthText = (b: number): string => {
  if (b < 4) return beatsText(b);
  const bars = Math.round(b / 2) / 2;
  return `${bars} bar${bars === 1 ? "" : "s"}`;
};
const whenText = (offset: number, onTime: number): string =>
  Math.abs(offset) <= onTime ? "on time" : `${beatsText(offset)} ${offset > 0 ? "late" : "early"}`;

const turnsText = (degrees: number): string => {
  const turns = Math.round((degrees / 360) * 4) / 4;
  return `${turns} turn${turns === 1 ? "" : "s"} back`;
};

/** Buttons where each press turns something on or off. */
const SWITCHES: readonly string[] = ["loop", "startStop"];

type AddStat = (
  key: string,
  label: string,
  value: string,
  target: string,
  distance: number,
  unit: TransitionStat["unit"],
  bands: Band,
  extra?: Pick<TransitionStat, "missing" | "move" | "counts" | "say">,
) => void;

/** The numbers for presses, spins and cuts, each with `say`: what to work on if it is the one chosen. */
function eventStats(r: TransitionResult, lesson: Transition, add: AddStat): void {
  const { bands } = lesson;
  for (const p of r.presses ?? []) {
    const spec = lesson.presses?.find((x) => x.key === p.key);
    const b = spec?.bands ?? bands.press; // always there for a lesson with presses: defineTransition refuses one without
    if (!spec || !b) continue;
    if (p.done && p.offset !== null) {
      add(`${p.key}Timing`, p.label, whenText(p.offset, b[0]), spec.target, Math.abs(p.offset), "beats", b, { say: p.offset > 0 ? spec.advice.late : spec.advice.early });
    } else {
      const value = p.alreadyOn ? "on from the start" : p.otherDeck ? "pressed on the other deck" : spec.on ? "not pressed" : "not switched off";
      const say = p.alreadyOn && spec.advice.alreadyOn ? spec.advice.alreadyOn : p.otherDeck ? `That was the other deck's button. ${spec.advice.missing}` : spec.advice.missing;
      add(`${p.key}Timing`, p.label, value, spec.target, Infinity, "beats", b, { missing: true, say });
    }
    if (p.extra > 0) {
      // One press too many on a button that switches on and off leaves it the wrong way round, so that take is not done.
      const wrongWay = SWITCHES.includes(spec.control.split(".")[1] ?? "") && p.extra % 2 === 1;
      const say = `There ${p.extra === 1 ? "was 1 press" : `were ${p.extra} presses`} more than the example makes on that button. ${spec.advice.extra ?? "Press it once each time."}`;
      add(`${p.key}Extra`, `${spec.group ?? p.label}: extra presses`, `${p.extra} extra`, "none", p.extra, "presses", wrongWay ? [0, 0] : [0, 1], { counts: wrongWay, say });
    }
    if (p.lit) {
      const none = p.lit.length === 0;
      add(`${p.key}Lit`, "FX button lit", none ? "none" : p.lit.map((n) => `FX ${n}`).join(", "), "the one with your effect", none ? Infinity : 0, "state", [0, 0], {
        counts: false,
        say: "No FX button was lit when the paddle came on, so Serato had nothing to play. Light the FX button your effect is on, then take it again.",
      });
    }
  }
  for (const s of r.spins ?? []) {
    const spec = lesson.spins?.find((x) => x.key === s.key);
    if (!spec || !bands.spin || !bands.size) continue;
    if (!s.done || s.offset === null) {
      const nudged = s.touched && s.degrees > 5;
      add(`${s.key}Timing`, s.label, nudged ? `only ${s.degrees}° back` : "not pulled back", spec.target, Infinity, "beats", bands.spin, { missing: true, say: nudged ? spec.advice.small : spec.advice.missing });
      continue;
    }
    add(`${s.key}Timing`, s.label, whenText(s.offset, bands.spin[0]), spec.target, Math.abs(s.offset), "beats", bands.spin, { say: s.offset > 0 ? spec.advice.late : spec.advice.early });
    // Further than the example is no fault.
    add(`${s.key}Size`, `${s.label}: how far`, turnsText(s.degrees), `about ${turnsText(spec.degrees)}`, Math.max(0, spec.degrees - s.degrees) / 360, "turns", bands.size, { counts: false, say: spec.advice.small });
  }
  for (const c of r.cuts ?? []) {
    const spec = lesson.cuts?.find((x) => x.key === c.key);
    if (!spec || !bands.cut || !bands.clean) continue;
    if (!c.done || c.offset === null || c.both === null) {
      const value = c.alreadyOver ? "already over at the start" : !c.touched ? "not moved" : c.offset === null ? "never let the incoming track in" : "stopped part of the way";
      const say = c.alreadyOver ? spec.advice.alreadyOver : !c.touched ? spec.advice.notMoved : spec.advice.notFinished;
      add(`${c.key}Timing`, c.label, value, spec.target, Infinity, "beats", bands.cut, { missing: true, say });
      continue;
    }
    add(`${c.key}Timing`, c.label, whenText(c.offset, bands.cut[0]), spec.target, Math.abs(c.offset), "beats", bands.cut, { say: c.offset > 0 ? spec.advice.late : spec.advice.early });
    add(`${c.key}Clean`, `${c.label}: in one go`, c.both <= bands.clean[0] ? "clean" : `both heard for ${beatsText(c.both)}`, "no overlap", c.both, "beats", bands.clean, { counts: false, say: spec.advice.slow });
  }
}

const KIND = /(Timing|Overlap|Length)$/;

/** Whether anything was heard from the deck in a take, if only a paddle or the crossfader in the wrong place, or the wrong deck's button. */
export const cameThrough = (r: TransitionResult): boolean =>
  r.moves.some((m) => m.touched) ||
  (r.presses ?? []).some((p) => p.done || p.otherDeck || p.alreadyOn) ||
  (r.cuts ?? []).some((c) => c.touched || c.done || c.alreadyOver) ||
  (r.spins ?? []).some((x) => x.touched || x.done);

/**
 * What the player sees for a take: whether it counts, a few numbers with how
 * near each is to the example, and one thing to work on.
 *
 * Close enough is the bar: a take is complete when every move was made and
 * each landed within its "close" band. Lengths and the swap's overlap are
 * shown and coached, but they do not hold a take back.
 */
export function summariseTransition(r: TransitionResult, lesson: Transition): TransitionSummary {
  const bands = lesson.bands;
  const stats: TransitionStat[] = [];
  const add: AddStat = (key, label, value, target, distance, unit, [good, close], extra = {}) =>
    stats.push({ key, label, value, target, distance, unit, rating: band(distance, good, close), ...extra });
  const move = (key: string) => r.moves.find((m) => m.key === key);
  const moveSpec = (key: string) => lesson.moves.find((x) => x.key === key);
  const paired = new Set(lesson.pairs.flatMap((p) => [p.out, p.in]));

  for (const m of r.moves) {
    if (paired.has(m.key)) continue;
    const spec = moveSpec(m.key);
    const target = spec?.target ?? "";
    const timing = spec?.quick && bands.swap ? bands.swap : bands.ramp;
    if (!m.done || m.halfOffset === null) {
      add(`${m.key}Timing`, m.label, m.touched ? `got ${Math.round(m.reached * 100)}% of the way` : "not moved", target, Infinity, "beats", timing, {
        missing: true,
        move: m.key,
      });
      continue;
    }
    add(`${m.key}Timing`, m.label, whenText(m.halfOffset, timing[0]), target, Math.abs(m.halfOffset), "beats", timing, { move: m.key });
  }
  for (const p of r.pairs) {
    const spec = lesson.pairs.find((x) => x.key === p.key);
    const a = spec && move(spec.out);
    const b = spec && move(spec.in);
    const swap = bands.swap; // always there for a lesson with pairs: defineTransition refuses one without
    if (!spec || !a || !b || !swap) continue;
    if (!a.done || !b.done || p.offset === null || p.overlap === null) {
      const which = [a, b].filter((m) => !m.done).map((m) => m.label.toLowerCase());
      add(`${p.key}Timing`, p.label, `${which.join(" and ")}: not done`, spec.target, Infinity, "beats", swap, {
        missing: true,
        move: !a.done ? a.key : b.key,
      });
      continue;
    }
    add(`${p.key}Timing`, p.label, whenText(p.offset, swap[0]), spec.target, Math.abs(p.offset), "beats", swap);
    const o = p.overlap;
    const overlapText = Math.abs(o) <= swap[0] ? "together" : o > 0 ? `both in for ${beatsText(o)}` : `neither in for ${beatsText(o)}`;
    add(`${p.key}Overlap`, `${p.label}: together`, overlapText, "at the same moment", Math.abs(o), "beats", swap, { counts: false });
  }
  for (const m of r.moves) {
    if (paired.has(m.key) || m.length === null || moveSpec(m.key)?.quick) continue;
    const share = m.length / m.idealLength;
    const off = Math.abs(share - 1);
    const value = off <= bands.length[0] ? `${lengthText(m.length)}, about right` : `${lengthText(m.length)}, ${share > 1 ? "slow" : "quick"}`;
    add(`${m.key}Length`, `${m.label}: length`, value, `about ${lengthText(m.idealLength)}`, off, "share", bands.length, { counts: false });
  }
  eventStats(r, lesson, add);

  const counted = stats.filter((s) => s.counts !== false);
  const complete = counted.every((s) => !s.missing && s.rating <= 1);

  // The swap is the new skill in a blend, so it is coached first; then the order of the take.
  const known = [
    ...lesson.pairs.flatMap((p) => [`${p.key}Timing`, `${p.key}Overlap`]),
    ...lesson.moves.map((m) => `${m.key}Timing`),
    ...lesson.moves.map((m) => `${m.key}Length`),
  ];
  // Presses, cuts and spins are the new skill where there are any, so they come before all of that, as added.
  const order = [...stats.map((s) => s.key).filter((k) => !known.includes(k)), ...known];
  const rank = (s: TransitionStat) => (s.missing ? 3 : s.rating);
  const ranked = [...stats].sort((a, b) => rank(b) - rank(a) || order.indexOf(a.key) - order.indexOf(b.key));
  const worst = ranked[0];
  let focus: string;
  const heard = cameThrough(r);
  if (!heard) {
    focus = "Nothing came through from the mixer. Check that the picture moves when you move a fader, and that the decks are the right way round.";
  } else if (worst?.say !== undefined && (worst.missing || worst.rating > 0)) {
    focus = worst.say;
  } else if (!worst || (worst.rating === 0 && !worst.missing)) {
    focus = lesson.nextStep;
  } else if (worst.missing) {
    const m = move(worst.move ?? "");
    const advice = moveSpec(worst.move ?? "")?.advice;
    focus = (m?.alreadyThere ? advice?.alreadyThere : !m?.touched ? advice?.notMoved : advice?.notFinished) ?? "";
  } else {
    const advice = lesson.advice[worst.key.replace(KIND, "")] ?? {};
    const kind = KIND.exec(worst.key)?.[1];
    if (kind === "Timing") {
      const m = move(worst.move ?? "");
      const p = r.pairs.find((x) => `${x.key}Timing` === worst.key);
      const offset = (m ? m.halfOffset : p?.offset) ?? 0;
      focus = (m?.alreadyThere ? moveSpec(m.key)?.advice.alreadyThere : offset > 0 ? advice.late : advice.early) ?? "";
    } else if (kind === "Overlap") {
      const overlap = r.pairs.find((x) => `${x.key}Overlap` === worst.key)?.overlap ?? 0;
      focus = (overlap > 0 ? advice.together : advice.gap) ?? "";
    } else {
      const m = r.moves.find((x) => `${x.key}Length` === worst.key);
      focus = ((m?.length ?? 0) > (m?.idealLength ?? 0) ? advice.slow : advice.quick) ?? "";
    }
  }

  const events = [...(r.presses ?? []), ...(r.cuts ?? []), ...(r.spins ?? [])];
  const made = r.moves.filter((m) => m.done).length + events.filter((e) => e.done).length;
  const headline = complete
    ? "Complete: every move landed close to the example."
    : made === 0 && !(events.length > 0 && heard)
      ? "Nothing moved on the mixer during that take."
      : `${made} of ${r.moves.length + events.length} moves made${counted.some((s) => !s.missing && s.rating === 2) ? ", and some were far from the example" : ""}.`;
  return { complete, headline, focus, stats };
}
