import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  hasShown,
  keepPlace,
  markShown,
  placeOf,
  resumeFollowing,
  useTimelineEditor,
} from "./timeline-editor.js";
import { useWorkspace } from "./workspace.js";

const editor = () => useTimelineEditor.getState();

afterEach(() => {
  useWorkspace.setState({ selectedTransitionId: null });
  editor().setFollow("on");
});

describe("how the timeline was left", () => {
  it("keeps a zoom and a place for each thing that is shown", () => {
    editor().setZoom("friday", 4);
    editor().setZoom("saturday", null);
    keepPlace("friday", { leftSeconds: 90, top: 12 });

    expect(editor().zooms).toMatchObject({ friday: 4, saturday: null });
    expect(placeOf("friday")).toEqual({ leftSeconds: 90, top: 12 });
    expect(placeOf("saturday")).toBeUndefined();
  });

  it("knows a transition it has shown until another is selected", () => {
    useWorkspace.setState({ selectedTransitionId: "ab" });
    expect(hasShown("ab")).toBe(false);
    markShown("ab");
    expect(hasShown("ab")).toBe(true);

    useWorkspace.setState({ selectedTransitionId: "bc" });
    useWorkspace.setState({ selectedTransitionId: "ab" });
    expect(hasShown("ab")).toBe(false);
  });

  it("follows again after a scroll had ended it, and not after the DJ had", () => {
    editor().setFollow("away");
    resumeFollowing();
    expect(editor().follow).toBe("on");

    editor().setFollow("off");
    resumeFollowing();
    expect(editor().follow).toBe("off");
  });
});

describe("one end of a loop, waiting for the other", () => {
  const { setId, set, tracks, transitions, announce } = useWorkspace.getState();
  const said = vi.fn<(message: string | null) => void>();
  const song = (id: string) => ({ ...tracks[0]!, id, title: id, durationSeconds: 100, bpm: 120 });
  const item = (id: string, trackId: string, trim = {}) => ({
    ...set.items[0]!,
    id,
    trackId,
    inSeconds: null,
    outSeconds: null,
    ...trim,
  });
  const songs = (...items: ReturnType<typeof item>[]) =>
    useWorkspace.setState({ set: { ...set, items } });
  const A = item("1", "a");
  const B = item("2", "b");
  const C = item("3", "c");

  beforeEach(() => {
    said.mockReset();
    useWorkspace.setState({
      setId: "friday",
      set: { ...set, items: [A, B, C] },
      tracks: ["a", "b", "c"].map(song),
      transitions: [],
      announce: said,
    });
    // Twenty seconds into the second song.
    editor().markLoop({ setId: "friday", edge: "start", seconds: 120 });
  });
  afterEach(() => {
    editor().markLoop(null);
    useWorkspace.setState({ setId, set, tracks, transitions, announce });
  });

  const isGone = (edge: "start" | "end" = "start") => {
    expect(editor().loopMark).toBeNull();
    expect(said.mock.calls).toEqual([
      [`The loop ${edge} is gone, because the music it was on has moved. Set it again.`],
    ]);
  };
  const isThere = () => {
    expect(editor().loopMark).toMatchObject({ edge: "start", seconds: 120 });
    expect(said).not.toHaveBeenCalled();
  };

  it("goes when a song before it is removed, trimmed or moved, and says so once", () => {
    songs(B, C);
    isGone();
    songs(A, B, C);
    expect(said).toHaveBeenCalledTimes(1);
  });

  it("goes when the song before it is cut shorter", () => {
    editor().markLoop({ setId: "friday", edge: "end", seconds: 120 });
    songs(item("1", "a", { outSeconds: 90 }), B, C);
    isGone("end");
  });

  it("goes when its song changes places with one as long", () => {
    songs(A, C, B);
    isGone();
  });

  it("goes when its own song starts further in", () => {
    songs(A, item("2", "b", { inSeconds: 8 }), C);
    isGone();
  });

  it("goes when a mix before it pulls its song forward", () => {
    useWorkspace.setState({
      transitions: [
        {
          id: "ab",
          sourceTrackId: "a",
          targetTrackId: "b",
          bars: 8,
        } as (typeof transitions)[number],
      ],
    });
    isGone();
  });

  it("stays when what is edited is after it, or moves no music", () => {
    songs(A, B);
    songs(A, B, item("4", "a"), C);
    // Its own end, and what is after that with it.
    songs(A, item("2", "b", { outSeconds: 60 }), C);
    // The server's own id for a song that was just added, and a song read again.
    songs(A, item("server-2", "b", { outSeconds: 60 }), C);
    useWorkspace.setState({ tracks: ["a", "b", "c"].map(song) });
    useWorkspace.setState({ selectedTransitionId: null });
    isThere();
  });

  it("stays in its set while another is open", () => {
    useWorkspace.setState({ setId: "saturday", set: { ...set, items: [C] } });
    songs(A);
    isThere();
    useWorkspace.setState({ setId: "friday", set: { ...set, items: [A, B, C] } });
    isThere();
  });

  it("goes with the last song", () => {
    songs();
    isGone();
  });
});

describe("what the timeline snaps to", () => {
  const KEY = "flowgraph.timeline.snap.v1";
  let kept: Map<string, string>;

  beforeEach(() => {
    kept = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  /** The store as it is after a reload. */
  const reloaded = async () => {
    vi.resetModules();
    return (await import("./timeline-editor.js")).useTimelineEditor;
  };

  it("is beats until something else is chosen", async () => {
    expect((await reloaded()).getState().snap).toEqual({ mode: "beats", last: "beats" });
  });

  it("is kept across a reload, with what turning it on again goes back to", async () => {
    const before = await reloaded();
    before.getState().setSnap("bars");
    expect(before.getState().toggleSnap()).toBe("off");

    const after = await reloaded();
    expect(after.getState().snap).toEqual({ mode: "off", last: "bars" });
    expect(after.getState().toggleSnap()).toBe("bars");
    expect((await reloaded()).getState().snap).toEqual({ mode: "bars", last: "bars" });
  });

  it.each(["not json", "null", "7", '{"mode":"thirds"}', '{"last":"bars"}'])(
    "is beats when what was kept is %s",
    async (text) => {
      kept.set(KEY, text);
      expect((await reloaded()).getState().snap.mode).toBe("beats");
    },
  );

  it("works in a browser that keeps nothing", async () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new DOMException("", "SecurityError");
      },
      setItem: () => {
        throw new DOMException("", "QuotaExceededError");
      },
    });
    const store = await reloaded();
    store.getState().setSnap("bars");
    expect(store.getState().snap.mode).toBe("bars");
  });
});
