import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useSetTempo } from "./set-tempo.js";
import { TRACKS, type WorkspaceTrack } from "../../lib/workspace-data.js";
import { useWorkspace } from "../../state/workspace.js";

const track = (title: string, overrides: Partial<WorkspaceTrack> = {}): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id: title.toLowerCase(),
  title,
  artist: "Tone",
  bpm: null,
  isDemo: false,
  ...overrides,
});

const { open, goThrough, goOnTo, close } = useSetTempo.getState();
const songs = () => useSetTempo.getState().queue.songs;

describe("which songs the dialog can go on to", () => {
  const before = useWorkspace.getState();
  beforeEach(() => {
    useWorkspace.setState({
      tracks: [
        track("Delta"),
        track("Alpha", { artist: "Cloud" }),
        track("Timed", { bpm: 128 }),
        track("Charlie"),
      ],
      filters: before.filters,
    });
  });
  afterEach(() => {
    close();
    useWorkspace.setState(before, true);
  });

  it("are those with no tempo, in the order the library shows them", () => {
    open("charlie");
    expect(useSetTempo.getState()).toMatchObject({
      trackId: "charlie",
      queue: { songs: ["alpha", "charlie", "delta"], startedAt: 1 },
      isGoingThrough: false,
    });
  });

  it("are only those that the library's filters let through", () => {
    useWorkspace.getState().setFilters({ query: "tone" });
    open("timed");
    expect(songs()).toEqual(["charlie", "delta"]);
  });

  it("are the ones on screen when the library itself opens it", () => {
    open("delta", ["delta", "charlie"]);
    expect(songs()).toEqual(["delta", "charlie"]);
  });

  it("stay the same as the dialog goes on, and it goes nowhere once it is closed", () => {
    goThrough(["alpha", "charlie", "delta"]);
    expect(useSetTempo.getState()).toMatchObject({ trackId: "alpha", isGoingThrough: true });
    goOnTo("charlie");
    expect(useSetTempo.getState().trackId).toBe("charlie");
    expect(songs()).toEqual(["alpha", "charlie", "delta"]);
    close();
    goOnTo("delta");
    expect(useSetTempo.getState().trackId).toBeNull();
  });

  it("does not open for none", () => {
    goThrough([]);
    expect(useSetTempo.getState().trackId).toBeNull();
  });
});
