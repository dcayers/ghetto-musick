import { describe, expect, it } from "vitest";

import { MAX_EFFECT_SECONDS } from "./set-effect.js";
import {
  TRIM_ORDER_MESSAGE,
  addSetItemSchema,
  setItemSchema,
  toStoredSeconds,
  trimLeavesAudio,
  updateSetItemSchema,
} from "./set.js";

const ID = "019437a0-0000-7000-8000-000000000001";

/** The two requests that carry in and out points hold them to the same rules. */
const requests = [
  ["adding an item", addSetItemSchema, { trackId: ID }],
  ["updating an item", updateSetItemSchema, {}],
] as const;

describe.each(requests)("trimming while %s", (_name, schema, base) => {
  it.each([
    ["in at the start of the audio", { inSeconds: 0 }, true],
    ["in before the audio", { inSeconds: -0.001 }, false],
    ["in a day later", { inSeconds: MAX_EFFECT_SECONDS }, true],
    ["in past a day", { inSeconds: MAX_EFFECT_SECONDS + 1 }, false],
    ["out one millisecond in", { outSeconds: 0.001 }, true],
    ["out where it starts", { outSeconds: 0 }, false],
    ["out sooner than can be stored", { outSeconds: 0.0004 }, false],
    ["out a day later", { outSeconds: MAX_EFFECT_SECONDS }, true],
    ["out past a day", { outSeconds: MAX_EFFECT_SECONDS + 1 }, false],
    ["both, in order", { inSeconds: 12.5, outSeconds: 200 }, true],
    ["both, a millisecond apart", { inSeconds: 1, outSeconds: 1.001 }, true],
    ["both, less than that apart", { inSeconds: 1.0001, outSeconds: 1.0004 }, false],
    ["both on one moment", { inSeconds: 60, outSeconds: 60 }, false],
    ["both, the wrong way round", { inSeconds: 60, outSeconds: 30 }, false],
    ["neither, in so many words", { inSeconds: null, outSeconds: null }, true],
    ["one of them only", { inSeconds: 60, outSeconds: null }, true],
    ["a time in words", { inSeconds: "1:00" }, false],
  ])("%s", (_case, trim, accepted) => {
    expect(schema.safeParse({ ...base, ...trim }).success).toBe(accepted);
  });

  it("says what is wrong with two points out of order, and where", () => {
    const { error } = schema.safeParse({ ...base, inSeconds: 60, outSeconds: 30 });

    expect(error?.issues).toEqual([
      expect.objectContaining({ message: TRIM_ORDER_MESSAGE, path: ["outSeconds"] }),
    ]);
  });
});

describe("updating an item", () => {
  it("accepts any one field alone, null to clear it included", () => {
    for (const patch of [
      { inSeconds: 8 },
      { outSeconds: 200 },
      { notes: "Let the vocal finish" },
      { inSeconds: null },
      { outSeconds: null },
      { notes: null },
    ]) {
      expect(updateSetItemSchema.parse(patch)).toEqual(patch);
    }
  });

  it("refuses a patch that changes nothing, a field it does not have included", () => {
    expect(updateSetItemSchema.safeParse({}).success).toBe(false);
    expect(updateSetItemSchema.safeParse({ trackId: ID }).success).toBe(false);
  });
});

describe("whether a trim leaves anything to play", () => {
  it("measures from the start of the audio when there is no in point", () => {
    expect(trimLeavesAudio({ inSeconds: null, outSeconds: 0.001 })).toBe(true);
    expect(trimLeavesAudio({ outSeconds: 0.0004 })).toBe(false);
  });

  it("cannot say, and so does not object, when there is no out point", () => {
    // The end of the audio is not known here.
    expect(trimLeavesAudio({ inSeconds: MAX_EFFECT_SECONDS, outSeconds: null })).toBe(true);
    expect(trimLeavesAudio({})).toBe(true);
  });

  it("agrees with what is stored, whichever way each point rounds", () => {
    // The two go to the database rounded. A pair accepted here that became one
    // moment there would be refused by the constraint, as a server error.
    for (let step = 0; step < 4000; step += 1) {
      const inSeconds = 61 + step / 1_000_000;
      const outSeconds = inSeconds + 0.0009;
      expect(trimLeavesAudio({ inSeconds, outSeconds })).toBe(
        toStoredSeconds(outSeconds) > toStoredSeconds(inSeconds),
      );
    }
  });
});

describe("an item as returned", () => {
  const item = {
    id: ID,
    trackId: ID,
    rank: "n",
    notes: null,
    inSeconds: null,
    outSeconds: 187.25,
    track: {
      id: ID,
      workspaceId: ID,
      title: "Strobe",
      artist: "deadmau5",
      album: null,
      genre: null,
      durationSeconds: null,
      bpm: 128,
      keySignature: null,
      timeSignature: null,
      energy: null,
      tags: [],
      version: 1,
      source: null,
      streamingProvider: null,
      createdAt: "2026-12-24T12:00:00.000Z",
      updatedAt: "2026-12-24T12:00:00.000Z",
    },
  };

  it("always says where it comes in and goes out", () => {
    expect(setItemSchema.parse(item)).toMatchObject({ inSeconds: null, outSeconds: 187.25 });
    // Never left out: silence would be read as untrimmed.
    expect(setItemSchema.safeParse({ ...item, inSeconds: undefined }).success).toBe(false);
    expect(setItemSchema.safeParse({ ...item, outSeconds: undefined }).success).toBe(false);
  });
});
