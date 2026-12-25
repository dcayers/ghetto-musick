import { describe, expect, it } from "vitest";
import { initialRanks } from "@flowgraph/domain";
import {
  MAX_EFFECTS_PER_SET,
  defaultSetEffectParams,
  type SetEdit,
  type SetEffectParams,
} from "@flowgraph/contracts";

import {
  SetChangedError,
  SetEditListError,
  SetEditsRefusedError,
  planEdits,
  type PlanSource,
} from "./set-edit-plan.js";
import type { RowWrite } from "./set-edit.repository.js";
import {
  SetEffectLimitError,
  SetEffectNotFoundError,
  SetEffectParamsMismatchError,
} from "./set-effect.service.js";
import { SetItemNotFoundError, SetItemTrimError, TrackNotInWorkspaceError } from "./set.service.js";

/**
 * What a list of edits comes to, without a database: the rows to write, and
 * which edit is named when the list is refused.
 */

const id = (n: number) => `0190a0a0-0000-7000-8000-${String(n).padStart(12, "0")}`;
const TRACK = id(900);
const [A, B, C] = [id(1), id(2), id(3)];
const [ECHO, FADE] = [id(101), id(102)];

const decimal = (value: number | null) => value as unknown as PlanSource["items"][number]["inSeconds"];
const seconds = (value: number) =>
  value as unknown as PlanSource["effects"][number]["startSeconds"];

function source(over: { effects?: PlanSource["effects"] } = {}): PlanSource {
  const ranks = initialRanks(3);
  return {
    set: { version: 7 },
    items: [A, B, C].map((itemId, at) => ({
      id: itemId,
      rank: ranks[at]!,
      notes: at === 0 ? "Long blend" : null,
      inSeconds: decimal(null),
      outSeconds: decimal(at === 0 ? 120.5 : null),
    })),
    effects: over.effects ?? [
      effect(ECHO, A, "echo", defaultSetEffectParams.echo),
      effect(FADE, B, "gain", { from: 1, to: 0 }),
    ],
  };
}

function effect(
  effectId: string,
  setItemId: string,
  kind: string,
  params: SetEffectParams,
): PlanSource["effects"][number] {
  return {
    id: effectId,
    setItemId,
    kind,
    startSeconds: seconds(10),
    durationSeconds: seconds(4),
    params,
  };
}

const plan = (edits: SetEdit[], { from = source(), version }: { from?: PlanSource; version?: number } = {}) =>
  planEdits(from, new Set([TRACK]), edits, version);

function refusalOf(...args: Parameters<typeof plan>): SetEditsRefusedError {
  try {
    plan(...args);
  } catch (error) {
    if (error instanceof SetEditsRefusedError) return error;
    throw error;
  }
  throw new Error("The edits were taken");
}

const kindsOf = (writes: readonly RowWrite[]) => writes.map(({ kind }) => kind);

const add = (over: Partial<Extract<SetEdit, { op: "addItem" }>> = {}): SetEdit => ({
  op: "addItem",
  item: { trackId: TRACK },
  ...over,
});
const fade = (setItemId: Extract<SetEdit, { op: "addEffect" }>["effect"]["setItemId"], ref?: string): SetEdit => ({
  op: "addEffect",
  ...(ref === undefined ? {} : { ref }),
  effect: { setItemId, kind: "gain", startSeconds: 1, durationSeconds: 2 },
});
const remove = (itemId: string): SetEdit => ({ op: "removeItem", itemId });

describe("where an item is put", () => {
  /** The items in the order the writes leave them, `new` for one that was added. */
  function orderAfter(edits: SetEdit[]): string[] {
    const from = source();
    const ranks = new Map(from.items.map((item) => [item.id, item.rank]));
    for (const write of plan(edits, { from }).writes) {
      if (write.kind === "insert-item") ranks.set(write.item.id, write.item.rank);
      if (write.kind === "update-item") ranks.set(write.id, write.fields.rank ?? ranks.get(write.id)!);
      if (write.kind === "delete-item") ranks.delete(write.id);
      expect(new Set(ranks.values()).size).toBe(ranks.size);
    }
    const names = new Map([
      [A, "A"],
      [B, "B"],
      [C, "C"],
    ]);
    return [...ranks]
      .sort(([, one], [, other]) => (one < other ? -1 : 1))
      .map(([itemId]) => names.get(itemId) ?? "new");
  }

  it.each<[string, SetEdit[], string]>([
    ["at the end, with no place given", [add()], "A B C new"],
    ["at an index", [add({ item: { trackId: TRACK, position: 1 } })], "A new B C"],
    ["past the end", [add({ item: { trackId: TRACK, position: 99 } })], "A B C new"],
    ["after another", [add({ after: B })], "A B new C"],
    ["at the front", [add({ after: null })], "new A B C"],
    ["moved to an index", [{ op: "moveItem", itemId: A, toIndex: 1 }], "B A C"],
    ["moved after another", [{ op: "moveItem", itemId: A, after: C }], "B C A"],
    ["moved to the front", [{ op: "moveItem", itemId: C, after: null }], "C A B"],
    [
      "by an index, in the set as the edits before it leave it",
      [remove(A), add({ item: { trackId: TRACK, position: 1 } })],
      "B new C",
    ],
    [
      "on the place that another has just left",
      [
        { op: "moveItem", itemId: B, after: C },
        { op: "moveItem", itemId: C, after: A },
        { op: "moveItem", itemId: B, after: A },
      ],
      "A B C",
    ],
    [
      "after one that this request adds",
      [add({ ref: "x", after: A }), { op: "moveItem", itemId: C, after: { ref: "x" } }],
      "A new C B",
    ],
  ])("%s", (_name, edits, order) => {
    expect(orderAfter(edits).join(" ")).toBe(order);
  });
});

