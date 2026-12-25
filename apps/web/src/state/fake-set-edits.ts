import { SetEditsError, type SetContents, type SetEdit, type SetEditsResult } from "../lib/set-api.js";
import type { SetEffect } from "../lib/set-effects-api.js";
import type { WorkspaceSet } from "../lib/workspace-data.js";

/**
 * `POST /v1/sets/{setId}/edits` for the tests: a list of edits is done whole or
 * not at all, only to a set that is as the list expects it, and once for a key
 * (ADR-0020).
 *
 * It gives new rows back and never changes one that it was given, because a
 * store that was handed a row must not see it change.
 */

export interface SongRow {
  readonly id: string;
  readonly trackId: string;
  readonly notes: string | null;
  readonly inSeconds: number | null;
  readonly outSeconds: number | null;
}

export interface SetRow {
  readonly name: string;
  readonly version: number;
  readonly songs: readonly SongRow[];
  readonly clips: readonly SetEffect[];
  /** What was said of the lists that were done, by their keys. */
  readonly answered?: ReadonlyMap<string, Pick<SetEditsResult, "ids" | "removed">>;
  /** Tracks that have left the library, which no song can be put in the set of. */
  readonly lacking?: readonly string[];
}

/** The most effects that a set can hold, and the most edits that a list can. */
export const MAX_CLIPS = 500;
const MAX_EDITS = 1_000;

/** Times are stored to the thousandth of a second. */
export const stored = (seconds: number | null | undefined): number | null =>
  seconds == null ? null : Math.round(seconds * 1000) / 1000;

/** The set as every route answers with it. */
export const contentsOf = (
  id: string,
  { name, version, songs, clips }: SetRow,
): SetContents =>
  ({
    set: { id, name, version, targetBpm: null, targetKey: null },
    items: songs.map((song) => ({
      ...song,
      track: {
        id: song.trackId,
        title: `Song ${song.trackId.toUpperCase()}`,
        artists: [],
        tags: [],
      },
    })),
    effects: [...clips],
  }) as unknown as SetContents;

let made = 0;

/** A time that is later each time it is asked for: effects are stacked by it. */
export function nextMoment(): string {
  made += 1;
  return new Date(1_700_000_000_000 + made * 1000).toISOString();
}

