import { describe, expect, it } from "vitest";

import {
  FALLBACK_SECONDS,
  SECONDS_PER_BAR,
  assumedDuration,
  laneWidth,
  layoutTimeline,
  longestOverlap,
  playedStretch,
  rulerTicks,
  secondsPerBar,
} from "./timeline-layout.js";
import { MAX_PX_PER_SECOND } from "./timeline-zoom.js";

const entry = (durationSeconds: number | null, mixBarsToNext: number | null = null) => ({
  durationSeconds,
  mixBarsToNext,
});

describe("secondsPerBar", () => {
  it("is four beats at the tempo", () => {
    expect(secondsPerBar(120)).toBe(2);
    expect(secondsPerBar(134)).toBeCloseTo(1.791);
  });

  it("falls back to the estimate when the tempo is unknown or unusable", () => {
    for (const bpm of [null, undefined, 0, -5, Number.NaN]) {
      expect(secondsPerBar(bpm)).toBe(SECONDS_PER_BAR);
    }
  });
});

describe("layoutTimeline", () => {
  it("plays tracks end to end when no mix has a length", () => {
    const layout = layoutTimeline([entry(300), entry(240), entry(420)]);

    expect(layout.slots.map((slot) => slot.startSeconds)).toEqual([0, 300, 540]);
    expect(layout.totalSeconds).toBe(960);
    expect(layout.assumedSeconds).toBeNull();
    expect(layout.approximateFrom).toBeNull();
  });

  it("brings the next track in early by the length of the mix", () => {
    const layout = layoutTimeline([entry(300, 16), entry(240)]);
    const overlap = 16 * SECONDS_PER_BAR;

    expect(layout.slots[0]!.overlapSeconds).toBeCloseTo(overlap);
    expect(layout.slots[1]!.startSeconds).toBeCloseTo(300 - overlap);
    expect(layout.slots[0]!.handoverSeconds).toBeCloseTo(300 - overlap);
    // The total is the sum of the lengths minus each mix.
    expect(layout.totalSeconds).toBe(Math.round(540 - overlap));
  });

  it("counts a mix at the outgoing track's tempo when it is known", () => {
    const layout = layoutTimeline([{ ...entry(300, 16), bpm: 134 }, { ...entry(240), bpm: 65 }]);
    const overlap = (16 * 240) / 134;

    expect(layout.slots[0]!.overlapSeconds).toBeCloseTo(overlap);
    expect(layout.totalSeconds).toBe(Math.round(540 - overlap));
  });

  it("ignores a mix length on the last track, which mixes into nothing", () => {
    const layout = layoutTimeline([entry(300), entry(240, 32)]);
    expect(layout.slots[1]!.overlapSeconds).toBe(0);
    expect(layout.totalSeconds).toBe(540);
  });

  it("never lets a mix swallow more than half of the shorter track", () => {
    // 64 bars is ~124s; the interlude is 90s.
    const layout = layoutTimeline([entry(300, 64), entry(90)]);
    expect(layout.slots[0]!.overlapSeconds).toBe(45);
    expect(layout.slots[1]!.startSeconds).toBe(255);
  });

  it("lays an unknown length out at the median of the known ones, and says so", () => {
    const layout = layoutTimeline([entry(200), entry(null), entry(400), entry(300)]);

    expect(layout.assumedSeconds).toBe(300);
    expect(layout.slots[1]).toMatchObject({ durationSeconds: 300, assumed: true });
    expect(layout.slots[0]!.assumed).toBe(false);
    // Everything from the assumed track's start onward rests on the guess.
    expect(layout.approximateFrom).toBe(200);
    expect(layout.slots[2]!.startSeconds).toBe(500);
  });

  it("falls back to a fixed length when no length in the set is known", () => {
    const layout = layoutTimeline([entry(null), entry(null)]);
    expect(layout.assumedSeconds).toBe(FALLBACK_SECONDS);
    expect(layout.totalSeconds).toBe(FALLBACK_SECONDS * 2);
    expect(layout.approximateFrom).toBe(0);
  });

  it("treats a zero length as unknown, not as a track that takes no time", () => {
    const layout = layoutTimeline([entry(0), entry(300)]);
    expect(layout.slots[0]).toMatchObject({ durationSeconds: 300, assumed: true });
  });

  it("lays out an empty set as nothing", () => {
    expect(layoutTimeline([])).toEqual({
      slots: [],
      totalSeconds: 0,
      assumedSeconds: null,
      approximateFrom: null,
    });
  });
});

