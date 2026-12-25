/**
 * The arithmetic of edits to the set: its songs, and the effects on them.
 *
 * An edit says of each row it touched what was there and what is there instead,
 * and only in the fields that it changed. So the same few questions answer for
 * an edit, its undo and its redo: does it still fit what is there (`holds`),
 * what comes of it (`applied`), and what has the server to be told (`editsFor`).
 *
 * Nothing here knows of a store or of a request. Rows go by the ids they have
 * on screen: see `named`.
 */

import type { EffectPatch, SetEffect } from "../lib/set-effects-api.js";
import type { SetEdit } from "../lib/set-api.js";
import type { WorkspaceSetItem } from "../lib/workspace-data.js";
import {
  applyRows,
  followedRows,
  idNow,
  indexAfter,
  type EditChange,
  type HistoryEntry,
  type RowChange,
} from "./workspace.js";

/** The songs of a set in order, and every effect on them. */
export interface SetRows {
  readonly items: readonly WorkspaceSetItem[];
  readonly effects: readonly SetEffect[];
}

/** What an edit did to the set. */
export type SetChange = Pick<EditChange, "items" | "effects">;

/* ---------------------------------------------------------------- rows -- */

/** Settings are flat objects of numbers and one word. */
export function sameParams(a: SetEffect["params"], b: SetEffect["params"]): boolean {
  if (a === b) return true;
  const other = b as Record<string, unknown>;
  return Object.entries(a).every(([key, value]) => other[key] === value);
}

/** The fields an edit can change that are not what they were; null when none is. */
export function difference(from: SetEffect, to: SetEffect): EffectPatch | null {
  const patch: EffectPatch = {
    ...(from.setItemId === to.setItemId ? {} : { setItemId: to.setItemId }),
    ...(from.startSeconds === to.startSeconds ? {} : { startSeconds: to.startSeconds }),
    ...(from.durationSeconds === to.durationSeconds ? {} : { durationSeconds: to.durationSeconds }),
    ...(sameParams(from.params, to.params) ? {} : { params: to.params }),
  };
  return Object.keys(patch).length === 0 ? null : patch;
}

/**
 * One effect going from one state to another. Null is no effect.
 *
 * Its place on another song is a place as a whole: a time means nothing without
 * the song that it is a time in.
 */
export function effectChange(
  effectId: string,
  from: SetEffect | null,
  to: SetEffect | null,
): RowChange<SetEffect> {
  if (from === null || to === null) return { id: effectId, from, to, order: null };
  const isMoved = from.setItemId !== to.setItemId;
  const names = new Set([
    ...Object.keys(difference(from, to) ?? {}),
    ...(isMoved ? ["startSeconds", "durationSeconds"] : []),
  ]);
  const pick = (effect: SetEffect) =>
    Object.fromEntries(Object.entries(effect).filter(([name]) => names.has(name)));
  return { id: effectId, from: pick(from), to: pick(to), order: null };
}

let newSeq = 0;

/** What an effect that is made here is called, whatever row it comes to have. */
export function newEffectId(): string {
  newSeq += 1;
  return `new-effect-${newSeq}`;
}

/** The server rounds the times that it stores to a thousandth. Settings are kept as they are. */
const isSame = (a: unknown, b: unknown): boolean => {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < 0.001;
  if (typeof a === "object" && typeof b === "object" && a !== null && b !== null) {
    return sameParams(a as SetEffect["params"], b as SetEffect["params"]);
  }
  return (a ?? null) === (b ?? null);
};

/** What the server gives a row besides what was asked for. */
const GIVEN = new Set(["id", "setId", "createdAt", "updatedAt"]);

/** Whether a row says all of this, as near as the server stores times. */
const says = <Row extends object>(row: Row, fields: Partial<Row>): boolean =>
  Object.entries(fields).every(
    ([name, value]) => GIVEN.has(name) || isSame(value, row[name as keyof Row]),
  );

/** A song with every point and note it can have, whether it was given one or not. */
const whole = (song: Partial<WorkspaceSetItem>): Partial<WorkspaceSetItem> => ({
  notes: null,
  inSeconds: null,
  outSeconds: null,
  ...song,
});

/** Whether two versions of the set say the same. */
export const isSameSet = (a: SetRows, b: SetRows): boolean =>
  a.items.length === b.items.length &&
  a.effects.length === b.effects.length &&
  a.items.every((item, index) => {
    const other = b.items[index]!;
    return item.id === other.id && says(other, whole(item));
  }) &&
  a.effects.every((effect) => {
    const other = b.effects.find(({ id }) => id === effect.id);
    return other !== undefined && says(other, effect);
  });

/* -------------------------------------------------------------- changes -- */

