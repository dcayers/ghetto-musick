import { describe, expect, it } from "vitest";

import { OLDEST_READING_MS, SLOWEST_ANSWER_MS, placeAt, readingFrom } from "./song-reading.js";
import { addTap, readTaps, type Tap } from "./tap-tempo.js";

describe("readingFrom", () => {
  it("puts the place half-way between the question and the answer", () => {
    expect(readingFrom(12, 1000, 1300)).toEqual({ songSeconds: 12, atMs: 1150 });
  });

  it("is nothing when the answer was too slow to say when it was true", () => {
    expect(readingFrom(12, 1000, 1000 + SLOWEST_ANSWER_MS)).not.toBeNull();
    expect(readingFrom(12, 1000, 1001 + SLOWEST_ANSWER_MS)).toBeNull();
  });
});

describe("placeAt", () => {
  const reading = { songSeconds: 12, atMs: 1000 };

  it("carries the song on from the last reading", () => {
    expect(placeAt(reading, 1000)).toBe(12);
    expect(placeAt(reading, 3500)).toBeCloseTo(14.5);
  });

  it("does not guess from an old reading, or from none", () => {
    expect(placeAt(reading, 1000 + OLDEST_READING_MS)).not.toBeNull();
    expect(placeAt(reading, 1001 + OLDEST_READING_MS)).toBeNull();
    expect(placeAt(reading, 999)).toBeNull();
    expect(placeAt(null, 1000)).toBeNull();
  });
});

describe("tapping along to a song that is only asked about", () => {
  /** Sixteen beats at 120 from 0:10 of the song, with a new answer part of the way. */
  const taps = (secondIsOffBy: number) => {
    // The song was at 0:00 when the clock said 0, by the first answer.
    const first = readingFrom(8.1, 8000, 8200);
    const second = readingFrom(13.1 + secondIsOffBy, 13_000, 13_200);
    let run: readonly Tap[] = [];
    for (let beat = 0; beat < 16; beat += 1) {
      const atMs = 10_000 + beat * 500;
      run = addTap(run, { atMs, songSeconds: placeAt(atMs < 13_200 ? first : second, atMs) });
    }
    return run;
  };

  it("finds the first beat", () => {
    expect(readTaps(taps(0))).toEqual({ bpm: 120, firstBeatSeconds: 10 });
  });

  it("stays close when two answers do not quite agree", () => {
    const { firstBeatSeconds } = readTaps(taps(0.12))!;
    expect(Math.abs(firstBeatSeconds! - 10)).toBeLessThanOrEqual(0.12);
  });

  it("says nothing of the first beat when they disagree by more than that", () => {
    expect(readTaps(taps(0.6))).toEqual({ bpm: 120, firstBeatSeconds: null });
  });
});