describe("assumedDuration", () => {
  it("takes the middle value, or the mean of the middle two", () => {
    expect(assumedDuration([300, 100, 200])).toBe(200);
    expect(assumedDuration([100, 200, 300, 400])).toBe(250);
  });

  it("is not dragged by one very long track", () => {
    expect(assumedDuration([300, 310, 1_200])).toBe(310);
  });
});

describe("longestOverlap", () => {
  it("is half of the shorter track, whichever side that is", () => {
    expect(longestOverlap(300, 90)).toBe(45);
    expect(longestOverlap(90, 300)).toBe(45);
  });
});

describe("laneWidth", () => {
  it("is the set's length at a scale", () => {
    expect(laneWidth(layoutTimeline([entry(300), entry(240)]), 0.5)).toBe(270);
  });
});

describe("rulerTicks", () => {
  it("steps in round minutes and ends on the total", () => {
    // 0.25px/s: a minute is 15px, five is 75px, the first step with room for a time.
    expect(rulerTicks(3_600, 0.25).labels).toEqual([
      0, 300, 600, 900, 1_200, 1_500, 1_800, 2_100, 2_400, 2_700, 3_000, 3_300, 3_600,
    ]);
  });

  it("leaves out the time that would be written over the total's", () => {
    // 600 is 16px from the end, and 570 is far enough.
    const { labels, between } = rulerTicks(616, 2.5);
    expect(labels.at(-1)).toBe(616);
    expect(labels).not.toContain(600);
    expect(labels).toContain(570);
    // Its tick is still there.
    expect(between).toContain(600);
  });

  it("reads in ever shorter steps as it is zoomed in", () => {
    const steps = (pxPerSecond: number) => {
      const { labels, between } = rulerTicks(120, pxPerSecond);
      const all = [...labels, ...between].sort((a, b) => a - b);
      return [labels[1], all[1]];
    };
    expect(steps(8)).toEqual([10, 5]);
    expect(steps(13)).toEqual([5, 5]);
    expect(steps(26)).toEqual([5, 1]);
    expect(steps(40)).toEqual([2, 1]);
    expect(steps(MAX_PX_PER_SECOND)).toEqual([1, 0.5]);
  });

  it("has room for every time it writes and every tick it draws, at any zoom", () => {
    for (let pxPerSecond = 0.05; pxPerSecond <= MAX_PX_PER_SECOND; pxPerSecond *= 1.07) {
      const total = Math.min(5_437, 40_000 / pxPerSecond);
      const { labels, between } = rulerTicks(total, pxPerSecond);
      const least = (times: readonly number[]) =>
        Math.min(...times.slice(1).map((at, index) => (at - times[index]!) * pxPerSecond));
      expect(least(labels)).toBeGreaterThanOrEqual(64 - 1e-6);
      // The end of the set is wherever it is, which can be beside a tick.
      const ticks = [...labels.slice(0, -1), ...between].sort((a, b) => a - b);
      if (ticks.length > 1) expect(least(ticks)).toBeGreaterThanOrEqual(24 - 1e-6);
      expect(labels.length).toBeGreaterThan(1);
    }
  });

  it("draws the same ticks for a stretch as the whole ruler has there", () => {
    const whole = rulerTicks(5_437, MAX_PX_PER_SECOND);
    for (const within of [
      { from: 0, to: 30 },
      { from: 1_234.2, to: 1_260.9 },
      { from: 5_420, to: 5_437 },
    ]) {
      const isIn = (at: number) => at >= within.from && at <= within.to;
      const part = rulerTicks(5_437, MAX_PX_PER_SECOND, within);
      expect(part.labels).toEqual(whole.labels.filter(isIn));
      expect(part.between).toEqual(whole.between.filter(isIn));
      expect(part.labels.length).toBeLessThan(40);
    }
  });

  it("is a single tick for an empty set", () => {
    expect(rulerTicks(0, 1)).toEqual({ labels: [0], between: [] });
  });
});

