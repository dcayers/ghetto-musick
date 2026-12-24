import { describe, expect, it } from "vitest";

import {
  SET_VALIDATION_ALGORITHM_VERSION,
  validateSet,
  type ValidatableSetEntry,
} from "./set-validation.js";

/** A clean entry: known tempo and key, file present, linked to the next. */
function entry(over: Partial<ValidatableSetEntry> & { trackId: string }): ValidatableSetEntry {
  return {
    title: over.trackId.toUpperCase(),
    bpm: 124,
    keySignature: "8A",
    fileMissing: false,
    hasTransitionToNext: true,
    ...over,
  };
}

const codes = (entries: ValidatableSetEntry[]) =>
  validateSet(entries).issues.map((issue) => `${issue.position}:${issue.code}`);

describe("validateSet", () => {
  it("stamps every result with the algorithm version", () => {
    expect(validateSet([]).algorithmVersion).toBe(SET_VALIDATION_ALGORITHM_VERSION);
  });

  it("reports nothing for a clean set", () => {
    expect(
      codes([entry({ trackId: "a" }), entry({ trackId: "b", keySignature: "9A" })]),
    ).toEqual([]);
  });

  it("does not ask the last entry for a transition into nothing", () => {
    expect(codes([entry({ trackId: "a", hasTransitionToNext: false })])).toEqual([]);
  });

  it("flags a missing local file as an error, the only error", () => {
    const result = validateSet([entry({ trackId: "a", fileMissing: true })]);

    expect(result.issues).toEqual([
      {
        code: "missing-file",
        severity: "error",
        position: 0,
        message: "A: the local file is missing",
      },
    ]);
  });

  it("flags a gap between adjacent entries on the outgoing one", () => {
    const result = validateSet([
      entry({ trackId: "a", hasTransitionToNext: false }),
      entry({ trackId: "b" }),
    ]);

    expect(result.issues).toEqual([
      expect.objectContaining({
        code: "missing-transition",
        severity: "warning",
        position: 0,
        message: "No transition planned from A to B",
      }),
    ]);
  });

  it("flags a tempo change beyond the pitch tolerance", () => {
    const [issue] = validateSet([
      entry({ trackId: "a", bpm: 124 }),
      entry({ trackId: "b", bpm: 140 }),
    ]).issues;

    expect(issue).toMatchObject({ code: "tempo-jump", severity: "warning", position: 0 });
    expect(issue?.message).toBe(
      "Tempo change from 124 to 140 BPM exceeds the ±6% pitch tolerance",
    );
  });

  it("accepts half- and double-time moves, as the scorer does", () => {
    expect(
      codes([entry({ trackId: "a", bpm: 70 }), entry({ trackId: "b", bpm: 140 })]),
    ).toEqual([]);
  });

  it("honours a configured tolerance", () => {
    const entries = [entry({ trackId: "a", bpm: 124 }), entry({ trackId: "b", bpm: 130 })];

    expect(validateSet(entries).issues).toEqual([]);
    expect(validateSet(entries, { tolerance: 0.02 }).issues.map((i) => i.code)).toEqual([
      "tempo-jump",
    ]);
  });

  it("treats unknown tempo and key as unknown, not as bad", () => {
    expect(
      codes([
        entry({ trackId: "a", bpm: null, keySignature: null }),
        entry({ trackId: "b", bpm: 180, keySignature: "3B" }),
      ]),
    ).toEqual([]);
  });

  it("warns on a harmonically distant key change but not on a wheel neighbour", () => {
    expect(
      codes([
        entry({ trackId: "a", keySignature: "8A" }),
        entry({ trackId: "b", keySignature: "9A" }),
        entry({ trackId: "c", keySignature: "2B" }),
      ]),
    ).toEqual(["1:key-clash"]);
  });

  it("names the nearest earlier occurrence of a repeated track", () => {
    const result = validateSet([
      entry({ trackId: "a" }),
      entry({ trackId: "b" }),
      entry({ trackId: "a" }),
      entry({ trackId: "a" }),
    ]);

    expect(result.issues.map((issue) => issue.message)).toEqual([
      "A also plays at position 1",
      "A also plays at position 3",
    ]);
  });

  it("does not take the two parts of one song for a repeat, or ask for a mix between them", () => {
    const [first, second] = [
      entry({ trackId: "a", outSeconds: 70, hasTransitionToNext: false }),
      entry({ trackId: "a", inSeconds: 70 }),
    ];
    expect(codes([first, second])).toEqual([]);
    // With a stretch taken out of the middle.
    expect(codes([first, { ...second, inSeconds: 95 }])).toEqual([]);
  });

  it("still counts a song that starts over as a repeat, with no mix to ask for", () => {
    const again = [
      entry({ trackId: "a", outSeconds: 70, hasTransitionToNext: false }),
      entry({ trackId: "a", inSeconds: 40 }),
    ];
    expect(codes(again)).toEqual(["1:duplicate-track"]);
    // The whole of it, twice running.
    expect(
      codes([entry({ trackId: "a", hasTransitionToNext: false }), entry({ trackId: "a" })]),
    ).toEqual(["1:duplicate-track"]);
  });

  it("counts a split song that comes back later as a repeat of its nearer part", () => {
    const result = validateSet([
      entry({ trackId: "a", outSeconds: 70, hasTransitionToNext: false }),
      entry({ trackId: "a", inSeconds: 70 }),
      entry({ trackId: "b" }),
      entry({ trackId: "a", inSeconds: 90 }),
    ]);
    expect(result.issues.map((issue) => issue.message)).toEqual(["A also plays at position 2"]);
  });

  it("lets a reprise outside the duplicate window through", () => {
    const entries = [entry({ trackId: "a" }), entry({ trackId: "b" }), entry({ trackId: "a" })];

    expect(codes(entries)).toEqual(["2:duplicate-track"]);
    expect(validateSet(entries, { duplicateWindow: 1 }).issues).toEqual([]);
  });

  it("orders issues by position, then by rule — the same every run", () => {
    const entries = [
      entry({ trackId: "a", fileMissing: true, bpm: 100, hasTransitionToNext: false }),
      entry({ trackId: "b", keySignature: "2B" }),
      entry({ trackId: "a", fileMissing: true }),
    ];

    const first = validateSet(entries);
    expect(first.issues.map((issue) => `${issue.position}:${issue.code}`)).toEqual([
      "0:missing-file",
      "0:missing-transition",
      "0:tempo-jump",
      "0:key-clash",
      "1:key-clash",
      "2:missing-file",
      "2:duplicate-track",
    ]);
    // Repeatable (§26): a second run is indistinguishable from the first.
    expect(validateSet(entries)).toEqual(first);
  });
});
