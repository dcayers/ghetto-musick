/**
 * The maths of a scratch lesson, with no browser or audio in it.
 *
 * Ported from the spike in docs/spikes/midi-probe (scratch-engine.js), where
 * every band and threshold below was settled. `spike-parity.test.ts` holds
 * the two to the same scorecard, so nothing here may be retuned on its own.
 *
 * Units: the Rane One platter reports 3,600 ticks per turn, so one tick is a
 * tenth of a degree. A record at 33⅓ rpm turns 200 degrees a second, which is
 * the speed at which a sample plays at its normal pitch.
 */

export const TICKS_PER_DEGREE = 10;
export const DEGREES_PER_SECOND_AT_33 = 200;

/**
 * The mixer's contour knob decides where along the crossfader a deck's sound
 * starts, and MIDI does not report it. Until the player shows the page, it
 * guesses this far in from the end where the deck is silent. The page's own
 * sound uses the same point, so the guess is right for anyone listening to
 * the page.
 */
export const GUESS_CUT_IN = 0.05;

/* ------------------------------------------------------------------ types -- */

/**
 * What a lesson may point at. A lesson names roles, never a deck's own MIDI
 * messages or picture parts; the deck profile resolves each role to the
 * control that plays it on the deck being used.
 */
export type LessonRole = "platter" | "crossfader" | "channelFader" | "bassEq" | "midEq" | "highEq" | "filter" | "fxDepth";

/**
 * Where a control should be: 0 to 1 along its scale, "faderRest" for just
 * inside the point where this deck's sound starts, or "faderShut" for the end
 * where it is silent.
 */
export type TargetPlace = number | "faderRest" | "faderShut";

export interface StepTarget {
  role: LessonRole;
  at: TargetPlace;
  within?: number;
  hint: string;
}

export interface LessonStep {
  text: string;
  targets?: readonly StepTarget[];
}

export type FaderStyle = "cuts" | "taps" | "clicks" | "rounds" | "bursts";

export interface FaderLaneSpec {
  cycle: number;
  open: readonly (readonly [number, number])[];
  rest?: "open" | "shut";
  style?: FaderStyle;
  label?: string;
  /** For "bursts": the fewest and the most taps the lesson asks for in one. */
  count?: readonly [fewest: number, most: number];
}

export interface FaderLane {
  cycle: number;
  open: readonly (readonly [number, number])[];
  rest?: "open" | "shut";
  style: FaderStyle;
  label: string;
  count?: readonly [fewest: number, most: number];
}

export interface RecordCurve {
  cycle: number;
  keys: readonly (readonly [number, number])[];
  /** Names the number that counts strokes played in parts ("Tears"). */
  label?: string;
}

export interface LessonSpec {
  id: string;
  number: number;
  name: string;
  title: string;
  blurb: string;
  steps: readonly (string | LessonStep)[];
  highlight: readonly LessonRole[];
  demoText: string;
  takeText: string;
  strokeDegrees: number;
  beats: number;
  record: RecordCurve;
  fader: FaderLaneSpec | null;
}

export type TurnKind = "low" | "high";

export interface ExpectedTurn {
  kind: TurnKind;
  beat: number;
}

/** What the example's fader lane asks of one kind of stroke. */
export interface StrokeExpectation {
  heard: boolean;
  shutAtEnd: boolean;
  cutBeats: number | null;
  reopenBeats: number | null;
  clicks: number;
  clickPlace: number | null;
  openAtTurn: boolean;
  /** With more than one click in the stroke: where each falls, 0 to 1 through it. */
  clickPlaces?: readonly number[];
}

/** A break in the record's movement part of the way through a stroke: where it falls in the stroke's time and in its travel, 0 to 1. */
export interface StrokeBreak {
  at: number;
  share: number;
}

/** The breaks the lesson asks for in each kind of stroke, keyed as `StrokeExpect` is. */
export type StrokeParts = Partial<Record<TurnKind, readonly StrokeBreak[]>>;

/** Keyed by the turn that ends the stroke: "high" ends a push, "low" ends a pull. */
export type StrokeExpect = Partial<Record<TurnKind, StrokeExpectation>>;

export interface FaderTargets {
  cutBeats: number | null;
  reopenBeats: number | null;
}

export interface FaderTap {
  at: number;
  length: number;
}

interface LessonCore extends Omit<LessonSpec, "steps" | "fader"> {
  steps: readonly LessonStep[];
  /** Degrees from where the record started. */
  position(beat: number): number;
  /** Degrees per beat. */
  velocity(beat: number): number;
  /** Whether the example has the crossfader open at this beat. */
  faderOpen(beat: number): boolean;
  /** Where the record should change direction: "low" starts a forward stroke, "high" starts the pull back. */
  turnarounds(): ExpectedTurn[];
  /** Set when the example stops on its way through a stroke, as a tear does. */
  strokeParts?: StrokeParts;
}

/** A lesson with the fader open the whole time. */
export interface PlainLesson extends LessonCore {
  fader: null;
  strokeExpect?: undefined;
  faderTargets?: undefined;
  faderTaps?: undefined;
}

/** A lesson with a fader lane, and what that lane asks of each stroke. */
export interface FaderLesson extends LessonCore {
  fader: FaderLane;
  strokeExpect: StrokeExpect;
  faderTargets: FaderTargets;
  faderTaps: readonly FaderTap[];
}

/** Checking `lesson.fader` tells the two apart. */
export type Lesson = PlainLesson | FaderLesson;

export interface PlatterSample {
  beat: number;
  deg: number;
}

export interface FaderSample {
  beat: number;
  value: number;
}

export interface FaderCal {
  closedEnd: 0 | 1;
  cutIn: number;
  guess?: boolean;
  at?: string;
}

export interface Turnaround {
  kind: TurnKind;
  deg: number;
  beat: number;
  edge: boolean;
}

export interface FaderChange {
  beat: number;
  open: boolean;
}

export interface FaderTimeline {
  changes: FaderChange[];
  openAt(beat: number): boolean;
  /** Whether the fader is `want` (open or shut) at any moment between two beats. */
  somewhere(from: number, to: number, want: boolean): boolean;
}

interface CutsScore {
  expected: number;
  strokes: number;
  right: number;
  silentWrong: number;
  heardWrong: number;
  notShut: number;
  stayedShut: number;
  cutMs: number | null;
  idealCutMs: number | null;
  reopenMs: number | null;
  idealReopenMs: number | null;
}

interface TapsScore {
  expected: number;
  right: number;
  extra: number;
  tapMs: number | null;
  tapLengthMs: number | null;
  idealTapLengthMs: number;
  openShare: number;
  idealOpenShare: number;
}

interface ClicksScore {
  expected: number;
  strokes: number;
  right: number;
  noClick: number;
  extraClicks: number;
  turnsOpen: number;
  clickPlace: number | null;
  idealClickPlace: number;
  // Only where the lesson asks for more than one click in a stroke.
  clicksWanted?: number;
  oneFewer?: number;
  clickGapOff?: number | null;
  clickGapMs?: number | null;
  idealClickGapMs?: number | null;
}

interface RoundsScore extends ClicksScore {
  gapped: number;
  longestRun: number;
  pushesShort: number;
  pullsShort: number;
  topRestMs: number;
  joinRestMs: number;
  turnRestMs: number | null;
}

interface BurstsScore {
  expected: number;
  strokes: number;
  right: number;
  fewest: number;
  most: number;
  tooFew: number;
  tooMany: number;
  spread: number;
  ranTogether: number;
  tapsEach: number | null;
  burstMs: number | null;
  idealBurstMs: number;
  /** Everything that reached the page, in a cluster or not, to check the deck by rather than the hand. */
  seen: { taps: number; closestMs: number | null; reportsPerTap: number | null };
}

/** How strokes played in parts went, judged on the record alone. */
export interface PartsResult {
  label: string;
  expected: number;
  right: number;
  whole: number;
  tooMany: number;
  shallow: number;
  extra: number;
  apartDegrees: number | null;
  firstShare: number | null;
  breakPlace: number | null;
  idealBreakPlace: number;
  breaks: { beat: number; deg: number }[];
}

interface FaderResultHead<S extends FaderStyle> {
  style: S;
  label: string;
  cal: FaderCal;
  moved: boolean;
}

export type CutsFaderResult = FaderResultHead<"cuts"> & CutsScore;
export type TapsFaderResult = FaderResultHead<"taps"> & TapsScore;
export type ClicksFaderResult = FaderResultHead<"clicks"> & ClicksScore;
export type RoundsFaderResult = FaderResultHead<"rounds"> & RoundsScore;
export type BurstsFaderResult = FaderResultHead<"bursts"> & BurstsScore;

/** A chirp result saved before there were other fader lessons: `chirps` and no style. */
export interface LegacyChirpResult {
  style?: undefined;
  label?: undefined;
  cal: FaderCal;
  moved: boolean;
  expected: number;
  strokes: number;
  heard: number;
  shut: number;
  chirps: number;
  stayedShut?: number;
  cutMs: number | null;
  idealCutMs: number | null;
  reopenMs: number | null;
  idealReopenMs: number | null;
}

export type FaderResult = CutsFaderResult | TapsFaderResult | ClicksFaderResult | RoundsFaderResult | BurstsFaderResult | LegacyChirpResult;

export interface ScoreResult {
  bpm: number;
  expected: number;
  matched: number;
  made: Turnaround[];
  offsets: number[];
  meanOffsetMs: number | null;
  spreadMs: number | null;
  startOffsetMs: number | null;
  endOffsetMs: number | null;
  playedBpm: number | null;
  meanStrokeDegrees: number | null;
  targetStrokeDegrees: number;
  meanReturnDegrees: number | null;
  midPushOffsetMs: number | null;
  pulledBackFirst: boolean;
  /** Set when a stroke does not last the baby scratch's half beat. */
  strokeBeats?: number;
  fader?: FaderResult;
  parts?: PartsResult;
}

export type Rating = 0 | 1 | 2;

