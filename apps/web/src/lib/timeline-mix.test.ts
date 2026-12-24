import { describe, expect, it } from "vitest";

import { layoutTimeline, secondsPerBar } from "./timeline-layout.js";
import {
  COMPACT_LABEL_WIDTH,
  MAX_BARS,
  MIX_HANDLE_WIDTH,
  barsReaching,
  cutReason,
  mixCentre,
  mixControls,
  mixExtent,
  mixLengthText,
  mixSpans,
  snapBars,
  stepBars,
  type MixControl,
} from "./timeline-mix.js";
import { barCount } from "./workspace-data.js";

const track = (durationSeconds: number, mixBarsToNext: number | null, bpm = 120) => ({
  durationSeconds,
  bpm,
  mixBarsToNext,
});

describe("overlap geometry", () => {
  it("spans exactly the time both tracks are playing", () => {
    const layout = layoutTimeline([track(300, 16), track(300, null)]);
    const [span] = mixSpans(layout, [120, 120]);
    // 16 bars at 120 BPM is 32 seconds, so the next track starts at 4:28.
    expect(span).toMatchObject({ position: 0, startSeconds: 268, endSeconds: 300, secondsPerBar: 2 });
    expect(mixCentre(span!)).toBe(284);
  });

  it("is a moment, not a stretch, where nothing is planned", () => {
    const layout = layoutTimeline([track(300, null), track(300, null)]);
    const [span] = mixSpans(layout, [120, 120]);
    expect(span!.startSeconds).toBe(300);
    expect(span!.endSeconds).toBe(300);
  });

  it("has one per pair, and none for a lone track", () => {
    expect(mixSpans(layoutTimeline([track(300, null)]), [120])).toEqual([]);
    expect(
      mixSpans(layoutTimeline([track(300, 8), track(300, 8), track(300, null)]), [120, 120, 120]),
    ).toHaveLength(2);
  });

  it("counts a bar at the outgoing track's tempo", () => {
    const layout = layoutTimeline([track(300, 16, 96), track(300, null, 140)]);
    expect(mixSpans(layout, [96, 140])[0]!.secondsPerBar).toBe(2.5);
  });

  it("knows the most bars there is room for: half of the shorter track", () => {
    const layout = layoutTimeline([track(300, 8), track(90, null)]);
    // 45 seconds at 2 seconds a bar is 22 whole bars.
    expect(mixSpans(layout, [120, 120])[0]!.longestBars).toBe(22);
  });

  it("counts a whole number of bars that fits exactly", () => {
    const layout = layoutTimeline([track(300, 8, 128), track(90, null)]);
    expect(mixSpans(layout, [128, 120])[0]!.longestBars).toBe(24);
  });

  it("never offers more than the API takes, or fewer than one", () => {
    const long = layoutTimeline([track(3600, 8), track(3600, null)]);
    expect(mixSpans(long, [120, 120])[0]!.longestBars).toBe(MAX_BARS);
    const short = layoutTimeline([track(2, 1), track(2, null)]);
    expect(mixSpans(short, [120, 120])[0]!.longestBars).toBe(1);
  });
});

describe("snapping a drag", () => {
  it("lands on whole bars", () => {
    expect(snapBars(11.6, 30, 64)).toBe(12);
    expect(snapBars(19.2, 30, 64)).toBe(19);
  });

  it("holds on to 4, 8, 16 and 32 from further away than the rest", () => {
    // At 10px a bar, a stop pulls from 8px: 0.8 of a bar.
    expect(snapBars(15.3, 10, 64)).toBe(16);
    expect(snapBars(16.7, 10, 64)).toBe(16);
    expect(snapBars(17.1, 10, 64)).toBe(17);
    for (const stop of [4, 8, 16, 32]) expect(snapBars(stop + 0.7, 10, 64)).toBe(stop);
  });

  it("still reaches the lengths between two stops when a bar is under a pixel", () => {
    expect(snapBars(12, 0.5, 64)).toBe(12);
    expect(snapBars(24, 0.5, 64)).toBe(24);
    expect(snapBars(14, 0.5, 64)).toBe(16);
  });

  it("stays between one bar and the room there is", () => {
    expect(snapBars(-5, 10, 64)).toBe(1);
    expect(snapBars(0.2, 10, 64)).toBe(1);
    expect(snapBars(90, 10, 22)).toBe(22);
    // A stop past the room is not a stop.
    expect(snapBars(31.5, 10, 22)).toBe(22);
  });
});

describe("the keyboard's steps", () => {
  it("goes a bar at a time", () => {
    expect(stepBars(16, 1, "bar", 64)).toBe(17);
    expect(stepBars(16, -1, "bar", 64)).toBe(15);
  });

  it("goes to the next stop with the modifier", () => {
    expect(stepBars(16, 1, "stop", 128)).toBe(32);
    expect(stepBars(17, -1, "stop", 128)).toBe(16);
    expect(stepBars(5, 1, "stop", 128)).toBe(8);
    expect(stepBars(4, -1, "stop", 128)).toBe(1);
    expect(stepBars(32, 1, "stop", 128)).toBe(64);
  });

  it("treats the most there is room for as a stop", () => {
    expect(stepBars(16, 1, "stop", 22)).toBe(22);
  });

  it("says when there is nowhere left to go", () => {
    expect(stepBars(22, 1, "bar", 22)).toBeNull();
    expect(stepBars(22, 1, "stop", 22)).toBeNull();
    expect(stepBars(1, -1, "bar", 22)).toBeNull();
    expect(stepBars(1, -1, "stop", 22)).toBeNull();
  });

  it("starts a length that is not set from nothing", () => {
    expect(stepBars(null, 1, "bar", 64)).toBe(1);
    expect(stepBars(null, 1, "stop", 64)).toBe(1);
    expect(stepBars(null, -1, "bar", 64)).toBeNull();
  });

  it("counts from what is drawn when the length is more than there is room for", () => {
    expect(stepBars(64, -1, "bar", 22)).toBe(21);
    expect(stepBars(64, 1, "bar", 22)).toBeNull();
  });
});

