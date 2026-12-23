/**
 * The maths for the cueing and timing lessons: which button presses a lesson
 * wants and when, how a take's presses compare, and a model of a second
 * track whose tempo follows the player's slider and platter.
 *
 * A press is recorded as { beat, control, on }: the beat that was sounding,
 * the control's role ("deck.pad1", "deck.loop"), and true for down or false
 * for up. The runner decides which deck "deck" is.
 *
 * Beats count from 0 at the first beat after the count-in, so beat 8 is the
 * first beat of bar 3. Offsets are positive when late.
 *
 * No DOM, MIDI or audio here. Ported from docs/spikes/midi-probe/cue-engine.js
 * and held to it by `cue-parity.test.ts`: change the two together.
 */

export type PadRole = `deck.pad${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`;
/** A button a lesson can score. */
export type CueButton = "deck.startStop" | "deck.loop" | "deck.loopHalve" | PadRole;
/** Any control of the deck a cueing lesson names. */
export type CueControl = CueButton | "deck.platter" | "deck.tempo" | "deck.modeHotCue";

const PADS: readonly PadRole[] = ["deck.pad1", "deck.pad2", "deck.pad3", "deck.pad4", "deck.pad5", "deck.pad6", "deck.pad7", "deck.pad8"];
const BUTTONS: readonly string[] = ["deck.startStop", "deck.loop", "deck.loopHalve", ...PADS];
const isPad = (control: string): boolean => (PADS as readonly string[]).includes(control);

/** The control id in the deck's map for a role, on a lesson practised on `deck`. */
export const deckControl = (role: string, deck: string | number): string => role.replace(/^deck\./, `deck${deck}.`);

/** The role of a control id, or null when it is on the other deck or the mixer. */
export const roleOf = (controlId: string, deck: string | number): string | null =>
  controlId.startsWith(`deck${deck}.`) ? `deck.${controlId.slice(`deck${deck}.`.length)}` : null;

/* ------------------------------------------------------------ the lessons -- */

/** From one beat to another. */
export type Span = readonly [from: number, to: number];
/** [on target, close]: how far off a number can be and still rate as that. */
export type Band = readonly [good: number, close: number];

/** Something that can be seen before a take. */
export type CueCheck =
  /** A knob or slider should rest here. */
  | { readonly control: CueControl; readonly at: number; readonly within: number; readonly hint: string }
  /** This pad-mode button was the last one pressed. */
  | { readonly control: CueControl; readonly is: "padMode"; readonly hint: string }
  /** The platter should not be turning; `show` is the button that stops it. */
  | { readonly control: CueControl; readonly is: "still"; readonly show: CueControl; readonly hint: string };

export interface CueStep {
  readonly text: string;
  readonly checks?: readonly CueCheck[];
  /** Beats: when the lesson is on this step. A step that comes round again has a list of them. */
  readonly during?: Span | readonly Span[];
}

interface CueLessonWords {
  readonly id: string;
  readonly number: number;
  readonly name: string;
  readonly title: string;
  /** "buttons" crops the picture to the buttons under the platter. */
  readonly view?: "buttons";
  readonly bars: number;
  readonly blurb: string;
  readonly steps: readonly CueStep[];
  readonly note: string;
  /** How to run the lesson with DJ software open. */
  readonly serato: string;
  /** What to do after a take with nothing left to fix. */
  readonly nextStep: string;
}

export interface HitSpec {
  readonly beat: number;
  readonly control: CueButton;
  readonly name: string;
  /** How many beats early or late a press can be and still belong to this hit. */
  readonly reach?: number;
  /** The button turns something on and off, so a second press undoes the first. */
  readonly toggle?: boolean;
  /** Wanted, but its timing is not scored (stopping the deck between starts). */
  readonly free?: boolean;
  /** For a lesson that reports each hit: when it should land, in words. */
  readonly target?: string;
  readonly advice?: { readonly missed: string; readonly late: string; readonly early: string };
}
export type Hit = HitSpec & { readonly reach: number; readonly toggle: boolean; readonly free: boolean };

export interface PressAdvice {
  readonly nothing: string;
  readonly otherMode?: string;
  readonly twice?: string;
  readonly stopped?: string;
  readonly wrong?: string;
  readonly double?: string;
  readonly extra: string;
  readonly missed?: string;
  readonly late?: string;
  readonly early?: string;
  readonly uneven?: string;
}

export interface PressLessonSpec extends CueLessonWords {
  /** In time order. */
  readonly hits: readonly HitSpec[];
  /** "each" gives every hit a row of its own on the scorecard. */
  readonly report?: "each";
  readonly countLabel?: string;
  readonly parts?: readonly { readonly label: string; readonly from: number; readonly to: number }[];
  /** How many scored hits must land close for the take to be complete. */
  readonly need: number;
  /** How many extra presses are forgiven. */
  readonly spare: number;
  readonly bands: { readonly timing: Band; readonly even?: Band };
  /** The graph's rows. */
  readonly plot: readonly { readonly title: string; readonly controls: readonly CueButton[] }[];
  readonly advice: PressAdvice;
}

export interface PressLesson extends Omit<PressLessonSpec, "hits"> {
  readonly kind: "presses";
  readonly beats: number;
  readonly hits: readonly Hit[];
  readonly scored: readonly Hit[];
  readonly pads: boolean;
  readonly controls: readonly CueButton[];
  /** Every button a take keeps: with pads, all eight, so a wrong pad can be told from a missed one. */
  readonly listen: readonly CueButton[];
  readonly stepAt: (beat: number) => number;
  /** The next press at a beat: a hit stays "next" until half a beat after it, or halfway to the one that follows. */
  readonly nextAt: (beat: number) => Hit | null;
}

