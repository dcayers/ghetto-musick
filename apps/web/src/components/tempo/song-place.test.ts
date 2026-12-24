import { describe, expect, it } from "vitest";

import { aloneFrom, cursorInSong } from "./song-place.js";
import { buildPlan, soundingAt, type PlaybackPlan } from "../../lib/playback/plan.js";
import {
  TRACKS,
  type WorkspaceSet,
  type WorkspaceTrack,
  type WorkspaceTransition,
} from "../../lib/workspace-data.js";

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

describe("aloneFrom", () => {
  const spotify = { source: "streaming", streamingProvider: "spotify" } as const;
  const LENGTH = 200;

  /** Two songs with sixteen bars at 120 between them, which is 32 seconds. */
  const mixed = (
    technique: string,
    first: Partial<WorkspaceTrack> = {},
    second: Partial<WorkspaceTrack> = {},
  ) => {
    const songs = [first, second].map((over, at) =>
      track(`song-${at}`, { bpm: 120, durationSeconds: LENGTH, ...over }),
    );
    const made = buildPlan(
      {
        id: "set",
        name: "Set",
        items: songs.map(({ id }) => ({ id: `item-${id}`, trackId: id })),
      } as unknown as WorkspaceSet,
      songs,
      [
        {
          id: "mix",
          sourceTrackId: "song-0",
          targetTrackId: "song-1",
          technique,
          bars: 16,
        } as unknown as WorkspaceTransition,
      ],
      new Map(),
      "ready",
    );
    const from = aloneFrom(made, made.entries[1]!);
    return { from, made, heard: soundingAt(made, from).map(({ entry }) => entry.trackId) };
  };
  const MIX_STARTS = LENGTH - 32;

  it("is past the cut in a mix with Spotify on either side", () => {
    for (const [first, second] of [[spotify, spotify], [spotify, {}], [{}, spotify]] as const) {
      const { from, heard } = mixed("blend", first, second);
      expect(from).toBe(MIX_STARTS + 16);
      expect(heard).toEqual(["song-1"]);
    }
  });

  it("is where the song before is gone, whatever the technique between two files", () => {
    // A cut hands over at its middle. The song before an echo out rings on.
    for (const [technique, after] of [["cut", 16], ["echo-out", 32], ["blend", 32]] as const) {
      const { from, heard } = mixed(technique);
      expect(from, technique).toBe(MIX_STARTS + after);
      expect(heard, technique).toEqual(["song-1"]);
    }
  });

  it("is past its own fade beside a song that cannot be played, and at once with none before", () => {
    const { from, made } = mixed("blend", { source: null });
    expect(from).toBe(MIX_STARTS + 32);
    expect(aloneFrom(made, made.entries[0]!)).toBe(0);
  });
});
