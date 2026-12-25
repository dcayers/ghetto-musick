import type { SetItem, SetItemEffect } from "@flowgraph/db";
import { rankForMove } from "@flowgraph/domain";
import {
  MAX_EFFECTS_PER_SET,
  newId,
  toStoredSeconds,
  type SetContents,
  type SetEdit,
  type SetEditTarget,
  type SetEffectExpect,
  type SetItemExpect,
  type SetItemTrim,
} from "@flowgraph/contracts";

import type { RowWrite } from "./set-edit.repository.js";
import {
  SetEffectLimitError,
  SetEffectNotFoundError,
  assertParamsOfKind,
  newEffect,
} from "./set-effect.service.js";
import { canonicalJson } from "./set-snapshot.js";
import {
  SetItemNotFoundError,
  TrackNotInWorkspaceError,
  UNTRIMMED,
  checkedTrim,
  rankAt,
  trimOf,
} from "./set.service.js";

/**
 * What a list of edits comes to: the rows to write, in order — ADR-0020.
 *
 * Pure. The edits are made on a copy of the set in memory, each by the same
 * functions its single route goes through, so a list is refused before anything
 * of it is written. It also means that the set is read once, however many edits
 * there are.
 *
 * What the copy has to do for itself is what the database does for a single
 * route: find a row that an earlier edit has added, moved or removed, and take
 * an item's effects away with it.
 */

/** The set as a plan is made from it. */
export interface PlanSource {
  readonly set: { readonly version: number };
  /** In running order. */
  readonly items: ReadonlyArray<
    Pick<SetItem, "id" | "rank" | "notes" | "inSeconds" | "outSeconds">
  >;
  readonly effects: ReadonlyArray<
    Pick<SetItemEffect, "id" | "setItemId" | "kind" | "startSeconds" | "durationSeconds" | "params">
  >;
}

export interface EditPlan {
  readonly writes: readonly RowWrite[];
  /** The id each `ref` got. */
  readonly ids: ReadonlyMap<string, string>;
  /** The items and effects of the source that the list leaves out. */
  readonly removed: ReadonlySet<string>;
}

/** Raised when the set is not what the client says it last saw. */
export class SetChangedError extends Error {
  constructor(
    /** `version`, a field of an `expect`, or the one that names a row that is gone. */
    readonly field: string,
  ) {
    super("The set has changed since it was last read. Nothing was saved.");
    this.name = "SetChangedError";
  }
}

/** Raised for an edit that makes no sense where it is in its list. */
export class SetEditListError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SetEditListError";
  }
}

/** Why a list of edits was refused, and the edit in it that is the reason. */
export class SetEditsRefusedError extends Error {
  /** The set as it is, where it was read before the list was refused. */
  current: SetContents | null = null;

  constructor(
    /** What its single route throws, or one of the errors above. */
    readonly reason: Error,
    /** Counted from 0. Null when it is about the request and not one edit. */
    readonly index: number | null,
  ) {
    super(reason.message);
    this.name = "SetEditsRefusedError";
  }
}

export function planEdits(
  source: PlanSource,
  /** Those of the tracks named in the edits that can be put in the set. */
  tracks: ReadonlySet<string>,
  edits: readonly SetEdit[],
  /** The set's version as the client last saw it. */
  version?: number,
): EditPlan {
  if (version !== undefined && version !== source.set.version) {
    throw new SetEditsRefusedError(new SetChangedError("version"), null);
  }

  /** Runs `step` for every edit, and says which one it was that failed. */
  const each = (step: (edit: SetEdit) => void) =>
    edits.forEach((edit, index) => {
      try {
        step(edit);
      } catch (error) {
        throw new SetEditsRefusedError(error as Error, index);
      }
    });

  // All of them before any edit, against the set as the client can have seen it.
  each((edit) => assertExpected(source, edit));
  const draft = new Draft(source, tracks);
  each((edit) => draft.apply(edit));
  assertRoomForEffects(draft.effectCount, edits);
  const removed = [...source.items, ...source.effects].filter(({ id }) => !draft.has(id));
  return { writes: draft.writes, ids: draft.ids, removed: new Set(removed.map(({ id }) => id)) };
}

/** As Postgres writes one. It reads them in either case, and so do the single routes. */
const asStored = (id: string): string => id.toLowerCase();

/* ----------------------------------------------- what the client last saw -- */

function assertExpected(source: PlanSource, edit: SetEdit): void {
  switch (edit.op) {
    case "addItem":
      return assertPlace(source, edit);
    case "updateItem":
    case "removeItem":
      return assertItem(source, edit.itemId, edit.expect);
    case "moveItem":
      assertItem(source, edit.itemId, edit.expect);
      return assertPlace(source, edit, edit.itemId);
    case "addEffect":
      return assertItem(source, edit.effect.setItemId, edit.expect);
    case "updateEffect":
    case "removeEffect":
      return assertEffect(source, edit.effectId, edit.expect);
  }
}

