import type { Prisma, PrismaClient, SetItemEffect } from "@flowgraph/db";
import { newId, type SetEffectKind, type SetEffectParams } from "@flowgraph/contracts";
import { lockSet } from "./set-lock.js";

/**
 * Effect-clip persistence — ADR-0015.
 *
 * Every method takes `workspaceId` first and scopes in the query (§16.2).
 *
 * Every write bumps the set's version, as every item write does, and starts with
 * `lockSet`, which gives the order the locks are taken in: the set, then the
 * item, then the effect. An effect being dragged while its track is removed, or
 * its set deleted, is an ordinary thing for an editor to send.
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

/** A set's effects in running order, then by where they start in the track. */
export function findEffects(
  client: Prisma.TransactionClient,
  workspaceId: string,
  setId: string,
): Promise<SetItemEffect[]> {
  return client.setItemEffect.findMany({
    where: { setId, workspaceId },
    // The id last, so two clips that start together keep one order.
    orderBy: [{ setItem: { rank: "asc" } }, { startSeconds: "asc" }, { id: "asc" }],
  });
}

/** The row of a new effect. */
export function newEffectRow(
  workspaceId: string,
  setId: string,
  effect: NewSetEffect & { readonly id: string },
) {
  return {
    id: effect.id,
    workspaceId,
    setId,
    setItemId: effect.setItemId,
    kind: effect.kind,
    startSeconds: effect.startSeconds,
    durationSeconds: effect.durationSeconds,
    params: effect.params,
  };
}

/** The columns to write for a change. */
export function changedEffectColumns(patch: SetEffectPatch) {
  return {
    ...(patch.setItemId !== undefined ? { setItemId: patch.setItemId } : {}),
    ...(patch.startSeconds !== undefined ? { startSeconds: patch.startSeconds } : {}),
    ...(patch.durationSeconds !== undefined ? { durationSeconds: patch.durationSeconds } : {}),
    ...(patch.params !== undefined ? { params: patch.params } : {}),
  };
}

export class SetEffectRepository {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * The set's effects, or null when the set is not in this workspace, so the
   * caller can 404 rather than report a set it cannot see as having none.
   */
  async listEffects(workspaceId: string, setId: string): Promise<SetItemEffect[] | null> {
    const set = await this.prisma.set.findFirst({
      where: { id: setId, workspaceId },
      select: { id: true },
    });
    if (!set) return null;

    return findEffects(this.prisma, workspaceId, setId);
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
   * Counted under the set's lock. Without it two requests arriving at one below
   * the limit would both count the same number and both insert.
   */
  async createEffect(
    workspaceId: string,
    setId: string,
    input: NewSetEffect,
    limit: number,
  ): Promise<CreateEffectResult> {
    return this.prisma.$transaction(async (tx) => {
      if (!(await lockSet(tx, workspaceId, setId))) return { kind: "set-not-found" } as const;

      if (!(await lockItem(tx, workspaceId, setId, input.setItemId))) {
        return { kind: "item-not-found", itemId: input.setItemId } as const;
      }

      if ((await tx.setItemEffect.count({ where: { setId } })) >= limit) {
        return { kind: "limit-reached" } as const;
      }

      const effect = await tx.setItemEffect.create({
        data: newEffectRow(workspaceId, setId, { ...input, id: newId() }),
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
      if (!(await lockSet(tx, workspaceId, setId))) return { kind: "effect-not-found" } as const;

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
        data: changedEffectColumns(patch),
      });
      if (!effect) return { kind: "effect-not-found" } as const;

      await tx.set.update({ where: { id: setId }, data: { version: { increment: 1 } } });
      return { kind: "updated", effect } as const;
    });
  }

  async deleteEffect(workspaceId: string, setId: string, effectId: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      if (!(await lockSet(tx, workspaceId, setId))) return false;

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
 * The lock a foreign key check takes. The set's lock already keeps the other
 * writes here from removing the item between this answer and the write that
 * relies on it. This one is for a writer that never asks for the set, as the
 * cascade from deleting a track does not. A removal by that would otherwise
 * surface as a constraint error.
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
