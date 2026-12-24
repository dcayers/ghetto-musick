import { describe, expect, it } from "vitest";

import { moveSpan, nudgeSpan, placeSpan, spanReadout, stepText } from "./set-effects.js";
import {
  barBeatText,
  barsAfter,
  beatsOf,
  handGrid,
  hasBars,
  lineIn,
  nearestLine,
  positionAt,
  songGrid,
  timeOfBeat,
} from "./song-grid.js";
import { barLines } from "./timeline-bar-lines.js";
import { cursorSentence, placeCursor, stepCursor, type CursorClip } from "./timeline-cursor.js";
import { loopEdgeText, loopStops, placeLoopEdge } from "./timeline-loop.js";
import { snapReach } from "./timeline-snap.js";
import { trimTo } from "./timeline-trim.js";

/**
 * A song whose tempo and first beat the DJ set (ADR-0019), and what the
 * Timeline does with it: all that it does with a grid from a file.
 */

/** 120 BPM, set by hand with a bar that starts at 0:00.4. */
const HAND = handGrid(120, 0.4)!;
/** The same beats, read from a file. */
const READ = songGrid([{ positionMs: 400, bpm: 120, beatsUntilNext: null }], 120)!;

describe("a grid from a tempo and a first beat", () => {
  it("counts from the first beat, and not from 0:00", () => {
    expect(nearestLine(HAND, 60)).toBeCloseTo(59.9, 9);
    expect(nearestLine(HAND, 60, "bar")).toBeCloseTo(60.4, 9);
    expect(nearestLine(handGrid(120, 0)!, 60.2)).toBeCloseTo(60, 9);
  });

  it("has its beats and bars exactly where a read grid of the same tempo has them", () => {
    for (const seconds of [0, 0.4, 3.3, 61.25, 299]) {
      expect(positionAt(HAND, seconds)).toEqual(positionAt(READ, seconds));
      expect(barBeatText(HAND, seconds)).toBe(barBeatText(READ, seconds));
      expect(barsAfter(HAND, seconds, 8)).toBeCloseTo(barsAfter(READ, seconds, 8), 9);
    }
  });

  it("takes any bar of the song for it, and calls the first one bar 1", () => {
    // Tapped where the drums come in, which is the same grid: 32.4 is 16 bars on.
    const later = handGrid(120, 32.4)!;
    expect(barBeatText(later, 32.4)).toBe("bar 17 beat 1");
    expect(barBeatText(later, 0.4)).toBe("bar 1 beat 1");
    expect(barBeatText(later, 0.1)).toBe("before bar 1");
    expect(timeOfBeat(later, 0)).toBeCloseTo(0.4, 9);
  });

  it("starts at 0:00 when the first beat is a whole number of bars in, however that rounds", () => {
    for (const bpm of [97, 120, 127.5, 133.99, 174]) {
      const bar = 240 / bpm;
      const grid = handGrid(bpm, bar * 7)!;
      expect(barBeatText(grid, bar * 7)).toBe("bar 8 beat 1");
      expect(timeOfBeat(grid, 0)).toBeCloseTo(0, 6);
    }
  });

  it("keeps the beat that was set where it is when the tempo is changed", () => {
    for (const bpm of [118.2, 121, 60]) {
      expect(nearestLine(handGrid(bpm, 32.4)!, 32.4, "bar")).toBeCloseTo(32.4, 9);
    }
  });

  it("is none without a tempo or without a first beat", () => {
    expect(handGrid(null, 0.4)).toBeNull();
    expect(handGrid(0, 0.4)).toBeNull();
    expect(handGrid(120, null)).toBeNull();
    expect(handGrid(120, undefined)).toBeNull();
  });

  it("knows its bars, says that it was not read, and a tempo alone knows none", () => {
    expect([HAND, READ, beatsOf({ bpm: 120 }), null].map(hasBars)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect([HAND.isRead, HAND.isByHand, READ.isRead, READ.isByHand]).toEqual([
      false,
      true,
      true,
      undefined,
    ]);
    expect([HAND, READ, 120, null].map((beats) => lineIn(beats, "bar"))).toEqual([
      "bar",
      "bar",
      "beat",
      "beat",
    ]);
  });

  it("is not drawn as a grid from a file: whoever draws it has to ask for it", () => {
    const clip = { inSeconds: 0, durationSeconds: 60 };
    expect(barLines(HAND, clip, 8)).toBeNull();
    expect(barLines({ ...HAND, isRead: true }, clip, 8)).toBe(barLines(READ, clip, 8));
  });
});

describe("the Timeline over a song counted by hand", () => {
  const song = { durationSeconds: 300, bpm: 120, grid: HAND };
  const span = (startSeconds: number, durationSeconds: number) => ({
    startSeconds,
    durationSeconds,
  });
  const clips: CursorClip[] = [
    { title: "Opus", startSeconds: 0, durationSeconds: 100, inSeconds: 10, bpm: 120, grid: HAND },
  ];

  it("puts an effect on its beats or its bars, eight bars long", () => {
    expect(placeSpan(60.2, song)).toEqual(span(60.4, 16));
    expect(moveSpan(span(60.4, 16), 71.5, song, "bar")).toEqual(span(72.4, 16));
    expect(nudgeSpan(span(60.4, 16), 1, song, "bar")).toEqual(span(62.4, 16));
    expect(stepText(HAND, "bar")).toBe("a bar");
    expect(spanReadout(span(60.4, 16), HAND)).toBe("1:00.4 · bar 31 beat 1 · 8 bars long");
  });

  it("trims it to its beats or its bars", () => {
    const whole = { inSeconds: 0, outSeconds: 300.9 };
    const trimmed = { audioSeconds: 300.9, bpm: 120, grid: HAND };
    expect(trimTo(whole, "in", 32.2, trimmed).inSeconds).toBe(32.4);
    expect(trimTo(whole, "in", 33.1, trimmed, "bar").inSeconds).toBe(32.4);
  });

  it("puts the cursor on its lines and says which bar that is", () => {
    expect(placeCursor(11.1, clips, 100, "bar")).toBe(10.4);
    expect(placeCursor(11.1, clips, 100)).toBe(10.9);
    expect(stepCursor(10.4, 1, clips, 100, "bar")).toBe(12.4);
    expect(cursorSentence(10.4, clips)).toBe("Cursor at 0:10.4, in Opus, bar 11 beat 1.");
  });

  it("puts the ends of a loop on its bars", () => {
    const place = (seconds: number, snap: "beat" | "bar") =>
      placeLoopEdge(seconds, {
        clips,
        stops: loopStops(clips, null),
        totalSeconds: 100,
        snap,
        pxPerSecond: 40,
      }).seconds;
    expect([place(19.9, "bar"), place(36.1, "bar")]).toEqual([20.4, 36.4]);
    expect(place(19.8, "beat")).toBe(19.9);
    expect(loopEdgeText(20.4, clips)).toBe("0:20.4, bar 16");
  });

  it("pulls to a point no harder than over a read grid", () => {
    expect(snapReach(8, HAND, 60)).toBe(snapReach(8, READ, 60));
  });
});
