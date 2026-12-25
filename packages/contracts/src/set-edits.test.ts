import { describe, expect, it } from "vitest";
import { defaultSetEffectParams, setEffectKinds } from "./set-effect.js";
import {
  MAX_SET_EDITS,
  applySetEditsSchema,
  setEditSchema,
  unreadSetEditsSchema,
} from "./set-edits.js";

const TRACK = "019437a0-0000-7000-8000-000000000001";
const ITEM = "019437a0-0000-7000-8000-000000000002";
const OTHER = "019437a0-0000-7000-8000-000000000003";
const EFFECT = "019437a0-0000-7000-8000-000000000004";

const takes = (edit: unknown) => setEditSchema.safeParse(edit).success;
/** What it says first about an edit it refuses, and where. */
const refusalOf = (edit: unknown) => {
  const { path, message } = setEditSchema.safeParse(edit).error!.issues[0]!;
  return [path.join("."), message];
};

describe("one edit", () => {
  it.each<[string, object]>([
    ["adds an item at the end", { op: "addItem", item: { trackId: TRACK } }],
    ["adds one at an index", { op: "addItem", item: { trackId: TRACK, position: 0 } }],
    ["adds one after another", { op: "addItem", item: { trackId: TRACK }, after: ITEM }],
    ["adds one first", { op: "addItem", item: { trackId: TRACK }, after: null }],
    ["adds one after one it added", { op: "addItem", item: { trackId: TRACK }, after: { ref: "a" } }],
    ["trims an item", { op: "updateItem", itemId: ITEM, changes: { outSeconds: 8 } }],
    ["removes an item", { op: "removeItem", itemId: ITEM, expect: {} }],
    ["moves an item to an index", { op: "moveItem", itemId: ITEM, toIndex: 3 }],
    ["moves an item after another", { op: "moveItem", itemId: ITEM, after: OTHER }],
    ["moves an item to the front", { op: "moveItem", itemId: ITEM, after: null }],
    [
      "puts an effect on an item it added",
      {
        op: "addEffect",
        effect: { setItemId: { ref: "a" }, kind: "gain", startSeconds: 0, durationSeconds: 1 },
      },
    ],
    [
      "moves an effect to an item it added",
      { op: "updateEffect", effectId: EFFECT, changes: { setItemId: { ref: "a" } } },
    ],
    ["removes an effect", { op: "removeEffect", effectId: EFFECT, expect: { startSeconds: 4 } }],
  ])("%s", (_name, edit) => {
    // Unchanged as well: nothing in it is dropped on the way.
    expect(setEditSchema.parse(edit)).toEqual(edit);
  });

  it.each(setEffectKinds)("adds a %s, with its parameters or without", (kind) => {
    const effect = { setItemId: ITEM, kind, startSeconds: 0, durationSeconds: 1 };
    expect(takes({ op: "addEffect", effect })).toBe(true);
    expect(
      takes({ op: "addEffect", effect: { ...effect, params: defaultSetEffectParams[kind] } }),
    ).toBe(true);
  });

  it("refuses what its own route refuses, in the same words", () => {
    expect(
      refusalOf({ op: "updateItem", itemId: ITEM, changes: { inSeconds: 9, outSeconds: 9 } }),
    ).toEqual(["changes.outSeconds", "The out point must come after the in point"]);
    expect(refusalOf({ op: "updateItem", itemId: ITEM, changes: {} })).toEqual([
      "changes",
      "Provide at least one field to update",
    ]);
    expect(refusalOf({ op: "updateEffect", effectId: EFFECT, changes: {} })).toEqual([
      "changes",
      "Provide at least one field to update",
    ]);
    expect(takes({ op: "addItem", item: { trackId: TRACK, inSeconds: -1 } })).toBe(false);
    expect(takes({ op: "addItem", item: { trackId: "Opus" } })).toBe(false);
  });

  it("refuses two places for one item, and a move to none", () => {
    expect(
      refusalOf({ op: "addItem", item: { trackId: TRACK, position: 1 }, after: ITEM }),
    ).toEqual(["after", "Give a position or the item it comes after, not both"]);
    for (const place of [{}, { toIndex: 1, after: OTHER }]) {
      expect(refusalOf({ op: "moveItem", itemId: ITEM, ...place })).toEqual([
        "toIndex",
        "Give either an index or the item it comes after",
      ]);
    }
  });

  it("takes a neighbour by its id, and not one that the list adds", () => {
    const takes = (value: unknown) => setEditSchema.safeParse(value).success;
    for (const edit of [
      { op: "addItem", item: { trackId: ITEM }, after: null },
      { op: "moveItem", itemId: ITEM, after: null },
    ]) {
      expect(takes({ ...edit, before: ITEM })).toBe(true);
      expect(takes({ ...edit, before: null })).toBe(true);
      expect(takes({ ...edit, before: { ref: "a" } })).toBe(false);
    }
  });

  it("refuses a word it does not know, rather than leave it out", () => {
    // `expects` would otherwise go through as no expectation at all.
    expect(takes({ op: "removeItem", itemId: ITEM, expects: {} })).toBe(false);
    expect(takes({ op: "removeItem", itemId: ITEM, expect: { out: 4 } })).toBe(false);
    expect(takes({ op: "removeEffect", effectId: EFFECT, expect: { kind: "gain" } })).toBe(false);
    expect(takes({ op: "renameItem", itemId: ITEM })).toBe(false);
    expect(takes({ op: "removeItem", itemId: { ref: "a", id: ITEM } })).toBe(false);
  });
});

describe("the request", () => {
  const edit = { op: "removeItem", itemId: ITEM };

  it.each([
    ["none", 0, false],
    ["one", 1, true],
    ["as many as it may hold", MAX_SET_EDITS, true],
    ["one more", MAX_SET_EDITS + 1, false],
  ])("with %s", (_name, count, isTaken) => {
    const request = { edits: Array<unknown>(count).fill(edit) };
    expect(applySetEditsSchema.safeParse(request).success).toBe(isTaken);
    expect(unreadSetEditsSchema.safeParse(request).success).toBe(isTaken);
  });

  it("can be taken before its edits are read", () => {
    expect(unreadSetEditsSchema.parse({ version: 3, edits: [{ op: "dance" }] })).toEqual({
      version: 3,
      edits: [{ op: "dance" }],
    });
    expect(unreadSetEditsSchema.safeParse({ revision: 3, edits: [edit] }).success).toBe(false);
  });

  it("takes a key that is a UUID, and does without one", () => {
    const takes = (over: object) => unreadSetEditsSchema.safeParse({ edits: [edit], ...over }).success;
    // Not only version 7: the client makes it, with whatever it has.
    expect(takes({ key: ITEM })).toBe(true);
    expect(takes({ key: "9b2f1a52-7f0e-4c35-9d0c-6a3f0f7c1b11" })).toBe(true);
    expect(takes({})).toBe(true);
    expect(takes({ key: "split-1" })).toBe(false);
    expect(takes({ key: null })).toBe(false);
  });
});
