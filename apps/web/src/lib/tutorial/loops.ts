/**
 * Two short loops to blend, made in code so the page needs no audio files,
 * and the mixer law that plays them.
 *
 * "out" has a bass on the offbeats and a closed hi-hat; "in" has a rolling
 * bass on the sixteenths, an open hat and a plucked line on top, so it is
 * heard with its bass EQ turned off and the swap is easy to hear. Both are
 * two bars long, on the same kick, so they stay in time with each other: the
 * lesson is the blend, not beatmatching.
 *
 * No DOM or Web Audio in here: makeLoop returns samples. Ported from
 * docs/spikes/midi-probe/loops.js; `transition-parity.test.ts` holds the two
 * to the same samples.
 */

import type { Side } from "./transition-engine.js";

const TAU = Math.PI * 2;

type Voice = (seconds: number) => number;

/** A repeatable noise, so a loop is the same every time it is made. */
function noise(seed: number): () => number {
  let x = seed >>> 0;
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 2 ** 31 - 1;
  };
}

/**
 * @param sampleRate  of the audio context
 * @param bpm         the lesson's tempo
 * @param which       the track going out, or the one coming in
 * @returns mono samples, two bars long
 */
export function makeLoop(sampleRate: number, bpm: number, which: Side): Float32Array<ArrayBuffer> {
  const beat = 60 / bpm;
  const beats = 8;
  const length = Math.round(beats * beat * sampleRate);
  const out = new Float32Array(length);
  const rand = noise(which === "in" ? 7 : 3);

  const add = (start: number, seconds: number, voice: Voice) => {
    const from = Math.round(start * sampleRate);
    const n = Math.min(length - from, Math.round(seconds * sampleRate));
    for (let i = 0; i < n; i++) out[from + i] = (out[from + i] ?? 0) + voice(i / sampleRate);
  };
  const kick: Voice = (t) => {
    // A falling sine: 130 Hz down to 48 Hz, with the phase summed so it stays smooth.
    const f0 = 130;
    const f1 = 48;
    const k = 18;
    const phase = TAU * (f1 * t + ((f0 - f1) / k) * (1 - Math.exp(-k * t)));
    return 0.9 * Math.sin(phase) * Math.exp(-t * 7);
  };
  const bass =
    (hz: number, decay: number): Voice =>
    (t) => {
      const env = Math.min(1, t / 0.004) * Math.exp(-t * decay);
      return 0.42 * env * (Math.sin(TAU * hz * t) + 0.45 * Math.sin(TAU * 2 * hz * t) + 0.2 * Math.sin(TAU * 3 * hz * t));
    };
  let last = 0;
  const hat =
    (decay: number, level: number): Voice =>
    (t) => {
      // Noise less its own last value: only the top end is left.
      const n = rand();
      const hi = n - last;
      last = n;
      return level * hi * Math.exp(-t * decay);
    };
  const pluck =
    (hz: number): Voice =>
    (t) =>
      0.16 * Math.min(1, t / 0.002) * Math.exp(-t * 9) * (Math.sin(TAU * hz * t) + 0.3 * Math.sin(TAU * 2 * hz * t));

  // Up and down a D major chord.
  const line = [587.33, 739.99, 880, 739.99, 659.25, 739.99, 880, 987.77];
  for (let b = 0; b < beats; b++) {
    const t = b * beat;
    add(t, 0.5, kick);
    if (which === "out") {
      add(t + beat / 2, beat * 0.45, bass(55, 6)); // A, on the offbeat
      add(t + beat / 2, 0.05, hat(90, 0.22));
    } else {
      for (const s of [1, 2, 3]) add(t + (s * beat) / 4, beat * 0.22, bass(73.42, 14)); // D, rolling between the kicks
      add(t + beat / 2, 0.2, hat(18, 0.16));
      add(t + (3 * beat) / 4, 0.4, pluck(line[b] ?? 0));
    }
  }
  return out;
}

/** A channel fader's place (0 to 1) as a gain: a curve like an audio taper, silent at the bottom. */
export const faderGain = (place: number): number => Math.max(0, Math.min(1, place)) ** 2;

/**
 * An EQ knob's place as a shelf gain in dB: 0 at the centre, down to -30 at
 * fully left, up to +6 at fully right. The real mixer's EQ may differ; the
 * page only needs the bass to go when the knob goes left.
 */
export function eqDb(place: number, centre: number): number {
  const p = Math.max(0, Math.min(1, place));
  return p <= centre ? -30 * (1 - p / centre) : (6 * (p - centre)) / (1 - centre);
}

/** One filter, as Web Audio names it. */
export interface FilterSetting {
  readonly type: "lowpass" | "highpass";
  /** In Hz. */
  readonly frequency: number;
}

/**
 * A filter knob's place as a filter, like the mixer's one-knob filter: off in
 * a small band round the centre detent, a low-pass closing from 20 kHz to
 * 80 Hz as it turns left, and a high-pass opening from 20 Hz to 6 kHz as it
 * turns right. Off is a low-pass at 20 kHz, so the page can keep one filter
 * and change its type. The real mixer's curve may differ; the page only
 * needs the bass to go when the knob goes right.
 */
export function filterSetting(place: number, centre: number): FilterSetting {
  const p = Math.max(0, Math.min(1, place));
  const dead = 0.03;
  if (p < centre - dead) {
    const closed = (centre - dead - p) / (centre - dead);
    return { type: "lowpass", frequency: 20000 * (80 / 20000) ** closed };
  }
  if (p > centre + dead) {
    const open = (p - centre - dead) / (1 - centre - dead);
    return { type: "highpass", frequency: 20 * (6000 / 20) ** open };
  }
  return { type: "lowpass", frequency: 20000 };
}
