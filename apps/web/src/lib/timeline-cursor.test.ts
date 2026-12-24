import { describe, expect, it } from "vitest";

import {
  clipUnder,
  cursorSentence,
  placeCursor,
  rippled,
  stepCursor,
  type CursorClip,
} from "./timeline-cursor.js";

const clip = (title: string, startSeconds: number, over: Partial<CursorClip> = {}): CursorClip => ({
  title,
  startSeconds,
  durationSeconds: 100,
  inSeconds: 0,
  bpm: 120,
  ...over,
});

/** Opus for 100 seconds, with Strobe coming in under its last ten. */
const CLIPS = [clip("Opus", 0), clip("Strobe", 90)];
const TOTAL = 190;

describe("the song under the cursor", () => {
  it("is the one coming in, while two are on", () => {
    expect(clipUnder(CLIPS, 50)?.title).toBe("Opus");
    expect(clipUnder(CLIPS, 90)?.title).toBe("Strobe");
    expect(clipUnder(CLIPS, 95)?.title).toBe("Strobe");
  });

  it("is none at the end of the set, or in an empty one", () => {
    expect(clipUnder(CLIPS, TOTAL)).toBeNull();
    expect(clipUnder([], 0)).toBeNull();
  });
});

describe("placing the cursor with a pointer", () => {
  it("puts it on the beat of the song there", () => {
    expect(placeCursor(30.2, CLIPS, TOTAL)).toBe(30);
    // Strobe's beats start where it does, not on the set's half seconds.
    const offset = [clip("Opus", 0), clip("Strobe", 90.2)];
    expect(placeCursor(120.3, offset, TOTAL)).toBe(120.2);
  });

  it("counts beats from the start of the audio, not from where the song comes in", () => {
    expect(placeCursor(10, [clip("Opus", 0, { inSeconds: 0.3 })], 100)).toBe(10.2);
  });

  it("puts it just there when it is free, or there are no beats to count", () => {
    expect(placeCursor(30.2345, CLIPS, TOTAL, true)).toBe(30.235);
    expect(placeCursor(30.2, [clip("Opus", 0, { bpm: null })], TOTAL)).toBe(30.2);
  });

  it("stays inside the set and inside the song", () => {
    expect(placeCursor(-4, CLIPS, TOTAL)).toBe(0);
    expect(placeCursor(400, CLIPS, TOTAL)).toBe(TOTAL);
    // The nearest beat is before the song comes in.
    expect(placeCursor(0.01, [clip("Opus", 0, { inSeconds: 0.2 })], 100)).toBe(0);
  });
});

describe("moving the cursor by key", () => {
  it("goes a beat along the song it is over", () => {
    expect(stepCursor(30, 1, CLIPS, TOTAL)).toBe(30.5);
    expect(stepCursor(30, -1, CLIPS, TOTAL)).toBe(29.5);
    // Off the beat, the first press is onto one.
    expect(stepCursor(30.2, 1, CLIPS, TOTAL)).toBe(30.5);
    expect(stepCursor(30.2, -1, CLIPS, TOTAL)).toBe(30);
  });

  it("goes back into the song before from the start of one", () => {
    const apart = [clip("Opus", 0), clip("Strobe", 100.2)];
    expect(stepCursor(100.2, -1, apart, 200)).toBe(99.2);
    const joined = [clip("Opus", 0, { durationSeconds: 100.2 }), clip("Strobe", 100.2)];
    expect(stepCursor(100.2, -1, joined, 200)).toBe(100);
  });

  it("stops where the song does, so the next song starts with its first beat", () => {
    const joined = [clip("Opus", 0, { durationSeconds: 100.2 }), clip("Strobe", 100.2)];
    expect(stepCursor(100, 1, joined, 200.2)).toBe(100.2);
    expect(stepCursor(100.2, 1, joined, 200.2)).toBe(100.7);
  });

  it("goes a second where there is no tempo", () => {
    const untimed = [clip("Opus", 0, { bpm: null })];
    expect(stepCursor(30, 1, untimed, 100)).toBe(31);
    expect(stepCursor(0.4, -1, untimed, 100)).toBe(0);
  });

  it("stops at both ends of the set", () => {
    expect(stepCursor(0, -1, CLIPS, TOTAL)).toBe(0);
    expect(stepCursor(TOTAL, 1, CLIPS, TOTAL)).toBe(TOTAL);
  });
});

describe("saying where it is", () => {
  it("names the song, where there is one", () => {
    expect(cursorSentence(90.5, CLIPS)).toBe("Cursor at 1:30.5, in Strobe.");
    expect(cursorSentence(TOTAL, CLIPS)).toBe("Cursor at 3:10.");
  });
});

describe("an edit that moves the clock under it", () => {
  it("keeps it on the music that moved", () => {
    expect(rippled(120, { from: 90, by: -10 })).toBe(110);
    expect(rippled(120, { from: 90, by: 10 })).toBe(130);
  });

  it("leaves it alone before the music that moved", () => {
    expect(rippled(50, { from: 90, by: -10 })).toBe(50);
    // On the edge itself it stays on the edge.
    expect(rippled(90, { from: 90, by: 10 })).toBe(90);
  });

  it("takes it to where the song now comes in when what it was on is trimmed off", () => {
    expect(rippled(94, { from: 90, by: -10, floor: 90 })).toBe(90);
  });
});