export interface TempoLessonSpec extends CueLessonWords {
  /** What the example's hand does with the slider and the platter. */
  readonly example: {
    readonly bars: number;
    readonly goal: number;
    /** [beat, percent], joined by straight lines. */
    readonly slider: readonly (readonly [beat: number, pct: number])[];
    readonly nudges: readonly { readonly from: number; readonly to: number; readonly beats: number }[];
    readonly says: readonly { readonly from: number; readonly to: number; readonly text: string }[];
  };
  readonly bands: { readonly tempo: Band; readonly apart: Band; readonly worst: Band; readonly time: Band };
  readonly advice: Readonly<Record<"nothing" | "fast" | "slow" | "hunting" | "ahead" | "behind" | "worst" | "time", string>>;
}

/** One moment of the player's track against the steady one. */
export interface DriftSample {
  readonly beat: number;
  /** How much faster the player's track runs, in percent. */
  readonly tempo: number;
  /** Beats the player's track is ahead. */
  readonly apart: number;
}

export interface TempoLesson extends TempoLessonSpec {
  readonly kind: "tempo";
  readonly beats: number;
  readonly exampleBeats: number;
  readonly listen: readonly CueButton[];
  readonly sliderAt: (beat: number) => number;
  /** Beats the example has been nudged by, in all, up to a beat. */
  readonly nudgedBy: (beat: number) => number;
  /** The example's own course, for the graph. */
  readonly course: readonly DriftSample[];
  readonly stepAt: (beat: number) => number;
}

export type CueLesson = PressLesson | TempoLesson;

const isSpan = (during: Span | readonly Span[]): during is Span => typeof during[0] === "number";

/**
 * The step to light in the list at a beat: the one the lesson is in (until a
 * beat after it), or the one that starts within a bar. -1 between steps.
 */
const stepFinder = (steps: readonly CueStep[]) => {
  const times = steps.map((s): readonly Span[] => (!s.during ? [] : isSpan(s.during) ? [s.during] : s.during));
  return (beat: number): number => {
    const now = times.findIndex((t) => t.some(([from, to]) => beat >= from && beat < to + 1));
    return now >= 0 ? now : times.findIndex((t) => t.some(([from]) => beat >= from - 4 && beat < from));
  };
};

/** Build a lesson of button presses. Throws for data that could not be played. */
export function definePressLesson(spec: PressLessonSpec): PressLesson {
  const hits = spec.hits.map((h): Hit => ({ reach: 1, toggle: false, free: false, ...h }));
  hits.forEach((h, i) => {
    if (!BUTTONS.includes(h.control)) throw new Error(`Unknown control "${h.control}"`);
    if (h.beat < (hits[i - 1]?.beat ?? -Infinity)) throw new Error(`Hit ${i + 1} goes back in time`);
    if (h.beat < 0 || h.beat >= spec.bars * 4) throw new Error(`Hit ${i + 1} is outside the lesson`);
  });
  const scored = hits.filter((h) => !h.free);
  if (spec.need > scored.length) throw new Error(`"${spec.id}" needs more hits than it has`);
  const pads = scored.some((h) => isPad(h.control));
  return {
    ...spec,
    kind: "presses",
    beats: spec.bars * 4,
    hits,
    scored,
    pads,
    controls: [...new Set(hits.map((h) => h.control))],
    listen: [...new Set([...hits.map((h) => h.control), ...(pads ? PADS : [])])],
    stepAt: stepFinder(spec.steps),
    nextAt: (beat) =>
      hits.find((h, i) => {
        const after = hits[i + 1];
        return beat < h.beat + Math.min(0.5, after ? (after.beat - h.beat) / 2 : 0.5);
      }) ?? null,
  };
}

/* ---------------------------------------------------------------- presses -- */

/** A button going down (`on`) or up, at the beat that was heard. */
export interface PressEvent {
  readonly beat: number;
  readonly control: CueButton;
  readonly on: boolean;
}

export interface Press {
  readonly beat: number;
  readonly control: CueButton;
  /** When it was let go, or null if it was not. */
  up: number | null;
}

/**
 * The separate presses in a take, in time order. A held button is one press
 * however long it is held or often it repeats "down". An "up" with no "down"
 * is a button held since before the take, and is no press at all.
 */
export function pressesOf(events: readonly PressEvent[]): Press[] {
  const open = new Map<string, Press>();
  const out: Press[] = [];
  for (const e of [...events].sort((a, b) => a.beat - b.beat)) {
    const held = open.get(e.control);
    if (e.on && !held) {
      const p: Press = { beat: e.beat, control: e.control, up: null };
      open.set(e.control, p);
      out.push(p);
    } else if (!e.on && held) {
      held.up = e.beat;
      open.delete(e.control);
    }
  }
  return out;
}

const DOUBLE = 0.75; // beats: a second press of the same button this soon after is a double press
const WRONG_WITHIN = 0.5; // beats: a different pad this near an empty hit is the wrong pad, not an extra
const WARM_UP = -1; // presses before this beat, in the count-in, are trying the button out

/** What the platter did after a Start/Stop press; null when that is not known. */
export type Motor = { readonly went: "up"; readonly ms: number } | { readonly went: "down" } | null;

export type HitState = "hit" | "missed" | "wrong" | "undone";
/** Why a press did not count: a second one undid it, or it stopped a deck that was running. */
export type Undone = "twice" | "stopped" | null;

