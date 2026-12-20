import { describe, expect, it } from "vitest";

import {
  CARD_GAP,
  FALLBACK_SECONDS,
  MAX_PX_PER_SECOND,
  MIN_PX_PER_SECOND,
  SECONDS_PER_BAR,
  assumedDuration,
  cardBox,
  fitScale,
  laneWidth,
  layoutTimeline,
  mixCentreX,
  rulerTicks,
} from "./timeline-layout.js";

const entry = (durationSeconds: number | null, mixBarsToNext: number | null = null) => ({
  durationSeconds,
  mixBarsToNext,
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
    // The total agrees with setDuration's estimate: the sum minus each mix.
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

describe("cardBox", () => {
  it("runs from the track's start to the next track's entry, less the gap", () => {
    const layout = layoutTimeline([entry(300), entry(240)]);
    expect(cardBox(layout.slots[0]!, 0.5, false)).toEqual({ x: 0, width: 150 - CARD_GAP });
    expect(cardBox(layout.slots[1]!, 0.5, true)).toEqual({ x: 150, width: 120 });
  });

  it("is sized by duration: twice the length is twice the width", () => {
    const layout = layoutTimeline([entry(200), entry(400), entry(100)]);
    const first = cardBox(layout.slots[0]!, 1, false);
    const second = cardBox(layout.slots[1]!, 1, false);
    expect(second.width + CARD_GAP).toBe(2 * (first.width + CARD_GAP));
  });

  it("places each card from its own start time, so rounding never accumulates", () => {
    // 19 tracks of 301s at a scale that rounds every width.
    const layout = layoutTimeline(Array.from({ length: 20 }, () => entry(301)));
    const last = cardBox(layout.slots[19]!, 0.37, true);
    expect(last.x).toBe(Math.round(19 * 301 * 0.37));
    expect(last.x + last.width).toBe(laneWidth(layout, 0.37));
  });
});

describe("mixCentreX", () => {
  it("sits in the middle of the overlap", () => {
    const layout = layoutTimeline([entry(300, 10), entry(300)]);
    const slot = layout.slots[0]!;
    expect(mixCentreX(slot, 1)).toBe(
      Math.round(slot.handoverSeconds + (10 * SECONDS_PER_BAR) / 2),
    );
  });

  it("sits on the boundary when nothing overlaps", () => {
    const layout = layoutTimeline([entry(300), entry(300)]);
    expect(mixCentreX(layout.slots[0]!, 0.5)).toBe(150);
  });
});

describe("fitScale", () => {
  it("fits the set to the space it has", () => {
    expect(fitScale(3_600, 1_800)).toBe(0.5);
  });

  it("stops at a floor and lets the lane scroll instead of crushing cards", () => {
    expect(fitScale(4 * 3_600, 1_000)).toBe(MIN_PX_PER_SECOND);
  });

  it("stops at a ceiling so one track is not a wall", () => {
    expect(fitScale(300, 2_000)).toBe(MAX_PX_PER_SECOND);
  });

  it("answers the floor for nothing to fit", () => {
    expect(fitScale(0, 1_000)).toBe(MIN_PX_PER_SECOND);
    expect(fitScale(600, 0)).toBe(MIN_PX_PER_SECOND);
  });
});

describe("rulerTicks", () => {
  it("steps in round minutes and ends on the total", () => {
    // 0.25px/s: a minute is 15px, five is 75px — the first step past 64px.
    expect(rulerTicks(3_600, 0.25)).toEqual([
      0, 300, 600, 900, 1_200, 1_500, 1_800, 2_100, 2_400, 2_700, 3_000, 3_300, 3_600,
    ]);
  });

  it("drops a round tick that would crowd the total's label", () => {
    // 1px/s with 50px spacing gives 60s steps; 600 is 16px from the 616 total.
    const ticks = rulerTicks(616, 1, 50);
    expect(ticks.at(-1)).toBe(616);
    expect(ticks).not.toContain(600);
    expect(ticks).toContain(540);
  });

  it("is a single tick for an empty set", () => {
    expect(rulerTicks(0, 1)).toEqual([0]);
  });
});
