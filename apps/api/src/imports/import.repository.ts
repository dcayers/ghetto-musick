import type {
  AudioAnalysisStatus,
  ImportRun,
  LocalFile,
  PrismaClient,
  Track,
} from "@flowgraph/db";
import { newId } from "@flowgraph/contracts";

/**
 * Import persistence.
 *
 * Prisma appears here and nowhere above (ADR-0008), and every method takes
 * `workspaceId` positionally so it cannot be forgotten (plan §16.2).
 */

export interface TrackUpsert {
  readonly title: string;
  readonly artist: string;
  /** Not the tempo or key the DJ set by hand, which no import can write. */
  readonly importedBpm: number | null;
  readonly importedKeySignature: string | null;
  readonly album: string | null;
  readonly genre: string | null;
  readonly durationSeconds: number | null;
  readonly sourceProvider: string | null;
  readonly sourceExternalId: string | null;
}

export interface LocalFileUpsert {
  readonly seratoPath: string;
  readonly canonicalPath: string;
  readonly canonicalPathHash: string;
  readonly fileType: string | null;
  readonly sizeBytes: bigint | null;
  readonly fileModifiedAt: Date | null;
  readonly missing: boolean;
}

export interface ImportCounts {
  readonly tracksSeen: number;
  readonly tracksCreated: number;
  readonly tracksUpdated: number;
  readonly filesMissing: number;
  readonly streamingSeen: number;
}

/** One anchor of a beat grid, as it is stored. */
export interface BeatGridMarkerUpsert {
  readonly positionMs: number;
  readonly bpm: number;
  readonly beatsUntilNext: number | null;
}

/** One hot cue, as it is stored. */
export interface CueUpsert {
  /** Serato's pad, from 0. What a re-import matches the row on. */
  readonly slot: number;
  readonly positionMs: number;
  /** All three set, or all three null when the track has no beat grid. */
  readonly bar: number | null;
  readonly beat: number | null;
  readonly beatFraction: number | null;
  readonly label: string | null;
  readonly color: string | null;
}

/**
 * What looking inside one track's file found, ready to store.
 *
 * `beatGrid` and `cues` are what the file holds *now*: they replace what was
 * stored for this source, so a cue the DJ deleted in Serato goes here too.
 */
export interface AnalysisUpsert {
  readonly source: string;
  readonly status: AudioAnalysisStatus;
  readonly container: string | null;
  readonly sourceVersion: string | null;
  readonly unparsed: readonly string[];
  readonly beatGrid: readonly BeatGridMarkerUpsert[];
  readonly cues: readonly CueUpsert[];
}

/**
 * What matching a streaming entry reads from a stored track: which row it
 * is, and the provider id it holds, if any.
 */
export type StreamingTrackRow = Pick<Track, "id" | "sourceProvider" | "sourceExternalId">;

/** The stored streaming tracks of one workspace, as they were when read. */
export interface StreamingTrackIndex {
  /** By `externalKey`. Only rows that hold a provider id are here. */
  readonly byExternalId: ReadonlyMap<string, StreamingTrackRow>;
  /** By `streamingKey`. Every row is here, oldest first under each key. */
  readonly byTitleArtist: ReadonlyMap<string, readonly StreamingTrackRow[]>;
}