export interface HitResult {
  readonly beat: number;
  readonly control: CueButton;
  readonly free: boolean;
  readonly state: HitState;
  readonly why: Undone;
  /** What was pressed: another pad, when the state is "wrong". */
  readonly pressed: CueButton | null;
  /** Beats from the hit, positive when late. */
  readonly offset: number | null;
  readonly ms: number | null;
  readonly motor: Motor;
}

export interface PressResult {
  readonly lesson: string;
  readonly bpm: number;
  readonly pressed: number;
  readonly hits: readonly HitResult[];
  readonly extras: readonly { readonly beat: number; readonly control: CueButton; readonly double: boolean }[];
}

interface Found {
  readonly state: HitState;
  readonly why?: Undone;
  readonly press: Press;
  readonly motor?: Motor;
}

/**
 * Compare a take's presses with the lesson.
 *
 * A plain hit (a pad) takes the nearest press of its button; any others are
 * extras. A toggle hit (Start/Stop, Loop) takes every press in its reach
 * together, because each one undoes the last: an odd number leaves it on, and
 * the last press is when it came on; an even number leaves it as it was.
 *
 * `motor` says what the platter did after a Start/Stop press, from
 * `platterAfter`, or null when that is not known.
 */
export function scorePresses(events: readonly PressEvent[], lesson: PressLesson, bpm: number, motor: (press: Press) => Motor = () => null): PressResult {
  const beatMs = 60000 / bpm;
  const presses = pressesOf(events);
  const taken = new Set<Press>();
  const found: (Found | null)[] = lesson.hits.map(() => null);
  const near = (hit: Hit, p: Press) => p.control === hit.control && !taken.has(p) && Math.abs(p.beat - hit.beat) <= hit.reach + 1e-6;

  // Plain hits: the closest pairs first.
  const pairs: { i: number; p: Press; d: number }[] = [];
  lesson.hits.forEach((hit, i) => {
    if (!hit.toggle) for (const p of presses) if (near(hit, p)) pairs.push({ i, p, d: Math.abs(p.beat - hit.beat) });
  });
  for (const { i, p } of pairs.sort((a, b) => a.d - b.d)) {
    if (found[i] || taken.has(p)) continue;
    found[i] = { state: "hit", press: p };
    taken.add(p);
  }

  // Toggles: every press in reach belongs to the nearest hit on that button.
  const zones: { hit: Hit; presses: Press[] }[] = lesson.hits.map((hit) => ({ hit, presses: [] }));
  for (const p of presses) {
    let best: { hit: Hit; presses: Press[] } | null = null;
    for (const zone of zones) {
      if (zone.hit.toggle && near(zone.hit, p) && (!best || Math.abs(p.beat - zone.hit.beat) < Math.abs(p.beat - best.hit.beat))) best = zone;
    }
    best?.presses.push(p);
  }
  // A very late press for one hit can fall in the next one's reach: if the earlier one had none, it was that.
  zones.forEach((zone, i) => {
    if (!zone.hit.toggle || zone.presses.length < 2 || zone.presses.length % 2 === 1) return;
    const earlier = zones.slice(0, i).reverse().find((z) => z.hit.control === zone.hit.control);
    if (!earlier || earlier.presses.length > 0) return;
    const first = zone.presses.shift();
    if (first) earlier.presses.push(first);
  });
  const extras: Press[] = [];
  zones.forEach((zone, i) => {
    const on = zone.presses.length % 2 === 1;
    const press = on ? zone.presses[zone.presses.length - 1] : zone.presses[0];
    if (!press) return;
    const after = zone.hit.free ? null : motor(press);
    // The platter is better evidence than counting: a press that stopped a running deck did not start it.
    const undone: Undone = after?.went === "down" ? "stopped" : on ? null : "twice";
    found[i] = { state: undone ? "undone" : "hit", why: undone, press, motor: after };
    for (const p of zone.presses) {
      taken.add(p);
      if (p !== press) extras.push(p);
    }
  });

  // A different pad where one was missed.
  lesson.hits.forEach((hit, i) => {
    if (found[i] || !isPad(hit.control)) return;
    const [p] = presses
      .filter((x) => !taken.has(x) && isPad(x.control) && Math.abs(x.beat - hit.beat) <= WRONG_WITHIN)
      .sort((a, b) => Math.abs(a.beat - hit.beat) - Math.abs(b.beat - hit.beat));
    if (!p) return;
    found[i] = { state: "wrong", press: p };
    taken.add(p);
  });

  for (const p of presses) if (!taken.has(p) && p.beat >= WARM_UP) extras.push(p);
  const isDouble = (p: Press) => presses.some((q) => q !== p && q.control === p.control && Math.abs(q.beat - p.beat) <= DOUBLE);

  return {
    lesson: lesson.id,
    bpm,
    pressed: presses.filter((p) => p.beat >= WARM_UP).length,
    hits: lesson.hits.map((hit, i): HitResult => {
      const f = found[i] ?? null;
      const offset = f ? f.press.beat - hit.beat : null;
      return {
        beat: hit.beat,
        control: hit.control,
        free: hit.free,
        state: f?.state ?? "missed",
        why: f?.why ?? null,
        pressed: f?.press.control ?? null,
        offset,
        ms: offset === null ? null : offset * beatMs,
        motor: f?.motor ?? null,
      };
    }),
    extras: extras.sort((a, b) => a.beat - b.beat).map((p) => ({ beat: p.beat, control: p.control, double: isDouble(p) })),
  };
}

/* ------------------------------------------------------------ the platter -- */

/** Ticks a platter sends in a second at 33 1/3 rpm: 3,600 a turn. */
export const TICKS_PER_SECOND = 2000;
const TURNING = TICKS_PER_SECOND / 2; // faster than this is a motor, not a resting hand

