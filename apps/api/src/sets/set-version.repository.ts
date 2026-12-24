import type {
  Prisma,
  PrismaClient,
  Set as SetRecord,
  SetItem,
  SetItemEffect,
  SetVersion,
  SetVersionEffect,
  SetVersionItem,
  SetVersionTransition,
  Track,
  Transition,
} from "@flowgraph/db";
import { newId, type SetVersionEffectDto } from "@flowgraph/contracts";

/**
 * Published-snapshot persistence — plan §10.4, §26.
 *
 * Create and read, and nothing else. There is no update and no delete here on
 * purpose: a snapshot is the plan that was played. The migration backs this up
 * with a trigger that refuses UPDATE and direct DELETE on all four snapshot
 * tables, so the absence of a method is not the only thing standing between a
 * future caller and a rewritten history.
 *
 * Every method takes `workspaceId` first and scopes in the query (§16.2).
 */

/** Everything a snapshot is built from, read under the set's row lock. */
export interface SnapshotSource {
  readonly set: SetRecord;
  /** In rank order. */
  readonly items: ReadonlyArray<
    SetItem & {
      track: Track & { localFile: { missing: boolean } | null };
      /** In no particular order; the builder settles one. */
      effects: SetItemEffect[];
    }
  >;
  /**
   * Live transitions whose endpoints are both in the set, oldest first.
   * The builder picks, per adjacent pair, the first that matches.
   */
  readonly transitions: readonly Transition[];
}

/** What the builder hands back to be written. Ids and numbering are ours. */
export interface SnapshotContent {
  readonly name: string;
  readonly targetBpm: number | null;
  readonly targetKey: string | null;
  readonly validationAlgorithm: number;
  readonly validationIssues: Prisma.InputJsonValue;
  readonly contentHash: string;
  readonly items: ReadonlyArray<{
    readonly position: number;
    readonly trackId: string;
    readonly notes: string | null;
    readonly inSeconds: number | null;
    readonly outSeconds: number | null;
    readonly title: string;
    readonly artist: string;
    readonly album: string | null;
    readonly genre: string | null;
    readonly bpm: number | null;
    readonly keySignature: string | null;
    readonly durationSeconds: number | null;
    readonly source: string | null;
  }>;
  readonly transitions: ReadonlyArray<{
    readonly fromPosition: number;
    readonly transitionId: string;
    readonly technique: string;
    readonly bars: number | null;
    readonly notes: string | null;
    readonly score: number | null;
    readonly scoreAlgorithm: number | null;
  }>;
  /** In running order, then by start. */
  readonly effects: readonly SetVersionEffectDto[];
}

export type SetVersionWithCount = SetVersion & { _count: { items: number } };

export type SetVersionWithContent = SetVersionWithCount & {
  items: SetVersionItem[];
  transitions: SetVersionTransition[];
  effects: SetVersionEffect[];
};

export type PublishResult =
  | { readonly kind: "set-not-found" }
  | { readonly kind: "revision-conflict"; readonly expected: number; readonly actual: number }
  | { readonly kind: "unchanged"; readonly number: number }
  | { readonly kind: "created"; readonly version: SetVersionWithContent };

const ORDER_INCLUDE = {
  _count: { select: { items: true } },
  items: { orderBy: { position: "asc" } },
  transitions: { orderBy: { fromPosition: "asc" } },
} as const satisfies Prisma.SetVersionInclude;

/** The id last, so two clips that start together are read in one order. */
const EFFECT_ORDER = [
  { itemPosition: "asc" },
  { startSeconds: "asc" },
  { id: "asc" },
] satisfies Prisma.SetVersionEffectOrderByWithRelationInput[];

const CONTENT_INCLUDE = {
  ...ORDER_INCLUDE,
  effects: { orderBy: EFFECT_ORDER },
} satisfies Prisma.SetVersionInclude;

