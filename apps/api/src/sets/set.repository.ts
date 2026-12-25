import type { Prisma, PrismaClient, Set as SetRecord, SetItem, Track } from "@flowgraph/db";
import type { CreateSetInput, UpdateSetInput } from "@flowgraph/contracts";
import { newId } from "@flowgraph/contracts";
import { lockSet } from "./set-lock.js";

/**
 * Set persistence.
 *
 * Prisma appears here and nowhere above (ADR-0008), and every method takes
 * `workspaceId` positionally so it cannot be forgotten (plan §16.2).
 *
 * Every write to an item starts with `lockSet`, which says why and gives the
 * order the locks are taken in.
 *
 * The Prisma model is called `Set` to match the plan's §7.3 outline, so it is
 * imported as `SetRecord` throughout: an unaliased `Set` would shadow the
 * global in any file that also builds one, which is a trap worth spending a
 * rename to avoid.
 */

export class SetVersionConflictError extends Error {
  constructor(
    readonly expected: number,
    readonly actual: number,
  ) {
    super(`Set version ${expected} is stale; current is ${actual}`);
    this.name = "SetVersionConflictError";
  }
}

export type SetItemWithTrack = SetItem & { track: Track };

/** What an item can be given besides its track and its place. */
export interface SetItemFields {
  readonly notes?: string | null | undefined;
  readonly inSeconds?: number | null | undefined;
  readonly outSeconds?: number | null | undefined;
}

/** A set row with its item count, counted by the database in the same query. */
export type SetWithItemCount = SetRecord & { _count: { items: number } };

/**
 * Items in rank order.
 *
 * `rank` alone is a total order within a set — the unique constraint on
 * `(setId, rank)` guarantees no ties — so no tiebreaker column is needed.
 *
 * A function, as the two below it are, so that `SetEditRepository` reads and
 * writes an item the way this repository does and not in a second way.
 */
export function findItems(
  client: Prisma.TransactionClient,
  workspaceId: string,
  setId: string,
): Promise<SetItemWithTrack[]> {
  return client.setItem.findMany({
    // Scoped through the set's workspace, not just by setId — otherwise a
    // known set id from another workspace would read its items.
    where: { setId, set: { workspaceId } },
    include: { track: { include: { localFile: { select: { missing: true } } } } },
    orderBy: { rank: "asc" },
  });
}

export interface NewSetItem extends SetItemFields {
  readonly id: string;
  readonly trackId: string;
  readonly rank: string;
}

/** The row of a new item. */
export function newItemRow(setId: string, item: NewSetItem) {
  return {
    id: item.id,
    setId,
    trackId: item.trackId,
    rank: item.rank,
    notes: item.notes ?? null,
    inSeconds: item.inSeconds ?? null,
    outSeconds: item.outSeconds ?? null,
  };
}

/** The columns to write for a change: `undefined` leaves one as it is. */
export function changedItemColumns({ notes, inSeconds, outSeconds }: SetItemFields) {
  return {
    ...(notes !== undefined ? { notes } : {}),
    ...(inSeconds !== undefined ? { inSeconds } : {}),
    ...(outSeconds !== undefined ? { outSeconds } : {}),
  };
}

