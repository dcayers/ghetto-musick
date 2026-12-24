import { useRef, useState } from "react";

import {
  isAudible,
  songSecondsAt,
  soundingAt,
  type PlaybackEntry,
  type PlaybackPlan,
} from "../../lib/playback/plan.js";
import { songNow, usePlayback, type PlaybackState } from "../../state/playback.js";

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

/**
 * When a song is first heard with no other, so that what the DJ taps along to
 * is this one. A mix with Spotify on either side is a cut in the middle of it,
 * and after an echo out the song before rings on until the mix is over.
 */
export function aloneFrom({ entries }: PlaybackPlan, entry: PlaybackEntry): number {
  const before = entries[entries.indexOf(entry) - 1];
  return Math.max(
    entry.soundFromSeconds,
    entry.startSeconds + entry.fadeInSeconds,
    before !== undefined && isAudible(before) ? before.soundUntilSeconds : 0,
  );
}

export interface SongPlace {
  readonly isHeard: boolean;
  /** Plays it, from where it is heard alone. Null when it cannot be. */
  readonly play: (() => void) | null;
  readonly pause: () => void;
  /**
   * For a DJ who goes on to another song: pauses what was started from here, so
   * that nobody taps the next song to this one's music. Says what became of the
   * music, or null when none was on.
   */
  readonly leave: () => string | null;
  /** How far into it this moment is. Null while it is not being heard. */
  readonly now: () => number | null;
  /** Spotify plays it, and is only asked every few seconds how far into it that is. */
  readonly isOnSpotify: boolean;
  /** Where the cursor was in it as the dialog opened. */
  readonly cursorSeconds: number | null;
}

export function useSongPlace(trackId: string): SongPlace {
  const heard = usePlayback((state) => isHeard(state, trackId));
  const entry = usePlayback((state) => playedEntry(state.plan, trackId));
  const [cursorSeconds] = useState(() => cursorInSong(usePlayback.getState(), trackId));
  const isStartedHere = useRef(false);

  return {
    isHeard: heard,
    play:
      entry === null
        ? null
        : () => {
            const { plan, playFrom } = usePlayback.getState();
            isStartedHere.current = true;
            playFrom(aloneFrom(plan, entry));
          },
    pause: () => usePlayback.getState().pause(),
    leave: () => {
      const { status, pause } = usePlayback.getState();
      if (status !== "playing") return null;
      // The DJ had the set on before, and has the transport to stop it with.
      if (!isStartedHere.current) return "The set is still playing.";
      // The transport's own Pause, which leaves music alone that FlowGraph did
      // not start (ADR-0014).
      pause();
      return "The music is paused.";
    },
    now: () => songNow(trackId),
    isOnSpotify: entry?.medium === "spotify",
    cursorSeconds,
  };
}
