import { describe, expect, it } from "vitest";
import { SET_VALIDATION_ALGORITHM_VERSION } from "@flowgraph/domain";
import type { Set as SetRecord, SetItemEffect, Track, Transition } from "@flowgraph/db";

import {
  buildSnapshot,
  canonicalJson,
  contentHash,
  resolveAdjacentTransitions,
} from "./set-snapshot.js";
import type { SnapshotContent, SnapshotSource } from "./set-version.repository.js";

/**
 * The snapshot builder, without a database.
 *
 * Prisma's `Decimal` is stood in for by a number-like object: the builder only
 * ever calls `Number()` on it, which is the whole contract it relies on.
 */

const decimal = (value: number) => ({ valueOf: () => value }) as unknown as Track["importedBpm"];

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
    importedBpm: decimal(124),
    bpmByHand: null,
    importedKeySignature: "8A",
    keySignatureByHand: null,
    firstBeatSeconds: null,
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

function effect(id: string, over: Record<string, unknown> = {}): SetItemEffect {
  return {
    id,
    workspaceId: "ws-1",
    setId: SET.id,
    setItemId: "item-0",
    kind: "gain",
    startSeconds: decimal(60),
    durationSeconds: decimal(15),
    params: { from: 1, to: 0 },
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  } as unknown as SetItemEffect;
}

type Trim = Partial<Record<"inSeconds" | "outSeconds", number>>;

