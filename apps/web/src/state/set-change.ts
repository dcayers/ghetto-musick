/**
 * The arithmetic of edits to the set: its songs, and the effects on them.
 *
 * An edit says of each row it touched what was there and what is there instead,
 * and only in the fields that it changed. So the same few questions answer for
 * an edit, its undo and its redo: does it still fit what is there (`holds`),
 * what comes of it (`applied`), what has the server to be told (`editsFor`), and
 * has it been told already (`madeBy`).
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

/** The server rounds the times that it stores. */
const isSame = (a: unknown, b: unknown): boolean => {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < 0.01;
  if (typeof a === "object" && typeof b === "object" && a !== null && b !== null) {
    return Object.entries(a).every(([name, value]) => isSame(value, (b as typeof a)[name as never]));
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
    // Where it was put is not to be changed, only where it came from.
    const order = {
      from: withPlaces(row.order.from, null),
      to: withPlaces(row.order.to, row.id),
    };
    return { ...row, order };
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
 * Each row that is there says how it was last seen, so that nothing another
 * window has done to it goes unnoticed. A row that is made is named by the id it
 * has here, and the server's answer gives the one that it got.
 *
 * Effects are moved off a song before it is taken out, because it takes what is
 * on it along.
 */
export function editsFor(
  change: SetChange,
  there: SetRows,
  rowOf: (effectId: string) => string,
): readonly SetEdit[] {
  const wanted = applied(change, there);
  const isThere = new Set(there.items.map(({ id }) => id));
  const isWanted = new Set(wanted.items.map(({ id }) => id));
  const target = (id: string): Target => (isThere.has(id) ? id : { ref: id });
  const placeOf = (id: string): Target | null => {
    const previous = wanted.items[wanted.items.findIndex((item) => item.id === id) - 1];
    return previous === undefined ? null : target(previous.id);
  };
  const lastSeen = (id: string) => {
    const at = there.items.findIndex((item) => item.id === id);
    const { inSeconds = null, outSeconds = null, notes } = there.items[at]!;
    return {
      inSeconds,
      outSeconds,
      notes: notes ?? null,
      nextItemId: there.items[at + 1]?.id ?? null,
      effectIds: there.effects.flatMap((effect) =>
        effect.setItemId === id ? [rowOf(effect.id)] : [],
      ),
    };
  };

  const songs = wanted.items.flatMap((item): readonly SetEdit[] => {
    const { id, trackId, notes, inSeconds = null, outSeconds = null } = item;
    if (!isThere.has(id)) {
      const song = {
        trackId,
        ...((notes ?? null) === null ? {} : { notes: notes! }),
        ...(inSeconds === null ? {} : { inSeconds }),
        ...(outSeconds === null ? {} : { outSeconds }),
      };
      return [{ op: "addItem", ref: id, item: song, after: placeOf(id) }];
    }
    const seen = lastSeen(id);
    const changes = {
      ...(notes === seen.notes || (notes ?? null) === seen.notes ? {} : { notes: notes ?? null }),
      ...(inSeconds === seen.inSeconds ? {} : { inSeconds }),
      ...(outSeconds === seen.outSeconds ? {} : { outSeconds }),
    };
    return Object.keys(changes).length === 0
      ? []
      : [{ op: "updateItem", itemId: id, changes, expect: seen }];
  });

  const effects = change.effects.flatMap(({ id }): readonly SetEdit[] => {
    const row = there.effects.find((effect) => effect.id === id);
    const effect = wanted.effects.find((other) => other.id === id);
    if (effect === undefined) {
      if (row === undefined || !isWanted.has(row.setItemId)) return [];
      return [{ op: "removeEffect", effectId: rowOf(id), expect: placeAndSettings(row) }];
    }
    const setItemId = target(effect.setItemId);
    if (row === undefined) {
      const { kind } = effect;
      // `kind` and `params` come off one effect, so they belong together.
      const made = { ...placeAndSettings(effect), setItemId, kind };
      return [{ op: "addEffect", ref: id, effect: made } as SetEdit];
    }
    const patch = difference(row, effect);
    if (patch === null) return [];
    const changes = { ...patch, ...(patch.setItemId === undefined ? {} : { setItemId }) };
    return [{ op: "updateEffect", effectId: rowOf(id), changes, expect: placeAndSettings(row) }];
  });

  const moves = change.items.flatMap(({ id, from, to, order }): readonly SetEdit[] => {
    if (!from || !to || order === null) return [];
    const isMoved =
      wanted.items.findIndex((item) => item.id === id) !==
      there.items.findIndex((item) => item.id === id);
    return isMoved ? [{ op: "moveItem", itemId: id, after: placeOf(id), expect: lastSeen(id) }] : [];
  });
  const removals = there.items.flatMap(({ id }): readonly SetEdit[] =>
    isWanted.has(id) ? [] : [{ op: "removeItem", itemId: id, expect: lastSeen(id) }],
  );
  return [...songs, ...effects, ...moves, ...removals];
}

const placeAndSettings = ({ setItemId, startSeconds, durationSeconds, params }: SetEffect) => ({
  setItemId,
  startSeconds,
  durationSeconds,
  params,
});

/**
 * Whether a change has been made to a set that was `there`, given the set as it
 * is `now`: a request can have arrived without its answer having come back.
 * Resolves to the row that each new one got, or to null when it is not so.
 */
export function madeBy(
  change: SetChange,
  there: SetRows,
  now: SetRows,
): ReadonlyMap<string, string> | null {
  const wanted = applied(change, there);
  const got = new Map<string, string>();
  const rowOf = (id: string | null) => (id === null ? null : (got.get(id) ?? id));
  const isNews = (id: string, rows: readonly { readonly id: string }[]) =>
    !rows.some((row) => row.id === id) && ![...got.values()].includes(id);
  const [asked, are] = [wanted, now].map(({ items }) => items.map(({ id }) => id)) as [
    string[],
    string[],
  ];

  for (const { id, to, order } of change.items) {
    if (to === null) {
      if (are.includes(id)) return null;
      continue;
    }
    const at = asked.indexOf(id);
    if (there.items.some((item) => item.id === id)) {
      const here = now.items.find((item) => item.id === id);
      if (here === undefined || !says(here, to)) return null;
      if (order !== null && before(are, asked, id) !== before(asked, are, id)) return null;
      continue;
    }
    const after = rowOf(asked[at - 1] ?? null);
    const row = now.items.find(
      (item, index) =>
        isNews(item.id, there.items) &&
        (are[index - 1] ?? null) === after &&
        says(item, whole(wanted.items[at]!)),
    );
    if (row === undefined) return null;
    got.set(id, row.id);
  }
  for (const { id, to } of change.effects) {
    const here = now.effects.find((effect) => effect.id === id);
    if (to === null) {
      if (here !== undefined) return null;
      continue;
    }
    const setItemId = to.setItemId === undefined ? {} : { setItemId: rowOf(to.setItemId)! };
    const effect = { ...to, ...setItemId } as Partial<SetEffect>;
    if (there.effects.some((other) => other.id === id)) {
      if (here === undefined || !says(here, effect)) return null;
      continue;
    }
    const row = now.effects.find(
      (other) => isNews(other.id, there.effects) && says(other, effect),
    );
    if (row === undefined) return null;
    got.set(id, row.id);
  }
  return got;
}
