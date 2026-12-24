import type { Prisma, PrismaClient } from "@flowgraph/db";
import type { StoredTrackAnalysis, TrackWithFile } from "./track-dto.js";
import type { CreateTrackInput, ListTracksQuery, UpdateTrackInput } from "@flowgraph/contracts";
import { newId } from "@flowgraph/contracts";

/**
 * Track persistence.
 *
 * Prisma appears here and nowhere above this layer (ADR-0008). No framework
 * imports — enforced by the ESLint boundary rule, since this is not a
 * controller.
 *
 * Every method takes `workspaceId` as a required first argument. Plan §16.2:
 * repository queries are scoped at the query, never fetched-then-authorized.
 * Making it positional means you cannot forget it.
 */
export class TrackRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async create(workspaceId: string, input: CreateTrackInput): Promise<TrackWithFile> {
    return this.prisma.track.create({
      data: {
        id: newId(),
        workspaceId,
        title: input.title,
        artist: input.artist,
        // Somebody typed these in, so they are the DJ's and not an import's.
        bpmByHand: input.bpm ?? null,
        keySignatureByHand: input.keySignature ?? null,
        timeSignature: input.timeSignature ?? null,
        tags: input.tags,
      },
    });
  }

  async findById(workspaceId: string, trackId: string): Promise<TrackWithFile | null> {
    return this.prisma.track.findFirst({
      where: { id: trackId, workspaceId, deletedAt: null },
      include: { localFile: { select: { missing: true } } },
    });
  }

  /**
   * Where a track's audio was recorded, for the player.
   *
   * Null when the track is not in this workspace; a null path when it is and
   * has no file (a streaming entry, or one typed in by hand). The file row's
   * own workspace is checked as well as the track's: the path is about to be
   * opened, and a row that somehow pointed across workspaces must read as
   * "no file" rather than be followed.
   */
  async findAudioFile(
    workspaceId: string,
    trackId: string,
  ): Promise<{ canonicalPath: string | null } | null> {
    const track = await this.prisma.track.findFirst({
      where: { id: trackId, workspaceId, deletedAt: null },
      select: { localFile: { select: { canonicalPath: true, workspaceId: true } } },
    });
    if (track === null) return null;
    const file = track.localFile;
    return {
      canonicalPath: file !== null && file.workspaceId === workspaceId ? file.canonicalPath : null,
    };
  }

  /**
   * Which streaming service has this track, and under what id.
   *
   * Null when the track is not in this workspace. Narrow for the same reason
   * `findAudioFile` is: the caller is about to ask an outside service to play
   * something, and the two columns are all it may act on.
   */
  async findStreamingIdentity(
    workspaceId: string,
    trackId: string,
  ): Promise<{ sourceProvider: string | null; sourceExternalId: string | null } | null> {
    return this.prisma.track.findFirst({
      where: { id: trackId, workspaceId, deletedAt: null },
      select: { sourceProvider: true, sourceExternalId: true },
    });
  }

  /**
   * What the import found inside a track's audio file: Serato's beat grid and
   * hot cues.
   *
   * Null when the track is not in this workspace. A track that is, and whose
   * file was never looked inside, comes back with a null `analysis` and no
   * markers — that is an answer, not an absence.
   *
   * The workspace is on every table read, not only on the track: the three
   * are joined by `trackId`, and a row that somehow carried another
   * workspace's id must not come back because the track it points at is the
   * caller's (plan §16.2).
   */
  async findAnalysis(workspaceId: string, trackId: string): Promise<StoredTrackAnalysis | null> {
    const track = await this.prisma.track.findFirst({
      where: { id: trackId, workspaceId, deletedAt: null },
      select: {
        audioAnalyses: {
          where: { workspaceId, source: "serato" },
          include: { beatGridMarkers: { orderBy: { sequence: "asc" } } },
        },
        markers: {
          where: { workspaceId, source: "serato", type: "HOT_CUE" },
          orderBy: { slot: "asc" },
        },
      },
    });
    if (track === null) return null;
    return { analysis: track.audioAnalyses[0] ?? null, markers: track.markers };
  }

  /**
   * Applies a PATCH, or returns null when the track is not in this workspace.
   *
   * `updateMany` rather than `update` so the workspace is part of the write's
   * own predicate — plan §16.2, scoped at the query — instead of a read that
   * authorises a write issued a moment later.
   *
   * A tempo or key goes in the column for one set by hand, and null empties
   * that column. What an import said is in another, and is not reached from
   * here. A field that was not sent stays as it is.
   */
  async update(
    workspaceId: string,
    trackId: string,
    input: UpdateTrackInput,
  ): Promise<TrackWithFile | null> {
    const { count } = await this.prisma.track.updateMany({
      where: { id: trackId, workspaceId, deletedAt: null },
      data: {
        ...(input.energy !== undefined ? { energy: input.energy } : {}),
        ...(input.bpm !== undefined ? { bpmByHand: input.bpm } : {}),
        ...(input.keySignature !== undefined ? { keySignatureByHand: input.keySignature } : {}),
        ...(input.firstBeatSeconds !== undefined
          ? { firstBeatSeconds: input.firstBeatSeconds }
          : {}),
        version: { increment: 1 },
      },
    });
    if (count === 0) return null;
    return this.findById(workspaceId, trackId);
  }

  /**
   * Cursor pagination over (createdAt DESC, id DESC).
   *
   * UUIDv7 is time-ordered (ADR-0003), so the pair is a total ordering and the
   * id alone is a sufficient cursor — matching the composite index declared on
   * the model.
   */
  async list(
    workspaceId: string,
    query: ListTracksQuery,
  ): Promise<{ items: TrackWithFile[]; nextCursor: string | null }> {
    const matching: Prisma.TrackWhereInput[] = [];
    if (query.query) {
      matching.push({
        OR: [
          { title: { contains: query.query, mode: "insensitive" } },
          { artist: { contains: query.query, mode: "insensitive" } },
        ],
      });
    }
    if (query.bpmMin !== undefined || query.bpmMax !== undefined) {
      const range = {
        ...(query.bpmMin !== undefined ? { gte: query.bpmMin } : {}),
        ...(query.bpmMax !== undefined ? { lte: query.bpmMax } : {}),
      };
      // `tempoOf`, as a query: the imported one counts only where none is set.
      matching.push({ OR: [{ bpmByHand: range }, { bpmByHand: null, importedBpm: range }] });
    }

    const items = await this.prisma.track.findMany({
      where: { workspaceId, deletedAt: null, AND: matching },
      include: { localFile: { select: { missing: true } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });

    const hasMore = items.length > query.limit;
    const page = hasMore ? items.slice(0, query.limit) : items;
    const last = page.at(-1);

    return {
      items: page,
      nextCursor: hasMore && last ? last.id : null,
    };
  }

  async countForWorkspace(workspaceId: string): Promise<number> {
    return this.prisma.track.count({ where: { workspaceId, deletedAt: null } });
  }
}
