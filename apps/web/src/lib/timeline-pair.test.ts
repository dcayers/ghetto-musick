import { describe, expect, it } from "vitest";

import { isPlayedBySet, outsideSetReason } from "./timeline-pair.js";
import type { WorkspaceTransition } from "./workspace-data.js";

const link = (id: string, from: string, to: string, technique = "blend"): WorkspaceTransition => ({
  id,
  sourceTrackId: from,
  targetTrackId: to,
  technique,
  tags: [],
  notes: "",
  confidence: null,
  bars: 16,
  mixOutCueId: null,
  mixInCueId: null,
  fx: [],
  warnings: [],
  origin: "manual",
  provenance: "manual",
});

const ab = link("ab", "a", "b");
const abEcho = link("ab-echo", "a", "b", "echo-out");
const ca = link("ca", "c", "a");
const all = [ab, abEcho, ca];

describe("whether the set plays a transition", () => {
  it("does when its tracks are neighbours in that order", () => {
    expect(isPlayedBySet(ab, ["a", "b", "c"], all)).toBe(true);
    expect(isPlayedBySet(ab, ["c", "a", "b"], all)).toBe(true);
  });

  it("does not the other way round, or with a track in between", () => {
    expect(isPlayedBySet(ab, ["b", "a"], all)).toBe(false);
    expect(isPlayedBySet(ab, ["a", "c", "b"], all)).toBe(false);
    expect(isPlayedBySet(ab, [], all)).toBe(false);
  });

  it("does not when the set uses another transition between the same two", () => {
    expect(isPlayedBySet(abEcho, ["a", "b"], all)).toBe(false);
  });

  it("looks at every place a repeated track is played", () => {
    expect(isPlayedBySet(ca, ["a", "b", "c", "a"], all)).toBe(true);
  });
});

describe("why one is not in the set", () => {
  it("names the set and the reason", () => {
    expect(outsideSetReason(ca, ["a", "b"], all, "Friday")).toBe(
      "These two tracks are not next to each other in Friday, so this mix is not in it.",
    );
    expect(outsideSetReason(abEcho, ["a", "b"], all, "Friday")).toBe(
      "Friday plays Blend between these two, so this mix is not in it.",
    );
    expect(outsideSetReason(ca, [], all, null)).toContain("no set open");
  });
});
