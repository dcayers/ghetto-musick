/**
 * What Play does with a set, worked out before any sound is made.
 *
 * Pure, like the clock it is built on: which track is sounding at a moment,
 * how loud, and where the player goes when nothing is. The audio side
 * (`engine.ts`) only carries out what this says.
 *
 * ## The model
 *
 * Positions are the set clock's (`set-clock.ts`), so "1:42" on the transport
 * is the same 1:42 the Timeline view's ruler shows. Each track sounds from the
 * moment it comes in until its own end; a planned mix is the stretch where two
 * are sounding, and it is played as an equal-power crossfade across exactly
 * that overlap. A track plays from its first second at its own tempo — there
 * are no cue points or beat-matching yet, so this is a way to hear the order
 * and roughly how two tracks sit together, not a rendering of the mix.
 *
 * ## Tracks with no audio
 *
 * Only a track with a local file can be played. Most of a real Serato library
 * is streaming entries, and minutes of silence in their place would tell the
 * DJ nothing, so the player **skips** them: when nothing is sounding it jumps
 * to the next track that has audio, and says which ones it passed.
 *
 * A planned mix is still played on the side that can be heard. The track
 * before a silent one fades out across the mix, and the track after one fades
 * in across it: the fade is where the plan says the mix is, and a track that
 * ran to its last second at full level and then stopped dead read as the
 * transition being ignored.
 */

import { resolvedSetTracks, setClock } from "../set-clock.js";
import type {
  WorkspaceSet,
  WorkspaceTrack,
  WorkspaceTransition,
} from "../workspace-data.js";

export interface PlaybackEntry {
  /** Position in the running order, which is also the layout slot. */
  readonly index: number;
  readonly trackId: string;
  readonly title: string;
  readonly artist: string;
  /** When the track comes in, in seconds from the start of the set. */
  readonly startSeconds: number;
  /** When the track itself ends — past the next one's start during a mix. */
  readonly endSeconds: number;
  /** Seconds of fade at the start, shared with the previous track's fade out. */
  readonly fadeInSeconds: number;
  /** Seconds of fade at the end, shared with the next track's fade in. */
  readonly fadeOutSeconds: number;
  /**
   * Why this track makes no sound, as a clause that follows its title and a
   * colon; null when it can be played.
   */
  readonly silentBecause: string | null;
}

export interface PlaybackPlan {
  readonly entries: readonly PlaybackEntry[];
  /** The end of the last track. */
  readonly totalSeconds: number;
}

export const EMPTY_PLAN: PlaybackPlan = { entries: [], totalSeconds: 0 };

/**
 * Why a track cannot be played, or null when it can.
 *
 * `unplayable` holds what was learned by trying: a file that has gone since
 * the import, or a format this browser will not decode.
 */
export function silentReason(
  track: Pick<WorkspaceTrack, "id" | "source" | "isDemo">,
  unplayable: ReadonlyMap<string, string>,
): string | null {
  if (track.isDemo) return "the demo has no audio files";
  const learned = unplayable.get(track.id);
  if (learned !== undefined) return learned;
  if (track.source === "local") return null;
  if (track.source === "streaming") return "streaming only, so there is no file to play";
  if (track.source === "missing") return "its file is missing";
  return "it has no audio file";
}

export function buildPlan(
  set: WorkspaceSet,
  tracks: readonly WorkspaceTrack[],
  transitions: readonly WorkspaceTransition[],
  unplayable: ReadonlyMap<string, string> = new Map(),
): PlaybackPlan {
  const resolved = resolvedSetTracks(set, tracks);
  const { slots } = setClock(set, tracks, transitions);
  const reasons = resolved.map((track) => silentReason(track, unplayable));

  const entries = resolved.map((track, index): PlaybackEntry => {
    const slot = slots[index]!;
    const audible = reasons[index] === null;
    const previous = slots[index - 1];
    // The fades are the plan's, whether or not the other side of the mix can
    // be heard. A silent track has none: there is nothing to fade.
    const fadeIn = audible && previous ? previous.overlapSeconds : 0;
    const fadeOut = audible ? slot.overlapSeconds : 0;
    return {
      index,
      trackId: track.id,
      title: track.title,
      artist: track.artist,
      startSeconds: slot.startSeconds,
      endSeconds: slot.startSeconds + slot.durationSeconds,
      fadeInSeconds: fadeIn,
      fadeOutSeconds: fadeOut,
      silentBecause: reasons[index] ?? null,
    };
  });

  return {
    entries,
    totalSeconds: entries.reduce((end, entry) => Math.max(end, entry.endSeconds), 0),
  };
}

export function isAudible(entry: PlaybackEntry): boolean {
  return entry.silentBecause === null;
}

/** True when at least one track in the plan can make sound. */
export function hasAudio(plan: PlaybackPlan): boolean {
  return plan.entries.some(isAudible);
}

/**
 * Why Play cannot start, as words that follow "Play — "; null when it can.
 */
