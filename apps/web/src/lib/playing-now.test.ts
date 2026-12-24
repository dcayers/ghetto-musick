import { describe, expect, it } from "vitest";

import type { AuditionNow } from "./playback/controller.js";
import { EMPTY_PLAN, buildPlan } from "./playback/plan.js";
import { NOTHING_PLAYING, playingNow, unlessSame } from "./playing-now.js";
import { TRACKS, type WorkspaceSet, type WorkspaceTransition } from "./workspace-data.js";

/** A hundred seconds at 120 BPM, from a file here. */
const track = (id: string, source: "local" | "streaming" = "local") => ({
  ...TRACKS[0]!,
  id,
  title: id,
  bpm: 120,
  durationSeconds: 100,
  source,
  streamingProvider: null,
  isDemo: false,
});

const set: WorkspaceSet = {
  id: "set",
  name: "Friday",
  items: [
    { id: "i1", trackId: "a", notes: "" },
    { id: "i2", trackId: "b", notes: "" },
    { id: "i3", trackId: "a", notes: "" },
  ],
  targetBpm: null,
  targetKey: null,
};

/** Five bars is ten seconds: a mixes into b from 90 to 100, and b into a from 180 to 190. */
const transitions = [
  { id: "a>b", sourceTrackId: "a", targetTrackId: "b", technique: "blend", bars: 5 },
  { id: "b>a", sourceTrackId: "b", targetTrackId: "a", technique: "echo-out", bars: 5 },
] as unknown as WorkspaceTransition[];

const plan = buildPlan(set, [track("a"), track("b")], transitions);
const at = (positionSeconds: number, status: "playing" | "paused" | "stopped" = "playing") =>
  playingNow({ status, plan, positionSeconds, audition: null }, transitions);

describe("what is playing", () => {
  it("is one song between mixes, and no mix", () => {
    expect(at(50)).toEqual({ trackIds: ["a"], itemIds: ["i1"], transitionId: null });
  });

  it("is both songs and their transition during a mix, a plain blend included", () => {
    expect(at(95)).toEqual({ trackIds: ["a", "b"], itemIds: ["i1", "i2"], transitionId: "a>b" });
  });

  it("tells the two times a song is played apart by their place in the set", () => {
    expect(at(230)).toEqual({ trackIds: ["a"], itemIds: ["i3"], transitionId: null });
  });

  it("starts and ends with the mix", () => {
    expect(at(89.9).transitionId).toBeNull();
    expect(at(90).transitionId).toBe("a>b");
    expect(at(100).transitionId).toBeNull();
  });

  it("stays while paused and goes when stopped", () => {
    expect(at(95, "paused")).toEqual(at(95));
    expect(at(95, "stopped")).toBe(NOTHING_PLAYING);
  });

  it("is no mix when one side of it has no sound", () => {
    const silent = buildPlan(set, [track("a"), track("b", "streaming")], transitions);
    const now = playingNow(
      { status: "playing", plan: silent, positionSeconds: 95, audition: null },
      transitions,
    );
    expect(now).toEqual({ trackIds: ["a"], itemIds: ["i1"], transitionId: null });
  });
});

describe("a mix heard on its own", () => {
  const audition = (over: Partial<AuditionNow>) =>
    ({ transitionId: "a>b", plan, positionSeconds: 85, inSet: true, ...over }) as AuditionNow;
  const hearing = (over: Partial<AuditionNow>) =>
    playingNow(
      { status: "playing", plan: EMPTY_PLAN, positionSeconds: 0, audition: audition(over) },
      transitions,
    );

  it("is that mix for the whole of it, the bars either side included", () => {
    expect(hearing({})).toEqual({ trackIds: ["a"], itemIds: ["i1"], transitionId: "a>b" });
  });

  it("marks no place in a set that does not play it", () => {
    expect(hearing({ inSet: false })).toEqual({
      trackIds: ["a"],
      itemIds: [],
      transitionId: "a>b",
    });
  });
});

describe("telling nobody when nothing has changed", () => {
  it("hands back the one before", () => {
    const before = at(50);
    expect(unlessSame(before, at(60))).toBe(before);
    const mixing = at(95);
    expect(unlessSame(before, mixing)).toBe(mixing);
  });
});