/** The platter's running count at a moment of `performance.now()`. */
export interface PlatterReading {
  readonly ms: number;
  readonly ticks: number;
}

/** The platter's count at a time, between the samples either side; null outside them. */
function ticksAt(history: readonly PlatterReading[], ms: number): number | null {
  const i = history.findIndex((h) => h.ms >= ms);
  const b = history[i];
  if (!b) return null;
  if (b.ms === ms) return b.ticks;
  const a = history[i - 1];
  return a ? a.ticks + ((b.ticks - a.ticks) * (ms - a.ms)) / (b.ms - a.ms) : null;
}
/** Ticks a second between two times; null when the samples do not cover them. */
function speedBetween(history: readonly PlatterReading[], from: number, to: number): number | null {
  const a = ticksAt(history, from);
  const b = ticksAt(history, to);
  return a === null || b === null ? null : ((b - a) * 1000) / (to - from);
}

/**
 * What the platter did after a Start/Stop press at `ms`: went up, with how
 * long it took to reach 90% of its running speed, went down, or null when the
 * history does not show either (no platter messages, a hand on it).
 * `history` needs a sample for each change, and one now and then while still.
 */
export function platterAfter(history: readonly PlatterReading[], ms: number): Motor {
  const before = speedBetween(history, ms - 150, ms);
  const later = speedBetween(history, ms + 1000, ms + 1300);
  if (before === null || later === null) return null;
  if (before > TURNING && later < TURNING / 2) return { went: "down" };
  if (before > TURNING / 2 || later < TURNING) return null;
  for (let t = ms; t <= ms + 1000; t += 10) {
    const v = speedBetween(history, t, t + 60);
    if (v !== null && v >= 0.9 * later) return { went: "up", ms: t + 30 - ms };
  }
  return { went: "up", ms: 1000 };
}

export interface NudgeReader {
  /** null until a slider move has shown whether the motor's speed follows the slider. */
  followsSlider: boolean | null;
  /** Ticks a second the platter does by itself; 0 stopped, null while that is being learned. */
  own(): number | null;
  /** Start/Stop was pressed: learn its speed again. */
  disturb(ms: number): void;
  /**
   * Take a reading: the platter's running count, when it was true, and the
   * tempo slider in percent (or null). Returns how far this moved the track,
   * in seconds of music: positive is pushed ahead.
   */
  update(ticks: number, ms: number, sliderPct?: number | null): number;
}

/**
 * Reads nudges from the platter: how far the hand has pushed it on or held it
 * back, over what it does by itself.
 *
 * Whether the motor is running, and whether its speed follows the tempo
 * slider, is not known in advance, so the reader learns the platter's own
 * speed: at the start, after Start/Stop, and after the slider moves. While it
 * learns, nothing counts as a nudge. If the speed did not change with the
 * slider, it stops relearning for it.
 */
export function createNudgeReader(): NudgeReader {
  const WINDOW = 80; // ms the speed is measured over
  const SETTLE = 200; // ms after a disturbance before learning starts
  const LEARN = 400; // ms of steady turning that count as its own speed
  const EVEN = 0.0075; // how nearly the two halves of that must agree
  const DEAD = 0.025; // changes smaller than this are measuring noise
  const HELD = 2000; // ms without moving after which the motor must be off, not held back
  const history: PlatterReading[] = [];
  let own: number | null = null; // ticks a second it does by itself; 0 stopped
  let since = -Infinity; // the last disturbance
  let first: { own: number; slider: number | null } | null = null; // when first learned, to compare after the slider has moved
  let slider: number | null = null;
  let afterSlider = false;
  let movedAt = 0; // when the count last changed
  const reader: NudgeReader = {
    followsSlider: null,
    own: () => own,
    disturb(ms) {
      own = null;
      since = ms;
      first = null;
      afterSlider = false;
    },
    update(ticks, ms, pct = null) {
      if (slider !== null && pct !== null && Math.abs(pct - slider) > 0.05 && own !== 0 && reader.followsSlider !== false) {
        since = ms;
        afterSlider = true;
      }
      slider = pct;
      const last = history[history.length - 1];
      if (last && ms <= last.ms) return 0;
      history.push({ ms, ticks });
      while (history.length > 2 && (history[1]?.ms ?? Infinity) <= ms - LEARN) history.shift();
      if (own === null || since > -Infinity) {
        movedAt = ms;
        const from = ms - LEARN;
        if (from < since + SETTLE) return 0;
        const a = speedBetween(history, from, ms - LEARN / 2);
        const b = speedBetween(history, ms - LEARN / 2, ms);
        if (a === null || b === null) return 0;
        const still = Math.abs(a) < 40 && Math.abs(b) < 40;
        if (!still && (Math.abs(a - b) > EVEN * Math.abs(b) || b < TURNING)) return 0;
        const now = still ? 0 : (a + b) / 2;
        // A slider with no reading counts as centred here, as null does in the spike's arithmetic.
        if (afterSlider && now && first?.own && first.slider !== null && Math.abs((slider ?? 0) - first.slider) >= 2.5) {
          reader.followsSlider = Math.abs(now / first.own - 1) > 0.0125;
        }
        own = now;
        first ??= { own, slider };
        since = -Infinity;
        afterSlider = false;
        return 0;
      }
      // The motor can start or stop without the button (from the laptop): no hand turns a record this evenly, or holds it this long.
      if (last && ticks !== last.ticks) movedAt = ms;
      if (own && ms - movedAt > HELD) own = 0;
      if (own === 0) {
        const a = speedBetween(history, ms - LEARN, ms - LEARN / 2);
        const b = speedBetween(history, ms - LEARN / 2, ms);
        if (a !== null && b !== null && b > TURNING && Math.abs(a - b) <= EVEN * b) own = (a + b) / 2;
      }
      const v = speedBetween(history, ms - Math.max(WINDOW, last ? ms - last.ms : 0), ms);
      if (v === null || !last || Math.abs(v - own) <= DEAD * (own || TICKS_PER_SECOND)) return 0;
      return ((v - own) * (ms - last.ms)) / 1000 / (own || TICKS_PER_SECOND);
    },
  };
  return reader;
}

