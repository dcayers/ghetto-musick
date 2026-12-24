import type { ImportRun } from "@flowgraph/db";
import type { ImportRunDto, SeratoRootDto } from "@flowgraph/contracts";
import { musicalPositionAt, toCamelot } from "@flowgraph/domain";
import type { SeratoFileRead, SeratoTrackManifest } from "@flowgraph/serato";

import type { AudioAnalysisSource } from "./audio-analysis-source.js";
import {
  externalKey,
  streamingKey,
  type AnalysisUpsert,
  type ImportCounts,
  type ImportRepository,
  type LocalFileUpsert,
  type StreamingTrackIndex,
  type StreamingTrackRow,
  type TrackUpsert,
} from "./import.repository.js";
import {
  hashPath,
  resolveVolumePath,
  statFile,
  type SeratoSource,
} from "./serato-source.js";

/**
 * Serato import — plan §12.3 S1.
 *
 * Read-only: nothing here opens a Serato file for writing, and the parser it
 * depends on cannot (ADR-0010 enforces that structurally). The import reads a
 * library and writes to our own database.
 *
 * Idempotent, which §12.4 requires. A local entry matches on its canonical
 * path; a streaming entry matches on the provider id Serato stores in the
 * `pfil` slot, falling back to case-folded title and artist only where no
 * provider id contradicts it (`StreamingMatcher`, below). Re-running produces
 * updates rather than duplicates, and the run summary says which.
 *
 * A local file that is on the disk is also looked inside, for the beat grid
 * and cue points Serato keeps in the file itself (ADR-0010 §2). That is a
 * read like the rest: the file is opened for reading and nothing else.
 *
 * Plain class, plain interfaces, no framework types — ADR-0002 rule 3.
 */

/**
 * Volume roots a Serato path may be relative to.
 *
 * Serato stores paths relative to the volume the file is on and does not
 * record which volume that was, so resolution is a search. The boot volume
 * first, then mounted volumes — which is what makes an external-drive library
 * resolve rather than reporting every track missing.
 */
const DEFAULT_VOLUME_ROOTS = ["/"] as const;

export class ImportService {
  /**
   * `analysis` reads what Serato stored inside each local file. Without one
   * the import still runs and simply records no beat grids or cues — which is
   * what a caller that only has manifests, and no files, can do.
   */
  constructor(
    private readonly repository: ImportRepository,
    private readonly serato: SeratoSource,
    private readonly volumeRoots: readonly string[] = DEFAULT_VOLUME_ROOTS,
    private readonly analysis: AudioAnalysisSource | null = null,
  ) {}

  discoverRoots(): SeratoRootDto[] {
    return this.serato.discoverRoots().map((root) => ({
      root: root.root,
      readable: root.readable,
      crateCount: root.crateCount,
    }));
  }

  async listRuns(workspaceId: string, limit = 20): Promise<ImportRunDto[]> {
    return (await this.repository.listRuns(workspaceId, limit)).map(toRunDto);
  }

  /**
   * Runs one import to completion.
   *
   * Synchronous from the caller's perspective. Plan §17 puts long imports
   * behind a job queue, and a library large enough to need one will need that
   * — but there is no queue yet, and a fake job id returned by a request that
   * already did the work would be worse than an honest wait.
   */
  async importSerato(workspaceId: string, root: string | undefined): Promise<ImportRunDto> {
    const scan = this.serato.scan(root);
    const run = await this.repository.startRun(workspaceId, scan.root);

    try {
      const counts = await this.applyManifests(workspaceId, scan.tracks);
      const finished = await this.repository.finishRun(workspaceId, run.id, counts);
      return toRunDto(finished ?? run);
    } catch (error) {
      // The message is stored, so it must not carry a path (§12.2).
      await this.repository.failRun(workspaceId, run.id, redact(error));
      throw error;
    }
  }

