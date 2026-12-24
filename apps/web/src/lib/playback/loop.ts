/**
 * A stretch of the set that is played round and round: which one it may be,
 * what of the plan is heard in it, and where it goes when the set changes.
 *
 * Pure, like the plan it is cut from. The loop is a way of listening and no
 * part of the set: it is kept by the transport (`controller.ts`), which goes
 * back to its start at its end. Songs played from files are looped on the audio
 * clock (`loop-player.ts`), and a song on Spotify by telling it to play from
 * the start of the stretch again (ADR-0014).
 */

import { clipPlan } from "./audition.js";
import {
  isAudible,
  samePlace,
  settle,
  songSecondsAt,
  type PlaybackEntry,
  type PlaybackPlan,
} from "./plan.js";

export interface LoopRegion {
  /** Both on the set's clock. */
  readonly startSeconds: number;
  readonly endSeconds: number;
}

/**
 * The shortest loop with a song on Spotify in it. Spotify takes up to a second
 * to do what it is told, and every pass is one command to it: much shorter, and
 * most of what is heard is the wait.
 */
export const SHORTEST_SPOTIFY_LOOP_SECONDS = 10;

/** Two times closer than this are the same one: points are kept to the millisecond. */
const SAME = 0.0015;

export const lengthOf = ({ startSeconds, endSeconds }: LoopRegion): number =>
  endSeconds - startSeconds;

/** Whether a place is in the loop. Its end is not: that is its start again. */
export const isInLoop = (region: LoopRegion, seconds: number): boolean =>
  seconds >= region.startSeconds - SAME && seconds < region.endSeconds;

const isHeardIn = (region: LoopRegion) => (entry: PlaybackEntry) =>
  entry.soundFromSeconds < region.endSeconds - SAME &&
  entry.soundUntilSeconds > region.startSeconds + SAME;

/** Whether Spotify plays any of it, which makes it a rough loop and not an exact one. */
export const hasSpotify = (plan: PlaybackPlan, region: LoopRegion): boolean =>
  plan.entries.some((entry) => entry.medium === "spotify" && isHeardIn(region)(entry));

/** The song that a moment is in: during a mix, the one coming in. */
const songAt = (plan: PlaybackPlan, seconds: number): PlaybackEntry | undefined =>
  plan.entries.findLast((entry) => entry.startSeconds <= seconds + SAME);

/** The region as far as the set goes. */
export const cutToSet = (plan: PlaybackPlan, region: LoopRegion): LoopRegion => ({
  startSeconds: Math.max(0, region.startSeconds),
  endSeconds: Math.min(region.endSeconds, plan.totalSeconds),
});

/** Why a stretch cannot be looped, in words a DJ can act on; null when it can. */
export function loopRefusal(plan: PlaybackPlan, region: LoopRegion): string | null {
  const beat = songAt(plan, region.startSeconds)?.beatSeconds ?? 0.5;
  if (lengthOf(region) < beat - SAME) {
    return "A loop has to be at least a beat long. Move its start and end further apart.";
  }
  if (
    hasSpotify(plan, region) &&
    lengthOf(region) < SHORTEST_SPOTIFY_LOOP_SECONDS - SAME
  ) {
    return `A loop with a Spotify song in it has to be at least ${SHORTEST_SPOTIFY_LOOP_SECONDS} seconds long, because Spotify takes a moment to jump back. Make it longer.`;
  }
  return null;
}

/** Whether there is anything in the loop to hear. */
export const isLoopHeard = (plan: PlaybackPlan, region: LoopRegion): boolean =>
  plan.entries.some((entry) => isAudible(entry) && isHeardIn(region)(entry));

/**
 * The plan as it is heard with the loop on: over at the loop's end, where the
 * clock goes back to its start. What comes before the loop is left as it is,
 * for a set that is played into it.
 */
export function loopedPlan(plan: PlaybackPlan, region: LoopRegion): PlaybackPlan {
  return {
    ...clipPlan(plan, { startSeconds: 0, endSeconds: region.endSeconds }),
    repeatFromSeconds: region.startSeconds,
    isRegion: true,
  };
}

/** The first song heard as the loop starts over, or null when nothing in it is heard. */
export function firstInLoop(plan: PlaybackPlan): PlaybackEntry | null {
  if (plan.isRegion !== true || plan.repeatFromSeconds === undefined) return null;
  const from = settle(plan, plan.repeatFromSeconds).positionSeconds;
  return from === null
    ? null
    : (plan.entries.findLast(
        (entry) =>
          isAudible(entry) && entry.soundFromSeconds <= from && entry.soundUntilSeconds > from,
      ) ?? null);
}

/* ------------------------------------------------- when the set changes -- */

/**
 * Where the music at a moment has gone, after an edit.
 *
 * It is looked for in the same place in the set first, then wherever else the
 * song plays that part of itself, which is where the second half of a song
 * goes when it is split. Music that was trimmed off is where the song now
 * comes in or goes out, and a song that was taken out has left the place where
 * the next one starts.
 */
export function carriedPlace(before: PlaybackPlan, after: PlaybackPlan, seconds: number): number {
  const was = songAt(before, seconds);
  if (was === undefined || after.entries.length === 0) return seconds;
  const song = songSecondsAt(was, seconds);
  const place = (entry: PlaybackEntry) => entry.startSeconds + song - entry.inSeconds;
  const holds = (entry: PlaybackEntry) =>
    entry.trackId === was.trackId &&
    place(entry) >= entry.startSeconds - SAME &&
    place(entry) <= entry.endSeconds + SAME;

  const same = after.entries.find((entry) => entry.setItemId === was.setItemId);
  if (same !== undefined && holds(same)) return place(same);
  const kept = new Set(before.entries.map((entry) => entry.setItemId));
  // Only one that was not there before: another copy of the song is another song.
  const other = after.entries.find((entry) => holds(entry) && !kept.has(entry.setItemId));
  if (other !== undefined) return place(other);
  if (same !== undefined) {
    return Math.min(same.endSeconds, Math.max(same.startSeconds, place(same)));
  }
  for (const next of before.entries.slice(before.entries.indexOf(was) + 1)) {
    const still = after.entries.find((entry) => entry.setItemId === next.setItemId);
    if (still !== undefined) return still.startSeconds;
  }
  return after.totalSeconds;
}

/**
 * The loop after the set changed, on the music it was on; null when there is
 * nothing left of it. `isEdit` is false when a song turned out to be another
 * length, which moves it as it moves the cursor.
 */
export function carriedLoop(
  before: PlaybackPlan,
  after: PlaybackPlan,
  region: LoopRegion,
  isEdit = true,
): LoopRegion | null {
  if (before.entries.length === 0 || after.entries.length === 0) return region;
  const move = isEdit ? carriedPlace : samePlace;
  const startSeconds = move(before, after, region.startSeconds);
  const endSeconds = move(before, after, region.endSeconds);
  // Songs that changed places can have put its end before its start. Then it
  // is as long as it was, from where it starts.
  const moved = cutToSet(after, {
    startSeconds,
    endSeconds: endSeconds > startSeconds + SAME ? endSeconds : startSeconds + lengthOf(region),
  });
  const beat = songAt(after, moved.startSeconds)?.beatSeconds ?? 0.5;
  return lengthOf(moved) < beat - SAME ? null : moved;
}