export class ImportRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async startRun(workspaceId: string, root: string): Promise<ImportRun> {
    return this.prisma.importRun.create({
      data: { id: newId(), workspaceId, source: "serato", root },
    });
  }

  async finishRun(
    workspaceId: string,
    runId: string,
    counts: ImportCounts,
  ): Promise<ImportRun | null> {
    const { count } = await this.prisma.importRun.updateMany({
      where: { id: runId, workspaceId },
      data: { ...counts, status: "SUCCEEDED", finishedAt: new Date() },
    });
    return count === 0 ? null : this.findRun(workspaceId, runId);
  }

  async failRun(workspaceId: string, runId: string, error: string): Promise<void> {
    await this.prisma.importRun.updateMany({
      where: { id: runId, workspaceId },
      data: { status: "FAILED", error, finishedAt: new Date() },
    });
  }

  async findRun(workspaceId: string, runId: string): Promise<ImportRun | null> {
    return this.prisma.importRun.findFirst({ where: { id: runId, workspaceId } });
  }

  async listRuns(workspaceId: string, limit: number): Promise<ImportRun[]> {
    return this.prisma.importRun.findMany({
      where: { workspaceId },
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      take: limit,
    });
  }

  /** Existing local files by path hash, for matching a re-import. */
  async localFilesByHash(workspaceId: string): Promise<Map<string, LocalFile>> {
    const files = await this.prisma.localFile.findMany({ where: { workspaceId } });
    return new Map(files.map((file) => [file.canonicalPathHash, file]));
  }

  /**
   * Tracks with no local file, indexed both ways a streaming entry can match.
   *
   * `byExternalId` is exact — a Spotify id identifies one recording, so it
   * survives a retitle. `byTitleArtist` is the fallback for an entry whose
   * provider id we could not read, and it is deliberately not presented as
   * more than a guess: it is case-folded and exact, and anything it fails to
   * match becomes a new track rather than merging into a plausible neighbour.
   *
   * A title and artist can belong to several rows: two recordings of one
   * song, or a track typed in by hand beside the one imported. So
   * `byTitleArtist` holds every row for a key rather than whichever was read
   * last, oldest first, and the caller decides which of them an entry may
   * take. The order is fixed so that the same guess is made on every run.
   */
  async streamingTrackIndex(workspaceId: string): Promise<StreamingTrackIndex> {
    const tracks = await this.prisma.track.findMany({
      where: { workspaceId, deletedAt: null, localFile: { is: null } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });

    const byExternalId = new Map<string, Track>();
    const byTitleArtist = new Map<string, Track[]>();
    for (const track of tracks) {
      if (track.sourceProvider !== null && track.sourceExternalId !== null) {
        byExternalId.set(externalKey(track.sourceProvider, track.sourceExternalId), track);
      }

      const key = streamingKey(track.title, track.artist);
      const sharing = byTitleArtist.get(key);
      if (sharing) sharing.push(track);
      else byTitleArtist.set(key, [track]);
    }
    return { byExternalId, byTitleArtist };
  }

  async createTrackWithFile(
    workspaceId: string,
    track: TrackUpsert,
    file: LocalFileUpsert | null,
  ): Promise<Track> {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.track.create({
        data: { id: newId(), workspaceId, ...track, tags: [] },
      });

      if (file !== null) {
        await tx.localFile.create({
          data: { id: newId(), workspaceId, trackId: created.id, ...file },
        });
      }

      return created;
    });
  }

  /**
   * Refreshes an existing track and its file facts.
   *
   * Serato is the source of truth for DJ metadata (§4.3), so a re-import
   * overwrites these fields. It does not touch tags, graph placement, or set
   * membership — those are the user's own work, and an import that discarded
   * them would make re-importing something you avoid doing.
   *
   * Nor a tempo, key or first beat set by hand (ADR-0019). Those are columns of
   * their own, and `TrackUpsert` does not have them. Serato's tempo and key are
   * written even while the DJ's stand over them, so that clearing one gives
   * back what the library says now and not what it said when it was set.
   *
   * **A field the import has no value for never erases one that is stored.**
   * A null here means Serato said nothing, not that Serato said "empty": the
   * album and length of a streaming track are often absent from its library
   * and present from the Spotify import (ADR-0013), and the row matched on
   * title and artist may hold a provider id this entry could not supply.
   * Those columns are left out of the update, so what is stored stays. A
   * value Serato does have is written as before, whatever it replaces.
   *
   * The same holds for the file row. A drive that is unplugged makes the
   * file `missing`; its last known size and modified time are kept.
   *
   * The cost, accepted: clearing a field in Serato does not clear it here.
   */
  async updateTrackWithFile(
    workspaceId: string,
    trackId: string,
    track: TrackUpsert,
    file: LocalFileUpsert | null,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.track.updateMany({
        where: { id: trackId, workspaceId },
        data: { ...withoutNulls(track), version: { increment: 1 } },
      });

      if (file === null) return;

      await tx.localFile.upsert({
        where: { trackId },
        // A row being created has nothing stored to protect, and every
        // column needs a value, so the nulls are written.
        create: { id: newId(), workspaceId, trackId, ...file },
        update: { ...withoutNulls(file), lastSeenAt: new Date() },
      });
    });
  }

  /**
   * Stores what was found inside a track's file, replacing what was stored
   * for the same source. Returns false when the track is not in this
   * workspace, having written nothing.
   *
   * Three rules, each of which is about not losing the DJ's work:
   *
   *  - **A read that failed never erases one that succeeded.** `UNREADABLE`
   *    creates a row when there is none and otherwise changes nothing: a file
   *    that could not be read this time — a copy still in progress, a
   *    permission that lapsed — is not evidence that its cue points are gone.
   *  - **A cue keeps its row.** Cues are matched on their pad and updated in
   *    place, so a marker's id survives a re-import. A transition will point
   *    at a marker by id; deleting and re-creating the rows on every import
   *    would leave every such pointer dangling.
   *  - **Only this source's markers are touched.** A cue the DJ removed in
   *    Serato is removed here; a marker from anywhere else is not this
   *    import's to delete.
   *
   * One transaction, so a grid is never stored with the cues of the read
   * before it.
   */
  async saveAnalysis(
    workspaceId: string,
    trackId: string,
    analysis: AnalysisUpsert,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      // The workspace is checked on the track itself: the rows below are
      // keyed on `trackId`, and a track id from another workspace must not
      // be enough to write to it (plan §16.2).
      const track = await tx.track.findFirst({
        where: { id: trackId, workspaceId },
        select: { id: true },
      });
      if (track === null) return false;

      const key = { trackId_source: { trackId, source: analysis.source } };
      const header = {
        status: analysis.status,
        container: analysis.container,
        sourceVersion: analysis.sourceVersion,
        unparsed: [...analysis.unparsed],
      };

      if (analysis.status === "UNREADABLE") {
        await tx.audioAnalysis.upsert({
          where: key,
          create: { id: newId(), workspaceId, trackId, source: analysis.source, ...header },
          update: {},
        });
        return true;
      }

      const row = await tx.audioAnalysis.upsert({
        where: key,
        create: { id: newId(), workspaceId, trackId, source: analysis.source, ...header },
        update: { ...header, readAt: new Date() },
      });

      // The grid is replaced whole: its markers have no identity of their
      // own, and nothing refers to one.
      await tx.beatGridMarker.deleteMany({ where: { analysisId: row.id } });
      if (analysis.beatGrid.length > 0) {
        await tx.beatGridMarker.createMany({
          data: analysis.beatGrid.map((marker, sequence) => ({
            id: newId(),
            analysisId: row.id,
            sequence,
            ...marker,
          })),
        });
      }

      const mine = { workspaceId, trackId, source: analysis.source, type: "HOT_CUE" as const };
      await tx.marker.deleteMany({
        where: { ...mine, slot: { notIn: analysis.cues.map((cue) => cue.slot) } },
      });
      for (const cue of analysis.cues) {
        await tx.marker.upsert({
          where: {
            trackId_source_type_slot: {
              trackId,
              source: analysis.source,
              type: "HOT_CUE",
              slot: cue.slot,
            },
          },
          create: { id: newId(), ...mine, ...cue },
          update: { ...cue },
        });
      }

      return true;
    });
  }
}