export type StatKey =
  | "landed"
  | "timing"
  | "evenness"
  | "tempo"
  | "stroke"
  | "return"
  | "strokesRight"
  | "cut"
  | "reopen"
  | "taps"
  | "tapTiming"
  | "tapLength"
  | "flares"
  | "clickGap"
  | "clickPlace"
  | "turnsOpen"
  | "rounds"
  | "run"
  | "turnRest"
  | "bursts"
  | "tapsEach"
  | "burstLength"
  | "torn"
  | "partSizes"
  | "breakPlace";

export interface Stat {
  key: StatKey;
  label: string;
  value: string;
  target: string;
  /** How far the number is from its target, in its own unit, so two takes can be compared. */
  distance: number;
  unit: "" | "ms" | "%" | "°";
  rating: Rating;
}

export interface Summary {
  complete: boolean;
  headline: string;
  focus: string;
  stats: Stat[];
  /** What to know about how the numbers were heard, where it matters. */
  note?: string;
}

/* ----------------------------------------------------------------- lesson -- */

const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

/**
 * Turn the platter's 7-bit tick counter into a running position in ticks.
 * The counter wraps at 128, so each new value is read as a step of -64..63
 * from the last one.
 */
export function createTickCounter(): { push(value: number): number; readonly position: number } {
  let last: number | null = null;
  let position = 0;
  return {
    push(value: number) {
      if (last !== null) position += ((((value - last + 64) % 128) + 128) % 128) - 64;
      last = value;
      return position;
    },
    get position() {
      return position;
    },
  };
}

/**
 * Build a lesson from plain data.
 *
 * spec.record says where the record is over one repeating cycle:
 * `{ cycle, keys: [[beat, place], ...] }`, where place is a fraction of
 * `strokeDegrees` (0 is where the record started, 1 is a full stroke
 * forward). Between keys the record eases in and out like a hand does, so a
 * push from 0 to 1 and back over one beat is exactly half a cosine each way.
 *
 * spec.fader says when the crossfader is open over one repeating cycle:
 * `{ cycle, open: [[from, to], ...], rest, style, label }`, or null for open
 * the whole time. rest is "open" (the default) or "shut": where the fader
 * sits before the first click. style says how the fader is scored:
 *   "cuts"    shut at the end of a stroke, or for a whole stroke (chirp, forwards)
 *   "taps"    short openings on the beat grid from a shut fader (transformer)
 *   "clicks"  short shuts in the middle of each stroke from an open fader (flare); the lane
 *             says how many, and two or more are also scored for the space between them
 *   "rounds"  the same clicks, but the unit is a push and its pull together, joined to
 *             the next without the record stopping (orbit)
 *   "bursts"  a quick cluster of openings in each stroke, from a shut fader (crab);
 *             fader.count is the [fewest, most] taps the lesson asks for in one
 * label names the main fader number ("Chirps", "Forwards").
 *
 * A stroke whose keys stop on the way (two keys at the same place, or a key
 * between two moves the same way) is a stroke in parts, as in a tear.
 * record.label names the number that counts them.
 *
 * Everything else in spec (name, steps, which controls to highlight) is
 * carried through for the page; a step given as plain text becomes
 * `{ text }`. Position is in degrees from where the record started; time is
 * in beats from the first click after the count-in.
 */
export function defineLesson(spec: LessonSpec): Lesson {
  const { fader: laneSpec, steps, ...rest } = spec;
  const { beats, strokeDegrees, record } = spec;
  // A new lane rather than defaults written onto the caller's object.
  const fader: FaderLane | null = laneSpec ? { ...laneSpec, style: laneSpec.style ?? "cuts", label: laneSpec.label ?? "Chirps" } : null;
  const keys = record.keys;
  const wrap = (beat: number, cycle: number) => beat - Math.floor(beat / cycle) * cycle;
  const segment = (beat: number) => {
    const u = wrap(beat, record.cycle);
    let i = 0;
    while (i < keys.length - 2 && u >= keys[i + 1]![0]) i++;
    const [t0, a] = keys[i]!;
    const [t1, b] = keys[i + 1]!;
    return { a, b, d: t1 - t0, s: (u - t0) / (t1 - t0) };
  };
  const faderOpen = (beat: number): boolean => {
    if (!fader) return true;
    if (beat < 0) return fader.rest !== "shut";
    const u = wrap(beat, fader.cycle);
    return fader.open.some(([from, to]) => u >= from && u < to);
  };

  // Direction changes within one cycle: a key where the record starts moving the other way.
  const slopes = keys.slice(0, -1).map((k, i) => Math.sign(keys[i + 1]![1] - k[1]));
  const cycleTurns: { kind: TurnKind; at: number }[] = [];
  slopes.forEach((after, i) => {
    if (!after) return;
    let j = i - 1;
    let before = 0;
    for (let n = 0; n < slopes.length && !before; n++, j--) before = slopes[(j + slopes.length) % slopes.length]!;
    if (before !== after) cycleTurns.push({ kind: after > 0 ? "low" : "high", at: keys[i]![0] });
  });

  const core: LessonCore = {
    ...rest,
    steps: steps.map((step) => (typeof step === "string" ? { text: step } : step)),
    position(beat) {
      if (beat < 0) return 0;
      const { a, b, s } = segment(beat);
      return strokeDegrees * (a + ((b - a) * (1 - Math.cos(Math.PI * s))) / 2);
    },
    velocity(beat) {
      if (beat < 0) return 0;
      const { a, b, d, s } = segment(beat);
      return (strokeDegrees * (b - a) * Math.PI * Math.sin(Math.PI * s)) / (2 * d);
    },
    faderOpen,
    turnarounds() {
      const out: ExpectedTurn[] = [];
      for (let c = 0; c * record.cycle < beats; c++) {
        for (const t of cycleTurns) out.push({ kind: t.kind, beat: c * record.cycle + t.at });
      }
      return out;
    },
  };

  const strokeParts = partsPlan(keys, slopes, cycleTurns, record.cycle);
  const parts = strokeParts ? { strokeParts } : {};
  if (!fader) return { ...core, fader: null, ...parts };
  return { ...core, fader, ...faderPlan(core, fader), ...parts };
}

/**
 * The breaks the example's record makes on its way through a stroke, for
 * each kind of stroke ("high" ends a push, "low" ends a pull). Null when
 * every stroke is one smooth move, so those lessons carry nothing.
 */
function partsPlan(keys: RecordCurve["keys"], slopes: readonly number[], cycleTurns: readonly { kind: TurnKind; at: number }[], cycle: number): StrokeParts | null {
  const plan: StrokeParts = {};
  const last = keys.length - 1;
  cycleTurns.forEach((turn, n) => {
    const next = cycleTurns[n + 1] ?? cycleTurns[0]!;
    const from = keys.findIndex(([beat]) => beat === turn.at);
    const until = next.at > turn.at ? next.at : next.at + cycle;
    // Walk the stroke's segments; a break is wherever one move ends and another the same way begins.
    const breaks: { at: number; place: number }[] = [];
    const start = keys[from]![1];
    let end = start;
    let movedUntil: number | null = null;
    let i = from;
    for (let lap = 0; keys[i]![0] + lap < until; ) {
      if (slopes[i]) {
        if (movedUntil !== null) breaks.push({ at: (movedUntil + keys[i]![0] + lap) / 2, place: keys[i]![1] });
        movedUntil = keys[i + 1]![0] + lap;
        end = keys[i + 1]![1];
      }
      i++;
      if (i === last) {
        i = 0;
        lap += cycle;
      }
    }
    plan[next.kind] = breaks.map((b) => ({ at: (b.at - turn.at) / (until - turn.at), share: (b.place - start) / (end - start) }));
  });
  return Object.values(plan).some((breaks) => breaks.length > 0) ? plan : null;
}

/**
 * What the example's fader lane asks of each stroke, worked out once from
 * the lane so the scoring needs no per-lesson code. Measured over the second
 * cycle, clear of the start. Times are in beats from the turn that ends the
 * stroke ("high" ends a push, "low" ends a pull).
 */
function faderPlan(lesson: LessonCore, fader: FaderLane): Pick<FaderLesson, "strokeExpect" | "faderTargets" | "faderTaps"> {
  const { faderOpen } = lesson;
  const cycle = lesson.record.cycle;
  const step = 0.001;
  const turns = lesson.turnarounds();
  const strokeExpect: StrokeExpect = {};
  for (let i = 1; i < turns.length; i++) {
    const a = turns[i - 1]!.beat;
    const b = turns[i]!.beat;
    const kind = turns[i]!.kind;
    if (b <= cycle || b > 2 * cycle || strokeExpect[kind]) continue;
    const next = turns[i + 1]?.beat ?? b + (b - a);
    const heard = faderOpen((a + b) / 2);
    const shutAtEnd = !faderOpen(b - step);
    let cutBeats: number | null = null;
    if (heard && shutAtEnd) {
      let back = b - step;
      while (!faderOpen(back - step) && back > a) back -= step;
      cutBeats = back - b;
    }
    let reopenBeats: number | null = null;
    if (shutAtEnd && faderOpen((b + next) / 2)) {
      let ahead = b - step;
      while (!faderOpen(ahead) && ahead < next) ahead += step;
      reopenBeats = Math.abs(ahead - b) < step ? 0 : ahead - b;
    }
    // Short shuts wholly inside the stroke: a flare's clicks.
    const clicks: number[] = [];
    let inGap: number | null = null;
    for (let t = a + step; t < b - step; t += step) {
      const open = faderOpen(t);
      if (!open && inGap === null && faderOpen(a + step)) inGap = t;
      if (open && inGap !== null) {
        clicks.push((inGap + t) / 2);
        inGap = null;
      }
    }
    strokeExpect[kind] = {
      heard,
      shutAtEnd,
      cutBeats,
      reopenBeats,
      clicks: clicks.length,
      clickPlace: clicks.length ? mean(clicks.map((c) => (c - a) / (b - a))) : null,
      openAtTurn: faderOpen(b),
      // With more than one click in a stroke, the space between them matters too.
      ...((fader.style === "clicks" || fader.style === "rounds") && clicks.length > 1 ? { clickPlaces: clicks.map((c) => (c - a) / (b - a)) } : {}),
    };
  }
  const all = Object.values(strokeExpect);
  const cuts = all.map((e) => e.cutBeats).filter((x): x is number => x !== null);
  const opens = all.map((e) => e.reopenBeats).filter((x): x is number => x !== null);
  // A transformer's taps: every opening of the lane, with how long it stays open.
  const taps: FaderTap[] = [];
  for (let c = 0; c * fader.cycle < lesson.beats; c++) {
    for (const [from, to] of fader.open) {
      if (from === 0 && fader.open.some(([, t]) => t >= fader.cycle)) continue; // a stretch that runs on from the cycle before
      const at = c * fader.cycle + from;
      if (at < lesson.beats) taps.push({ at, length: to - from });
    }
  }
  return {
    strokeExpect,
    faderTargets: { cutBeats: cuts.length ? mean(cuts) : null, reopenBeats: opens.length ? mean(opens) : null },
    faderTaps: taps,
  };
}