describe("a row by its ref", () => {
  it("can be named by every later edit, and is given its id", () => {
    const { writes, ids } = plan([
      add({ ref: "song" }),
      fade({ ref: "song" }, "fade"),
      { op: "updateItem", itemId: { ref: "song" }, changes: { inSeconds: 8 } },
      { op: "updateEffect", effectId: ECHO, changes: { setItemId: { ref: "song" } } },
      { op: "updateEffect", effectId: { ref: "fade" }, changes: { startSeconds: 9 } },
      { op: "removeEffect", effectId: { ref: "fade" } },
      { op: "removeItem", itemId: { ref: "song" } },
    ]);
    const [song, fadeId] = [ids.get("song")!, ids.get("fade")!];

    expect([...ids.keys()]).toEqual(["song", "fade"]);
    expect(writes).toMatchObject([
      { kind: "insert-item", item: { id: song, trackId: TRACK } },
      { kind: "insert-effect", effect: { id: fadeId, setItemId: song, params: { from: 1, to: 0 } } },
      { kind: "update-item", id: song, fields: { inSeconds: 8, outSeconds: null } },
      { kind: "update-effect", id: ECHO, patch: { setItemId: song } },
      { kind: "update-effect", id: fadeId, patch: { startSeconds: 9 } },
      { kind: "delete-effect", id: fadeId },
      { kind: "delete-item", id: song },
    ]);
  });

  it.each<[string, SetEdit[], number]>([
    ["used and never given", [fade({ ref: "x" })], 0],
    ["used before it is given", [fade({ ref: "x" }), add({ ref: "x" })], 0],
    ["used by the edit that gives it", [add({ ref: "x", after: { ref: "x" } })], 0],
    ["given twice", [add({ ref: "x" }), add(), add({ ref: "x" })], 2],
    ["given to an item and to an effect", [add({ ref: "x" }), fade(A, "x")], 1],
    ["of an effect, used for an item", [fade(A, "x"), fade({ ref: "x" })], 1],
    ["of an item, used for an effect", [add({ ref: "x" }), { op: "removeEffect", effectId: { ref: "x" } }], 1],
    [
      "that something is expected of",
      [add({ ref: "x" }), { op: "removeItem", itemId: { ref: "x" }, expect: {} }],
      1,
    ],
  ])("is refused when %s", (_name, edits, index) => {
    const refusal = refusalOf(edits);
    expect(refusal.reason).toBeInstanceOf(SetEditListError);
    expect(refusal.index).toBe(index);
  });

  it("may be any text, also one that an object has already", () => {
    const { ids } = plan([add({ ref: "__proto__" }), fade({ ref: "__proto__" }, "constructor")]);
    expect([...ids.keys()]).toEqual(["__proto__", "constructor"]);
  });
});

