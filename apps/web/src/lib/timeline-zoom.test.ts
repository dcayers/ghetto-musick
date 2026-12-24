import { describe, expect, it } from "vitest";

import { layoutTimeline } from "./timeline-layout.js";
import { mixSpans } from "./timeline-mix.js";
import {
  MAX_FIT,
  MAX_PX_PER_SECOND,
  MIN_FIT,
  ZOOM_STEP,
  closestMixes,
  comfortableScale,
  drawnScale,
  fitScale,
  scrollToHold,
  wheelFactor,
  zoomBy,
} from "./timeline-zoom.js";

const spansOf = (...durations: number[]) =>
  mixSpans(
    layoutTimeline(
      durations.map((durationSeconds) => ({ durationSeconds, bpm: 120, mixBarsToNext: null })),
    ),
    durations.map(() => 120),
  );

describe("fitting the set", () => {
  it("fills the room there is", () => {
    expect(fitScale(1000, 500)).toBe(0.5);
  });

  it("stops where a track would be too narrow to read, and where a lone one becomes a wall", () => {
    expect(fitScale(36_000, 500)).toBe(MIN_FIT);
    expect(fitScale(60, 1200)).toBe(MAX_FIT);
  });

  it("has an answer before the window has been measured", () => {
    expect(fitScale(1000, 0)).toBeGreaterThan(0);
    expect(fitScale(1000, -84)).toBeGreaterThan(0);
    expect(fitScale(0, 500)).toBeGreaterThan(0);
  });

  it("keeps two mixes either side of a short track apart", () => {
    const spans = spansOf(300, 200, 300);
    expect(closestMixes(spans)).toBe(200);
    expect(fitScale(100_000, 500, closestMixes(spans)) * 200).toBeGreaterThanOrEqual(32);
  });

  it("does not let one ten-second track stretch the whole set", () => {
    expect(fitScale(100_000, 500, 10)).toBeLessThanOrEqual(0.3);
  });

  it("has no closest pair with fewer than two mixes", () => {
    expect(closestMixes(spansOf(300, 300))).toBeNull();
    expect(closestMixes([])).toBeNull();
  });
});

describe("zooming", () => {
  it("follows the fit until a zoom is chosen, and never goes further out", () => {
    expect(drawnScale(null, 0.4)).toBe(0.4);
    expect(drawnScale(2, 0.4)).toBe(2);
    expect(drawnScale(0.2, 0.4)).toBe(0.4);
    expect(drawnScale(50, 0.4)).toBe(MAX_PX_PER_SECOND);
  });

  it("goes back to following the fit once it is all the way out", () => {
    const closer = zoomBy(0.4, ZOOM_STEP, 0.4);
    expect(closer).toBeCloseTo(0.6);
    expect(zoomBy(closer!, 1 / ZOOM_STEP, 0.4)).toBeNull();
    expect(zoomBy(0.4, 1 / ZOOM_STEP, 0.4)).toBeNull();
  });

  it("stops at the closest", () => {
    expect(zoomBy(7, ZOOM_STEP, 0.4)).toBe(MAX_PX_PER_SECOND);
  });

  it("returns to where it was after a wheel up and the same wheel down", () => {
    expect(wheelFactor(-60, 0) * wheelFactor(60, 0)).toBeCloseTo(1);
    expect(wheelFactor(-60, 0)).toBeGreaterThan(1);
  });

  it("counts a notch the same however the browser reports it, and never leaps", () => {
    expect(wheelFactor(3, 1)).toBeCloseTo(wheelFactor(48, 0));
    expect(wheelFactor(-1000, 0)).toBe(wheelFactor(-120, 0));
    expect(wheelFactor(-1000, 0)).toBeLessThan(2);
  });
});

describe("arriving at a mix", () => {
  it("leaves the zoom alone when the mix can already be worked on", () => {
    expect(comfortableScale(8, 30, 1000)).toBe(8);
  });

  it("comes in until both edges can be taken hold of", () => {
    expect(comfortableScale(0.5, 32, 1000) * 32).toBeCloseTo(220);
  });

  it("backs out from a mix wider than the window", () => {
    expect(comfortableScale(8, 240, 1000) * 240).toBeCloseTo(600);
  });

  it("never comes in so far that the mix leaves a narrow window", () => {
    expect(comfortableScale(0.5, 60, 200) * 60).toBeCloseTo(120);
  });

  it("shows the surroundings of a mix with no length", () => {
    expect(comfortableScale(0.5, 0, 1000)).toBe(2);
    expect(comfortableScale(5, 0, 1000)).toBe(5);
  });

  it("goes no closer than the zoom does", () => {
    expect(comfortableScale(0.5, 2, 1000)).toBe(MAX_PX_PER_SECOND);
  });
});

describe("holding what is selected in the window", () => {
  // A window 1000 wide, with the first 50 under the lanes' names.
  const hold = (scrollLeft: number, x: number, width: number) =>
    scrollToHold(scrollLeft, { x, width }, 50, 1000);

  it("does not move for something that is in it already", () => {
    expect(hold(400, 600, 200)).toBe(400);
  });

  it("brings one out from under the names, and in from the right", () => {
    expect(hold(400, 430, 200)).toBe(430 - 58);
    expect(hold(400, 1300, 200)).toBe(1500 - 992);
  });

  it("leaves one that is wider than the window where it is", () => {
    expect(hold(400, 300, 1200)).toBe(400);
  });
});
