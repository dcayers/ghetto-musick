/**
 * A song of the set that is followed by itself: the two halves of one that was
 * split, or one that is in the set twice running.
 *
 * No mix can be planned between them, because a song is not mixed into itself.
 * So where a view would say that a mix is missing, it says what is heard there.
 */

import { resolvedSetItems, setClock } from "./set-clock.js";
import { clockTenths } from "./set-effect-text.js";
import type { TimelineSlot } from "./timeline-layout.js";
import {
  setTrackIds,
  transitionBetween,
  type WorkspaceSet,
  type WorkspaceTrack,
  type WorkspaceTransition,
} from "./workspace-data.js";

/** One place in the set: the song, and how much of it plays there. */
export interface PlayedSong extends Pick<TimelineSlot, "inSeconds" | "durationSeconds"> {
  readonly trackId: string;
}

export interface SameSong {
  /** "Plays on", or "Cuts to 2:10". */
  readonly text: string;
  /** "Opus plays on. There is no mix to plan between two parts of one song." */
  readonly sentence: string;
}

/** Two times closer than this are the same one: they are kept to the millisecond. */
const SAME = 0.0015;

/** What is between two neighbours that are one song, or null for two songs. */
export function sameSong(from: PlayedSong, to: PlayedSong, title: string): SameSong | null {
  if (from.trackId !== to.trackId) return null;
  const isUnbroken = Math.abs(from.inSeconds + from.durationSeconds - to.inSeconds) < SAME;
  const at = clockTenths(to.inSeconds);
  return {
    text: isUnbroken ? "Plays on" : `Cuts to ${at}`,
    sentence: `${title} ${isUnbroken ? "plays on" : `cuts to ${at}`}. There is no mix to plan between two parts of one song.`,
  };
}

/** The same for an item of a set and the one after it. */
export function sameSongAfter(
  set: WorkspaceSet,
  tracks: readonly WorkspaceTrack[],
  transitions: readonly WorkspaceTransition[],
  itemId: string | undefined,
): SameSong | null {
  const items = resolvedSetItems(set, tracks);
  const at = items.findIndex(({ item }) => item.id === itemId);
  const [from, to] = [items[at], items[at + 1]];
  if (from === undefined || to === undefined) return null;
  const { slots } = setClock(set, tracks, transitions);
  return sameSong(
    { ...slots[at]!, trackId: from.track.id },
    { ...slots[at + 1]!, trackId: to.track.id },
    from.track.title,
  );
}

/** How many neighbours in a set have no mix planned that could have one. */
export function gapsIn(set: WorkspaceSet, transitions: readonly WorkspaceTransition[]): number {
  const order = setTrackIds(set);
  return order
    .slice(1)
    .filter((to, at) => order[at] !== to && !transitionBetween(transitions, order[at]!, to)).length;
}
