import { describe, expect, it } from "vitest";

import { songGrid } from "./song-grid.js";
import type { CursorClip } from "./timeline-cursor.js";
import {
  loopBars,
  loopEdgeText,
  loopMarkText,
  loopStops,
  loopTimes,
  loopWords,
  placeLoopEdge,
  withEdge,
} from "./timeline-loop.js";

/** The loop on the ruler: where its ends land, and what is said of them. */

/** 120 BPM with its first bar at 0:00.4. */
const GRID = songGrid([{ positionMs: 400, bpm: 120, beatsUntilNext: null }], 120)!;

const clip = (title: string, startSeconds: number, over: Partial<CursorClip> = {}): CursorClip => ({
  title,
  startSeconds,
  durationSeconds: 100,
  inSeconds: 0,
  bpm: 120,
  grid: GRID,
  ...over,
});
/** Strobe comes in under the last ten seconds of Opus, a little off its beat. */
const CLIPS = [
  clip("Opus", 0, {
    cues: [{ id: "cue-2", pad: 2, seconds: 32.61, name: null, color: null }],
  }),
  clip("Strobe", 90.1, { bpm: 100, grid: null }),
];
const TOTAL = 190.1;

const place = (
  seconds: number,
  { snap = "beat", cursor = null }: { snap?: "beat" | "bar" | "free"; cursor?: number | null } = {},
) =>
  placeLoopEdge(seconds, {
    clips: CLIPS,
    stops: loopStops(CLIPS, cursor),
    totalSeconds: TOTAL,
    snap,
    pxPerSecond: 40,
  });

describe("an end of the loop", () => {
  it("lands on the beat, on the bar, or just there", () => {
    expect(place(41.1)).toEqual({ seconds: 40.9, text: null });
    expect(place(41.1, { snap: "bar" })).toEqual({ seconds: 40.4, text: null });
    expect(place(41.123, { snap: "free" })).toEqual({ seconds: 41.123, text: null });
  });

  it("is pulled to a cue, to the cursor, and to where songs come in and go out", () => {
    expect(place(32.63)).toEqual({ seconds: 32.61, text: "at cue 2" });
    expect(place(50.03, { cursor: 50.05 })).toEqual({ seconds: 50.05, text: "at the cursor" });
    expect(place(90.13)).toEqual({ seconds: 90.1, text: "where Strobe comes in" });
    expect(place(99.97)).toEqual({ seconds: 100, text: "where Opus goes out" });
    // By the bar as well, and by nothing at all once it is free.
    expect(place(32.63, { snap: "bar" }).text).toBe("at cue 2");
    expect(place(32.63, { snap: "free" })).toEqual({ seconds: 32.63, text: null });
  });

  it("stays in the set", () => {
    expect(place(-3).seconds).toBe(0);
    expect(place(400).seconds).toBe(TOTAL);
  });

  it("goes no further than the other one", () => {
    const loop = { startSeconds: 20, endSeconds: 30 };
    expect(withEdge(loop, "start", 25)).toEqual({ startSeconds: 25, endSeconds: 30 });
    expect(withEdge(loop, "start", 45)).toEqual({ startSeconds: 30, endSeconds: 30 });
    expect(withEdge(loop, "end", 5)).toEqual({ startSeconds: 20, endSeconds: 20 });
  });
});

describe("what is said of a loop", () => {
  it("is its times, and its length by the song it starts in", () => {
    const loop = { startSeconds: 80, endSeconds: 112 };
    expect(loopTimes(loop)).toBe("1:20 to 1:52");
    expect(loopWords(loop, CLIPS)).toBe("1:20 to 1:52, 16 bars");
    expect(loopWords({ startSeconds: 80, endSeconds: 82 }, CLIPS)).toBe("1:20 to 1:22, 1 bar");
    expect(loopBars({ startSeconds: 100, endSeconds: 124 }, CLIPS)).toBe("10 bars");
  });

  it("has no bars where the tempo is not known", () => {
    const unknown = [clip("Opus", 0, { bpm: null, grid: null })];
    expect(loopWords({ startSeconds: 20, endSeconds: 30.5 }, unknown)).toBe("0:20 to 0:30.5");
  });

  it("gives the bar of an end only where the song's grid says which it is", () => {
    expect(loopEdgeText(80.4, CLIPS)).toBe("1:20.4, bar 41");
    expect(loopEdgeText(81.4, CLIPS)).toBe("1:21.4, bar 41 beat 3");
    expect(loopEdgeText(120, CLIPS)).not.toContain("beat");
    expect(loopEdgeText(TOTAL, CLIPS)).toBe("3:10.1");
  });

  it("asks for the end that is still to come", () => {
    expect(loopMarkText("start", 80)).toBe(
      "Loop start at 1:20. Press O where it ends, or choose Loop to here.",
    );
    expect(loopMarkText("end", 80)).toBe(
      "Loop end at 1:20. Press I where it starts, or choose Loop from here.",
    );
  });
});
