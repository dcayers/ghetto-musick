import { FADER_STATS, defineLesson, faderTimeline, findTurnarounds, scoreAttempt, summarise } from "./scratch-engine.js";
import type { FaderCal, FaderSample, Lesson, PlatterSample, Rating, ScoreResult, StepTarget, Summary, TurnKind, Turnaround } from "./scratch-engine.js";
import { EQ_CENTRE, defineTransition, isShared, scoreTransition, summariseTransition } from "./transition-engine.js";
import type {
  AdviceKind,
  LaneControl,
  LaneKey,
  LaneSample,
  KeyPoint,
  Move,
  MoveAdvice,
  MoveSpec,
  PairSpec,
  Side,
  TakeLanes,
  Transition,
  TransitionResult,
  TransitionSpec,
  TransitionStep,
  TransitionTarget,
} from "./transition-engine.js";

/**
 * The maths for the lessons that join skills together:
 *
 *   routines  scratches one after another over 4 to 8 bars
 *   chains    transitions one after another, the channels swapping roles
 *   recipes   a FlowGraph transition's technique, length and tempo made into a lesson
 *
 * Every scratch and transition is still scored by its own engine, through its
 * public functions: this file decides where each one starts and stops, hands
 * its engine that piece of the take, and works out what the pieces say
 * together. No DOM, MIDI or audio here.
 *
 * A port of `docs/spikes/midi-probe/combo-engine.js`, held to it by
 * `combo-parity.test.ts`: same take, same numbers, same words.
 */

/* ------------------------------------------------------------------ types -- */

/** One number of a routine or a chain, whichever engine it came from. */
export interface ComboStat {
  key: string;
  label: string;
  value: string;
  target: string;
  /** How far the number is from its target, in its own unit, so two takes can be compared. */
  distance: number;
  unit: string;
  rating: Rating;
  /** The move was not made. */
  missing?: boolean;
  /** False for a number that is shown but does not hold a take back. */
  counts?: boolean;
}

/** One cell of the table of takes. */
export type ComboColumn = Omit<ComboStat, "target">;

export interface ComboSection {
  /** Null for a take that is all one thing. */
  title: string | null;
  complete: boolean;
  stats: ComboStat[];
}

export interface ComboSummary {
  complete: boolean;
  headline: string;
  /** The one thing to work on. */
  focus: string;
  /** Which part, change, transition or gap that is, or null when nothing is off target. */
  worst: { kind: "part" | "change" | "leg" | "gap"; index: number } | null;
  sections: ComboSection[];
  columns: ComboColumn[];
  /** Controls that never reported, so could not be checked. */
  unseen?: string[];
}

export interface RoutineSpec {
  id: string;
  number: number;
  name: string;
  blurb: string;
  /** Scratch lessons by id, and how long each goes on for. */
  parts: readonly { lesson: string; bars: number }[];
  nextStep: string;
}

export interface RoutinePart {
  index: number;
  id: string;
  name: string;
  /** The scratch lesson as it is on its own. */
  source: Lesson;
  /** The same lesson cut to this part's length. */
  lesson: Lesson;
  bars: number;
  beats: number;
  /** In beats from the start of the routine. */
  start: number;
  end: number;
}

export interface RoutineStep {
  text: string;
  targets?: readonly StepTarget[];
  /** The part this step is about. */
  part?: number;
}

/** A stretch of beats. */
export type Stretch = [from: number, to: number];

export interface Routine extends Omit<RoutineSpec, "parts"> {
  kind: "routine";
  parts: RoutinePart[];
  beats: number;
  bars: number;
  usesFader: boolean;
  steps: RoutineStep[];
  partAt(beat: number): RoutinePart;
  /** Where the record is, in degrees from the start of the part. Every part ends where it began, so this never jumps. */
  position(beat: number): number;
  /** Degrees per beat. */
  velocity(beat: number): number;
  faderOpen(beat: number): boolean;
  /** Every stretch the example's crossfader is open. */
  faderStretches: Stretch[];
}

interface PartScore {
  result: ScoreResult;
  /** How much of a part with no fader work was heard, 0 to 1; null where that is not asked. */
  heard: number | null;
  /** How much of the part was there, 0 to 1. */
  share: number;
}

export interface ChangeScore {
  /** The part changed into. */
  to: number;
  offsetMs: number | null;
  /** How long the start of the part is looked at on its own, or null when it is too short to split. */
  openingBeats: number | null;
  /** How much was right in those beats, and in the rest of the part. */
  opening: number | null;
  after: number | null;
}

export interface RoutineResult {
  routine: string;
  bpm: number;
  played: boolean;
  parts: (PartScore & { id: string })[];
  changes: ChangeScore[];
}

export interface ChainSpec {
  id: string;
  number?: number;
  name: string;
  blurb: string;
  /** Transition lessons by id, or a lesson itself. */
  legs: readonly (string | Transition)[];
  gapBars?: number;
  nextStep?: string;
}

export interface ChainLeg {
  index: number;
  lesson: Transition;
  /** In beats from the start of the chain. */
  start: number;
  end: number;
  /** The chain's name for a lane as this leg's own, and back: it is its own inverse. */
  key(lane: LaneKey): LaneKey;
}

/** Where a control has to be as the next transition starts. */
export interface GapWant {
  lane: LaneKey;
  /** The lane by its part in the next transition. */
  own: LaneKey;
  control: LaneControl;
  at: number;
  /** Where the transition before left it. */
  was: number;
  within: number;
  /** It has to be turned back, not only checked. */
  reset: boolean;
}

export interface ChainGap {
  index: number;
  from: number;
  to: number;
  next: ChainLeg;
  prev: ChainLeg;
  wants: GapWant[];
  /** The controls to turn back, and the beats the example does each over. */
  resets: (GapWant & { during: Stretch })[];
}

export interface ChainStep extends TransitionStep {
  /** The heading it goes under. */
  group: string;
  /** How many beats before its moves it is shown as current. */
  lead?: number;
  /** The gap whose targets it carries. */
  gap?: number;
}

/** Which piece of a chain a beat falls in, with the beat counted from its start. */
export type ChainPlace = { leg: ChainLeg; gap?: undefined; beat: number } | { gap: ChainGap; leg?: undefined; beat: number };

export interface Chain extends Omit<ChainSpec, "legs"> {
  kind: "chain";
  legs: ChainLeg[];
  gaps: ChainGap[];
  laneKeys: LaneKey[];
  beats: number;
  bars: number;
  at(lane: LaneKey, beat: number): number;
  startAt(lane: LaneKey): number;
  whereAt(beat: number): ChainPlace;
  steps: ChainStep[];
}

export type Combo = Routine | Chain;

interface GapItem {
  lane: LaneKey;
  reset: boolean;
  seen: boolean;
  now: number | null;
  ready: boolean;
  /** How many beats before the next transition it was in place. */
  readyFor: number | null;
  lateBy: number | null;
}

export interface ChainResult {
  chain: string;
  bpm: number;
  legs: TransitionResult[];
  gaps: { items: GapItem[] }[];
}

/** A transition as FlowGraph plans it, with the tempo its tracks are played at. Read from outside, so nothing in it is trusted. */
export interface Recipe {
  technique?: unknown;
  bars?: unknown;
  bpm?: unknown;
  from?: unknown;
  to?: unknown;
  [other: string]: unknown;
}

/** What came of a recipe: a lesson, the lesson page to play it on instead, or why there is neither. */
export interface RecipeLesson {
  lesson?: Transition;
  bpm?: number;
  note?: string;
  problem?: string;
  elsewhere?: { id: string; bpm: number };
}

/** The shortest a technique can be and still be itself. */
export type ShortestBars = Readonly<Record<string, { readonly bars: number; readonly why: string } | undefined>>;

/* ------------------------------------------------------------------ words -- */

const BEATS_PER_BAR = 4;
const PHRASE_BEATS = 16; // four bars, as the transition lessons count a phrase
/** The share of a part that has to be there, the same as a scratch lesson's own rule for a complete take. */
const ENOUGH = 0.75;

