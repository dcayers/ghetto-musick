import { z } from "zod";
import { uuidSchema } from "./ids.js";
import { MAX_EFFECT_SECONDS, MIN_EFFECT_DURATION_SECONDS } from "./set-effect.js";
import { storedTextSchema } from "./text.js";
import { trackSchema } from "./track.js";

/**
 * Set contracts — plan §8.5, §10.4.
 *
 * A set is an ordered path through the library: the running order a DJ plans,
 * as distinct from the graph, which is the space of possible routes. Items
 * reference tracks directly rather than graph nodes, so a track can be planned
 * into a set without being placed on any canvas.
 *
 * Ordering is carried by opaque rank strings (§7.4), and clients never send
 * one. A client sends "put item X at position 3" and the server computes the
 * rank, because the rank algorithm is a server concern and two clients that
 * disagreed about it would corrupt the order.
 *
 * Branches and `SetItemTransition` from §8.5 are absent here: branches are
 * deferred (decision 11), and adjacent transitions are resolved by the client
 * against the transitions it already holds, which is why there is no endpoint
 * for them. Publishing — which does freeze that choice — is in
 * `set-version.ts`.
 */

// --- Sets -------------------------------------------------------------------

export const setIdParamSchema = z.object({ setId: uuidSchema });

export const setItemIdParamSchema = z.object({
  setId: uuidSchema,
  itemId: uuidSchema,
});

/**
 * Target tempo and key are optional and free-form-ish on purpose.
 *
 * They are the set's *plan*, not a measurement of its contents (§10.4), so
 * they may be set before any track is added and may disagree with the tracks
 * actually in the set. The key is validated as a Camelot position because the
 * whole UI renders it as one.
 */
const camelotKeySchema = z
  .string()
  .trim()
  .regex(/^(1[0-2]|[1-9])[AB]$/, "Expected a Camelot key such as 8A or 12B");

export const createSetSchema = z.object({
  name: storedTextSchema.min(1).max(200),
  targetBpm: z.number().positive().max(400).nullish(),
  targetKey: camelotKeySchema.nullish(),
});

export const updateSetSchema = z
  .object({
    name: storedTextSchema.min(1).max(200).optional(),
    targetBpm: z.number().positive().max(400).nullish(),
    targetKey: camelotKeySchema.nullish(),
  })
  // An empty PATCH is almost always a client bug — it bumps `updatedAt` and
  // the version while changing nothing, which then invalidates someone else's
  // concurrency token for no reason.
  .refine((value) => Object.keys(value).length > 0, {
    message: "Provide at least one field to update",
  });

