/**
 * A song's hot cues, as the Timeline uses them: marks on its clip, somewhere
 * for an edge to snap to, and words for both.
 *
 * Pure, and in the song's own seconds, so a cue stays on its music when a trim
 * moves the clocks.
 */

import { clockTenths } from "./set-effect-text.js";
import { barBeatText, type Beats } from "./song-grid.js";
import type { TrackCue } from "./track-analysis-api.js";

export interface SongCue {
  readonly id: string;
  /** As it is printed on the controller, from 1. */
  readonly pad: number;
  /** Where it is in the song. */
  readonly seconds: number;
  /** What the DJ called it, or null when they did not. */
  readonly name: string | null;
  /** The pad's colour, `#rrggbb`. Null when the file does not say. */
  readonly color: string | null;
}

/** In pad order, as the API gives them. */
export function songCues(cues: readonly TrackCue[]): SongCue[] {
  return cues.map(({ id, slot, positionMs, name, color }) => ({
    id,
    pad: slot + 1,
    seconds: positionMs / 1000,
    // A name of nothing but spaces is not one.
    name: name?.trim() || null,
    color,
  }));
}

/** Times are kept to the millisecond, so two this close are the same one. */
const SAME = 0.0015;

/** True for a cue in the part of the song that plays. One at the out point is not reached. */
export function isPlayed(
  { seconds }: Pick<SongCue, "seconds">,
  { inSeconds, outSeconds }: { readonly inSeconds: number; readonly outSeconds: number },
): boolean {
  return seconds >= inSeconds - SAME && seconds < outSeconds - SAME;
}

/* --------------------------------------------------------------- words -- */

/** "cue 2, Drop", or "cue 2" for one without a name. */
export function cueName({ pad, name }: SongCue): string {
  return name === null ? `cue ${pad}` : `cue ${pad}, ${name}`;
}

/**
 * Cues at one place: "cue 2, Drop", or "cues 3, 4 and 5" when the DJ has set
 * several there. The names are left out of those, which would run together.
 */
export function cuesName(cues: readonly SongCue[]): string {
  const [first, ...rest] = cues;
  if (first === undefined) return "";
  if (rest.length === 0) return cueName(first);
  const pads = cues.map(({ pad }) => pad);
  return `cues ${pads.slice(0, -1).join(", ")} and ${pads.at(-1)}`;
}

/** "Cue 2, Drop: 0:55.9, bar 32 beat 1". Without a beat grid there is no bar to give. */
export function cueLabel(cue: SongCue, beats: Beats): string {
  const at = [clockTenths(cue.seconds), barBeatText(beats, cue.seconds)];
  const name = cueName(cue);
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}: ${at.filter((part) => part !== null).join(", ")}`;
}
