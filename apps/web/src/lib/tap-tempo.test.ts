import { describe, expect, it } from "vitest";

import {
  PAUSE_MS,
  TAPS_NEEDED,
  addTap,
  doubleTempo,
  halfTempo,
  isUsable,
  readTaps,
  tapText,
  wholeTempoNear,
  type Tap,
} from "./tap-tempo.js";

const beatMsAt = (bpm: number) => 60_000 / bpm;

/** Taps at these moments, with the song nowhere. */
const tapsAt = (moments: readonly number[]): readonly Tap[] =>
  moments.map((atMs) => ({ atMs, songSeconds: null }));

/** So many beats at a tempo, each moved by what `slip` says. */
const along = (bpm: number, count: number, slip: (beat: number) => number = () => 0) =>
  Array.from({ length: count }, (_, beat) => 10_000 + beat * beatMsAt(bpm) + slip(beat));

const bpmOf = (moments: readonly number[]) => readTaps(tapsAt(moments))?.bpm ?? null;

/** The same numbers every run, near enough evenly spread from -1 to 1. */
function wobble(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return (state / 2_147_483_648) * 2 - 1;
  };
}

describe("addTap", () => {
  const tap = (atMs: number): Tap => ({ atMs, songSeconds: null });

  it("adds to a run that is still going", () => {
    expect(addTap([tap(0), tap(500)], tap(1000)).map(({ atMs }) => atMs)).toEqual([0, 500, 1000]);
  });

  it("starts a new run after a pause", () => {
    expect(addTap([tap(0), tap(500)], tap(500 + PAUSE_MS + 1))).toEqual([tap(2501)]);
    expect(addTap([tap(0), tap(500)], tap(500 + PAUSE_MS))).toHaveLength(3);
  });

  it("is not a pause at the slowest tempo there is", () => {
    expect(beatMsAt(40)).toBeLessThan(PAUSE_MS);
  });
});

describe("what taps come to", () => {
  const said = (moments: readonly number[]) => {
    const reading = readTaps(tapsAt(moments));
    return [isUsable(reading), tapText(moments.length, reading)];
  };

  it("asks for more until there is a tempo", () => {
    expect(said([])).toEqual([false, "on every beat"]);
    expect(said(along(128, 1))).toEqual([false, "3 more taps"]);
    expect(said(along(128, 3))).toEqual([false, "1 more tap"]);
    expect(said(along(128, 4))).toEqual([true, "128 BPM from 4 taps"]);
  });

  it("offers no tempo for a key that repeats by itself", () => {
    const tooFast = [false, "too fast for a tempo, tap once on every beat"];
    expect(said([0, 11, 22, 33, 44, 55])).toEqual(tooFast);
    expect(said(along(251, 8))).toEqual(tooFast);
    expect(said(along(250, 8))).toEqual([true, "250 BPM from 8 taps"]);
  });

  it("nor for taps further apart than any beat", () => {
    expect(said(along(39, 5))).toEqual([false, "too slow for a tempo, tap on every beat"]);
    expect(said(along(40, 5))).toEqual([true, "40 BPM from 5 taps"]);
  });

  it("finds the tempo all the same when real taps follow a bounce", () => {
    const reading = readTaps(tapsAt([0, 9, 18, 500, 1000, 1500, 2000, 2500, 3000]));
    expect(isUsable(reading)).toBe(true);
    expect(Math.abs(reading!.bpm - 120)).toBeLessThan(0.5);
  });
});

