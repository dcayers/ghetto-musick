import { describe, expect, it } from "vitest";

import { layoutTimeline } from "./timeline-layout.js";
import { gapSeconds, insertionGap, mixNear, reorderTarget, setIndexForGap } from "./timeline-drop.js";
import { mixSpans } from "./timeline-mix.js";

// Three five-minute tracks, 32 seconds of mix between each: they start at
// 0:00, 4:28 and 8:56, and the set ends at 13:56.
const entries = [16, 16, null].map((mixBarsToNext) => ({
  durationSeconds: 300,
  bpm: 120,
  mixBarsToNext,
}));
const layout = layoutTimeline(entries);
const spans = mixSpans(layout, [120, 120, 120]);
const slots = [{ index: 0 }, { index: 1 }, { index: 2 }];

describe("the gap a drop means", () => {
  it("is before the first track whose middle the pointer has not passed", () => {
    expect(insertionGap(layout, 0)).toBe(0);
    expect(insertionGap(layout, 149)).toBe(0);
    expect(insertionGap(layout, 151)).toBe(1);
    expect(insertionGap(layout, 500)).toBe(2);
    expect(insertionGap(layout, 10_000)).toBe(3);
  });

  it("is marked where the track after it comes in, and past the last at the end", () => {
    expect([0, 1, 2, 3].map((gap) => gapSeconds(layout, gap))).toEqual([0, 268, 536, 836]);
  });

  it("is the only gap there is in an empty set", () => {
    const empty = layoutTimeline([]);
    expect(insertionGap(empty, 100)).toBe(0);
    expect(gapSeconds(empty, 0)).toBe(0);
  });
});

describe("where a track ends up", () => {
  it("counts an item that is not drawn", () => {
    // The set's second item has no track loaded, so it is not on the timeline.
    const drawn = [{ index: 0 }, { index: 2 }];
    expect(setIndexForGap(drawn, 1, 3)).toBe(2);
    expect(setIndexForGap(drawn, 2, 3)).toBe(3);
  });

  it("moves back to exactly the gap, and forward to one less than it", () => {
    expect(reorderTarget(slots, 2, 0, 3)).toBe(0);
    expect(reorderTarget(slots, 0, 3, 3)).toBe(2);
    expect(reorderTarget(slots, 0, 2, 3)).toBe(1);
  });

  it("is not a move on either side of where it already is", () => {
    expect(reorderTarget(slots, 1, 1, 3)).toBeNull();
    expect(reorderTarget(slots, 1, 2, 3)).toBeNull();
  });
});

describe("the mix a technique is dropped on", () => {
  it("is the one under the pointer", () => {
    expect(mixNear(spans, 280, 0)).toBe(0);
    expect(mixNear(spans, 550, 0)).toBe(1);
  });

  it("is the nearest within reach", () => {
    expect(mixNear(spans, 240, 40)).toBe(0);
    expect(mixNear(spans, 320, 40)).toBe(0);
    expect(mixNear(spans, 420, 1000)).toBe(1);
  });

  it("is none when it is dropped away from all of them", () => {
    expect(mixNear(spans, 400, 40)).toBeNull();
    expect(mixNear([], 400, 40)).toBeNull();
  });
});
