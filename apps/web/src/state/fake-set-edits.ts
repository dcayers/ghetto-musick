import { SetEditsError, type SetEdit, type SetEditsResult } from "../lib/set-api.js";
import type { SetEffect } from "../lib/set-effects-api.js";

/**
 * `POST /v1/sets/{setId}/edits` for the tests: a list of edits is done whole or
 * not at all, and only to a set that is as the list expects it (ADR-0020).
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
  /** Tracks that have left the library, which no song can be put in the set of. */
  readonly lacking?: readonly string[];
}

/** The most effects that a set can hold. */
export const MAX_CLIPS = 500;

/** Times are stored to the thousandth of a second. */
export const stored = (seconds: number | null | undefined): number | null =>
  seconds == null ? null : Math.round(seconds * 1000) / 1000;

/** The set as every route answers with it. */
export const contentsOf = (
  id: string,
  { name, version, songs, clips }: SetRow,
): Omit<SetEditsResult, "ids"> =>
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
  }) as unknown as Omit<SetEditsResult, "ids">;

let made = 0;

/** A time that is later each time it is asked for: effects are stacked by it. */
export function nextMoment(): string {
  made += 1;
  return new Date(1_700_000_000_000 + made * 1000).toISOString();
}

export function editSetRow(
  setId: string,
  set: SetRow,
  edits: readonly SetEdit[],
  version: number | null = null,
): { readonly set: SetRow; readonly ids: Record<string, string> } {
  const fail = (status: number, code: string, message: string, index: number | null, field?: string) => {
    throw new SetEditsError(message, status, code, index, field ?? null, contentsOf(setId, set));
  };
  const changed = (index: number | null, field: string) =>
    fail(409, "changed", "The set has changed since it was last read. Nothing was saved.", index, field);

  if (version !== null && version !== set.version) changed(null, "version");
  if (edits.length > 200) fail(422, "invalid-edit", "Too many edits.", null);
  edits.forEach((edit, index) => {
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
  return { set: { ...set, version: set.version + 1, songs, clips }, ids };
}