export function editSetRow(
  setId: string,
  set: SetRow,
  key: string,
  edits: readonly SetEdit[],
): { readonly set: SetRow; readonly answer: SetEditsResult } {
  const before = set.answered?.get(key);
  if (before !== undefined) {
    return { set, answer: { ...contentsOf(setId, set), ...before, repeated: true } };
  }
  const fail = (status: number, code: string, message: string, index: number | null, field?: string): never => {
    throw new SetEditsError(message, status, code, index, field ?? null, contentsOf(setId, set));
  };
  const changed = (index: number, field: string) =>
    fail(409, "changed", "The set has changed since it was last read. Nothing was saved.", index, field);

  if (edits.length > MAX_EDITS) fail(400, "invalid-edit", "Too many edits.", null);
  edits.forEach((edit, index) => {
    if ("before" in edit && edit.before !== undefined) {
      if (edit.after === undefined || typeof edit.after === "object" && edit.after !== null) {
        fail(422, "invalid-edit", "No place between a new song and another.", index);
      }
      const others = set.songs.map(({ id }) => id).filter((id) => !("itemId" in edit) || id !== edit.itemId);
      const order = [null, ...others, null];
      const at = order.indexOf(edit.after as string | null);
      if (at === -1 || order[at + 1] !== edit.before) changed(index, "before");
    }
    if (!("expect" in edit) || edit.expect === undefined) return;
    const isSong = !("effectId" in edit);
    const id = "effect" in edit ? edit.effect.setItemId : isSong ? edit.itemId : edit.effectId;
    if (typeof id !== "string") fail(422, "invalid-edit", "Nothing to expect of a new row.", index);
    const at = set.songs.findIndex((song) => song.id === id);
    const row = isSong ? set.songs[at] : set.clips.find((clip) => clip.id === id);
    if (row === undefined) return changed(index, isSong ? "itemId" : "effectId");
    const seen: Record<string, unknown> = {
      ...row,
      nextItemId: set.songs[at + 1]?.id ?? null,
      effectIds: set.clips.flatMap((clip) => (clip.setItemId === id ? [clip.id] : [])),
    };
    const plain = (value: unknown): string => {
      if (typeof value === "number") return String(stored(value));
      if (Array.isArray(value)) return [...value].sort().join();
      if (typeof value === "object" && value !== null) {
        return JSON.stringify(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
      }
      return JSON.stringify(value);
    };
    for (const [field, value] of Object.entries(edit.expect)) {
      if (plain(value) !== plain(seen[field])) changed(index, field);
    }
  });

  const songs = [...set.songs];
  let clips = [...set.clips];
  const ids: Record<string, string> = {};
  edits.forEach((edit, index) => {
    const idOf = (target: unknown): string => {
      if (typeof target === "string") return target;
      const { ref } = target as { ref: string };
      return ids[ref] ?? fail(422, "invalid-edit", `Nothing has the ref ${ref}.`, index)!;
    };
    const placeOf = (target: unknown): number => {
      const at = songs.findIndex(({ id }) => id === idOf(target));
      if (at === -1) fail(404, "not-found", "Set item not found", index);
      return at;
    };
    const clipAt = (target: unknown): number => {
      const at = clips.findIndex(({ id }) => id === idOf(target));
      if (at === -1) fail(404, "not-found", "Effect not found", index);
      return at;
    };
    const after = (target: unknown): number => (target === null ? 0 : placeOf(target) + 1);
    const trimmed = (song: SongRow): SongRow => {
      const { inSeconds, outSeconds } = song;
      if (outSeconds !== null && outSeconds - (inSeconds ?? 0) < 1) {
        fail(422, "invalid-edit", "The out point must be at least 1 second after the in point", index);
      }
      return song;
    };
    switch (edit.op) {
      case "addItem": {
        const { trackId, notes = null, inSeconds, outSeconds, position } = edit.item;
        if (set.lacking?.includes(trackId)) {
          fail(404, "not-found", "Track does not exist in this workspace", index);
        }
        const id = `row-${(made += 1)}`;
        const at = edit.after === undefined ? (position ?? songs.length) : after(edit.after);
        const song = { id, trackId, notes, inSeconds: stored(inSeconds), outSeconds: stored(outSeconds) };
        songs.splice(at, 0, trimmed(song));
        if (edit.ref !== undefined) ids[edit.ref] = id;
        return;
      }
      case "updateItem": {
        const at = placeOf(edit.itemId);
        const { notes, inSeconds, outSeconds } = { ...songs[at]!, ...edit.changes };
        songs[at] = trimmed({
          ...songs[at]!,
          notes: notes ?? null,
          inSeconds: stored(inSeconds),
          outSeconds: stored(outSeconds),
        });
        return;
      }
      case "removeItem": {
        const [gone] = songs.splice(placeOf(edit.itemId), 1);
        clips = clips.filter(({ setItemId }) => setItemId !== gone!.id);
        return;
      }
      case "moveItem": {
        const [song] = songs.splice(placeOf(edit.itemId), 1);
        songs.splice(edit.after === undefined ? edit.toIndex! : after(edit.after), 0, song!);
        return;
      }
      case "addEffect": {
        const setItemId = songs[placeOf(edit.effect.setItemId)]!.id;
        const createdAt = nextMoment();
        const id = `clip-${made}`;
        if (clips.length >= MAX_CLIPS) {
          const most = `A set can hold at most ${MAX_CLIPS} effects. Remove one to add another.`;
          fail(409, "effect-limit", most, index);
        }
        clips.push({ ...edit.effect, setItemId, id, setId, createdAt, updatedAt: createdAt } as SetEffect);
        if (edit.ref !== undefined) ids[edit.ref] = id;
        return;
      }
      case "updateEffect": {
        const at = clipAt(edit.effectId);
        const { setItemId = clips[at]!.setItemId, ...changes } = edit.changes;
        clips[at] = { ...clips[at]!, ...changes, setItemId: songs[placeOf(setItemId)]!.id } as SetEffect;
        return;
      }
      case "removeEffect":
        clips.splice(clipAt(edit.effectId), 1);
        return;
    }
  });
  const isGone = ({ id }: { readonly id: string }) =>
    ![...songs, ...clips].some((row) => row.id === id);
  const removed = { items: set.songs.filter(isGone), effects: set.clips.filter(isGone) };
  const answer = { ids, removed } as unknown as Pick<SetEditsResult, "ids" | "removed">;
  const answered = new Map([...(set.answered ?? []), [key, answer]]);
  const next = { ...set, version: set.version + 1, songs, clips, answered };
  return { set: next, answer: { ...contentsOf(setId, next), ...answer, repeated: false } };
}

/** The set on the server, for a test that opens one that it has on screen. */
export const rowOfSet = ({ name, items }: WorkspaceSet): SetRow => ({
  name,
  version: 1,
  songs: items.map(({ id, trackId, notes = null, inSeconds = null, outSeconds = null }) => ({
    id,
    trackId,
    notes,
    inSeconds,
    outSeconds,
  })),
  clips: [],
});

/** The route itself, for a set that is kept in `held`. */
export const editsRoute =
  (held: { row: SetRow }) =>
  async (setId: string, key: string, edits: readonly SetEdit[]): Promise<SetEditsResult> => {
    const { set, answer } = editSetRow(setId, held.row, key, edits);
    held.row = set;
    return answer;
  };

/**
 * What a list does, by its one edit, or null when it has more or takes a song out.
 * Moving an effect onto another song says how that was last seen, and is one still.
 */
export const onlyEdit = (edits: readonly SetEdit[]): SetEdit | null => {
  const [first, move] = edits;
  if (edits.length === 2 && first!.op === "updateItem" && move!.op === "updateEffect") return move!;
  return edits.length === 1 && first!.op !== "removeItem" ? first! : null;
};
