import { describe, expect, it } from "vitest";

import { toTrackDto, type TrackWithFile } from "./track-dto.js";

/**
 * The key a track leaves the API with.
 *
 * Every client treats `keySignature` as a Camelot code: the library sorts and
 * filters on it and labels it "Camelot". The column was not always written
 * that way — the Serato import used to store the key as Serato wrote it — so
 * the mapper is where a row holding "Em" stops being shown as "Camelot Em".
 */

const NOW = new Date("2026-12-24T00:00:00.000Z");

const row = (keySignature: string | null): TrackWithFile => ({
  id: "0190a8c0-0000-7000-8000-000000000001",
  workspaceId: "0190a8c0-0000-7000-8000-000000000002",
  title: "Awake",
  artist: "Solomun",
  bpm: null,
  keySignature,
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
});

describe("toTrackDto: keySignature", () => {
  it("passes a Camelot code through", () => {
    expect(toTrackDto(row("8A")).keySignature).toBe("8A");
    expect(toTrackDto(row("12B")).keySignature).toBe("12B");
  });

  it("sends a key stored as a musical key out as its Camelot code", () => {
    expect(toTrackDto(row("Em")).keySignature).toBe("9A");
    expect(toTrackDto(row("F#m")).keySignature).toBe("11A");
    expect(toTrackDto(row("C")).keySignature).toBe("8B");
  });

  it("sends a stored key that is not a key out as unknown", () => {
    expect(toTrackDto(row("off-key")).keySignature).toBeNull();
  });

  it("keeps an absent key absent", () => {
    expect(toTrackDto(row(null)).keySignature).toBeNull();
  });
});
