import { describe, expect, it } from "vitest";

import { toTrackDto, type TrackWithFile } from "./track-dto.js";

/**
 * The tempo and key a track leaves the API with.
 *
 * Every client treats `keySignature` as a Camelot code: the library sorts and
 * filters on it and labels it "Camelot". The column was not always written
 * that way — the Serato import used to store the key as Serato wrote it — so
 * the mapper is where a row holding "Em" stops being shown as "Camelot Em".
 */

const NOW = new Date("2026-12-24T00:00:00.000Z");

const row = (over: Partial<TrackWithFile>): TrackWithFile => ({
  id: "0190a8c0-0000-7000-8000-000000000001",
  workspaceId: "0190a8c0-0000-7000-8000-000000000002",
  title: "Awake",
  artist: "Solomun",
  importedBpm: null,
  bpmByHand: null,
  importedKeySignature: null,
  keySignatureByHand: null,
  firstBeatSeconds: null,
  timeSignature: null,
  album: null,
  genre: null,
  durationSeconds: null,
  energy: null,
  sourceProvider: null,
  sourceExternalId: null,
  sourceSyncedAt: null,
  sourceMetadataHash: null,
  tags: [],
  version: 1,
  deletedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

/** A stored `Decimal`, which the mapper only ever calls `Number()` on. */
const decimal = (value: number) =>
  ({ valueOf: () => value }) as unknown as TrackWithFile["importedBpm"];

const keyOut = (importedKeySignature: string | null) =>
  toTrackDto(row({ importedKeySignature })).keySignature;

describe("toTrackDto: keySignature", () => {
  it("passes a Camelot code through", () => {
    expect(keyOut("8A")).toBe("8A");
    expect(keyOut("12B")).toBe("12B");
  });

  it("sends a key stored as a musical key out as its Camelot code", () => {
    expect(keyOut("Em")).toBe("9A");
    expect(keyOut("F#m")).toBe("11A");
    expect(keyOut("C")).toBe("8B");
  });

  it("sends a stored key that is not a key out as unknown", () => {
    expect(keyOut("off-key")).toBeNull();
  });

  it("keeps an absent key absent", () => {
    expect(keyOut(null)).toBeNull();
  });
});

describe("toTrackDto: values set by hand", () => {
  it("puts one before an imported one, and says which it is", () => {
    const track = toTrackDto(
      row({
        importedBpm: decimal(64),
        bpmByHand: decimal(128.5),
        importedKeySignature: "Em",
        keySignatureByHand: "8A",
        firstBeatSeconds: decimal(0.422),
      }),
    );

    expect(track).toMatchObject({
      bpm: 128.5,
      keySignature: "8A",
      setByHand: { bpm: true, keySignature: true },
      firstBeatSeconds: 0.422,
    });
  });

  it("decides tempo and key apart", () => {
    const track = toTrackDto(
      row({ importedBpm: decimal(124), importedKeySignature: "6A", keySignatureByHand: "7A" }),
    );

    expect(track).toMatchObject({
      bpm: 124,
      keySignature: "7A",
      setByHand: { bpm: false, keySignature: true },
    });
  });

  it("calls nothing set by hand on a track with neither", () => {
    expect(toTrackDto(row({}))).toMatchObject({
      bpm: null,
      keySignature: null,
      setByHand: { bpm: false, keySignature: false },
      firstBeatSeconds: null,
    });
  });
});