/** `effects` and `trims` by position in the running order. */
function source(
  trackIds: string[],
  transitions: Transition[] = [],
  effects: Record<number, SetItemEffect[]> = {},
  trims: Record<number, Trim> = {},
): SnapshotSource {
  const point = (value: number | undefined) =>
    value === undefined ? null : (decimal(value) as SnapshotSource["items"][number]["inSeconds"]);
  return {
    set: SET,
    items: trackIds.map((trackId, index) => ({
      id: `item-${index}`,
      setId: SET.id,
      trackId,
      rank: String.fromCharCode(98 + index),
      notes: null,
      inSeconds: point(trims[index]?.inSeconds),
      outSeconds: point(trims[index]?.outSeconds),
      createdAt: NOW,
      updatedAt: NOW,
      track: track(trackId),
      effects: effects[index] ?? [],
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
  it("finds nothing wrong between the two halves of a song that was split", () => {
    const halves = { 0: { outSeconds: 70 }, 1: { inSeconds: 70 } };
    const content = buildSnapshot(
      source(["a", "a", "b"], [transition("ab", "a", "b")], {}, halves),
    );

    expect(content.validationIssues).toEqual([]);
    // The mix that followed the song follows its second half.
    expect(content.transitions).toEqual([
      expect.objectContaining({ fromPosition: 1, transitionId: "ab" }),
    ]);
  });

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
        inSeconds: null,
        outSeconds: null,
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

  it("records and checks the tempo and key set by hand, and not the imported ones", () => {
    const imported = source(["a", "b"], [transition("ab", "a", "b")]);
    const [a, b] = imported.items;
    const byHand: SnapshotSource = {
      ...imported,
      items: [
        a!,
        {
          ...b!,
          track: {
            ...b!.track,
            bpmByHand: decimal(150),
            keySignatureByHand: "2A",
            firstBeatSeconds: decimal(0.42),
          },
        },
      ],
    };

    const content = buildSnapshot(byHand);

    expect(content.items[1]).toMatchObject({ bpm: 150, keySignature: "2A" });
    expect(content.validationIssues).toEqual([
      expect.objectContaining({ code: "tempo-jump", position: 0 }),
      expect.objectContaining({ code: "key-clash", position: 0 }),
    ]);
    expect(content.contentHash).not.toBe(buildSnapshot(imported).contentHash);
  });

  it("hashes a value alike whether an import or the DJ said it", () => {
    // Agreeing with what Serato says is not a change to the plan.
    const imported = source(["a"]);
    const agreed: SnapshotSource = {
      ...imported,
      items: imported.items.map((item) => ({
        ...item,
        track: { ...item.track, bpmByHand: decimal(124), keySignatureByHand: "8A" },
      })),
    };

    expect(buildSnapshot(agreed)).toEqual(buildSnapshot(imported));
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

/** What was hashed before items could be trimmed: every item without its points. */
function withoutPoints({ contentHash: _hash, ...body }: Omit<SnapshotContent, "effects">) {
  return {
    ...body,
    items: body.items.map(({ inSeconds: _in, outSeconds: _out, ...item }) => item),
  };
}

describe("in and out points in a snapshot", () => {
  const hashWith = (trims: Record<number, Trim>) =>
    buildSnapshot(source(["a", "b", "a"], [], {}, trims)).contentHash;

  it("copies them by value, on the right occurrence of a track played twice", () => {
    const { items } = buildSnapshot(
      source(["a", "b", "a"], [], {}, { 0: { inSeconds: 12.5 }, 2: { outSeconds: 187.25 } }),
    );

    expect(items.map((item) => [item.inSeconds, item.outSeconds])).toEqual([
      [12.5, null],
      [null, null],
      [null, 187.25],
    ]);
    // The track's own length, not what is left of it.
    expect(items[0]?.durationSeconds).toBe(300);
  });

  it("hashes an untrimmed set as it did before items could be trimmed", () => {
    // Or every set published before then could be published again unchanged.
    const { effects: _effects, ...content } = buildSnapshot(source(["a", "b"]));

    expect(content.contentHash).toBe(contentHash(withoutPoints(content)));
  });

  it("hashes differently when either point is set, moved, or on another item", () => {
    const hashes = [
      hashWith({}),
      hashWith({ 0: { inSeconds: 8 } }),
      hashWith({ 0: { inSeconds: 8.001 } }),
      hashWith({ 0: { outSeconds: 8 } }),
      hashWith({ 0: { inSeconds: 8, outSeconds: 200 } }),
      hashWith({ 2: { inSeconds: 8 } }),
    ];

    expect(new Set(hashes).size).toBe(hashes.length);
  });

  it("counts an in point of 0 as the start of the audio, which it is", () => {
    expect(hashWith({ 0: { inSeconds: 0 } })).toBe(hashWith({}));
    expect(hashWith({ 0: { inSeconds: 0, outSeconds: 200 } })).toBe(
      hashWith({ 0: { outSeconds: 200 } }),
    );
  });

  it("leaves an effect where it was, inside the played stretch or outside it", () => {
    const early = { 0: [effect("e", { startSeconds: decimal(4) })] };
    const whole = buildSnapshot(source(["a"], [], early));
    const trimmed = buildSnapshot(source(["a"], [], early, { 0: { inSeconds: 60 } }));

    expect(trimmed.effects).toEqual(whole.effects);
    expect(trimmed.effects).toHaveLength(1);
  });
});

describe("effects in a snapshot", () => {
  const sweep = { kind: "filter", params: { mode: "highpass", from: 0, to: 0.7 } };
  const hashWith = (...effects: SetItemEffect[]) =>
    buildSnapshot(source(["a", "b"], [], { 0: effects })).contentHash;

  it("copies each by value, on its item's position and without its ids", () => {
    const content = buildSnapshot(
      source(["a", "b"], [], { 1: [effect("e", { ...sweep, startSeconds: decimal(61.235) })] }),
    );

    expect(content.effects).toEqual([
      {
        itemPosition: 1,
        kind: "filter",
        startSeconds: 61.235,
        durationSeconds: 15,
        params: { mode: "highpass", from: 0, to: 0.7 },
      },
    ]);
  });

  it("keeps the effects of a track played twice on the right occurrence", () => {
    const early = effect("early", { startSeconds: decimal(10) });
    const late = effect("late", { startSeconds: decimal(200) });
    const content = buildSnapshot(source(["a", "b", "a"], [], { 0: [late], 2: [early] }));

    expect(content.effects.map((clip) => [clip.itemPosition, clip.startSeconds])).toEqual([
      [0, 200],
      [2, 10],
    ]);
    // And which occurrence it is on is part of the plan.
    expect(content.contentHash).not.toBe(
      buildSnapshot(source(["a", "b", "a"], [], { 0: [early], 2: [late] })).contentHash,
    );
  });

  it("hashes a set without effects as it did before snapshots held them", () => {
    // Or every set published before then could be published again unchanged.
    const { effects, ...content } = buildSnapshot(source(["a", "b"]));

    expect(effects).toEqual([]);
    expect(content.contentHash).toBe(contentHash(withoutPoints(content)));
  });

  it("hashes differently when an effect is added, moved, stretched or re-set", () => {
    const hashes = [
      hashWith(),
      hashWith(effect("e")),
      hashWith(effect("e"), effect("f")),
      hashWith(effect("e", { startSeconds: decimal(60.001) })),
      hashWith(effect("e", { durationSeconds: decimal(16) })),
      hashWith(effect("e", { params: { from: 1, to: 0.1 } })),
      hashWith(effect("e", { kind: "filter", params: { mode: "lowpass", from: 1, to: 0 } })),
      buildSnapshot(source(["a", "b"], [], { 1: [effect("e")] })).contentHash,
    ];

    expect(new Set(hashes).size).toBe(hashes.length);
  });

  it("ignores which row it was, when it was made, and the order rows were read in", () => {
    const together = [effect("e"), effect("f", sweep), effect("g", { params: { from: 0, to: 1 } })];
    const base = hashWith(...together);

    expect(hashWith(...together.toReversed())).toBe(base);
    // Deleted and made again exactly as it was: new ids, new times, one plan.
    expect(
      hashWith(
        effect("x", { params: { to: 1, from: 0 } }),
        effect("y", { ...sweep, updatedAt: new Date("2027-01-01") }),
        effect("z", { createdAt: new Date("2027-01-01") }),
      ),
    ).toBe(base);
  });

  it("refuses to freeze an effect the contract would not let anyone read back", () => {
    expect(() => hashWith(effect("e", { params: { from: 1 } }))).toThrow();
    expect(() => hashWith(effect("e", { kind: "invented" }))).toThrow();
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