describe("in and out points", () => {
  const trimmed = (
    durationSeconds: number | null,
    inSeconds: number | null,
    outSeconds: number | null,
    mixBarsToNext: number | null = null,
  ) => ({ durationSeconds, inSeconds, outSeconds, mixBarsToNext, bpm: 120 });

  it("counts a track for the stretch between its points", () => {
    const layout = layoutTimeline([trimmed(300, 30, 250), trimmed(240, null, 200), entry(100)]);

    expect(layout.slots.map((slot) => slot.startSeconds)).toEqual([0, 220, 420]);
    expect(layout.slots.map((slot) => slot.durationSeconds)).toEqual([220, 200, 100]);
    expect(layout.slots[0]).toMatchObject({ inSeconds: 30, audioSeconds: 300, assumed: false });
    expect(layout.totalSeconds).toBe(520);
    expect(layout.approximateFrom).toBeNull();
  });

  it("clamps a mix to half of what plays, not half of the song", () => {
    // 32 bars at 120 BPM is 64s. The second track plays for 40 of its 300.
    const layout = layoutTimeline([trimmed(300, null, null, 32), trimmed(300, 100, 140)]);

    expect(layout.slots[0]!.overlapSeconds).toBe(20);
    expect(layout.slots[1]!.startSeconds).toBe(280);
    expect(layout.totalSeconds).toBe(320);
  });

  it("reads an out point past the end as the end", () => {
    const [slot] = layoutTimeline([trimmed(300, 60, 9000)]).slots;
    expect(slot).toMatchObject({ inSeconds: 60, durationSeconds: 240 });
  });

  it("plays a song whole when its in point leaves nothing of it", () => {
    for (const from of [300, 5000]) {
      const [slot] = layoutTimeline([trimmed(300, from, null)]).slots;
      expect(slot).toMatchObject({ inSeconds: 0, durationSeconds: 300 });
    }
    // As far as the out point, which is still a point inside the song.
    expect(playedStretch(trimmed(300, 200, 100), 360)).toMatchObject({
      inSeconds: 0,
      outSeconds: 100,
    });
  });

  it("never gives a track a length of nothing or less, whatever its points", () => {
    for (const length of [null, 0.5, 300]) {
      for (const from of [null, 0, 299.999, 300, 86_400]) {
        for (const to of [null, 0.001, 300, 86_400]) {
          const [slot] = layoutTimeline([trimmed(length, from, to)]).slots;
          expect(slot!.durationSeconds).toBeGreaterThan(0);
        }
      }
    }
  });

  it("knows how long a track of unknown length plays once it has an out point", () => {
    const layout = layoutTimeline([trimmed(null, 30, 200), entry(300)]);

    expect(layout.slots[0]).toMatchObject({ durationSeconds: 170, assumed: false });
    expect(layout.approximateFrom).toBeNull();
    expect(layout.assumedSeconds).toBeNull();
  });

  it("takes an in point off the assumed length, and still calls it an assumption", () => {
    const layout = layoutTimeline([trimmed(null, 30, null), entry(300)]);

    expect(layout.slots[0]).toMatchObject({ inSeconds: 30, durationSeconds: 270, assumed: true });
    expect(layout.approximateFrom).toBe(0);
    expect(layout.assumedSeconds).toBe(300);
  });

  it("assumes a length from whole songs, however little of them plays", () => {
    const layout = layoutTimeline([trimmed(400, 0, 20), entry(null)]);
    expect(layout.slots[1]!.durationSeconds).toBe(400);
  });
});