describe("what an edit is refused for", () => {
  it.each<[string, SetEdit, new (...args: never[]) => Error]>([
    ["a track that cannot be used", { op: "addItem", item: { trackId: id(901) } }, TrackNotInWorkspaceError],
    ["an item that is not there", remove(id(99)), SetItemNotFoundError],
    ["a place after one that is not there", add({ after: id(99) }), SetItemNotFoundError],
    ["a place after itself", { op: "moveItem", itemId: A, after: A }, SetEditListError],
    ["an effect that is not there", { op: "removeEffect", effectId: id(99) }, SetEffectNotFoundError],
    ["an effect on an item that is not there", fade(id(99)), SetItemNotFoundError],
    [
      "an in point after the stored out point",
      { op: "updateItem", itemId: A, changes: { inSeconds: 200 } },
      SetItemTrimError,
    ],
    [
      "another kind's parameters",
      { op: "updateEffect", effectId: ECHO, changes: { params: { from: 1, to: 1 } } },
      SetEffectParamsMismatchError,
    ],
  ])("%s", (_name, edit, reason) => {
    const refusal = refusalOf([{ op: "updateItem", itemId: B, changes: { notes: "Fine" } }, edit]);
    expect(refusal.reason).toBeInstanceOf(reason);
    expect(refusal.message).toBe(refusal.reason.message);
    expect(refusal.index).toBe(1);
  });

  it("knows what the edits before it have done", () => {
    // The effect went with its item, as the database has it.
    expect(refusalOf([remove(A), { op: "removeEffect", effectId: ECHO }])).toMatchObject({
      reason: expect.any(SetEffectNotFoundError),
      index: 1,
    });
    // It was put on another item first, so it is still there.
    const kept = plan([
      { op: "updateEffect", effectId: ECHO, changes: { setItemId: B } },
      remove(A),
      { op: "updateEffect", effectId: ECHO, changes: { startSeconds: 2 } },
    ]);
    expect(kindsOf(kept.writes)).toEqual(["update-effect", "delete-item", "update-effect"]);
    // The out point that was in the way has gone.
    plan([
      { op: "updateItem", itemId: A, changes: { outSeconds: null } },
      { op: "updateItem", itemId: A, changes: { inSeconds: 200 } },
    ]);
  });
});

describe("what the client last saw", () => {
  const seen = { inSeconds: null, outSeconds: 120.5, notes: "Long blend", nextItemId: B, effectIds: [ECHO] };

  it("lets the list through when it is still so", () => {
    plan(
      [
        { op: "updateItem", itemId: A, changes: { outSeconds: 60 }, expect: seen },
        // Of the set as it was before the edit above.
        { op: "updateItem", itemId: A, changes: { notes: null }, expect: seen },
        { op: "removeItem", itemId: C, expect: { nextItemId: null } },
        {
          op: "removeEffect",
          effectId: ECHO,
          // In another order than it is stored in.
          expect: { setItemId: A, startSeconds: 10, params: { mix: 0.5, feedback: 0.5, beats: 0.5 } },
        },
      ],
      { version: 7 },
    );
  });

  it("is compared as it is stored, to the millisecond and in either case", () => {
    plan([
      {
        op: "removeItem",
        itemId: A.toUpperCase(),
        expect: { outSeconds: 120.50049, nextItemId: B.toUpperCase() },
      },
    ]);
  });

  it.each<[string, SetEdit]>([
    ["inSeconds", { op: "removeItem", itemId: A, expect: { ...seen, inSeconds: 0.5 } }],
    ["outSeconds", { op: "removeItem", itemId: A, expect: { outSeconds: null } }],
    ["notes", { op: "removeItem", itemId: A, expect: { notes: null } }],
    ["nextItemId", { op: "removeItem", itemId: A, expect: { nextItemId: C } }],
    ["nextItemId", { op: "removeItem", itemId: A, expect: { nextItemId: null } }],
    ["effectIds", { op: "removeItem", itemId: A, expect: { effectIds: [] } }],
    ["effectIds", { op: "removeItem", itemId: A, expect: { effectIds: [ECHO, FADE] } }],
    ["itemId", { op: "removeItem", itemId: id(99), expect: {} }],
    ["setItemId", { op: "removeEffect", effectId: ECHO, expect: { setItemId: B } }],
    ["startSeconds", { op: "removeEffect", effectId: ECHO, expect: { startSeconds: 10.001 } }],
    ["durationSeconds", { op: "removeEffect", effectId: ECHO, expect: { durationSeconds: 3 } }],
    [
      "params",
      { op: "removeEffect", effectId: ECHO, expect: { params: { beats: 0.5, feedback: 0.5, mix: 0.4 } } },
    ],
    ["effectId", { op: "removeEffect", effectId: id(99), expect: {} }],
    // Of the item an effect goes on.
    ["outSeconds", { ...fade(A), expect: { inSeconds: null, outSeconds: 200 } } as SetEdit],
    ["itemId", { ...fade(id(99)), expect: {} } as SetEdit],
    // Something is between the two, or one of them is gone.
    ["before", add({ after: A, before: C })],
    ["before", add({ after: B, before: A })],
    ["before", add({ after: null, before: B })],
    ["before", add({ after: B, before: null })],
    ["before", add({ after: null, before: null })],
    ["before", add({ after: id(99), before: B })],
    ["before", add({ after: id(99), before: null })],
    ["before", add({ after: A, before: id(99) })],
    ["before", { op: "moveItem", itemId: C, after: null, before: B }],
    ["before", { op: "moveItem", itemId: A, after: B, before: null }],
  ])("names %s when that is what differs", (field, edit) => {
    // An edit before it that cannot be made is not what the client has to hear.
    const refusal = refusalOf([remove(id(98)), edit]);
    expect(refusal.reason).toBeInstanceOf(SetChangedError);
    expect(refusal.reason).toMatchObject({ field });
    expect(refusal.index).toBe(1);
  });

  it("lets a song into the place that was seen, whatever is moved there or on the way", () => {
    plan([
      add({ after: A, before: B }),
      // Still the set as it was, and not with the one above in between.
      add({ after: A.toUpperCase(), before: B.toUpperCase() }),
      add({ after: null, before: A }),
      add({ after: C, before: null }),
      { op: "moveItem", itemId: B, after: A, before: C },
      { op: "moveItem", itemId: A, after: null, before: B },
      { op: "moveItem", itemId: C, after: B, before: null },
      { op: "moveItem", itemId: A, after: B, before: C },
      { ...fade(A), expect: { inSeconds: null, outSeconds: 120.5 } } as SetEdit,
    ]);
    plan([add({ after: null, before: null })], { from: { ...source(), items: [], effects: [] } });
  });

  it.each<[string, SetEdit]>([
    ["an index", { op: "addItem", item: { trackId: TRACK, position: 1 }, before: B }],
    ["no place", add({ before: null })],
    ["an index to move to", { op: "moveItem", itemId: C, toIndex: 1, before: B }],
    ["one that this request adds", add({ after: { ref: "x" }, before: B })],
    ["itself", { op: "moveItem", itemId: B, after: B, before: C }],
  ])("refuses to compare a place that is given by %s", (_name, edit) => {
    const refusal = refusalOf([add({ ref: "x" }), edit]);
    expect(refusal.reason).toBeInstanceOf(SetEditListError);
    expect(refusal.index).toBe(1);
  });

  it("has nothing to compare for an effect on an item that this request adds", () => {
    const refusal = refusalOf([add({ ref: "x" }), { ...fade({ ref: "x" }), expect: {} } as SetEdit]);
    expect(refusal.reason).toBeInstanceOf(SetEditListError);
    expect(refusal.index).toBe(1);
  });

  it("names the version, and no edit, when that is what differs", () => {
    const refusal = refusalOf([remove(A)], { version: 6 });
    expect(refusal.reason).toMatchObject({ field: "version" });
    expect(refusal.index).toBeNull();
  });
});

