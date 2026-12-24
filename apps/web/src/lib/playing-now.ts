/**
 * Which songs and which mix are playing, for a view to mark.
 *
 * Pure. The transport publishes twenty times a second, and what is playing
 * changes a few times an hour: this is the part that changes, worked out once
 * a tick (`state/playing-now.ts`) and not once a tick by every node, edge and
 * row that might be the one.
 */

import type { TransportSnapshot } from "./playback/controller.js";
import { isAudible, soundingAt, type PlaybackPlan } from "./playback/plan.js";
import { transitionBetween, type WorkspaceTransition } from "./workspace-data.js";

export interface PlayingNow {
  /** The songs that can be heard: one, or both sides of a mix. */
  readonly trackIds: readonly string[];
  /**
   * The same songs as places in the open set, which tells the two times a
   * song is played apart. Empty for a mix heard on its own that the set does
   * not play.
   */
  readonly itemIds: readonly string[];
  /** The mix being played, or the one being heard on its own. */
  readonly transitionId: string | null;
}

export const NOTHING_PLAYING: PlayingNow = { trackIds: [], itemIds: [], transitionId: null };

/**
 * What a transport is playing.
 *
 * Kept while it is paused, as the Timeline keeps its playhead: Play goes on
 * from there. Gone when it is stopped.
 */
export function playingNow(
  snapshot: Pick<TransportSnapshot, "status" | "plan" | "positionSeconds" | "audition">,
  transitions: readonly WorkspaceTransition[],
): PlayingNow {
  if (snapshot.status === "stopped") return NOTHING_PLAYING;
  const { audition } = snapshot;
  const { plan, positionSeconds } = audition ?? snapshot;
  const sounding = soundingAt(plan, positionSeconds).map(({ entry }) => entry);
  const inSet = audition === null || audition.inSet;
  return {
    trackIds: [...new Set(sounding.map((entry) => entry.trackId))],
    itemIds: inSet ? sounding.map((entry) => entry.setItemId) : [],
    // For the whole of it, a few bars either side included: the mix is what
    // was asked to be heard.
    transitionId:
      audition === null ? mixAt(plan, positionSeconds, transitions) : audition.transitionId,
  };
}

/**
 * The planned mix a moment falls in, or null between mixes.
 *
 * Not the transport's `soundingNow.transitionId`. That names a technique with
 * a sound of its own, an echo out or a filter sweep, and is null all through
 * a plain blend, which is just as much a mix.
 */
function mixAt(
  plan: PlaybackPlan,
  positionSeconds: number,
  transitions: readonly WorkspaceTransition[],
): string | null {
  for (const [index, entry] of plan.entries.entries()) {
    const next = plan.entries[index + 1];
    if (next === undefined) return null;
    if (positionSeconds < next.startSeconds || positionSeconds >= entry.endSeconds) continue;
    // One side in silence is one song playing, with nothing mixed into it.
    if (!isAudible(entry) || !isAudible(next)) continue;
    return transitionBetween(transitions, entry.trackId, next.trackId)?.id ?? null;
  }
  return null;
}

/** The one before when nothing has changed, so that whoever holds it is not told. */
export function unlessSame(before: PlayingNow, after: PlayingNow): PlayingNow {
  const same = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((value, index) => value === b[index]);
  return before.transitionId === after.transitionId &&
    same(before.trackIds, after.trackIds) &&
    same(before.itemIds, after.itemIds)
    ? before
    : after;
}
