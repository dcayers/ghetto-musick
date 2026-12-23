import type { FaderCal, FaderSample, PlatterSample } from "./scratch-engine.js";
import type { LaneKey, LaneSample } from "./transition-engine.js";

/**
 * Careless hands, for the tests that play the same messy take through the
 * app's scoring and the spike's. Every mistake comes from a seeded random
 * number, so a take is the same on every run.
 */

/** A small seeded random number generator (mulberry32). */
function randomFrom(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** A few seeds' worth of numbers with the helpers a careless hand needs. */
export function hand(seed: number) {
  const next = randomFrom(seed);
  return { next, between: (lo: number, hi: number) => lo + (hi - lo) * next(), chance: (p: number) => next() < p };
}
export type Hand = ReturnType<typeof hand>;

/** An example a record hand and a fader hand can follow: a scratch lesson, or a routine of them. */
interface RecordExample {
  readonly beats: number;
  readonly strokeDegrees: number;
  position(beat: number): number;
  faderOpen(beat: number): boolean;
}

/** The record and the crossfader, played with habits that last the whole take and mistakes that last one stroke. */
export function messyScratch(lesson: RecordExample, h: Hand, beatMs: number): { samples: PlatterSample[]; faderSamples: FaderSample[]; cal: FaderCal } {
  // Some habits last the whole take, and some mistakes are one stroke's.
  const stroke = h.between(0.6, 1.3);
  const late = h.between(-0.12, 0.12);
  const tempo = h.chance(0.3) ? h.between(0.94, 1.06) : 1;
  const wobble = h.chance(0.5) ? h.between(0, 0.08) : 0;
  const rest = h.chance(0.3) ? h.between(0, 0.3) : 0;
  const lag = h.between(-0.08, 0.08);
  const shutPlace = h.chance(0.2) ? h.between(0.85, 0.96) : 1;
  const miss = h.chance(0.5) ? h.between(0, 0.6) : 0;
  const extra = h.chance(0.4) ? h.between(0, 0.4) : 0;
  const smooth = h.chance(0.3); // plays the baby scratch's record whatever the lesson's
  const left = h.chance(0.5);
  const cal: FaderCal = { closedEnd: left ? 0 : 1, cutIn: h.between(0.02, 0.12), ...(h.chance(0.5) ? { guess: true } : {}) };
  const missed = Array.from({ length: lesson.beats * 2 + 2 }, () => h.chance(miss));
  const added = Array.from({ length: lesson.beats * 2 + 2 }, () => (h.chance(extra) ? h.between(0, 0.4) : null));

  const samples: PlatterSample[] = [];
  const faderSamples: FaderSample[] = [];
  let last: number | null = null;
  for (let beat = -0.1; beat <= lesson.beats + 0.3; beat += 3 / beatMs) {
    const own = (beat - late) * tempo + wobble * Math.sin(beat * 2.7);
    // Resting at the turns: time stands still for a moment on every half beat.
    const turn = Math.round(own * 2) / 2;
    const held = Math.abs(own - turn) < rest / 2 ? turn : own;
    const place = held < 0 || held > lesson.beats ? 0 : smooth ? (lesson.strokeDegrees * (1 - Math.cos(2 * Math.PI * held))) / 2 : lesson.position(held);
    samples.push({ beat, deg: Math.round(place * stroke * 10) / 10 });

    const half = Math.max(0, Math.floor((own - lag) * 2));
    let open = lesson.faderOpen(own - lag);
    if (missed[half]) open = lesson.faderOpen(-1);
    const from = added[half];
    if (typeof from === "number" && (own - lag) * 2 - half > from && (own - lag) * 2 - half < from + 0.12) open = !open;
    const value = Math.round((open ? 0.8 : shutPlace) * 127) / 127;
    if (value !== last) faderSamples.push({ beat, value: left ? 1 - value : value });
    last = value;
  }
  return { samples, faderSamples: h.chance(0.05) ? [] : faderSamples, cal };
}

/** An example for the mixer: a transition, or a chain of them. */
interface MixerExample {
  readonly beats: number;
  readonly laneKeys: readonly LaneKey[];
  at(lane: LaneKey, beat: number): number;
  startAt(lane: LaneKey): number;
}

/** Every fader and knob of a transition: late, short of the way, or left alone. */
export function messyLanes(lesson: MixerExample, h: Hand): Partial<Record<LaneKey, LaneSample[]>> {
  const lanes: Partial<Record<LaneKey, LaneSample[]>> = {};
  for (const key of lesson.laneKeys) {
    const late = h.between(-2, 2) * h.next();
    const short = h.chance(0.15) ? h.between(0.3, 1) : 1;
    const still = h.chance(0.1);
    const samples: LaneSample[] = [];
    let last = -1;
    if (h.chance(0.8)) samples.push({ beat: -4, value: lesson.startAt(key), seed: true });
    for (let b = -4; b <= lesson.beats + 0.2; b += 0.02) {
      const start = lesson.startAt(key);
      const at = still ? start : start + (lesson.at(key, b - late) - start) * short;
      const value = Math.round(at * 127) / 127;
      if (value !== last) samples.push({ beat: b, value });
      last = value;
    }
    lanes[key] = samples;
  }
  return lanes;
}
