import type {
  CreateTrackInput,
  ListTracksQuery,
  TrackAnalysisDto,
  TrackDto,
  UpdateTrackInput,
} from "@flowgraph/contracts";
import type { TrackRepository } from "./track.repository.js";
import { toTrackAnalysisDto, toTrackDto } from "./track-dto.js";

/**
 * Track domain service.
 *
 * Plain class, plain interfaces, no framework types — ADR-0002 rule 3. The
 * controller translates HTTP into these calls and translates the results back.
 * That is what keeps the Rikta exit path cheap.
 */

export class TrackNotFoundError extends Error {
  constructor(public readonly trackId: string) {
    super(`Track ${trackId} not found`);
    this.name = "TrackNotFoundError";
  }
}

export interface TrackPage {
  items: TrackDto[];
  nextCursor: string | null;
}

export class TrackService {
  constructor(private readonly repository: TrackRepository) {}

  async create(workspaceId: string, input: CreateTrackInput): Promise<TrackDto> {
    const track = await this.repository.create(workspaceId, input);
    return toTrackDto(track);
  }

  async getById(workspaceId: string, trackId: string): Promise<TrackDto> {
    const track = await this.repository.findById(workspaceId, trackId);
    if (!track) {
      throw new TrackNotFoundError(trackId);
    }
    return toTrackDto(track);
  }

  /**
   * The track's beat grid and hot cues, as the Serato import read them from
   * its audio file.
   *
   * Read from what the import stored, not from the disk: the answer is the
   * same whether or not the drive is plugged in, and a GET opens no file.
   */
  async getAnalysis(workspaceId: string, trackId: string): Promise<TrackAnalysisDto> {
    const stored = await this.repository.findAnalysis(workspaceId, trackId);
    if (!stored) {
      throw new TrackNotFoundError(trackId);
    }
    return toTrackAnalysisDto(trackId, stored);
  }

  /**
   * Changes what the user may change about a track: its energy rating, and the
   * tempo, key and first beat they set by hand (ADR-0019).
   *
   * No stored transition score is recomputed. A score is a snapshot of the
   * moment a transition was drawn (plan §10.2), so a rating or a tempo given
   * afterwards shows up in the transitions drawn from then on, not in history.
   */
  async update(workspaceId: string, trackId: string, input: UpdateTrackInput): Promise<TrackDto> {
    const track = await this.repository.update(workspaceId, trackId, input);
    if (!track) {
      throw new TrackNotFoundError(trackId);
    }
    return toTrackDto(track);
  }

  async list(workspaceId: string, query: ListTracksQuery): Promise<TrackPage> {
    const { items, nextCursor } = await this.repository.list(workspaceId, query);
    return { items: items.map(toTrackDto), nextCursor };
  }
}

/**
 * Prisma `Decimal` does not survive JSON serialization as a number, and
 * `Date` serializes inconsistently across boundaries. Normalize once here so
 * the wire format always matches `trackSchema`.
 */
