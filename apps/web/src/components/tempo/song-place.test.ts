import { describe, expect, it } from "vitest";

import { cursorInSong } from "./song-place.js";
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
