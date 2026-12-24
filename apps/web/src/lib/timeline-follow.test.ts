import { describe, expect, it } from "vitest";

import {
  followPlayhead,
  isInSight,
  isScrolledAway,
  pageTo,
  pageToShow,
  type TimelineWindow,
} from "./timeline-follow.js";

/** 900 pixels of lanes, after a gutter of 100. */
const view = (scrollLeft: number): TimelineWindow => ({ scrollLeft, width: 1000, gutter: 100 });

describe("following the playhead", () => {
  it("knows what the lanes' names cover", () => {
    expect(isInSight(150, view(0))).toBe(true);
    expect(isInSight(150, view(100))).toBe(false);
    expect(isInSight(1000, view(0))).toBe(true);
    expect(isInSight(1001, view(0))).toBe(false);
  });

  it("stays put while the playhead is in sight", () => {
    expect(followPlayhead(600, view(0), "on", false)).toEqual({ kind: "stay" });
  });

  it("pages on when the playhead leaves, with most of the window to come", () => {
    const move = followPlayhead(1001, view(0), "on", false);
    expect(move).toEqual({ kind: "page", scrollLeft: pageTo(1001, view(0)) });
    const { scrollLeft } = move as { scrollLeft: number };
    // An eighth of the way across the lanes.
    expect(Math.abs(1001 - scrollLeft - (100 + 900 / 8))).toBeLessThanOrEqual(0.5);
    expect(isInSight(1001, view(scrollLeft))).toBe(true);
  });

  it("pages back too, and never to before the start", () => {
    expect(followPlayhead(120, view(500), "on", false)).toEqual({ kind: "page", scrollLeft: 0 });
  });

  it("shows a cursor moved by hand, with room the way it was going", () => {
    expect(pageToShow(600, view(0))).toBeNull();
    expect(pageToShow(1010, view(0))).toBe(pageTo(1010, view(0)));
    const back = pageToShow(1950, view(2000))!;
    expect(isInSight(1950, view(back))).toBe(true);
    expect(isInSight(1950 - 700, view(back))).toBe(true);
    expect(pageToShow(120, view(500))).toBe(0);
  });

  it("goes nowhere once the DJ has scrolled away, or turned it off", () => {
    expect(followPlayhead(1001, view(0), "away", false)).toEqual({ kind: "stay" });
    expect(followPlayhead(1001, view(0), "off", false)).toEqual({ kind: "stay" });
  });

  it("gives up when the playhead leaves while something is in hand", () => {
    expect(followPlayhead(600, view(0), "on", true)).toEqual({ kind: "stay" });
    expect(followPlayhead(1001, view(0), "on", true)).toEqual({ kind: "lapse" });
  });

  it("takes a scroll as going away only when it leaves the playhead behind", () => {
    expect(isScrolledAway(600, view(300), "on")).toBe(false);
    expect(isScrolledAway(600, view(700), "on")).toBe(true);
    // It has gone already, or was never following.
    expect(isScrolledAway(600, view(700), "away")).toBe(false);
    expect(isScrolledAway(600, view(700), "off")).toBe(false);
  });
});
