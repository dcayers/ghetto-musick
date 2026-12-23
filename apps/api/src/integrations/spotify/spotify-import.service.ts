import { createHash } from "node:crypto";
import type {
  ImportRunDto,
  ListSpotifyPlaylistsQuery,
  SpotifyImportResultDto,
  SpotifyPlaylistPageDto,
} from "@flowgraph/contracts";
import type { ImportRun } from "@flowgraph/db";

import type {
  NewSpotifyTrack,
  SpotifyImportRepository,
  SpotifyTrackPatch,
  SpotifyTrackRow,
} from "./spotify-import.repository.js";
import type { SpotifyConnectionService } from "./spotify-connection.service.js";
import {
  PLAYLIST_ENTRIES_PAGE_SIZE,
  SAVED_ENTRIES_PAGE_SIZE,
  SpotifyUpstreamError,
  type PageRequest,
  type SpotifyApi,
  type SpotifyEntry,
  type SpotifyPage,
  type SpotifyTrack,
} from "./spotify-api.js";

/**
 * Spotify import — plan §13.4, ADR-0013.
 *
 * Reads a playlist (or the saved tracks) and brings its tracks into the
 * library as streaming tracks: identity, title, artist, album and length.
 * There is no tempo or key to bring. Spotify stopped offering them to new
 * apps in November 2024, so a track imported here is unscored until Serato
 * or the DJ supplies them.
 *
 * Idempotent, like the Serato import and for the same reason. A track is
 * matched on its Spotify id, which is also the id the Serato import stores
 * for a streaming entry, so the two imports update one row between them
 * instead of making two.
 *
 * Where a row already exists, plan §4.1 decides what may be written: Spotify
 * ranks below Serato and below the user. `planUpdate` is that rule.
 *
 * Plain class, plain interfaces, no framework types — ADR-0002 rule 3.
 */

export const SAVED_TRACKS_REFERENCE = "spotify:saved-tracks";

export function playlistReference(playlistId: string): string {
  return `spotify:playlist:${playlistId}`;
}

/**
 * A guard on the paging loop, not a product limit: 2,000 pages is 100,000
 * saved tracks. A listing that claims more is an upstream fault to stop on,
 * not one to follow.
 */
const MAX_PAGES = 2000;

interface Described {
  readonly title: string;
  readonly artist: string;
  readonly album: string | null;
  readonly durationSeconds: number | null;
}

/**
 * A digest of the four fields Spotify supplies for a track.
 *
 * Stored beside a row the import wrote in full, so that a later run can tell
 * whether the row still shows that copy without keeping a second copy of the
 * text to compare against.
 */
export function metadataHash(track: Described): string {
  return createHash("sha256")
    .update(JSON.stringify([track.title, track.artist, track.album, track.durationSeconds]))
    .digest("hex");
}

/**
 * What to write to a track that already exists, or null for nothing.
 *
 * Two cases, and the row's stored hash tells them apart.
 *
 * The row still hashes to what Spotify supplied last time. Then it is showing
 * Spotify's copy, nobody has put anything better there, and it follows
 * Spotify: a retitled track is retitled here.
 *
 * Otherwise something else wrote it — the Serato import, or it never came
 * from here at all. Serato outranks Spotify (§4.1), so the only thing this
 * import may do is fill a field that is empty. It never replaces a value.
 */
export function planUpdate(
  existing: SpotifyTrackRow,
  incoming: SpotifyTrack,
): SpotifyTrackPatch | null {
  const incomingHash = metadataHash(incoming);

  const showsSpotifyCopy =
    existing.sourceMetadataHash !== null &&
    metadataHash(existing) === existing.sourceMetadataHash;

  if (showsSpotifyCopy) {
    if (existing.sourceMetadataHash === incomingHash) return null;
    return {
      title: incoming.title,
      artist: incoming.artist,
      album: incoming.album,
      durationSeconds: incoming.durationSeconds,
      metadataHash: incomingHash,
    };
  }

  const patch: SpotifyTrackPatch = {};
  if (isBlank(existing.title)) patch.title = incoming.title;
  if (isBlank(existing.artist)) patch.artist = incoming.artist;
  if (isBlank(existing.album) && incoming.album !== null) patch.album = incoming.album;
  if (existing.durationSeconds === null && incoming.durationSeconds !== null) {
    patch.durationSeconds = incoming.durationSeconds;
  }
  return Object.keys(patch).length === 0 ? null : patch;
}

function isBlank(value: string | null): boolean {
  return value === null || value.trim().length === 0;
}

interface Tally {
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  unavailable: number;
}