function assertItem(
  { items, effects }: PlanSource,
  target: SetEditTarget,
  expect: SetItemExpect | undefined,
): void {
  if (expect === undefined) return;
  const at = indexOfExpected(items, target);
  const item = items[at];
  if (!item) throw new SetChangedError("itemId");
  assertSame(expect, {
    ...trimOf(item),
    notes: item.notes,
    nextItemId: items[at + 1]?.id ?? null,
    effectIds: effects.flatMap((on) => (on.setItemId === item.id ? [on.id] : [])),
  });
}

function assertEffect(
  { effects }: PlanSource,
  target: SetEditTarget,
  expect: SetEffectExpect | undefined,
): void {
  if (expect === undefined) return;
  const effect = effects[indexOfExpected(effects, target)];
  if (!effect) throw new SetChangedError("effectId");
  assertSame(expect, {
    setItemId: effect.setItemId,
    startSeconds: Number(effect.startSeconds),
    durationSeconds: Number(effect.durationSeconds),
    params: effect.params,
  });
}

function indexOfExpected(
  rows: ReadonlyArray<{ readonly id: string }>,
  target: SetEditTarget,
): number {
  if (typeof target !== "string") {
    throw new SetEditListError(
      "There is nothing to expect of something that this request adds itself",
    );
  }
  return rows.findIndex(({ id }) => id === asStored(target));
}

/** Refuses with the first field that is not as expected. */
function assertSame<Expect extends SetItemExpect | SetEffectExpect>(
  expect: Expect,
  stored: { readonly [Field in keyof Required<Expect>]: unknown },
): void {
  const different = Object.entries(expect).find(
    ([field, value]) =>
      value !== undefined &&
      comparable(field, value) !== comparable(field, stored[field as keyof Expect]),
  );
  if (different) throw new SetChangedError(different[0]);
}

/** Refuses where `after` and `before` are not next to each other. */
function assertPlace(
  { items }: PlanSource,
  { after, before }: Pick<Extract<SetEdit, { op: "addItem" }>, "after" | "before">,
  /** An item that is on its way there, and so not in between. */
  moved?: SetEditTarget,
): void {
  if (before === undefined) return;
  if (after === undefined || (after !== null && typeof after !== "string")) {
    throw new SetEditListError(
      "What an item comes before can only be given with the id of the one it comes after, or null",
    );
  }
  const idOf = (target: SetEditTarget | null | undefined) =>
    typeof target === "string" ? asStored(target) : null;
  // To after itself is no place at all, and is refused as that further on.
  if (after !== null && idOf(after) === idOf(moved)) return;

  const order = [null, ...items.map(({ id }) => id).filter((id) => id !== idOf(moved)), null];
  const at = order.indexOf(idOf(after));
  if (at === -1 || order[at + 1] !== idOf(before)) throw new SetChangedError("before");
}

/** A value as it is stored, whatever way it was sent, and in one order. */
function comparable(field: string, value: unknown): string {
  if (typeof value === "number") return String(toStoredSeconds(value));
  if (typeof value === "string" && field.endsWith("Id")) return asStored(value);
  if (Array.isArray(value)) return value.map(asStored).sort().join();
  return canonicalJson(value);
}

/* ------------------------------------------------------ the set as edited -- */

class Draft {
  readonly writes: RowWrite[] = [];
  readonly ids = new Map<string, string>();

  /** In running order. */
  private readonly order: Array<{ readonly id: string; readonly rank: string }>;
  private readonly trims: Map<string, SetItemTrim>;
  private readonly effects: Map<string, { readonly kind: string; readonly setItemId: string }>;
  /** The refs that name an effect. The rest name an item. */
  private readonly effectRefs = new Set<string>();

  constructor(
    { items, effects }: PlanSource,
    private readonly tracks: ReadonlySet<string>,
  ) {
    this.order = items.map(({ id, rank }) => ({ id, rank }));
    this.trims = new Map(items.map((item) => [item.id, trimOf(item)]));
    this.effects = new Map(effects.map(({ id, kind, setItemId }) => [id, { kind, setItemId }]));
  }

  get effectCount(): number {
    return this.effects.size;
  }

  has(id: string): boolean {
    return this.trims.has(id) || this.effects.has(id);
  }

  apply(edit: SetEdit): void {
    switch (edit.op) {
      case "addItem":
        return this.addItem(edit);
      case "updateItem": {
        const id = this.existingItem(edit.itemId);
        const trim = checkedTrim(edit.changes, this.trims.get(id)!);
        this.trims.set(id, trim);
        this.writes.push({
          kind: "update-item",
          id,
          fields: { notes: edit.changes.notes, ...trim },
        });
        return;
      }
      case "removeItem":
        return this.removeItem(this.existingItem(edit.itemId));
      case "moveItem":
        return this.moveItem(edit);
      case "addEffect": {
        const id = newId();
        const effect = newEffect(edit.effect, this.existingItem(edit.effect.setItemId));
        this.name(edit.ref, id, "effect");
        this.effects.set(id, effect);
        this.writes.push({ kind: "insert-effect", effect: { ...effect, id } });
        return;
      }
      case "updateEffect":
        return this.updateEffect(edit);
      case "removeEffect": {
        const id = this.existingEffect(edit.effectId);
        this.effects.delete(id);
        this.writes.push({ kind: "delete-effect", id });
        return;
      }
    }
  }

