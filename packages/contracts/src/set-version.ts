import { z } from "zod";
import { uuidSchema } from "./ids.js";
import { trackSourceSchema } from "./track.js";

/**
 * Published set snapshots — plan §8.5, §10.4, §10.5, §26.
 *
 * Publishing freezes a set: its running order, the metadata each track had,
 * the transition chosen between each adjacent pair, and the deterministic
 * validation of the whole, stamped with the algorithm version that produced
 * it. A version never changes afterwards — not through this API, and not in
 * the database, which refuses the write.
 *
 * Versions are addressed by their per-set `number` (1, 2, 3 …), which is what
 * a DJ calls them. The UUID is returned too, for anything that has to refer to
 * a snapshot from outside its set.
 */

/**
 * Publish options. Every field is optional, so `{}` publishes whatever the
 * set holds at that moment.
 */
export const publishSetSchema = z.object({
  /**
   * The set `version` the caller was looking at. When given and the set has
   * moved on since, the publish is refused with a 409 rather than freezing an
   * order the caller never saw.
   */
  expectedRevision: z.number().int().min(1).optional(),
});

export const setVersionNumberParamSchema = z.object({
  setId: uuidSchema,
  number: z.coerce.number().int().min(1),
});

// --- Validation (§10.5) ------------------------------------------------------

export const setValidationCodes = [
  "missing-file",
  "duplicate-track",
  "missing-transition",
  "tempo-jump",
  "key-clash",
] as const;

export const setValidationIssueSchema = z.object({
  code: z.enum(setValidationCodes),
  /** `error`: cannot be played as written. `warning`: playable, worth a look. */
  severity: z.enum(["error", "warning"]),
  /** Zero-based item position; for a pair issue, the outgoing item. */
  position: z.number().int().min(0),
  message: z.string(),
});

export const setValidationSchema = z.object({
  /** The validator's algorithm version. Results are only comparable within one. */
  algorithmVersion: z.number().int(),
  issues: z.array(setValidationIssueSchema),
});

// --- Snapshot content --------------------------------------------------------

/**
 * One track occurrence as published.
 *
 * The track's metadata is copied, not referenced: a later edit to the track
 * must not reach back into a set that was already played (PRODUCT.md). The
 * `trackId` is kept so the client can still find the live track if it exists.
 */
export const setVersionItemSchema = z.object({
  position: z.number().int().min(0),
  trackId: uuidSchema,
  notes: z.string().nullable(),
  title: z.string(),
  artist: z.string(),
  album: z.string().nullable(),
  genre: z.string().nullable(),
  bpm: z.number().nullable(),
  keySignature: z.string().nullable(),
  durationSeconds: z.number().int().nullable(),
  source: trackSourceSchema.nullable(),
});

/**
 * The transition chosen from item `fromPosition` into the next one.
 *
 * A pair with no transition has no entry — the gap is part of what was
 * published, and validation reports it.
 */
export const setVersionTransitionSchema = z.object({
  fromPosition: z.number().int().min(0),
  transitionId: uuidSchema,
  technique: z.string(),
  bars: z.number().int().nullable(),
  notes: z.string().nullable(),
  score: z.number().nullable(),
  scoreAlgorithm: z.number().int().nullable(),
});

export const setVersionSummarySchema = z.object({
  id: uuidSchema,
  setId: uuidSchema,
  number: z.number().int().min(1),
  /** The live set's version when it was published. */
  setRevision: z.number().int(),
  name: z.string(),
  targetBpm: z.number().nullable(),
  targetKey: z.string().nullable(),
  itemCount: z.number().int().min(0),
  errorCount: z.number().int().min(0),
  warningCount: z.number().int().min(0),
  /** SHA-256 of the snapshot content; equal hashes mean identical snapshots. */
  contentHash: z.string(),
  publishedAt: z.iso.datetime(),
});

export const setVersionListSchema = z.object({
  /** Newest first. */
  items: z.array(setVersionSummarySchema),
});

export const setVersionDetailSchema = z.object({
  version: setVersionSummarySchema,
  items: z.array(setVersionItemSchema),
  transitions: z.array(setVersionTransitionSchema),
  validation: setValidationSchema,
});

export type PublishSetInput = z.infer<typeof publishSetSchema>;
export type SetValidationIssueDto = z.infer<typeof setValidationIssueSchema>;
export type SetValidationDto = z.infer<typeof setValidationSchema>;
export type SetVersionItemDto = z.infer<typeof setVersionItemSchema>;
export type SetVersionTransitionDto = z.infer<typeof setVersionTransitionSchema>;
export type SetVersionSummary = z.infer<typeof setVersionSummarySchema>;
export type SetVersionDetail = z.infer<typeof setVersionDetailSchema>;
