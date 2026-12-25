import { z } from "zod";
import { errorResponseSchema, validationIssueSchema } from "./errors.js";
import { uuidSchema } from "./ids.js";
import {
  addSetItemSchema,
  reorderSetItemSchema,
  setDetailSchema,
  setItemSchema,
  setSchema,
  updateSetItemSchema,
} from "./set.js";
import {
  MAX_EFFECTS_PER_SET,
  createSetEffectSchema,
  setEffectListSchema,
  setEffectParamsSchema,
  updateSetEffectSchema,
} from "./set-effect.js";

/**
 * A list of edits to one set, applied together or not at all — ADR-0020.
 *
 * One step in the Timeline is often several rows: a split trims an item, adds
 * another and moves effects to it. Sent as a request each, the set is half done
 * whenever the server goes away between two of them. This is the one request
 * for all of it.
 *
 * Every edit carries the body that its own route takes, under the same schema,
 * so there is one set of rules and one place to change them. What is new here
 * is only what a list needs: a name for a row it adds (`ref`), and what the
 * client believed when it wrote the list (`expect`).
 *
 * The objects are strict, unlike most of the contracts. A misspelled `expect`
 * that was quietly dropped would take the protection with it.
 */

/**
 * Most edits in one request: enough to take every effect off a full set and put
 * as many on.
 *
 * It has to be more than any step of the editor needs. One that does not fit
 * cannot be done, and as an undo it stands in the way of every older one.
 */
export const MAX_SET_EDITS = 2 * MAX_EFFECTS_PER_SET;

/**
 * The client's own name for a row that the request adds. It means nothing
 * outside the request and its answer, and no row of the set has it.
 */
export const setEditRefSchema = z.string().min(1).max(100);

/**
 * A row by its id, or one that an earlier edit in the list adds by its `ref`.
 *
 * Two shapes and not one string for both: a ref may be anything, an id
 * included, and must not be able to pass for one.
 */
export const setEditTargetSchema = z.union([
  uuidSchema,
  z.strictObject({ ref: setEditRefSchema }),
]);

/** Null is the front of the set. */
const afterSchema = setEditTargetSchema.nullable();

/**
 * What the client saw right behind the place that `after` names, or null for
 * the end of the set. If the two are not next to each other the edit is
 * refused: another window has put something in between, or taken one away.
 *
 * Compared with the set before the first edit, as every `expect` is, and for a
 * move without the item that is moved. So it is an id and never a `ref`, and
 * says nothing about a place beside an item that the same list adds or moves.
 */
const beforeSchema = uuidSchema.nullable();

// --- What the client last saw -----------------------------------------------

/**
 * What an item was when the client last read it. A field left out is not
 * compared, and `{}` says only that the item is there.
 *
 * All of these are compared with the set as it is before the first edit, not as
 * the edits ahead in the list will have left it. The client cannot have seen
 * that, and would have to work it out.
 */
export const setItemExpectSchema = z.strictObject({
  inSeconds: setItemSchema.shape.inSeconds.optional(),
  outSeconds: setItemSchema.shape.outSeconds.optional(),
  notes: setItemSchema.shape.notes.optional(),
  /** The item right after it in the set, or null when it is the last. */
  nextItemId: uuidSchema.nullable().optional(),
  /**
   * The effects on it, all of them and in any order. Removing an item takes its
   * effects with it, so this is what keeps one that another window has just put
   * there from going unseen.
   */
  effectIds: z.array(uuidSchema).optional(),
});

/** As `setItemExpectSchema`, for an effect. Its kind never changes. */
export const setEffectExpectSchema = z.strictObject({
  setItemId: uuidSchema.optional(),
  startSeconds: z.number().optional(),
  durationSeconds: z.number().optional(),
  params: setEffectParamsSchema.optional(),
});

// --- Edits ------------------------------------------------------------------

const [filter, echo, reverb, eq, gain] = createSetEffectSchema.options;
const onItem = { setItemId: setEditTargetSchema };

