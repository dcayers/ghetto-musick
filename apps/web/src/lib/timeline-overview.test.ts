import { describe, expect, it } from "vitest";

import { timeScale } from "./timeline-lanes.js";
import { layoutTimeline } from "./timeline-layout.js";
import {
  MIN_FRAME_PX,
  dragEdge,
  frameBox,
  middleAfter,
  middleOf,
  shownWords,
  stretchShown,
  zoomOver,
} from "./timeline-overview.js";
import { MAX_PX_PER_SECOND } from "./timeline-zoom.js";

/** Two hours, in a laptop's window. */
const TOTAL = 7200;
const VIEWPORT = 1388;
const STRIP = 1356;
const strip = timeScale(STRIP / TOTAL);
const FIT = 0.2;

describe("what is in the window", () => {
  it("is read off the lanes at their own scale, the room at the start and all", () => {
    expect(stretchShown(-16, VIEWPORT, 8)).toEqual({ startSeconds: -2, endSeconds: 171.5 });
    expect(stretchShown(72_000, VIEWPORT, 72).startSeconds).toBe(1000);
  });

  it("is said as from when to when, of how much, and as much of it as is in the set", () => {
    const layout = layoutTimeline([
      { trackId: "a", durationSeconds: 300, mixBarsToNext: null },
      { trackId: "b", durationSeconds: 240, mixBarsToNext: null },
    ]);
    expect(shownWords({ startSeconds: -2, endSeconds: 171.5 }, layout)).toBe("0:00 to 2:52 of 9:00");
    expect(shownWords({ startSeconds: 400, endSeconds: 560 }, layout)).toBe("6:40 to 9:00 of 9:00");
  });

  it("says which of its times rest on a length that is not known", () => {
    const layout = layoutTimeline([
      { trackId: "a", durationSeconds: 300, mixBarsToNext: null },
      { trackId: "b", durationSeconds: null, mixBarsToNext: null },
    ]);
    expect(shownWords({ startSeconds: 200, endSeconds: 360 }, layout)).toBe(
      "3:20 to ≈6:00 of ≈10:00",
    );
  });
});

describe("the frame", () => {
  it("is over what is in the window", () => {
    const shown = { startSeconds: 1800, endSeconds: 3600 };
    expect(frameBox(shown, strip, STRIP)).toEqual({ x: STRIP / 4, width: STRIP / 4 });
  });

  it("can be seen as close as the timeline zooms, about the middle of what is in it", () => {
    const shown = stretchShown(3600 * 72, VIEWPORT, 72);
    const { x, width } = frameBox(shown, strip, STRIP);
    expect(width).toBe(MIN_FRAME_PX);
    expect(Math.abs(x + width / 2 - strip.toX(middleOf(shown)))).toBeLessThanOrEqual(1);
  });

  it("is on the strip at both ends of the set", () => {
    for (const from of [-16, TOTAL * 72 - VIEWPORT + 16]) {
      const { x, width } = frameBox(stretchShown(from, VIEWPORT, 72), strip, STRIP);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x + width).toBeLessThanOrEqual(STRIP);
    }
  });
});

describe("an end of the frame that is dragged", () => {
  const from = { startSeconds: 1000, endSeconds: 1100 };
  const limits = { viewportPx: VIEWPORT, totalSeconds: TOTAL };
  const shortest = VIEWPORT / MAX_PX_PER_SECOND;

  it("moves by as much as it is dragged, and the other end stays", () => {
    expect(dragEdge(from, "end", 50, limits)).toEqual({ startSeconds: 1000, endSeconds: 1150 });
    expect(dragEdge(from, "start", 50, limits)).toEqual({ startSeconds: 1050, endSeconds: 1100 });
  });

  it("stops where the timeline zooms no closer, and never passes the other", () => {
    for (const by of [90, 500]) {
      const end = dragEdge(from, "end", -by, limits);
      const start = dragEdge(from, "start", by, limits);
      expect(end).toEqual({ startSeconds: 1000, endSeconds: 1000 + shortest });
      expect(start).toEqual({ startSeconds: 1100 - shortest, endSeconds: 1100 });
      expect(zoomOver(end, { ...limits, fit: FIT })).toBeCloseTo(MAX_PX_PER_SECOND, 9);
    }
  });

  it("goes as far as the set does, and does not jump to it from the room at its ends", () => {
    expect(dragEdge(from, "end", 99_999, limits).endSeconds).toBe(TOTAL);
    expect(dragEdge(from, "start", -99_999, limits).startSeconds).toBe(0);
    const atStart = { startSeconds: -2, endSeconds: 171.5 };
    expect(dragEdge(atStart, "start", 0, limits)).toEqual(atStart);
    const atEnd = { startSeconds: 7100, endSeconds: 7202 };
    expect(dragEdge(atEnd, "end", 0, limits)).toEqual(atEnd);
  });

  it("zooms to what it leaves in the window, and to all of the set as fitted", () => {
    const over = (startSeconds: number, endSeconds: number, fit = FIT) =>
      zoomOver({ startSeconds, endSeconds }, { ...limits, fit });
    expect(over(1000, 1138.8)).toBeCloseTo(10, 9);
    expect(over(0, TOTAL)).toBeNull();
    // Fitted, the set has room at both of its ends, and so is further out than
    // from one end of it to the other: with that room at one end, or at none.
    const fit = (VIEWPORT - 32) / TOTAL;
    expect(over(0, TOTAL, fit)).toBeNull();
    expect(over(-2, TOTAL, fit)).toBeNull();
    expect(over(60, TOTAL, fit)).toBeCloseTo(VIEWPORT / (TOTAL - 60), 9);
  });
});

describe("the frame's keys", () => {
  const shown = { startSeconds: 1000, endSeconds: 1100 };
  const after = (key: string, from = shown) => middleAfter(key, from, TOTAL);

  it("move it by a quarter of the window, or all of it, or to an end", () => {
    expect(after("ArrowRight")).toBe(1075);
    expect(after("ArrowUp")).toBe(1075);
    expect(after("ArrowLeft")).toBe(1025);
    expect(after("ArrowDown")).toBe(1025);
    expect(after("PageUp")).toBe(1150);
    expect(after("PageDown")).toBe(950);
    expect(after("Home")).toBe(0);
    expect(after("End")).toBe(TOTAL);
    expect(after("a")).toBeNull();
  });

  it("stop with the set filling the window, at either end of it", () => {
    expect(after("PageDown", { startSeconds: 20, endSeconds: 120 })).toBe(50);
    expect(after("ArrowRight", { startSeconds: 7090, endSeconds: 7190 })).toBe(7150);
  });
});