/** A change by the ids that its rows have now: see `idNow`. */
export function named({ items, effects }: SetChange): SetChange {
  const onSongNow = (row: Partial<SetEffect> | null): Partial<SetEffect> | null =>
    row?.setItemId === undefined
      ? row
      : ({ ...row, setItemId: idNow(row.setItemId) } as Partial<SetEffect>);
  return {
    items: items.map((row) => ({
      ...row,
      id: idNow(row.id),
      order: row.order && { from: row.order.from.map(idNow), to: row.order.to.map(idNow) },
    })),
    effects: effects.map((row) => ({ ...row, from: onSongNow(row.from), to: onSongNow(row.to) })),
  };
}

const turned = <Row>({ id, from, to, order }: RowChange<Row>): RowChange<Row> => ({
  id,
  from: to,
  to: from,
  order: order && { from: order.to, to: order.from },
});

/** The songs that are not where they were on screen, now that a change to them is taken back. */
export const straysOf = ({ items }: SetChange): readonly RowChange<WorkspaceSetItem>[] =>
  items.filter(({ from, order }) => from !== null && order !== null);

/** The songs that are astray after one more change, that stands or is taken back too. */
export function straysAfter(
  strays: readonly RowChange<WorkspaceSetItem>[],
  change: SetChange,
  isStanding: boolean,
): readonly RowChange<WorkspaceSetItem>[] {
  const own = straysOf(change);
  const left = isStanding
    ? strays.filter(({ id }) => !own.some((row) => row.id === id))
    : [...strays, ...own];
  // They are found by the order that the set is in by then.
  const order = change.items.find((row) => row.order !== null)?.order;
  if (order == null) return left;
  const from = isStanding ? order.to : order.from;
  return left.map((row) => ({ ...row, order: { from, to: row.order!.to } }));
}

/**
 * A change that was made while songs were gone, or somewhere else, that are where
 * they were after all. They have their place in its orders again. Without that,
 * taking back a move would put the song between the two parts of another one that
 * were not joined.
 */
export function withPlacesFor(
  strays: readonly RowChange<WorkspaceSetItem>[],
  change: SetChange,
): SetChange {
  if (strays.length === 0) return change;
  const withPlaces = (ids: readonly string[], itself: string | null): readonly string[] =>
    strays.reduce((all, { id, to, order }) => {
      if (id === itself || (to === null) === all.includes(id)) return all;
      const others = all.filter((other) => other !== id);
      return others.toSpliced(indexAfter(others, order!.from, id), 0, id);
    }, ids);
  const items = change.items.map((row) => {
    if (row.order === null) return row;
    // Where it was put is not to be changed, only where it came from. All of the
    // others stay in the order that they were in.
    const from = withPlaces(row.order.from, null);
    const others = from.filter((id) => id !== row.id);
    const at = indexAfter(others, withPlaces(row.order.to, row.id), row.id);
    const to = row.to === null ? others : others.toSpliced(at, 0, row.id);
    return { ...row, order: { from, to } };
  });
  return { ...change, items };
}

/** What takes a change back. */
export const inverse = ({ items, effects }: SetChange): SetChange => ({
  items: items.map(turned),
  effects: effects.map(turned),
});

/** The set with a change made to it. What is on a song that is not in it has gone with it. */
export function applied(change: SetChange, { items, effects }: SetRows): SetRows {
  const songs = applyRows(items, change.items, "to");
  const isIn = new Set(songs.map(({ id }) => id));
  const next = applyRows(effects, change.effects, "to");
  return { items: songs, effects: next.filter(({ setItemId }) => isIn.has(setItemId)) };
}

/** What a song comes after, of the songs that are in both of two orders. */
function before(ids: readonly string[], others: readonly string[], id: string): string | null {
  const known = ids.filter((other) => others.includes(other));
  return known[known.indexOf(id) - 1] ?? null;
}

const isInPlace = (ids: readonly string[], order: readonly string[], id: string): boolean =>
  before(ids, order, id) === before(order, ids, id);

/**
 * Whether what a change starts from is what is there. One that does not hold was
 * made to something else than there is now, and doing it would take away what has
 * been done to that since.
 */
