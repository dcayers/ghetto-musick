import { describe, expect, it } from "vitest";

import { leftOutOfCrate, trimmedCount } from "./crate-notes.js";

describe("what a crate leaves out", () => {
  const note = (effects: number | null, trimmed: number) =>
    leftOutOfCrate({ subject: "this set", effects, trimmed });

  it("says nothing of a set that has neither, or whose effects are not known", () => {
    expect(note(0, 0)).toBeNull();
    expect(note(null, 0)).toBeNull();
  });

  it("names the effects", () => {
    expect(note(1, 0)).toBe(
      "A crate only lists tracks, so this set’s 1 effect will not be in it.",
    );
  });

  it("names the trims, and what Serato does instead", () => {
    expect(note(0, 1)).toBe(
      "A crate only lists tracks, so the trim on 1 track in this set will not be in it. That track plays whole in Serato.",
    );
    expect(note(null, 3)).toContain("the trims on 3 tracks in this set");
  });

  it("names both in one sentence", () => {
    expect(note(2, 3)).toBe(
      "A crate only lists tracks, so this set’s 2 effects and the trims on 3 tracks will not be in it. Those tracks play whole in Serato.",
    );
  });

  it("counts a track with either end trimmed, and not one with neither", () => {
    expect(
      trimmedCount([
        { inSeconds: 5, outSeconds: null },
        { inSeconds: null, outSeconds: 60 },
        { inSeconds: null, outSeconds: null },
        {},
      ]),
    ).toBe(2);
  });
});
