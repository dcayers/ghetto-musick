import type { Graph, GraphNode, Track, Transition } from "@flowgraph/db";
import {
  scoreTransition,
  rankCandidates,
  buildTrackGraph,
  TRANSITION_ALGORITHM_VERSION,
  type ScorableTrack,
} from "@flowgraph/domain";
import type {
  AddGraphNodeInput,
  AddGraphNodesInput,
  RemoveGraphNodesInput,
  CreateGraphInput,
  CreateTransitionInput,
  UpdateTransitionInput,
  GraphDetail,
  GraphNodeDto,
  TransitionDto,
  TransitionSuggestion,
  UpdateLayoutInput,
} from "@flowgraph/contracts";
import type { GraphNodeWithTrack, GraphRepository } from "./graph.repository.js";
import { toTrackDto } from "../tracks/track-dto.js";

/**
 * Graph domain service.
 *
 * Where persistence meets `@flowgraph/domain`. The scoring itself is pure and
 * lives in the domain package (Camelot relations, tempo windows, weighted
 * components); this layer only feeds it rows and stores the result.
 *
 * Plain class, plain interfaces, no framework types — ADR-0002 rule 3.
 */

export class SelfTransitionError extends Error {
  constructor() {
    super("A transition cannot start and end on the same track");
    this.name = "SelfTransitionError";
  }
}

/**
 * Raised when a technique change would collide with another edge.
 *
 * Its own error rather than a reused not-found because the two need different
 * status codes: the transition exists and the caller may retry with a
 * different technique, which is a 409, not a 404.
 */
export class TransitionTechniqueTakenError extends Error {
  constructor() {
    super("Those tracks are already connected with that technique");
    this.name = "TransitionTechniqueTakenError";
  }
}

export class GraphNotFoundError extends Error {
  constructor(readonly graphId: string) {
    super(`Graph ${graphId} not found`);
    this.name = "GraphNotFoundError";
  }
}

export class TrackNotInWorkspaceError extends Error {
  constructor() {
    super("Track does not exist in this workspace");
    this.name = "TrackNotInWorkspaceError";
  }
}

export class GraphService {
  constructor(private readonly repository: GraphRepository) {}

  async listGraphs(workspaceId: string) {
    return (await this.repository.listGraphs(workspaceId)).map(toGraphDto);
  }

  async createGraph(workspaceId: string, input: CreateGraphInput) {
    return toGraphDto(await this.repository.createGraph(workspaceId, input));
  }

  /** Everything the canvas needs in one round trip — plan §9.8. */
  async getGraphDetail(workspaceId: string, graphId: string): Promise<GraphDetail> {
    const graph = await this.repository.findGraph(workspaceId, graphId);
    if (!graph) throw new GraphNotFoundError(graphId);

    const [nodes, transitions] = await Promise.all([
      this.repository.listNodes(workspaceId, graphId),
      this.repository.listTransitions(workspaceId),
    ]);

    const nodeTrackIds = new Set(nodes.map((node) => node.trackId));

    return {
      graph: toGraphDto(graph),
      nodes: nodes.map(toNodeDto),
      // Only transitions whose endpoints are both on this canvas. A workspace
      // transition between two tracks that are not placed here has nothing to
      // draw between.
      transitions: transitions
        .filter((t) => nodeTrackIds.has(t.fromTrackId) && nodeTrackIds.has(t.toTrackId))
        .map(toTransitionDto),
    };
  }

  async addNode(
    workspaceId: string,
    graphId: string,
    input: AddGraphNodeInput,
  ): Promise<GraphNodeDto> {
    const node = await this.repository.addNode(workspaceId, graphId, input);
    if (!node) throw new TrackNotInWorkspaceError();
    return toNodeDto(node);
  }

  /**
   * Places several tracks as one write — the multi-select place.
   *
   * One request rather than one per track: a batch is one undoable step on
   * the client, and only a single transaction lets that step be all or
   * nothing. A track outside the workspace fails the whole batch.
   */
  async addNodes(
    workspaceId: string,
    graphId: string,
    input: AddGraphNodesInput,
  ): Promise<GraphNodeDto[]> {
    if ((await this.repository.findGraph(workspaceId, graphId)) === null) {
      throw new GraphNotFoundError(graphId);
    }
    const nodes = await this.repository.addNodes(workspaceId, graphId, input.nodes);
    if (!nodes) throw new TrackNotInWorkspaceError();
    return nodes.map(toNodeDto);
  }

  /** Removes several nodes as one write; nothing changes unless every id matches. */
  async removeNodes(
    workspaceId: string,
    graphId: string,
    input: RemoveGraphNodesInput,
  ): Promise<void> {
    const removed = await this.repository.removeNodes(workspaceId, graphId, input.nodeIds);
    if (!removed) throw new GraphNotFoundError(graphId);
  }

  async removeNode(workspaceId: string, graphId: string, nodeId: string): Promise<void> {
    const removed = await this.repository.removeNode(workspaceId, graphId, nodeId);
    if (!removed) throw new GraphNotFoundError(graphId);
  }

  async updateLayout(workspaceId: string, graphId: string, input: UpdateLayoutInput) {
    const graph = await this.repository.updateLayout(workspaceId, graphId, input);
    if (!graph) throw new GraphNotFoundError(graphId);
    return toGraphDto(graph);
  }