const band = (distance: number, good: number, close: number): Rating => (distance <= good ? 0 : distance <= close ? 1 : 2);
const divides = (cycle: number, beats: number): boolean => Math.abs(beats / cycle - Math.round(beats / cycle)) < 1e-9;
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const listText = (xs: readonly string[]): string => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const word = (n: number): string => WORDS[n] ?? String(n);
const withA = (name: string): string => `${/^[aeiou]/.test(name) ? "An" : "A"} ${name}`;
const plural = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? "" : "s"}`;
const quarterBeats = (b: number): string => plural(Math.round(Math.abs(b) * 4) / 4, "beat");
/** A lead the way a DJ counts it: bars once it is a bar or more. */
const leadText = (b: number): string => (b < BEATS_PER_BAR ? quarterBeats(Math.min(b, BEATS_PER_BAR - 0.25)) : plural(Math.floor(b / 2) / 2, "bar"));

/** "bar 3" or "bars 1 to 4", from beats that start and end on bar lines. */
const barsText = (from: number, to: number): string => {
  const a = from / BEATS_PER_BAR + 1;
  const b = to / BEATS_PER_BAR;
  return a >= b ? `bar ${a}` : `bars ${a} to ${b}`;
};

/** The value a control held at a beat, from readings in time order, or null before anything is known. */
function heldAt(samples: readonly { beat: number; value: number }[], beat: number): number | null {
  let v: number | null = null;
  for (const s of samples) {
    if (s.beat > beat) break;
    v = s.value;
  }
  return v;
}

/* ---------------------------------------------------------- scratch routines -- */

/** What the record hand does, from the lesson's own data. */
function recordHand(lesson: Lesson): string {
  const cycle = lesson.record.cycle;
  const torn = (kind: TurnKind) => lesson.strokeParts?.[kind]?.length;
  if (cycle === 1 && torn("low") && !torn("high")) return "push on each click, then pull back in two equal parts with a short stop between them";
  if (cycle === 1) return "push on each click and pull back halfway to the next";
  if (cycle === 2) return "push slowly over one whole click and pull back over the next";
  if (cycle < 1) return `push and pull ${word(Math.round(1 / cycle))} times to each click`;
  return `one push and pull over every ${word(cycle)} clicks`;
}

/** What the fader hand does, from the lesson's own data. */
function faderHand(lesson: Lesson): string {
  if (!lesson.fader) return "leave the crossfader open";
  const { cycle, open, style, rest } = lesson.fader;
  if (style === "cuts") {
    const silentPull = lesson.strokeExpect.low && !lesson.strokeExpect.low.heard;
    return silentPull ? "shut the crossfader as each push ends, and open it for the next push" : "shut the crossfader just before each turn, and open it as the next stroke starts";
  }
  if (style === "taps") return "rest the crossfader shut and tap it open on each beat and halfway between";
  if (style === "clicks") {
    const strokes = lesson.turnarounds().filter((t) => t.beat < cycle).length;
    const clicks = Math.round((open.length - 1) / strokes);
    return clicks === 1 ? "click the crossfader shut once in the middle of each stroke" : `click the crossfader shut ${word(clicks)} times inside each stroke, evenly spaced`;
  }
  if (style === "rounds") return "click the crossfader shut once in the middle of each stroke, without letting the record stop at the turns";
  if (style === "bursts") return "rest the crossfader shut and roll your fingers across it as each stroke starts, for three or four quick taps";
  return rest === "shut" ? "rest the crossfader shut" : "rest the crossfader open";
}

/**
 * Why a scratch lesson cannot be a part of a routine, `beats` long. Empty
 * when it can. This is the list of what a new scratch needs.
 */
export function partProblems(lesson: Lesson | null | undefined, beats: number): string[] {
  if (!lesson) return ["there is no lesson with that id"];
  const out: string[] = [];
  const { keys } = lesson.record;
  const start = keys[0];
  const end = keys[keys.length - 1];
  if (!start || !end) return [`${lesson.name} does not say how the record moves`];
  if (start[0] !== 0 || start[1] !== 0 || end[1] !== 0) out.push("the record has to start and end each cycle where it began, so the next part can follow on");
  const first = lesson.turnarounds()[0];
  if (!first || first.kind !== "low" || first.beat !== 0) out.push("it has to start with a push on the first beat");
  if (!divides(lesson.record.cycle, beats)) out.push(`its record movement takes ${lesson.record.cycle} beats, which does not fit ${beats} beats`);
  if (lesson.fader && !divides(lesson.fader.cycle, beats)) out.push(`its fader pattern takes ${lesson.fader.cycle} beats, which does not fit ${beats} beats`);
  if (lesson.fader && !FADER_STATS[lesson.fader.style]) out.push(`its fader style "${lesson.fader.style}" is not one the scratch engine scores`);
  return out;
}

/** A scratch lesson cut to `beats`. What it asks of a stroke is measured on the full lesson, so a short part asks the same. */
function atLength(source: Lesson, beats: number): Lesson {
  const lesson = defineLesson({ ...source, beats });
  if (source.fader) Object.assign(lesson, { strokeExpect: source.strokeExpect, faderTargets: source.faderTargets });
  return lesson;
}

/** Build a routine from its parts. Throws for one that cannot be played. `lookup` finds a scratch lesson by its id. */
export function defineRoutine(spec: RoutineSpec, lookup: (id: string) => Lesson | null | undefined): Routine {
  let start = 0;
  const parts = spec.parts.map(({ lesson: id, bars }, index) => {
    const source = lookup(id);
    const beats = bars * BEATS_PER_BAR;
    const problems = partProblems(source, beats);
    if (!source || problems.length) throw new Error(`Routine "${spec.id}", part ${index + 1} (${id}): ${problems.join("; ")}`);
    const part: RoutinePart = { index, id, name: source.name, source, lesson: atLength(source, beats), bars, beats, start, end: start + beats };
    start = part.end;
    return part;
  });
  const beats = start;
  const [firstPart] = parts;
  if (!firstPart) throw new Error(`Routine "${spec.id}" has no parts`);
  const partAt = (beat: number): RoutinePart => parts.find((p) => beat < p.end) ?? parts[parts.length - 1] ?? firstPart;
  const usesFader = parts.some((p) => p.lesson.fader !== null);

  // Every stretch the example's crossfader is open, joined up where one part runs into the next.
  const open: Stretch[] = [];
  for (const p of parts) {
    const { fader } = p.lesson;
    for (let c = 0; c < p.beats; c += fader?.cycle ?? p.beats) {
      for (const [from, to] of fader?.open ?? [[0, p.beats]]) {
        const last = open[open.length - 1];
        if (last && Math.abs(last[1] - (p.start + c + from)) < 1e-9) last[1] = p.start + c + to;
        else open.push([p.start + c + from, p.start + c + to]);
      }
    }
  }

  const restsShut = firstPart.lesson.fader?.rest === "shut";
  const steps: RoutineStep[] = [{ text: "Check that the channel fader for this deck is up.", targets: [{ role: "channelFader", at: 1, within: 0.15, hint: "Push the channel fader up." }] }];
  if (restsShut) steps.push({ text: "Start with the crossfader shut: all the way to the end where this deck is silent.", targets: [{ role: "crossfader", at: "faderShut", hint: "Push the crossfader all the way to the end where this deck is silent." }] });
  else if (usesFader) steps.push({ text: "Rest the crossfader open, just inside the point where the sound starts, so it is in reach when the fader hand joins in.", targets: [{ role: "crossfader", at: "faderRest", within: 0.1, hint: "Rest the crossfader on the tick, just inside where the sound starts." }] });
  else steps.push({ text: "Leave the crossfader open. The middle is fine.", targets: [{ role: "crossfader", at: 0.5, within: 0.4, hint: "Slide the crossfader towards the middle." }] });
  for (const p of parts) steps.push({ text: `${capital(barsText(p.start, p.end))}: ${p.name.toLowerCase()}. Record hand: ${recordHand(p.lesson)}. Fader hand: ${faderHand(p.lesson)}.`, part: p.index });

  return {
    ...spec,
    kind: "routine",
    parts,
    beats,
    bars: beats / BEATS_PER_BAR,
    usesFader,
    steps,
    partAt,
    position: (beat) => (beat < 0 || beat >= beats ? 0 : partAt(beat).lesson.position(beat - partAt(beat).start)),
    velocity: (beat) => (beat < 0 || beat >= beats ? 0 : partAt(beat).lesson.velocity(beat - partAt(beat).start)),
    faderOpen: (beat) => (beat < 0 ? !restsShut : open.some(([from, to]) => beat >= from && beat < to)),
    faderStretches: open,
  };
}

/** Whether a piece is the first of the take, and whether it is the last. */
interface Ends {
  first: boolean;
  last: boolean;
}

/**
 * The piece of a recording that belongs to [from, to), on that piece's own
 * clock. A hand that runs early or late turns the record a little before or
 * after the bar line, so the cut is made at the player's own turn nearest it:
 * the end of one part's last pull never lands in the next part.
 */
function recordPiece(samples: readonly PlatterSample[], lows: readonly Turnaround[], from: number, to: number, { first, last }: Ends): PlatterSample[] {
  const cut = (beat: number): number => {
    const near = lows.reduce<Turnaround | null>((best, t) => (best === null || Math.abs(t.beat - beat) < Math.abs(best.beat - beat) ? t : best), null);
    return near && Math.abs(near.beat - beat) < 0.45 ? near.beat : beat;
  };
  const a = first ? -Infinity : cut(from);
  const b = last ? Infinity : cut(to);
  const inside = samples.filter((s) => s.beat >= a && s.beat <= b);
  // A part is measured from where the record was when it began, so an earlier part's drift is not blamed on it.
  const zero = first ? 0 : (inside[0]?.deg ?? 0);
  return inside.map((s) => ({ beat: s.beat - from, deg: s.deg - zero }));
}

const LEAD = 0.3; // beats either side of a part that its fader is still read, as a lesson's take runs on
function faderPiece(samples: readonly FaderSample[], lesson: Lesson, from: number, to: number, { first, last }: Ends, cal: FaderCal): FaderSample[] {
  const inside = samples.filter((s) => (first || s.beat > from - LEAD) && (last || s.beat <= to + LEAD)).map((s) => ({ beat: s.beat - from, value: s.value }));
  if (first) return inside;
  const before = heldAt(samples, from - LEAD);
  const piece = before === null ? inside : [{ beat: -LEAD, value: before }, ...inside];
  const [opening] = piece;
  if (!opening || lesson.fader?.style !== "taps") return piece;
  // Taps start from a shut fader, but the part before may leave it open: then the first tap starts at the join.
  const timeline = faderTimeline(piece, cal);
  const openThrough = timeline.openAt(0) && !timeline.changes.some((c) => c.beat <= 0);
  if (!openThrough) return piece;
  return [{ beat: -LEAD, value: cal.closedEnd }, { beat: 0, value: heldAt(piece, 0) ?? opening.value }, ...piece.filter((s) => s.beat > 0)];
}

/** How much of a stretch of beats the fader was open, 0 to 1. */
function openShare(samples: readonly FaderSample[], cal: FaderCal, beats: number): number {
  const timeline = faderTimeline(samples, cal);
  const edges = [0, ...timeline.changes.map((c) => c.beat).filter((b) => b > 0 && b < beats), beats];
  let sum = 0;
  edges.slice(1).forEach((to, i) => {
    const from = edges[i] ?? to;
    if (timeline.openAt((from + to) / 2)) sum += to - from;
  });
  return sum / beats;
}

/** A whole take, as each piece is cut from it. */
interface Played {
  samples: readonly PlatterSample[];
  lows: readonly Turnaround[];
  fader: readonly FaderSample[];
  cal: FaderCal;
  beatMs: number;
}

function scorePiece(take: Played, source: Lesson, from: number, beats: number, ends: Ends, routine: Routine): PartScore {
  const lesson = beats === source.beats ? source : atLength(source, beats);
  const fader = faderPiece(take.fader, lesson, from, from + beats, ends, take.cal);
  const result = scoreAttempt(recordPiece(take.samples, take.lows, from, from + beats, ends), lesson, take.beatMs, { samples: fader, cal: take.cal });
  // "You pulled back first" is about the start of a take, not of a later part.
  if (!ends.first) result.pulledBackFirst = false;
  const f = result.fader;
  // A part with no fader work still has to be heard, once another part has the hand on the fader.
  const heard = !lesson.fader && routine.usesFader && fader.length ? openShare(fader, take.cal, beats) : null;
  // Scored just now, so never one of the old chirp results kept before there were other styles.
  const share = Math.min(result.matched / result.expected, f?.style ? Math.max(0, f.right - ("extra" in f ? f.extra : 0)) / f.expected : 1, heard ?? 1);
  return { result, heard, share };
}

/** How long the start of a part is looked at on its own: at least two beats, and whole cycles. */
function openingBeats(part: RoutinePart): number | null {
  const { record, fader } = part.lesson;
  for (let b = 2; b <= part.beats / 2; b++) if (divides(record.cycle, b) && divides(fader?.cycle ?? 1, b)) return b;
  return null;
}

/**
 * Score a take of a routine, the record and the crossfader on the routine's clock.
 *
 * Each part is scored by the scratch engine as that lesson. For each change,
 * `opening` and `after` are how much was right in the part's first beats and
 * in the rest of it: a part that only goes wrong at the start is a change to
 * work on, not a scratch to work on.
 */
export function scoreRoutine(samples: readonly PlatterSample[], routine: Routine, beatMs: number, fader: { samples: readonly FaderSample[]; cal: FaderCal }): RoutineResult {
  const made = findTurnarounds(samples);
  const take: Played = { samples, lows: made.filter((t) => t.kind === "low"), fader: fader.samples, cal: fader.cal, beatMs };
  const count = routine.parts.length;
  const parts = routine.parts.map((p, i) => ({ id: p.id, ...scorePiece(take, p.lesson, p.start, p.beats, { first: i === 0, last: i === count - 1 }, routine) }));
  const changes = routine.parts.slice(1).map((p): ChangeScore => {
    const turn = take.lows.reduce<Turnaround | null>((best, t) => (best === null || Math.abs(t.beat - p.start) < Math.abs(best.beat - p.start) ? t : best), null);
    const n = openingBeats(p);
    return {
      to: p.index,
      offsetMs: turn && Math.abs(turn.beat - p.start) < 0.45 ? (turn.beat - p.start) * beatMs : null,
      openingBeats: n,
      opening: n === null ? null : scorePiece(take, p.lesson, p.start, n, { first: false, last: false }, routine).share,
      after: n === null ? null : scorePiece(take, p.lesson, p.start + n, p.beats - n, { first: false, last: p.index === count - 1 }, routine).share,
    };
  });
  return { routine: routine.id, bpm: 60000 / beatMs, played: made.length >= 2, parts, changes };
}

/**
 * A short part has fewer strokes than the full lesson, so three missed out of
 * eight is worse than three out of sixteen. This is the same result with its
 * counts brought up to the full lesson's length, for the ratings. Only totals
 * over the take grow with its length: times, places and what is asked of one
 * stroke stay as they are.
 */
const NOT_TOTALS = /(Ms|Place|Share)$|^(clicksWanted|clickGapOff|fewest|most|tapsEach)$/;
function atFullLength(result: ScoreResult, factor: number): ScoreResult {
  const scale = <T extends object>(o: T, keep: (key: string) => boolean): T =>
    Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "number" && !keep(k) ? v * factor : v])) as T;
  const out: ScoreResult = { ...result, matched: result.matched * factor, expected: result.expected * factor };
  if (result.fader) out.fader = scale(result.fader, (k) => NOT_TOTALS.test(k));
  return out;
}

/** A scratch lesson's summary, with room for the number that is the routine's own. */
type PartSummary = Omit<Summary, "stats"> & { stats: ComboStat[] };

/** What one part's own lesson says about it, with its ratings fair to its length. */
function summarisePart(scored: PartScore, part: RoutinePart): PartSummary {
  const sum: PartSummary = summarise(scored.result);
  const taken = scored.result.fader;
  const factor = part.source.beats / part.beats;
  if (factor !== 1 && sum.stats.length) {
    const judged = summarise(atFullLength(scored.result, factor));
    sum.stats = sum.stats.map((s, i) => ({ ...s, rating: judged.stats[i]?.rating ?? s.rating }));
    // Which number is furthest off comes from the fair ratings; any count in the words comes from the take.
    if (!/^Only /.test(judged.focus)) sum.focus = judged.focus.replace(/there were [\d.]+ taps/, `there were ${taken && "extra" in taken ? taken.extra : undefined} taps`).replace(/longest run was \d+(\.\d+)?/, `longest run was ${taken && "longestRun" in taken ? taken.longestRun : undefined}`);
  }
  if (scored.heard !== null && scored.heard < 0.95) {
    const off = 1 - scored.heard;
    sum.stats.unshift({ key: "heard", label: "Fader open", value: `${Math.round(scored.heard * 100)}% of the part`, target: "the whole part", distance: off * 100, unit: "%", rating: band(off, 0.1, 1 - ENOUGH) });
    if (scored.heard < ENOUGH) {
      sum.complete = false;
      sum.focus = "The crossfader was shut for some of it, so it could not be heard. Open the fader and leave it open for this part.";
    }
  }
  if (!sum.stats.length) sum.focus = "The record hardly moved in this part. Keep going through the change, even if it is rough.";
  return sum;
}

/** What the player sees for a routine: the parts, the changes between them, and one thing to work on. */
export function summariseRoutine(r: RoutineResult, routine: Routine): ComboSummary {
  const parts = routine.parts.flatMap((part, i) => {
    const scored = r.parts[i];
    return scored ? [{ ...summarisePart(scored, part), share: scored.share, part }] : [];
  });
  const changes = r.changes.map((c) => {
    const next = routine.parts[c.to]!;
    const prev = routine.parts[c.to - 1]!;
    // A hand that is late all along is not late at the change, so the part before counts too.
    const usual = r.parts[c.to - 1]?.result.meanOffsetMs ?? 0;
    const off = c.offsetMs === null ? null : Math.min(Math.abs(c.offsetMs), Math.abs(c.offsetMs - usual));
    const slowStart = c.opening !== null && c.opening < ENOUGH && (c.after ?? 0) >= ENOUGH;
    const when = c.offsetMs === null ? "no turn near the bar line" : Math.abs(c.offsetMs) <= 30 ? "on the click" : `${Math.round(Math.abs(c.offsetMs) / 5) * 5} ms ${c.offsetMs > 0 ? "late" : "early"}`;
    return {
      ...c,
      next,
      prev,
      slowStart,
      label: `${prev.name} to ${next.name.toLowerCase()}`,
      value: slowStart ? `${when}; settled in after ${word(c.openingBeats ?? 0)} beats` : when,
      distance: off,
      rating: slowStart || off === null ? (2 as const) : band(off, 40, 120),
    };
  });

  const worstRating = (p: PartSummary): number => Math.max(0, ...p.stats.map((s) => s.rating));
  const candidates: { rank: number; kind: "part" | "change"; index: number }[] = [];
  parts.forEach((p, i) => {
    const change = changes[i - 1];
    if (!p.complete) candidates.push({ rank: 4 - p.share, kind: change?.slowStart ? "change" : "part", index: i });
    else {
      candidates.push({ rank: worstRating(p), kind: "part", index: i });
      if (change) candidates.push({ rank: change.slowStart ? 2.5 : change.offsetMs === null ? 0 : change.rating === 2 ? 2.2 : change.rating * 0.9, kind: "change", index: i });
    }
  });
  const worst = candidates.reduce((a, b) => (b.rank > a.rank ? b : a));

  let focus;
  if (!r.played) focus = "Check the deck picker matches the deck you used, then try again.";
  else if (worst.rank === 0) focus = routine.nextStep;
  else {
    const p = parts[worst.index]!;
    const bars = barsText(p.part.start, p.part.end);
    if (worst.kind === "part") focus = `The ${p.part.name.toLowerCase()} part (${bars}). ${p.focus}`;
    else {
      const c = changes[worst.index - 1]!;
      const at = `bar ${p.part.start / BEATS_PER_BAR + 1}`;
      const why = c.slowStart
        ? `The ${p.part.name.toLowerCase()} was there once you settled in, but not in its first ${word(c.openingBeats ?? 0)} beats.`
        : (c.offsetMs ?? 0) > 0
          ? "The change came late."
          : "The change came early.";
      const differs: string[] = [];
      if (JSON.stringify(c.prev.lesson.record) !== JSON.stringify(c.next.lesson.record)) differs.push(`Record hand: ${recordHand(c.next.lesson)}.`);
      if (faderHand(c.prev.lesson) !== faderHand(c.next.lesson)) differs.push(`Fader hand: ${faderHand(c.next.lesson)}.`);
      focus = `The change from ${c.prev.name.toLowerCase()} to ${c.next.name.toLowerCase()} (${at}). ${why} From the first beat of ${at}, ${differs.length ? "change over at once" : "keep the record moving"}. ${differs.join(" ")}${differs.length ? " " : ""}Practise just the two beats either side of the change.`;
    }
  }

  const there = parts.filter((p) => p.complete).length;
  const complete = r.played && there === parts.length;
  const main = (p: PartSummary): string => p.stats[0]?.value ?? "not played";
  return {
    complete,
    headline: !r.played ? "No scratch came through." : complete ? "Complete: every part of the routine was there." : `${there} of ${parts.length} parts there.`,
    focus,
    worst: r.played && worst.rank > 0 ? { kind: worst.kind, index: worst.index } : null,
    sections: [
      ...parts.map((p) => ({ title: `${p.part.name} · ${barsText(p.part.start, p.part.end)}`, complete: p.complete, stats: p.stats })),
      { title: "Changes", complete: changes.every((c) => c.rating < 2), stats: changes.map((c) => ({ key: `change${c.to}`, label: c.label, value: c.value, target: "on the click, right from the first beat", distance: c.distance ?? NaN, unit: "ms", rating: c.rating })) },
    ].filter((s) => s.title !== "Changes" || s.stats.length),
    /** One cell for each part and each change, for the table of takes. */
    columns: parts.flatMap((p, i) => {
      const c = changes[i - 1];
      const cells = c ? [{ key: `change${i}`, label: `into ${c.next.name.toLowerCase()}`, value: c.value, rating: c.rating, distance: c.distance ?? NaN, unit: "ms" }] : [];
      return [...cells, { key: `part${i}`, label: p.part.name, value: main(p), rating: p.complete ? atWorstClose(worstRating(p)) : 2, distance: (1 - p.share) * 100, unit: "%" }];
    }),
  };
}

/* ------------------------------------------------------- words for the mixer -- */

/** A complete take is never "to work on", whatever its furthest number says. */
const atWorstClose = (rating: number): Rating => (rating > 0 ? 1 : 0);

const CONTROL_NAMES: Readonly<Record<LaneControl, string>> = { fader: "channel fader", low: "bass EQ", mid: "mid EQ", high: "high EQ", filter: "filter" };
const ROLE_NAMES: Readonly<Record<Side, string>> = { out: "outgoing", in: "incoming" };
/** A channel lane in its two halves. Chains and recipes are made only of these: see `ownPageNeeds`. */
const halves = (lane: string) => lane.split(".") as [Side, LaneControl];
const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.02;

/** Where a control sits, in words: "at the middle", "all the way left". */
function placeText(control: LaneControl, at: number): string {
  if (control === "fader") return near(at, 1) ? "all the way up" : near(at, 0) ? "all the way down" : `about ${Math.round(at * 100)}% up`;
  return near(at, 0) ? "all the way left" : near(at, 1) ? "all the way right" : near(at, EQ_CENTRE) ? "at the middle" : `about ${Math.round(at * 100)}% round`;
}
/** The same place as somewhere to move to. */
const goalText = (control: LaneControl, at: number): string => placeText(control, at).replace(/^at /, "to ").replace(/^about /, "to about ");
const verbFor = (control: LaneControl): string => (control === "fader" ? "slide" : "turn");

/* ------------------------------------------------------ transitions in a row -- */

/** How near a control has to be to count as ready, the same as the transition lessons' own setup steps. */
const readyWithin = (control: LaneControl, at: number): number => (control === "fader" && at > 0.5 ? 0.2 : 0.08);
const READY_EARLY = 4; // beats: ready a bar before the next transition is on target
const TAIL = 0.3; // beats a transition's take runs on, as on its own page

const swapRole = (key: LaneKey): LaneKey => (key.startsWith("out.") ? `in.${key.slice(4)}` : `out.${key.slice(3)}`) as LaneKey;

/**
 * Build a chain of transitions with bars in between.
 *
 * Lanes keep one name all the way through, by their part in the FIRST
 * transition: "out.low" is the bass EQ of the channel that goes out first,
 * even once that channel is the one coming in. So a lane is found on
 * the deck as it is for one transition. leg.key(lane) turns a name into the leg's own.
 *
 * A control a transition does not use still matters: a bass EQ the first one
 * left all the way down has to be back at the middle, or the next track has
 * no bass. So between transitions every control either of them uses has a
 * place to be in.
 *
 * `lookup` finds a transition lesson by its id; a leg can also be a lesson itself.
 */
export function defineChain(spec: ChainSpec, lookup: (id: string) => Transition | null | undefined = () => null): Chain {
  const gapBeats = (spec.gapBars ?? 0) * BEATS_PER_BAR;
  let at = 0;
  const legs = spec.legs.map((leg, index): ChainLeg => {
    const lesson = typeof leg === "string" ? lookup(leg) : leg;
    if (!lesson) throw new Error(`Chain "${spec.id}": there is no transition lesson "${String(leg)}"`);
    const needs = ownPageNeeds(lesson);
    if (needs.length) throw new Error(`Chain "${spec.id}": the ${lesson.name.toLowerCase()} uses ${listText(needs)}, which only its own page follows`);
    const key = index % 2 ? swapRole : (k: LaneKey) => k;
    const start = at;
    at += lesson.beats + gapBeats;
    return { index, lesson, start, end: start + lesson.beats, key };
  });
  const [firstLeg] = legs;
  if (!firstLeg) throw new Error(`Chain "${spec.id}" has no transitions`);
  const lastLeg = legs[legs.length - 1] ?? firstLeg;
  const beats = at - gapBeats;
  const laneKeys = [...new Set(legs.flatMap((l) => l.lesson.laneKeys.map(l.key)))];

  /** Where a lane rests before a leg: the lesson's own start, or out of the way if the lesson does not use it. */
  const wanted = (leg: ChainLeg, lane: LaneKey): number => {
    const own = leg.key(lane);
    if (leg.lesson.laneKeys.includes(own)) return leg.lesson.startAt(own);
    const [role, control] = halves(own);
    return control === "fader" ? (role === "out" ? 1 : 0) : EQ_CENTRE;
  };
  const left = (leg: ChainLeg, lane: LaneKey): number => (leg.lesson.laneKeys.includes(leg.key(lane)) ? leg.lesson.at(leg.key(lane), leg.lesson.beats) : wanted(leg, lane));

  const gaps = legs.slice(1).map((next, i): ChainGap => {
    const prev = legs[i] ?? firstLeg;
    const wants = laneKeys.map((lane): GapWant => {
      const to = wanted(next, lane);
      const [, control] = halves(lane);
      return { lane, own: next.key(lane), control, at: to, was: left(prev, lane), within: readyWithin(control, to), reset: Math.abs(left(prev, lane) - to) > readyWithin(control, to) };
    });
    // The example resets one control at a time, from a bar into the gap: two beats to turn it, two to find the next.
    const resets = wants.filter((w) => w.reset).map((w, n) => ({ ...w, during: [prev.end + 4 + n * 4, prev.end + 6 + n * 4] as Stretch }));
    if ((resets[resets.length - 1]?.during[1] ?? -Infinity) > next.start - READY_EARLY) throw new Error(`Chain "${spec.id}": ${spec.gapBars ?? 0} bars is too short to reset ${plural(resets.length, "control")}`);
    return { index: i, from: prev.end, to: next.start, next, prev, wants, resets };
  });

  // The whole example as one long set of lanes, so the transition engine's own at() can read it.
  const lanes: Partial<Record<LaneKey, KeyPoint[]>> = {};
  for (const lane of laneKeys) {
    lanes[lane] = legs.flatMap((leg, i): KeyPoint[] => {
      const own = leg.key(lane);
      const keys = leg.lesson.laneKeys.includes(own) ? leg.lesson.lanes[own] : undefined;
      const played: KeyPoint[] = keys ? keys.map(([b, v]) => [b + leg.start, v]) : [[leg.start, wanted(leg, lane)], [leg.end, wanted(leg, lane)]];
      const reset = gaps[i]?.resets.find((x) => x.lane === lane);
      return reset ? [...played, [reset.during[0], reset.was], [reset.during[1], reset.at]] : played;
    });
  }
  const example = defineTransition({ ...PLAIN, id: spec.id, bars: beats / BEATS_PER_BAR, lanes });

  const whereAt = (beat: number): ChainPlace => {
    const leg = legs.find((l) => beat < l.end) ?? lastLeg;
    const gap = beat < leg.start ? gaps[leg.index - 1] : undefined;
    return gap ? { gap, beat: beat - gap.from } : { leg, beat: beat - leg.start };
  };

  const chain = { ...spec, kind: "chain" as const, legs, gaps, laneKeys, beats, bars: beats / BEATS_PER_BAR, at: example.at, startAt: example.startAt, whereAt };
  return { ...chain, steps: chainSteps(chain, firstLeg) };
}

/** A transition with nothing in it but its lanes, for what only its `at` is wanted. */
const PLAIN: Omit<TransitionSpec, "id" | "bars" | "lanes"> = {
  number: 0,
  technique: "",
  name: "",
  title: "",
  blurb: "",
  note: "",
  steps: [],
  moves: [],
  pairs: [],
  bands: { ramp: [0, 0], length: [0, 0] },
  advice: {},
  nextStep: "",
  highlight: [],
  plot: [],
};

/** The steps, in the order they happen. `during` is in the chain's beats. */
function chainSteps(chain: Omit<Chain, "steps">, first: ChainLeg): ChainStep[] {
  const { legs, gaps } = chain;
  const several = legs.length > 1;
  const steps: ChainStep[] = first.lesson.steps.filter((s) => !s.during).map((s) => ({ ...s, group: "Before you start" }));
  const spare = chain.laneKeys.filter((k) => !first.lesson.laneKeys.includes(k));
  if (spare.length) {
    const kinds = [...new Set(spare.map((k) => halves(k)[1]))];
    steps.push({
      group: "Before you start",
      text: `The first transition leaves these alone, so set them out of the way: ${listText(kinds.map((k) => `both ${CONTROL_NAMES[k]}s at the middle`))}.`,
      targets: spare.map((lane) => ({ control: lane, at: chain.startAt(lane), within: 0.08, hint: `Turn this ${CONTROL_NAMES[halves(lane)[1]]} to the middle.` })),
    });
  }
  legs.forEach((leg, i) => {
    const group = several ? `${capital(ordinal(i))} transition: ${leg.lesson.name.toLowerCase()}, ${leg.lesson.bars} bars` : `The transition, ${leg.lesson.bars} bars`;
    for (const s of leg.lesson.steps) if (s.during) steps.push({ group, text: s.text, during: [s.during[0] + leg.start, s.during[1] + leg.start], lead: 4 });
    const gap = gaps[i];
    if (!gap) return;
    const between = `In between, ${chain.gapBars ?? 0} bars`;
    steps.push({ group: between, text: "The channels swap roles. The track that just came in is the one that goes out next, and the channel you just emptied takes the next track. In a real set you would load and cue that track now.", during: [gap.from, gap.from + 4], lead: 0 });
    if (!gap.resets.length) {
      steps.push({ group: between, text: `Nothing to turn back: the ${leg.lesson.name.toLowerCase()} leaves both channels just where the next one starts. Check them against the picture and leave them alone.`, during: [gap.from + 4, gap.to], lead: 0, targets: gapTargets(gap), gap: i });
    } else {
      // While the channel is silent these cannot be heard, which is why they belong in the gap.
      const by = (role: Side) => gap.resets.filter((w) => w.own.startsWith(`${role}.`));
      const say = (role: Side, who: string) => (by(role).length ? [`On ${who}, turn ${listText(by(role).map((w) => `the ${CONTROL_NAMES[w.control]} ${goalText(w.control, w.at)}`))}.`] : []);
      const silent = by("in").length && !by("out").length ? " Its fader is down, so nobody hears it." : "";
      steps.push({ group: between, text: `Get the mixer ready while the new track plays. ${[...say("in", "the channel coming in next"), ...say("out", "the channel going out next")].join(" ")}${silent}`, during: [gap.from + 4, gap.to], lead: 0, targets: gapTargets(gap), gap: i });
    }
  });
  return steps;
}
const ordinal = (i: number): string => ["first", "second", "third", "fourth"][i] ?? `number ${i + 1}`;
const gapTargets = (gap: ChainGap): TransitionTarget[] => gap.wants.map((w) => ({ control: w.lane, at: w.at, within: w.within, hint: `${capital(verbFor(w.control))} the ${ROLE_NAMES[halves(w.own)[0]]} ${CONTROL_NAMES[w.control]} ${goalText(w.control, w.at)}.` }));

/**
 * One leg's lanes, on its own clock and named by its own roles, as its page
 * would have recorded them. Turning a knob back before a transition is not
 * part of it, so each lane of a later leg starts from the last moment the
 * control rested at its starting place: what it did before that is the reset.
 */
function legLanes(lanes: TakeLanes, chain: Chain, leg: ChainLeg): TakeLanes {
  const out: Partial<Record<LaneKey, readonly LaneSample[]>> = {};
  const only = chain.legs.length === 1;
  for (const [lane, samples] of Object.entries(lanes) as [LaneKey, readonly LaneSample[]][]) {
    const own = leg.key(lane);
    if (!leg.lesson.laneKeys.includes(own)) continue;
    const mine = only ? samples : samples.filter((s) => s.beat <= leg.end + TAIL).map((s) => ({ ...s, beat: s.beat - leg.start }));
    if (leg.index === 0) {
      out[own] = mine;
      continue;
    }
    const move = leg.lesson.moves.filter((m) => m.lane === own).sort((a, b) => a.from - b.from)[0];
    const rest = leg.lesson.startAt(own);
    const slack = move ? 0.14 * Math.abs(move.toValue - move.fromValue) : 0.05;
    const until = Math.max(0, move?.from ?? 0);
    let from = -1;
    mine.forEach((s, i) => {
      if (s.beat <= until && Math.abs(s.value - rest) <= slack) from = i;
    });
    // Never rested there: start from wherever it was as this transition began.
    if (from === -1) from = mine.filter((s) => s.beat <= 0).length - 1;
    const rested = mine[from];
    out[own] = !rested ? mine : [{ beat: -4, value: rested.value, seed: true }, ...mine.slice(from + 1).filter((s) => s.beat > -4)];
  }
  return out;
}

/** Was the mixer ready when the next transition began, and how long before? */
function scoreGap(lanes: TakeLanes, gap: ChainGap): { items: GapItem[] } {
  const items = gap.wants.map((w): GapItem => {
    const samples = lanes[w.lane] ?? [];
    const inPlace = (v: number | null): boolean => v !== null && Math.abs(v - w.at) <= w.within;
    const now = heldAt(samples, gap.to);
    // Every stretch the control spent in its place, up to the start of the next transition.
    let since: number | null = null;
    let ready: number | null = null;
    for (const s of samples) {
      if (s.beat > gap.to) break;
      if (inPlace(s.value)) since ??= s.beat;
      else {
        // Leaving in the last bar is an early start on the transition, which that transition's own score covers.
        if (since !== null && s.beat > gap.to - 4) ready = since;
        since = null;
      }
    }
    ready = since ?? ready;
    const late = ready === null ? samples.find((s) => s.beat > gap.to && s.beat <= gap.to + PHRASE_BEATS && inPlace(s.value)) : null;
    return { lane: w.lane, reset: w.reset, seen: samples.length > 0, now, ready: ready !== null, readyFor: ready === null ? null : gap.to - Math.max(gap.from, ready), lateBy: late ? late.beat - gap.to : null };
  });
  return { items };
}

/** Score a take of a chain: each transition as its own lesson, and each gap for whether the mixer was ready. */
export function scoreChain(lanes: TakeLanes, chain: Chain, bpm: number): ChainResult {
  return { chain: chain.id, bpm, legs: chain.legs.map((leg) => scoreTransition(legLanes(lanes, chain, leg), leg.lesson, bpm)), gaps: chain.gaps.map((gap) => scoreGap(lanes, gap)) };
}

function summariseGap(scored: { items: readonly GapItem[] }, gap: ChainGap) {
  const items = gap.wants.flatMap((want, i) => {
    const item = scored.items[i];
    return item ? [{ ...item, want }] : [];
  });
  type Item = (typeof items)[number];
  // A control that never reported cannot be judged, unless it was one to turn.
  const wrong = items.filter((x) => !x.ready && (x.seen || x.reset));
  const unseen = items.filter((x) => !x.seen && !x.reset);
  const resets = items.filter((x) => x.reset);
  const name = (x: Item): string => `${ROLE_NAMES[halves(x.want.own)[0]]} ${CONTROL_NAMES[x.want.control]}`;
  const lead = resets.length ? Math.min(...resets.map((x) => x.readyFor ?? 0)) : gap.to - gap.from;
  const stats: ComboStat[] = [
    wrong.length
      ? { key: "ready", label: "Mixer ready", value: `not ready: ${listText(wrong.map(name))}`, target: "before the next transition starts", distance: Infinity, unit: "beats", rating: 2, missing: true }
      : { key: "ready", label: "Mixer ready", value: resets.length ? `${leadText(lead)} before` : "nothing to reset, and all in place", target: "a bar or more before", distance: Math.max(0, READY_EARLY - lead), unit: "beats", rating: lead >= READY_EARLY ? 0 : 1 },
    ...resets.map((x): ComboStat => ({
      key: `reset-${x.lane}`,
      label: capital(name(x)),
      value: x.readyFor !== null ? `ready ${leadText(x.readyFor)} before` : x.lateBy !== null ? `${quarterBeats(x.lateBy)} late` : x.now === null ? "not moved" : `still ${placeText(x.want.control, x.now)}`,
      target: goalText(x.want.control, x.want.at),
      distance: x.readyFor !== null ? Math.max(0, READY_EARLY - x.readyFor) : (x.lateBy ?? Infinity),
      unit: "beats",
      rating: x.readyFor !== null ? (x.readyFor >= READY_EARLY ? 0 : 1) : 2,
      missing: !x.ready && x.lateBy === null,
    })),
  ];
  let focus: string | null = null;
  const [x] = wrong;
  if (x) {
    const what = x.reset
      ? x.lateBy !== null
        ? `the ${name(x)} was not ${placeText(x.want.control, x.want.at)} until ${quarterBeats(x.lateBy)} in`
        : `the ${name(x)} was never put ${goalText(x.want.control, x.want.at).replace(/^to the/, "back to the")}`
      : `the ${name(x)} was ${placeText(x.want.control, x.now ?? 0)}, and should have been ${placeText(x.want.control, x.want.at)}`;
    const all = wrong.length > 1 ? ` Then the ${listText(wrong.slice(1).map(name))}.` : "";
    focus = `The mixer was not ready for the next transition: ${what}. In the bars between, ${verbFor(x.want.control)} it ${goalText(x.want.control, x.want.at)}.${all}`;
  } else if (lead < READY_EARLY) focus = "The mixer was only just ready. Start turning things back as soon as the old track's fader is down.";
  return { ready: wrong.length === 0, missedReset: wrong.some((x) => x.reset), stats, focus, unseen: unseen.map(name), lead };
}

/** What the player sees for a chain: each transition, whether the mixer was ready, and one thing to work on. */
export function summariseChain(r: ChainResult, chain: Chain): ComboSummary {
  const several = chain.legs.length > 1;
  const legs = chain.legs.flatMap(({ lesson }, i) => {
    const result = r.legs[i];
    return result ? [{ ...summariseTransition(result, lesson), lesson, made: result.moves.filter((m) => m.done).length, touched: result.moves.some((m) => m.touched), moves: result.moves.length }] : [];
  });
  type Leg = (typeof legs)[number];
  const [only] = legs;
  if (!several && only) {
    const stats = only.stats.filter((s) => s.missing || s.counts !== false);
    return { complete: only.complete, headline: only.headline, focus: only.focus, worst: stats.some((s) => s.missing || s.rating > 0) ? { kind: "leg", index: 0 } : null, sections: [{ title: null, complete: only.complete, stats: only.stats }], columns: stats.map((s) => ({ ...s, rating: s.missing ? (2 as const) : s.rating })) };
  }
  const gaps = chain.gaps.flatMap((gap, i) => {
    const scored = r.gaps[i];
    return scored ? [summariseGap(scored, gap)] : [];
  });
  const complete = legs.every((l) => l.complete) && gaps.every((g) => g.ready);
  const nothing = legs.every((l) => !l.touched);

  const worstRating = (l: Leg): number => Math.max(0, ...l.stats.map((s) => (s.missing ? 3 : s.rating)));
  const say = (l: Leg): string => `The ${ordinal(legs.indexOf(l))} transition (${l.lesson.name.toLowerCase()}). ${l.focus}`;
  const badGap = gaps.find((g) => !g.ready);
  const before = badGap && legs[gaps.indexOf(badGap)];
  const badLeg = legs.find((l) => !l.complete);
  let focus: string;
  let worst: ComboSummary["worst"] = null;
  if (nothing) focus = "Nothing came through from the mixer. Check that the picture moves when you move a fader, and that the decks are the right way round.";
  else if (badGap?.focus && before && before.made > 0 && (badGap.missedReset || before.complete)) {
    // Getting ready is the new skill here, and a mixer that is not ready spoils the transition after it, so it comes
    // first. Not so when the transition before left a control undone: then that is the thing to work on.
    focus = badGap.focus;
    worst = { kind: "gap", index: gaps.indexOf(badGap) };
  } else if (badLeg) {
    focus = say(badLeg);
    worst = { kind: "leg", index: legs.indexOf(badLeg) };
  } else {
    const furthestOff = legs.reduce((a, b) => (worstRating(b) > worstRating(a) ? b : a));
    const rating = worstRating(furthestOff);
    const late = gaps.find((g) => g.focus !== null);
    if (rating >= 2 || (rating === 1 && !late)) {
      focus = say(furthestOff);
      worst = { kind: "leg", index: legs.indexOf(furthestOff) };
    } else if (late?.focus) {
      focus = late.focus;
      worst = { kind: "gap", index: gaps.indexOf(late) };
    } else focus = chain.nextStep ?? "";
  }

  const there = legs.filter((l) => l.complete).length;
  const headline = nothing
    ? "Nothing moved on the mixer during that take."
    : complete
      ? "Complete: both transitions landed close, and the mixer was ready in time."
      : `${there === 0 ? "Neither transition was" : there === legs.length ? "Both transitions were" : `The ${ordinal(legs.findIndex((l) => l.complete))} transition was`} close enough, ${gaps.every((g) => g.ready) === there > 0 ? "and" : "but"} the mixer was ${gaps.every((g) => g.ready) ? "ready in time" : "not ready in time"}.`;
  const legSection = (l: Leg, i: number): ComboSection => ({ title: `${capital(ordinal(i))} transition: ${l.lesson.name.toLowerCase()}`, complete: l.complete, stats: l.stats });
  const furthest = (l: Leg) => l.stats.filter((s) => s.counts !== false && !s.missing).reduce<ComboStat | null>((a, b) => (!a || b.distance > a.distance ? b : a), null);
  const legCell = (l: Leg, i: number): ComboColumn => {
    const far = furthest(l);
    const done = l.made === l.moves && far !== null;
    return { key: `leg${i}`, label: `${capital(ordinal(i))}: ${l.lesson.name.toLowerCase()}`, value: done ? (l.complete && worstRating(l) === 0 ? "all on target" : `furthest: ${far.label.toLowerCase()}, ${far.value}`) : `${l.made} of ${l.moves} moves`, rating: l.complete ? atWorstClose(worstRating(l)) : 2, distance: done ? far.distance : Infinity, unit: "beats" };
  };
  return {
    complete,
    headline,
    focus,
    worst,
    unseen: [...new Set(gaps.flatMap((g) => g.unseen))],
    sections: legs.flatMap((l, i) => {
      const gap = gaps[i];
      return [legSection(l, i), ...(gap ? [{ title: "In between", complete: gap.ready, stats: gap.stats }] : [])];
    }),
    columns: legs.flatMap((l, i) => {
      const ready = gaps[i]?.stats[0];
      return [legCell(l, i), ...(ready ? [{ ...ready, key: `ready${i}` }] : [])];
    }),
  };
}

/* ---------------------------------------- a recipe from the player's own set -- */

/** FlowGraph's techniques, as transitionTechniques in packages/contracts/src/graph.ts has them. */
export const TECHNIQUES: Readonly<Record<string, string>> = {
  blend: "blend",
  "long-blend": "long blend",
  cut: "cut",
  "echo-out": "echo out",
  "filter-sweep": "filter sweep",
  "loop-build": "loop build",
  "acapella-over": "acapella over",
  "genre-flip": "genre flip",
  "reverb-tail": "reverb tail",
  backspin: "backspin",
  custom: "custom",
};
const MAX_BARS = 128; // transitionBarsSchema
const TEMPOS = [60, 200] as const; // what a lesson is playable at; FlowGraph itself takes 20 to 300

/** A move this short is a swap: it happens on a beat, however long the transition is. */
const SWAP_BEATS = 2;
const isSwap = (m: MoveSpec): boolean => m.to - m.from <= SWAP_BEATS;

/** The coarsest line a beat sits on, so a move keeps to the same kind of place: a phrase, a bar or a beat. */
const grain = (beat: number): number => [PHRASE_BEATS, BEATS_PER_BAR, 1].find((g) => divides(g, beat)) ?? 0.25;

/**
 * Where each beat of a lesson goes when it is made `bars` long.
 *
 * A fade's start and end move in proportion, to the nearest bar line. A swap
 * keeps its own length and moves to the nearest line of the kind it was on:
 * a bass swap on the first beat of a phrase stays on the first beat of one.
 * Everything between is spread evenly.
 *
 * Returns { map } or { problem }, in words the page can show.
 */
function planStretch(source: Transition, bars: number): { map: (beat: number) => number; problem?: undefined } | { problem: string; map?: undefined } {
  const beats = bars * BEATS_PER_BAR;
  const factor = beats / source.beats;
  const anchors = new Map([[0, 0], [source.beats, beats]]);
  for (const m of source.moves) {
    if (isSwap(m)) {
      const g = grain(m.mid);
      const to = Math.round((m.mid * factor) / g) * g;
      if ((m.mid > 0 && to <= 0) || (m.mid < source.beats && to >= beats)) {
        const line = g === PHRASE_BEATS ? "the first beat of a four-bar phrase" : "the first beat of a bar";
        return { problem: `the ${swapName(source, m)} has to land on ${line}, with part of the transition on each side of it, and there is no room for that` };
      }
      anchors.set(m.mid, to);
    } else {
      for (const b of [m.from, m.to]) if (!anchors.has(b)) anchors.set(b, Math.round((b * factor) / BEATS_PER_BAR) * BEATS_PER_BAR);
    }
  }
  const line = [...anchors].sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < line.length; i++) {
    if (line[i]![1] <= line[i - 1]![1]) return { problem: "some of its moves would have less than a bar, or would run into each other" };
  }
  const map = (beat: number): number => {
    const swap = source.moves.find((m) => isSwap(m) && beat >= m.from && beat <= m.to);
    if (swap) return (anchors.get(swap.mid) ?? swap.mid) + (beat - swap.mid);
    const own = anchors.get(beat);
    if (own !== undefined) return own;
    const i = line.findIndex(([b]) => b > beat);
    const [b0, t0] = line[i - 1]!;
    const [b1, t1] = line[i]!;
    return t0 + ((beat - b0) * (t1 - t0)) / (b1 - b0);
  };
  return { map };
}
const pairOf = (lesson: Transition, m: Move): PairSpec | null => lesson.pairs.find((p) => p.out === m.key || p.in === m.key) ?? null;
const swapName = (lesson: Transition, m: Move): string => (pairOf(lesson, m)?.label ?? m.label).toLowerCase();

/**
 * What a transition lesson uses that this page does not follow: buttons,
 * effects, the crossfader or a pulled record. Its own page listens to those,
 * scores them and makes their sound, so a recipe for one is played there.
 * Empty when the lesson is all channel faders, EQs and filters.
 */
export function ownPageNeeds(source: Transition): string[] {
  const out: string[] = [];
  const controls = (source.presses ?? []).map((p) => p.control.split(".")[1]);
  if (controls.includes("paddle") || source.laneKeys.includes("fx.depth")) out.push("the effects");
  if (controls.some((c) => c?.startsWith("loop"))) out.push("the loop buttons");
  if (controls.some((c) => c !== "paddle" && !c?.startsWith("loop"))) out.push("the deck's buttons");
  if (source.spins?.length) out.push("the record");
  if (source.cuts?.length || source.laneKeys.includes("crossfader")) out.push("the crossfader");
  return out;
}

/** Why a transition lesson's moves cannot be fitted to other lengths. Empty when they can: what a new transition needs. */
export function stretchProblems(source: Transition): string[] {
  const out: string[] = [];
  const timed = [...(source.presses ?? []), ...(source.cuts ?? []), ...(source.spins ?? [])];
  if (timed.length) out.push(`${listText(timed.map((t) => `"${t.key}"`))} cannot be moved to another bar yet`);
  for (const key of source.laneKeys) {
    if (isShared(key)) out.push(`"${key}" is not a channel fader, EQ or filter`);
  }
  for (const m of source.moves) if (!isSwap(m) && !(divides(BEATS_PER_BAR, m.from) && divides(BEATS_PER_BAR, m.to))) out.push(`the fade "${m.key}" does not start and end on bar lines`);
  if (source.steps.some((s) => !s.during && /\bbars?\b/i.test(s.text))) out.push("a setup step mentions bars, which would be wrong at another length");
  return out;
}

const subject = (m: Move) => {
  const [role, control] = halves(m.lane);
  return { control, the: `the ${ROLE_NAMES[role]} ${CONTROL_NAMES[control]}` };
};
/** A beat in words: "the start of bar 5", "halfway through bar 2". */
const beatText = (beat: number): string => {
  const bar = Math.floor(beat / BEATS_PER_BAR) + 1;
  const rest = beat % BEATS_PER_BAR;
  return rest === 0 ? `the start of bar ${bar}` : rest === 2 ? `halfway through bar ${bar}` : `beat ${Math.floor(rest) + 1} of bar ${bar}`;
};

/** A move's words at its new place. The lesson's own words name bars, so they only fit its own length. */
function moveWords(m: Move): { target: string; advice: MoveAdvice; coach: Partial<Record<AdviceKind, string>> } {
  const { control, the } = subject(m);
  const verb = verbFor(control);
  const goal = goalText(control, m.toValue);
  const rest = placeText(control, m.fromValue);
  if (isSwap(m)) {
    const bar = `bar ${Math.floor(m.mid / BEATS_PER_BAR) + 1}`;
    return {
      target: `on the first beat of ${bar}`,
      advice: { alreadyThere: `Leave ${the} ${rest} until ${bar}.`, notMoved: `At the start of ${bar}, ${verb} ${the} ${goal}.`, notFinished: `${capital(verb)} ${the} ${goal} at ${bar}, not just part of the way.` },
      coach: { late: `Move ${the} a touch sooner: right on the first beat of ${bar}.`, early: `Wait for the first beat of ${bar} before you move ${the}.`, slow: `Move ${the} in one go.`, quick: `Move ${the} in one go.` },
    };
  }
  const span = barsText(m.from, m.to);
  const start = m.from / BEATS_PER_BAR + 1;
  const end = `the end of bar ${m.to / BEATS_PER_BAR}`;
  const count = (m.to - m.from) / BEATS_PER_BAR;
  return {
    target: `half done at ${beatText(m.mid)}`,
    advice: {
      alreadyThere: `Start with ${the} ${rest}, and ${verb} it ${goal} over ${span}.`,
      notMoved: `Over ${span}, ${verb} ${the} ${goal}.`,
      notFinished: `${capital(verb)} ${the} ${goal} by ${end}.`,
    },
    coach: {
      late: `Start moving ${the} as bar ${start} begins.`,
      early: `Leave ${the} ${rest} until bar ${start}.`,
      slow: `Move ${the} a little faster: ${placeText(control, m.toValue)} by ${end}.`,
      quick: `Move ${the} more slowly, spread over ${count === 1 ? "the whole bar" : `all ${word(count)} bars`}.`,
    },
  };
}

/** The playing steps at a new length: moves that happen together make one step. */
function moveSteps(moves: readonly Move[]): TransitionStep[] {
  const groups: [Move, ...Move[]][] = [];
  for (const m of [...moves].sort((a, b) => a.from - b.from)) {
    const g = groups.find((x) => x[0].from === m.from && x[0].to === m.to);
    if (g) g.push(m);
    else groups.push([m]);
  }
  return groups.map((g) => {
    const [a] = g;
    const each = g.map((m) => `${verbFor(subject(m).control)} ${subject(m).the} ${goalText(subject(m).control, m.toValue)}`);
    const all = each.join(" while you ");
    const hands = g.length > 1 ? ", with both hands" : "";
    if (isSwap(a)) return { text: `Start of bar ${Math.floor(a.mid / BEATS_PER_BAR) + 1}${hands}: ${all}, in one go, on the first beat of the bar.`, during: [a.mid, a.mid] };
    return { text: `${capital(barsText(a.from, a.to))}${hands}: ${all}, slowly and evenly, to be there by the end of bar ${a.to / BEATS_PER_BAR}.`, during: [a.from, a.to] };
  });
}

/**
 * A transition lesson at another length. At its own length every number and
 * word is the lesson's own, so it scores exactly as the original does.
 *
 * Returns { lesson } or { problem }.
 */
export function stretchTransition(source: Transition, bars: number, extra: Partial<TransitionSpec> = {}): { lesson: Transition; problem?: undefined } | { problem: string; lesson?: undefined } {
  const plan = planStretch(source, bars);
  if (!plan.map) return { problem: plan.problem };
  const { map } = plan;
  const own = bars === source.bars;
  const lanes = Object.fromEntries(Object.entries(source.lanes).map(([k, keys]) => [k, keys.map(([b, v]): KeyPoint => [map(b), v])]));
  const factor = bars / source.bars;
  // A longer fade is allowed more room, but not twice as much for twice the length: the 32-bar lesson allows
  // half as much again as the 16-bar one. Never so much that a fade in the wrong bars would count.
  const moves = source.moves.map((m) => ({ ...m, from: map(m.from), to: map(m.to) }));
  const shortest = Math.min(...moves.filter((m) => !isSwap(m)).map((m) => m.to - m.from));
  const bands = { ...source.bands };
  const roomier = (b: number) => Math.round(b * Math.sqrt(factor) * 4) / 4;
  bands.ramp = [Math.min(roomier(bands.ramp[0]), shortest / 4), Math.min(roomier(bands.ramp[1]), shortest / 2)];
  const spec: TransitionSpec = { ...source, bars, lanes, moves, bands, ...extra };
  if (own) return { lesson: defineTransition(spec) };

  // Build once to know where each move starts and ends on its control, then give each its words.
  const built = defineTransition(spec);
  const builtAs = (key: string): Move => built.moves.find((m) => m.key === key)!;
  const wordsFor = (m: { key: string }) => moveWords(builtAs(m.key));
  const advice: Record<string, Partial<Record<AdviceKind, string>>> = {};
  for (const m of built.moves) advice[m.key] = wordsFor(m).coach;
  const pairs = built.pairs.map((p) => {
    const bar = `bar ${Math.floor(builtAs(p.out).mid / BEATS_PER_BAR) + 1}`;
    const name = p.label.toLowerCase();
    advice[p.key] = { ...source.advice[p.key], late: `Make the ${name} a touch sooner: right on the first beat of ${bar}.`, early: `Wait for the first beat of ${bar} before the ${name}.` };
    return { ...p, target: `on the first beat of ${bar}` };
  });
  return {
    lesson: defineTransition({
      ...spec,
      moves: moves.map((m) => ({ ...m, target: wordsFor(m).target, advice: wordsFor(m).advice })),
      pairs,
      advice,
      steps: [...source.steps.filter((s) => !s.during), ...moveSteps(built.moves)],
      nextStep: "Every move was close to the recipe. Now play it on the two tracks themselves.",
    }),
  };
}

/** "1 min 2 s" for a number of bars at a tempo. */
export function durationText(bars: number, bpm: number): string {
  const s = Math.round((bars * BEATS_PER_BAR * 60) / bpm);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}`;
}

