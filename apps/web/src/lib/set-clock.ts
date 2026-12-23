/**
 * The set against the clock: when each track comes in, and how long the set
 * runs. One model, so the Timeline view, the List view and the bottom panel
 * state the same times and the same total.
 *
 * The arithmetic is `layoutTimeline`'s (`timeline-layout.ts`): each planned
 * mix brings the next track in early by its overlap, clamped to half the
 * shorter track; a track of unknown length is counted at an assumed length,
 * and every time after it is marked approximate. This module only resolves
 * the open set into that layout's input and words its times.
 */

import { layoutTimeline, type TimelineLayout } from "./timeline-layout.js";
import {
  formatDuration,
  isUnsetBars,
  transitionBetween,
  type WorkspaceSet,
  type WorkspaceTrack,
  type WorkspaceTransition,
} from "./workspace-data.js";

/**
 * The set's tracks in running order, one per layout slot.
 *
 * An item whose track the store does not hold is skipped, as every view skips
 * it, so its neighbours become adjacent. Exported because the player walks the
 * same slots: it has to agree with the clock about which track is which.
 */
export function resolvedSetTracks(
  set: WorkspaceSet,
  tracks: readonly WorkspaceTrack[],
): WorkspaceTrack[] {
  const byId = new Map(tracks.map((track) => [track.id, track]));
  return set.items.flatMap((item) => {
    const track = byId.get(item.trackId);
    return track ? [track] : [];
  });
}

/** The set's layout, over `resolvedSetTracks`. */
export function setClock(
  set: WorkspaceSet,
  tracks: readonly WorkspaceTrack[],
  transitions: readonly WorkspaceTransition[],
): TimelineLayout {
  const resolved = resolvedSetTracks(set, tracks);
  return layoutTimeline(
    resolved.map((track, index) => {
      const next = resolved[index + 1];
      const bars = next ? transitionBetween(transitions, track.id, next.id)?.bars : null;
      return {
        durationSeconds: track.durationSeconds,
        bpm: track.bpm,
        mixBarsToNext: isUnsetBars(bars) ? null : (bars as number),
      };
    }),
  );
}

/**
 * True when a time rests on an assumed length: anything after the start of
 * the first track of unknown length. That track's own start is still exact.
 */
export function isApproximate(seconds: number, layout: TimelineLayout): boolean {
  return layout.approximateFrom !== null && seconds > layout.approximateFrom;
}

/** A time as every view prints it: "≈" in front when it rests on a guess. */
export function clockText(seconds: number, layout: TimelineLayout): string {
  return `${isApproximate(seconds, layout) ? "≈" : ""}${formatDuration(seconds)}`;
}

/** The tooltip that explains a "≈" total, or undefined when nothing is assumed. */
export function assumedLengthNote(layout: TimelineLayout): string | undefined {
  return layout.assumedSeconds === null
    ? undefined
    : `Includes tracks of unknown length, counted at an assumed ${formatDuration(layout.assumedSeconds)} each`;
}
