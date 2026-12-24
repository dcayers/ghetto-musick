import { describe, expect, it } from "vitest";

import { assumedLengthNote, clockText, pairSet, setClock } from "./set-clock.js";
import { SECONDS_PER_BAR, secondsPerBar } from "./timeline-layout.js";
import {
  TRACKS,
  TRANSITIONS,
  type WorkspaceSet,
  type WorkspaceTrack,
  type WorkspaceTransition,
} from "./workspace-data.js";

const track = (
  id: string,
  durationSeconds: number | null = 300,
  bpm: number | null = 124,
): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  durationSeconds,
  bpm,
});

/** A bar at the tempo every track here has unless a test says otherwise. */
const BAR = secondsPerBar(124);

const tx = (from: string, to: string, bars: number | null): WorkspaceTransition => ({
  ...TRANSITIONS[0]!,
  id: `${from}->${to}`,
  sourceTrackId: from,
  targetTrackId: to,
  bars,
});

const set = (...trackIds: string[]): WorkspaceSet => ({
  id: "set",
  name: "Set",
  items: trackIds.map((trackId, index) => ({ id: `item-${index}`, trackId, notes: null })),
  targetBpm: null,
  targetKey: null,
});

describe("setClock", () => {
  it("brings each track in early by the planned mix into it, in set direction only", () => {
    const clock = setClock(set("a", "b", "c"), [track("a"), track("b"), track("c")], [
      tx("a", "b", 16),
      // Against the set's direction: not the mix the set plays.
      tx("c", "b", 32),
    ]);
    expect(clock.slots.map((slot) => slot.startSeconds)).toEqual([
      0,
      300 - 16 * BAR,
      600 - 16 * BAR,
    ]);
    expect(clock.totalSeconds).toBe(Math.round(900 - 16 * BAR));
  });

  it("counts a mix at the tempo of the track it mixes out of", () => {
    // 16 bars out of a 134 BPM track is 28.7s, whatever comes in next.
    const clock = setClock(set("a", "b"), [track("a", 300, 134), track("b", 300, 65)], [
      tx("a", "b", 16),
    ]);
    expect(clock.slots[0]!.overlapSeconds).toBeCloseTo((16 * 240) / 134);
    expect(clock.totalSeconds).toBe(Math.round(600 - (16 * 240) / 134));
  });

  it("counts a mix out of a track of unknown tempo at the estimate", () => {
    const clock = setClock(set("a", "b"), [track("a", 300, null), track("b")], [tx("a", "b", 16)]);
    expect(clock.slots[0]!.overlapSeconds).toBeCloseTo(16 * SECONDS_PER_BAR);
  });

  it("skips an item whose track the store does not hold, so its neighbours meet", () => {
    const clock = setClock(set("a", "gone", "b"), [track("a"), track("b")], [tx("a", "b", 16)]);
    expect(clock.slots).toHaveLength(2);
    expect(clock.slots[1]!.startSeconds).toBeCloseTo(300 - 16 * BAR);
  });

  it("overlaps nothing for a mix with no length set", () => {
    for (const bars of [null, Number.NaN]) {
      const clock = setClock(set("a", "b"), [track("a"), track("b")], [tx("a", "b", bars)]);
      expect(clock.slots[1]!.startSeconds).toBe(300);
    }
  });
});

describe("clockText", () => {
  it("prints exact times plainly and anything after an assumed length with ≈", () => {
    const clock = setClock(set("a", "b", "c"), [track("a"), track("b", null), track("c")], []);
    expect(clockText(0, clock)).toBe("0:00");
    // b comes in at a known time; only what follows b rests on the guess.
    expect(clockText(clock.slots[1]!.startSeconds, clock)).toBe("5:00");
    expect(clockText(clock.slots[2]!.startSeconds, clock)).toBe("≈10:00");
    expect(clockText(clock.totalSeconds, clock)).toBe("≈15:00");
    expect(assumedLengthNote(clock)).toMatch(/assumed 5:00/);
  });

  it("never says ≈ when every length is known", () => {
    const clock = setClock(set("a", "b"), [track("a"), track("b")], []);
    expect(clockText(clock.totalSeconds, clock)).toBe("10:00");
    expect(assumedLengthNote(clock)).toBeUndefined();
  });
});

describe("a set with trims", () => {
  const trimmed = (points: Record<number, { inSeconds?: number; outSeconds?: number }>) => {
    const whole = set("a", "a", "b");
    return {
      ...whole,
      items: whole.items.map((item, index) => ({ ...item, ...points[index] })),
    };
  };
  const tracks = [track("a"), track("b")];

  it("trims the item and not the track, so another copy plays whole", () => {
    const clock = setClock(trimmed({ 0: { inSeconds: 60, outSeconds: 200 } }), tracks, []);
    expect(clock.slots.map((slot) => slot.durationSeconds)).toEqual([140, 300, 300]);
    expect(clock.slots.map((slot) => slot.startSeconds)).toEqual([0, 140, 440]);
    expect(clockText(clock.totalSeconds, clock)).toBe("12:20");
  });

  it("keeps a trim beside a song that is not in the library", () => {
    const missing = trimmed({ 2: { inSeconds: 100 } });
    const clock = setClock(
      { ...missing, items: [{ id: "gone", trackId: "gone", notes: null }, ...missing.items] },
      tracks,
      [],
    );
    expect(clock.slots.map((slot) => slot.inSeconds)).toEqual([0, 0, 100]);
  });

  it("makes a set of two songs trimmed as the set plays them side by side", () => {
    const whole = trimmed({ 1: { inSeconds: 60 }, 2: { outSeconds: 90 } });
    const side = pairSet(whole, { sourceTrackId: "a", targetTrackId: "b" });
    expect(side.items).toEqual([
      { id: "pair-from", trackId: "a", notes: null, inSeconds: 60 },
      { id: "pair-to", trackId: "b", notes: null, outSeconds: 90 },
    ]);
    // The other way round is not something the set plays.
    expect(pairSet(whole, { sourceTrackId: "b", targetTrackId: "a" }).items).toEqual([
      { id: "pair-from", trackId: "b", notes: null },
      { id: "pair-to", trackId: "a", notes: null },
    ]);
  });
});
