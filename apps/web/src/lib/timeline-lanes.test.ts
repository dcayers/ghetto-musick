import { describe, expect, it } from "vitest";

import { layoutTimeline } from "./timeline-layout.js";
import {
  EDITOR_LANES,
  EFFECT_ROW_GAP,
  EFFECT_ROW_HEIGHT,
  LANE_GAP,
  clipBox,
  deckAt,
  deckFor,
  deckLane,
  editorLanes,
  effectsHeight,
  effectsLane,
  spanBox,
  stackLanes,
  timeScale,
  timelineClips,
  transitionLane,
} from "./timeline-lanes.js";

const set = (...mixes: (number | null)[]) =>
  layoutTimeline(
    [...mixes, null].map((mixBarsToNext) => ({ durationSeconds: 300, bpm: 120, mixBarsToNext })),
  );
const items = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ itemId: `item-${index}`, trackId: `t${index}` }));

describe("lane stack", () => {
  it("runs the transitions between the two decks", () => {
    const stack = stackLanes(EDITOR_LANES);
    const a = deckLane(stack, "a");
    const b = deckLane(stack, "b");
    const mixes = transitionLane(stack);
    expect(a.top + a.height).toBeLessThan(mixes.top);
    expect(mixes.top + mixes.height).toBeLessThan(b.top);
  });

  it("makes room for a lane added under a deck without anything else moving out of order", () => {
    const [deckA, ...rest] = EDITOR_LANES;
    const stack = stackLanes([
      deckA!,
      { id: "under-a", kind: "deck", deck: null, label: "Under A", height: 40 },
      ...rest,
    ]);
    expect(transitionLane(stack).top).toBe(
      transitionLane(stackLanes(EDITOR_LANES)).top + 40 + LANE_GAP,
    );
    expect(stack.height).toBe(stackLanes(EDITOR_LANES).height + 40 + LANE_GAP);
  });

  it("has no trailing gap, and no height at all with no lanes", () => {
    expect(stackLanes([EDITOR_LANES[0]!]).height).toBe(EDITOR_LANES[0]!.height);
    expect(stackLanes([]).height).toBe(0);
  });
});

describe("effects lanes", () => {
  it("puts each deck's effects directly under that deck", () => {
    const { lanes } = stackLanes(EDITOR_LANES);
    for (const deck of ["a", "b"] as const) {
      const at = lanes.findIndex((lane) => lane.kind === "deck" && lane.deck === deck);
      expect(lanes[at + 1]).toMatchObject({ kind: "effects", deck });
    }
  });

  it("grows a lane by a row at a time, and only the one that needs it", () => {
    const one = stackLanes(editorLanes({ a: 1, b: 1 }));
    const three = stackLanes(editorLanes({ a: 3, b: 1 }));
    expect(effectsLane(three, "a").height).toBe(effectsHeight(3));
    expect(effectsLane(three, "b").height).toBe(effectsLane(one, "b").height);
    expect(three.height - one.height).toBe(2 * (EFFECT_ROW_HEIGHT + EFFECT_ROW_GAP));
  });

  it("keeps an empty lane as tall as one with a single row, so the first drop moves nothing", () => {
    expect(effectsHeight(0)).toBe(effectsHeight(1));
  });

  it("reads the deck from a height, on the deck's own lane and on its effects", () => {
    const stack = stackLanes(editorLanes({ a: 2, b: 1 }));
    const middle = (lane: { top: number; height: number }) => lane.top + lane.height / 2;
    expect(deckAt(stack, middle(deckLane(stack, "a")))).toBe("a");
    expect(deckAt(stack, middle(effectsLane(stack, "a")))).toBe("a");
    expect(deckAt(stack, middle(deckLane(stack, "b")))).toBe("b");
    expect(deckAt(stack, middle(effectsLane(stack, "b")))).toBe("b");
  });

  it("gives the lane between the decks to the nearer one", () => {
    const stack = stackLanes(EDITOR_LANES);
    const mixes = transitionLane(stack);
    expect(deckAt(stack, mixes.top + 2)).toBe("a");
    expect(deckAt(stack, mixes.top + mixes.height - 2)).toBe("b");
    expect(deckAt(stack, -50)).toBe("a");
    expect(deckAt(stack, stack.height + 50)).toBe("b");
  });
});

