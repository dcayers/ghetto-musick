import { describe, expect, it } from "vitest";
import { SET_VALIDATION_ALGORITHM_VERSION } from "@flowgraph/domain";
import type { Set as SetRecord, Track, Transition } from "@flowgraph/db";

import {
  buildSnapshot,
  canonicalJson,
  contentHash,
  resolveAdjacentTransitions,
} from "./set-snapshot.js";
import type { SnapshotSource } from "./set-version.repository.js";

/**
 * The snapshot builder, without a database.
 *
 * Prisma's `Decimal` is stood in for by a number-like object: the builder only
 * ever calls `Number()` on it, which is the whole contract it relies on.
 */

const decimal = (value: number) => ({ valueOf: () => value }) as unknown as Track["bpm"];

const NOW = new Date("2026-12-19T12:00:00.000Z");

const SET: SetRecord = {
  id: "set-1",
  workspaceId: "ws-1",
  name: "Warehouse opener",
  targetBpm: decimal(124) as SetRecord["targetBpm"],
  targetKey: "8A",
  version: 7,
  createdAt: NOW,
  updatedAt: NOW,
};

function track(id: string, over: Partial<Track> = {}): Track & { localFile: { missing: boolean } | null } {
  return {
    id,
    workspaceId: "ws-1",
    title: id.toUpperCase(),
    artist: "Artist",
    bpm: decimal(124),
    keySignature: "8A",
    timeSignature: null,
    album: null,
    genre: "House",
    durationSeconds: 300,
    energy: null,
    sourceProvider: null,
    sourceExternalId: null,
    tags: [],
    version: 1,
    deletedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    localFile: { missing: false },
    ...over,
  } as Track & { localFile: { missing: boolean } | null };
}

function transition(id: string, from: string, to: string, createdAt = NOW): Transition {
  return {
    id,
    workspaceId: "ws-1",
    fromTrackId: from,
    toTrackId: to,
    technique: "blend",
    notes: null,
    tags: [],
    bars: 16,
    score: decimal(0.9) as Transition["score"],
    scoreAlgorithm: 1,
    deletedAt: null,
    createdAt,
    updatedAt: createdAt,
  } as Transition;
}

function source(trackIds: string[], transitions: Transition[] = []): SnapshotSource {
  return {
    set: SET,
    items: trackIds.map((trackId, index) => ({
      id: `item-${index}`,
      setId: SET.id,
      trackId,
      rank: String.fromCharCode(98 + index),
      notes: null,
      createdAt: NOW,
      updatedAt: NOW,
      track: track(trackId),
    })),
    transitions,
  };
}

describe("resolveAdjacentTransitions", () => {
  it("picks the oldest matching transition per pair, as the timeline does", () => {
    const older = transition("t-old", "a", "b", new Date("2026-01-01"));
    const newer = transition("t-new", "a", "b", new Date("2026-06-01"));

    // The repository supplies oldest first; the first match wins.
    expect(resolveAdjacentTransitions(["a", "b"], [older, newer])).toEqual([older]);
  });

  it("is directed: an A→B transition does not serve a B→A pair", () => {
    expect(resolveAdjacentTransitions(["b", "a"], [transition("t", "a", "b")])).toEqual([null]);
  });

  it("returns one slot per adjacent pair, null for a gap", () => {
    const ab = transition("ab", "a", "b");
    expect(resolveAdjacentTransitions(["a", "b", "c"], [ab])).toEqual([ab, null]);
    expect(resolveAdjacentTransitions(["a"], [ab])).toEqual([]);
  });
});

describe("buildSnapshot", () => {
  it("copies the set, its order, and each track's metadata by value", () => {
    const content = buildSnapshot(source(["a", "b"], [transition("ab", "a", "b")]));

    expect(content).toMatchObject({
      name: "Warehouse opener",
      targetBpm: 124,
      targetKey: "8A",
      validationAlgorithm: SET_VALIDATION_ALGORITHM_VERSION,
      validationIssues: [],
    });
    expect(content.items).toEqual([
      {
        position: 0,
        trackId: "a",
        notes: null,
        title: "A",
        artist: "Artist",
        album: null,
        genre: "House",
        bpm: 124,
        keySignature: "8A",
        durationSeconds: 300,
        source: "local",
      },
      expect.objectContaining({ position: 1, trackId: "b", title: "B" }),
    ]);
    expect(content.transitions).toEqual([
      {
        fromPosition: 0,
        transitionId: "ab",
        technique: "blend",
        bars: 16,
        notes: null,
        score: 0.9,
        scoreAlgorithm: 1,
      },
    ]);
  });

  it("records a gap as a validation issue rather than a transition row", () => {
    const content = buildSnapshot(source(["a", "b"]));

    expect(content.transitions).toEqual([]);
    expect(content.validationIssues).toEqual([
      expect.objectContaining({ code: "missing-transition", position: 0 }),
    ]);
  });

  it("captures a missing file as the track's source and an error", () => {
    const input = source(["a"]);
    const items = input.items.map((item) => ({
      ...item,
      track: { ...item.track, localFile: { missing: true } },
    }));

    const content = buildSnapshot({ ...input, items });

    expect(content.items[0]?.source).toBe("missing");
    expect(content.validationIssues).toEqual([
      expect.objectContaining({ code: "missing-file", severity: "error" }),
    ]);
  });

  it("hashes identical content identically, however the rows were read", () => {
    const first = buildSnapshot(source(["a", "b"], [transition("ab", "a", "b")]));
    const again = buildSnapshot(source(["a", "b"], [transition("ab", "a", "b")]));

    expect(again.contentHash).toBe(first.contentHash);
    expect(first.contentHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("hashes differently when anything a DJ would call the plan changes", () => {
    const base = buildSnapshot(source(["a", "b"])).contentHash;

    expect(buildSnapshot(source(["b", "a"])).contentHash).not.toBe(base);
    expect(
      buildSnapshot({ ...source(["a", "b"]), set: { ...SET, name: "Renamed" } }).contentHash,
    ).not.toBe(base);

    const retitled = source(["a", "b"]);
    const items = retitled.items.map((item, index) =>
      index === 0 ? { ...item, track: { ...item.track, title: "Edited" } } : item,
    );
    expect(buildSnapshot({ ...retitled, items }).contentHash).not.toBe(base);
  });

  it("ignores the live revision, which differs between publishes by construction", () => {
    const base = buildSnapshot(source(["a"])).contentHash;
    const bumped = buildSnapshot({ ...source(["a"]), set: { ...SET, version: 99 } }).contentHash;

    expect(bumped).toBe(base);
  });
});

describe("canonicalJson", () => {
  it("sorts object keys at every depth and drops undefined", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: undefined, x: null }], c: "s" } })).toBe(
      '{"a":{"c":"s","d":[2,{"x":null,"z":1}]},"b":1}',
    );
  });

  it("feeds a stable hash", () => {
    expect(contentHash({ a: 1, b: 2 })).toBe(contentHash({ b: 2, a: 1 }));
  });
});