  /**
   * Creates a transition, scoring it deterministically at authoring time.
   *
   * The score is a snapshot with its algorithm version (plan §10.4), not a
   * live computation: a later weights change must not silently reinterpret
   * transitions the user already authored and reasoned about.
   */
  async createTransition(
    workspaceId: string,
    input: CreateTransitionInput,
  ): Promise<TransitionDto> {
    if (input.fromTrackId === input.toTrackId) throw new SelfTransitionError();

    const tracks = await this.repository.listTracksForScoring(workspaceId);
    const byId = new Map(tracks.map((track) => [track.id, track]));

    const from = byId.get(input.fromTrackId);
    const to = byId.get(input.toTrackId);
    if (!from || !to) throw new TrackNotInWorkspaceError();

    const scored = scoreTransition(toScorable(from), toScorable(to));

    const transition = await this.repository.createTransition(workspaceId, input, {
      value: scored.overall,
      algorithmVersion: scored.algorithmVersion,
    });
    if (!transition) throw new TrackNotInWorkspaceError();

    return toTransitionDto(transition);
  }

  /**
   * Refines a transition after it was quick-created — plan §10.1.
   *
   * The stored score is deliberately left alone. `scoreTransition` takes the
   * two tracks and nothing else, so no field this endpoint can change is an
   * input to it: re-scoring here would rewrite the §10.2 snapshot with an
   * identical number under a possibly newer algorithm version, quietly
   * restating a claim the user never asked to have restated.
   */
  async updateTransition(
    workspaceId: string,
    transitionId: string,
    input: UpdateTransitionInput,
  ): Promise<TransitionDto> {
    const result = await this.repository.updateTransition(workspaceId, transitionId, input);
    if (result === "not-found") throw new GraphNotFoundError(transitionId);
    if (result === "technique-taken") throw new TransitionTechniqueTakenError();
    return toTransitionDto(result);
  }

  async deleteTransition(workspaceId: string, transitionId: string): Promise<void> {
    const deleted = await this.repository.deleteTransition(workspaceId, transitionId);
    if (!deleted) throw new GraphNotFoundError(transitionId);
  }

  /**
   * Ranks candidate next-tracks from the whole library.
   *
   * Considers every track rather than only authored neighbours — the point is
   * surfacing transitions the DJ has not thought of yet (plan §10.1). This is
   * also the deterministic candidate-filtering stage the AI pipeline consumes
   * (§14.2): the model selects among these, it does not compute them.
   */
  async suggestTransitions(
    workspaceId: string,
    fromTrackId: string,
    limit: number,
  ): Promise<TransitionSuggestion[]> {
    const tracks = await this.repository.listTracksForScoring(workspaceId);
    const from = tracks.find((track) => track.id === fromTrackId);
    if (!from) throw new TrackNotInWorkspaceError();

    // graphology owns the model; the ranking is pure domain code.
    const graph = buildTrackGraph(tracks.map(toScorable));
    void graph;

    return rankCandidates(
      toScorable(from),
      tracks.filter((track) => track.id !== fromTrackId).map(toScorable),
    )
      .slice(0, limit)
      .map((candidate) => {
        const track = tracks.find((t) => t.id === candidate.track.id)!;
        return {
          track: toTrackDto(track),
          score: candidate.score.overall,
          algorithmVersion: candidate.score.algorithmVersion,
          harmonicRelation: candidate.score.harmonicRelation,
          pitchAdjustment: candidate.score.pitchAdjustment,
          warnings: [...candidate.score.warnings],
        };
      });
  }
}

// --- Mapping ----------------------------------------------------------------

/**
 * Prisma row to the domain's minimal scorable shape.
 *
 * `bpm` is Decimal on the way out and must become a number. `energy` is the
 * DJ's own 1–5 rating and is null until they give one, which is passed
 * through as null rather than defaulted — the scorer treats unknown as
 * inapplicable, not bad.
 */
function toScorable(track: Track): ScorableTrack {
  return {
    id: track.id,
    bpm: track.bpm === null ? null : Number(track.bpm),
    keySignature: track.keySignature,
    tags: track.tags,
    energy: track.energy,
  };
}

function toGraphDto(graph: Graph) {
  return {
    id: graph.id,
    workspaceId: graph.workspaceId,
    name: graph.name,
    version: graph.version,
    createdAt: graph.createdAt.toISOString(),
    updatedAt: graph.updatedAt.toISOString(),
  };
}

function toNodeDto(node: GraphNodeWithTrack): GraphNodeDto {
  return {
    id: node.id,
    trackId: node.trackId,
    x: node.x,
    y: node.y,
    track: toTrackDto(node.track),
  };
}

function toTransitionDto(transition: Transition): TransitionDto {
  return {
    id: transition.id,
    workspaceId: transition.workspaceId,
    fromTrackId: transition.fromTrackId,
    toTrackId: transition.toTrackId,
    technique: transition.technique,
    notes: transition.notes,
    tags: transition.tags,
    bars: transition.bars,
    score: transition.score === null ? null : Number(transition.score),
    scoreAlgorithm: transition.scoreAlgorithm,
    createdAt: transition.createdAt.toISOString(),
    updatedAt: transition.updatedAt.toISOString(),
  };
}


export { TRANSITION_ALGORITHM_VERSION };
export type { GraphNode };