/* ------------------------------------------------------- matching a tempo -- */

/** The slider is treated as 8% either way, whatever the Range button says: MIDI does not report the range. */
export const SLIDER_RANGE = 8;

/** The tempo slider's value (0 at the top, 8192 at the centre) as percent: positive, toward the bottom, is faster. */
export const sliderPct = (value: number): number => Math.max(-1, Math.min(1, (value - 8192) / 8191)) * SLIDER_RANGE;
export const sliderPlace = (pct: number): number => (8192 + (pct / SLIDER_RANGE) * 8191) / 16383;

/**
 * Where the slider must end for the two tempos to match, different each take
 * so it cannot be learned: 2.5 to 5% from where the slider is, and never near
 * the end of its travel. `rand` returns 0 to 1.
 */
export function pickGoal(fromPct: number, rand: () => number = Math.random): number {
  const away = 2.5 + rand() * 2.5;
  const sides = [fromPct + away, fromPct - away].filter((g) => Math.abs(g) <= SLIDER_RANGE - 1.5);
  // One side always fits: they are at least 5% apart, inside a slider 16% long.
  return sides[Math.min(sides.length - 1, Math.floor(rand() * sides.length))] ?? 0;
}

export interface Chase {
  /**
   * Move on by `beats`, then take the slider and nudges as they are now.
   * Play at `rate` for `catchBeats`, then at `base`.
   */
  step(beats: number, sliderNow: number, nudgeBeats?: number): { readonly rate: number; readonly base: number };
  readonly catchBeats: number;
  /** How much faster the player's track runs than the steady one, in percent, nudges aside. */
  tempo(): number;
  /** Beats the player's track is ahead: 1 means it is a whole beat in front. */
  apart(): number;
}

/**
 * The player's track against the steady one. Both count in beats of the steady
 * track. `wanted` is where the slider and the nudges put it; `played` is where
 * the sound is, which catches up smoothly so a nudge bends the pitch as a
 * record does instead of skipping.
 */
export function createChase({ goal, slider }: { goal: number; slider: number }): Chase {
  const CATCH = 0.25; // beats taken to catch up
  let pct = slider;
  let steady = 0;
  let wanted = 0;
  let played = 0;
  let bend = 0; // extra speed until the catch-up is done
  const ratio = () => (1 + pct / 100) / (1 + goal / 100);
  return {
    step(beats, sliderNow, nudgeBeats = 0) {
      steady += beats;
      wanted += ratio() * beats + nudgeBeats;
      played += ratio() * beats + bend * Math.min(beats, CATCH);
      pct = sliderNow;
      const base = ratio();
      bend = Math.max(-base, Math.min(2 - base, (wanted - played) / CATCH));
      return { rate: base + bend, base };
    },
    catchBeats: CATCH,
    tempo: () => (ratio() - 1) * 100,
    apart: () => played - steady,
  };
}

/** Beats apart as the ear hears it: to the nearest beat, -0.5 to 0.5. */
export const nearestBeat = (beats: number): number => beats - Math.round(beats);

export type CueRating = 0 | 1 | 2;
export const RATINGS = ["on target", "close", "to work on"] as const;
const band = (distance: number, [good, close]: Band): CueRating => (distance <= good ? 0 : distance <= close ? 1 : 2);

/** How the match stands at one moment. */
export interface MatchNow {
  readonly rating: CueRating;
  readonly tempoRating: CueRating;
  readonly gapRating: CueRating;
  readonly gapMs: number;
  /** What the gap is doing. */
  readonly trend: "holding" | "growing" | "closing";
  /** The control to reach for; null once matched. */
  readonly use: "deck.tempo" | "deck.platter" | null;
  readonly say: string;
}

/**
 * How the match stands, for the live picture: how far off the tempo and the
 * beats are, by the same bands a take is scored with, and the one thing to do
 * about it. The tempo comes first: nudging the beats together does not last
 * while they are still sliding apart.
 */
export function matchNow({ tempo, apart }: { tempo: number; apart: number }, lesson: TempoLesson, bpm: number): MatchNow {
  const gapMs = (nearestBeat(apart) * 60000) / bpm;
  const tempoRating = band(Math.abs(tempo), lesson.bands.tempo);
  const gapRating = band(Math.abs(gapMs), lesson.bands.apart);
  const rating = tempoRating > gapRating ? tempoRating : gapRating;
  // The slider does not move the gap, only how fast it changes, so say which way it is going.
  const trend = !tempoRating ? "holding" : gapMs * tempo >= 0 ? "growing" : "closing";
  const now = { rating, tempoRating, gapRating, gapMs, trend } as const;
  if (tempoRating) {
    const little = tempoRating === 1 ? " a touch" : "";
    return {
      ...now,
      use: "deck.tempo",
      say: tempo > 0 ? `Yours is too fast. Slide the tempo up${little}, until the marker is on the green.` : `Yours is too slow. Slide the tempo down${little}, until the marker is on the green.`,
    };
  }
  if (gapRating) {
    return {
      ...now,
      use: "deck.platter",
      say: gapMs > 0 ? "Tempo right: leave the slider. Yours is ahead, so hold the record back lightly." : "Tempo right: leave the slider. Yours is behind, so push the record on lightly.",
    };
  }
  return { ...now, use: null, say: "Matched. Press \"That’s matched\", or see how long it holds." };
}

