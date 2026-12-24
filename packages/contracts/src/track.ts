import { z } from "zod";
import { uuidSchema } from "./ids.js";

/**
 * Track contracts.
 *
 * These schemas are the single source of truth for validation, OpenAPI
 * generation, and TypeScript inference. They live here rather than inline in
 * Rikta decorators so they survive a framework swap — ADR-0002 rule 4.
 *
 * Verified safe against the dual-Zod situation: @riktajs/core bundles its own
 * zod, but validates via `.safeParse()` rather than `instanceof`, so schemas
 * built here work correctly when passed to `@Body(schema)`.
 */

/** Musical key in Camelot notation, e.g. "8A", "12B". */
export const camelotKeySchema = z
  .string()
  .regex(/^(?:[1-9]|1[0-2])[AB]$/, "Expected Camelot notation, e.g. 8A or 12B");

/** Time signature as "beats/unit", e.g. "4/4", "6/8". */
export const timeSignatureSchema = z
  .string()
  .regex(/^\d{1,2}\/\d{1,2}$/, "Expected a time signature, e.g. 4/4");

/**
 * BPM is bounded rather than merely positive. Values outside this range are
 * almost always a parse error (half/double-time detection failures, or a
 * duration field misread as tempo) and should be rejected at the boundary.
 */
export const bpmSchema = z.number().positive().min(20).max(300);

export const createTrackSchema = z.object({
  title: z.string().trim().min(1).max(500),
  artist: z.string().trim().min(1).max(500),
  bpm: bpmSchema.optional(),
  keySignature: camelotKeySchema.optional(),
  timeSignature: timeSignatureSchema.optional(),
  tags: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
});

/**
 * The DJ's energy rating: a whole step from 1 (lowest) to 5 (peak).
 *
 * Five steps because every energy mark in the product is five dots, and a
 * rating the marks cannot draw is a rating nobody can read back. A person
 * sets it; nothing measures it.
 */
export const TRACK_ENERGY_MIN = 1;
export const TRACK_ENERGY_MAX = 5;
export const trackEnergySchema = z.number().int().min(TRACK_ENERGY_MIN).max(TRACK_ENERGY_MAX);

/**
 * What a PATCH may change: the energy rating, and nothing else yet.
 *
 * Title, artist, tempo, key and length come from Serato, and a re-import
 * overwrites them (plan §4.3). An edit to one of those here would be undone
 * by the next import without a word, so they stay read-only until there is a
 * rule for which side wins. Energy has no Serato source — the user is its
 * only writer — so it is the one field that is safe to edit today.
 *
 * `energy` is required rather than optional, which is what makes an empty or
 * misspelled PATCH a 400 instead of a 200 that changed nothing. An explicit
 * `null` clears the rating.
 */
export const updateTrackSchema = z.object({
  energy: trackEnergySchema.nullable(),
});

export const trackIdParamSchema = z.object({
  trackId: uuidSchema,
});