/** A row's fields with every one that may be null made optional instead. */
export type WithoutNulls<T> = { [K in keyof T]?: NonNullable<T[K]> };

/**
 * The fields of a row that have a value, for an update that must not erase.
 *
 * Prisma leaves a column alone when its key is absent and sets it to NULL
 * when the key holds null. So the difference between "no value to write" and
 * "write no value" is whether the key is there, and this takes it out.
 *
 * Only null is dropped. Zero, the empty string and `false` are values.
 */
export function withoutNulls<T extends object>(row: T): WithoutNulls<T> {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== null),
  ) as WithoutNulls<T>;
}

/**
 * Case-folded so a re-import does not create a second "AWAKE".
 *
 * Title and artist are joined on U+0000 so that "ab" + "c" and "a" + "bc"
 * stay two keys; Postgres cannot store that character, so no stored title
 * holds one. Written as an escape: the raw character made git and grep
 * take this file for a binary one.
 */
export function streamingKey(title: string, artist: string): string {
  return `${title.trim().toLowerCase()}\u0000${artist.trim().toLowerCase()}`;
}

/**
 * Identity for a track the provider names.
 *
 * Prefixed with the provider so two services cannot collide on a shared id
 * format.
 */
export function externalKey(provider: string, externalId: string): string {
  return `${provider}:${externalId}`;
}