export interface TempoResult {
  readonly lesson: string;
  readonly bpm: number;
  readonly beats: number;
  /** Swings from clearly fast to clearly slow and back. Not there for a take that ended before it began. */
  readonly passes?: number;
  readonly moved: boolean;
  /** Percent, at the end; null when the take ended before the player's track came in. */
  readonly tempo: number | null;
  readonly apartMs: number | null;
  readonly worst: number | null;
  /** Seconds until the tempo came close and stayed there; null if it did not. */
  readonly settledSec: number | null;
}

export type CueResult = PressResult | TempoResult;

/** Score a take of the tempo lesson, from samples in time order, a few a beat. */
export function scoreTempo(samples: readonly DriftSample[], lesson: TempoLesson, bpm: number): TempoResult {
  const beatMs = 60000 / bpm;
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (!first || !last) return { lesson: lesson.id, bpm, beats: 0, moved: false, tempo: null, apartMs: null, worst: null, settledSec: null };
  // Where the beats sat over the last two beats, round the beat they ended on.
  const tail = samples.filter((s) => s.beat >= last.beat - 2);
  const whole = Math.round(last.apart);
  const mean = tail.reduce((sum, s) => sum + s.apart - whole, 0) / tail.length;
  const close = lesson.bands.tempo[1];
  let settled: number | null = null;
  for (const s of [...samples].reverse()) {
    if (Math.abs(s.tempo) > close) break;
    settled = s.beat;
  }
  // How often the tempo went from clearly fast to clearly slow or back. The
  // first sample is left out: the slider may have moved during the count-in.
  let passes = 0;
  let side = 0;
  for (const s of samples.slice(1)) {
    if (Math.abs(s.tempo) <= close) continue;
    if (side && Math.sign(s.tempo) !== side) passes++;
    side = Math.sign(s.tempo);
  }
  return {
    lesson: lesson.id,
    bpm,
    beats: last.beat,
    passes,
    moved: samples.some((s) => Math.abs(s.tempo - first.tempo) > 0.1),
    tempo: last.tempo,
    apartMs: nearestBeat(mean) * beatMs,
    worst: samples.reduce((m, s) => Math.max(m, Math.abs(s.apart)), 0),
    settledSec: settled === null ? null : (Math.max(0, settled) * beatMs) / 1000,
  };
}

/** Build the tempo lesson. */
export function defineTempoLesson(spec: TempoLessonSpec): TempoLesson {
  const keys = spec.example.slider;
  const [firstKey] = keys;
  if (!firstKey) throw new Error(`"${spec.id}" does not say where the example's slider starts`);
  const sliderAt = (beat: number): number => {
    let [b0, v0] = firstKey;
    if (beat <= b0) return v0;
    for (const [b1, v1] of keys.slice(1)) {
      if (beat <= b1) return b1 === b0 ? v1 : v0 + ((v1 - v0) * (beat - b0)) / (b1 - b0);
      [b0, v0] = [b1, v1];
    }
    return v0;
  };
  const nudgedBy = (beat: number): number =>
    spec.example.nudges.reduce((sum, n) => sum + n.beats * Math.max(0, Math.min(1, (beat - n.from) / (n.to - n.from))), 0);
  // The example's own course, for the graph: the same model a take runs through.
  const chase = createChase({ goal: spec.example.goal, slider: sliderAt(0) });
  const course: DriftSample[] = [{ beat: 0, tempo: chase.tempo(), apart: 0 }];
  const STEP = 0.0625;
  for (let beat = STEP; beat <= spec.example.bars * 4; beat += STEP) {
    chase.step(STEP, sliderAt(beat), nudgedBy(beat) - nudgedBy(beat - STEP));
    course.push({ beat, tempo: chase.tempo(), apart: chase.apart() });
  }
  return { ...spec, kind: "tempo", beats: spec.bars * 4, exampleBeats: spec.example.bars * 4, listen: [], sliderAt, nudgedBy, course, stepAt: stepFinder(spec.steps) };
}

/* --------------------------------------------------------- a looped track -- */

export interface LoopSpan {
  readonly start: number;
  readonly length: number;
}

export interface LoopTrack {
  /** Where the track is, in beats, at a time in beats. */
  at(time: number): number;
  loop(): LoopSpan | null;
  /** Loop On/Off, pressed at `heard` and acted on at `now` (beats). */
  toggle(heard: number, now: number, length: number): void;
  /** Halve the loop; with no loop on, nothing happens. */
  halve(now: number): void;
}

/**
 * Where a track is when loops are set on it. The sound uses it to put a loop's
 * start where the press was heard, not where the sound had got to by the time
 * the message arrived.
 */
export function createLoopTrack(): LoopTrack {
  let anchor = { time: 0, at: 0 };
  let loop: LoopSpan | null = null;
  const at = (time: number): number => {
    const p = anchor.at + (time - anchor.time);
    return loop && p >= loop.start + loop.length ? loop.start + ((p - loop.start) % loop.length) : p;
  };
  return {
    at,
    loop: () => loop,
    toggle(heard, now, length) {
      const start = at(heard);
      const here = at(now);
      loop = loop ? null : { start, length };
      anchor = { time: now, at: here };
    },
    halve(now) {
      if (!loop) return;
      anchor = { time: now, at: at(now) };
      loop = { start: loop.start, length: Math.max(1 / 32, loop.length / 2) };
    },
  };
}

/* --------------------------------------------------- what the player sees -- */