describe("readTaps", () => {
  it("says nothing for fewer than four taps", () => {
    expect(readTaps([])).toBeNull();
    expect(readTaps(tapsAt(along(128, TAPS_NEEDED - 1)))).toBeNull();
    expect(readTaps(tapsAt(along(128, TAPS_NEEDED)))).not.toBeNull();
  });

  it.each([40, 87.5, 120, 128, 174, 250])("reads steady taps at %s exactly", (bpm) => {
    expect(bpmOf(along(bpm, 4))).toBe(bpm);
    expect(bpmOf(along(bpm, 32))).toBe(bpm);
  });

  it("gives a tenth and no more", () => {
    expect(bpmOf(along(127.94, 16))).toBe(127.9);
  });

  it("lets every steady tap count, and not only the first and the last", () => {
    // Thirty milliseconds late to start. From end to end that is 129.2.
    const late = along(128, 8, (beat) => (beat === 0 ? 30 : 0));
    const ends = 60_000 / ((late.at(-1)! - late[0]!) / 7);
    expect(ends).toBeGreaterThan(129);
    expect(Math.abs(bpmOf(late)! - 128)).toBeLessThan(0.8);
  });

  it("leaves out a late tap, wherever it is", () => {
    for (let late = 0; late < 8; late += 1) {
      expect(bpmOf(along(128, 8, (beat) => (beat === late ? 150 : 0))), `tap ${late}`).toBe(128);
    }
  });

  it("leaves out one that is nearly a whole beat late", () => {
    expect(bpmOf(along(120, 10, (beat) => (beat === 4 ? 330 : 0)))).toBe(120);
  });

  it("counts a beat the DJ missed as a gap and not as a slower tempo", () => {
    expect(bpmOf(along(126, 12).filter((_, beat) => beat !== 5 && beat !== 8))).toBe(126);
  });

  it("is not thrown by a finger that bounces", () => {
    const moments = along(128, 10);
    expect(bpmOf([...moments.slice(0, 6), moments[5]! + 70, ...moments.slice(6)])).toBe(128);
  });

  it("is within a third of a beat per minute on average, from a hand that wobbles", () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const next = wobble(seed);
      const bpm = bpmOf(along(128, 16, () => next() * 30))!;
      expect(Math.abs(bpm - 128), `hand ${seed}`).toBeLessThan(1.2);
    }
    const all = Array.from({ length: 200 }, (_, index) => {
      const next = wobble(index + 1);
      return Math.abs(bpmOf(along(128, 16, () => next() * 30))! - 128);
    });
    expect(all.reduce((sum, miss) => sum + miss, 0) / all.length).toBeLessThan(0.33);
  });

  it("keeps count over a long run whose first gap was a poor guess", () => {
    const next = wobble(7);
    expect(Math.abs(bpmOf(along(133.99, 128, () => next() * 25))! - 134)).toBeLessThan(0.11);
  });

  it("starts over after a pause", () => {
    const first = along(90, 6);
    const again = along(128, 6).map((atMs) => atMs + 60_000);
    let taps: readonly Tap[] = [];
    for (const tap of tapsAt([...first, ...again])) taps = addTap(taps, tap);
    expect(taps).toHaveLength(6);
    expect(readTaps(taps)?.bpm).toBe(128);
  });

  it("has no tempo for taps that are all at one moment", () => {
    expect(readTaps(tapsAt([5, 5, 5, 5]))).toBeNull();
  });
});

describe("the first beat", () => {
  /** Taps on a song that is this far in when the taps' clock says 0. */
  const heard = (
    moments: readonly number[],
    songAtZero: number,
    isKnown: (tap: number) => boolean = () => true,
  ): readonly Tap[] =>
    moments.map((atMs, index) => ({
      atMs,
      songSeconds: isKnown(index) ? songAtZero + atMs / 1000 : null,
    }));

  it("is where the first tap was in the song", () => {
    // The first tap is ten seconds into the clock, and so 0.42 into the song.
    expect(readTaps(heard(along(128, 8), -9.58))).toEqual({ bpm: 128, firstBeatSeconds: 0.42 });
  });

  it("is put right by the others when the first tap was off", () => {
    const early = along(120, 9, (beat) => (beat === 0 ? -80 : 0));
    expect(readTaps(heard(early, -9.5))).toEqual({ bpm: 120, firstBeatSeconds: 0.5 });
  });

  it("is close with a hand that wobbles", () => {
    for (let seed = 1; seed <= 100; seed += 1) {
      const next = wobble(seed);
      const reading = readTaps(heard(along(124, 16, () => next() * 30), -8))!;
      expect(Math.abs(reading.firstBeatSeconds! - 2), `hand ${seed}`).toBeLessThan(0.04);
    }
  });

  it("is not before the song starts", () => {
    expect(readTaps(heard(along(120, 6), -10.012))?.firstBeatSeconds).toBe(0);
  });

  it("is not known while FlowGraph is not playing the song", () => {
    expect(readTaps(tapsAt(along(120, 8)))?.firstBeatSeconds).toBeNull();
  });

  it("is known when the song's place was, for only some of the taps", () => {
    const taps = heard(along(120, 8), -9.5, (index) => index > 3);
    expect(readTaps(taps)?.firstBeatSeconds).toBe(0.5);
  });

  it("is not said when the song was moved between the taps", () => {
    const before = heard(along(120, 4), -9.5);
    const after = heard(along(120, 8).slice(4), 20);
    expect(readTaps([...before, ...after])).toEqual({ bpm: 120, firstBeatSeconds: null });
  });
});

describe("half, double and whole", () => {
  it("halves and doubles to two decimals", () => {
    expect(halfTempo(174)).toBe(87);
    expect(halfTempo(133.99)).toBe(67);
    expect(doubleTempo(66.99)).toBe(133.98);
    expect(doubleTempo(87.05)).toBe(174.1);
  });

  it("offers the whole number a tempo is close to", () => {
    expect(wholeTempoNear(127.9)).toBe(128);
    expect(wholeTempoNear(128.3)).toBe(128);
    expect(wholeTempoNear(127.7)).toBe(128);
  });

  it("offers nothing on a whole number, or between two", () => {
    expect(wholeTempoNear(128)).toBeNull();
    expect(wholeTempoNear(127.5)).toBeNull();
    expect(wholeTempoNear(127.6)).toBeNull();
  });
});
