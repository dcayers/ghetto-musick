import { describe, expect, it } from "vitest";

import { MAX_EFFECT_SECONDS } from "./set-effect.js";
import { createTrackSchema, updateTrackSchema } from "./track.js";

/** Why a body was refused, or nothing when it was not. */
const refusals = (body: unknown): string[] =>
  updateTrackSchema.safeParse(body).error?.issues.map((issue) => issue.message) ?? [];

describe("changing a track", () => {
  it.each([
    ["the slowest tempo", { bpm: 40 }],
    ["the fastest tempo", { bpm: 250 }],
    ["a tempo with two decimals", { bpm: 133.99 }],
    ["a key", { keySignature: "12B" }],
    ["a first beat at the start of the song", { firstBeatSeconds: 0 }],
    ["a first beat between two milliseconds", { firstBeatSeconds: 0.42236 }],
    ["a first beat a day in", { firstBeatSeconds: MAX_EFFECT_SECONDS }],
    ["a rating on its own", { energy: 3 }],
    ["everything at once", { energy: 3, bpm: 128, keySignature: "8A", firstBeatSeconds: 0.42 }],
    ["everything cleared", { energy: null, bpm: null, keySignature: null, firstBeatSeconds: null }],
  ])("takes %s", (_case, body) => {
    expect(updateTrackSchema.parse(body)).toEqual(body);
  });

  it.each([
    ["too slow", { bpm: 39.99 }, "A tempo is between 40 and 250 BPM"],
    ["too fast", { bpm: 250.01 }, "A tempo is between 40 and 250 BPM"],
    ["a third decimal", { bpm: 128.125 }, "A tempo has at most two decimal places"],
    ["another notation", { keySignature: "Am" }, "Expected Camelot notation, e.g. 8A or 12B"],
    ["a key off the wheel", { keySignature: "13A" }, "Expected Camelot notation, e.g. 8A or 12B"],
    [
      "a beat before the song",
      { firstBeatSeconds: -0.001 },
      "The first beat cannot be before the start of the song",
    ],
    ["nothing", {}, "Provide at least one field to update"],
    ["a misspelled field", { tempo: 128 }, "Provide at least one field to update"],
  ])("refuses %s, and says why", (_case, body, message) => {
    expect(refusals(body)).toEqual([message]);
  });

  it.each([
    ["a tempo in words", { bpm: "128" }],
    ["a first beat past a day", { firstBeatSeconds: MAX_EFFECT_SECONDS + 1 }],
    ["one good value beside a bad one", { bpm: 128, keySignature: "H" }],
  ])("refuses %s", (_case, body) => {
    expect(refusals(body)).toHaveLength(1);
  });

  it("takes every tempo there is to two decimals", () => {
    // The check divides, and a hundredth has no exact binary form.
    const refused = Array.from({ length: 21_001 }, (_, step) => (4000 + step) / 100).filter(
      (bpm) => !updateTrackSchema.safeParse({ bpm }).success,
    );
    expect(refused).toEqual([]);
  });
});

it("holds the tempo of a track typed in whole to the same rule", () => {
  const track = { title: "Strobe", artist: "deadmau5" };
  expect(createTrackSchema.safeParse({ ...track, bpm: 128 }).success).toBe(true);
  expect(createTrackSchema.safeParse({ ...track, bpm: 300 }).success).toBe(false);
});