export interface CueStat {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly target: string;
  /** How far from the target, in `unit`; Infinity when there is nothing to measure. */
  readonly distance: number;
  readonly unit: "ms" | "count" | "%" | "beats" | "s" | "";
  /** null for a number that is shown and not scored. */
  readonly rating: CueRating | null;
  readonly missing?: true;
}

export interface CueSummary {
  readonly complete: boolean;
  readonly headline: string;
  /** The one thing to work on. */
  readonly focus: string;
  readonly stats: readonly CueStat[];
}

/** What else came through during a take. */
export interface Heard {
  /** Messages on the pads' channel the map does not know, which is what pads in another mode may send. */
  readonly unknownNotes?: number;
}

const plural = (n: number, word: string, many = `${word}s`): string => `${n} ${n === 1 ? word : many}`;
const quarters = (beats: number): number => Math.round(Math.abs(beats) * 4) / 4;

/** An offset in words: milliseconds while it is small, beats once it is half a beat or more. */
function whenText(ms: number, beatMs: number, onTime: number): string {
  if (Math.abs(ms) <= onTime / 3) return "on the beat";
  const side = ms > 0 ? "late" : "early";
  return Math.abs(ms) >= beatMs / 2 ? `${plural(quarters(ms / beatMs), "beat")} ${side}` : `${Math.round(Math.abs(ms))} ms ${side}`;
}

/** A list of numbers being built: one call per row of the scorecard. */
function statList() {
  const stats: CueStat[] = [];
  const add = (key: string, label: string, value: string, target: string, distance: number, unit: CueStat["unit"], rating: CueRating | null, extra: { missing?: true } = {}) => {
    stats.push({ key, label, value, target, distance, unit, rating, ...extra });
  };
  return { stats, add };
}

/**
 * A take of a press lesson as the player sees it: whether it counts, a few
 * numbers with how near each is, and one thing to work on.
 *
 * Close enough completes a take: `lesson.need` hits within the close band and
 * no more than `lesson.spare` extra presses. Evenness and the parts are shown
 * and coached, but do not hold a take back.
 */
export function summarisePresses(r: PressResult, lesson: PressLesson, heard: Heard = {}): CueSummary {
  const { bands, advice } = lesson;
  const beatMs = 60000 / r.bpm;
  const scored = r.hits.filter((h) => !h.free).map((h, i) => ({ ...h, ms: h.ms ?? 0, spec: lesson.scored[i] }));
  const made = scored.filter((h) => h.state === "hit");
  const right = made.filter((h) => Math.abs(h.ms) <= bands.timing[1]);
  const wrong = scored.filter((h) => h.state === "wrong");
  const undone = scored.filter((h) => h.state === "undone");
  const missed = scored.filter((h) => h.state === "missed");
  const n = scored.length;
  const { stats, add } = statList();

  const mean = made.length ? made.reduce((s, h) => s + h.ms, 0) / made.length : null;
  const spread = mean !== null && made.length >= 3 ? Math.sqrt(made.reduce((s, h) => s + (h.ms - mean) ** 2, 0) / made.length) : null;

  if (lesson.report === "each") {
    scored.forEach((h, i) => {
      const target = h.spec?.target ?? "";
      const label = h.spec?.name ?? "";
      if (h.state === "hit") add(`hit${i}`, label, whenText(h.ms, beatMs, bands.timing[0]), target, Math.abs(h.ms), "ms", band(Math.abs(h.ms), bands.timing));
      else add(`hit${i}`, label, h.state === "undone" ? "pressed twice" : "not pressed", target, Infinity, "ms", 2, { missing: true });
    });
  } else {
    const off = n - right.length;
    add("right", lesson.countLabel ?? "", `${right.length} of ${n}`, `all ${n}`, off, "count", off === 0 ? 0 : right.length >= lesson.need ? 1 : 2);
    for (const part of lesson.parts ?? []) {
      const mine = scored.filter((h) => h.beat >= part.from && h.beat < part.to);
      const ok = mine.filter((h) => right.includes(h)).length;
      add(`part${part.from}`, part.label, `${ok} of ${mine.length}`, `all ${mine.length}`, mine.length - ok, "count", ok === mine.length ? 0 : ok >= mine.length * 0.75 ? 1 : 2);
    }
    if (mean !== null) add("timing", "Timing", whenText(mean, beatMs, bands.timing[0]), "on the beat", Math.abs(mean), "ms", band(Math.abs(mean), bands.timing));
    if (spread !== null && bands.even) add("even", "Evenness", `${Math.round(spread)} ms either way`, `within ${bands.even[0]} ms`, spread, "ms", band(spread, bands.even));
    if (lesson.pads) add("wrong", "Wrong pads", wrong.length ? `${wrong.length}` : "none", "none", wrong.length, "count", band(wrong.length, [0, 2]));
  }
  const extra = r.extras.length;
  const doubles = r.extras.filter((e) => e.double).length;
  add("extra", "Extra presses", extra ? `${extra}${doubles ? ` (${plural(doubles, "double press", "double presses")})` : ""}` : "none", "none", extra, "count", band(extra, [0, lesson.spare]));
  const ups = scored.flatMap((h) => (h.motor?.went === "up" ? [h.motor.ms] : []));
  if (ups.length) add("motor", "Your platter", `up to speed about ${(ups.reduce((s, ms) => s + ms, 0) / ups.length / 1000).toFixed(2)} s after the press`, "shown, not scored", 0, "", null);

  const complete = right.length >= lesson.need && extra <= lesson.spare;
  const none = r.pressed === 0;

  // One thing to work on: what stops the take counting first, then the number furthest off.
  const pickFocus = (): string => {
    if (none) return (heard.unknownNotes ? advice.otherMode : undefined) ?? advice.nothing;
    const options: { level: number; text: string }[] = [];
    const say = (level: number, text: string | undefined) => {
      if (text) options.push({ level, text });
    };
    // The first slip: a double press can turn the starts after it round as well.
    if (undone[0]) say(2.5, undone[0].why === "stopped" ? advice.stopped : advice.twice);
    if (wrong.length) say(wrong.length > n * 0.1 ? 2.4 : 1, advice.wrong);
    if (extra) say(extra > lesson.spare ? 2.3 : 1, doubles >= extra / 2 ? (advice.double ?? advice.extra) : advice.extra);
    if (lesson.report === "each") {
      for (const h of scored) {
        if (h.state === "missed") say(2.6, h.spec?.advice?.missed);
        else if (h.state === "hit") say(band(Math.abs(h.ms), bands.timing), h.ms > 0 ? h.spec?.advice?.late : h.spec?.advice?.early);
      }
    } else {
      if (missed.length) say(missed.length > n - lesson.need ? 2.6 : missed.length > n * 0.1 ? 1.1 : 0.9, advice.missed);
      if (mean !== null) say(band(Math.abs(mean), bands.timing), mean > 0 ? advice.late : advice.early);
      if (spread !== null && bands.even) say(band(spread, bands.even), advice.uneven);
    }
    const [worst] = options.sort((a, b) => b.level - a.level); // stable, so ties keep the order above
    return worst && worst.level > 0 ? worst.text : lesson.nextStep;
  };

  const headline = complete
    ? `Complete: ${right.length === n ? `all ${n}` : `${right.length} of ${n}`} landed on or close to the beat.`
    : none
      ? "No presses came through during that take."
      : `${right.length} of ${n} landed on or close to the beat${right.length >= lesson.need ? `, with ${plural(extra, "extra press", "extra presses")}` : ""}.`;
  return { complete, headline, focus: pickFocus(), stats };
}

