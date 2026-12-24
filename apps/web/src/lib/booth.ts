/**
 * What the booth reads off the plan and off Play: which song is on, and what
 * is laid over it.
 *
 * Pure, like `set-list.ts` is for the list.
 */

import type { TransportSnapshot } from "./playback/controller.js";
import { soundingAt } from "./playback/plan.js";
import type { EffectKind } from "./set-effects-api.js";
import { effectLine, startAndLength, type SongEffect } from "./song-effects.js";
import type { WorkspaceSet } from "./workspace-data.js";

/**
 * Where Play is in the running order, or null when it is not in the set at
 * all: stopped, or on a mix that is being heard on its own.
 *
 * During a mix two songs can be heard, and it is the outgoing one until it has
 * finished. The mix is the instruction the booth is there to show, and it is
 * drawn between the song that is on and the one coming up. "Played it" is
 * pressed when a mix is done for the same reason.
 *
 * By set item and not by the plan's own numbering, which leaves out a song
 * that has gone from the library.
 */
export function playedIndex(
  {
    status,
    plan,
    positionSeconds,
    audition,
  }: Pick<TransportSnapshot, "status" | "plan" | "positionSeconds" | "audition">,
  set: WorkspaceSet,
): number | null {
  if (status === "stopped" || audition !== null) return null;
  const itemId = soundingAt(plan, positionSeconds)[0]?.entry.setItemId;
  const index = set.items.findIndex((item) => item.id === itemId);
  return index === -1 ? null : index;
}

/** One effect as the booth calls it out: "1:00 High-pass closing · 12 bars". */
export interface BoothCue {
  readonly id: string;
  readonly kind: EffectKind;
  /** On the song's own clock, which is what the deck it is playing on shows. */
  readonly at: string;
  readonly line: string;
  /** In bars, or in time when the song's tempo is not known. */
  readonly length: string;
  /** True while it can be heard. */
  readonly isSounding: boolean;
}

/**
 * A song's effects as cues, in the order they come.
 *
 * Only those that will be heard, and only as much of each as will be: one the
 * song comes in part of the way through is called as it comes in.
 */
export function boothCues(
  effects: readonly SongEffect[],
  bpm: number | null,
  soundingIds: readonly string[],
): BoothCue[] {
  return effects
    .filter(({ isPlayed }) => isPlayed)
    .map(({ effect, heard }) => ({
      id: effect.id,
      kind: effect.kind,
      line: effectLine(effect),
      ...startAndLength(heard, bpm),
      isSounding: soundingIds.includes(effect.id),
    }));
}
