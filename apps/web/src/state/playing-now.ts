/**
 * What is playing, for a view to mark: `lib/playing-now.ts`, kept up to date.
 *
 * A store of its own because of who reads it. The graph has a thousand nodes
 * and three thousand edges, and each has to know whether it is the one: asked
 * of `usePlayback` that is four thousand questions twenty times a second, all
 * but a few of them answered "still no". Here the transport is read once a
 * tick, and nobody is asked anything until the answer changes.
 */

import { create } from "zustand";

import { NOTHING_PLAYING, playingNow, unlessSame, type PlayingNow } from "../lib/playing-now.js";
import { usePlayback } from "./playback.js";
import { useWorkspace } from "./workspace.js";

export const usePlayingNow = create<{ readonly now: PlayingNow }>(() => ({ now: NOTHING_PLAYING }));

function refresh(): void {
  const { now } = usePlayingNow.getState();
  const next = unlessSame(
    now,
    playingNow(usePlayback.getState(), useWorkspace.getState().transitions),
  );
  if (next !== now) usePlayingNow.setState({ now: next });
}

refresh();
usePlayback.subscribe(refresh);
useWorkspace.subscribe((state, previous) => {
  // A transition drawn a moment ago changes id when the server answers.
  if (state.transitions !== previous.transitions) refresh();
});

/** True while this track can be heard, whichever place in the set it is played from. */
export function useIsTrackPlaying(trackId: string): boolean {
  return usePlayingNow((state) => state.now.trackIds.includes(trackId));
}

/** True while this place in the open set can be heard. */
export function useIsItemPlaying(setItemId: string): boolean {
  return usePlayingNow((state) => state.now.itemIds.includes(setItemId));
}

/** True while this mix is being played, in the set or on its own. */
export function useIsMixPlaying(transitionId: string | null): boolean {
  return usePlayingNow((state) => transitionId !== null && state.now.transitionId === transitionId);
}