/** The same for the tempo lesson. Complete when the tempo and the beats both ended close. */
export function summariseTempo(r: TempoResult, lesson: TempoLesson): CueSummary {
  const { bands, advice } = lesson;
  const beatMs = 60000 / r.bpm;
  const { stats, add } = statList();
  if (r.tempo === null) return { complete: false, headline: "The take ended before your track came in.", focus: advice.nothing, stats };

  const apartMs = r.apartMs ?? 0;
  const worst = r.worst ?? 0;
  const fast = r.tempo > 0;
  const bpmOff = Math.abs((r.tempo / 100) * r.bpm);
  const tempoRating = band(Math.abs(r.tempo), bands.tempo);
  const apartRating = band(Math.abs(apartMs), bands.apart);
  add("tempo", "Tempo at the end", Math.abs(r.tempo) < 0.05 ? "matched" : `${Math.abs(r.tempo).toFixed(1)}% ${fast ? "fast" : "slow"} (${bpmOff.toFixed(1)} BPM)`, `within ${bands.tempo[0]}%`, Math.abs(r.tempo), "%", tempoRating);
  add("apart", "Beats at the end", Math.abs(apartMs) < 10 ? "together" : `yours ${Math.round(Math.abs(apartMs))} ms ${apartMs > 0 ? "ahead" : "behind"}`, `within ${bands.apart[0]} ms`, Math.abs(apartMs), "ms", apartRating);
  const q = quarters(worst);
  add("worst", "Furthest apart", worst < 0.125 ? `${Math.round(worst * beatMs)} ms` : `about ${plural(q, "beat")}`, `within ${bands.worst[0]} beat`, worst, "beats", band(worst, bands.worst));
  if (r.settledSec === null) add("time", "Time to match", "not matched yet", `within ${bands.time[0]} s`, Infinity, "s", 2, { missing: true });
  else add("time", "Time to match", `${Math.round(r.settledSec)} s`, `within ${bands.time[0]} s`, r.settledSec, "s", band(r.settledSec, bands.time));

  const complete = tempoRating <= 1 && apartRating <= 1;
  const options: { level: number; text: string }[] = [
    { level: tempoRating, text: (r.passes ?? 0) >= 4 ? advice.hunting : fast ? advice.fast : advice.slow },
    { level: apartRating, text: apartMs > 0 ? advice.ahead : advice.behind },
    { level: Math.min(1, band(worst, bands.worst)), text: advice.worst },
    { level: Math.min(1, band(r.settledSec ?? Infinity, bands.time)), text: advice.time },
  ];
  const [furthest] = options.sort((a, b) => b.level - a.level);
  const focus = !r.moved ? advice.nothing : furthest && furthest.level > 0 ? furthest.text : lesson.nextStep;
  const headline = complete
    ? "Complete: the two tracks ended close together."
    : !r.moved
      ? "The tempo slider did not move during that take."
      : tempoRating === 2
        ? "The two tempos were still apart at the end."
        : "The tempos were close, but the beats ended apart.";
  return { complete, headline, focus, stats };
}

const isTempoResult = (r: CueResult): r is TempoResult => "settledSec" in r;

/** Either kind of take, by its lesson. Throws when the take is of the other kind. */
export function summarise(result: CueResult, lesson: CueLesson, heard?: Heard): CueSummary {
  if (lesson.kind === "tempo") {
    if (!isTempoResult(result)) throw new Error(`"${lesson.id}" cannot read a take of button presses.`);
    return summariseTempo(result, lesson);
  }
  if (isTempoResult(result)) throw new Error(`"${lesson.id}" cannot read a take of the tempo slider.`);
  return summarisePresses(result, lesson, heard);
}
