import { describe, expect, it } from "vitest";

import { cursorInSong, placeInSong } from "./song-place.js";
import { buildPlan, type PlaybackPlan } from "../../lib/playback/plan.js";
import { TRACKS, type WorkspaceSet, type WorkspaceTrack } from "../../lib/workspace-data.js";

const track = (id: string, overrides: Partial<WorkspaceTrack> = {}): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  title: id,
  isDemo: false,
  source: "local",
  durationSeconds: 60,
  ...overrides,
});

const library = [
  track("file"),
  track("trimmed"),
  track("cloud", { source: "streaming", streamingProvider: "spotify" }),
];

/** Three songs of a minute each, end to end, the second from ten seconds in. */
const plan: PlaybackPlan = buildPlan(
  {
    id: "set",
    name: "Set",
    version: 1,
    items: [
      { id: "a", trackId: "file", position: 1 },
      { id: "b", trackId: "trimmed", position: 2, inSeconds: 10 },
      { id: "c", trackId: "cloud", position: 3 },
    ],
  } as unknown as WorkspaceSet,
  library,
  [],
  new Map(),
  "ready",
);

const playing = (positionSeconds: number) =>
  ({ status: "playing", plan, positionSeconds, audition: null }) as const;

describe("placeInSong", () => {
  it("is how far into the song the set has come, and how long ago that was", () => {
    expect(placeInSong(playing(12), "file", 0)).toBeCloseTo(12);
    expect(placeInSong(playing(12), "file", 0.03)).toBeCloseTo(12.03);
  });

  it("counts from where the clip comes in", () => {
    expect(placeInSong(playing(61), "trimmed", 0)).toBeCloseTo(11);
  });

  it("is not known for a song that is not the one playing, or while nothing plays", () => {
    expect(placeInSong(playing(12), "trimmed", 0)).toBeNull();
    expect(placeInSong({ ...playing(12), status: "paused" }, "file", 0)).toBeNull();
  });
});

describe("cursorInSong", () => {
  const cursor = (cursorSeconds: number, status: "stopped" | "playing" | "paused" = "stopped") => ({
    status,
    plan,
    cursorSeconds,
  });

  it("is the cursor's place in the song it is over", () => {
    expect(cursorInSong(cursor(5.5), "file")).toBeCloseTo(5.5);
    expect(cursorInSong(cursor(70), "trimmed")).toBeCloseTo(20);
    expect(cursorInSong(cursor(5.5, "paused"), "file")).toBeCloseTo(5.5);
  });

  it("is nowhere in a song it is not over, or while the set plays", () => {
    expect(cursorInSong(cursor(5.5), "trimmed")).toBeNull();
    expect(cursorInSong(cursor(5.5, "playing"), "file")).toBeNull();
  });
});