  private addItem({ ref, item, after }: Extract<SetEdit, { op: "addItem" }>): void {
    const trackId = asStored(item.trackId);
    if (!this.tracks.has(trackId)) throw new TrackNotInWorkspaceError();
    const trim = checkedTrim(item, UNTRIMMED);
    const position = after === undefined ? item.position : this.placeAfter(after, this.order);

    const id = newId();
    this.name(ref, id, "item");
    this.place({ id, rank: rankAt(this.ranks(), position) });
    this.trims.set(id, trim);
    const { rank } = this.order.find((row) => row.id === id)!;
    this.writes.push({
      kind: "insert-item",
      item: { id, trackId, rank, notes: item.notes, ...trim },
    });
  }

  private moveItem({ itemId, toIndex, after }: Extract<SetEdit, { op: "moveItem" }>): void {
    const id = this.existingItem(itemId);
    const from = this.order.findIndex((row) => row.id === id);
    const others = this.order.toSpliced(from, 1);
    if (after != null && this.idOf(after, "item") === id) {
      throw new SetEditListError("An item cannot be moved to right after itself");
    }
    const to = after === undefined ? toIndex! : this.placeAfter(after, others);
    const rank = rankForMove(this.ranks(), from, to);

    this.order.splice(from, 1);
    this.place({ id, rank });
    this.writes.push({ kind: "update-item", id, fields: { rank } });
  }

  private removeItem(id: string): void {
    this.order.splice(
      this.order.findIndex((row) => row.id === id),
      1,
    );
    this.trims.delete(id);
    // As the database does, in the same statement.
    for (const [effectId, { setItemId }] of this.effects) {
      if (setItemId === id) this.effects.delete(effectId);
    }
    this.writes.push({ kind: "delete-item", id });
  }

  private updateEffect(edit: Extract<SetEdit, { op: "updateEffect" }>): void {
    const id = this.existingEffect(edit.effectId);
    const effect = this.effects.get(id)!;
    const { setItemId: target, ...fields } = edit.changes;
    if (fields.params !== undefined) assertParamsOfKind(effect.kind, fields.params);
    const setItemId = target === undefined ? undefined : this.existingItem(target);

    if (setItemId !== undefined) this.effects.set(id, { ...effect, setItemId });
    this.writes.push({ kind: "update-effect", id, patch: { ...fields, setItemId } });
  }

  /* ------------------------------------------------------------- places -- */

  private ranks(): string[] {
    return this.order.map(({ rank }) => rank);
  }

  /** Puts a row where its rank has it. */
  private place(row: { readonly id: string; readonly rank: string }): void {
    const at = this.order.findIndex(({ rank }) => rank > row.rank);
    this.order.splice(at === -1 ? this.order.length : at, 0, row);
  }

  /** The index right after an item of `order`, or the first one for null. */
  private placeAfter(
    after: SetEditTarget | null,
    order: ReadonlyArray<{ readonly id: string }>,
  ): number {
    if (after === null) return 0;
    const id = this.existingItem(after);
    return order.findIndex((row) => row.id === id) + 1;
  }

  /* --------------------------------------------------------------- rows -- */

  private existingItem(target: SetEditTarget): string {
    const id = this.idOf(target, "item");
    if (!this.trims.has(id)) throw new SetItemNotFoundError(id);
    return id;
  }

  private existingEffect(target: SetEditTarget): string {
    const id = this.idOf(target, "effect");
    if (!this.effects.has(id)) throw new SetEffectNotFoundError(id);
    return id;
  }

  private idOf(target: SetEditTarget, what: "item" | "effect"): string {
    if (typeof target === "string") return asStored(target);
    const id = this.ids.get(target.ref);
    if (id === undefined || this.effectRefs.has(target.ref) !== (what === "effect")) {
      throw new SetEditListError(
        `No earlier edit in this request adds an ${what} with the ref ${JSON.stringify(target.ref)}`,
      );
    }
    return id;
  }

  private name(ref: string | undefined, id: string, what: "item" | "effect"): void {
    if (ref === undefined) return;
    if (this.ids.has(ref)) {
      throw new SetEditListError(`The ref ${JSON.stringify(ref)} is given twice in this request`);
    }
    this.ids.set(ref, id);
    if (what === "effect") this.effectRefs.add(ref);
  }
}

/* --------------------------------------------------------------- the limit -- */

/**
 * Checked on what the whole list leaves, so that a list which takes effects off
 * as well may add to a set that is full. It is the edit that adds the first one
 * too many that is refused, and only an edit that adds can be.
 */
function assertRoomForEffects(count: number, edits: readonly SetEdit[]): void {
  const adding = edits.flatMap(({ op }, index) => (op === "addEffect" ? [index] : []));
  const tooMany = count - MAX_EFFECTS_PER_SET;
  if (tooMany <= 0 || adding.length === 0) return;
  throw new SetEditsRefusedError(
    new SetEffectLimitError(MAX_EFFECTS_PER_SET),
    adding[Math.max(0, adding.length - tooMany)]!,
  );
}