export const setSchema = z.object({
  id: uuidSchema,
  workspaceId: uuidSchema,
  name: z.string(),
  targetBpm: z.number().nullable(),
  targetKey: z.string().nullable(),
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

/**
 * A set as the switcher lists it: the set plus how many tracks it holds.
 *
 * The count is what tells two sets apart at a glance when their names do not —
 * "Warehouse" with 3 tracks is a sketch, with 31 it is the gig. It is counted
 * by the database in the same query rather than by the client loading every
 * set's items to find out.
 */
export const setSummarySchema = setSchema.extend({
  itemCount: z.number().int().nonnegative(),
});

export const setSummaryListSchema = z.object({
  items: z.array(setSummarySchema),
});

// --- Trim -------------------------------------------------------------------

/**
 * Where one occurrence of a track comes in and goes out — ADR-0018.
 *
 * In the track's own time, seconds from the start of its audio, as an effect's
 * times are. Null leaves that end where the audio has it, so an item with both
 * null plays whole.
 */
export interface SetItemTrim {
  readonly inSeconds: number | null;
  readonly outSeconds: number | null;
}

/** A time as it is stored: to the millisecond. */
export function toStoredSeconds(seconds: number): number {
  return Math.round(seconds * 1000) / 1000;
}

/**
 * Whether the points leave anything to play: at least the shortest stretch an
 * effect may cover, which is the shortest that can be stored. A point that is
 * null, or that a request left out, is that end of the audio.
 *
 * Counted in whole milliseconds. In seconds, 1.001 less 1 comes out a hair
 * under a millisecond, and two points a hair apart are one point once stored.
 */
export function trimLeavesAudio(trim: {
  readonly inSeconds?: number | null | undefined;
  readonly outSeconds?: number | null | undefined;
}): boolean {
  if (trim.outSeconds == null) return true;
  const played = Math.round(trim.outSeconds * 1000) - Math.round((trim.inSeconds ?? 0) * 1000);
  return played >= MIN_EFFECT_DURATION_SECONDS * 1000;
}

export const TRIM_ORDER_MESSAGE = "The out point must come after the in point";

const trimOrder = { message: TRIM_ORDER_MESSAGE, path: ["outSeconds"] };

// The bounds an effect's times have, so that an effect can be laid over any part
// of a track that can be played. Not checked against the track's length, for the
// reason effects are not: the library's is a whole number of seconds, or missing.
const inSecondsSchema = z.number().min(0).max(MAX_EFFECT_SECONDS);
const outSecondsSchema = z.number().min(MIN_EFFECT_DURATION_SECONDS).max(MAX_EFFECT_SECONDS);

// --- Items ------------------------------------------------------------------

export const setItemSchema = z.object({
  id: uuidSchema,
  trackId: uuidSchema,
  /**
   * Opaque. Clients order by it but must never parse or generate it — the
   * format is the server's to change.
   */
  rank: z.string(),
  notes: z.string().nullable(),
  /** Seconds from the start of the track's audio. Null: from its first moment. */
  inSeconds: z.number().nullable(),
  /** Seconds from the start of the track's audio. Null: to its last moment. */
  outSeconds: z.number().nullable(),
  track: trackSchema,
});

/**
 * Appends by default; `position` inserts.
 *
 * A position is an index into the set as the client currently sees it, which
 * is the only coordinate the timeline actually has. Out-of-range values clamp
 * rather than fail: a drop at the end of a list that grew underneath you is
 * still obviously a request to append.
 *
 * The in and out points are taken here as well as by the update, so that undoing
 * a removal puts a trimmed item back in one request. Null is accepted for the
 * same reason: it is what an untrimmed item says, and it can be sent back as it
 * was read.
 */
export const addSetItemSchema = z
  .object({
    trackId: uuidSchema,
    position: z.number().int().min(0).optional(),
    notes: storedTextSchema.max(2000).optional(),
    inSeconds: inSecondsSchema.nullish(),
    outSeconds: outSecondsSchema.nullish(),
  })
  .refine(trimLeavesAudio, trimOrder);

/**
 * Changes one item where it stands. A field left out stays as it is, and null
 * clears it.
 *
 * A point sent alone also has to agree with the one already stored, which this
 * schema cannot see and the server checks. The track is not here: another track
 * is another item. Nor is the position, which `reorderSetItemSchema` moves.
 */
export const updateSetItemSchema = z
  .object({
    notes: storedTextSchema.max(2000).nullish(),
    inSeconds: inSecondsSchema.nullish(),
    outSeconds: outSecondsSchema.nullish(),
  })
  // As `updateSetSchema`: an empty PATCH would bump the set's version for
  // nothing.
  .refine((value) => Object.keys(value).length > 0, {
    message: "Provide at least one field to update",
  })
  .refine(trimLeavesAudio, trimOrder);

/**
 * Moves one item to an index.
 *
 * `toIndex` is where the item should end up in the list *after* the move,
 * matching what the user dragged. The server recomputes one rank; no other row
 * is touched, which is the entire reason for fractional ranks (§7.4).
 */
export const reorderSetItemSchema = z.object({
  itemId: uuidSchema,
  toIndex: z.number().int().min(0),
});

export const setDetailSchema = z.object({
  set: setSchema,
  items: z.array(setItemSchema),
});

export type CreateSetInput = z.infer<typeof createSetSchema>;
export type UpdateSetInput = z.infer<typeof updateSetSchema>;
export type AddSetItemInput = z.infer<typeof addSetItemSchema>;
export type UpdateSetItemInput = z.infer<typeof updateSetItemSchema>;
export type ReorderSetItemInput = z.infer<typeof reorderSetItemSchema>;
export type SetDto = z.infer<typeof setSchema>;
export type SetSummaryDto = z.infer<typeof setSummarySchema>;
export type SetItemDto = z.infer<typeof setItemSchema>;
export type SetDetail = z.infer<typeof setDetailSchema>;
