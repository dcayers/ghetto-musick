import { musicalPositionAt } from "@flowgraph/domain";
import { describe, expect, it } from "vitest";

import {
  barBeatText,
  barsAfter,
  barsIn,
  beatAt,
  lineBy,
  lineFrom,
  beatLengthAt,
  beatsIn,
  beatsOf,
  gridOf,
  nearestLine,
  nextLine,
  positionAt,
  readGrid,
  songGrid,
  stepsOf,
  timeOfBeat,
} from "./song-grid.js";

/** The file this was checked against: 133.99 BPM, first beat at 0:00.422. */
const REAL = [{ positionMs: 422, bpm: 133.99, beatsUntilNext: null }];
/** Eight beats at 120 from 0:00.5, then 100 to the end. */
const TWO = [
  { positionMs: 500, bpm: 120, beatsUntilNext: 8 },
  { positionMs: 4500, bpm: 100, beatsUntilNext: null },
];
const real = songGrid(REAL, 134)!;
const two = songGrid(TWO, 120)!;
const plain = songGrid([], 120)!;

const BEAT = 60 / 133.99;

describe("which beats a song has", () => {
  it("is the grid from its file, whatever tempo the library gives", () => {
    expect(real.isRead).toBe(true);
    expect(beatLengthAt(real, 60)).toBeCloseTo(BEAT, 10);
    expect(songGrid(REAL, null)).toEqual(real);
  });

  it("is its tempo from 0:00 when there is no grid", () => {
    expect(plain).toEqual({
      isRead: false,
      sections: [{ startSeconds: 0, beatSeconds: 0.5, firstBeat: 0 }],
    });
    expect(songGrid(null, 120)).toEqual(plain);
    expect(gridOf(120)).toEqual(plain);
    expect(beatsOf({ bpm: 120 })).toEqual(plain);
    expect(beatsOf({ bpm: 120, grid: real })).toBe(real);
  });

  it("is nothing without either, and steps are then half seconds", () => {
    expect(songGrid([], null)).toBeNull();
    expect(songGrid([], 0)).toBeNull();
    expect(gridOf(null)).toBeNull();
    expect(nearestLine(stepsOf(null), 1.3)).toBe(1.5);
  });

  it("falls back to the tempo for a grid that cannot place a beat", () => {
    expect(songGrid([{ positionMs: 0, bpm: 0, beatsUntilNext: null }], 120)).toEqual(plain);
    // A middle marker that does not say how many beats it lasts.
    expect(readGrid([{ ...TWO[0]!, beatsUntilNext: null }, TWO[1]!])).toBeNull();
    // Two at the same place.
    expect(readGrid([TWO[0]!, { ...TWO[1]!, positionMs: 500 }])).toBeNull();
  });
});

