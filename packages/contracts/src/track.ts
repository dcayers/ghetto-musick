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

export type CreateTrackInput = z.infer<typeof createTrackSchema>;
export type TrackPage = z.infer<typeof trackPageSchema>;
export type UpdateTrackInput = z.infer<typeof updateTrackSchema>;
export type ListTracksQuery = z.infer<typeof listTracksQuerySchema>;
export type TrackDto = z.infer<typeof trackSchema>;