export function playBlocker(plan: PlaybackPlan): string | null {
  if (plan.entries.length === 0) return "add tracks first";
  if (hasAudio(plan)) return null;
  if (plan.entries.every((entry) => entry.silentBecause === "the demo has no audio files")) {
    return "the demo has no audio files";
  }
  return "none of this set's tracks has a local file to play";
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * A track's level at a moment, 0 to 1.
 *
 * Equal-power: the two sides of a mix are `sin` and `cos` of the same angle,
 * so their powers sum to one and the middle of a blend does not dip the way a
 * straight-line fade does.
 */
export function gainAt(entry: PlaybackEntry, positionSeconds: number): number {
  let gain = 1;
  if (entry.fadeInSeconds > 0) {
    const progress = (positionSeconds - entry.startSeconds) / entry.fadeInSeconds;
    if (progress < 1) gain *= Math.sin((clamp01(progress) * Math.PI) / 2);
  }
  if (entry.fadeOutSeconds > 0) {
    const remaining = (entry.endSeconds - positionSeconds) / entry.fadeOutSeconds;
    if (remaining < 1) gain *= Math.sin((clamp01(remaining) * Math.PI) / 2);
  }
  return gain;
}

export interface Sounding {
  readonly entry: PlaybackEntry;
  /** Seconds into the track's own audio. */
  readonly offsetSeconds: number;
  readonly gain: number;
}

/** The audible tracks sounding at a moment, in running order. */
export function soundingAt(plan: PlaybackPlan, positionSeconds: number): Sounding[] {
  return plan.entries
    .filter(
      (entry) =>
        isAudible(entry) &&
        positionSeconds >= entry.startSeconds &&
        positionSeconds < entry.endSeconds,
    )
    .map((entry) => ({
      entry,
      offsetSeconds: positionSeconds - entry.startSeconds,
      gain: gainAt(entry, positionSeconds),
    }));
}

/** The first audible track that comes in at or after a moment. */
export function nextAudible(plan: PlaybackPlan, positionSeconds: number): PlaybackEntry | null {
  return (
    plan.entries.find((entry) => isAudible(entry) && entry.startSeconds >= positionSeconds) ?? null
  );
}

export interface Settled {
  /** Where the player is after skipping; null when there is nothing left to play. */
  readonly positionSeconds: number | null;
  /** The silent tracks passed over on the way, in running order. */
  readonly skipped: readonly PlaybackEntry[];
}

/**
 * Moves a position to where there is something to hear.
 *
 * A position where an audible track is sounding stays put. Otherwise it jumps
 * to the next audible track's start; with none left the set is over. `skipped`
 * is every silent track that comes in between the two, which is what the
 * player announces — a jump with no explanation reads as a fault.
 */
export function settle(plan: PlaybackPlan, positionSeconds: number): Settled {
  if (soundingAt(plan, positionSeconds).length > 0) {
    return { positionSeconds, skipped: [] };
  }
  const next = nextAudible(plan, positionSeconds);
  const until = next ? next.startSeconds : Number.POSITIVE_INFINITY;
  const skipped = plan.entries.filter(
    (entry) =>
      !isAudible(entry) &&
      entry.index < (next ? next.index : plan.entries.length) &&
      // Came in before the jump's target and has not wholly passed already.
      entry.startSeconds < until &&
      entry.endSeconds > positionSeconds,
  );
  return { positionSeconds: next ? next.startSeconds : null, skipped };
}

/** How far into a track "previous" still means "this track's start". */
export const RESTART_WINDOW_SECONDS = 3;

/**
 * Where the previous and next buttons go, over audible tracks only.
 *
 * Next is the following audible track's start, or null at the last one.
 * Previous is the start of the track playing now — or of the one before it
 * when this one has only just begun, as every player's back button works.
 */
export function stepTarget(
  plan: PlaybackPlan,
  positionSeconds: number,
  direction: -1 | 1,
): number | null {
  const audible = plan.entries.filter(isAudible);
  if (direction === 1) {
    return audible.find((entry) => entry.startSeconds > positionSeconds)?.startSeconds ?? null;
  }
  const started = audible.filter((entry) => entry.startSeconds <= positionSeconds);
  const current = started[started.length - 1];
  if (!current) return audible[0]?.startSeconds ?? null;
  if (positionSeconds - current.startSeconds > RESTART_WINDOW_SECONDS || started.length === 1) {
    return current.startSeconds;
  }
  return started[started.length - 2]!.startSeconds;
}

export interface ComingSkips {
  /** The silent tracks that follow what is sounding now, in running order. */
  readonly skipped: readonly PlaybackEntry[];
  /** True when nothing audible follows them, so skipping them ends the set. */
  readonly endsSet: boolean;
}

/**
 * What the player will pass over once the track sounding now has finished.
 *
 * Known from the first second, and said then: a DJ who learns that the next
 * track has no audio only when the music stops takes the stop for a fault.
 * Empty while nothing is sounding, and when the next track can be played.
 */
export function comingSkips(plan: PlaybackPlan, positionSeconds: number): ComingSkips {
  const sounding = soundingAt(plan, positionSeconds);
  const last = sounding[sounding.length - 1];
  if (!last) return { skipped: [], endsSet: false };
  const next = plan.entries.find((entry) => entry.index > last.entry.index && isAudible(entry));
  const skipped = plan.entries.filter(
    (entry) => entry.index > last.entry.index && entry.index < (next ? next.index : plan.entries.length),
  );
  return { skipped, endsSet: skipped.length > 0 && next === undefined };
}

/** One sentence for the tracks about to be passed over, or null when there are none. */
export function comingSkipsMessage(coming: ComingSkips): string | null {
  const { skipped } = coming;
  if (skipped.length === 0) return null;
  if (skipped.length === 1) {
    const [only] = skipped;
    return `Will skip ${only!.title}: ${only!.silentBecause}.`;
  }
  return `Will skip ${skipped.length} tracks with no audio to play.`;
}

/** One sentence for the tracks a jump passed over, or null when there were none. */
export function skippedMessage(skipped: readonly PlaybackEntry[]): string | null {
  if (skipped.length === 0) return null;
  if (skipped.length === 1) {
    const [only] = skipped;
    return `Skipped ${only!.title}: ${only!.silentBecause}.`;
  }
  return `Skipped ${skipped.length} tracks with no audio to play.`;
}
