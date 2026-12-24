import { describe, expect, it } from "vitest";

import { songGrid } from "./song-grid.js";
import { barLines } from "./timeline-bar-lines.js";

const grid = songGrid([{ positionMs: 500, bpm: 120, beatsUntilNext: null }], 120)!;
const whole = { inSeconds: 0, durationSeconds: 60 };

/** The first line and the distance to the next, out of each layer. */
const read = (background: string | null) =>
  [...(background ?? "").matchAll(/bar-line\) ([\d.]+)px [\d.]+px, transparent [\d.]+px ([\d.]+)px\) (-?[\d.]+)px 0 \/ ([\d.]+)px/g)].map(
    ([, phase, end, left, width]) => ({
      first: Number(left) + Number(phase),
      apart: Number(end) - Number(phase),
      left: Number(left),
      width: Number(width),
    }),
  );

describe("the bar lines behind a waveform", () => {
  it("start at the song's first bar and are a bar apart", () => {
    expect(read(barLines(grid, whole, 8))).toEqual([{ first: 4, apart: 16, left: 0, width: 480 }]);
  });

  it("stay on the music when the song is trimmed", () => {
    // Bars at 0.5, 2.5, 4.5: with three seconds off, the first is at 1.5.
    const trimmed = { inSeconds: 3, durationSeconds: 57 };
    expect(read(barLines(grid, trimmed, 8))[0]!.first).toBe(12);
    // In a box that starts a pixel into the clip, a pixel sooner.
    expect(read(barLines(grid, trimmed, 8, 1))[0]!.first).toBe(11);
  });

  it("are a layer for each tempo, each with its own bars", () => {
    const two = songGrid(
      [
        { positionMs: 500, bpm: 120, beatsUntilNext: 10 },
        { positionMs: 5500, bpm: 60, beatsUntilNext: null },
      ],
      120,
    )!;
    expect(read(barLines(two, whole, 8))).toEqual([
      { first: 4, apart: 16, left: 0, width: 44 },
      // Its first beat is the third of a bar, so its first bar line is two on.
      { first: 60, apart: 32, left: 44, width: 436 },
    ]);
  });

  it("are not drawn closer together than can be told apart", () => {
    expect(barLines(grid, whole, 7)).not.toBeNull();
    expect(barLines(grid, whole, 6.9)).toBeNull();
  });

  it("are not drawn where the bars are not known", () => {
    expect(barLines(songGrid([], 120), whole, 8)).toBeNull();
    expect(barLines(null, whole, 8)).toBeNull();
  });
});