export class SetRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async listSets(workspaceId: string): Promise<SetWithItemCount[]> {
    return this.prisma.set.findMany({
      where: { workspaceId },
      // A relation count, not a join: one aggregate subquery per row, and the
      // items themselves never leave the database.
      include: { _count: { select: { items: true } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
  }

  async createSet(workspaceId: string, input: CreateSetInput): Promise<SetRecord> {
    return this.prisma.set.create({
      data: {
        id: newId(),
        workspaceId,
        name: input.name,
        targetBpm: input.targetBpm ?? null,
        targetKey: input.targetKey ?? null,
      },
    });
  }

  async findSet(workspaceId: string, setId: string): Promise<SetRecord | null> {
    return this.prisma.set.findFirst({ where: { id: setId, workspaceId } });
  }

  async listItems(workspaceId: string, setId: string): Promise<SetItemWithTrack[]> {
    return findItems(this.prisma, workspaceId, setId);
  }

  async updateSet(
    workspaceId: string,
    setId: string,
    input: UpdateSetInput,
  ): Promise<SetRecord | null> {
    // One statement that finds the set and changes it, so a set deleted
    // meanwhile is not found rather than an error.
    const [updated] = await this.prisma.set.updateManyAndReturn({
      where: { id: setId, workspaceId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        // `nullish` in the contract means "absent leaves it alone, explicit
        // null clears it" — two different intents that a single `??` would
        // collapse into one.
        ...(input.targetBpm !== undefined ? { targetBpm: input.targetBpm } : {}),
        ...(input.targetKey !== undefined ? { targetKey: input.targetKey } : {}),
        version: { increment: 1 },
      },
    });
    return updated ?? null;
  }

  async deleteSet(workspaceId: string, setId: string): Promise<boolean> {
    const { count } = await this.prisma.set.deleteMany({ where: { id: setId, workspaceId } });
    return count > 0;
  }

  /** True when the track exists in this workspace and is not soft-deleted. */
  async trackExists(workspaceId: string, trackId: string): Promise<boolean> {
    const track = await this.prisma.track.findFirst({
      where: { id: trackId, workspaceId, deletedAt: null },
      select: { id: true },
    });
    return track !== null;
  }

  /**
   * Adds one item at a computed rank.
   *
   * The rank is computed by the caller from the current order, so nothing may
   * change that order between the read and the write. The transaction does not
   * see to that; the set's lock does. Without it, two concurrent adds at the
   * same position would both read the same ranks and compute the same new one,
   * and the unique constraint would refuse the second. With it the second add
   * waits, reads the first one's rank, and goes in after it.
   */
  async addItem(
    workspaceId: string,
    setId: string,
    input: SetItemFields & { readonly trackId: string },
    rankFor: (ranks: readonly string[]) => string,
  ): Promise<SetItemWithTrack | null> {
    return this.prisma.$transaction(async (tx) => {
      if (!(await lockSet(tx, workspaceId, setId))) return null;

      const existing = await tx.setItem.findMany({
        where: { setId },
        orderBy: { rank: "asc" },
        select: { rank: true },
      });

      const created = await tx.setItem.create({
        data: newItemRow(setId, {
          ...input,
          id: newId(),
          rank: rankFor(existing.map((item) => item.rank)),
        }),
        include: { track: { include: { localFile: { select: { missing: true } } } } },
      });

      await tx.set.update({ where: { id: setId }, data: { version: { increment: 1 } } });
      return created;
    });
  }

  /**
   * Changes one item in place. `undefined` leaves a field as it is, null
   * clears it.
   *
   * `fieldsFor` is given the item as it stands and may throw to refuse, which
   * writes nothing. The row is locked before it is read: an in point is judged
   * against the stored out point, and two requests each moving one of them
   * would otherwise both be judged against what the other is about to replace.
   *
   * The set's lock already keeps the other writes here away from the item. The
   * item's own is for a writer that never asks for the set, as the cascade from
   * deleting a track does not.
   */
  async updateItem(
    workspaceId: string,
    setId: string,
    itemId: string,
    fieldsFor: (stored: SetItem) => SetItemFields,
  ): Promise<SetItemWithTrack | null> {
    return this.prisma.$transaction(async (tx) => {
      if (!(await lockSet(tx, workspaceId, setId))) return null;

      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT i."id" FROM "set_items" i
        JOIN "sets" s ON s."id" = i."setId"
        WHERE i."id" = ${itemId}::uuid
          AND i."setId" = ${setId}::uuid
          AND s."workspaceId" = ${workspaceId}::uuid
        FOR NO KEY UPDATE OF i
      `;
      if (locked.length === 0) return null;

      const stored = await tx.setItem.findUniqueOrThrow({ where: { id: itemId } });

      const updated = await tx.setItem.update({
        where: { id: itemId },
        data: changedItemColumns(fieldsFor(stored)),
        include: { track: { include: { localFile: { select: { missing: true } } } } },
      });

      await tx.set.update({ where: { id: setId }, data: { version: { increment: 1 } } });
      return updated;
    });
  }

  async removeItem(workspaceId: string, setId: string, itemId: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      if (!(await lockSet(tx, workspaceId, setId))) return false;

      const { count } = await tx.setItem.deleteMany({
        where: { id: itemId, setId, set: { workspaceId } },
      });
      if (count === 0) return false;

      await tx.set.update({ where: { id: setId }, data: { version: { increment: 1 } } });
      return true;
    });
  }

  /**
   * Moves one item, writing exactly one row.
   *
   * This is what fractional ranks buy (§7.4): the tail is not renumbered, so a
   * fifty-track set costs one UPDATE and two clients reordering different
   * regions do not undo each other.
   *
   * The order is read under the set's lock for the reason given on `addItem`.
   * It also means that the item found in it is still there to be moved.
   */
  async moveItem(
    workspaceId: string,
    setId: string,
    itemId: string,
    rankFor: (ranks: readonly string[], fromIndex: number) => string,
  ): Promise<SetItemWithTrack | null> {
    return this.prisma.$transaction(async (tx) => {
      if (!(await lockSet(tx, workspaceId, setId))) return null;

      const ordered = await tx.setItem.findMany({
        where: { setId },
        orderBy: { rank: "asc" },
        select: { id: true, rank: true },
      });

      const fromIndex = ordered.findIndex((item) => item.id === itemId);
      if (fromIndex === -1) return null;

      const rank = rankFor(
        ordered.map((item) => item.rank),
        fromIndex,
      );

      const moved = await tx.setItem.update({
        where: { id: itemId },
        data: { rank },
        include: { track: { include: { localFile: { select: { missing: true } } } } },
      });

      await tx.set.update({ where: { id: setId }, data: { version: { increment: 1 } } });
      return moved;
    });
  }
}
