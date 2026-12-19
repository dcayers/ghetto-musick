import { z } from "zod";
import { uuidSchema } from "./ids.js";

/**
 * Serato crate export — plan §8.7, §12.3 S2, ADR-0010.
 *
 * Two calls, because §26 forbids a Serato write without a current preview:
 *
 *  1. `POST /v1/exports/serato-crate/preview` writes nothing. It says which
 *     tracks will go in, which will not and why, where the crate will land,
 *     and whether that name is already taken. It returns a `previewToken`.
 *  2. `POST /v1/exports/serato-crate` writes, but only if the plan it
 *     recomputes still hashes to that token. A set reordered, a track
 *     re-imported to a new path, or a different name in between all change the
 *     token, and the write is refused rather than producing a crate nobody
 *     looked at.
 *
 * Only sets are exportable — either the live set or one of its published
 * versions (`versionNumber`). A published version is what a DJ takes into the
 * booth: its running order is frozen (plan §10.4), so the crate matches a plan
 * that cannot change under them. The order and titles come from the snapshot;
 * the file each track points at is looked up when the crate is planned,
 * because where a file lives is a fact about this machine, not about the plan.
 *
 * A canvas selection was considered and left out: it lives in the client, has
 * no version on the server, and so has nothing a preview token could prove was
 * still current.
 */

/**
 * What becomes of one set item in the crate.
 *
 *  - `included`  — goes in, and the file is where Serato recorded it.
 *  - `missing`   — goes in, but nothing is at that path now. Serato shows it
 *                  as missing until the drive is connected; leaving it out
 *                  would silently shorten the set.
 *  - `streaming` — left out. No local file, and how a crate references a
 *                  streaming entry has not been verified (ADR-0010).
 *  - `no-file`   — left out. The track was never linked to a file.
 *  - `repeat`    — left out. Already in the crate from an earlier position;
 *                  a crate lists a track once.
 */
export const crateEntryStatuses = [
  "included",
  "missing",
  "streaming",
  "no-file",
  "repeat",
] as const;
export const crateEntryStatusSchema = z.enum(crateEntryStatuses);

const crateNameSchema = z.string().trim().min(1).max(200);

/**
 * A published version of the set, by its per-set number (`v3` is 3). Omitted
 * for the live set.
 */
const versionNumberSchema = z.number().int().min(1);

export const crateExportPreviewRequestSchema = z.object({
  setId: uuidSchema,
  /** Export this published version instead of the live set. */
  versionNumber: versionNumberSchema.optional(),
  /**
   * Defaults to the set's name, or for a version to its published name and
   * number (`Friday Peak v3`). Cleaned for use as a filename; see `nameAdjusted`.
   */
  name: crateNameSchema.optional(),
  /** A `_Serato_` directory this machine already knows about. Defaults to the first readable one. */
  root: z.string().trim().min(1).max(4096).optional(),
});

export const crateExportEntrySchema = z.object({
  /** 1-based position in the set. */
  position: z.number().int().positive(),
  trackId: uuidSchema,
  title: z.string(),
  artist: z.string(),
  status: crateEntryStatusSchema,
  /** The path the crate will reference, or null for an entry left out. */
  seratoPath: z.string().nullable(),
});

export const crateExportPreviewSchema = z.object({
  setId: uuidSchema,
  /** The published version previewed, or null for the live set. */
  versionNumber: versionNumberSchema.nullable(),
  /** The `_Serato_` directory the crate will be written into. */
  root: z.string(),
  /** The name the crate will have in Serato, after cleaning. */
  crateName: z.string(),
  fileName: z.string(),
  /** True when the requested name had to change to be a safe filename. */
  nameAdjusted: z.boolean(),
  /** True when a crate of this name already exists. Export is refused until it is renamed. */
  nameTaken: z.boolean(),
  entries: z.array(crateExportEntrySchema),
  /** Entries that will be written, including `missing` ones. */
  includedCount: z.number().int(),
  missingCount: z.number().int(),
  skippedCount: z.number().int(),
  /** Pass to the export call unchanged; it proves the preview is still current. */
  previewToken: z.string(),
});

export const crateExportRequestSchema = z.object({
  setId: uuidSchema,
  /** As previewed. The token covers it, so a preview of one cannot write the other. */
  versionNumber: versionNumberSchema.optional(),
  /** The cleaned `crateName` from the preview — not the raw input. */
  name: crateNameSchema,
  root: z.string().trim().min(1).max(4096).optional(),
  previewToken: z.string().min(1).max(128),
});

export const crateExportResultSchema = z.object({
  /** The published version written, or null for the live set. */
  versionNumber: versionNumberSchema.nullable(),
  root: z.string(),
  crateName: z.string(),
  fileName: z.string(),
  /** Tracks in the crate as read back from disk after writing. */
  trackCount: z.number().int(),
  bytesWritten: z.number().int(),
  /**
   * Always true on success: the file was read back and parsed by the same
   * reader the import uses, and matched what was asked for. A crate that does
   * not verify is removed and the call fails instead.
   */
  verified: z.boolean(),
  writtenAt: z.iso.datetime(),
});

export type CrateEntryStatus = z.infer<typeof crateEntryStatusSchema>;
export type CrateExportPreviewRequest = z.infer<typeof crateExportPreviewRequestSchema>;
export type CrateExportEntry = z.infer<typeof crateExportEntrySchema>;
export type CrateExportPreview = z.infer<typeof crateExportPreviewSchema>;
export type CrateExportRequest = z.infer<typeof crateExportRequestSchema>;
export type CrateExportResult = z.infer<typeof crateExportResultSchema>;