describe("words", () => {
  it("says a length in bars and in time", () => {
    expect(barCount(1)).toBe("1 bar");
    expect(mixLengthText(16, secondsPerBar(134))).toBe("16 bars ≈ 0:29");
  });

  it("says why a mix plays as a cut, and only when it does", () => {
    const local = { title: "Strobe", medium: "file" as const };
    const spotify = { title: "Opus", medium: "spotify" as const };
    const silent = { title: "Losing It", medium: null };
    expect(cutReason(local, local)).toBeNull();
    // Nothing is heard on one side, so it is not a cut: Play says so itself.
    expect(cutReason(spotify, silent)).toBeNull();
    expect(cutReason(local, spotify)).toContain("Opus is played by Spotify");
    expect(cutReason(spotify, local)).toContain("Opus is played by Spotify");
    expect(cutReason(spotify, spotify)).toContain("both tracks are played by Spotify");
  });
});

describe("a mix's controls", () => {
  const label = { full: 120, stacked: 60 };
  const extent = (control: MixControl) => {
    const { x, width } = mixExtent(control);
    return { left: x, right: x + width };
  };

  it("puts the handles on the block's own edges when it is wide enough", () => {
    const [control] = mixControls([{ x: 100, width: 300 }], [label]);
    expect(control!.size).toBe("full");
    expect(control!.body).toEqual({ x: 100, width: 300 });
    expect(control!.handles!.startX + MIX_HANDLE_WIDTH / 2).toBe(100);
    expect(control!.handles!.endX + MIX_HANDLE_WIDTH / 2).toBe(400);
  });

  it("spreads past a sliver, centred on it, when nothing is beside it", () => {
    const [control] = mixControls([{ x: 500, width: 6 }], [label]);
    expect(control!.size).toBe("full");
    expect(control!.body.width).toBe(120);
    expect(control!.body.x + 60).toBe(503);
    expect(control!.handles!.startX).toBe(control!.body.x - MIX_HANDLE_WIDTH);
  });

  it("steps down as the neighbours close in, and never overlaps them", () => {
    const sizes = [200, 100, 64, 40, 32].map((apart) => {
      const blocks = [0, 1, 2].map((index) => ({ x: 400 + index * apart, width: 4 }));
      const controls = mixControls(blocks, [label, label, label]);
      controls.slice(1).forEach((control, index) => {
        expect(extent(control).left).toBeGreaterThanOrEqual(extent(controls[index]!).right);
      });
      return controls[1]!.size;
    });
    expect(sizes).toEqual(["full", "stacked", "compact", "compact", "compact"]);
  });

  it("steps down near either end of the lane, and never goes past it", () => {
    const lane = { from: -16, to: 516 };
    const sizes = [100, 50, 20].map((fromEnd) => {
      const atEach = [fromEnd - 2, 500 - fromEnd - 2].map(
        (x) => mixControls([{ x, width: 4 }], [label], lane)[0]!,
      );
      for (const control of atEach) {
        expect(extent(control).left).toBeGreaterThanOrEqual(lane.from);
        expect(extent(control).right).toBeLessThanOrEqual(lane.to);
      }
      expect(atEach[0]!.size).toBe(atEach[1]!.size);
      return atEach[0]!.size;
    });
    expect(sizes).toEqual(["full", "stacked", "compact"]);
  });

  it("drops the handles before it drops the label", () => {
    const [control] = mixControls(
      [
        { x: 100, width: 4 },
        { x: 140, width: 4 },
      ],
      [label, label],
    );
    expect(control!.handles).toBeNull();
    expect(control!.body.width).toBe(COMPACT_LABEL_WIDTH);
  });

  it("always covers the block it is for", () => {
    const [control] = mixControls(
      [
        { x: 100, width: 50 },
        { x: 160, width: 50 },
      ],
      [label, label],
    );
    expect(control!.body.x).toBeLessThanOrEqual(100);
    expect(control!.body.x + control!.body.width).toBeGreaterThanOrEqual(150);
  });
});

describe("the bars that reach somewhere", () => {
  it("is the nearest whole number, and says when that is exactly there", () => {
    expect(barsReaching(24, 2, 64)).toEqual({ bars: 12, isExact: true });
    expect(barsReaching(24.8, 2, 64)).toEqual({ bars: 12, isExact: false });
    expect(barsReaching(25.2, 2, 64)).toEqual({ bars: 13, isExact: false });
  });

  it("is none where there is no room for a mix that long, or it would be shorter than a bar", () => {
    expect(barsReaching(40, 2, 16)).toBeNull();
    expect(barsReaching(-6, 2, 16)).toBeNull();
    expect(barsReaching(1.2, 2, 16)).toEqual({ bars: 1, isExact: false });
  });
});
