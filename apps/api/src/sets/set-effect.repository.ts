import type { Prisma, PrismaClient, SetItemEffect } from "@flowgraph/db";
import { newId, type SetEffectKind, type SetEffectParams } from "@flowgraph/contracts";

/**
 * Effect-clip persistence — ADR-0015.
 *
 * Every method takes `workspaceId` first and scopes in the query (§16.2).
 *
 * Every write bumps the set's version, as every item write does, and takes its
 * locks in the order the item writes do: the item, then the effect, then the
 * set. Removing an item locks it, deletes its effects through the cascade, and
 * only then touches the set. A write here that locked the set first could
 * deadlock with that, and an effect being dragged while its track is removed
 * is an ordinary thing for an editor to send.
 */

export interface NewSetEffect {
  readonly setItemId: string;
  readonly kind: SetEffectKind;
  readonly startSeconds: number;
  readonly durationSeconds: number;
  readonly params: SetEffectParams;
}

/** `undefined` leaves a field as it is. */
export interface SetEffectPatch {
  readonly setItemId?: string | undefined;
  readonly startSeconds?: number | undefined;
  readonly durationSeconds?: number | undefined;
  readonly params?: SetEffectParams | undefined;
}

export type CreateEffectResult =
  | { readonly kind: "set-not-found" }
  | { readonly kind: "item-not-found"; readonly itemId: string }
  | { readonly kind: "limit-reached" }
  | { readonly kind: "created"; readonly effect: SetItemEffect };

export type UpdateEffectResult =
  | { readonly kind: "effect-not-found" }
  | { readonly kind: "item-not-found"; readonly itemId: string }
  | { readonly kind: "updated"; readonly effect: SetItemEffect };

export class SetEffectRepository {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * The set's effects in running order, then by where they start in the track;
   * or null when the set is not in this workspace, so the caller can 404
   * rather than report a set it cannot see as having none.
   */
  async listEffects(workspaceId: string, setId: string): Promise<SetItemEffect[] | null> {
    const set = await this.prisma.set.findFirst({
      where: { id: setId, workspaceId },
      select: { id: true },
    });
    if (!set) return null;

    return this.prisma.setItemEffect.findMany({
      where: { setId, workspaceId },
      // The id last, so two clips that start together keep one order.
      orderBy: [{ setItem: { rank: "asc" } }, { startSeconds: "asc" }, { id: "asc" }],
    });
  }

  async findEffect(
    workspaceId: string,
    setId: string,
    effectId: string,
  ): Promise<SetItemEffect | null> {
    return this.prisma.setItemEffect.findFirst({
      where: { id: effectId, setId, workspaceId },
    });
  }

  /**
   * Adds one effect, unless the set already holds `limit` of them.
   *
   * Counted under the set's row lock. Without it two requests arriving at one
   * below the limit would both count the same number and both insert.
   */
  async createEffect(
    workspaceId: string,
    setId: string,
    input: NewSetEffect,
    limit: number,
  ): Promise<CreateEffectResult> {
    return this.prisma.$transaction(async (tx) => {
      const set = await tx.set.findFirst({
        where: { id: setId, workspaceId },
        select: { id: true },
      });
      if (!set) return { kind: "set-not-found" } as const;

      if (!(await lockItem(tx, workspaceId, setId, input.setItemId))) {
        return { kind: "item-not-found", itemId: input.setItemId } as const;
      }

      // The lock an UPDATE takes, which is what the version bump below is.
      await tx.$queryRaw`
        SELECT "id" FROM "sets" WHERE "id" = ${setId}::uuid FOR NO KEY UPDATE
      `;
      if ((await tx.setItemEffect.count({ where: { setId } })) >= limit) {
        return { kind: "limit-reached" } as const;
      }

      const effect = await tx.setItemEffect.create({
        data: {
          id: newId(),
          workspaceId,
          setId,
          setItemId: input.setItemId,
          kind: input.kind,
          startSeconds: input.startSeconds,
          durationSeconds: input.durationSeconds,
          params: input.params,
        },
      });

      await tx.set.update({ where: { id: setId }, data: { version: { increment: 1 } } });
      return { kind: "created", effect } as const;
    });
  }

  async updateEffect(
    workspaceId: string,
    setId: string,
    effectId: string,
    patch: SetEffectPatch,
  ): Promise<UpdateEffectResult> {
    return this.prisma.$transaction(async (tx) => {
      if (
        patch.setItemId !== undefined &&
        !(await lockItem(tx, workspaceId, setId, patch.setItemId))
      ) {
        return { kind: "item-not-found", itemId: patch.setItemId } as const;
      }

      // Scoped in the write itself, so an effect that went away since it was
      // read — its item removed, say — is not found rather than an error.
      const [effect] = await tx.setItemEffect.updateManyAndReturn({
        where: { id: effectId, setId, workspaceId },
        data: {
          ...(patch.setItemId !== undefined ? { setItemId: patch.setItemId } : {}),
          ...(patch.startSeconds !== undefined ? { startSeconds: patch.startSeconds } : {}),
          ...(patch.durationSeconds !== undefined
            ? { durationSeconds: patch.durationSeconds }
            : {}),
          ...(patch.params !== undefined ? { params: patch.params } : {}),
        },
      });
      if (!effect) return { kind: "effect-not-found" } as const;

      await tx.set.update({ where: { id: setId }, data: { version: { increment: 1 } } });
      return { kind: "updated", effect } as const;
    });
  }

  async deleteEffect(workspaceId: string, setId: string, effectId: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.setItemEffect.deleteMany({
        where: { id: effectId, setId, workspaceId },
      });
      if (count === 0) return false;

      await tx.set.update({ where: { id: setId }, data: { version: { increment: 1 } } });
      return true;
    });
  }
}

/**
 * Whether the item is in this set, holding it there until the transaction ends.
 *
 * The lock a foreign key check takes. It stops the item being removed between
 * this answer and the write that relies on it, which would otherwise surface
 * as a constraint error; it does not stop the item being reordered.
 */
async function lockItem(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  setId: string,
  itemId: string,
): Promise<boolean> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT i."id" FROM "set_items" i
    JOIN "sets" s ON s."id" = i."setId"
    WHERE i."id" = ${itemId}::uuid
      AND i."setId" = ${setId}::uuid
      AND s."workspaceId" = ${workspaceId}::uuid
    FOR KEY SHARE OF i
  `;
  return locked.length > 0;
}
