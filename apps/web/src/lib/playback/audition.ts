/**
 * One mix on its own: which stretch of the set that is, and what of it can be
 * heard.
 *
 * Pure, like the plan it is cut from. An audition is the plan's own songs over
 * a window, so a mix sounds here exactly as it does when the whole set plays:
 * the same crossfade or technique, the same effects, the same cut beside a
 * Spotify track (ADR-0014). The transport (`controller.ts`) plays the window
 * and puts the set back where it was.
 *
 * A mix the set does not play is heard too. The graph holds every transition
 * the DJ has drawn, and the point of hearing one is often to decide whether it
 * belongs in the set at all. Its two songs are planned as a set of two.
 */

import { pairSet } from "../set-clock.js";
import { isPlayedBySet } from "../timeline-pair.js";
import type { WorkspaceSet, WorkspaceTrack, WorkspaceTransition } from "../workspace-data.js";
import {
  buildPlan,
  isAudible,
  spotifyFix,
  type PlaybackEntry,
  type PlaybackPlan,
  type SpotifyAccess,
} from "./plan.js";

/** How much of each song is heard on its own, before the mix and after it. */
export const LEAD_BARS = 4;
const BEATS_PER_BAR = 4;

export interface AuditionWindow {
  readonly startSeconds: number;
  readonly endSeconds: number;
}

/**
 * The stretch to hear: from four bars before the mix to four bars after it.
 *
 * Each at the tempo of the song that is alone there, the outgoing one before
 * and the incoming one after. A song of unknown tempo has beats of half a
 * second (`secondsPerBeat`), which makes four bars eight seconds. Never outside
 * the two songs: there is nothing of this mix to hear there.
 */
export function auditionWindow(outgoing: PlaybackEntry, incoming: PlaybackEntry): AuditionWindow {
  const lead = (entry: PlaybackEntry) => LEAD_BARS * BEATS_PER_BAR * entry.beatSeconds;
  return {
    startSeconds: Math.max(outgoing.startSeconds, incoming.startSeconds - lead(outgoing)),
    endSeconds: Math.min(incoming.endSeconds, outgoing.endSeconds + lead(incoming)),
  };
}

/**
 * The part of a plan that a window lets be heard.
 *
 * The clock is left alone, so a position in it is the same position in the
 * plan it came from. Only where each song starts and stops being heard moves,
 * which is what everything that makes sound goes by. Spotify gets its early
 * stop from the same numbers: at the end of the window as at the end of a set.
 */
export function clipPlan(
  plan: PlaybackPlan,
  { startSeconds, endSeconds }: AuditionWindow,
): PlaybackPlan {
  return {
    entries: plan.entries
      .map((entry) => ({
        ...entry,
        soundFromSeconds: Math.max(entry.soundFromSeconds, startSeconds),
        soundUntilSeconds: Math.min(entry.soundUntilSeconds, endSeconds),
      }))
      .filter((entry) => entry.soundFromSeconds < entry.soundUntilSeconds),
    totalSeconds: endSeconds,
  };
}

/** A mix as the transport plays it on its own. */
export interface Audition extends AuditionWindow {
  readonly transitionId: string;
  /** The two songs' titles. */
  readonly from: string;
  readonly into: string;
  /** What is heard: the window's part of the set, or of the two songs alone. */
  readonly plan: PlaybackPlan;
  /**
   * Where the outgoing song's own 0:00 falls on the plan's clock, which is
   * before it comes in when it is trimmed. A place in the mix is held against
   * this when an edit moves the mix along the set, or trims the song, so what
   * is being listened to stays under the ear.
   */
  readonly outgoingZeroSeconds: number;
  /** True when the open set plays this mix, so that the clock is the set's. */
  readonly inSet: boolean;
  /** Why it cannot be heard, in sentences; null when some of it can. */
  readonly blocker: string | null;
  /** What to expect of it, in sentences: a cut, a missing song. Null for nothing. */
  readonly note: string | null;
}

/** What an audition is worked out from. The same things the set's plan is. */
export interface AuditionSource {
  readonly set: WorkspaceSet;
  readonly tracks: readonly WorkspaceTrack[];
  readonly transitions: readonly WorkspaceTransition[];
  readonly unplayable: ReadonlyMap<string, string>;
  readonly spotify: SpotifyAccess;
  /** The open set's plan, with the effects laid over it. */
  readonly plan: PlaybackPlan;
}

/**
 * How a transition would be heard on its own, or null when one of its songs is
 * no longer in the library.
 *
 * Out of the set's own plan when the set plays it, which brings its effects
 * and whatever else overlaps the window. A set that plays the pair twice is
 * heard at the first.
 */
export function auditionOf(
  transition: WorkspaceTransition,
  source: AuditionSource,
): Audition | null {
  const order = source.plan.entries.map((entry) => entry.trackId);
  const inSet = isPlayedBySet(transition, order, source.transitions);
  const plan = inSet ? source.plan : pairPlan(transition, source);
  const at = inSet
    ? order.findIndex(
        (trackId, index) =>
          trackId === transition.sourceTrackId && order[index + 1] === transition.targetTrackId,
      )
    : 0;
  const outgoing = plan.entries[at];
  const incoming = plan.entries[at + 1];
  if (!outgoing || !incoming) return null;

  const window = auditionWindow(outgoing, incoming);
  return {
    ...window,
    transitionId: transition.id,
    from: outgoing.title,
    into: incoming.title,
    plan: clipPlan(plan, window),
    outgoingZeroSeconds: outgoing.startSeconds - outgoing.inSeconds,
    inSet,
    blocker: blockerOf(outgoing, incoming),
    note: noteOn(outgoing, incoming),
  };
}

/** The two songs as a set of their own, joined by this transition and no other. */
function pairPlan(transition: WorkspaceTransition, source: AuditionSource): PlaybackPlan {
  return buildPlan(
    pairSet(source.set, transition),
    source.tracks,
    [transition],
    source.unplayable,
    source.spotify,
  );
}

function blockerOf(outgoing: PlaybackEntry, incoming: PlaybackEntry): string | null {
  const first = outgoing.silentBecause;
  const second = incoming.silentBecause;
  if (first === null || second === null) return null;
  // "The demo has no audio files" is about both of them and said once. "Its
  // file is missing" is about one song, and has to say which.
  const why =
    first === second && !/^its?\b/.test(first)
      ? `Neither song can be played: ${first}.`
      : `Neither song can be played. ${outgoing.title}: ${first}. ${incoming.title}: ${second}.`;
  return [why, spotifyFix(first) ?? spotifyFix(second)].filter(Boolean).join(" ");
}

function noteOn(outgoing: PlaybackEntry, incoming: PlaybackEntry): string | null {
  const [heard, silent] = isAudible(outgoing) ? [outgoing, incoming] : [incoming, outgoing];
  if (!isAudible(heard)) return null;
  if (!isAudible(silent)) {
    return `Only ${heard.title} can be heard. ${silent.title}: ${silent.silentBecause}.`;
  }
  if (incoming.startSeconds >= outgoing.endSeconds) {
    return "This mix has no length yet, so one song starts where the other ends.";
  }
  if (outgoing.medium === "spotify" || incoming.medium === "spotify") {
    return "Plays as a cut: Spotify does not allow its audio to be blended.";
  }
  return null;
}
