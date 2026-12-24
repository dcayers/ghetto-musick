import { describe, expect, it } from "vitest";

import {
  PEAK_BUCKETS,
  barsForWidth,
  barsPath,
  reducePeaks,
  resamplePeaks,
  type Peaks,
} from "./waveform-peaks.js";

const samples = (...values: number[]) => Float32Array.from(values);

/** A shape whose buckets are given outright, for the resampling. */
function shape(seconds: number, peak: number[], rms: number[] = peak): Peaks {
  return { seconds, peak: Uint8Array.from(peak), rms: Uint8Array.from(rms) };
}

describe("reducing audio to buckets", () => {
  it("keeps each bucket's loudest sample, whichever way it swings, and its power", () => {
    const { peak, rms, seconds } = reducePeaks([samples(1, -1, 0.5, 0, 0, -0.25)], 3, 3);

    expect(seconds).toBe(3);
    expect([...peak]).toEqual([255, 128, 64]);
    // √((0.5² + 0²) / 2) and √((0² + 0.25²) / 2) of full height.
    expect([...rms]).toEqual([255, 90, 45]);
  });

  it("gives every sample to one bucket when they do not divide evenly", () => {
    // Seven into three: 2, 2 and 3. A dropped last sample would lose the 1.
    const { peak } = reducePeaks([samples(0.2, 0, 0.4, 0, 0, 0, 1)], 1, 3);

    expect([...peak]).toEqual([51, 102, 255]);
  });

  it("hears both sides of a stereo file", () => {
    const { peak, rms } = reducePeaks([samples(0, 0, 0, 0), samples(1, 1, 0, 0)], 1, 2);

    expect([...peak]).toEqual([255, 0]);
    // The same power spread over two channels, one of them silent.
    expect([...rms]).toEqual([180, 0]);
  });

  it("tells a sustained passage from one with the same peak and less in it", () => {
    const drop = Array.from({ length: 100 }, (_, index) => (index % 2 === 0 ? 0.9 : -0.9));
    const breakdown = Array.from({ length: 100 }, (_, index) => (index === 50 ? 0.9 : 0.05));
    const { peak, rms } = reducePeaks([samples(...drop, ...breakdown)], 2, 2);

    expect(peak[0]).toBe(peak[1]);
    expect(rms[0]!).toBeGreaterThan(rms[1]! * 5);
  });

  it("fills the height with a quiet master, and leaves near-silence small", () => {
    expect([...reducePeaks([samples(0.25, 0.125)], 1, 2).peak]).toEqual([255, 128]);
    expect([...reducePeaks([samples(0.001, 0.001)], 1, 2).peak]).toEqual([3, 3]);
  });

  it("draws silence as nothing, not as a division by it", () => {
    const { peak, rms } = reducePeaks([new Float32Array(1000)], 1, 10);

    expect([...peak]).toEqual(Array(10).fill(0));
    expect([...rms]).toEqual(Array(10).fill(0));
  });

  it("has a bucket for each sample of a file shorter than the bucket count", () => {
    const { peak } = reducePeaks([samples(1, 0.5, 0.2)], 1);

    expect([...peak]).toEqual([255, 128, 51]);
    expect(reducePeaks([samples()], 0).peak).toHaveLength(0);
    expect(reducePeaks([], 0).peak).toHaveLength(0);
  });

  it("uses the full count for a song", () => {
    expect(reducePeaks([new Float32Array(100_000)], 2).peak).toHaveLength(PEAK_BUCKETS);
  });
});

describe("resampling to the width drawn", () => {
  it("takes the loudest of the buckets under a bar, and their power together", () => {
    const bars = resamplePeaks(shape(4, [255, 51, 0, 102], [153, 204, 0, 0]), 2, null);

    expect(bars.peak).toEqual([1, 0.4]);
    expect(bars.rms[0]).toBeCloseTo(Math.sqrt((0.6 ** 2 + 0.8 ** 2) / 2));
    expect(bars.rms[1]).toBe(0);
  });

  it("repeats buckets when there are more bars than there are of them", () => {
    expect(resamplePeaks(shape(1, [255, 0]), 4, null).peak).toEqual([1, 1, 0, 0]);
  });

  it("keeps each moment at its own time when the library's length is not the file's", () => {
    const loudThenQuiet = shape(10, [255, 255, 51, 51]);

    // The library says twice as long: the file is the first half.
    expect(resamplePeaks(loudThenQuiet, 8, 20).peak).toEqual([1, 1, 0.2, 0.2, 0, 0, 0, 0]);
    // And half as long: only the loud part is under the width.
    expect(resamplePeaks(loudThenQuiet, 2, 5).peak).toEqual([1, 1]);
  });

  it("has nothing to show for a file with nothing in it", () => {
    expect(resamplePeaks(shape(0, []), 3, null).peak).toEqual([0, 0, 0]);
  });

  it("has more bars for more width, and never more than there are buckets", () => {
    expect(barsForWidth(300)).toBe(100);
    expect(barsForWidth(2880)).toBe(960);
    expect(barsForWidth(0)).toBe(1);
    expect(barsForWidth(1_000_000)).toBe(PEAK_BUCKETS);
  });
});

describe("the bars as a path", () => {
  it("is one stroke for each bar, about the middle, inside the box", () => {
    expect(barsPath([1, 0.5, 0], 20)).toBe("M1 1.00V19.00M3 5.50V14.50M5 10.00V10.00");
  });
});
