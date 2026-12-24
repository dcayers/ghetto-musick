import type { WorkspaceTrack } from "../../lib/workspace-data.js";

/**
 * Going through the songs with no tempo, one after the other.
 *
 * Which songs those are is settled as the dialog opens. A song that is saved
 * leaves the library's list of them, and an import may read the whole library
 * again in the middle, so an order or a count taken from the library each time
 * would move under the DJ. What the library does decide, at every step, is
 * whether a song still needs doing.
 */
export interface SongQueue {
  /** Ids, in the order the library showed them. */
  readonly songs: readonly string[];
  /** Which of them it began with. Those before it come round after the last. */
  readonly startedAt: number;
}

/**
 * The songs there are to do from this one. One that has no tempo and is not
 * among them, because a filter of the library hides it, comes before them.
 */
export function queueFrom(
  track: Pick<WorkspaceTrack, "id" | "bpm"> | undefined,
  withoutTempo: readonly string[],
): SongQueue {
  const at = track === undefined ? -1 : withoutTempo.indexOf(track.id);
  if (at === -1 && track !== undefined && track.bpm === null) {
    return { songs: [track.id, ...withoutTempo], startedAt: 0 };
  }
  return { songs: withoutTempo, startedAt: Math.max(at, 0) };
}

/** Each song once: after a song that is not one of them, the first. */
export function nextInQueue(
  { songs, startedAt }: SongQueue,
  trackId: string,
  tracks: readonly Pick<WorkspaceTrack, "id" | "bpm">[],
): string | null {
  const inTurn = [...songs.slice(startedAt), ...songs.slice(0, startedAt)];
  const toDo = new Set(tracks.filter(({ bpm }) => bpm === null).map(({ id }) => id));
  return inTurn.slice(inTurn.indexOf(trackId) + 1).find((id) => toDo.has(id)) ?? null;
}

/** "3 of 155 without a tempo", or null for a song that is not one of several. */
export function placeInQueue({ songs }: SongQueue, trackId: string): string | null {
  const at = songs.indexOf(trackId);
  return at === -1 || songs.length < 2 ? null : `${at + 1} of ${songs.length} without a tempo`;
}
