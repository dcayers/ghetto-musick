import type { Prisma, PrismaClient, Set as SetRecord, SetItemEffect } from "@flowgraph/db";

import { lockSet } from "./set-lock.js";
import {
  changedEffectColumns,
  findEffects,
  newEffectRow,
  type NewSetEffect,
  type SetEffectPatch,
} from "./set-effect.repository.js";
import {
  changedItemColumns,
  findItems,
  newItemRow,
  type NewSetItem,
  type SetItemFields,
  type SetItemWithTrack,
} from "./set.repository.js";

/**
 * Many writes to one set in one transaction — ADR-0020.
 *
 * What a row looks like and how it is read are the other two repositories'.
 * What to write is the caller's, decided from the set as it stands under its
 * lock. This is the transaction around the two, and the order of the locks.
 */

/** A set with everything in it, at one moment. */
export interface StoredSet {
  readonly set: SetRecord;
  /** In running order. */
  readonly items: readonly SetItemWithTrack[];
  readonly effects: readonly SetItemEffect[];
}

/** One row to write. Each is one statement. */
export type RowWrite =
  | { readonly kind: "insert-item"; readonly item: NewSetItem }
  | {
      readonly kind: "update-item";
      readonly id: string;
      readonly fields: SetItemFields & { readonly rank?: string };
    }
  | { readonly kind: "delete-item"; readonly id: string }
  | { readonly kind: "insert-effect"; readonly effect: NewSetEffect & { readonly id: string } }
  | { readonly kind: "update-effect"; readonly id: string; readonly patch: SetEffectPatch }
  | { readonly kind: "delete-effect"; readonly id: string };

export class SetEditRepository {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Writes what `planFor` makes of the set, and returns the set as that leaves
   * it; or null when the set is not in this workspace.
   *
   * `planFor` is given the set as it is under the lock, and which of `trackIds`
   * can be put in it. It may throw to refuse, which writes nothing.
   *
   * The rows are written one by one and in the order they are given. An item
   * can take the rank that another has just left, and the unique constraint is
   * checked at each statement. The set's version goes up once.
   */
  async edit(
    workspaceId: string,
    setId: string,
    trackIds: readonly string[],
    planFor: (stored: StoredSet, tracks: ReadonlySet<string>) => readonly RowWrite[],
  ): Promise<StoredSet | null> {
    return this.prisma.$transaction(async (tx) => {
      if (!(await lockSet(tx, workspaceId, setId))) return null;
      const tracks = await lockTracks(tx, workspaceId, trackIds);
      await lockItems(tx, setId);

      const writes = planFor(await readSet(tx, workspaceId, setId), tracks);
      for (const write of writes) await writeRow(tx, workspaceId, setId, write);

      await tx.set.update({ where: { id: setId }, data: { version: { increment: 1 } } });
      return readSet(tx, workspaceId, setId);
    });
  }
}

async function readSet(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  setId: string,
): Promise<StoredSet> {
  return {
    set: await tx.set.findFirstOrThrow({ where: { id: setId, workspaceId } }),
    items: await findItems(tx, workspaceId, setId),
    effects: await findEffects(tx, workspaceId, setId),
  };
}

/**
 * Those of the tracks that are in this workspace, held there until the
 * transaction ends.
 *
 * Taken before the items, because deleting a track takes them in that order.
 */
async function lockTracks(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  trackIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (trackIds.length === 0) return new Set();
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "tracks"
    WHERE "id" = ANY(${trackIds}::uuid[])
      AND "workspaceId" = ${workspaceId}::uuid
      AND "deletedAt" IS NULL
    ORDER BY "id"
    FOR KEY SHARE
  `;
  return new Set(locked.map(({ id }) => id));
}

/**
 * Holds every item of the set where it is.
 *
 * The set's lock already keeps the other writes here away from them. This is
 * for a writer that never asks for the set, as the cascade from deleting a
 * track does not: a plan made for an item must still find it.
 */
async function lockItems(tx: Prisma.TransactionClient, setId: string): Promise<void> {
  await tx.$queryRaw`
    SELECT "id" FROM "set_items" WHERE "setId" = ${setId}::uuid ORDER BY "id" FOR NO KEY UPDATE
  `;
}

async function writeRow(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  setId: string,
  write: RowWrite,
): Promise<void> {
  // An id is not in this set because the request says so, but because the plan
  // found it there under the lock. The set is named all the same, so that a
  // fault in a plan is an error here and not another set's row.
  const select = { id: true } as const;
  switch (write.kind) {
    case "insert-item":
      await tx.setItem.create({ data: newItemRow(setId, write.item), select });
      return;
    case "update-item": {
      const { rank, ...fields } = write.fields;
      await tx.setItem.update({
        where: { id: write.id, setId },
        data: { ...changedItemColumns(fields), ...(rank !== undefined ? { rank } : {}) },
        select,
      });
      return;
    }
    case "delete-item":
      await tx.setItem.delete({ where: { id: write.id, setId }, select });
      return;
    case "insert-effect":
      await tx.setItemEffect.create({ data: newEffectRow(workspaceId, setId, write.effect), select });
      return;
    case "update-effect":
      await tx.setItemEffect.update({
        where: { id: write.id, setId },
        data: changedEffectColumns(write.patch),
        select,
      });
      return;
    case "delete-effect":
      await tx.setItemEffect.delete({ where: { id: write.id, setId }, select });
      return;
  }
}
