import { describe, expect, it } from "vitest";

import { CHAINS, ROUTINES } from "./combo-lessons.js";
import { CUE_LESSONS } from "./cue-lessons.js";
import { DECK_LESSONS } from "./deck-lessons.js";
import { LESSONS, SHOWN_LESSONS } from "./lessons.js";
import { TRANSITIONS } from "./transitions.js";

/** The page opens any lesson by its id alone, whichever group it is in. */
describe("lesson addresses", () => {
  it("no two lessons share one", () => {
    const ids = [...DECK_LESSONS, ...CUE_LESSONS, ...LESSONS, ...TRANSITIONS, ...ROUTINES, ...CHAINS].map((l) => l.id);
    expect(new Set([...ids, "own"]).size).toBe(ids.length + 1);
  });

  it("the crab is ported but not offered, alone or in a routine", () => {
    expect(LESSONS.filter((l) => !SHOWN_LESSONS.includes(l)).map((l) => l.id)).toEqual(["crab"]);
    expect(ROUTINES.flatMap((r) => r.parts.map((p) => p.lesson.id))).not.toContain("crab");
  });
});
