import { useEffect, useRef, useState } from "react";

import {
  isAudible,
  songSecondsAt,
  soundingAt,
  type PlaybackEntry,
  type PlaybackPlan,
} from "../../lib/playback/plan.js";
import { usePlayback, type PlaybackState } from "../../state/playback.js";

/**
 * Where a song is while FlowGraph plays it, for a tap to be a place in it.
 *
 * Only reads what Play already knows, and starts and pauses it as the
 * transport bar does. Nothing here speaks to Spotify.
 */

type Playing = Pick<PlaybackState, "status" | "plan" | "positionSeconds" | "audition">;

/** The clock that is running: that of a mix heard on its own, or the set's. */
const running = ({ plan, positionSeconds, audition }: Playing) =>
  audition ?? { plan, positionSeconds };

/**
 * How far into the song the transport is, so long after its clock was read.
 * Null while the song is not being heard.
 */
export function placeInSong(
  playing: Playing,
  trackId: string,
  sinceReadSeconds: number,
): number | null {
  if (playing.status !== "playing") return null;
  const { plan, positionSeconds } = running(playing);
  const at = positionSeconds + sinceReadSeconds;
  // Spotify starts late by as much as a network does, and is let drift by
  // seconds before it is put right. The set's clock is no place in its song.
  return (
    soundingAt(plan, at).find(({ entry }) => entry.trackId === trackId && entry.medium === "file")
      ?.offsetSeconds ?? null
  );
}

const isHeard = (playing: Playing, trackId: string): boolean => {
  if (playing.status !== "playing") return false;
  const { plan, positionSeconds } = running(playing);
  return soundingAt(plan, positionSeconds).some(({ entry }) => entry.trackId === trackId);
};

/**
 * Where in the song the Timeline's cursor is, or null when it is over another
 * one. Not while the set plays, when the cursor is on the move.
 */
export function cursorInSong(
  { status, plan, cursorSeconds }: Pick<PlaybackState, "status" | "plan" | "cursorSeconds">,
  trackId: string,
): number | null {
  if (status === "playing") return null;
  const entry = plan.entries.findLast(
    (candidate) =>
      candidate.trackId === trackId &&
      candidate.startSeconds <= cursorSeconds &&
      cursorSeconds < candidate.endSeconds,
  );
  return entry === undefined ? null : songSecondsAt(entry, cursorSeconds);
}

/** The first time the open set plays a song, or null when it never does. */
const playedEntry = (plan: PlaybackPlan, trackId: string): PlaybackEntry | null =>
  plan.entries.find((entry) => entry.trackId === trackId && isAudible(entry)) ?? null;

export interface SongPlace {
  readonly isHeard: boolean;
  /** Plays it, from where the mix into it is over and it is heard alone. Null when it cannot be. */
  readonly play: (() => void) | null;
  readonly pause: () => void;
  /** How far into it this moment is. Null while it is not being heard. */
  readonly now: () => number | null;
  /** Where the cursor was in it as the dialog opened. */
  readonly cursorSeconds: number | null;
}

export function useSongPlace(trackId: string): SongPlace {
  const heard = usePlayback((state) => isHeard(state, trackId));
  const entry = usePlayback((state) => playedEntry(state.plan, trackId));
  const [cursorSeconds] = useState(() => cursorInSong(usePlayback.getState(), trackId));

  // The transport says where it is twenty times a second, also while its clock
  // waits for something, and a beat is only half a second long. So how old the
  // last word is counts as well.
  const readAt = useRef(performance.now());
  useEffect(
    () =>
      usePlayback.subscribe(() => {
        readAt.current = performance.now();
      }),
    [],
  );

  return {
    isHeard: heard,
    play:
      entry === null
        ? null
        : () => usePlayback.getState().playFrom(entry.startSeconds + entry.fadeInSeconds),
    pause: () => usePlayback.getState().pause(),
    now: () =>
      placeInSong(usePlayback.getState(), trackId, (performance.now() - readAt.current) / 1000),
    cursorSeconds,
  };
}
