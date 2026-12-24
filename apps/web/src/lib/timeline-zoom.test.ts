import { describe, expect, it } from "vitest";

import { layoutTimeline } from "./timeline-layout.js";
import { COMPACT_LABEL_WIDTH, mixSpans } from "./timeline-mix.js";
import { snapReach } from "./timeline-snap.js";
import {
  MAX_FIT,
  MAX_PX_PER_SECOND,
  MIN_CLIP_PX,
  ZOOM_STEP,
  closestMixes,
  comfortableScale,
  drawnScale,
  fitScale,
  momentAt,
  scrollToHold,
  stretchOver,
  typicalLength,
  wheelFactor,
  zoomBy,
  zoomToShow,
  type HeldMoment,
} from "./timeline-zoom.js";

const spansOf = (...durations: number[]) =>
  mixSpans(
    layoutTimeline(
      durations.map((durationSeconds) => ({ durationSeconds, bpm: 120, mixBarsToNext: null })),
    ),
    durations.map(() => 120),
  );

describe("fitting the set", () => {
  const scaleOf = (...args: Parameters<typeof fitScale>) => fitScale(...args).pxPerSecond;

  it("fills the room there is", () => {
    expect(fitScale(1000, 500)).toEqual({ pxPerSecond: 0.5, isWhole: true });
  });

  it("stops where the typical clip would be too narrow to name its song", () => {
    // Forty songs of three minutes, into a laptop's window.
    const fit = fitScale(40 * 180, 700, { typicalSongSeconds: 180 });
    expect(fit.pxPerSecond * 180).toBeCloseTo(MIN_CLIP_PX);
    expect(fit.isWhole).toBe(false);
  });

  it("has all of a set of twenty in the same window", () => {
    const fit = fitScale(20 * 180 * 0.95, 700, { typicalSongSeconds: 180 });
    expect(fit.isWhole).toBe(true);
    expect(fit.pxPerSecond * 180).toBeGreaterThanOrEqual(MIN_CLIP_PX);
  });

  it("goes by the width of a clip and not the length of a set", () => {
    const at = (typicalSongSeconds: number) =>
      typicalSongSeconds * scaleOf(100_000, 700, { typicalSongSeconds });
    expect(at(90)).toBeCloseTo(at(420));
  });

  it("fills the window with a short set, and does not make a wall of one song", () => {
    // Four short songs, in the widest window the editor has at 1920.
    expect(fitScale(262, 1200)).toEqual({ pxPerSecond: 1200 / 262, isWhole: true });
    expect(scaleOf(60, 1200)).toBe(MAX_FIT);
  });

  it("has an answer before the window has been measured", () => {
    for (const [total, room] of [
      [1000, 0],
      [1000, -84],
      [0, 500],
    ] as const) {
      const fit = fitScale(total, room);
      expect(fit.pxPerSecond).toBeGreaterThan(0);
      // Nothing to say about a set that is not on screen yet.
      expect(fit.isWhole).toBe(true);
    }
  });

  it("keeps two mixes either side of a short track apart", () => {
    const spans = spansOf(300, 200, 300);
    const closest = closestMixes(spans);
    expect(closest).toBe(200);
    expect(
      scaleOf(100_000, 500, { closestMixSeconds: closest, typicalSongSeconds: 300 }) * 200,
    ).toBeGreaterThanOrEqual(COMPACT_LABEL_WIDTH - 1e-9);
  });

  it("does not let one ten-second track stretch the whole set", () => {
    const typicalSongSeconds = 300;
    expect(
      scaleOf(100_000, 500, { closestMixSeconds: 10, typicalSongSeconds }),
    ).toBeLessThanOrEqual((MIN_CLIP_PX / typicalSongSeconds) * 2);
  });

  it("has no closest pair with fewer than two mixes", () => {
    expect(closestMixes(spansOf(300, 300))).toBeNull();
    expect(closestMixes([])).toBeNull();
  });

  it("takes the middle length for the typical one, so that one long song is not it", () => {
    expect(typicalLength([90, 3600, 100])).toBe(100);
    expect(typicalLength([90, 100])).toBe(90);
    expect(typicalLength([])).toBeNull();
  });
});

