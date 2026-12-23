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
 * "tick" is for the lesson that is beatmatching: a wooden tick and a plucked
 * note on every beat, with no kick and no bass, so it cannot be mistaken for
 * the "out" loop it is lined up with.
 *
 * No DOM or Web Audio in here: makeLoop returns samples. Ported from
 * docs/spikes/midi-probe/loops.js; `transition-parity.test.ts` holds the two
 * to the same samples.
 */

import type { Side } from "./transition-engine.js";

const TAU = Math.PI * 2;

/** The loops the page can make: the track going out, the one coming in, and the one a tempo is matched with. */
export type LoopName = Side | "tick";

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
 * @param which       which loop to make
 * @returns mono samples, two bars long
 */
export function makeLoop(sampleRate: number, bpm: number, which: LoopName): Float32Array<ArrayBuffer> {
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

  // A short knock well above the kick: two notes that are not in tune, as wood is.
  const wood: Voice = (t) => 0.5 * Math.min(1, t / 0.0008) * Math.exp(-t * 55) * (Math.sin(TAU * 1180 * t) + 0.5 * Math.sin(TAU * 1930 * t));
  const tune = [587.33, 739.99, 880, 739.99, 587.33, 739.99, 987.77, 880];

  // Up and down a D major chord.
  const line = [587.33, 739.99, 880, 739.99, 659.25, 739.99, 880, 987.77];
  for (let b = 0; b < beats; b++) {
    const t = b * beat;
    if (which === "tick") {
      add(t, 0.12, wood);
      add(t, 0.3, pluck(tune[b] ?? 0));
      continue;
    }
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

/**
 * A riff to lay over the outgoing loop, the same length: a different note on
 * every beat of the bar, so a loop getting shorter, an echo or a record
 * running down is heard as a tune changing. The loop on its own is the same
 * on every beat.
 */
export function makeRiff(sampleRate: number, bpm: number): Float32Array<ArrayBuffer> {
  const beat = 60 / bpm;
  const out = new Float32Array(Math.round(8 * beat * sampleRate));
  const notes = [440, 523.25, 659.25, 783.99, 440, 587.33, 659.25, 493.88]; // A minor, a bar and its answer
  notes.forEach((hz, b) => {
    // On the beat and again three quarters through it, softer.
    for (const [at, level] of [
      [b, 0.17],
      [b + 0.75, 0.1],
    ] as const) {
      const from = Math.round(at * beat * sampleRate);
      const n = Math.min(out.length - from, Math.round(0.45 * sampleRate));
      for (let i = 0; i < n; i++) {
        const t = i / sampleRate;
        const voice = Math.sin(TAU * hz * t) + 0.4 * Math.sin(TAU * 2 * hz * t) + 0.2 * Math.sin(TAU * 3 * hz * t);
        out[from + i] = (out[from + i] ?? 0) + level * Math.min(1, t / 0.003) * Math.exp(-t * 8) * voice;
      }
    }
  });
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

/**
 * How much of a track the crossfader lets through. `place` runs from the
 * outgoing track's end (0) to the incoming track's (1), and `cutIn` is how
 * far in from its silent end a track starts to be heard: a sharp contour, so
 * both tracks are full on over all of the middle.
 */
export function crossfaderGain(place: number, side: Side, cutIn: number): number {
  const p = Math.max(0, Math.min(1, place));
  const fromSilent = side === "in" ? p : 1 - p;
  return Math.max(0, Math.min(1, (fromSilent - cutIn) / 0.04));
}

const mod = (x: number, n: number): number => ((x % n) + n) % n;

/** A stretch a track repeats, in beats of the track. */
export interface TrackLoop {
  readonly start: number;
  readonly length: number;
}

/**
 * Where a practice track is playing, as plain data: `place` is how far into
 * the track it was, in beats, at beat `from` of the lesson; `loop` is a
 * stretch it repeats, or null; a track that is not `running` holds its place.
 */
export interface Track {
  readonly from: number;
  readonly place: number;
  readonly loop: TrackLoop | null;
  readonly running: boolean;
}

export const newTrack = (from: number): Track => ({ from, place: 0, loop: null, running: true });

/** How far into the track it is at beat `now`. */
export function trackPlace(track: Track, now: number): number {
  const run = track.place + (track.running ? now - track.from : 0);
  return track.loop ? track.loop.start + mod(run - track.loop.start, track.loop.length) : run;
}

export type LoopButton = "loop" | "loopHalve" | "loopDouble";

const LOOP_FIRST = 4; // beats: the size the lesson asks for in the DJ software
const LOOP_SHORTEST = 1 / 8;
const LOOP_LONGEST = 8;

/** The track after a loop button is pressed at beat `now`. A loop starts on the nearest beat, as with quantize on. */
export function pressLoop(track: Track, button: LoopButton, now: number): Track {
  const place = trackPlace(track, now);
  const next: Track = { ...track, from: now, place };
  if (button === "loop") return { ...next, loop: track.loop ? null : { start: Math.round(place), length: LOOP_FIRST } };
  if (!track.loop) return next;
  const length = track.loop.length * (button === "loopHalve" ? 0.5 : 2);
  return length < LOOP_SHORTEST || length > LOOP_LONGEST ? next : { ...next, loop: { ...track.loop, length } };
}

/** The room the reverb plays in: noise dying away over `seconds`, darker than it starts, the same each time. */
export function makeRoom(sampleRate: number, seconds: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(Math.round(sampleRate * seconds));
  const rand = noise(11);
  let soft = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / out.length;
    soft += (rand() - soft) * (0.6 - 0.45 * t);
    out[i] = soft * Math.min(1, i / (0.004 * sampleRate)) * Math.exp(-6.9 * t); // down 60 dB by the end
  }
  return out;
}