/** The body of `POST .../effects`, whose item may be one this request adds. */
const newEffectSchema = z.discriminatedUnion("kind", [
  filter.extend(onItem),
  echo.extend(onItem),
  reverb.extend(onItem),
  eq.extend(onItem),
  gain.extend(onItem),
]);

/** The body of `PATCH .../effects/{effectId}`, in the same way. */
const effectChangesSchema = z
  .object({ ...updateSetEffectSchema.shape, setItemId: setEditTargetSchema.optional() })
  .refine((value) => Object.keys(value).length > 0, {
    message: "Provide at least one field to update",
  });

/**
 * One edit. `op` says which, and each does what its own route does:
 *
 * | `op`           | Route                              |
 * |----------------|------------------------------------|
 * | `addItem`      | `POST .../items`                   |
 * | `updateItem`   | `PATCH .../items/{itemId}`         |
 * | `removeItem`   | `DELETE .../items/{itemId}`        |
 * | `moveItem`     | `PATCH .../items/reorder`          |
 * | `addEffect`    | `POST .../effects`                 |
 * | `updateEffect` | `PATCH .../effects/{effectId}`     |
 * | `removeEffect` | `DELETE .../effects/{effectId}`    |
 *
 * They are applied in order, so an index is one into the set as the edits
 * before it leave it. `after` names a neighbour instead, and is the one to use
 * where another window may have moved something: an index would then quietly
 * mean another place.
 */
export const setEditSchema = z.discriminatedUnion("op", [
  z
    .strictObject({
      op: z.literal("addItem"),
      ref: setEditRefSchema.optional(),
      item: addSetItemSchema,
      after: afterSchema.optional(),
      before: beforeSchema.optional(),
    })
    .refine(({ item, after }) => item.position === undefined || after === undefined, {
      message: "Give a position or the item it comes after, not both",
      path: ["after"],
    }),
  z.strictObject({
    op: z.literal("updateItem"),
    itemId: setEditTargetSchema,
    changes: updateSetItemSchema,
    expect: setItemExpectSchema.optional(),
  }),
  z.strictObject({
    op: z.literal("removeItem"),
    itemId: setEditTargetSchema,
    expect: setItemExpectSchema.optional(),
  }),
  z
    .strictObject({
      op: z.literal("moveItem"),
      itemId: setEditTargetSchema,
      toIndex: reorderSetItemSchema.shape.toIndex.optional(),
      after: afterSchema.optional(),
      before: beforeSchema.optional(),
      expect: setItemExpectSchema.optional(),
    })
    .refine(({ toIndex, after }) => (toIndex === undefined) !== (after === undefined), {
      message: "Give either an index or the item it comes after",
      path: ["toIndex"],
    }),
  z.strictObject({
    op: z.literal("addEffect"),
    ref: setEditRefSchema.optional(),
    effect: newEffectSchema,
    /** Of the item it goes on: that it still plays where the effect is laid. */
    expect: setItemExpectSchema.optional(),
  }),
  z.strictObject({
    op: z.literal("updateEffect"),
    effectId: setEditTargetSchema,
    changes: effectChangesSchema,
    expect: setEffectExpectSchema.optional(),
  }),
  z.strictObject({
    op: z.literal("removeEffect"),
    effectId: setEditTargetSchema,
    expect: setEffectExpectSchema.optional(),
  }),
]);

const listOf = <Edit extends z.ZodType>(edit: Edit) =>
  z.strictObject({
    /**
     * The client's own name for the whole list, made once and sent again with
     * every repeat of it. If a list with this key was applied to this set
     * before, this one is not, and the answer says `repeated`. That is looked at
     * before `version` and any `expect`.
     *
     * Only the key is compared. Another list under a key that was applied is
     * taken for a repeat of the first.
     */
    key: uuidSchema.optional(),
    /**
     * The set's `version` as the client last saw it. Any write to the set since
     * then refuses the request, also one that touched none of the same rows.
     */
    version: setSchema.shape.version.optional(),
    edits: z.array(edit).min(1).max(MAX_SET_EDITS),
  });