describe("zooming", () => {
  it("follows the fit until a zoom is chosen, and never goes further out", () => {
    expect(drawnScale(null, 0.4)).toBe(0.4);
    expect(drawnScale(2, 0.4)).toBe(2);
    expect(drawnScale(0.2, 0.4)).toBe(0.4);
    expect(drawnScale(500, 0.4)).toBe(MAX_PX_PER_SECOND);
  });

  it("goes back to following the fit once it is all the way out", () => {
    const closer = zoomBy(0.4, ZOOM_STEP, 0.4);
    expect(closer).toBeCloseTo(0.6);
    expect(zoomBy(closer!, 1 / ZOOM_STEP, 0.4)).toBeNull();
    expect(zoomBy(0.4, 1 / ZOOM_STEP, 0.4)).toBeNull();
  });

  it("stops at the closest", () => {
    expect(zoomBy(MAX_PX_PER_SECOND * 0.9, ZOOM_STEP, 0.4)).toBe(MAX_PX_PER_SECOND);
  });

  it("goes in until a beat is wide enough to work on, and a second has room for its time", () => {
    expect((60 / 120) * MAX_PX_PER_SECOND).toBeGreaterThanOrEqual(32);
    expect((60 / 180) * MAX_PX_PER_SECOND).toBeGreaterThanOrEqual(24);
    expect(MAX_PX_PER_SECOND).toBeGreaterThanOrEqual(64);
    // A dozen presses, from a set of twenty songs fitted into a laptop's window.
    const presses = Math.log(MAX_PX_PER_SECOND / 0.2) / Math.log(ZOOM_STEP);
    expect(presses).toBeLessThan(15);
  });

  it("leaves most of a beat to the pointer there, however near a cue or an edge is", () => {
    for (const bpm of [70, 120, 180]) {
      const reachPx = snapReach(MAX_PX_PER_SECOND, bpm) * MAX_PX_PER_SECOND;
      expect(reachPx).toBeCloseTo(6);
      expect(reachPx).toBeLessThan(((60 / bpm) * MAX_PX_PER_SECOND) / 3);
    }
  });

  it("returns to where it was after a wheel up and the same wheel down", () => {
    expect(wheelFactor(-60, 0) * wheelFactor(60, 0)).toBeCloseTo(1);
    expect(wheelFactor(-60, 0)).toBeGreaterThan(1);
  });

  it("counts a notch the same however the browser reports it, and never leaps", () => {
    expect(wheelFactor(3, 1)).toBeCloseTo(wheelFactor(48, 0));
    expect(wheelFactor(-1000, 0)).toBe(wheelFactor(-120, 0));
    expect(wheelFactor(-1000, 0)).toBeCloseTo(ZOOM_STEP);
  });

  it("goes with the fingers in a pinch, and by a step with a wheel that is held the same way", () => {
    // Chromium's own arithmetic: a hundred times the logarithm, a little at a time.
    const moved = Array.from({ length: 40 }, () => (-100 * Math.log(2)) / 40);
    const factor = moved.reduce((so, deltaY) => so * wheelFactor(deltaY, 0, true), 1);
    expect(factor).toBeCloseTo(2);
    // Ctrl and a mouse wheel cannot be told from a pinch, and must not leap.
    expect(wheelFactor(-120, 0, true)).toBeCloseTo(ZOOM_STEP);
  });
});

