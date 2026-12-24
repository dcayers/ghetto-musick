import type {
  AudioAnalysis,
  AudioAnalysisStatus,
  BeatGridMarker,
  Marker,
  Track,
} from "@flowgraph/db";
import type {
  TrackAnalysisDto,
  TrackAnalysisStatus,
  TrackDto,
  TrackSource,
} from "@flowgraph/contracts";
import { toCamelot } from "@flowgraph/domain";

/**
 * The one place a `Track` row becomes a `TrackDto`.
 *
 * There were three copies of this — one per service — and adding a field meant
 * finding all of them. The next field added to the schema is one edit here.
 */

/**
 * A track with enough of its file relation to answer "is the audio there".
 *
 * `localFile` is optional rather than required so a caller that has not
 * included the relation still typechecks; it is treated as "not included" and
 * the source falls back to what the track row alone can say.
 */
export type TrackWithFile = Track & {
  localFile?: { missing: boolean } | null;
};

/**
 * Where a track's audio lives.
 *
 * Null is a real answer: a track typed in by hand has neither a file nor a
 * provider, and calling that "streaming" would assert a service it never came
 * from. The inspector renders null as "No file record".
 */
export function trackSource(track: TrackWithFile): TrackSource | null {
  if (track.localFile != null) return track.localFile.missing ? "missing" : "local";
  // No file, but a provider id — a Serato streaming entry (ADR-0010).
  if (track.sourceProvider !== null) return "streaming";
  return null;
}

/**
 * A track's tempo: the one set by hand, or else what an import last said.
 *
 * The rule is here once, for everything that reads a tempo: the DTO, the
 * transition scorer and a published set. ADR-0019.
 */
export function tempoOf(track: Pick<Track, "importedBpm" | "bpmByHand">): number | null {
  const bpm = track.bpmByHand ?? track.importedBpm;
  return bpm === null ? null : Number(bpm);
}

/**
 * A track's key, by the same rule. As stored, which for a row imported before
 * the import converted keys is what Serato wrote.
 */
export function keyOf(
  track: Pick<Track, "importedKeySignature" | "keySignatureByHand">,
): string | null {
  return track.keySignatureByHand ?? track.importedKeySignature;
}

/**
 * Prisma `Decimal` does not survive JSON serialization as a number, so each is
 * widened on the way out.
 */
export function toTrackDto(track: TrackWithFile): TrackDto {
  return {
    id: track.id,
    workspaceId: track.workspaceId,
    title: track.title,
    artist: track.artist,
    bpm: tempoOf(track),
    // A Camelot code or null, whatever the row holds. Rows imported before
    // the import converted keys still hold what Serato wrote ("Em"), and every
    // client sorts, filters and labels this field as a Camelot code.
    keySignature: toCamelot(keyOf(track)),
    setByHand: {
      bpm: track.bpmByHand !== null,
      keySignature: track.keySignatureByHand !== null,
    },
    firstBeatSeconds: track.firstBeatSeconds === null ? null : Number(track.firstBeatSeconds),
    timeSignature: track.timeSignature,
    album: track.album,
    genre: track.genre,
    durationSeconds: track.durationSeconds,
    energy: track.energy,
    source: trackSource(track),
    // Only with an id: a provider name alone identifies nothing there.
    streamingProvider: track.sourceExternalId !== null ? track.sourceProvider : null,
    tags: track.tags,
    version: track.version,
    createdAt: track.createdAt.toISOString(),
    updatedAt: track.updatedAt.toISOString(),
  };
}

/** Include clause every read needs for `source` to be accurate. */
export const TRACK_FILE_INCLUDE = { localFile: { select: { missing: true } } } as const;

/* -------------------------------------------------------------- analysis -- */

/** What is stored about the inside of one track's audio file. */
export interface StoredTrackAnalysis {
  /** Null when the import has never looked inside a file for this track. */
  readonly analysis: (AudioAnalysis & { beatGridMarkers: BeatGridMarker[] }) | null;
  /** Serato's hot cues, in pad order. */
  readonly markers: readonly Marker[];
}

const ANALYSIS_STATUS: Readonly<Record<AudioAnalysisStatus, TrackAnalysisStatus>> = {
  ANALYSED: "analysed",
  NOT_ANALYSED: "not_analysed",
  UNSUPPORTED: "unsupported",
  UNREADABLE: "unreadable",
};

/**
 * Stored analysis to its wire shape.
 *
 * No row becomes `not_read`, with empty lists, rather than a 404: the track
 * exists, and "FlowGraph has not looked inside its file" is a thing the
 * inspector says about it.
 */
export function toTrackAnalysisDto(trackId: string, stored: StoredTrackAnalysis): TrackAnalysisDto {
  const { analysis, markers } = stored;

  return {
    trackId,
    status: analysis === null ? "not_read" : ANALYSIS_STATUS[analysis.status],
    // One producer today; the column exists so a second can sit beside it.
    source: analysis === null ? null : "serato",
    sourceVersion: analysis?.sourceVersion ?? null,
    readAt: analysis?.readAt.toISOString() ?? null,
    beatGrid: (analysis?.beatGridMarkers ?? []).map((marker) => ({
      positionMs: marker.positionMs,
      bpm: marker.bpm,
      beatsUntilNext: marker.beatsUntilNext,
    })),
    cues: markers.map((marker) => ({
      id: marker.id,
      slot: marker.slot,
      positionMs: marker.positionMs,
      musicalPosition:
        marker.bar !== null && marker.beat !== null && marker.beatFraction !== null
          ? { bar: marker.bar, beat: marker.beat, fraction: marker.beatFraction }
          : null,
      name: marker.label,
      color: marker.color,
      source: "serato",
    })),
    unparsed: analysis?.unparsed ?? [],
  };
}
