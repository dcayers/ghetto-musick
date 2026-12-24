import { errorResponseSchema } from "@flowgraph/contracts";

/**
 * The database refusing a write because of another one at the same moment.
 *
 * The lock order in `set-lock.ts` is there so that this does not happen between
 * the writes in this module. This is for what it cannot rule out, such as a
 * writer that is not in this module. The request was sound and changed nothing,
 * so it is a 409 to be sent again and not a 500.
 */
export const WRITE_CONFLICT_MESSAGE =
  "The set was being changed by another request. Nothing was saved. Try again.";

/** How the routes that write document it. */
export const WRITE_CONFLICT_RESPONSE = {
  description: "The set was being changed by another request. Nothing was saved; send it again.",
  schema: errorResponseSchema,
};

const CONFLICTS: ReadonlySet<string | undefined> = new Set([
  "23505", // unique_violation
  "40001", // serialization_failure
  "40P01", // deadlock_detected
]);

/**
 * Read from the code Postgres gave, not from Prisma's. Prisma has a different
 * one for each of these, another when the statement was raw SQL, and none that
 * tells a deadlock from any other error it does not know.
 */
export function isWriteConflict(error: unknown): boolean {
  const known = error as {
    meta?: { driverAdapterError?: { cause?: { originalCode?: string } } };
  } | null;
  return CONFLICTS.has(known?.meta?.driverAdapterError?.cause?.originalCode);
}