export class SpotifyImportService {
  constructor(
    private readonly connection: SpotifyConnectionService,
    private readonly api: SpotifyApi,
    private readonly repository: SpotifyImportRepository,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async listPlaylists(
    workspaceId: string,
    query: ListSpotifyPlaylistsQuery,
  ): Promise<SpotifyPlaylistPageDto> {
    const page = await this.connection.withAccessToken(workspaceId, (token) =>
      this.api.listPlaylists(token, { offset: query.offset, limit: query.limit }),
    );

    return {
      items: page.items.map((playlist) => ({ ...playlist })),
      total: page.total,
      nextOffset: page.nextOffset,
    };
  }

  async importPlaylist(workspaceId: string, playlistId: string): Promise<SpotifyImportResultDto> {
    return this.importFrom(
      workspaceId,
      playlistReference(playlistId),
      PLAYLIST_ENTRIES_PAGE_SIZE,
      (token, page) => this.api.listPlaylistEntries(token, playlistId, page),
    );
  }

  async importSavedTracks(workspaceId: string): Promise<SpotifyImportResultDto> {
    return this.importFrom(
      workspaceId,
      SAVED_TRACKS_REFERENCE,
      SAVED_ENTRIES_PAGE_SIZE,
      (token, page) => this.api.listSavedEntries(token, page),
    );
  }

  /**
   * Runs one import to completion.
   *
   * Reads everything before writing anything. A playlist that cannot be read
   * — not connected, not found, rate limited halfway — then fails before a
   * run is recorded or a track is touched, instead of leaving half of it
   * imported under a run marked failed.
   *
   * Synchronous from the caller's side, as the Serato import is, and for the
   * reason given there: plan §17 puts long imports behind a queue that does
   * not exist yet.
   */
  private async importFrom(
    workspaceId: string,
    reference: string,
    pageSize: number,
    read: (accessToken: string, page: PageRequest) => Promise<SpotifyPage<SpotifyEntry>>,
  ): Promise<SpotifyImportResultDto> {
    const entries = await this.readAll(workspaceId, pageSize, read);
    const run = await this.repository.startRun(workspaceId, reference);

    try {
      const tally = await this.applyEntries(workspaceId, entries);
      const finished = await this.repository.finishRun(workspaceId, run.id, {
        tracksSeen: entries.length,
        tracksCreated: tally.created,
        tracksUpdated: tally.updated,
        // Every track this import handles is a streaming one.
        streamingSeen: tally.created + tally.updated + tally.unchanged,
      });

      return {
        run: toRunDto(finished ?? run),
        unchanged: tally.unchanged,
        skipped: tally.skipped,
        unavailable: tally.unavailable,
      };
    } catch (error) {
      // A fixed message: this is stored and shown, and a database error can
      // quote the values it choked on.
      await this.repository.failRun(workspaceId, run.id, "The import could not be saved");
      throw error;
    }
  }

  private async readAll(
    workspaceId: string,
    pageSize: number,
    read: (accessToken: string, page: PageRequest) => Promise<SpotifyPage<SpotifyEntry>>,
  ): Promise<SpotifyEntry[]> {
    const entries: SpotifyEntry[] = [];
    let offset = 0;

    for (let pages = 0; pages < MAX_PAGES; pages += 1) {
      // A token per page, not one for the run: a long import can outlive the
      // hour an access token is good for.
      const page = await this.connection.withAccessToken(workspaceId, (token) =>
        read(token, { offset, limit: pageSize }),
      );
      entries.push(...page.items);

      if (page.nextOffset === null) return entries;
      offset = page.nextOffset;
    }

    throw new SpotifyUpstreamError("Spotify kept returning pages past any plausible end");
  }

  /**
   * Applies what was read to the library.
   *
   * Separate from the reading so it can be driven with entries from anywhere,
   * which is how the tests reach every branch without a paging fake.
   */
  async applyEntries(workspaceId: string, entries: readonly SpotifyEntry[]): Promise<Tally> {
    const tally: Tally = { created: 0, updated: 0, unchanged: 0, skipped: 0, unavailable: 0 };

    // One entry per Spotify id: a playlist can list a track twice, and the
    // library holds a track once.
    const incoming = new Map<string, SpotifyTrack>();
    for (const entry of entries) {
      if (entry.kind === "unavailable") tally.unavailable += 1;
      else if (entry.kind !== "track") tally.skipped += 1;
      else if (incoming.has(entry.track.id)) tally.skipped += 1;
      else incoming.set(entry.track.id, entry.track);
    }

    const existing = new Map<string, SpotifyTrackRow>();
    for (const row of await this.repository.findBySpotifyIds(workspaceId, [...incoming.keys()])) {
      existing.set(row.sourceExternalId, row);
    }

    const syncedAt = this.now();
    const toCreate: NewSpotifyTrack[] = [];
    const untouched: string[] = [];

    for (const track of incoming.values()) {
      const row = existing.get(track.id);

      if (row === undefined) {
        toCreate.push({
          externalId: track.id,
          title: track.title,
          artist: track.artist,
          album: track.album,
          durationSeconds: track.durationSeconds,
          metadataHash: metadataHash(track),
        });
        continue;
      }

      // Deleted from the library by the user. An import that brought it back
      // would make deleting a track something a playlist could undo.
      if (row.deletedAt !== null) {
        tally.skipped += 1;
        continue;
      }

      const patch = planUpdate(row, track);
      if (patch === null) {
        untouched.push(row.id);
        tally.unchanged += 1;
      } else {
        await this.repository.updateTrack(workspaceId, row.id, patch, syncedAt);
        tally.updated += 1;
      }
    }

    tally.created = await this.repository.createTracks(workspaceId, toCreate, syncedAt);
    // Rows another import inserted between the lookup and the insert. They
    // are in the library, just not by this run's hand.
    tally.unchanged += toCreate.length - tally.created;

    await this.repository.markSynced(workspaceId, untouched, syncedAt);

    return tally;
  }
}

function toRunDto(run: ImportRun): ImportRunDto {
  return {
    id: run.id,
    workspaceId: run.workspaceId,
    source: run.source,
    root: run.root,
    status: run.status,
    tracksSeen: run.tracksSeen,
    tracksCreated: run.tracksCreated,
    tracksUpdated: run.tracksUpdated,
    filesMissing: run.filesMissing,
    streamingSeen: run.streamingSeen,
    error: run.error,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
  };
}