export class SetVersionRepository {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Publishes the set as its next version.
   *
   * One transaction, holding the set's row lock from the first read to the
   * insert. That lock is what makes the snapshot consistent: every item and
   * effect edit bumps `sets.version` and so needs the same row, which means no
   * edit can land between reading them and recording the revision they belong
   * to. It also serialises two publishes of one set, so version numbers
   * cannot collide.
   *
   * `build` returns null to decline — the content matches the latest version
   * and publishing it again would only add a duplicate.
   *
   * `expectedRevision`, when given, is checked under the same lock, so "the
   * set is still at the revision I saw" cannot change between check and read.
   */
  async publish(
    workspaceId: string,
    setId: string,
    expectedRevision: number | undefined,
    build: (
      source: SnapshotSource,
      latest: { readonly number: number; readonly contentHash: string } | null,
    ) => SnapshotContent | null,
  ): Promise<PublishResult> {
    return this.prisma.$transaction(async (tx) => {
      // Scoped by workspace in the lock itself, so a set id from another
      // workspace locks nothing and reads as absent.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "sets"
        WHERE "id" = ${setId}::uuid AND "workspaceId" = ${workspaceId}::uuid
        FOR UPDATE
      `;
      if (locked.length === 0) return { kind: "set-not-found" } as const;

      const set = await tx.set.findFirstOrThrow({ where: { id: setId, workspaceId } });
      if (expectedRevision !== undefined && set.version !== expectedRevision) {
        return {
          kind: "revision-conflict",
          expected: expectedRevision,
          actual: set.version,
        } as const;
      }

      const items = await tx.setItem.findMany({
        where: { setId },
        include: {
          track: { include: { localFile: { select: { missing: true } } } },
          effects: true,
        },
        orderBy: { rank: "asc" },
      });

      const trackIds = [...new Set(items.map((item) => item.trackId))];
      const transitions =
        trackIds.length < 2
          ? []
          : await tx.transition.findMany({
              where: {
                workspaceId,
                deletedAt: null,
                fromTrackId: { in: trackIds },
                toTrackId: { in: trackIds },
              },
              // The order the client resolves adjacency in (oldest first), with
              // the id as a tiebreak so equal timestamps cannot reorder it.
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            });

      const latest = await tx.setVersion.findFirst({
        where: { setId, workspaceId },
        orderBy: { number: "desc" },
        select: { number: true, contentHash: true },
      });

      const content = build({ set, items, transitions }, latest);
      if (content === null) {
        // `build` only declines when there is a latest version to match.
        return { kind: "unchanged", number: latest?.number ?? 0 } as const;
      }

      const created = await tx.setVersion.create({
        data: {
          id: newId(),
          workspaceId,
          setId,
          number: (latest?.number ?? 0) + 1,
          setRevision: set.version,
          name: content.name,
          targetBpm: content.targetBpm,
          targetKey: content.targetKey,
          validationAlgorithm: content.validationAlgorithm,
          validationIssues: content.validationIssues,
          contentHash: content.contentHash,
          effectCount: content.effects.length,
          items: {
            createMany: { data: content.items.map((item) => ({ id: newId(), ...item })) },
          },
          transitions: {
            createMany: {
              data: content.transitions.map((transition) => ({ id: newId(), ...transition })),
            },
          },
          effects: {
            createMany: { data: content.effects.map((effect) => ({ id: newId(), ...effect })) },
          },
        },
        include: ORDER_INCLUDE,
      });
      // Not in the include. Prisma asks for each relation at once, a
      // transaction has one connection, and `pg` warns about a third query
      // waiting on it.
      const effects = await tx.setVersionEffect.findMany({
        where: { setVersionId: created.id },
        orderBy: EFFECT_ORDER,
      });

      return { kind: "created", version: { ...created, effects } } as const;
    });
  }

  /**
   * Versions of one set, newest first, or null when the set is not in this
   * workspace — so the caller can 404 rather than return an empty history for
   * a set it cannot see.
   */
  async listVersions(workspaceId: string, setId: string): Promise<SetVersionWithCount[] | null> {
    const set = await this.prisma.set.findFirst({
      where: { id: setId, workspaceId },
      select: { id: true },
    });
    if (!set) return null;

    return this.prisma.setVersion.findMany({
      where: { setId, workspaceId },
      orderBy: { number: "desc" },
      include: { _count: { select: { items: true } } },
    });
  }

  async findVersion(
    workspaceId: string,
    setId: string,
    number: number,
  ): Promise<SetVersionWithContent | null> {
    return this.prisma.setVersion.findFirst({
      where: { setId, workspaceId, number },
      include: CONTENT_INCLUDE,
    });
  }
}
