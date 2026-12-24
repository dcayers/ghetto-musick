import type { Prisma } from "@flowgraph/db";

/**
 * Locks the set for the rest of the transaction. False when it is not in this
 * workspace, which locks nothing.
 *
 * **Every write to a set, its items or its effects takes its locks in one
 * order: the set, then the item, then the effect.** So a write that needs more
 * than one statement calls this before any other, reads included.
 *
 * Two things rest on it:
 *
 *  - Deleting a set takes them in that order, and cannot take them in another:
 *    DELETE locks the set, and the cascade then needs everything in it. A write
 *    that held an item or an effect first, and then wanted the set to bump its
 *    version, would be waiting for the deletion while the deletion waited for
 *    it. Postgres ends that by failing one of the two.
 *  - What is read under the lock stays true until the transaction ends. A rank
 *    is chosen from the ranks already there, and a cap is checked by counting.
 *    Neither is safe if another write can land in between, and at Postgres's
 *    default isolation a transaction alone does not prevent that.
 *
 * It costs no concurrency. These writes all bump the set's version, so they
 * already waited for each other there, only later.
 */
export async function lockSet(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  setId: string,
): Promise<boolean> {
  // Scoped by workspace in the lock itself, so a set id from another workspace
  // locks nothing and reads as absent.
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "sets"
    WHERE "id" = ${setId}::uuid AND "workspaceId" = ${workspaceId}::uuid
    FOR UPDATE
  `;
  return locked.length > 0;
}