  /**
   * Applies a manifest to the library.
   *
   * Separated from the scan on purpose: this is the half a desktop bridge
   * would drive by posting manifests over TLS, and it does not know or care
   * where they came from.
   */
  async applyManifests(
    workspaceId: string,
    manifests: readonly SeratoTrackManifest[],
  ): Promise<ImportCounts> {
    const byHash = await this.repository.localFilesByHash(workspaceId);
    const streamingRows = new StreamingMatcher(
      await this.repository.streamingTrackIndex(workspaceId),
      manifests,
    );

    let created = 0;
    let updated = 0;
    let missing = 0;
    let streaming = 0;

    // Guards against one library listing the same path twice: without it the
    // second occurrence would not find the row the first just wrote, and would
    // insert a duplicate that the unique index then rejects.
    const seenHashes = new Set<string>();
    const seenStreamingKeys = new Set<string>();

    for (const manifest of manifests) {
      const track = toTrackUpsert(manifest);

      if (manifest.filePath === null) {
        streaming += 1;

        // What makes two entries the same entry: the provider id, which is
        // exact and survives a retitle, or title and artist for an entry we
        // could not read one from.
        const identity =
          providerKey(manifest.streamingProvider, manifest.streamingId) ??
          streamingKey(manifest.title, manifest.artist);

        if (seenStreamingKeys.has(identity)) continue;
        seenStreamingKeys.add(identity);

        const existing = streamingRows.find(manifest);

        if (existing) {
          await this.repository.updateTrackWithFile(workspaceId, existing.id, track, null);
          updated += 1;
        } else {
          await this.repository.createTrackWithFile(workspaceId, track, null);
          created += 1;
        }
        continue;
      }

      const resolved = resolveVolumePath(manifest.filePath, this.volumeRoots);
      const facts = resolved.exists ? statFile(resolved.canonicalPath) : null;
      if (facts === null) missing += 1;

      const hash = hashPath(resolved.canonicalPath);
      if (seenHashes.has(hash)) continue;
      seenHashes.add(hash);

      const file: LocalFileUpsert = {
        seratoPath: manifest.filePath,
        canonicalPath: resolved.canonicalPath,
        canonicalPathHash: hash,
        fileType: manifest.fileType,
        sizeBytes: facts?.sizeBytes ?? null,
        fileModifiedAt: facts?.modifiedAt ?? null,
        missing: facts === null,
      };

      const existing = byHash.get(hash);
      let trackId: string;
      if (existing) {
        await this.repository.updateTrackWithFile(workspaceId, existing.trackId, track, file);
        trackId = existing.trackId;
        updated += 1;
      } else {
        trackId = (await this.repository.createTrackWithFile(workspaceId, track, file)).id;
        created += 1;
      }

      // Only a file that is there to open. One that is missing keeps whatever
      // an earlier import read from it: an unplugged drive is not a reason to
      // forget a track's cue points.
      if (facts !== null && this.analysis !== null) {
        const read = await this.analysis.read(resolved.canonicalPath);
        await this.repository.saveAnalysis(workspaceId, trackId, toAnalysisUpsert(read));
      }
    }

    return {
      tracksSeen: manifests.length,
      tracksCreated: created,
      tracksUpdated: updated,
      filesMissing: missing,
      streamingSeen: streaming,
    };
  }
}

/**
 * Finds the stored row for a streaming entry, if it has one.
 *
 * There are two ways to match, and they are not equals.
 *
 * **Exactly.** The entry and the row have the same identity: the same
 * provider id, or, for an entry with no id, a row with no id and the same
 * title and artist. A provider id survives a retitle, which is why an entry
 * that has one is looked up by it and by nothing else.
 *
 * **By a guess**, on title and artist, when exactly one of the two holds a
 * provider id. Both directions are worth having: an entry whose id could not
 * be read this time still finds its row, and a row first imported without an
 * id gains one when Serato supplies it.
 *
 * What never matches is an entry with one provider id and a row with
 * another. Those are two recordings that share a title, a radio edit and an
 * extended mix, and matching them wrote the newer one over the stored one,
 * provider id included.
 *
 * Within a run a row goes to one entry. Every exact match is settled before
 * any guess is made, so an entry that names a row keeps it wherever it sits
 * in the list, and a row one guess has taken is not offered to the next. An
 * entry left with no row is created: Serato lists it separately, so it is a
 * track of its own.
 *
 * The index is read once, before the run, and not refreshed. It does not
 * need to be. A row created during the run belongs to the entry that created
 * it, and no other entry in the run has that entry's identity.
 */
class StreamingMatcher {
  /** Rows that belong to an entry in this run, and so are closed to a guess. */
  private readonly spokenFor = new Set<string>();

  constructor(
    private readonly index: StreamingTrackIndex,
    manifests: readonly SeratoTrackManifest[],
  ) {
    for (const manifest of manifests) {
      if (manifest.filePath !== null) continue;
      const own = this.exact(manifest);
      if (own) this.spokenFor.add(own.id);
    }
  }

