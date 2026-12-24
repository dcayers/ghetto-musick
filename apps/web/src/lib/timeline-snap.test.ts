import { describe, expect, it } from "vitest";

import {
  edgeSnapPoints,
  nearestBarText,
  pointsNear,
  snapPoints,
  snapReach,
  snapTo,
  withSnap,
  type SnapSong,
  type SnapSource,
} from "./timeline-snap.js";

/** Comes in at 100 on the clock, ten seconds into itself, and plays for 200. */
const SONG: SnapSong = {
  itemId: "opus",
  title: "Opus",
  startSeconds: 100,
  inSeconds: 10,
  playedSeconds: 200,
  mixInSeconds: 16,
  mixOutSeconds: 30,
};
const NOTHING: SnapSource = { cursorSeconds: null, effects: [] };
const echo = {
  id: "e1",
  setItemId: "opus",
  kind: "echo",
  startSeconds: 60,
  durationSeconds: 16,
} as const;

describe("what there is to snap to", () => {
  it("is the ends of the song and of both its mixes, in the song's own time", () => {
    expect(snapPoints(SONG, NOTHING)).toEqual([
      { seconds: 10, text: "start of the mix" },
      { seconds: 26, text: "end of the mix" },
      { seconds: 180, text: "start of the mix" },
      { seconds: 210, text: "end of the mix" },
      { seconds: 10, text: "where Opus comes in" },
      { seconds: 210, text: "where Opus goes out" },
    ]);
  });

  it("leaves out a mix that has no length", () => {
    const alone = { ...SONG, mixInSeconds: 0, mixOutSeconds: 0 };
    expect(snapPoints(alone, NOTHING).map(({ text }) => text)).toEqual([
      "where Opus comes in",
      "where Opus goes out",
    ]);
  });

  it("has the cursor first, where it is in this song", () => {
    expect(snapPoints(SONG, { ...NOTHING, cursorSeconds: 130 })[0]).toEqual({
      seconds: 40,
      text: "at the cursor",
    });
  });

  it("has the other effects on the song, and not the one in hand or another song's", () => {
    const effects = [echo, { ...echo, id: "e2", kind: "gain" as const, startSeconds: 90 }];
    const from = (except: string | readonly string[] | null) =>
      snapPoints(SONG, { cursorSeconds: null, effects }, except)
        .slice(6)
        .map(({ seconds, text }) => [seconds, text]);
    expect(from(null)).toEqual([
      [60, "start of Echo"],
      [76, "end of Echo"],
      [90, "start of Level"],
      [106, "end of Level"],
    ]);
    expect(from("e1")).toEqual([
      [90, "start of Level"],
      [106, "end of Level"],
    ]);
    // Nor any other that goes along with it.
    expect(from(["e1", "e2"])).toEqual([]);
    const elsewhere = [{ ...echo, setItemId: "strobe" }];
    expect(snapPoints(SONG, { cursorSeconds: null, effects: elsewhere })).toHaveLength(6);
  });

  it("is only what is laid over the music for an edge that moves the clocks", () => {
    expect(edgeSnapPoints(SONG, { cursorSeconds: 130, effects: [echo] })).toEqual([
      { seconds: 40, text: "at the cursor" },
      { seconds: 60, text: "start of Echo" },
      { seconds: 76, text: "end of Echo" },
    ]);
  });
});

describe("how near is near", () => {
  it("is a few pixels, whatever the zoom", () => {
    expect(snapReach(1, 120)).toBe(6);
    expect(snapReach(0.5, 120)).toBe(12);
    expect(snapReach(0, 120)).toBe(0);
  });

  it("stops short of the next beat once beats can be told apart", () => {
    // Four pixels a beat, so the beats either side of an effect can be had.
    expect(snapReach(8, 120)).toBeCloseTo(3 / 8, 6);
    expect(snapReach(8, 120)).toBeLessThan(0.5);
    // Slow, and zoomed in: the few pixels are the limit again.
    expect(snapReach(8, 60)).toBeCloseTo(6 / 8, 6);
  });
});

describe("what wins", () => {
  const points = snapPoints(SONG, { cursorSeconds: 171, effects: [echo] });

  it("is the nearest of those in reach", () => {
    // The cursor is at 81 and the echo ends at 76.
    expect(pointsNear(points, 80, 6).map(({ text }) => text)).toEqual([
      "at the cursor",
      "end of Echo",
    ]);
    expect(pointsNear(points, 77, 6)[0]!.text).toBe("end of Echo");
    expect(pointsNear(points, 77, 0.5)).toEqual([]);
  });

  it("is the cursor before the mix before the song, all at one moment", () => {
    const together = snapPoints(SONG, { cursorSeconds: 100, effects: [] });
    expect(pointsNear(together, 10.2, 1).map(({ text }) => text)).toEqual([
      "at the cursor",
      "start of the mix",
      "where Opus comes in",
    ]);
  });

  it("is the next one when the first cannot be had", () => {
    const near = pointsNear(points, 80, 6);
    const placed = snapTo(near, ({ seconds }) => (seconds > 80 ? null : seconds));
    expect(placed).toEqual({ placed: 76, point: { seconds: 76, text: "end of Echo" } });
    expect(snapTo(near, () => null)).toBeNull();
    expect(snapTo([], () => 1)).toBeNull();
  });
});

describe("saying so", () => {
  it("goes after what the readout says", () => {
    expect(withSnap("0:04 · 8 bars long", "at the cursor")).toBe(
      "0:04 · 8 bars long · at the cursor",
    );
    expect(withSnap("0:04 · 8 bars long", null)).toBe("0:04 · 8 bars long");
  });

  it("does not claim to be there when whole bars only come near", () => {
    expect(nearestBarText({ seconds: 1, text: "at the cursor" })).toBe("nearest bar to the cursor");
    expect(nearestBarText({ seconds: 1, text: "start of Echo" })).toBe(
      "nearest bar to the start of Echo",
    );
  });
});
