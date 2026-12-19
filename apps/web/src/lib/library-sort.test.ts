import { describe, expect, it } from "vitest";

import {
  DEFAULT_SORT,
  SORT_FIELD_IDS,
  availableSortFields,
  camelotOrder,
  describeSort,
  parseSort,
  serializeSort,
  sortTracks,
  type LibrarySort,
} from "./library-sort.js";
import { TRACKS, type WorkspaceTrack } from "./workspace-data.js";

const BASE = TRACKS[0]!;

function track(id: string, overrides: Partial<WorkspaceTrack> = {}): WorkspaceTrack {
  return { ...BASE, id, title: id, artist: "Artist", ...overrides };
}

const ids = (tracks: readonly WorkspaceTrack[]) => tracks.map((entry) => entry.id);

describe("camelotOrder", () => {
  it("compares the wheel position as a number, so 2A precedes 10A", () => {
    const keys = ["10A", "2A", "1B", "12B", "1A", "11A"];
    expect([...keys].sort((a, b) => camelotOrder(a) - camelotOrder(b))).toEqual([
      "1A",
      "1B",
      "2A",
      "10A",
      "11A",
      "12B",
    ]);
  });

  it("puts anything that is not a Camelot code after every code", () => {
    expect(camelotOrder("Am")).toBeGreaterThan(camelotOrder("12B"));
  });
});

describe("sortTracks", () => {
  it("orders keys around the wheel, not lexically", () => {
    const tracks = [
      track("ten", { keySignature: "10A" }),
      track("two", { keySignature: "2A" }),
      track("one-b", { keySignature: "1B" }),
    ];
    expect(ids(sortTracks(tracks, { field: "key", direction: "asc" }))).toEqual([
      "one-b",
      "two",
      "ten",
    ]);
    expect(ids(sortTracks(tracks, { field: "key", direction: "desc" }))).toEqual([
      "ten",
      "two",
      "one-b",
    ]);
  });

  it("orders tempo numerically in both directions", () => {
    const tracks = [
      track("fast", { bpm: 128 }),
      track("slow", { bpm: 98.5 }),
      track("mid", { bpm: 122 }),
    ];
    expect(ids(sortTracks(tracks, { field: "bpm", direction: "asc" }))).toEqual([
      "slow",
      "mid",
      "fast",
    ]);
    expect(ids(sortTracks(tracks, { field: "bpm", direction: "desc" }))).toEqual([
      "fast",
      "mid",
      "slow",
    ]);
  });

  it.each([
    ["bpm", { bpm: null }],
    ["key", { keySignature: null }],
    ["energy", { energy: null }],
    ["added", { addedAt: null }],
  ] as const)("keeps an unknown %s last whichever way the order runs", (field, unknown) => {
    const tracks = [
      track("unknown", unknown),
      track("low", { bpm: 100, keySignature: "1A", energy: 1, addedAt: "2026-01-01T00:00:00.000Z" }),
      track("high", { bpm: 130, keySignature: "9B", energy: 5, addedAt: "2026-06-01T00:00:00.000Z" }),
    ];
    for (const direction of ["asc", "desc"] as const) {
      expect(sortTracks(tracks, { field, direction }).at(-1)?.id).toBe("unknown");
    }
  });

  it("compares text without regard to case or accents, and digits as numbers", () => {
    const tracks = [
      track("b", { title: "track 10" }),
      track("a", { title: "Track 9" }),
      track("c", { title: "Ólafur" }),
      track("d", { title: "apple" }),
    ];
    expect(sortTracks(tracks, { field: "title", direction: "asc" }).map((t) => t.title)).toEqual([
      "apple",
      "Ólafur",
      "Track 9",
      "track 10",
    ]);
  });

  it("sorts by artist, falling back to title within an artist", () => {
    const tracks = [
      track("solomun-b", { artist: "Solomun", title: "Bright" }),
      track("ame", { artist: "Âme", title: "Rej" }),
      track("solomun-a", { artist: "solomun", title: "Awake" }),
    ];
    expect(ids(sortTracks(tracks, { field: "artist", direction: "asc" }))).toEqual([
      "ame",
      "solomun-a",
      "solomun-b",
    ]);
  });

  it("orders by date added, newest first when descending", () => {
    const tracks = [
      track("old", { addedAt: "2025-03-01T10:00:00.000Z" }),
      track("new", { addedAt: "2026-11-30T10:00:00.000Z" }),
      track("mid", { addedAt: "2026-02-14T10:00:00.000Z" }),
    ];
    expect(ids(sortTracks(tracks, { field: "added", direction: "desc" }))).toEqual([
      "new",
      "mid",
      "old",
    ]);
  });

  it("breaks ties by title ascending even when the primary order is reversed", () => {
    const tracks = [
      track("c", { bpm: 124, title: "Charlie" }),
      track("a", { bpm: 124, title: "Alpha" }),
      track("fast", { bpm: 130, title: "Zulu" }),
      track("b", { bpm: 124, title: "Bravo" }),
    ];
    expect(ids(sortTracks(tracks, { field: "bpm", direction: "desc" }))).toEqual([
      "fast",
      "a",
      "b",
      "c",
    ]);
  });

  it("is total, so identical metadata still has one order", () => {
    const tracks = [track("y", { title: "Same" }), track("x", { title: "Same" })];
    expect(ids(sortTracks(tracks, DEFAULT_SORT))).toEqual(["x", "y"]);
    expect(ids(sortTracks([...tracks].reverse(), DEFAULT_SORT))).toEqual(["x", "y"]);
  });

  it("returns a copy and leaves the store's array alone", () => {
    const tracks = [track("b", { bpm: 130 }), track("a", { bpm: 100 })];
    const sorted = sortTracks(tracks, DEFAULT_SORT);
    expect(sorted).not.toBe(tracks);
    expect(ids(tracks)).toEqual(["b", "a"]);
  });

  it("handles the demo library for every field without throwing", () => {
    for (const field of SORT_FIELD_IDS) {
      expect(sortTracks(TRACKS, { field, direction: "asc" })).toHaveLength(TRACKS.length);
    }
  });
});

describe("availableSortFields", () => {
  it("withholds date added when no track records one", () => {
    expect(availableSortFields(TRACKS)).not.toContain("added");
  });

  it("offers date added once a track carries a date", () => {
    expect(
      availableSortFields([track("live", { addedAt: "2026-12-01T00:00:00.000Z" })]),
    ).toContain("added");
  });
});

describe("describeSort", () => {
  it("names the field and the direction in the DJ's terms", () => {
    expect(describeSort({ field: "bpm", direction: "desc" })).toBe("BPM: Fastest first");
    expect(describeSort({ field: "key", direction: "asc" })).toBe("Key: 1A first");
  });
});

describe("parseSort", () => {
  it("round-trips a stored order", () => {
    const sort: LibrarySort = { field: "energy", direction: "desc" };
    expect(parseSort(serializeSort(sort))).toEqual(sort);
  });

  it.each([
    ["nothing stored", null],
    ["corrupt JSON", "{not json"],
    ["a field this build does not know", JSON.stringify({ field: "rating", direction: "asc" })],
    ["a prototype key", JSON.stringify({ field: "toString", direction: "asc" })],
    ["an invalid direction", JSON.stringify({ field: "bpm", direction: "up" })],
    ["a non-object", "42"],
    ["null", "null"],
  ])("falls back to the default for %s", (_, raw) => {
    expect(parseSort(raw)).toEqual(DEFAULT_SORT);
  });
});