/* ------------------------------------------------------- reading the take -- */

/**
 * Find where a recorded movement changes direction.
 *
 * samples: [{ beat, deg }] in time order. A reversal only counts once the
 * record has come back by `hysteresis` degrees, which ignores a wobbling hand.
 * A hand often rests a moment at the end of a stroke, so each turnaround is
 * timed at the middle of the stretch spent within `plateau` degrees of the
 * extreme. That times a smooth curve and a paused one the same way.
 * Turnarounds marked `edge` have a position but no trustworthy time.
 */
export function findTurnarounds(samples: readonly PlatterSample[], { hysteresis = 8, plateau = 2 }: { hysteresis?: number; plateau?: number } = {}): Turnaround[] {
  const found: Turnaround[] = [];
  if (!samples.length) return found;
  let direction = 0;
  let hi = 0;
  let lo = 0;
  const emit = (kind: TurnKind, index: number) => {
    const level = samples[index]!.deg;
    let left = index;
    let right = index;
    while (left > 0 && Math.abs(samples[left - 1]!.deg - level) <= plateau) left--;
    while (right < samples.length - 1 && Math.abs(samples[right + 1]!.deg - level) <= plateau) right++;
    // At the very start or end of the recording the resting stretch is cut
    // short, so its middle says nothing about timing.
    const edge = left === 0 || right === samples.length - 1;
    found.push({ kind, deg: level, beat: (samples[left]!.beat + samples[right]!.beat) / 2, edge });
  };
  for (let i = 1; i < samples.length; i++) {
    const d = samples[i]!.deg;
    if (d > samples[hi]!.deg) hi = i;
    if (d < samples[lo]!.deg) lo = i;
    if (direction <= 0 && d > samples[lo]!.deg + hysteresis) {
      emit("low", lo);
      direction = 1;
      hi = i;
    } else if (direction >= 0 && d < samples[hi]!.deg - hysteresis) {
      emit("high", hi);
      direction = -1;
      lo = i;
    }
  }
  return found;
}

/**
 * The crossfader as open or shut over a take.
 *
 * samples: [{ beat, value }] in time order, value 0..1 from left to right.
 * cal: { closedEnd, cutIn }: the end (0 or 1) where this deck is silent, and
 * how far in from that end its sound starts, as a fraction of the travel.
 * The mixer's contour knob sets that point and MIDI does not report it, so
 * it comes from the player or from a guess.
 */
export function isFaderOpen(value: number, cal: FaderCal): boolean {
  return cal.closedEnd === 1 ? value <= 1 - cal.cutIn : value >= cal.cutIn;
}

export function faderTimeline(samples: readonly FaderSample[], cal: FaderCal): FaderTimeline {
  const changes: FaderChange[] = [];
  const first = samples[0];
  let open = first ? isFaderOpen(first.value, cal) : true;
  const initial = open;
  for (const s of samples) {
    const now = isFaderOpen(s.value, cal);
    if (now !== open) changes.push({ beat: s.beat, open: now });
    open = now;
  }
  const openAt = (beat: number) => {
    let state = initial;
    for (const c of changes) {
      if (c.beat > beat) break;
      state = c.open;
    }
    return state;
  };
  const somewhere = (from: number, to: number, want: boolean) => openAt(from) === want || changes.some((c) => c.beat > from && c.beat <= to && c.open === want);
  return { changes, openAt, somewhere };
}

interface Stroke {
  a: number;
  b: number;
  kind: TurnKind;
  next: number | null;
}

/**
 * The player's strokes, from one direction change to the next. The last pull
 * of a take has no change after it, so it ends where the record comes to
 * rest.
 */
function strokesOf(samples: readonly PlatterSample[], made: readonly Turnaround[], lesson: LessonCore): Stroke[] {
  const ends: { beat: number; kind: TurnKind }[] = made.map((t) => ({ beat: t.beat, kind: t.kind }));
  const last = made[made.length - 1];
  if (last?.kind === "high") {
    const after = samples.filter((s) => s.beat > last.beat);
    if (after.length) {
      let lo = 0;
      for (let i = 1; i < after.length; i++) if (after[i]!.deg < after[lo]!.deg) lo = i;
      if (last.deg - after[lo]!.deg >= 8) {
        let left = lo;
        while (left > 0 && Math.abs(after[left - 1]!.deg - after[lo]!.deg) <= 2) left--;
        if (after[left]!.beat <= lesson.beats + 0.3) ends.push({ beat: after[left]!.beat, kind: "low" });
      }
    }
  }
  const strokes: Stroke[] = [];
  for (let i = 1; i < ends.length; i++) strokes.push({ a: ends[i - 1]!.beat, b: ends[i]!.beat, kind: ends[i]!.kind, next: ends[i + 1]?.beat ?? null });
  return strokes;
}

/**
 * Cuts (chirp, forwards): judged against the player's own strokes, not the
 * clicks. Each stroke is right when it is heard or silent as the lesson asks,
 * and shut by the time the record turns if the lesson shuts it there,
 * whenever the hand turned it.
 */
function scoreCuts(strokes: readonly Stroke[], timeline: FaderTimeline, lesson: FaderLesson, beatMs: number): CutsScore {
  const judged = strokes.map((st) => {
    const { a, b, next } = st;
    const want = lesson.strokeExpect[st.kind]!;
    const heard = timeline.somewhere(a + 0.2 * (b - a), b - 0.2 * (b - a), true);
    const shut = timeline.somewhere(b - 0.15, b + 0.08, false);
    const right = heard === want.heard && (!want.shutAtEnd || shut);
    const cut = [...timeline.changes].reverse().find((c) => !c.open && c.beat > a && c.beat <= b + 0.08);
    const until = next === null ? b + 0.5 : b + 0.5 * (next - b);
    const reopen = timeline.changes.find((c) => c.open && c.beat > (cut ? cut.beat : b - 0.15) && c.beat <= until);
    return {
      right,
      silentWrong: want.heard && !heard,
      heardWrong: !want.heard && heard,
      notShut: want.shutAtEnd && !shut,
      cutMs: right && want.cutBeats !== null && cut ? (cut.beat - b) * beatMs : null,
      idealCutMs: want.cutBeats === null ? null : want.cutBeats * beatMs,
      reopenMs: right && want.reopenBeats !== null && next !== null && reopen ? (reopen.beat - b) * beatMs : null,
      idealReopenMs: want.reopenBeats === null ? null : want.reopenBeats * beatMs,
      stayedShut: right && want.reopenBeats !== null && next !== null && !reopen,
    };
  });
  const cut = judged.filter((s) => s.cutMs !== null);
  const reopen = judged.filter((s) => s.reopenMs !== null);
  const count = (key: "right" | "silentWrong" | "heardWrong" | "notShut" | "stayedShut") => judged.filter((s) => s[key]).length;
  return {
    expected: lesson.turnarounds().length,
    strokes: judged.length,
    right: count("right"),
    silentWrong: count("silentWrong"),
    heardWrong: count("heardWrong"),
    notShut: count("notShut"),
    stayedShut: count("stayedShut"),
    cutMs: cut.length ? mean(cut.map((s) => s.cutMs ?? 0)) : null,
    idealCutMs: cut.length ? mean(cut.map((s) => s.idealCutMs ?? 0)) : lesson.faderTargets.cutBeats === null ? null : lesson.faderTargets.cutBeats * beatMs,
    reopenMs: reopen.length ? mean(reopen.map((s) => s.reopenMs ?? 0)) : null,
    idealReopenMs: reopen.length ? mean(reopen.map((s) => s.idealReopenMs ?? 0)) : lesson.faderTargets.reopenBeats === null ? null : lesson.faderTargets.reopenBeats * beatMs,
  };
}

/** Stretches where the fader was shut: [{ from, to }], to the end of the take if it stayed shut. */
function shutStretches(timeline: FaderTimeline, end: number): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  let from: number | null = timeline.openAt(-Infinity) ? null : -Infinity;
  for (const c of timeline.changes) {
    if (!c.open && from === null) from = c.beat;
    if (c.open && from !== null) {
      out.push({ from, to: c.beat });
      from = null;
    }
  }
  if (from !== null) out.push({ from, to: end });
  return out;
}

/** Stretches where the fader was open: the other half of `shutStretches`. */
function openStretches(timeline: FaderTimeline, end: number): { at: number; to: number }[] {
  const openings: { at: number; to: number }[] = [];
  let openFrom: number | null = timeline.openAt(-Infinity) ? -Infinity : null;
  for (const c of timeline.changes) {
    if (c.open && openFrom === null) openFrom = c.beat;
    if (!c.open && openFrom !== null) {
      openings.push({ at: openFrom, to: c.beat });
      openFrom = null;
    }
  }
  if (openFrom !== null) openings.push({ at: openFrom, to: end });
  return openings;
}

/**
 * Taps (transformer): the fader rests shut and is tapped open on a beat
 * grid. Each of the lesson's taps is paired with the nearest opening the
 * player made, up to a quarter beat away; these are judged against the
 * clicks, since the taps are the rhythm.
 */
