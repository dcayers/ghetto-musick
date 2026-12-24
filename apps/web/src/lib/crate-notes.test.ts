import { describe, expect, it } from "vitest";

import { leftOutOfCrate, trimmedCount } from "./crate-notes.js";
import type { CrateEntry } from "./export-api.js";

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

  it("says trims are left out where it is not known whether there are any", () => {
    expect(leftOutOfCrate({ subject: "this version", effects: 0, trimmed: null })).toBe(
      "A crate only lists tracks, so any trims in this version will not be in it. A trimmed track plays whole in Serato.",
    );
    expect(leftOutOfCrate({ subject: "this version", effects: 2, trimmed: null })).toBe(
      "A crate only lists tracks, so this version’s 2 effects and any trims will not be in it. A trimmed track plays whole in Serato.",
    );
  });
});

describe("how many tracks of a crate are trimmed", () => {
  const entry = (trackId: string, status: CrateEntry["status"]) => ({ trackId, status });

  it("counts a track with either end trimmed, and not one with neither", () => {
    expect(
      trimmedCount(
        [
          { trackId: "a", inSeconds: 5, outSeconds: null },
          { trackId: "b", inSeconds: null, outSeconds: 60 },
          { trackId: "c", inSeconds: null, outSeconds: null },
          { trackId: "d" },
        ],
        ["a", "b", "c", "d"].map((id) => entry(id, "included")),
      ),
    ).toBe(2);
  });

  it("counts a track whose file is missing, which is written, and none that is left out", () => {
    const trimmed = ["gone", "streamed", "fileless"].map((trackId) => ({ trackId, inSeconds: 5 }));
    expect(
      trimmedCount(trimmed, [
        entry("gone", "missing"),
        entry("streamed", "streaming"),
        entry("fileless", "no-file"),
      ]),
    ).toBe(1);
  });

  it("counts a track that is there twice once, whichever of the two is trimmed", () => {
    const listed = [entry("a", "included"), entry("a", "repeat")];
    const whole = { trackId: "a" };
    const cut = { trackId: "a", outSeconds: 60 };
    expect(trimmedCount([cut, cut], listed)).toBe(1);
    expect(trimmedCount([whole, cut], listed)).toBe(1);
    expect(trimmedCount([whole, whole], listed)).toBe(0);
  });
});