describe("a steady grid whose first beat is not at 0:00", () => {
  it("finds the nearest beat and the nearest bar line", () => {
    expect(nearestLine(real, 0.5)).toBeCloseTo(0.422, 6);
    expect(nearestLine(real, 0.7)).toBeCloseTo(0.422 + BEAT, 6);
    expect(nearestLine(real, 56, "bar")).toBeCloseTo(0.422 + 124 * BEAT, 6);
  });

  it("finds the beat and the bar line either side", () => {
    expect(nextLine(real, 0.6, 1)).toBeCloseTo(0.422 + BEAT, 6);
    expect(nextLine(real, 0.6, -1)).toBeCloseTo(0.422, 6);
    expect(nextLine(real, 0.6, 1, "bar")).toBeCloseTo(0.422 + 4 * BEAT, 6);
    expect(nextLine(real, 0.6, -1, "bar")).toBeCloseTo(0.422, 6);
    // On one, to the millisecond it is stored at, the next is the one after.
    expect(nextLine(real, 0.87, 1)).toBeCloseTo(0.422 + 2 * BEAT, 6);
    expect(nextLine(real, 0.422, 1, "bar")).toBeCloseTo(0.422 + 4 * BEAT, 6);
  });

  it("carries the beats back to the start of the audio", () => {
    expect(nextLine(real, 0.422, -1)).toBeCloseTo(0.422 - BEAT, 6);
    expect(beatAt(real, 0)).toBeCloseTo(-0.422 / BEAT, 6);
    expect(lineFrom(real, 0)).toBeCloseTo(0.422, 6);
    expect(lineBy(real, 1)).toBeCloseTo(0.422 + BEAT, 6);
  });

  it("takes a beat that was stored a hair to the wrong side of a moment as at it", () => {
    // Every beat of it to the millisecond, half of them rounded up and half down.
    for (let beat = 0; beat < 300; beat += 1) {
      const at = 0.422 + beat * BEAT;
      const stored = Math.round(at * 1000) / 1000;
      expect(lineFrom(real, stored)).toBeCloseTo(at, 6);
      expect(lineBy(real, stored)).toBeCloseTo(at, 6);
    }
    // Two milliseconds is not a rounding.
    expect(lineFrom(real, 0.424)).toBeCloseTo(0.422 + BEAT, 6);
    expect(lineBy(real, 0.42)).toBeCloseTo(0.422 - BEAT, 6);
    // Unless that is near enough for what it is asked for.
    expect(lineFrom(real, 0.424, "beat", 0.05)).toBeCloseTo(0.422, 6);
    expect(lineBy(real, 0.42, "beat", 0.05)).toBeCloseTo(0.422, 6);
  });

  it("counts the beats and the bars between two moments", () => {
    expect(beatsIn(real, 0.422, 8 * BEAT)).toBeCloseTo(8, 9);
    expect(barsIn(real, 0.422, 8 * BEAT)).toBeCloseTo(2, 9);
    expect(barsAfter(real, 0.422, 2)).toBeCloseTo(0.422 + 8 * BEAT, 9);
  });

  it("names the bar and the beat", () => {
    expect(barBeatText(real, 55.921)).toBe("bar 32 beat 1");
    expect(barBeatText(real, 33.569)).toBe("bar 19 beat 3");
    // Three milliseconds before the first beat, where the DJ put it by hand.
    expect(barBeatText(real, 0.419)).toBe("bar 1 beat 1");
    expect(barBeatText(real, 0.422 + 4.4 * BEAT)).toBe("bar 2 beat 1.4");
    expect(barBeatText(real, 0)).toBe("before bar 1");
  });
});

describe("a grid in two sections", () => {
  it("has each section's own beats, meeting where the second starts", () => {
    expect(timeOfBeat(two, 7)).toBeCloseTo(4, 9);
    expect(timeOfBeat(two, 8)).toBeCloseTo(4.5, 9);
    expect(timeOfBeat(two, 9)).toBeCloseTo(5.1, 9);
    expect(nearestLine(two, 4.3)).toBeCloseTo(4.5, 9);
    expect(nextLine(two, 4.5, 1)).toBeCloseTo(5.1, 9);
    expect(nextLine(two, 4.5, -1)).toBeCloseTo(4, 9);
    expect(nextLine(two, 4.6, 1, "bar")).toBeCloseTo(6.9, 9);
    expect(beatLengthAt(two, 1)).toBeCloseTo(0.5, 9);
    expect(beatLengthAt(two, 10)).toBeCloseTo(0.6, 9);
  });

  it("counts across the change", () => {
    expect(beatsIn(two, 3.5, 2.2)).toBeCloseTo(4, 9);
    expect(barsAfter(two, 3.5, 1)).toBeCloseTo(5.7, 9);
    expect(barBeatText(two, 4.5)).toBe("bar 3 beat 1");
    expect(barBeatText(two, 6.9)).toBe("bar 4 beat 1");
  });
});

describe("a song with only a tempo", () => {
  it("is counted from 0:00 just as it was before there were grids", () => {
    for (const bpm of [87.5, 120, 128, 133.99]) {
      const step = 240 / bpm / 4;
      const grid = gridOf(bpm)!;
      for (const seconds of [0, 0.26, 17.3, 95.123, 301.9]) {
        expect(nearestLine(grid, seconds)).toBe(Math.round(seconds / step) * step);
        expect(beatsIn(grid, seconds, 12.5)).toBe(12.5 / step);
      }
    }
  });

  it("does not claim to know which bar anything is in", () => {
    expect(barBeatText(plain, 8)).toBeNull();
    expect(barBeatText(120, 8)).toBeNull();
    expect(barBeatText(null, 8)).toBeNull();
  });
});

it("agrees with the position the API gives a cue", () => {
  for (const [markers, grid] of [[REAL, real], [TWO, two]] as const) {
    for (const ms of [0, 419, 422, 499, 4499, 4500, 5100, 33_569, 55_921, 180_007]) {
      const ours = positionAt(grid, ms / 1000);
      const theirs = musicalPositionAt(markers, ms)!;
      expect([ours.bar, ours.beat], `${ms} ms`).toEqual([theirs.bar, theirs.beat]);
      expect(ours.fraction).toBeCloseTo(theirs.fraction, 6);
    }
  }
});