function scoreTaps(timeline: FaderTimeline, lesson: FaderLesson, beatMs: number): TapsScore {
  const end = lesson.beats + 0.3;
  const shut = shutStretches(timeline, end);
  const openings = openStretches(timeline, end);
  // A tap on the click after the last bar is the next bar's first, so it is neither matched nor extra.
  const inTake = openings.filter((o) => o.at >= -0.3 && o.at < lesson.beats - 0.1);
  const used = new Set<number>();
  const matched: { offsetMs: number; lengthMs: number }[] = [];
  for (const tap of lesson.faderTaps) {
    let best = -1;
    inTake.forEach((o, i) => {
      if (used.has(i)) return;
      if (best === -1 || Math.abs(o.at - tap.at) < Math.abs(inTake[best]!.at - tap.at)) best = i;
    });
    const nearest = inTake[best];
    if (nearest && Math.abs(nearest.at - tap.at) <= 0.25) {
      used.add(best);
      matched.push({ offsetMs: (nearest.at - tap.at) * beatMs, lengthMs: (Math.min(nearest.to, end) - nearest.at) * beatMs });
    }
  }
  // How much of the take the fader spent open, against how much the lesson leaves it open.
  let openBeats = lesson.beats;
  for (const st of shut) openBeats -= Math.max(0, Math.min(st.to, lesson.beats) - Math.max(st.from, 0));
  return {
    expected: lesson.faderTaps.length,
    right: matched.length,
    extra: inTake.length - matched.length,
    tapMs: matched.length ? mean(matched.map((m) => m.offsetMs)) : null,
    tapLengthMs: matched.length ? mean(matched.map((m) => m.lengthMs)) : null,
    idealTapLengthMs: mean(lesson.faderTaps.map((t) => t.length)) * beatMs,
    openShare: openBeats / lesson.beats,
    idealOpenShare: lesson.faderTaps.reduce((sum, t) => sum + t.length, 0) / lesson.beats,
  };
}

/** The spaces between neighbours: [2, 5, 9] gives [3, 4]. */
const gapsOf = (xs: readonly number[]): number[] => xs.slice(1).map((x, i) => x - xs[i]!);

const known = (x: number | null): x is number => x !== null;

/** One of the player's strokes, with the clicks found in it. */
interface ClickedStroke {
  kind: TurnKind;
  right: boolean;
  clicks: number;
  want: number;
  openTurn: boolean;
  /** Where the clicks fell on average, when there were as many as asked for. */
  place: number | null;
  /** The spaces between them, and the example's, as shares of the stroke. */
  gaps: number[] | null;
  idealGaps: number[] | null;
  len: number;
}

/**
 * Clicks (flare): the fader rests open and is clicked shut for a moment in
 * the middle of each stroke, with the turns left open. Judged against the
 * player's own strokes: where in each stroke the clicks fell and, when there
 * is more than one, how far apart.
 */
function judgeClicks(strokes: readonly Stroke[], timeline: FaderTimeline, lesson: FaderLesson): ClickedStroke[] {
  const shut = shutStretches(timeline, lesson.beats + 0.3);
  return strokes.map(({ a, b, kind }) => {
    const want = lesson.strokeExpect[kind]!;
    const len = b - a;
    const clicks = shut.filter((st) => {
      const centre = (Math.max(st.from, a) + Math.min(st.to, b)) / 2;
      // A click sits in the middle of the stroke; a shut at either end is a cut, not a click.
      return st.to > a && st.from < b && centre > a + 0.15 * len && centre < b - 0.15 * len && st.to - st.from < 0.6 * len;
    });
    const openTurn = timeline.openAt(b);
    const places = clicks.map((c) => ((c.from + c.to) / 2 - a) / len);
    const all = clicks.length === want.clicks && want.clicks > 0;
    return {
      kind,
      right: clicks.length === want.clicks && openTurn,
      clicks: clicks.length,
      want: want.clicks,
      openTurn,
      place: all ? mean(places) : null,
      gaps: all && want.clicks > 1 ? gapsOf(places) : null,
      idealGaps: want.clickPlaces ? gapsOf(want.clickPlaces) : null,
      len,
    };
  });
}

function scoreClicks(judged: readonly ClickedStroke[], lesson: FaderLesson, beatMs: number): ClicksScore {
  const placed = judged.map((s) => s.place).filter(known);
  const count = (fn: (s: ClickedStroke) => boolean) => judged.filter(fn).length;
  const scored: ClicksScore = {
    expected: lesson.turnarounds().length,
    strokes: judged.length,
    right: count((s) => s.right),
    noClick: count((s) => s.clicks < s.want),
    extraClicks: count((s) => s.clicks > s.want),
    turnsOpen: count((s) => s.openTurn),
    clickPlace: placed.length ? mean(placed) : null,
    idealClickPlace: mean(
      Object.values(lesson.strokeExpect)
        .map((e) => e.clickPlace)
        .filter(known),
    ),
  };
  const several = Math.max(...Object.values(lesson.strokeExpect).map((e) => e.clicks));
  if (several > 1) {
    const spaced = judged.flatMap((s) => (s.gaps && s.idealGaps ? [{ gaps: s.gaps, ideal: s.idealGaps, len: s.len }] : []));
    Object.assign(scored, {
      clicksWanted: several,
      oneFewer: count((s) => s.clicks === s.want - 1),
      // Each stroke's own miss, so a wide pair and a narrow pair do not cancel out.
      clickGapOff: spaced.length ? mean(spaced.map((s) => mean(s.gaps.map((g, i) => Math.abs(g - s.ideal[i]!))))) : null,
      clickGapMs: spaced.length ? mean(spaced.map((s) => mean(s.gaps) * s.len)) * beatMs : null,
      idealClickGapMs: spaced.length ? mean(spaced.map((s) => mean(s.ideal) * s.len)) * beatMs : null,
    } satisfies Partial<ClicksScore>);
  }
  return scored;
}

/** How long the record stays within 2 degrees of where it turned, in beats. */
function restAt(samples: readonly PlatterSample[], turn: PlatterSample): number {
  let i = 0;
  while (i < samples.length - 1 && samples[i + 1]!.beat <= turn.beat) i++;
  const near = (s: PlatterSample) => Math.abs(s.deg - turn.deg) <= 2;
  let left = i;
  let right = i;
  while (left > 0 && near(samples[left - 1]!)) left--;
  while (right < samples.length - 1 && near(samples[right + 1]!)) right++;
  return samples[right]!.beat - samples[left]!.beat;
}

/** A turn that rests this much longer than the example's, in beats, is a gap. */
const GAP_BEATS = 0.15;

/**
 * Rounds (orbit): a push and the pull after it, each with its clicks, played
 * as one move and joined to the round before. A round counts when both its
 * strokes are right and the record kept moving through the turn in its
 * middle and the one it starts from. The first round has nothing to join.
 *
 * Every record slows down to turn, so a turn's rest is measured against how
 * long the example takes over the same 2 degrees.
 */