/** A recipe from the page's address: "technique=blend&bars=32&bpm=124". Numbers that are not numbers stay as they are, to be refused by name. */
export function recipeFromAddress(query: string): Recipe {
  const q = new URLSearchParams(query);
  const number = (k: string) => (!q.get(k) ? null : Number.isNaN(Number(q.get(k))) ? q.get(k) : Number(q.get(k)));
  const recipe: Recipe = { technique: q.get("technique"), bars: number("bars"), bpm: number("bpm") };
  for (const k of ["from", "to"]) if (q.get(k)) recipe[k] = q.get(k);
  return recipe;
}
export function recipeToAddress(recipe: Recipe): string {
  const q = new URLSearchParams();
  for (const k of ["technique", "bars", "bpm", "from", "to"]) if (recipe[k] !== null && recipe[k] !== undefined) q.set(k, String(recipe[k]));
  return q.toString();
}

/**
 * Make a lesson from a recipe: { technique, bars, bpm, from?, to? }, where
 * technique and bars are as FlowGraph's transitionSchema has them. FlowGraph
 * keeps no tempo with a transition (it belongs to the tracks), so bpm is
 * added to it.
 *
 * `shortest` names the techniques that stop being themselves below a length
 * their moves would still fit. A lesson that needs its own page comes back as
 * `elsewhere`, with a problem instead of the note when the recipe's length is
 * not the lesson's: those are not made longer or shorter yet.
 */
