import { describe, expect, it } from "vitest";

import {
  activeSetTransitionIds,
  type WorkspaceSet,
  type WorkspaceTransition,
} from "../../lib/workspace-data.js";
import { edgeLabelParts, edgeLabelText, edgeName, legsOf, setPathLegs } from "./edge-plan.js";

function transition(
  id: string,
  from: string,
  to: string,
  technique = "blend",
): WorkspaceTransition {
  return {
    id,
    sourceTrackId: from,
    targetTrackId: to,
    technique,
    confidence: null,
    bars: null,
    mixOutCueId: null,
    mixInCueId: null,
    notes: "",
    origin: "manual",
    provenance: "manual",
    warnings: [],
    fx: [],
    tags: [],
  };
}

function setOf(...trackIds: string[]): WorkspaceSet {
  return {
    id: "set",
    name: "Set",
    items: trackIds.map((trackId, index) => ({ id: `item-${index}`, trackId, notes: null })),
    targetBpm: null,
    targetKey: null,
  };
}

describe("setPathLegs", () => {
  const ab = transition("ab", "a", "b");
  const bc = transition("bc", "b", "c");
  const ac = transition("ac", "a", "c");
  const ba = transition("ba", "b", "a");

  it("marks the transitions between consecutive tracks, counted from one", () => {
    const path = setPathLegs(setOf("a", "b", "c"), [ac, bc, ab]);
    expect(path.get("ab")).toEqual([{ from: 1, to: 2 }]);
    expect(path.get("bc")).toEqual([{ from: 2, to: 3 }]);
  });

  it("leaves out a transition between two set tracks that are not neighbours", () => {
    const path = setPathLegs(setOf("a", "b", "c"), [ab, bc, ac]);
    expect(path.has("ac")).toBe(false);
    expect(legsOf(path, "ac")).toEqual([]);
  });

  it("is directed: the way back is another transition", () => {
    const path = setPathLegs(setOf("a", "b"), [ba, ab]);
    expect([...path.keys()]).toEqual(["ab"]);
  });

  it("keeps the numbers right across a pair with no transition", () => {
    const cd = transition("cd", "c", "d");
    const path = setPathLegs(setOf("a", "b", "c", "d"), [ab, cd]);
    expect(path.get("cd")).toEqual([{ from: 3, to: 4 }]);
  });

  it("gives a transition the set plays twice both of its places", () => {
    const path = setPathLegs(setOf("a", "b", "a", "b"), [ab, ba]);
    expect(path.get("ab")).toEqual([
      { from: 1, to: 2 },
      { from: 3, to: 4 },
    ]);
    expect(path.get("ba")).toEqual([{ from: 2, to: 3 }]);
  });

  it("marks one route of a pair with several, the one the set clock plays", () => {
    const echo = transition("ab-echo", "a", "b", "echo-out");
    const transitions = [ab, echo, bc];
    const set = setOf("a", "b", "c");
    const path = setPathLegs(set, transitions);
    expect([...path.keys()]).toEqual(["ab", "bc"]);
    expect([...path.keys()]).toEqual(activeSetTransitionIds(set, transitions));
  });

  it("is empty for a set too short to have a transition", () => {
    expect(setPathLegs(setOf(), [ab]).size).toBe(0);
    expect(setPathLegs(setOf("a"), [ab]).size).toBe(0);
  });
});

describe("edgeLabelParts", () => {
  const base = { technique: "echo-out", bars: 16, legs: [], simplified: false };

  it("says the technique and the length", () => {
    expect(edgeLabelParts(base)).toEqual({
      position: null,
      technique: "Echo out",
      bars: "16 bars",
    });
  });

  it("shows a length that is not set as a dash, never as zero", () => {
    for (const bars of [null, undefined, Number.NaN]) {
      expect(edgeLabelParts({ ...base, bars }).bars).toBe("— bars");
    }
  });

  it("adds the place in the set only for an edge the set plays", () => {
    expect(edgeLabelParts({ ...base, legs: [{ from: 2, to: 3 }] }).position).toBe("2 → 3");
    expect(
      edgeLabelParts({
        ...base,
        legs: [
          { from: 1, to: 2 },
          { from: 5, to: 6 },
        ],
      }).position,
    ).toBe("1 → 2, 5 → 6");
  });

  it("drops the length, and keeps the place, once the canvas simplifies", () => {
    const parts = edgeLabelParts({ ...base, legs: [{ from: 2, to: 3 }], simplified: true });
    expect(parts).toEqual({ position: "2 → 3", technique: "Echo out", bars: null });
  });

  it("names an unmapped technique by its id", () => {
    expect(edgeLabelParts({ ...base, technique: "tape-stop" }).technique).toBe("tape-stop");
  });
});

describe("edgeLabelText", () => {
  it("holds every word drawn and none that is left out", () => {
    const parts = { position: "2 → 3", technique: "Cut", bars: "8 bars" };
    expect(edgeLabelText(parts)).toBe("2 → 3  Cut  8 bars");
    expect(edgeLabelText({ ...parts, position: null, bars: null })).toBe("Cut");
  });
});

describe("edgeName", () => {
  const base = {
    technique: "long-blend",
    bars: 32,
    legs: [],
    fromTitle: "Strobe",
    toTitle: "Opus",
    isAiSuggested: false,
  };

  it("says everything the edge draws", () => {
    expect(edgeName({ ...base, legs: [{ from: 2, to: 3 }] })).toBe(
      "Long blend from Strobe to Opus, 32 bars, 2 to 3 in the set",
    );
  });

  it("calls an edge the set does not play an alternative route", () => {
    expect(edgeName(base)).toBe("Long blend from Strobe to Opus, 32 bars, alternative route");
  });

  it("says a length is not set rather than reading out the null", () => {
    const name = edgeName({ ...base, bars: null });
    expect(name).toContain(", length not set,");
    expect(name).not.toMatch(/null|undefined|NaN|0 bars/);
  });

  it("leaves the endpoints out when a track is unknown", () => {
    expect(edgeName({ ...base, toTitle: null })).toBe("Long blend, 32 bars, alternative route");
  });
});
