import { describe, expect, it } from "vitest";
import { beatsFromGridStart, musicalPositionAt, type BeatGridAnchor } from "./beat-grid.js";

/**
 * Musical position — plan §7.2.
 *
 * The steady grid is the common case: one anchor, the first downbeat and the
 * tempo. 120 BPM is used because a beat is exactly 500 ms, so the expected
 * values can be read off without a calculator.
 */

const steady: BeatGridAnchor[] = [{ positionMs: 1000, bpm: 120, beatsUntilNext: null }];

/** 16 beats at 120, then 8 beats at 60, then 90 to the end. */
const changing: BeatGridAnchor[] = [
  { positionMs: 1000, bpm: 120, beatsUntilNext: 16 },
  { positionMs: 9000, bpm: 60, beatsUntilNext: 8 },
  { positionMs: 17_000, bpm: 90, beatsUntilNext: null },
];

describe("musicalPositionAt", () => {
  it("puts the grid's first anchor on bar 1, beat 1", () => {
    expect(musicalPositionAt(steady, 1000)).toEqual({ bar: 1, beat: 1, fraction: 0 });
  });

  it("counts beats within a bar and bars from one", () => {
    expect(musicalPositionAt(steady, 1500)).toEqual({ bar: 1, beat: 2, fraction: 0 });
    expect(musicalPositionAt(steady, 2500)).toEqual({ bar: 1, beat: 4, fraction: 0 });
    expect(musicalPositionAt(steady, 3000)).toEqual({ bar: 2, beat: 1, fraction: 0 });
    // Bar 33 is where a 32-bar intro ends.
    expect(musicalPositionAt(steady, 1000 + 32 * 4 * 500)).toEqual({ bar: 33, beat: 1, fraction: 0 });
  });

  it("gives the fraction of a beat for a position between two", () => {
    expect(musicalPositionAt(steady, 1250)).toEqual({ bar: 1, beat: 1, fraction: 0.5 });
    expect(musicalPositionAt(steady, 2875)).toEqual({ bar: 1, beat: 4, fraction: 0.75 });
  });

  it("puts a position ahead of the first anchor in bar 0 or below", () => {
    // Half a beat early: the "and" of beat 4 in the bar before bar 1.
    expect(musicalPositionAt(steady, 750)).toEqual({ bar: 0, beat: 4, fraction: 0.5 });
    // A whole bar early.
    expect(musicalPositionAt(steady, -1000)).toEqual({ bar: 0, beat: 1, fraction: 0 });
    expect(musicalPositionAt(steady, -1500)).toEqual({ bar: -1, beat: 4, fraction: 0 });
  });

  it("treats a cue within its own rounding of a beat as on it", () => {
    // A grid like a real analysed file's: 422.036 ms in, 133.99 BPM. Its
    // beats fall between milliseconds, and a cue is stored in whole ones.
    const bpm = Math.fround(133.99);
    const uneven: BeatGridAnchor[] = [{ positionMs: 422.036, bpm, beatsUntilNext: null }];
    const beatMs = (beat: number) => 422.036 + (beat * 60_000) / bpm;

    // Beats 72 to 75 are bar 19. Whether the writer rounded the millisecond
    // or cut it off, the cue is that beat — not the tail of the one before.
    for (const [beat, expected] of [[72, 1], [73, 2], [74, 3], [75, 4]] as const) {
      const exact = beatMs(beat);
      expect(Number.isInteger(exact)).toBe(false);
      for (const stored of [Math.round(exact), Math.floor(exact), Math.ceil(exact)]) {
        expect(musicalPositionAt(uneven, stored)).toEqual({ bar: 19, beat: expected, fraction: 0 });
      }
    }
  });

  it("does not quantise: a cue set by hand keeps its distance from the beat", () => {
    // Ten milliseconds late at 120 BPM is a fiftieth of a beat.
    const late = musicalPositionAt(steady, 1510);
    expect(late).toMatchObject({ bar: 1, beat: 2 });
    expect(late?.fraction).toBeCloseTo(0.02, 6);

    // Three milliseconds early is the end of the beat before, and says so.
    const early = musicalPositionAt(steady, 997);
    expect(early).toMatchObject({ bar: 0, beat: 4 });
    expect(early?.fraction).toBeCloseTo(0.994, 6);
  });

  it("follows the tempo through each section of a changing grid", () => {
    // Second section: beats are a second apart, and start at beat 17 = bar 5.
    expect(musicalPositionAt(changing, 9000)).toEqual({ bar: 5, beat: 1, fraction: 0 });
    expect(musicalPositionAt(changing, 11_500)).toEqual({ bar: 5, beat: 3, fraction: 0.5 });
    // Third section starts at beat 25 = bar 7.
    expect(musicalPositionAt(changing, 17_000)).toEqual({ bar: 7, beat: 1, fraction: 0 });
    // Four beats on at 90 BPM is 2 666.67 ms later: bar 8.
    expect(musicalPositionAt(changing, 17_000 + (4 * 60_000) / 90)).toEqual({
      bar: 8,
      beat: 1,
      fraction: 0,
    });
  });

  it("counts a section by its beats, not by its tempo", () => {
    // A section's tempo is derived and can be a float off; its beat count is
    // an integer the grid states. The next section starts where the count
    // says, whatever the arithmetic inside the section drifted to.
    const drifting: BeatGridAnchor[] = [
      { positionMs: 0, bpm: 119.99999, beatsUntilNext: 64 },
      { positionMs: 32_000, bpm: 120, beatsUntilNext: null },
    ];
    expect(musicalPositionAt(drifting, 32_000)).toEqual({ bar: 17, beat: 1, fraction: 0 });
  });

  it("counts in whatever the bar length is", () => {
    expect(musicalPositionAt(steady, 2500, 3)).toEqual({ bar: 2, beat: 1, fraction: 0 });
  });

  it("returns null when there is no grid to place it on", () => {
    expect(musicalPositionAt([], 1000)).toBeNull();
  });

  it("returns null for a grid that cannot place a beat", () => {
    expect(musicalPositionAt([{ positionMs: 0, bpm: 0, beatsUntilNext: null }], 1000)).toBeNull();
    expect(musicalPositionAt(steady, Number.NaN)).toBeNull();
    expect(musicalPositionAt(steady, 1000, 0)).toBeNull();
    // A middle anchor with no beat count: the sections after it are unplaced.
    const broken: BeatGridAnchor[] = [
      { positionMs: 0, bpm: 120, beatsUntilNext: null },
      { positionMs: 8000, bpm: 120, beatsUntilNext: null },
    ];
    expect(musicalPositionAt(broken, 9000)).toBeNull();
    // Before the break it can still answer.
    expect(musicalPositionAt(broken, 500)).toEqual({ bar: 1, beat: 2, fraction: 0 });
  });
});

describe("beatsFromGridStart", () => {
  it("is fractional and continuous across a tempo change", () => {
    expect(beatsFromGridStart(changing, 8999)).toBeCloseTo(15.998, 3);
    expect(beatsFromGridStart(changing, 9000)).toBe(16);
    expect(beatsFromGridStart(changing, 9500)).toBe(16.5);
  });

  it("is negative ahead of the grid", () => {
    expect(beatsFromGridStart(steady, 0)).toBe(-2);
  });
});