export function lessonFromRecipe(recipe: Recipe, transitions: readonly Transition[], shortest: ShortestBars = {}): RecipeLesson {
  const { technique, bars, bpm } = recipe;
  const have = [...new Set(transitions.map((t) => t.technique))];
  const haveText = `There are lessons for the ${listText(have.map((t) => TECHNIQUES[t] ?? t))}.`;
  if (!technique) return { problem: `The recipe does not name a technique. ${haveText}` };
  const name = typeof technique === "string" && Object.hasOwn(TECHNIQUES, technique) ? TECHNIQUES[technique] : null;
  if (typeof technique !== "string" || !name) return { problem: `"${String(technique)}" is not one of FlowGraph's techniques. ${haveText}` };
  if (technique === "custom") return { problem: `This transition is marked custom: what to do is in its notes, not in its technique, so there is nothing to make a lesson from. ${haveText}` };
  const fits = transitions.filter((t) => t.technique === technique);
  if (!fits.length) return { problem: `There is no lesson for the ${name} yet. ${haveText}` };
  if (bars === null || bars === undefined) return { problem: "This transition has no length yet. Decide how many bars it is, and the lesson can be made." };
  if (typeof bars !== "number" || !Number.isInteger(bars) || bars < 1 || bars > MAX_BARS) return { problem: `The length has to be a whole number of bars from 1 to ${MAX_BARS}, not ${JSON.stringify(bars)}.` };
  if (bpm === null || bpm === undefined) return { problem: "The recipe has no tempo. FlowGraph keeps the tempo with the tracks, not with the transition, so add it as \"bpm\"." };
  if (typeof bpm !== "number" || !Number.isFinite(bpm)) return { problem: `The tempo has to be a number, not ${JSON.stringify(bpm)}.` };
  if (bpm < TEMPOS[0] || bpm > TEMPOS[1]) return { problem: `${bpm} beats a minute is outside ${TEMPOS[0]} to ${TEMPOS[1]}. Check whether the track was counted at half or double its speed.` };

  // With more than one lesson for a technique, the one nearest in length.
  const source = fits.reduce((a, b) => (Math.abs(b.bars - bars) < Math.abs(a.bars - bars) ? b : a));
  const needs = ownPageNeeds(source);
  if (needs.length) {
    const elsewhere = { id: source.id, bpm };
    const why = `It uses ${listText(needs)}, so it is played on the transition lessons page`;
    if (bars === source.bars) return { elsewhere, note: `${withA(name)} in ${plural(bars, "bar")} at ${bpm} is ${durationText(bars, bpm)}. ${why}.` };
    return { elsewhere, problem: `The ${name} can only be practised at its lesson's own ${plural(source.bars, "bar")} so far, not ${bars}. ${why}.` };
  }
  const cannot = stretchProblems(source);
  if (cannot.length) return { problem: `There is a ${name} lesson, but its moves cannot be fitted to a recipe yet: ${cannot.join("; ")}.` };
  const why = (n: number): string | null => {
    if (n % 4) return "it is not a whole number of four-bar phrases, so the old track would go out in the middle of one";
    const least = shortest[technique];
    if (least && n < least.bars) return least.why;
    return planStretch(source, n).problem ?? null;
  };
  const wrong = why(bars);
  if (wrong) {
    const find = (step: number): number | null => {
      for (let n = bars + step; n >= 1 && n <= MAX_BARS; n += step) if (!why(n)) return n;
      return null;
    };
    const near = [find(-1), find(1)].filter((n) => n !== null);
    return { problem: `${withA(name)} in ${plural(bars, "bar")} does not work as music: ${wrong}. Try ${near.join(" or ")} bars.` };
  }

  const swap = source.moves.find(isSwap);
  const factor = bars / source.bars;
  const length = durationText(bars, bpm);
  const tracks = recipe.from && recipe.to ? `${String(recipe.from)} into ${String(recipe.to)}. ` : "";
  const made = stretchTransition(source, bars, {
    id: `${technique}-${bars}`,
    title: `From your set — ${source.name}`,
    ...(factor === 1 ? {} : { blurb: `The ${source.name.toLowerCase()} recipe, made ${bars} bars long instead of the lesson's ${source.bars}. The fades are ${factor > 1 ? "longer" : "shorter"} to match${swap ? `, and the ${swapName(source, swap)} is still made in one go, on the first beat of a phrase` : ""}.` }),
  });
  if (!made.lesson) return { problem: `${withA(name)} in ${plural(bars, "bar")} does not work: ${made.problem}.` };
  const slow = bars > 64 ? " That is a long time to hold two tracks together, so check that both really have that much to play." : "";
  return { lesson: made.lesson, bpm, note: `${tracks}${plural(bars, "bar")} at ${bpm} beats a minute is ${length}.${slow}` };
}