export const listTracksQuerySchema = z.object({
  query: z.string().trim().min(1).max(200).optional(),
  bpmMin: z.coerce.number().positive().optional(),
  bpmMax: z.coerce.number().positive().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/**
 * Whether the track's audio is reachable — plan §4.3, ADR-0010.
 *
 * `streaming` is a first-class state, not a degraded one: most entries in a
 * real Serato library are streaming, and they still carry tempo, key, and
 * length. `missing` is the one that wants attention — a file was recorded and
 * is no longer there.
 */
export const trackSources = ["local", "streaming", "missing"] as const;
export const trackSourceSchema = z.enum(trackSources);
export type TrackSource = (typeof trackSources)[number];

export const trackSchema = z.object({
  id: uuidSchema,
  workspaceId: uuidSchema,
  title: z.string(),
  artist: z.string(),
  bpm: z.number().nullable(),
  keySignature: z.string().nullable(),
  timeSignature: z.string().nullable(),
  album: z.string().nullable(),
  genre: z.string().nullable(),
  durationSeconds: z.number().int().nullable(),
  /** The DJ's own rating, 1–5, or null while the track is unrated. */
  energy: trackEnergySchema.nullable(),
  source: trackSourceSchema.nullable(),
  /**
   * The streaming service that has this track, when the library knows its id
   * there: "spotify" for a Spotify import, or whatever Serato recorded for a
   * streaming entry. Null for a track known only as a file or typed in by
   * hand.
   *
   * Separate from `source`, which says where the audio is. A track can have a
   * local file and a streaming identity at once.
   */
  streamingProvider: z.string().nullable(),
  tags: z.array(z.string()),
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const trackPageSchema = z.object({
  items: z.array(trackSchema),
  /** Opaque cursor for the next page, or null when exhausted. */
  nextCursor: z.string().nullable(),
});

/* ------------------------------------------------- analysis and markers -- */

/**
 * What looking inside a track's audio file found — ADR-0010 §2.
 *
 * Five answers, because each asks something different of the person reading
 * it, and only one of them is a fault:
 *
 *  - `analysed` — the file carries an analysis. It may still have no beat
 *    grid or no cues; those are the two lists below.
 *  - `not_analysed` — the file was read and Serato has never written to it.
 *    Open it in Serato.
 *  - `unsupported` — the file is in a container FlowGraph does not read these
 *    from yet (anything but MP3 and AIFF).
 *  - `unreadable` — the file is there and could not be read as what its name
 *    says it is.
 *  - `not_read` — FlowGraph has never looked: a streaming track, which has no
 *    file; a track whose file was not on the computer at import; or one
 *    imported before this was read. Run the import again.
 */
export const trackAnalysisStatuses = [
  "analysed",
  "not_analysed",
  "unsupported",
  "unreadable",
  "not_read",
] as const;
export const trackAnalysisStatusSchema = z.enum(trackAnalysisStatuses);
export type TrackAnalysisStatus = (typeof trackAnalysisStatuses)[number];

/**
 * Who produced an analysis or a marker. Serato is the only one: FlowGraph
 * runs no analyser of its own yet.
 */
export const analysisSources = ["serato"] as const;
export const analysisSourceSchema = z.enum(analysisSources);
export type AnalysisSource = (typeof analysisSources)[number];

/**
 * One anchor of a beat grid.
 *
 * A grid is anchors, not beats. A track at a steady tempo has one — its first
 * downbeat and its tempo — and a track whose tempo moves has one per section.
 * Beat `n` of a section is at `positionMs + n * 60000 / bpm`.
 */
export const beatGridMarkerSchema = z.object({
  /** Milliseconds from the start of the audio. Fractional. */
  positionMs: z.number(),
  /**
   * Tempo from this marker to the next, or to the end of the track. Not
   * rounded — it is multiplied, and two decimal places would drift.
   */
  bpm: z.number().positive(),
  /** Whole beats to the next marker. Null on the last one. */
  beatsUntilNext: z.number().int().positive().nullable(),
});

/**
 * A position on the track's beat grid, at four beats to the bar.
 *
 * `bar` counts from 1 at the grid's first marker, so a position ahead of it is
 * in bar 0 or below. `beat` is 1 to 4. `fraction` is how far past that beat,
 * as a fraction of a beat: 0 up to, not including, 1.
 */
export const musicalPositionSchema = z.object({
  bar: z.number().int(),
  beat: z.number().int().min(1),
  fraction: z.number().min(0).lt(1),
});

/** A hot cue: a point in the track the DJ marked. */
export const trackCueSchema = z.object({
  id: uuidSchema,
  /** The pad the cue is on, from 0. Serato DJ Pro shows eight. */
  slot: z.number().int().min(0),
  /** Milliseconds from the start of the audio. */
  positionMs: z.number().int().min(0),
  /** Where that is on the beat grid; null when the track has no grid. */
  musicalPosition: musicalPositionSchema.nullable(),
  /** What the DJ called it, or null when they did not. */
  name: z.string().nullable(),
  /** `#rrggbb`, as stored in the file. */
  color: z.string().regex(/^#[0-9a-f]{6}$/).nullable(),
  source: analysisSourceSchema,
});

export const trackAnalysisSchema = z.object({
  trackId: uuidSchema,
  status: trackAnalysisStatusSchema,
  /** Null only when `status` is `not_read`. */
  source: analysisSourceSchema.nullable(),
  /** The producer's own version — Serato's analysis version, "2.1" — when the file states one. */
  sourceVersion: z.string().nullable(),
  /** When FlowGraph last looked inside the file. Null when it never has. */
  readAt: z.iso.datetime().nullable(),
  /** In track order. Empty when the file has no grid, or none that could be read. */
  beatGrid: z.array(beatGridMarkerSchema),
  /** In pad order. */
  cues: z.array(trackCueSchema),
  /**
   * What was in the file and not understood, by name: a tag that did not
   * parse ("Serato BeatGrid"), or an entry inside one
   * ("Serato Markers2/FLIP"). An empty grid with "Serato BeatGrid" here is a
   * grid that could not be read, not a track without one.
   */
  unparsed: z.array(z.string()),
});

export type CreateTrackInput = z.infer<typeof createTrackSchema>;
export type TrackPage = z.infer<typeof trackPageSchema>;
export type UpdateTrackInput = z.infer<typeof updateTrackSchema>;
export type ListTracksQuery = z.infer<typeof listTracksQuerySchema>;
export type TrackDto = z.infer<typeof trackSchema>;
export type BeatGridMarkerDto = z.infer<typeof beatGridMarkerSchema>;
export type MusicalPositionDto = z.infer<typeof musicalPositionSchema>;
export type TrackCueDto = z.infer<typeof trackCueSchema>;
export type TrackAnalysisDto = z.infer<typeof trackAnalysisSchema>;