function scoreRounds(samples: readonly PlatterSample[], made: readonly Turnaround[], judged: readonly ClickedStroke[], lesson: FaderLesson, beatMs: number): RoundsScore {
  const turn = lesson.turnarounds()[1]!;
  const around = Array.from({ length: 401 }, (_, i) => turn.beat + (i - 200) / 400).map((beat) => ({ beat, deg: lesson.position(beat) }));
  const idealRest = restAt(around, { beat: turn.beat, deg: lesson.position(turn.beat) });
  // Stroke i starts at the turn made[i].
  const extraRest = judged.map((_, i) => (i === 0 ? 0 : Math.max(0, restAt(samples, made[i]!) - idealRest)));
  const rounds: { right: boolean; clicked: boolean; joined: boolean }[] = [];
  for (let i = 0; i + 1 < judged.length; i++) {
    if (judged[i]!.kind !== "high") continue;
    const clicked = judged[i]!.right && judged[i + 1]!.right;
    const joined = extraRest[i]! <= GAP_BEATS && extraRest[i + 1]! <= GAP_BEATS;
    rounds.push({ right: clicked && joined, clicked, joined });
  }
  let run = 0;
  let longest = 0;
  for (const r of rounds) {
    run = r.right ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  const restOf = (kind: TurnKind) => {
    const rests = extraRest.filter((_, i) => i > 0 && judged[i]!.kind === kind);
    return rests.length ? mean(rests) * beatMs : 0;
  };
  const short = (kind: TurnKind) => judged.filter((s) => s.kind === kind && s.clicks < s.want).length;
  return {
    ...scoreClicks(judged, lesson, beatMs),
    expected: lesson.turnarounds().filter((t) => t.kind === "low").length,
    right: rounds.filter((r) => r.right).length,
    gapped: rounds.filter((r) => r.clicked && !r.joined).length,
    longestRun: longest,
    pushesShort: short("high"),
    pullsShort: short("low"),
    // A pull starts at the top turn; a push starts at the bottom one, where two rounds join.
    topRestMs: restOf("low"),
    joinRestMs: restOf("high"),
    turnRestMs: extraRest.length > 1 ? mean(extraRest.slice(1)) * beatMs : null,
  };
}

/** Two taps whose starts are further apart than this, in beats, are not in the same burst. */
const BURST_GAP_BEATS = 0.2;
/** A burst may start this much before its stroke does, in beats: the fingers often lead the turn. */
const BURST_LEAD_BEATS = 0.15;

/**
 * Bursts (crab): several very quick openings, one per finger, in each stroke.
 *
 * The crossfader sends a 7-bit number, at most about one every 2.7 ms on what
 * has been seen (the spike's FINDINGS.md), and nobody has checked what it
 * sends when it is tapped this fast. So the score rests only on what survives
 * a few lost or late reports: how many separate openings there were in a
 * cluster. How evenly they were spaced is not judged.
 *
 * When fingers run together the fader still wobbles without getting back to
 * silence. Those wobbles are counted too, not as taps, but to tell a hand
 * that did not roll from one whose taps never came apart.
 */
function scoreBursts(faderSamples: readonly FaderSample[], strokes: readonly Stroke[], timeline: FaderTimeline, lesson: FaderLesson, beatMs: number, cal: FaderCal): BurstsScore {
  const [fewest, most] = lesson.fader.count ?? [1, 1];
  const openings = openStretches(timeline, lesson.beats + 0.3);
  // 7-bit steps; a turn needs to come back two of them, so a fader twitching at rest is not a wobble.
  const wobbles = findTurnarounds(
    faderSamples.map((s) => ({ beat: s.beat, deg: s.value * 127 })),
    { hysteresis: 1.5, plateau: 0 },
  ).filter((t) => t.kind === (cal.closedEnd === 1 ? "low" : "high"));
  const judged = strokes.map(({ a, b }) => {
    const inStroke = (beat: number) => beat >= a - BURST_LEAD_BEATS && beat < b - BURST_LEAD_BEATS;
    const mine = openings.filter((o) => inStroke(o.at));
    let best: typeof mine = [];
    let run: typeof mine = [];
    for (const o of mine) {
      const before = run[run.length - 1];
      run = before && o.at - before.at <= BURST_GAP_BEATS ? [...run, o] : [o];
      if (run.length > best.length) best = run;
    }
    const taps = best.length;
    return {
      taps,
      // One over is let through: a fader bouncing off its end can look like one more finger.
      right: taps >= fewest && taps <= most + 1,
      spread: taps < fewest && mine.length >= fewest,
      ranTogether: mine.length < fewest && wobbles.filter((w) => inStroke(w.beat)).length >= fewest,
      length: taps > 1 ? best[taps - 1]!.at - best[0]!.at : null,
      all: mine,
    };
  });
  const right = judged.filter((s) => s.right);
  const tapped = judged.filter((s) => s.taps > 0);
  const count = (fn: (s: (typeof judged)[number]) => boolean) => judged.filter(fn).length;
  const seen = judged.flatMap((s) => s.all);
  const gaps = gapsOf(seen.map((o) => o.at));
  const reports = seen.map((o) => faderSamples.filter((s) => s.beat >= o.at && s.beat <= o.to).length);
  const lane = lesson.fader.open;
  return {
    expected: lesson.turnarounds().length,
    strokes: judged.length,
    right: right.length,
    fewest,
    most,
    tooFew: count((s) => s.taps < fewest),
    tooMany: count((s) => s.taps > most + 1),
    spread: count((s) => s.spread),
    ranTogether: count((s) => s.ranTogether),
    tapsEach: tapped.length ? mean(tapped.map((s) => s.taps)) : null,
    burstMs: right.length ? mean(right.map((s) => s.length ?? 0)) * beatMs : null,
    idealBurstMs: (lane[lane.length - 1]![0] - lane[0]![0]) * beatMs,
    seen: { taps: seen.length, closestMs: gaps.length ? Math.min(...gaps) * beatMs : null, reportsPerTap: seen.length ? mean(reports) : null },
  };
}

function scoreFader(samples: readonly PlatterSample[], made: readonly Turnaround[], faderSamples: readonly FaderSample[], lesson: FaderLesson, beatMs: number, cal: FaderCal): FaderResult {
  const timeline = faderTimeline(faderSamples, cal);
  const { style, label } = lesson.fader;
  const moved = timeline.changes.length > 0;
  const strokes = strokesOf(samples, made, lesson);
  switch (style) {
    case "taps":
      return { style, label, cal, moved, ...scoreTaps(timeline, lesson, beatMs) };
    case "clicks":
      return { style, label, cal, moved, ...scoreClicks(judgeClicks(strokes, timeline, lesson), lesson, beatMs) };
    case "rounds":
      return { style, label, cal, moved, ...scoreRounds(samples, made, judgeClicks(strokes, timeline, lesson), lesson, beatMs) };
    case "bursts":
      return { style, label, cal, moved, ...scoreBursts(faderSamples, strokes, timeline, lesson, beatMs, cal) };
    case "cuts":
      return { style, label, cal, moved, ...scoreCuts(strokes, timeline, lesson, beatMs) };
  }
}

/** How much slower than the parts on either side the record has to go for the stroke to count as broken there. */
const BREAK_DIP = 0.5;
/** A dip that does not reach that, but is more than an unsteady hand. */
const SHALLOW_DIP = 0.8;
/** Each part has to carry at least this much of the stroke, so a hand easing into or out of a turn is not a part. */
const LEAST_PART = 0.15;

interface FoundBreak extends StrokeBreak {
  beat: number;
  deg: number;
}

/**
 * Where one stroke, from beat a to beat b, slows down and picks up again.
 *
 * Speed is taken over about 24 ms, which rides over the platter's tenth of a
 * degree steps and still sees a 40 ms stop. At each moment it is compared
 * with the slower of the fastest moments before and after it. A smooth
 * stroke never drops below 1 on that scale; a full stop between two parts is
 * 0. The deepest dip splits the stroke, and each side is looked at again.
 */
function findBreaks(samples: readonly PlatterSample[], a: number, b: number, beatMs: number): { breaks: FoundBreak[]; shallow: boolean } {
  const step = 4 / beatMs;
  const half = 3; // steps each side
  const count = Math.floor((b - a) / step) + 1;
  if (count < 10) return { breaks: [], shallow: false };
  let k = 0;
  const degAt = (beat: number) => {
    while (k > 0 && samples[k]!.beat > beat) k--;
    while (k < samples.length - 1 && samples[k + 1]!.beat <= beat) k++;
    const s = samples[k]!;
    const n = samples[k + 1];
    // The platter says nothing while it rests, so a gap in the messages is a slow stretch, not a missing one.
    return n && n.beat > s.beat && beat > s.beat ? s.deg + ((n.deg - s.deg) * (beat - s.beat)) / (n.beat - s.beat) : s.deg;
  };
  const deg = Array.from({ length: count }, (_, i) => degAt(a + i * step));
  const way = Math.sign(deg[count - 1]! - deg[0]!);
  const travel = Math.abs(deg[count - 1]! - deg[0]!);
  const speed = deg.map((_, i) => {
    const from = Math.max(0, i - half);
    const to = Math.min(count - 1, i + half);
    return Math.max(0, (way * (deg[to]! - deg[from]!)) / (to - from));
  });
  const found: number[] = [];
  let shallow = false;
  const split = (from: number, to: number): void => {
    if (to - from < 4) return;
    const before: number[] = [];
    const after: number[] = [];
    for (let i = from, m = 0; i <= to; i++) before[i] = m = Math.max(m, speed[i]!);
    for (let i = to, m = 0; i >= from; i--) after[i] = m = Math.max(m, speed[i]!);
    const dip = (i: number) => speed[i]! / Math.max(1e-9, Math.min(before[i]!, after[i]!));
    const isPart = (x: number, y: number) => Math.abs(deg[y]! - deg[x]!) >= LEAST_PART * travel;
    let low = -1;
    for (let i = from + 1; i < to; i++) if (isPart(from, i) && isPart(i, to) && (low === -1 || dip(i) < dip(low))) low = i;
    if (low === -1) return;
    if (dip(low) > BREAK_DIP) {
      if (dip(low) <= SHALLOW_DIP) shallow = true;
      return;
    }
    // A stop lasts a while, so time the break at the middle of its slowest stretch. Only the bottom of
    // the dip counts: a slow part eases in for longer than a quick one, and would pull the middle its way.
    const bottom = dip(low) + 0.1;
    let left = low;
    let right = low;
    while (left > from + 1 && dip(left - 1) <= bottom) left--;
    while (right < to - 1 && dip(right + 1) <= bottom) right++;
    found.push(Math.round((left + right) / 2));
    split(from, left);
    split(right, to);
  };
  split(0, count - 1);
  const breaks = found.sort((x, y) => x - y).map((i) => ({ beat: a + i * step, deg: deg[i]!, at: (i * step) / (b - a), share: Math.abs(deg[i]! - deg[0]!) / travel }));
  return { breaks, shallow: shallow && breaks.length === 0 };
}

/**
 * Strokes in parts (tear): judged on the record alone, against the player's
 * own strokes. A stroke the lesson breaks is right when it comes in the
 * lesson's number of parts. A break in a stroke that should be whole is
 * extra, and counts against the number as an extra tap does.
 */
function scoreParts(samples: readonly PlatterSample[], made: readonly Turnaround[], lesson: LessonCore, asked: StrokeParts, beatMs: number): PartsResult {
  const judged = strokesOf(samples, made, lesson).map(({ a, b, kind }) => ({ want: asked[kind] ?? [], ...findBreaks(samples, a, b, beatMs) }));
  const torn = judged.filter((s) => s.want.length > 0);
  const right = torn.filter((s) => s.breaks.length === s.want.length);
  const apart = right.map((s) => {
    // Each part's size, from the shares of the stroke's travel.
    const sizes = gapsOf([0, ...s.breaks.map((x) => x.share), 1]).map((share) => share * lesson.strokeDegrees);
    return Math.max(...sizes) - Math.min(...sizes);
  });
  return {
    label: lesson.record.label ?? "Strokes in parts",
    expected: lesson.turnarounds().filter((t) => (asked[t.kind === "high" ? "low" : "high"] ?? []).length > 0).length,
    right: right.length,
    whole: torn.filter((s) => s.breaks.length < s.want.length).length,
    tooMany: torn.filter((s) => s.breaks.length > s.want.length).length,
    shallow: torn.filter((s) => s.shallow).length,
    extra: judged.filter((s) => s.want.length === 0 && s.breaks.length > 0).length,
    apartDegrees: apart.length ? mean(apart) : null,
    firstShare: right.length ? mean(right.map((s) => s.breaks[0]!.share)) : null,
    breakPlace: right.length ? mean(right.map((s) => mean(s.breaks.map((x) => x.at)))) : null,
    idealBreakPlace: mean(
      Object.values(asked)
        .flat()
        .map((x) => x.at),
    ),
    breaks: judged.flatMap((s) => s.breaks.map((x) => ({ beat: x.beat, deg: x.deg }))),
  };
}

/** Least-squares line through [{ x, y }]. */
function fitLine(points: readonly { x: number; y: number }[]): { slope: number; at(x: number): number } {
  const mx = mean(points.map((p) => p.x));
  const my = mean(points.map((p) => p.y));
  let sxx = 0;
  let sxy = 0;
  for (const p of points) {
    sxx += (p.x - mx) ** 2;
    sxy += (p.x - mx) * (p.y - my);
  }
  const slope = sxx ? sxy / sxx : 0;
  return { slope, at: (x) => my + slope * (x - mx) };
}

/**
 * Compare an attempt with the lesson.
 *
 * Each expected turnaround is paired with the nearest one of the same kind
 * that the player made, as long as it is less than half a beat away (beyond
 * that it could belong to the neighbouring beat). Offsets are in
 * milliseconds; positive means late.
 *
 * A player who keeps a steady rhythm at the wrong speed drifts: every offset
 * is a little bigger than the last. A line fitted through the offsets
 * separates that drift from unevenness, which is how far the offsets scatter
 * around the line.
 *
 * fader: { samples: [{ beat, value }], cal } for a lesson that uses the
 * crossfader; the result then carries a `fader` section. A lesson whose
 * strokes come in parts gets a `parts` section.
 */
export function scoreAttempt(
  samples: readonly PlatterSample[],
  lesson: Lesson,
  beatMs: number,
  fader: { samples: readonly FaderSample[]; cal: FaderCal } | null = null,
): ScoreResult {
  const made = findTurnarounds(samples);
  const expected = lesson.turnarounds();
  const used = new Set<number>();
  const timed: { x: number; y: number }[] = [];
  let matched = 0;
  for (const target of expected) {
    let best = -1;
    for (let i = 0; i < made.length; i++) {
      if (used.has(i) || made[i]!.kind !== target.kind) continue;
      if (best === -1 || Math.abs(made[i]!.beat - target.beat) < Math.abs(made[best]!.beat - target.beat)) best = i;
    }
    const nearest = made[best];
    if (nearest && Math.abs(nearest.beat - target.beat) < 0.45) {
      used.add(best);
      matched++;
      if (!nearest.edge) timed.push({ x: target.beat, y: (nearest.beat - target.beat) * beatMs });
    }
  }
  const strokes: number[] = [];
  for (let i = 1; i < made.length; i++) strokes.push(Math.abs(made[i]!.deg - made[i - 1]!.deg));
  // Where each pull back ended, measured from where the record started. The first low is the start itself.
  const returns = made.filter((t, i) => t.kind === "low" && i > 0).map((t) => t.deg);
  // How far the middle of each push fell from the nearest click. A player can keep perfect time
  // with the middle of the push on the click, which puts every direction change a quarter beat early.
  const midPushes: number[] = [];
  const turns = lesson.turnarounds();
  const strokeBeats = turns.length > 1 ? turns[1]!.beat - turns[0]!.beat : 0.5;
  for (let i = 0; i + 1 < made.length && strokeBeats === 0.5; i++) {
    const from = made[i]!;
    const to = made[i + 1]!;
    if (from.kind !== "low" || from.edge || to.edge) continue;
    const mid = (from.beat + to.beat) / 2;
    midPushes.push((mid - Math.round(mid)) * beatMs);
  }

  const result: ScoreResult = {
    bpm: 60000 / beatMs,
    expected: expected.length,
    matched,
    made,
    offsets: timed.map((t) => t.y),
    meanOffsetMs: null,
    spreadMs: null,
    startOffsetMs: null,
    endOffsetMs: null,
    playedBpm: null,
    meanStrokeDegrees: strokes.length ? mean(strokes) : null,
    targetStrokeDegrees: lesson.strokeDegrees,
    meanReturnDegrees: returns.length ? mean(returns) : null,
    midPushOffsetMs: midPushes.length >= 4 ? mean(midPushes) : null,
    pulledBackFirst: made.length > 0 && made[0]!.kind === "high",
  };
  if (strokeBeats !== 0.5) result.strokeBeats = strokeBeats;
  if (lesson.fader && fader) {
    result.fader = scoreFader(samples, made, fader.samples, lesson, beatMs, fader.cal);
  }
  if (lesson.strokeParts) result.parts = scoreParts(samples, made, lesson, lesson.strokeParts, beatMs);
  if (timed.length) {
    const m = mean(result.offsets);
    result.meanOffsetMs = m;
    result.spreadMs = Math.sqrt(mean(result.offsets.map((o) => (o - m) ** 2)));
  }
  if (timed.length >= 6) {
    const line = fitLine(timed);
    result.startOffsetMs = line.at(timed[0]!.x);
    result.endOffsetMs = line.at(timed[timed.length - 1]!.x);
    result.playedBpm = 60000 / (beatMs + line.slope);
    result.spreadMs = Math.sqrt(mean(timed.map((t) => (t.y - line.at(t.x)) ** 2)));
  }
  return result;
}

/* ------------------------------------------------------------ the scorecard -- */

const against = (ms: number): string => (Math.abs(ms) <= 30 ? "on the click" : `about ${Math.round(Math.abs(ms) / 5) * 5} ms ${ms > 0 ? "behind" : "ahead of"} the click`);

export const RATINGS = ["on target", "close", "to work on"] as const;

/**
 * The fader numbers each style of lesson shows, in order; the first is the
 * lesson's own (its label comes from the lesson). `clickGap` shows only where
 * the lesson asks for more than one click in a stroke.
 */
export const FADER_STATS: Readonly<Record<FaderStyle, readonly StatKey[]>> = {
  cuts: ["strokesRight", "cut", "reopen"],
  taps: ["taps", "tapTiming", "tapLength"],
  clicks: ["flares", "clickGap", "clickPlace", "turnsOpen"],
  rounds: ["rounds", "run", "turnRest", "clickGap", "clickPlace", "turnsOpen"],
  bursts: ["bursts", "tapsEach", "burstLength"],
};
/** The numbers for strokes in parts, in order; the first takes its label from the lesson. */
export const PARTS_STATS: readonly StatKey[] = ["torn", "partSizes", "breakPlace"];
/** The numbers for the record hand, which every lesson shows after its own. */
export const RECORD_STATS: readonly StatKey[] = ["landed", "timing", "evenness", "tempo", "stroke", "return"];

/** Every number a lesson shows, in order: what it teaches first. */
export function statKeys(lesson: Lesson): StatKey[] {
  const severalClicks = lesson.fader !== null && Object.values(lesson.strokeExpect).some((e) => e.clicks > 1);
  return [
    ...(lesson.strokeParts ? PARTS_STATS : []),
    ...(lesson.fader ? FADER_STATS[lesson.fader.style].filter((key) => key !== "clickGap" || severalClicks) : []),
    ...RECORD_STATS,
  ];
}

/** Every stat's name but the ones that count the lesson's own scratch, which the lesson names ("Chirps", "Orbits"). */
export const STAT_LABELS: Readonly<Record<Exclude<StatKey, "strokesRight" | "rounds" | "bursts" | "torn">, string>> = {
  cut: "Fader shut",
  reopen: "Fader open again",
  taps: "Taps",
  tapTiming: "Tap timing",
  tapLength: "Tap length",
  flares: "Flares",
  run: "In a row",
  tapsEach: "Taps in each",
  burstLength: "First tap to last",
  turnRest: "Stops at the turns",
  clickGap: "Click spacing",
  clickPlace: "Click place",
  turnsOpen: "Turns heard",
  partSizes: "Part sizes",
  breakPlace: "Break place",
  landed: "Strokes in time",
  timing: "Timing",
  evenness: "Evenness",
  tempo: "Speed",
  stroke: "Stroke size",
  return: "Return point",
};

/** What to call a number in this lesson. */
export function statLabel(lesson: Lesson, key: StatKey): string {
  if (key === "torn") return lesson.record.label ?? "Strokes in parts";
  if (lesson.fader && key === FADER_STATS[lesson.fader.style][0]) return lesson.fader.label;
  return key in STAT_LABELS ? STAT_LABELS[key as keyof typeof STAT_LABELS] : key;
}

/** A cuts result as the scorecard reads it; one upgraded from the old shape may have no `stayedShut`. */
type CutsView = Omit<CutsFaderResult, "stayedShut"> & { stayedShut?: number };
type FaderView = CutsView | Exclude<FaderResult, CutsFaderResult | LegacyChirpResult>;

/**
 * A saved fader result in today's shape. Chirp takes saved before there were
 * other fader lessons have `chirps` and no style.
 */
function faderOf(r: ScoreResult): FaderView | null {
  const f = r.fader;
  if (!f) return null;
  if (f.style) return f;
  return { ...f, style: "cuts", label: "Chirps", right: f.chirps, silentWrong: f.strokes - f.heard, heardWrong: 0, notShut: f.strokes - f.shut };
}
const band = (distance: number, good: number, close: number): Rating => (distance <= good ? 0 : distance <= close ? 1 : 2);

/**
 * Turn a scored attempt into what the player sees: whether the take counts,
 * a handful of numbers with how near each is to its target, and one thing to
 * work on next.
 *
 * A take is complete when the rhythm is there: most of the strokes line up
 * with the clicks and the speed is about right. It does not need every
 * number on target. Each stat carries `distance`, how far it is from its
 * target in its own unit, so two takes can be compared.
 *
 * Takes a result as scored or as read back from storage. A number that is
 * null where the arithmetic below needs one counts as 0, which is how the
 * spike's JavaScript read it.
 */
export function summarise(r: ScoreResult): Summary {
  if (r.made.length < 2) {
    return { complete: false, headline: "No scratch came through.", focus: "Check the deck picker matches the deck you used, then try again.", stats: [] };
  }
  const beatMs = 60000 / r.bpm;
  const stats: Stat[] = [];
  const add = (key: StatKey, label: string, value: string, target: string, distance: number, unit: Stat["unit"], good: number, close: number) =>
    stats.push({ key, label, value, target, distance, unit, rating: band(distance, good, close) });

  add("landed", "Strokes in time", `${r.matched} of ${r.expected}`, `all ${r.expected}`, r.expected - r.matched, "", 0, Math.max(4, r.expected / 4));
  if (r.meanOffsetMs !== null) {
    const off = Math.round(r.meanOffsetMs);
    add("timing", "Timing", Math.abs(off) <= 30 ? `on the click (${Math.abs(off)} ms)` : `${Math.abs(off)} ms ${off > 0 ? "late" : "early"}`, "on the click", Math.abs(r.meanOffsetMs), "ms", 40, 120);
    add("evenness", "Evenness", `varies by ${Math.round(r.spreadMs ?? 0)} ms`, "under 35 ms", r.spreadMs ?? 0, "ms", 35, 60);
  }
  if (r.playedBpm !== null) {
    add("tempo", "Speed", `${Math.round(r.playedBpm * 10) / 10} a minute`, `${Math.round(r.bpm)} a minute`, (Math.abs(r.playedBpm - r.bpm) / r.bpm) * 100, "%", 1.5, 3);
  }
  if (r.meanStrokeDegrees !== null) {
    add("stroke", "Stroke size", `${Math.round(r.meanStrokeDegrees)}°`, `${r.targetStrokeDegrees}°`, Math.abs(r.meanStrokeDegrees - r.targetStrokeDegrees), "°", 12, 22);
  }
  if (r.meanReturnDegrees !== null) {
    const by = Math.round(Math.abs(r.meanReturnDegrees));
    add("return", "Return point", by <= 2 ? "back to the start" : `${by}° ${r.meanReturnDegrees < 0 ? "past" : "short of"} the start`, "the start", Math.abs(r.meanReturnDegrees), "°", 8, 15);
  }

  const stat = (key: StatKey) => stats.find((x) => x.key === key);
  const drift = r.playedBpm === null ? 0 : (r.endOffsetMs ?? 0) - (r.startOffsetMs ?? 0);
  const drifted = Math.abs(drift) >= 90 && Math.abs((r.playedBpm ?? 0) - r.bpm) >= 1;
  const driftAdvice = () =>
    `You ${drift < 0 ? "sped up" : "slowed down"}: early in the take you were ${against(r.startOffsetMs ?? 0)}, and by the end ${against(r.endOffsetMs ?? 0)}. ` +
    (drift < 0 ? `Let each stroke last a full ${r.strokeBeats === 1 ? "beat" : "half beat"}.` : `Keep the record moving so each stroke fills its ${r.strokeBeats === 1 ? "beat" : "half beat"}.`);
  const advice: Partial<Record<StatKey, () => string>> = {
    tempo: driftAdvice,
    timing: () => {
      if (drifted) return driftAdvice();
      const pushCentred = r.midPushOffsetMs !== null && Math.abs(r.midPushOffsetMs) <= 45 && (r.meanOffsetMs ?? 0) <= -0.15 * beatMs;
      if (pushCentred) return "You kept time, a step ahead: the middle of each push landed on the click. Start pushing as the click sounds, not before.";
      return (r.meanOffsetMs ?? 0) > 0 ? "Start each push a touch sooner." : "Wait for the click before you push.";
    },
    evenness: () => "Aim for the same rhythm on every stroke before going faster.",
    stroke: () => ((r.meanStrokeDegrees ?? 0) < r.targetStrokeDegrees ? "Make each stroke a little longer." : "Make each stroke a little shorter."),
    return: () => ((r.meanReturnDegrees ?? 0) < 0 ? "End each pull where the push began, not past it." : "Bring each pull all the way back to where the push began."),
  };

  const view = faderOf(r);
  const fromTurn = (ms: number) => {
    const rounded = Math.round(Math.abs(ms) / 5) * 5;
    return rounded <= 10 ? "on the turn" : `${rounded} ms ${ms < 0 ? "before" : "after"} the turn`;
  };
  const fromClick = (ms: number) => {
    const rounded = Math.round(Math.abs(ms) / 5) * 5;
    return rounded <= 10 ? "on the beat" : `${rounded} ms ${ms < 0 ? "early" : "late"}`;
  };
  if (view) {
    // In a fader lesson the fader is the new skill, so its numbers come first.
    const recordStats = stats.splice(0);
    const of = `${view.right} of ${view.expected}`;
    if (view.style === "cuts") {
      const f = view;
      const cutMs = f.cutMs ?? 0;
      const idealCutMs = f.idealCutMs ?? 0;
      const reopenMs = f.reopenMs ?? 0;
      const idealReopenMs = f.idealReopenMs ?? 0;
      add("strokesRight", f.label, of, `all ${f.expected}`, f.expected - f.right, "", 2, 6);
      if (f.cutMs !== null) add("cut", STAT_LABELS.cut, fromTurn(cutMs), fromTurn(idealCutMs), Math.abs(cutMs - idealCutMs), "ms", 45, 100);
      if (f.reopenMs !== null) add("reopen", STAT_LABELS.reopen, fromTurn(reopenMs), "as the next stroke starts", Math.abs(reopenMs - idealReopenMs), "ms", 45, 100);
      advice.strokesRight = () => {
        if (!f.moved) return "The fader never crossed the point where sound starts. Close it just before each turn, and open it as the next stroke starts.";
        const worst = Math.max(f.silentWrong, f.heardWrong, f.notShut, f.stayedShut ?? 0);
        if (f.heardWrong === worst) return "The pull back should be silent. Keep the fader shut until the record is back where it started, then open it for the push.";
        if (f.silentWrong === worst) return "Some strokes were silent all the way through. Open the fader as each stroke you should hear starts.";
        if ((f.stayedShut ?? 0) === worst) return "After closing, the fader stayed shut through the next stroke. Flick it open again as the record changes direction.";
        return f.label === "Chirps" ? "Close the fader just before the record changes direction, on every stroke, the pushes and the pulls." : "Shut the fader as each push ends, before the record turns back.";
      };
      advice.cut = () => (cutMs < idealCutMs ? "Close the fader a little later, so you hear more of each stroke." : "Close the fader a little sooner, before the record turns, not as it turns.");
      advice.reopen = () => (reopenMs > idealReopenMs ? "Open the fader as soon as the record turns: a quick flick, not a slide." : "Wait for the record to turn before you open the fader.");
    } else if (view.style === "taps") {
      const f = view;
      const tapMs = f.tapMs ?? 0;
      const tapLengthMs = f.tapLengthMs ?? 0;
      // A tap where none belongs counts against the number as much as a missing one.
      add("taps", STAT_LABELS.taps, f.extra ? `${of}, ${f.extra} extra` : of, `all ${f.expected}, none extra`, f.expected - f.right + f.extra, "", 2, 6);
      if (f.tapMs !== null) add("tapTiming", STAT_LABELS.tapTiming, fromClick(tapMs), "on the beat and the half beat", Math.abs(tapMs), "ms", 40, 90);
      if (f.tapLengthMs !== null) add("tapLength", STAT_LABELS.tapLength, `open ${Math.round(tapLengthMs / 5) * 5} ms`, `about ${Math.round(f.idealTapLengthMs / 5) * 5} ms`, Math.abs(tapLengthMs - f.idealTapLengthMs), "ms", 40, 80);
      advice.taps = () => {
        if (!f.moved || f.openShare > Math.max(0.6, f.idealOpenShare * 2.5)) return "Rest the fader shut. The sound should only come through in short taps, on each beat and halfway between.";
        if (f.extra > f.expected / 4) return `Tap only on the beat and halfway between: there were ${f.extra} taps in between.`;
        return "Tap the fader open on every beat and every half beat, and straight back shut.";
      };
      advice.tapTiming = () => (tapMs > 0 ? "Tap a touch sooner: right on the beat." : "Wait for the beat before you tap.");
      advice.tapLength = () => (tapLengthMs > f.idealTapLengthMs ? "Make each tap shorter: open and straight back shut." : "Hold each tap open a touch longer, so it sounds.");
    } else if (view.style === "bursts") {
      const f = view;
      const { tapsEach, burstMs } = f;
      add("bursts", f.label, of, `all ${f.expected}`, f.expected - f.right, "", f.expected / 8, (3 * f.expected) / 8);
      if (tapsEach !== null) add("tapsEach", STAT_LABELS.tapsEach, `${Math.round(tapsEach * 10) / 10}`, `${f.fewest} or ${f.most}`, Math.max(0, f.fewest - tapsEach, tapsEach - f.most), "", 0.5, 1);
      // Quicker than the example is not a fault.
      if (burstMs !== null) add("burstLength", STAT_LABELS.burstLength, `${Math.round(burstMs / 5) * 5} ms`, `${Math.round(f.idealBurstMs / 5) * 5} ms or quicker`, Math.max(0, burstMs - f.idealBurstMs), "ms", 40, 100);
      advice.bursts = () => {
        if (!f.moved && !f.ranTogether) return "The fader never crossed the point where sound starts. Rest it shut, and let each finger knock it open for a moment.";
        if (f.tooMany > f.tooFew) return `One tap per finger, then leave the fader shut until the next stroke. Some strokes had more than ${f.most + 1} taps.`;
        if (f.ranTogether >= f.tooFew / 2) return "The fader moved for each finger but the taps ran together. Let your thumb push it all the way back to silence after every finger. If you heard them apart, show the page where the sound starts.";
        if (f.spread >= f.tooFew / 2) return "The taps are too far apart to be one crab. Bring them together into one quick roll at the start of the stroke.";
        return `${f.tooFew > f.strokes / 2 ? "Most" : "Some"} strokes had fewer than ${f.fewest} taps. Roll your fingers across the fader one after another, so each one knocks it open.`;
      };
      advice.tapsEach = () => ((tapsEach ?? 0) < f.fewest ? "Get one more finger into the roll, each with its own tap." : "One tap per finger, then leave the fader shut until the next stroke.");
      advice.burstLength = () => "Roll your fingers a little quicker, so the taps come as one burst.";
    } else {
      const f = view;
      const clickPlace = f.clickPlace ?? 0;
      const several = (f.clicksWanted ?? 1) > 1;
      if (f.style === "rounds") {
        const rounds = f;
        add("rounds", f.label, of, `all ${f.expected}`, f.expected - f.right, "", f.expected / 8, (3 * f.expected) / 8);
        add("run", STAT_LABELS.run, `${rounds.longestRun}`, `all ${f.expected}, without a break`, f.expected - rounds.longestRun, "", f.expected / 4, f.expected / 2);
        if (rounds.turnRestMs !== null) {
          const rest = Math.round(rounds.turnRestMs / 5) * 5;
          add("turnRest", STAT_LABELS.turnRest, rest <= 10 ? "none" : `${rest} ms longer than the example`, "no stop at all", rounds.turnRestMs, "ms", 40, 90);
        }
        const turnRest = () => {
          if (rounds.topRestMs > 2 * rounds.joinRestMs) return "The record stops at the top of the push. Go straight into the pull, as one move there and back.";
          if (rounds.joinRestMs > 2 * rounds.topRestMs) return "The record stops at the bottom, before each new push. Start the next push as soon as the pull is back.";
          return "The record stops at the turns. Keep it moving: the pull comes straight out of the push, and the next push straight out of the pull.";
        };
        advice.turnRest = turnRest;
        advice.run = () => `Your longest run was ${rounds.longestRun}. When one goes wrong, keep the record moving and carry on from the next click.`;
        advice.rounds = () => {
          if (!f.moved) return "The fader never crossed the point where sound starts. Click it shut once in the middle of the push and once in the middle of the pull.";
          if (f.strokes - f.turnsOpen > f.strokes / 2) return "Keep the fader open as the record turns. The clicks go in the middle of the push and the pull, not at their ends.";
          if (rounds.gapped >= f.noClick / 2 && rounds.gapped >= f.extraClicks / 2 && rounds.gapped) return turnRest();
          if (f.extraClicks > f.noClick) return `${several ? f.clicksWanted : "One"} click${several ? "s" : ""} on the push and the same on the pull: some strokes had more.`;
          if (rounds.pullsShort > 2 * rounds.pushesShort) return "The push has its click but the pull is missing it. The pull is the same flare, backwards.";
          if (rounds.pushesShort > 2 * rounds.pullsShort) return "The pull has its click but the push is missing it. Click in the middle of both.";
          return "Click the fader shut in the middle of the push and again in the middle of the pull, every time round.";
        };
      } else add("flares", f.label, of, `all ${f.expected}`, f.expected - f.right, "", 2, 6);
      const gapMs = f.clickGapMs ?? null;
      const idealGapMs = f.idealClickGapMs ?? 0;
      if (several && gapMs !== null) {
        const near = (ms: number) => Math.round(ms / 5) * 5;
        add("clickGap", STAT_LABELS.clickGap, `${near(gapMs)} ms apart`, `about ${near(idealGapMs)} ms, the same every time`, (f.clickGapOff ?? 0) * 100, "%", 10, 18);
        advice.clickGap = () => {
          if (Math.abs(gapMs - idealGapMs) <= 0.05 * idealGapMs) return "Some pairs of clicks are wide and some are narrow. Keep the same gap in every stroke.";
          return gapMs < idealGapMs ? "Leave more room between the two clicks, so the three sounds in each stroke are the same length." : "Bring the two clicks closer together, so the three sounds in each stroke are the same length.";
        };
      }
      if (f.clickPlace !== null) {
        const pct = Math.round(clickPlace * 100);
        const value = Math.abs(clickPlace - f.idealClickPlace) <= 0.08 ? `the middle (${pct}%)` : `${pct}% of the way through`;
        add("clickPlace", STAT_LABELS.clickPlace, value, several ? "both clicks around the middle" : "the middle of each stroke", Math.abs(clickPlace - f.idealClickPlace) * 100, "%", 12, 25);
      }
      add("turnsOpen", STAT_LABELS.turnsOpen, `${f.turnsOpen} of ${f.strokes}`, "every turn", f.strokes - f.turnsOpen, "", 2, 6);
      advice.flares = () => {
        if (several) {
          const oneFewer = f.oneFewer ?? 0;
          if (!f.moved) return "The fader never crossed the point where sound starts. Click it shut twice in each stroke: two quick taps towards the silent end, coming back open after each.";
          if (f.strokes - f.turnsOpen > f.strokes / 2) return "Keep the fader open as the record turns. Both clicks go inside the stroke, not at its ends.";
          if (f.extraClicks > f.noClick) return "Two clicks per stroke: some strokes had more.";
          if (oneFewer > f.noClick / 2) return `Two clicks per stroke: ${oneFewer > f.strokes / 2 ? "most" : "some"} had only one. Let the fader come right back open between the two, or they run into one.`;
          return "Click the fader shut twice in every stroke, the pushes and the pulls.";
        }
        if (!f.moved) return "The fader never crossed the point where sound starts. Click it shut once in the middle of each stroke: a quick tap towards the silent end and straight back.";
        // Shutting at the turns is the chirp habit; it comes first when it is most of the take.
        if (f.strokes - f.turnsOpen > f.strokes / 2) return "Keep the fader open as the record turns. The click goes in the middle of the stroke, not at the end.";
        if (f.extraClicks > f.noClick) return "One click per stroke: some strokes had more than one.";
        return "Click the fader shut once in the middle of every stroke, the pushes and the pulls.";
      };
      advice.clickPlace = () => {
        if (several) return `Start the first click a little ${clickPlace < f.idealClickPlace ? "later" : "sooner"}, so the two sit evenly inside the stroke.`;
        return clickPlace < f.idealClickPlace ? "Click a little later, nearer the middle of the stroke." : "Click a little sooner, nearer the middle of the stroke.";
      };
      advice.turnsOpen = () => "Keep the fader open as the record turns. The click goes in the middle of the stroke, not at the end.";
    }
    stats.push(...recordStats);
  }

  const { parts } = r;
  if (parts) {
    const recordStats = stats.splice(0);
    const miss = Math.max(1, parts.expected / 8);
    const { apartDegrees, breakPlace, idealBreakPlace } = parts;
    const firstShare = parts.firstShare ?? 0;
    add("torn", parts.label, parts.extra ? `${parts.right} of ${parts.expected}, ${parts.extra} extra` : `${parts.right} of ${parts.expected}`, `all ${parts.expected}`, parts.expected - parts.right + parts.extra, "", miss, 3 * miss);
    if (apartDegrees !== null) add("partSizes", STAT_LABELS.partSizes, `${Math.round(apartDegrees)}° apart`, "the same size", apartDegrees, "°", 12, 24);
    if (breakPlace !== null) {
      const off = Math.abs(breakPlace - idealBreakPlace);
      const pct = Math.round(breakPlace * 100);
      add("breakPlace", STAT_LABELS.breakPlace, off <= 0.08 ? `halfway (${pct}%)` : `${pct}% of the way through`, "halfway through the stroke", off * 100, "%", 12, 25);
    }
    stats.push(...recordStats);
    advice.torn = () => {
      if (parts.extra > parts.expected - parts.right) return "Keep the push in one smooth move. Only the pull is broken in two.";
      if (parts.tooMany > parts.whole) return "Break each pull once: some came in more than two parts.";
      if (parts.shallow > parts.whole / 2) return "You slowed down halfway, but the record kept moving. Bring it almost to a stop for a moment, then finish the pull.";
      return `${parts.right ? "Some" : "The"} pulls came back in one piece. Pull halfway, stop for a moment, then pull the rest.`;
    };
    advice.partSizes = () => {
      if (Math.abs(firstShare - 0.5) <= 0.05) return "Some breaks come early and some late. Stop the record at the same spot in every pull.";
      return firstShare > 0.5 ? "The first part of the pull is the longer one. Stop sooner, and leave half the way for the second." : "The second part of the pull is the longer one. Pull further before you stop.";
    };
    advice.breakPlace = () => ((breakPlace ?? 0) > idealBreakPlace ? "Make the first part of the pull quicker, so the break falls halfway." : "Take a little longer over the first part of the pull, so the break falls halfway.");
  }

  const inTime = r.matched >= r.expected * 0.75;
  const mostly = (right: number, expected: number) => right >= expected * 0.75;
  const faderDone = !view || mostly(view.right - (view.style === "taps" ? view.extra : 0), view.expected);
  const partsDone = !parts || mostly(parts.right - parts.extra, parts.expected);
  const tempo = stat("tempo");
  const complete = inTime && faderDone && partsDone && !r.pulledBackFirst && (!tempo || tempo.distance <= 5);

  let focus: string;
  if (r.pulledBackFirst) focus = "You pulled back first. Start each scratch by pushing the record forward on the click.";
  else if (!inTime) focus = `Only ${r.matched} of ${r.expected} strokes could be lined up with the clicks. Try a slower tempo and count along.`;
  else {
    // The stat furthest from its target; earlier in this list wins a tie. In a fader lesson the fader comes first.
    const order: readonly StatKey[] = [...(parts ? PARTS_STATS : []), ...(view ? FADER_STATS[view.style] : []), "tempo", "timing", "evenness", "stroke", "return"];
    const worst = order
      .map(stat)
      .filter((x): x is Stat => x !== undefined)
      .reduce((a, b) => (b.rating > a.rating ? b : a));
    focus = worst.rating === 0 ? "Everything is on target at this tempo. Do it again to prove it, or try the next tempo up." : `${worst.label}: ${advice[worst.key]!()}`;
  }
  const summary: Summary = { complete, headline: complete ? "Take complete." : "Not a full take yet.", focus, stats };
  if (view?.style === "bursts") {
    const { taps, closestMs, reportsPerTap } = view.seen;
    const reports = Math.round(reportsPerTap ?? 0);
    summary.note = taps
      ? `The page saw ${taps} tap${taps === 1 ? "" : "s"}${closestMs === null ? "" : `, the closest two ${Math.round(closestMs)} ms apart`}, with about ${reports} fader report${reports === 1 ? "" : "s"} for each. Taps this quick may not all reach it: if you heard more, trust your ears.`
      : "The page saw no taps. If you heard them, show it where the sound starts (above).";
  }
  return summary;
}