describe("zooming about a point", () => {
  /** A window over a set, which scrolls by whole pixels as a browser does. */
  function zoomed(
    from: { pxPerSecond: number; scrollLeft: number },
    offset: number,
    factors: readonly number[],
    { remembers }: { remembers: boolean },
  ) {
    const laneStart = 68;
    let { pxPerSecond, scrollLeft } = from;
    let last: HeldMoment | null = null;
    const under = () => (scrollLeft + offset - laneStart) / pxPerSecond;
    const before = under();
    for (const factor of factors) {
      const seconds = momentAt({ offset, scrollLeft }, { pxPerSecond, laneStart }, last);
      pxPerSecond *= factor;
      scrollLeft = Math.round(laneStart + seconds * pxPerSecond - offset);
      last = remembers ? { seconds, offset, scrollLeft, pxPerSecond } : null;
    }
    return { before, after: under(), pxPerSecond };
  }
  /** One pinch: from a whole set to the closest, a little at a time. */
  const pinch = Array.from({ length: 120 }, () => (MAX_PX_PER_SECOND / 0.25) ** (1 / 120));

  it("keeps the moment under the pointer there, to the pixel, all the way in", () => {
    for (const offset of [60, 333, 1000]) {
      const { before, after, pxPerSecond } = zoomed(
        { pxPerSecond: 0.25, scrollLeft: 217 },
        offset,
        pinch,
        { remembers: true },
      );
      expect(pxPerSecond).toBeCloseTo(MAX_PX_PER_SECOND);
      expect(Math.abs(after - before) * pxPerSecond).toBeLessThanOrEqual(1);
    }
  });

  it("would not, if it were read off the screen again at every step", () => {
    const { before, after, pxPerSecond } = zoomed(
      { pxPerSecond: 0.25, scrollLeft: 217 },
      333,
      pinch,
      { remembers: false },
    );
    expect(Math.abs(after - before) * pxPerSecond).toBeGreaterThan(5);
  });

  it("is about somewhere else once the pointer or the set has moved", () => {
    const at = { pxPerSecond: 2, laneStart: 68 };
    const last = { seconds: 40, offset: 300, scrollLeft: 100, pxPerSecond: 2 };
    expect(momentAt({ offset: 300, scrollLeft: 100 }, at, last)).toBe(40);
    expect(momentAt({ offset: 304, scrollLeft: 100 }, at, last)).toBe(168);
    expect(momentAt({ offset: 300, scrollLeft: 120 }, at, last)).toBe(176);
    expect(momentAt({ offset: 300, scrollLeft: 100 }, at, null)).toBe(166);
  });

  it("is about what is there now, where the set is drawn at another scale since", () => {
    const laneStart = 68;
    const fitted = { offset: 568, scrollLeft: 0 };
    const last = { ...fitted, seconds: 1800, pxPerSecond: 500 / 1800 };
    expect(momentAt(fitted, { pxPerSecond: 500 / 1800, laneStart }, last)).toBe(1800);
    // The set has grown, and is still fitted.
    expect(momentAt(fitted, { pxPerSecond: 500 / 2200, laneStart }, last)).toBeCloseTo(2200);
  });
});

describe("zooming to what is selected", () => {
  const show = (startSeconds: number, endSeconds: number, viewportPx = 1000, fit = 0.25) =>
    zoomToShow({ startSeconds, endSeconds }, viewportPx, fit);

  it("fills the window with it, and leaves a little room on each side", () => {
    const mix = show(600, 632)!;
    expect(mix * 32).toBeCloseTo(1000 - 2 * 64);
    // Less of a phone's window, which has less to spare.
    expect(show(600, 632, 300)! * 32).toBeCloseTo(300 - 2 * 24);
  });

  it("is the same wherever the set was zoomed to before", () => {
    expect(show(600, 632)).toBe(show(0, 32));
  });

  it("goes no closer than the zoom does, for two beats or for a cut", () => {
    expect(show(600, 601)).toBe(MAX_PX_PER_SECOND);
    expect(show(600, 600)).toBe(MAX_PX_PER_SECOND);
  });

  it("is the whole set where that is as close", () => {
    expect(show(0, 3600)).toBeNull();
    expect(show(0, 872 / 0.25)).toBeNull();
    expect(show(0, 800 / 0.25)).toBeCloseTo((872 * 0.25) / 800);
  });

  it("takes in all of several things, whichever order they come in", () => {
    const stretches = [
      { startSeconds: 40, endSeconds: 44 },
      { startSeconds: 10, endSeconds: 60 },
      { startSeconds: 20, endSeconds: 30 },
    ];
    expect(stretchOver(stretches)).toEqual({ startSeconds: 10, endSeconds: 60 });
    expect(stretchOver([])).toBeNull();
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

  it("backs out from as close as it goes, to where a mix can be seen whole", () => {
    // Sixteen bars at 120 BPM.
    expect(comfortableScale(MAX_PX_PER_SECOND, 32, 1000) * 32).toBeCloseTo(600);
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
