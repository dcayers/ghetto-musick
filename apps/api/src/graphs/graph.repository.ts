import type { PrismaClient, Graph, GraphNode, Track, Transition } from "@flowgraph/db";
import type {
  AddGraphNodeInput,
  CreateGraphInput,
  CreateTransitionInput,
  UpdateTransitionInput,
  UpdateLayoutInput,
} from "@flowgraph/contracts";
import { newId } from "@flowgraph/contracts";

/**
 * Graph and transition persistence.
 *
 * Prisma appears here and nowhere above (ADR-0008), and every method takes
 * `workspaceId` positionally so it cannot be forgotten (plan §16.2).
 */

export class GraphVersionConflictError extends Error {
  constructor(
    readonly expected: number,
    readonly actual: number,
  ) {
    super(`Graph version ${expected} is stale; current is ${actual}`);
    this.name = "GraphVersionConflictError";
  }
}

/** Rolls a batch transaction back when only part of it matched. Never escapes. */
class IncompleteBatchError extends Error {}

export type GraphNodeWithTrack = GraphNode & { track: Track };

export class GraphRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async listGraphs(workspaceId: string): Promise<Graph[]> {
    return this.prisma.graph.findMany({
      where: { workspaceId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
  }

  async createGraph(workspaceId: string, input: CreateGraphInput): Promise<Graph> {
    return this.prisma.graph.create({
      data: { id: newId(), workspaceId, name: input.name },
    });
  }

  async findGraph(workspaceId: string, graphId: string): Promise<Graph | null> {
    return this.prisma.graph.findFirst({ where: { id: graphId, workspaceId } });
  }

  async listNodes(workspaceId: string, graphId: string): Promise<GraphNodeWithTrack[]> {
    return this.prisma.graphNode.findMany({
      // Scoped through the graph's workspace, not just by graphId — otherwise
      // a known graph id from another workspace would read its nodes.
      where: { graphId, graph: { workspaceId } },
      include: { track: { include: { localFile: { select: { missing: true } } } } },
      orderBy: { createdAt: "asc" },
    });
  }

  async addNode(
    workspaceId: string,
    graphId: string,
    input: AddGraphNodeInput,
  ): Promise<GraphNodeWithTrack | null> {
    // Both the graph and the track must belong to the caller's workspace.
    const [graph, track] = await Promise.all([
      this.prisma.graph.findFirst({ where: { id: graphId, workspaceId } }),
      this.prisma.track.findFirst({
        where: { id: input.trackId, workspaceId, deletedAt: null },
      }),
    ]);

    if (!graph || !track) return null;

    // Decision 16 forbids duplicates, so re-adding a track is idempotent
    // rather than an error — dropping the same track twice on the canvas is
    // a slip, not something to interrupt the user over.
    return this.prisma.graphNode.upsert({
      where: { graphId_trackId: { graphId, trackId: input.trackId } },
      create: { id: newId(), graphId, trackId: input.trackId, x: input.x, y: input.y },
      update: {},
      include: { track: { include: { localFile: { select: { missing: true } } } } },
    });
  }

  /**
   * Places several tracks in one transaction.
   *
   * All or nothing. Returns null — and writes nothing — when the graph or any
   * one of the tracks is outside the caller's workspace, so a batch can never
   * land partly. A track already on the graph keeps its node and position,
   * the same idempotence `addNode` has, and that node is returned in its slot.
   *
   * Results come back in request order, which is what lets the client pair
   * each one with the temporary node it drew.
   */
  async addNodes(
    workspaceId: string,
    graphId: string,
    nodes: readonly AddGraphNodeInput[],
  ): Promise<GraphNodeWithTrack[] | null> {
    const trackIds = nodes.map((node) => node.trackId);

    return this.prisma.$transaction(async (tx) => {
      const graph = await tx.graph.findFirst({ where: { id: graphId, workspaceId } });
      if (!graph) return null;

      const found = await tx.track.count({
        where: { id: { in: trackIds }, workspaceId, deletedAt: null },
      });
      if (found !== new Set(trackIds).size) return null;

      // `skipDuplicates` is the batch spelling of `addNode`'s empty-update
      // upsert: the unique (graphId, trackId) pair decides, and an existing
      // node is left exactly where it is.
      await tx.graphNode.createMany({
        data: nodes.map((node) => ({
          id: newId(),
          graphId,
          trackId: node.trackId,
          x: node.x,
          y: node.y,
        })),
        skipDuplicates: true,
      });

      const rows = await tx.graphNode.findMany({
        where: { graphId, trackId: { in: trackIds } },
        include: { track: { include: { localFile: { select: { missing: true } } } } },
      });
      const byTrack = new Map(rows.map((row) => [row.trackId, row]));
      return trackIds.map((trackId) => byTrack.get(trackId)!);
    });
  }

  /**
   * Removes several nodes in one transaction.
   *
   * All or nothing, for the same reason as `addNodes`: this is what an undo of
   * a batch placement sends, and an undo the server half-applied would leave
   * the canvas in a state the history cannot describe. If any id is not a node
   * of this graph in this workspace, nothing is deleted and false comes back.
   */
  async removeNodes(
    workspaceId: string,
    graphId: string,
    nodeIds: readonly string[],
  ): Promise<boolean> {
    return this.prisma
      .$transaction(async (tx) => {
        const { count } = await tx.graphNode.deleteMany({
          where: { id: { in: [...nodeIds] }, graphId, graph: { workspaceId } },
        });
        // Thrown rather than returned: returning would commit the deletes
        // that did match.
        if (count !== new Set(nodeIds).size) throw new IncompleteBatchError();
        return true;
      })
      .catch((error: unknown) => {
        if (error instanceof IncompleteBatchError) return false;
        throw error;
      });
  }

  async removeNode(
    workspaceId: string,
    graphId: string,
    nodeId: string,
  ): Promise<boolean> {
    // Delete-from-graph, never delete-from-library — plan §10.1.
    const { count } = await this.prisma.graphNode.deleteMany({
      where: { id: nodeId, graphId, graph: { workspaceId } },
    });
    return count > 0;
  }

  /**
   * Applies a bounded batch of positions under optimistic concurrency.
   *
   * One transaction: a partially-applied layout would leave the canvas in a
   * state neither client asked for. The version bump and the writes must
   * land together or not at all.
   */
  async updateLayout(
    workspaceId: string,
    graphId: string,
    input: UpdateLayoutInput,
  ): Promise<Graph | null> {
    return this.prisma.$transaction(async (tx) => {
      const graph = await tx.graph.findFirst({ where: { id: graphId, workspaceId } });
      if (!graph) return null;

      if (graph.version !== input.expectedVersion) {
        throw new GraphVersionConflictError(input.expectedVersion, graph.version);
      }

      for (const position of input.positions) {
        await tx.graphNode.updateMany({
          where: { id: position.id, graphId },
          data: { x: position.x, y: position.y },
        });
      }

      return tx.graph.update({
        where: { id: graphId },
        data: { version: { increment: 1 } },
      });
    });
  }

  /**
   * Every live transition in the workspace, whichever graph is open.
   *
   * Oldest first, and the web app relies on that: of several mixes between two
   * neighbours of a set it plays the first.
   */
  async listTransitions(workspaceId: string): Promise<Transition[]> {
    return this.prisma.transition.findMany({
      where: { workspaceId, deletedAt: null },
      orderBy: { createdAt: "asc" },
    });
  }

  /**
   * Creates a transition, or answers with the one that is already there.
   *
   * The pair and technique are unique, so there are three cases:
   *
   * - Nothing is stored: a new row.
   * - A **live** row is stored: it comes back untouched. The caller asked for
   *   a mix that exists, and writing the defaults of a new one over it would
   *   throw away the length, notes and tags the DJ put in.
   * - A **soft-deleted** row holds the slot: it is revived as if it were new,
   *   under its own id. Nothing of the deleted mix comes back with it, its
   *   length and score included. A client undoing a removal knows what the mix
   *   held and writes that itself.
   */
  async createTransition(
    workspaceId: string,
    input: CreateTransitionInput,
    score: { value: number; algorithmVersion: number } | null,
  ): Promise<Transition | null> {
    const tracks = await this.prisma.track.findMany({
      where: { workspaceId, deletedAt: null, id: { in: [input.fromTrackId, input.toTrackId] } },
      select: { id: true },
    });

    // Both endpoints must exist in this workspace. A self-loop is rejected by
    // the service before reaching here.
    if (tracks.length !== new Set([input.fromTrackId, input.toTrackId]).size) return null;

    const fresh = {
      notes: input.notes ?? null,
      tags: input.tags,
      score: score?.value ?? null,
      scoreAlgorithm: score?.algorithmVersion ?? null,
    };

    return this.prisma.$transaction(async (tx) => {
      const stored = await tx.transition.upsert({
        where: {
          workspaceId_fromTrackId_toTrackId_technique: {
            workspaceId,
            fromTrackId: input.fromTrackId,
            toTrackId: input.toTrackId,
            technique: input.technique,
          },
        },
        create: {
          id: newId(),
          workspaceId,
          fromTrackId: input.fromTrackId,
          toTrackId: input.toTrackId,
          technique: input.technique,
          ...fresh,
        },
        update: {},
      });
      if (stored.deletedAt === null) return stored;

      return tx.transition.update({
        where: { id: stored.id },
        data: { ...fresh, bars: null, deletedAt: null },
      });
    });
  }

  /**
   * Refines an existing transition — plan §8.3, §10.1.
   *
   * The awkward part is that technique is half of the uniqueness key
   * `(workspaceId, fromTrackId, toTrackId, technique)`, so changing it can
   * collide with another edge on the same pair. Two collisions are possible
   * and they are not the same situation:
   *
   * - A **live** transition already uses that technique. The canvas is
   *   drawing both edges, the user can see them, and merging them silently
   *   would destroy one. Reported as a conflict.
   * - A **soft-deleted** transition holds the slot. Nothing on screen
   *   corresponds to it, so a conflict here would refuse an edit for a reason
   *   the user cannot see or act on. `createTransition` already treats such
   *   rows as reusable — it revives them — so the established rule in this
   *   module is that a deleted row does not own its slot forever. The row is
   *   dropped and the edit proceeds.
   *
   * The purge is safe only while nothing references a transition id: the
   * §7.3 `SetItemTransition` join is not built yet. When it lands, this needs
   * to become a soft merge, or the constraint needs to become a partial index
   * over `deletedAt IS NULL` — which is the real fix, and is deferred here
   * because Prisma cannot target a partial index from `upsert`.
   */
  async updateTransition(
    workspaceId: string,
    transitionId: string,
    input: UpdateTransitionInput,
  ): Promise<Transition | "not-found" | "technique-taken"> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.transition.findFirst({
        where: { id: transitionId, workspaceId, deletedAt: null },
      });
      if (!existing) return "not-found";

      if (input.technique !== undefined && input.technique !== existing.technique) {
        const blocker = await tx.transition.findUnique({
          where: {
            workspaceId_fromTrackId_toTrackId_technique: {
              workspaceId,
              fromTrackId: existing.fromTrackId,
              toTrackId: existing.toTrackId,
              technique: input.technique,
            },
          },
          select: { id: true, deletedAt: true },
        });

        if (blocker && blocker.deletedAt === null) return "technique-taken";
        if (blocker) await tx.transition.delete({ where: { id: blocker.id } });
      }

      return tx.transition.update({
        where: { id: transitionId },
        data: {
          ...(input.technique !== undefined ? { technique: input.technique } : {}),
          // `nullish` in the contract means "absent leaves it alone, explicit
          // null clears it" — two intents a single `??` would collapse.
          ...(input.bars !== undefined ? { bars: input.bars } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          ...(input.tags !== undefined ? { tags: input.tags } : {}),
        },
      });
    });
  }

  async deleteTransition(workspaceId: string, transitionId: string): Promise<boolean> {
    const { count } = await this.prisma.transition.updateMany({
      where: { id: transitionId, workspaceId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    return count > 0;
  }

  async listTracksForScoring(workspaceId: string): Promise<Track[]> {
    return this.prisma.track.findMany({ where: { workspaceId, deletedAt: null } });
  }
}