export function holds(change: SetChange, { items, effects }: SetRows): boolean {
  const known = new Set(change.effects.map(({ id }) => id));
  const songs = new Set(applyRows(items, change.items, "to").map(({ id }) => id));
  // Where a song is cut in two, the effects after that are to go to the second part.
  const second = change.items.find(({ from }) => from === null)?.to;
  const isOnFirst = ({ setItemId, startSeconds }: SetEffect): boolean =>
    change.items.every(
      ({ id, to }) =>
        id !== setItemId ||
        second?.inSeconds == null ||
        !isSame(to?.outSeconds, second.inSeconds) ||
        startSeconds < second.inSeconds,
    );
  return (
    effects.every((effect) => known.has(effect.id) || isOnFirst(effect)) &&
    change.items.every(({ id, from, to, order }) => {
      const here = items.find((item) => item.id === id);
      if (from === null || here === undefined) return from === null && here === undefined;
      if (to !== null) {
        return (
          says(here, from) &&
          (order === null || isInPlace(items.map((item) => item.id), order.from, id))
        );
      }
      // An effect that it does not know of would go with the song.
      const isAlone = effects.every((effect) => effect.setItemId !== id || known.has(effect.id));
      return isAlone && says(here, whole(from));
    }) &&
    change.effects.every(({ id, from, to }) => {
      const here = effects.find((effect) => effect.id === id);
      if (to?.setItemId !== undefined && !songs.has(to.setItemId)) return false;
      if (from === null || here === undefined) return from === null && here === undefined;
      return says(here, from);
    })
  );
}

/** Two changes to the same fields as one: from before the first to after the last. */
export const sentAsOne = (a: SetChange, b: SetChange): SetChange => ({
  items: followedRows(a.items, b.items),
  effects: followedRows(a.effects, b.effects),
});

/* -------------------------------------------------------------- history -- */

/** The names of the settings a change to an effect is about, as one string to compare. */
function settingsOf({ from, to }: RowChange<SetEffect>): string {
  const before: Record<string, unknown> = { ...from?.params };
  return Object.entries({ ...to?.params })
    .filter(([name, value]) => before[name] !== value)
    .map(([name]) => name)
    .join();
}

/**
 * Whether two steps are the same edit to the same effects, made again. A held
 * arrow key nudges an effect many times, and one Cmd-Z takes it back to where it
 * was. Never one that added or removed any. Two of an effect's settings are two
 * edits, however soon one follows the other.
 */
export function isSameEffectEdit(previous: HistoryEntry, entry: HistoryEntry): boolean {
  const [first, last] = [previous.change, entry.change];
  if (previous.kind !== entry.kind || first.items.length + last.items.length > 0) return false;
  return (
    first.effects.length > 0 &&
    first.effects.length === last.effects.length &&
    first.effects.every((row) => {
      const next = last.effects.find(({ id }) => id === row.id);
      return row.from && row.to && next?.from && next.to && settingsOf(row) === settingsOf(next);
    })
  );
}

/* ------------------------------------------------------------- requests -- */

type Target = string | { readonly ref: string };

/**
 * What the server has to be told for a change to a set that it has as `there`.
 *
 * Each edit says how what it changes was last seen, so that nothing another window
 * has done to that is written over: the points of a song that is trimmed, the place
 * of an effect that is moved. What it leaves alone may be another by now, and both
 * changes stand. A song that is cut in two, made one of two parts or taken out says
 * all that there is to say of it. A place is one between two songs, and both are
 * named.
 *
 * A row that is made is named by the id it has here, and the server's answer gives
 * the one that it got.
 *
 * Effects are moved off a song before it is taken out, because it takes what is
 * on it along.
 */