  /** Call once for each entry: a row found by a guess is taken. */
  find(manifest: SeratoTrackManifest): StreamingTrackRow | undefined {
    const own = this.exact(manifest);
    if (own) return own;

    const hasId = providerKey(manifest.streamingProvider, manifest.streamingId) !== null;
    const guess = this.sharingTitle(manifest).find(
      (row) =>
        (providerKey(row.sourceProvider, row.sourceExternalId) !== null) !== hasId &&
        !this.spokenFor.has(row.id),
    );
    if (guess) this.spokenFor.add(guess.id);
    return guess;
  }

  private exact(manifest: SeratoTrackManifest): StreamingTrackRow | undefined {
    const key = providerKey(manifest.streamingProvider, manifest.streamingId);
    return key !== null
      ? this.index.byExternalId.get(key)
      : this.sharingTitle(manifest).find(
          (row) => providerKey(row.sourceProvider, row.sourceExternalId) === null,
        );
  }

  private sharingTitle(manifest: SeratoTrackManifest): readonly StreamingTrackRow[] {
    return this.index.byTitleArtist.get(streamingKey(manifest.title, manifest.artist)) ?? [];
  }
}

/**
 * The key a provider id is matched on, or null where there is not a whole
 * one. Half an id, a provider with no id or the reverse, names nothing.
 */
function providerKey(provider: string | null, externalId: string | null): string | null {
  return provider !== null && externalId !== null ? externalKey(provider, externalId) : null;
}

function toTrackUpsert(manifest: SeratoTrackManifest): TrackUpsert {
  return {
    title: manifest.title,
    artist: manifest.artist,
    importedBpm: manifest.bpm,
    // Serato hands the key over as it is written in the tag: a Camelot code
    // for one track, "Em" for the next. The column holds Camelot codes, so it
    // is converted here, where it comes in. A key that cannot be read is
    // null: on a new row that is "unknown", and on an existing row the update
    // leaves the stored key alone.
    importedKeySignature: toCamelot(manifest.key),
    album: manifest.album,
    genre: manifest.genre,
    durationSeconds: manifest.durationSeconds,
    // Only meaningful for a streaming entry; a local file's identity is its
    // path, and writing a provider id there would claim a link that is not
    // recorded anywhere.
    sourceProvider: manifest.streamingProvider,
    sourceExternalId: manifest.streamingId,
  };
}

/**
 * What was found inside a file, as the rows to store.
 *
 * Every status is a row, and none is an error: a file Serato has not analysed
 * is recorded as exactly that. Only `analysed` carries a grid and cues.
 *
 * A cue's bar and beat are worked out here, against the grid read from the
 * same file in the same pass, so the two are never from different reads.
 */
export function toAnalysisUpsert(read: SeratoFileRead): AnalysisUpsert {
  const empty = { source: "serato", sourceVersion: null, unparsed: [], beatGrid: [], cues: [] };

  switch (read.status) {
    case "unsupported":
      return { ...empty, status: "UNSUPPORTED", container: null };
    case "unreadable":
      return { ...empty, status: "UNREADABLE", container: null };
    case "not_analysed":
      return { ...empty, status: "NOT_ANALYSED", container: read.container };
    case "analysed": {
      const { analysis } = read;
      return {
        source: "serato",
        status: "ANALYSED",
        container: read.container,
        sourceVersion: analysis.analysisVersion,
        unparsed: analysis.unparsed,
        beatGrid: analysis.beatGrid.map((marker) => ({
          positionMs: marker.positionMs,
          bpm: marker.bpm,
          beatsUntilNext: marker.beatsUntilNext,
        })),
        cues: analysis.cues.map((cue) => {
          const position = musicalPositionAt(analysis.beatGrid, cue.positionMs);
          return {
            slot: cue.index,
            positionMs: cue.positionMs,
            bar: position?.bar ?? null,
            beat: position?.beat ?? null,
            beatFraction: position?.fraction ?? null,
            label: cue.name,
            color: cue.color,
          };
        }),
      };
    }
  }
}

/**
 * An error message safe to store.
 *
 * §12.2 keeps usernames, absolute paths, and tokens out of anything that may
 * be read back later, and a failed run's message is read back in the UI.
 */
function redact(error: unknown): string {
  const message = error instanceof Error ? error.message : "Import failed";
  return message.replace(/\/[^\s]*/g, "[path]").slice(0, 500);
}

/**
 * An import run as the API returns it.
 *
 * Exported because a run is one table for every source: the Spotify import
 * (ADR-0013) records its runs there and returns them in this shape too.
 */
export function toRunDto(run: ImportRun): ImportRunDto {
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
