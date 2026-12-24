/**
 * Where a drop on the timeline lands.
 *
 * A gap is a place between two tracks, counted from 0 (before the first) to
 * the number of tracks (after the last). Drops are decided from the pointer's
 * time alone, not from the card under it: the two decks overlap, and the space
 * above a clip belongs to the other deck.
 */

import type { TimelineLayout } from "./timeline-layout.js";
import type { MixSpan } from "./timeline-mix.js";

/** The gap a pointer at `seconds` means: before the first track whose middle is past it. */
export function insertionGap(layout: TimelineLayout, seconds: number): number {
  const at = layout.slots.findIndex(
    (slot) => seconds < slot.startSeconds + slot.durationSeconds / 2,
  );
  return at === -1 ? layout.slots.length : at;
}

/** When a gap is, which is where its insertion mark is drawn. */
export function gapSeconds(layout: TimelineLayout, gap: number): number {
  return layout.slots[gap]?.startSeconds ?? layout.totalSeconds;
}

/**
 * A gap as an index into the set.
 *
 * The two differ when the set holds an item whose track is not loaded: it is
 * not drawn, and it still has its place in the order.
 */
export function setIndexForGap(
  slots: readonly { readonly index: number }[],
  gap: number,
  itemCount: number,
): number {
  return slots[gap]?.index ?? itemCount;
}

/**
 * Where a track dropped at a gap ends up, as `reorderSet` counts it, or null
 * when that is where it already is.
 *
 * Taking the track out shifts everything after it down by one, so a gap past
 * its old place is one lower than it looks.
 */
export function reorderTarget(
  slots: readonly { readonly index: number }[],
  from: number,
  gap: number,
  itemCount: number,
): number | null {
  const at = setIndexForGap(slots, gap, itemCount);
  const to = at > from ? at - 1 : at;
  return to === from ? null : to;
}

/**
 * The mix a technique dropped at `seconds` is for, or null when none is within
 * `reachSeconds`.
 *
 * Reaching past the block's edges is what makes a short mix a target at all:
 * zoomed out it is a few pixels wide.
 */
export function mixNear(
  spans: readonly MixSpan[],
  seconds: number,
  reachSeconds: number,
): number | null {
  let nearest: number | null = null;
  let best = reachSeconds;
  for (const span of spans) {
    const away = Math.max(span.startSeconds - seconds, seconds - span.endSeconds, 0);
    if (away <= best && (nearest === null || away < best)) {
      nearest = span.position;
      best = away;
    }
  }
  return nearest;
}