export function editsFor(
  change: SetChange,
  there: SetRows,
  rowOf: (effectId: string) => string,
  areEffectsKnown: boolean,
): readonly SetEdit[] {
  const wanted = applied(change, there);
  const isThere = new Set(there.items.map(({ id }) => id));
  const isWanted = new Set(wanted.items.map(({ id }) => id));
  const target = (id: string): Target => (isThere.has(id) ? id : { ref: id });
  const placeOf = (id: string) => {
    const previous = wanted.items[wanted.items.findIndex((item) => item.id === id) - 1]?.id;
    if (previous !== undefined && !isThere.has(previous)) return { after: target(previous) };
    const others = there.items.filter((item) => item.id !== id);
    const next = others[others.findIndex((item) => item.id === previous) + 1];
    return { after: previous ?? null, before: next?.id ?? null };
  };
  // More than a change to one row, or the end of it.
  const isWhole = change.items.some(({ from, to }) => from === null || to === null);
  // A part goes into another, and what another window did to it goes nowhere.
  const isJoin =
    change.items.some(({ to }) => to === null) && change.items.some(({ from, to }) => from && to);
  const pointsOf = (id: string) => {
    const { inSeconds = null, outSeconds = null } = there.items.find((item) => item.id === id)!;
    return { inSeconds, outSeconds };
  };
  const nextOf = (id: string) => ({
    nextItemId: there.items[there.items.findIndex((item) => item.id === id) + 1]?.id ?? null,
  });
  const lastSeen = (id: string) => ({
    ...pointsOf(id),
    ...nextOf(id),
    notes: there.items.find((item) => item.id === id)!.notes ?? null,
    ...(areEffectsKnown && {
      effectIds: there.effects.flatMap((on) => (on.setItemId === id ? [rowOf(on.id)] : [])),
    }),
  });

  const songs = wanted.items.flatMap((item): readonly SetEdit[] => {
    const { id, trackId, inSeconds = null, outSeconds = null } = item;
    const notes = item.notes ?? null;
    if (!isThere.has(id)) {
      const song = {
        trackId,
        ...(notes === null ? {} : { notes }),
        ...(inSeconds === null ? {} : { inSeconds }),
        ...(outSeconds === null ? {} : { outSeconds }),
      };
      return [{ op: "addItem", ref: id, item: song, ...placeOf(id) }];
    }
    const seen = lastSeen(id);
    const changes = {
      ...(notes === seen.notes ? {} : { notes }),
      ...(inSeconds === seen.inSeconds ? {} : { inSeconds }),
      ...(outSeconds === seen.outSeconds ? {} : { outSeconds }),
    };
    if (Object.keys(changes).length === 0) return [];
    const expect = isWhole ? seen : pointsOf(id);
    return [{ op: "updateItem", itemId: id, changes, expect }];
  });

  const effects = change.effects.flatMap(({ id }): readonly SetEdit[] => {
    const row = there.effects.find((effect) => effect.id === id);
    const effect = wanted.effects.find((other) => other.id === id);
    if (effect === undefined) {
      if (row === undefined || !(isJoin || isWanted.has(row.setItemId))) return [];
      const expect = { ...placeIn(row), params: row.params };
      return [{ op: "removeEffect", effectId: rowOf(id), expect }];
    }
    const setItemId = target(effect.setItemId);
    if (row === undefined) {
      const { kind, params } = effect;
      const made = { ...placeIn(effect), setItemId, kind, params };
      const expect = isThere.has(effect.setItemId) ? { expect: pointsOf(effect.setItemId) } : {};
      // `kind` and `params` come off one effect, so they belong together.
      return [{ op: "addEffect", ref: id, effect: made, ...expect } as SetEdit];
    }
    const patch = difference(row, effect);
    if (patch === null) return [];
    const changes = { ...patch, ...(patch.setItemId === undefined ? {} : { setItemId }) };
    const { params, ...place } = patch;
    const expect = {
      ...(isWhole || Object.keys(place).length > 0 ? placeIn(row) : {}),
      ...(isWhole || params !== undefined ? { params: row.params } : {}),
    };
    return [{ op: "updateEffect", effectId: rowOf(id), changes, expect }];
  });
  // How a song was last seen that effects are moved onto, which only an edit to the
  // song itself can say. A cut has said it of both of them.
  const hosts = effects.flatMap((edit) =>
    edit.op === "updateEffect" && !isWhole ? (edit.changes.setItemId ?? []) : [],
  ) as readonly string[];
  const hostsSeen = [...new Set(hosts)].map((id): SetEdit => {
    const seen = pointsOf(id);
    return { op: "updateItem", itemId: id, changes: seen, expect: seen };
  });
  // Where the effects are that a cut leaves on the first part: past it, they would
  // not be heard any more. Also one that the change names and has nothing to do to.
  const told = new Set(effects.map((edit) => ("effectId" in edit ? edit.effectId : null)));
  const isCut = songs.some(({ op }) => op === "addItem");
  const cut = songs.flatMap((edit) => (edit.op === "updateItem" && isCut ? [edit.itemId] : []));
  const leftSeen = there.effects
    .filter(({ id, setItemId }) => cut.includes(setItemId) && !told.has(rowOf(id)))
    .map((effect): SetEdit => {
      const seen = placeIn(effect);
      return { op: "updateEffect", effectId: rowOf(effect.id), changes: seen, expect: seen };
    });

  const moves = change.items.flatMap(({ id, from, to, order }): readonly SetEdit[] => {
    if (!from || !to || order === null) return [];
    const isMoved =
      wanted.items.findIndex((item) => item.id === id) !==
      there.items.findIndex((item) => item.id === id);
    return isMoved ? [{ op: "moveItem", itemId: id, ...placeOf(id), expect: nextOf(id) }] : [];
  });
  const removals = there.items.flatMap(({ id }): readonly SetEdit[] =>
    isWanted.has(id) ? [] : [{ op: "removeItem", itemId: id, expect: lastSeen(id) }],
  );
  return [...hostsSeen, ...leftSeen, ...songs, ...effects, ...moves, ...removals];
}

const placeIn = ({ setItemId, startSeconds, durationSeconds }: SetEffect) => ({
  setItemId,
  startSeconds,
  durationSeconds,
});
