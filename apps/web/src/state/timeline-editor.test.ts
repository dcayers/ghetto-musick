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
