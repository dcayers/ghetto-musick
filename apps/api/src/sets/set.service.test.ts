import { describe, expect, it } from "vitest";
import type { SetItem } from "@flowgraph/db";
import type { UpdateSetItemInput } from "@flowgraph/contracts";

import type { SetItemFields, SetItemWithTrack, SetRepository } from "./set.repository.js";
import {
  SetItemNotFoundError,
  SetItemTrimError,
  SetNotFoundError,
  SetService,
} from "./set.service.js";

/**
 * What the service decides about an item's in and out points — ADR-0018 —
 * against an in-memory repository.
 *
 * Scoping, locking and the constraints are the integration suite's job.
 */

const NOW = new Date("2026-12-24T12:00:00.000Z");

const TRACK = {
  id: "track-1",
  workspaceId: "ws-1",
  title: "Strobe",
  importedBpm: null,
  bpmByHand: null,
  importedKeySignature: null,
  keySignatureByHand: null,
  firstBeatSeconds: null,
  tags: [],
  localFile: null,
  createdAt: NOW,
  updatedAt: NOW,
};

/** Holds one item, or no set at all, and records what it was asked to write. */
function setup(stored: Partial<Record<keyof SetItem, unknown>> | null = {}) {
  const row = {
    id: "item-1",
    setId: "set-1",
    trackId: TRACK.id,
    rank: "n",
    notes: null,
    inSeconds: null,
    outSeconds: null,
    createdAt: NOW,
    updatedAt: NOW,
    track: TRACK,
    ...stored,
  } as unknown as SetItemWithTrack;
  const writes: SetItemFields[] = [];

  const write = (fields: SetItemFields): SetItemWithTrack => {
    writes.push(fields);
    const sent = Object.entries(fields).filter(([, value]) => value !== undefined);
    return { ...row, ...Object.fromEntries(sent) };
  };
  const repository: Pick<SetRepository, "trackExists" | "addItem" | "updateItem"> = {
    async trackExists() {
      return true;
    },
    async addItem(_workspaceId, _setId, input) {
      return stored === null ? null : write(input);
    },
    async updateItem(_workspaceId, _setId, _itemId, fieldsFor) {
      return stored === null ? null : write(fieldsFor(row));
    },
  };

  const service = new SetService(repository as SetRepository);
  return {
    writes,
    add: (trim: Pick<UpdateSetItemInput, "inSeconds" | "outSeconds">) =>
      service.addItem("ws-1", "set-1", { trackId: TRACK.id, ...trim }),
    update: (input: UpdateSetItemInput) => service.updateItem("ws-1", "set-1", "item-1", input),
  };
}

/** Prisma's Decimal, which JSON would send as a string. */
const decimal = (value: string) => ({ valueOf: () => value });

describe("updating a set item", () => {
  it("sets one point and keeps the other, returned as numbers", async () => {
    const { update } = setup({ outSeconds: decimal("200.500"), notes: "Long blend" });

    expect(await update({ inSeconds: 12.25 })).toMatchObject({
      id: "item-1",
      notes: "Long blend",
      inSeconds: 12.25,
      outSeconds: 200.5,
    });
  });

  it("clears a point on null, and only that one", async () => {
    const { update } = setup({ inSeconds: decimal("8.000"), outSeconds: decimal("200.500") });

    expect(await update({ outSeconds: null })).toMatchObject({ inSeconds: 8, outSeconds: null });
  });

  it("changes a note without touching the trim, and clears it on null", async () => {
    const { update, writes } = setup({ inSeconds: decimal("8.000"), notes: "Old" });

    expect(await update({ notes: "New" })).toMatchObject({ notes: "New", inSeconds: 8 });
    expect(await update({ notes: null })).toMatchObject({ notes: null, inSeconds: 8 });
    await update({ inSeconds: 9 });
    // Not sent, so not something the write mentions.
    expect(writes.at(-1)?.notes).toBeUndefined();
  });

  it.each<[string, Partial<Record<keyof SetItem, unknown>>, UpdateSetItemInput]>([
    ["in past the stored out", { outSeconds: decimal("60.000") }, { inSeconds: 90 }],
    ["in on the stored out", { outSeconds: decimal("60.000") }, { inSeconds: 60 }],
    ["out before the stored in", { inSeconds: decimal("60.000") }, { outSeconds: 30 }],
    // Stored as 60.001, which is where it goes out.
    ["in that rounds onto the out", { outSeconds: decimal("60.001") }, { inSeconds: 60.0006 }],
  ])("refuses an %s, and writes nothing", async (_name, stored, input) => {
    const { update, writes } = setup(stored);

    await expect(update(input)).rejects.toBeInstanceOf(SetItemTrimError);
    expect(writes).toEqual([]);
  });

  it("judges two points sent together against each other, not the stored ones", async () => {
    const { update } = setup({ inSeconds: decimal("10.000"), outSeconds: decimal("20.000") });

    expect(await update({ inSeconds: 100, outSeconds: 200 })).toMatchObject({
      inSeconds: 100,
      outSeconds: 200,
    });
    expect(await update({ inSeconds: 100, outSeconds: null })).toMatchObject({ outSeconds: null });
  });

  it("checks and writes what is stored: times to the millisecond", async () => {
    const { update, writes } = setup();
    await update({ inSeconds: 61.23456, outSeconds: 187.0004 });

    expect(writes).toEqual([{ inSeconds: 61.235, outSeconds: 187 }]);
  });

  it("reports an item that is not there", async () => {
    await expect(setup(null).update({ inSeconds: 1 })).rejects.toBeInstanceOf(SetItemNotFoundError);
  });
});

describe("adding a set item", () => {
  it("takes the points it is given, and has none when it is given none", async () => {
    const { add } = setup();

    expect(await add({ inSeconds: 8, outSeconds: 187.0004 })).toMatchObject({
      inSeconds: 8,
      outSeconds: 187,
    });
    expect(await add({})).toMatchObject({ inSeconds: null, outSeconds: null });
    // As an untrimmed item reads back, so that an undo can send it unchanged.
    expect(await add({ inSeconds: null, outSeconds: null })).toMatchObject({ inSeconds: null });
  });

  it("refuses points that leave nothing to play", async () => {
    const { add, writes } = setup();

    await expect(add({ inSeconds: 60, outSeconds: 60 })).rejects.toBeInstanceOf(SetItemTrimError);
    expect(writes).toEqual([]);
  });

  it("reports a set that is not there", async () => {
    await expect(setup(null).add({ inSeconds: 1 })).rejects.toBeInstanceOf(SetNotFoundError);
  });
});
