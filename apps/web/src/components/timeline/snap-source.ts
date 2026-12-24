import type { SnapSource } from "../../lib/timeline-snap.js";
import { usePlayback } from "../../state/playback.js";
import { useSetEffects } from "../../state/set-effects.js";

/**
 * What there is to snap to just now.
 *
 * A cursor that is running along is no place to put anything, and one at the
 * start of the set is the start of a song, which is there already. An edge
 * that moves the clocks takes the cursor along on its music, which cannot be
 * done to one that is being kept for when a mix has been heard.
 */
export function snapSource({ movesClocks = false } = {}): SnapSource {
  const { status, audition, cursorSeconds } = usePlayback.getState();
  const isStill = audition === null ? status !== "playing" : !movesClocks;
  return {
    cursorSeconds: isStill && cursorSeconds > 0 ? cursorSeconds : null,
    effects: useSetEffects.getState().effects,
  };
}
