import type { ImportRun, PrismaClient } from "@flowgraph/db";
import { newId, SPOTIFY_PROVIDER } from "@flowgraph/contracts";

/**
 * Persistence for the Spotify import.
 *
 * Prisma appears here and nowhere above (ADR-0008), and every method takes
 * `workspaceId` positionally so it cannot be forgotten (plan §16.2).
 *
 * Tracks are matched on `(workspaceId, sourceProvider, sourceExternalId)`,
 * the same key the Serato import writes for a streaming entry (ADR-0010). So
 * a track Serato already brought in is found here and updated in place, and
 * one first seen here is found by the next Serato import.
 */

/** The columns the import reads to decide what, if anything, to write. */
export interface SpotifyTrackRow {
  readonly id: string;
  readonly sourceExternalId: string;
  readonly title: string;
  readonly artist: string;
  readonly album: string | null;
  readonly durationSeconds: number | null;
  readonly sourceMetadataHash: string | null;
  readonly deletedAt: Date | null;
}

export interface NewSpotifyTrack {
  readonly externalId: string;
  readonly title: string;
  readonly artist: string;
  readonly album: string | null;
  readonly durationSeconds: number | null;
  readonly metadataHash: string;
}

/** Only the keys present are written; an absent key leaves the column alone. */
export interface SpotifyTrackPatch {
  title?: string;
  artist?: string;
  album?: string | null;
  durationSeconds?: number | null;
  metadataHash?: string;
}

export interface SpotifyImportCounts {
  readonly tracksSeen: number;
  readonly tracksCreated: number;
  readonly tracksUpdated: number;
  readonly streamingSeen: number;
}

/** Keeps an `IN (...)` list and a multi-row insert comfortably inside Postgres's limits. */
const CHUNK = 500;

export class SpotifyImportRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async startRun(workspaceId: string, reference: string): Promise<ImportRun> {
    return this.prisma.importRun.create({
      // `root` is where a run read from. For Serato that is a directory; here
      // it is the Spotify URI of the playlist.
      data: { id: newId(), workspaceId, source: SPOTIFY_PROVIDER, root: reference },
    });
  }

  async finishRun(
    workspaceId: string,
    runId: string,
    counts: SpotifyImportCounts,
  ): Promise<ImportRun | null> {
    const { count } = await this.prisma.importRun.updateMany({
      where: { id: runId, workspaceId },
      data: { ...counts, status: "SUCCEEDED", finishedAt: new Date() },
    });
    return count === 0
      ? null
      : this.prisma.importRun.findFirst({ where: { id: runId, workspaceId } });
  }

  async failRun(workspaceId: string, runId: string, error: string): Promise<void> {
    await this.prisma.importRun.updateMany({
      where: { id: runId, workspaceId },
      data: { status: "FAILED", error, finishedAt: new Date() },
    });
  }

  /**
   * The workspace's tracks for these Spotify ids.
   *
   * Soft-deleted rows are included on purpose. The unique index covers them,
   * so an import that could not see one would try to insert over it; and the
   * caller needs to know a track was deleted here in order to leave it
   * deleted.
   */
  async findBySpotifyIds(
    workspaceId: string,
    spotifyIds: readonly string[],
  ): Promise<SpotifyTrackRow[]> {
    const rows: SpotifyTrackRow[] = [];

    for (const ids of chunks(spotifyIds)) {
      const found = await this.prisma.track.findMany({
        where: {
          workspaceId,
          sourceProvider: SPOTIFY_PROVIDER,
          sourceExternalId: { in: [...ids] },
        },
        select: {
          id: true,
          sourceExternalId: true,
          title: true,
          artist: true,
          album: true,
          durationSeconds: true,
          sourceMetadataHash: true,
          deletedAt: true,
        },
      });

      for (const row of found) {
        // Narrowing only: the `in` filter cannot match a null.
        if (row.sourceExternalId !== null) {
          rows.push({ ...row, sourceExternalId: row.sourceExternalId });
        }
      }
    }

    return rows;
  }

  /**
   * Inserts new streaming tracks and returns how many landed.
   *
   * `skipDuplicates` covers two imports of overlapping playlists running at
   * once: the second finds the row the first just wrote and moves on, where
   * a plain insert would fail the whole batch on the unique index.
   */
  async createTracks(
    workspaceId: string,
    tracks: readonly NewSpotifyTrack[],
    syncedAt: Date,
  ): Promise<number> {
    let created = 0;

    for (const batch of chunks(tracks)) {
      const { count } = await this.prisma.track.createMany({
        data: batch.map((track) => ({
          id: newId(),
          workspaceId,
          title: track.title,
          artist: track.artist,
          album: track.album,
          durationSeconds: track.durationSeconds,
          sourceProvider: SPOTIFY_PROVIDER,
          sourceExternalId: track.externalId,
          sourceMetadataHash: track.metadataHash,
          sourceSyncedAt: syncedAt,
          tags: [],
        })),
        skipDuplicates: true,
      });
      created += count;
    }

    return created;
  }

  /**
   * Writes the given fields to one track.
   *
   * Bumps `version`, as every other writer of a track does, so a client
   * holding the old one gets a conflict instead of silently overwriting what
   * the import just changed. Tempo, key, first beat, genre, energy and tags
   * are not in `SpotifyTrackPatch` and so cannot be reached from here.
   */
  async updateTrack(
    workspaceId: string,
    trackId: string,
    patch: SpotifyTrackPatch,
    syncedAt: Date,
  ): Promise<void> {
    const { metadataHash, ...fields } = patch;

    await this.prisma.track.updateMany({
      where: { id: trackId, workspaceId },
      data: {
        ...fields,
        ...(metadataHash === undefined ? {} : { sourceMetadataHash: metadataHash }),
        sourceSyncedAt: syncedAt,
        version: { increment: 1 },
      },
    });
  }

  /**
   * Records that these tracks were checked and needed nothing.
   *
   * Raw SQL so that `updatedAt` and `version` stay where they are: Prisma
   * sets `updatedAt` on every update it issues, and a track that did not
   * change should not look as though it had.
   */
  async markSynced(
    workspaceId: string,
    trackIds: readonly string[],
    syncedAt: Date,
  ): Promise<void> {
    for (const ids of chunks(trackIds)) {
      await this.prisma.$executeRaw`
        UPDATE "tracks"
        SET "sourceSyncedAt" = ${syncedAt}
        WHERE "workspaceId" = ${workspaceId}::uuid
          AND "id" = ANY(${[...ids]}::uuid[])
      `;
    }
  }
}

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let start = 0; start < items.length; start += CHUNK) {
    out.push(items.slice(start, start + CHUNK));
  }
  return out;
}
