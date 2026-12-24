import { describe, expect, it } from "vitest";

import { boothCues, playedIndex } from "./booth.js";
import { buildPlan } from "./playback/plan.js";
import type { AuditionNow } from "./playback/controller.js";
import type { SetEffect } from "./set-effects-api.js";
import { TRACKS, type WorkspaceSet, type WorkspaceTransition } from "./workspace-data.js";

const track = (id: string) => ({
  ...TRACKS[0]!,
  id,
  title: id,
  bpm: 120,
  durationSeconds: 100,
  source: "local" as const,
  isDemo: false,
});

/** The second place is a track that has left the library, so the plan has no entry for it. */
const set: WorkspaceSet = {
  id: "set",
  name: "Friday",
  items: [
    { id: "i1", trackId: "a", notes: "" },
    { id: "i2", trackId: "gone", notes: "" },
    { id: "i3", trackId: "b", notes: "" },
  ],
  targetBpm: null,
  targetKey: null,
};
/** Ten seconds of mix, from 90 to 100. */
const transitions = [
  { id: "a>b", sourceTrackId: "a", targetTrackId: "b", technique: "blend", bars: 5 },
] as unknown as WorkspaceTransition[];
const plan = buildPlan(set, [track("a"), track("b")], transitions);

const at = (
  positionSeconds: number,
  over: { status?: "playing" | "paused" | "stopped"; audition?: AuditionNow } = {},
) =>
  playedIndex(
    { status: over.status ?? "playing", plan, positionSeconds, audition: over.audition ?? null },
    set,
  );

describe("where Play is in the running order", () => {
  it("is the song that is on, counted in the set and not in the plan", () => {
    expect(at(10)).toBe(0);
    expect(at(150)).toBe(2);
  });

  it("is the outgoing song until the mix is over", () => {
    expect(at(95)).toBe(0);
    expect(at(100)).toBe(2);
  });

  it("is held while paused, and nowhere once stopped", () => {
    expect(at(150, { status: "paused" })).toBe(2);
    expect(at(150, { status: "stopped" })).toBeNull();
  });

  it("is nowhere while a mix is being heard on its own", () => {
    expect(at(10, { audition: {} as AuditionNow })).toBeNull();
  });
});

describe("cues", () => {
  const effects = [
    {
      id: "fx-1",
      kind: "filter",
      startSeconds: 60,
      durationSeconds: 24,
      params: { mode: "highpass", from: 0, to: 0.7 },
    },
    {
      id: "fx-2",
      kind: "echo",
      startSeconds: 90,
      durationSeconds: 8,
      params: { beats: 0.5, feedback: 0.5, mix: 0.5 },
    },
  ] as unknown as SetEffect[];

  it("say when, what and for how long", () => {
    const [first, second] = boothCues(effects, 120, []);
    expect(first).toMatchObject({ at: "1:00", line: "High-pass closing", length: "12 bars" });
    expect(second).toMatchObject({ at: "1:30", line: "Echo ½ beat", length: "4 bars" });
  });

  it("mark the one that is sounding, and no other", () => {
    expect(boothCues(effects, 120, ["fx-2"]).map((cue) => cue.isSounding)).toEqual([false, true]);
    expect(boothCues(effects, 120, []).some((cue) => cue.isSounding)).toBe(false);
  });
});