describe("deck assignment", () => {
  it("alternates, starting on A", () => {
    expect([0, 1, 2, 3].map(deckFor)).toEqual(["a", "b", "a", "b"]);
  });

  it("keeps the two halves of a song on one deck, and every song after them where it was", () => {
    const decks = (trackIds: readonly string[]) =>
      timelineClips(
        trackIds.map((trackId, at) => ({ itemId: `item-${at}`, trackId })),
        layoutTimeline(trackIds.map(() => ({ durationSeconds: 100, mixBarsToNext: null }))),
      ).map(({ deck }) => deck);
    expect(decks(["x", "y", "z", "w"])).toEqual(["a", "b", "a", "b"]);
    expect(decks(["x", "y", "y", "y", "z", "w"])).toEqual(["a", "b", "b", "b", "a", "b"]);
  });

  it("never puts two overlapping clips on one deck, even at the longest mixes", () => {
    const layout = set(128, 128, 128, 128);
    const clips = timelineClips(items(5), layout);
    for (const deck of ["a", "b"]) {
      const lane = clips.filter((clip) => clip.deck === deck);
      lane.slice(1).forEach((clip, index) => {
        const before = lane[index]!;
        expect(clip.startSeconds).toBeGreaterThanOrEqual(
          before.startSeconds + before.durationSeconds,
        );
      });
    }
  });
});

describe("time scale", () => {
  it("turns seconds into pixels and back", () => {
    const scale = timeScale(2);
    expect(scale.toX(30)).toBe(60);
    expect(scale.toSeconds(60)).toBe(30);
  });

  it("never reads a moment before the set starts", () => {
    expect(timeScale(2).toSeconds(-40)).toBe(0);
  });

  it("does not divide by a scale it does not have yet", () => {
    expect(timeScale(0).toSeconds(100)).toBe(0);
  });
});

describe("clips", () => {
  it("draws a track for its whole length, under the mix into the next one", () => {
    // 16 bars at 120 BPM is 32 seconds.
    const clips = timelineClips(items(2), set(16));
    expect(clips[0]).toMatchObject({
      itemId: "item-0",
      trackId: "t0",
      deck: "a",
      startSeconds: 0,
      durationSeconds: 300,
    });
    expect(clips[1]).toMatchObject({ deck: "b", startSeconds: 268 });

    const scale = timeScale(1);
    const [first, second] = clips.map((clip) => clipBox(clip, scale));
    expect(first!.x + first!.width - second!.x).toBe(32);
  });

  it("shares an edge with the mix's block to the pixel at any zoom", () => {
    const layout = set(7, 13);
    const clips = timelineClips(items(3), layout);
    for (const px of [0.137, 0.61, 1.9, 7.77]) {
      const scale = timeScale(px);
      const [out, into] = clips.map((clip) => clipBox(clip, scale));
      const slot = layout.slots[0]!;
      const block = spanBox(slot.handoverSeconds, slot.startSeconds + slot.durationSeconds, scale);
      expect(block.x).toBe(into!.x);
      expect(block.x + block.width).toBe(out!.x + out!.width);
    }
  });

  it("says when a length is a stand-in", () => {
    const layout = layoutTimeline([
      { durationSeconds: 300, mixBarsToNext: null },
      { durationSeconds: null, mixBarsToNext: null },
    ]);
    expect(timelineClips(items(2), layout).map((clip) => clip.assumed)).toEqual([false, true]);
  });

  it("never loses a clip to rounding", () => {
    expect(spanBox(10, 10, timeScale(0.1)).width).toBe(1);
  });
});