/** The whole request, as it is documented. */
export const applySetEditsSchema = listOf(setEditSchema);

/**
 * The same request with its edits not looked at yet.
 *
 * They are read one at a time after this, so that the answer about one that is
 * wrong can say which it is.
 */
export const unreadSetEditsSchema = listOf(z.unknown());

// --- Answers ----------------------------------------------------------------

/** The set as `GET /v1/sets/{setId}` gives it, with its effects as theirs does. */
export const setContentsSchema = setDetailSchema.extend({
  effects: setEffectListSchema.shape.items,
});

/**
 * What the set had before the list and does not have after it, as it was before
 * the first edit. What undoing a removal has to put back, whatever the client
 * last saw of it.
 *
 * An effect that went with its item is in it. One that was moved to another
 * item is not.
 */
export const removedBySetEditsSchema = z.object({
  /** In running order. `rank` says where each one was. */
  items: z.array(setItemSchema.omit({ track: true })),
  effects: setEffectListSchema.shape.items,
});

export const setEditsResultSchema = setContentsSchema.extend({
  /** The id each `ref` in the request got. */
  ids: z.record(z.string(), uuidSchema),
  removed: removedBySetEditsSchema,
  /**
   * True when a list with this `key` was applied before, and nothing was
   * applied now. The set is then as it is now, which can be after other writes,
   * and `ids` and `removed` are what they were the first time.
   */
  repeated: z.boolean(),
});

/**
 * Why nothing was applied.
 *
 *  - `invalid-edit` (422): an edit that its own route answers 400, or a `ref`
 *    that no earlier edit gave or that is given twice.
 *  - `not-found` (404): no such set where `index` is null, and otherwise no
 *    such item, effect or track.
 *  - `changed` (409): the set is not what `version` or an `expect` says.
 *  - `effect-limit` (409): the set would hold more effects than it can.
 *  - `busy` (409): the database refused, because of another write at the same
 *    moment. The request can be sent again as it is.
 */
export const setEditRefusalCodes = [
  "invalid-edit",
  "not-found",
  "changed",
  "effect-limit",
  "busy",
] as const;

export const setEditsRefusalSchema = errorResponseSchema.omit({ details: true }).extend({
  code: z.enum(setEditRefusalCodes),
  details: z.object({
    /** The edit it is about, counted from 0. Null when it is about the request. */
    index: z.number().int().nullable(),
    /**
     * With `changed`, what differed: `version`, or a field of the edit's
     * `expect`. `itemId` or `effectId` when the row itself is gone.
     */
    field: z.string().nullable(),
    /**
     * The set as it is, to show in place of what the client has. Null when it
     * was not read: there is no such set, or the edits made no sense by
     * themselves.
     */
    current: setContentsSchema.nullable(),
    /** With `invalid-edit`, what was wrong with it. Paths are within the edit. */
    errors: z.array(validationIssueSchema).optional(),
  }),
});

export type SetEditTarget = z.infer<typeof setEditTargetSchema>;
export type SetItemExpect = z.infer<typeof setItemExpectSchema>;
export type SetEffectExpect = z.infer<typeof setEffectExpectSchema>;
export type SetEdit = z.infer<typeof setEditSchema>;
export type ApplySetEditsInput = z.infer<typeof applySetEditsSchema>;
export type UnreadSetEdits = z.infer<typeof unreadSetEditsSchema>;
export type SetContents = z.infer<typeof setContentsSchema>;
export type RemovedBySetEdits = z.infer<typeof removedBySetEditsSchema>;
export type SetEditsResult = z.infer<typeof setEditsResultSchema>;
export type SetEditRefusalCode = (typeof setEditRefusalCodes)[number];
export type SetEditsRefusal = z.infer<typeof setEditsRefusalSchema>;
