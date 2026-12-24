import { afterEach, describe, expect, it } from "vitest";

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
