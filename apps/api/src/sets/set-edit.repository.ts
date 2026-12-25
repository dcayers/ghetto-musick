import type { SetEditsResult } from "@flowgraph/contracts";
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

/** What a list did that the set as it leaves it cannot say. */
export type EditRecord = Pick<SetEditsResult, "ids" | "removed">;

export interface EditedSet {
  readonly after: StoredSet;
  /** As it was the first time, where this is a repeat. */
  readonly record: EditRecord;
  /** The list was applied before, and nothing was written now. */
  readonly repeated: boolean;
}

/** How long a list that was applied is known by its key, at the least. */
export const KEY_KEPT_MS = 24 * 60 * 60 * 1000;

export class SetEditRepository {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Writes what `planFor` makes of the set, and returns the set as that leaves
   * it; or null when the set is not in this workspace.
   *
   * `planFor` is given the set as it is under the lock, and which of `trackIds`
   * can be put in it. It may throw to refuse, which writes nothing.
   *
   * Where `key` was applied to this set before, `planFor` is not asked. The two
   * are told apart under the set's lock, so of two that arrive together one
   * waits and then finds the other's. The key is kept in the transaction that
   * writes the rows: there is never one without the other.
   *
   * The rows are written one by one and in the order they are given. An item
   * can take the rank that another has just left, and the unique constraint is
   * checked at each statement. The set's version goes up once.
   */
  async edit(
    workspaceId: string,
    setId: string,
    { key, trackIds }: { readonly key?: string | undefined; readonly trackIds: readonly string[] },
    planFor: (
      stored: StoredSet,
      tracks: ReadonlySet<string>,
    ) => { readonly writes: readonly RowWrite[]; readonly record: EditRecord },
  ): Promise<EditedSet | null> {
    return this.prisma.$transaction(async (tx) => {
      if (!(await lockSet(tx, workspaceId, setId))) return null;

      const applied = key === undefined ? null : await findRecord(tx, setId, key);
      if (applied) {
        return { after: await readSet(tx, workspaceId, setId), record: applied, repeated: true };
      }

      const tracks = await lockTracks(tx, workspaceId, trackIds);
      await lockItems(tx, setId);

      const { writes, record } = planFor(await readSet(tx, workspaceId, setId), tracks);
      for (const write of writes) await writeRow(tx, workspaceId, setId, write);

      await tx.set.update({ where: { id: setId }, data: { version: { increment: 1 } } });
      if (key !== undefined) await keepRecord(tx, setId, key, record);
      return { after: await readSet(tx, workspaceId, setId), record, repeated: false };
    });
  }
}

async function findRecord(
  tx: Prisma.TransactionClient,
  setId: string,
  key: string,
): Promise<EditRecord | null> {
  const row = await tx.setEditKey.findUnique({ where: { setId_key: { setId, key } } });
  return row && (row.answer as EditRecord);
}

/**
 * Keeps the record, and drops those of any set that are old enough.
 *
 * One that another transaction holds is left to it, or to the next list. So
 * this never waits for another set, which the order in `set-lock.ts` has no
 * place for.
 */
async function keepRecord(
  tx: Prisma.TransactionClient,
  setId: string,
  key: string,
  record: EditRecord,
): Promise<void> {
  const now = new Date();
  await tx.setEditKey.create({ data: { setId, key, answer: record, createdAt: now } });

  const before = new Date(now.getTime() - KEY_KEPT_MS).toISOString();
  await tx.$executeRaw`
    DELETE FROM "set_edit_keys" WHERE ("setId", "key") IN (
      SELECT "setId", "key" FROM "set_edit_keys"
      WHERE "createdAt" < ${before}::timestamptz AT TIME ZONE 'UTC'
      FOR UPDATE SKIP LOCKED
    )
  `;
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
