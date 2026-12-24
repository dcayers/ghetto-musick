import { z } from "zod";
import { uuidSchema } from "./ids.js";
import {
  echoEffectParamsSchema,
  eqEffectParamsSchema,
  filterEffectParamsSchema,
  gainEffectParamsSchema,
  reverbEffectParamsSchema,
} from "./set-effect.js";
import { trackSourceSchema } from "./track.js";

/**
 * Published set snapshots — plan §8.5, §10.4, §10.5, §26.
 *
 * Publishing freezes a set: its running order, the metadata each track had,
 * where each came in and went out, the transition chosen between each adjacent
 * pair, the effects laid over each track, and the deterministic validation of
 * the whole, stamped with the algorithm version that produced it. A version
 * never changes afterwards — not through this API, and not in the database,
 * which refuses the write.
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

/**
 * The highest number a version can have: the column is a 32-bit integer. The
 * database refuses to compare it with anything larger, so without this bound an
 * impossible version is a server error and not a bad request, as version 0 is.
 */
export const MAX_SET_VERSION_NUMBER = 2_147_483_647;

export const setVersionNumberParamSchema = z.object({
  setId: uuidSchema,
  number: z.coerce.number().int().min(1).max(MAX_SET_VERSION_NUMBER),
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
  /**
   * Where it came in and went out, as on the live item (ADR-0018). Null on a
   * version published before items could be trimmed, whose tracks played whole.
   */
  inSeconds: z.number().nullable(),
  outSeconds: z.number().nullable(),
  title: z.string(),
  artist: z.string(),
  album: z.string().nullable(),
  genre: z.string().nullable(),
  bpm: z.number().nullable(),
  keySignature: z.string().nullable(),
  /** The whole track's length, however much of it the item played. */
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

const versionEffectFields = z.object({
  /** The item it sits on: that item's `position` in this version. */
  itemPosition: z.number().int().min(0),
  /** Seconds from the start of the track's audio, not of the set. */
  startSeconds: z.number(),
  durationSeconds: z.number(),
});

/**
 * One effect clip as published — ADR-0015.
 *
 * Tied to a position and not to the live effect or its item: both can be gone
 * the day after the gig, and a version must not point at what they became.
 */
export const setVersionEffectSchema = z.discriminatedUnion("kind", [
  versionEffectFields.extend({ kind: z.literal("filter"), params: filterEffectParamsSchema }),
  versionEffectFields.extend({ kind: z.literal("echo"), params: echoEffectParamsSchema }),
  versionEffectFields.extend({ kind: z.literal("reverb"), params: reverbEffectParamsSchema }),
  versionEffectFields.extend({ kind: z.literal("eq"), params: eqEffectParamsSchema }),
  versionEffectFields.extend({ kind: z.literal("gain"), params: gainEffectParamsSchema }),
]);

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
  /**
   * Null when the version was published before effects were recorded. That is
   * not zero: its set may have had some, and nothing kept them.
   */
  effectCount: z.number().int().min(0).nullable(),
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
  /**
   * In running order, and by start within a track. Null when the version was
   * published before effects were recorded, as `effectCount` is.
   */
  effects: z.array(setVersionEffectSchema).nullable(),
  validation: setValidationSchema,
});

export type PublishSetInput = z.infer<typeof publishSetSchema>;
export type SetValidationIssueDto = z.infer<typeof setValidationIssueSchema>;
export type SetValidationDto = z.infer<typeof setValidationSchema>;
export type SetVersionItemDto = z.infer<typeof setVersionItemSchema>;
export type SetVersionTransitionDto = z.infer<typeof setVersionTransitionSchema>;
export type SetVersionEffectDto = z.infer<typeof setVersionEffectSchema>;
export type SetVersionSummary = z.infer<typeof setVersionSummarySchema>;
export type SetVersionDetail = z.infer<typeof setVersionDetailSchema>;
