/**
 * Musical position on a beat grid — plan §7.2.
 *
 * "Store positions in milliseconds and, when a beatgrid exists, musical
 * position {bar, beat, fraction}. Milliseconds alone drift after grid edits."
 * This is the conversion: a time in a track, and the grid that says where its
 * beats are, to the bar and beat that time falls on.
 *
 * A grid is a short list of anchors, not a list of beats. Each anchor is a
 * position and the tempo that holds from there to the next one, so a track at
 * a steady tempo has exactly one. Every beat follows from them.
 */

/** One anchor of a beat grid. Structurally what the API returns for a track. */
export interface BeatGridAnchor {
  /** Milliseconds from the start of the audio. */
  readonly positionMs: number;
  /** Tempo from this anchor to the next, or to the end of the track. */
  readonly bpm: number;
  /** Whole beats to the next anchor. Null on the last one. */
  readonly beatsUntilNext: number | null;
}

export interface MusicalPosition {
  /**
   * Counted from 1 at the grid's first anchor. A position ahead of that anchor
   * is in bar 0 or below: there is no bar "minus one half", and clamping to 1
   * would put an intro cue on the downbeat it comes before.
   */
  readonly bar: number;
  /** 1 to the number of beats in a bar. */
  readonly beat: number;
  /** How far past that beat, as a fraction of a beat: 0 up to, not including, 1. */
  readonly fraction: number;
}

export const DEFAULT_BEATS_PER_BAR = 4;

/**
 * How finely a stored position is known, in milliseconds.
 *
 * A cue is stored as a whole number of milliseconds and a beat almost never
 * falls on one, so a cue the DJ put exactly on a beat is recorded up to a
 * millisecond off it — half if the writer rounded, a whole one if it
 * truncated, and which Serato does is not documented. Inside that millisecond
 * the difference is the rounding, not the timing, and the position is on the
 * beat. Without this a cue on a bar's first beat can read as "beat 4, 99.9%
 * of the way through", in the bar before.
 *
 * It is not a quantise. A cue ten milliseconds late is ten milliseconds late:
 * hand-set cues in a real library sit that far from the grid, and that
 * distance is information.
 */
const POSITION_RESOLUTION_MS = 1;

interface Located {
  /** Beats from the grid's first anchor. Fractional; negative ahead of it. */
  readonly beats: number;
  /** The tempo in force at the position. */
  readonly bpm: number;
}

function locate(grid: readonly BeatGridAnchor[], positionMs: number): Located | null {
  const first = grid[0];
  if (first === undefined || !Number.isFinite(positionMs)) return null;

  let anchor = first;
  let beatsBefore = 0;
  for (let i = 1; i < grid.length; i += 1) {
    const next = grid[i]!;
    if (next.positionMs > positionMs) break;
    // A section's length in beats is what the grid says it is; the tempo is
    // only used inside a section.
    if (anchor.beatsUntilNext === null) return null;
    beatsBefore += anchor.beatsUntilNext;
    anchor = next;
  }

  if (!Number.isFinite(anchor.bpm) || anchor.bpm <= 0) return null;
  return {
    beats: beatsBefore + ((positionMs - anchor.positionMs) * anchor.bpm) / 60_000,
    bpm: anchor.bpm,
  };
}

/**
 * Beats from the grid's first anchor to `positionMs`.
 *
 * Fractional, and negative ahead of the first anchor, where the first
 * section's tempo is carried backwards. Null for an empty grid, and for one
 * whose anchors cannot place a beat (a tempo that is not a positive number, a
 * middle anchor with no beat count) — no answer, rather than a beat number
 * built on a division by zero.
 */
export function beatsFromGridStart(
  grid: readonly BeatGridAnchor[],
  positionMs: number,
): number | null {
  return locate(grid, positionMs)?.beats ?? null;
}

/**
 * The bar, beat and fraction a time falls on, or null when the grid cannot
 * say.
 *
 * `beatsPerBar` defaults to four. Serato's grid has no time signature in it —
 * it counts in fours — so that is what a position read from a Serato grid
 * means.
 */
export function musicalPositionAt(
  grid: readonly BeatGridAnchor[],
  positionMs: number,
  beatsPerBar: number = DEFAULT_BEATS_PER_BAR,
): MusicalPosition | null {
  if (!Number.isInteger(beatsPerBar) || beatsPerBar < 1) return null;

  const located = locate(grid, positionMs);
  if (located === null) return null;

  // The resolution, as a fraction of a beat at this tempo. The sliver on top
  // absorbs float error in a position that is exactly a millisecond out.
  const tolerance = (POSITION_RESOLUTION_MS * located.bpm) / 60_000 + 1e-9;
  const nearest = Math.round(located.beats);
  const beats = Math.abs(located.beats - nearest) <= tolerance ? nearest : located.beats;

  const whole = Math.floor(beats);
  const barIndex = Math.floor(whole / beatsPerBar);
  return {
    bar: barIndex + 1,
    beat: whole - barIndex * beatsPerBar + 1,
    fraction: beats - whole,
  };
}