it("has an item's effects compared in any order", () => {
  const from = source({
    effects: [ECHO, FADE].map((effectId) => effect(effectId, A, "gain", { from: 1, to: 0 })),
  });
  plan([{ op: "removeItem", itemId: A, expect: { effectIds: [FADE, ECHO.toUpperCase()] } }], { from });
});

describe("what a list takes out of the set", () => {
  const removedBy = (edits: SetEdit[]) => [...plan(edits).removed].sort();
  const move = (effectId: string, setItemId: string): SetEdit => ({
    op: "updateEffect",
    effectId,
    changes: { setItemId },
  });

  it.each<[string, SetEdit[], string[]]>([
    ["nothing, where it only changes and moves", [move(ECHO, B), { op: "moveItem", itemId: A, toIndex: 2 }], []],
    ["an item, with the effects on it", [remove(A)], [A, ECHO]],
    ["an item, and not the effect that was moved off it", [move(ECHO, B), remove(A)], [A]],
    ["an item, with the effect that was moved to it", [move(FADE, A), remove(A)], [A, ECHO, FADE]],
    ["an effect by itself", [{ op: "removeEffect", effectId: FADE }], [FADE]],
    ["not what it added itself", [add({ ref: "x" }), fade({ ref: "x" }), { op: "removeItem", itemId: { ref: "x" } }], []],
  ])("is %s", (_name, edits, removed) => {
    expect(removedBy(edits)).toEqual(removed);
  });
});

describe("a set that is nearly full of effects", () => {
  const holding = (count: number) =>
    source({
      effects: Array.from({ length: count }, (_, n) => effect(id(1000 + n), B, "gain", { from: 1, to: 1 })),
    });

  it("takes as many as there is room for", () => {
    plan(Array(3).fill(fade(A)), { from: holding(MAX_EFFECTS_PER_SET - 3) });
  });

  it("names the first one too many", () => {
    const refusal = refusalOf([remove(C), ...Array<SetEdit>(5).fill(fade(A))], {
      from: holding(MAX_EFFECTS_PER_SET - 3),
    });
    expect(refusal.reason).toBeInstanceOf(SetEffectLimitError);
    expect(refusal.index).toBe(4);
  });

  it("goes by what the whole list leaves", () => {
    const full = holding(MAX_EFFECTS_PER_SET);
    plan([fade(A), { op: "removeEffect", effectId: id(1000) }], { from: full });
    // Those of an item go with it.
    plan([fade(A), remove(B)], { from: full });
    // A list that adds none is no reason to refuse one that holds too many.
    plan([remove(C)], { from: holding(MAX_EFFECTS_PER_SET + 2) });
  });
});
