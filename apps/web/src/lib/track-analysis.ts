import { DEFAULT_BEATS_PER_BAR } from "@flowgraph/domain";

import type { BeatGridMarker, MusicalPosition, TrackAnalysis } from "./track-analysis-api.js";
import type { TrackSource } from "./workspace-data.js";

/**
 * How the inspector words a track's stored timing data.
 *
 * Pure, so the sentences and the rounding are tested without a renderer. The
 * data itself is read by the API from the tags Serato writes inside the audio
 * file; nothing here measures audio.
 */

/**
 * A cue's position, to the millisecond it is stored at.
 *
 * `formatDuration` rounds to the second, which puts a cue at 0:00.419 and a
 * cue at 0:00.000 on the same line. A cue is a point a DJ placed by ear on a
 * transient, so the digits that distinguish it are the ones after the second.
 */
export function formatCueTime(positionMs: number): string {
  const total = Math.max(0, Math.round(positionMs));
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor((total % 3_600_000) / 60_000);
  const seconds = Math.floor((total % 60_000) / 1000);
  const millis = String(total % 1000).padStart(3, "0");
  const clock =
    hours > 0
      ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
      : `${minutes}:${String(seconds).padStart(2, "0")}`;
  return `${clock}.${millis}`;
}

/**
 * How far from a beat a cue may sit and still be named by that beat alone.
 *
 * An eighth of a beat is 56 ms at 134 BPM. Hand-set cues land a few
 * milliseconds either side of the grid — the first cue of the file this was
 * checked against is 3 ms *before* the grid's first beat — so naming the beat
 * a cue is *in* (the floor) would call that one "bar 0, beat 4". Past the
 * tolerance the cue is deliberately between beats and the label says so.
 */
export const ON_BEAT_TOLERANCE_BEATS = 0.125;

/**
 * Where a cue falls in the bar, in words: "Bar 17 · beat 1".
 *
 * Null when the track has no beat grid to count against. The position handed
 * in is the floor the API stores (bar, beat, fraction past that beat); the
 * label names the *nearest* beat when the cue is on one, and the beat with a
 * tenth when it is not.
 */
export function cueBeatLabel(
  position: MusicalPosition | null,
  beatsPerBar: number = DEFAULT_BEATS_PER_BAR,
): string | null {
  if (position === null) return null;

  // Beats from the grid's first beat; negative before it.
  const named = nameOfBeat(
    (position.bar - 1) * beatsPerBar + (position.beat - 1) + position.fraction,
    beatsPerBar,
  );
  return named === null ? "Before bar 1" : `Bar ${named.bar} · beat ${named.beat}`;
}

/**
 * The bar and beat to call a moment by, from how many beats it is past the
 * grid's first: the nearest beat when it is on one, and the beat it is in with
 * a tenth when it is not. Null before the grid starts, where there is no bar
 * to name: bars count from 1.
 */
export function nameOfBeat(
  exact: number,
  beatsPerBar: number = DEFAULT_BEATS_PER_BAR,
): { readonly bar: number; readonly beat: string } | null {
  const nearest = Math.round(exact);
  const onBeat = Math.abs(exact - nearest) <= ON_BEAT_TOLERANCE_BEATS;
  const whole = onBeat ? nearest : Math.floor(exact);
  if (whole < 0) return null;

  const beat = (whole % beatsPerBar) + 1;
  // Off the beat by more than the tolerance, so the tenth is between 1 and 9.
  const past = onBeat ? "" : `.${Math.round((exact - whole) * 10)}`;
  return { bar: Math.floor(whole / beatsPerBar) + 1, beat: `${beat}${past}` };
}

/** A tempo to two places, without trailing zeros: 133.99, 128, 87.5. */
export function formatGridBpm(bpm: number): string {
  return String(Math.round(bpm * 100) / 100);
}

/**
 * One sentence for the beat grid, or null when the file has none.
 *
 * A grid is one marker for a steady track and several for one whose tempo
 * moves; the second kind is summarised by its range rather than listed.
 */
export function beatGridSummary(grid: readonly BeatGridMarker[]): string | null {
  const first = grid[0];
  if (first === undefined) return null;
  const start = `first beat at ${formatCueTime(first.positionMs)}`;

  const tempos = grid.map((marker) => marker.bpm);
  const slowest = formatGridBpm(Math.min(...tempos));
  const fastest = formatGridBpm(Math.max(...tempos));
  if (slowest === fastest) return `Beat grid at ${slowest} BPM, ${start}.`;
  return `Beat grid in ${grid.length} sections, ${slowest} to ${fastest} BPM, ${start}.`;
}

/**
 * The sentence that opens the Hot Cues section for a track from the library.
 *
 * Every state gets one, because each is a different answer to "where are my
 * cues": none set, never analysed, a format FlowGraph does not read, a file
 * that is gone, a track that never had a file.
 */
export function cueSectionMessage(
  analysis: Pick<TrackAnalysis, "status" | "cues">,
  source: TrackSource | null,
): string {
  switch (analysis.status) {
    case "analysed":
      return analysis.cues.length > 0
        ? "Read from this file's Serato tags."
        : "Serato has analysed this file, and it has no hot cues set.";
    case "not_analysed":
      return "Serato has not analysed this file, so it holds no beat grid or cue points.";
    case "unsupported":
      return "FlowGraph reads Serato markers from MP3 and AIFF files. This file is another format.";
    case "unreadable":
      return "FlowGraph could not read this file's tags.";
    case "not_read":
      if (source === "streaming") {
        return "A streaming track has no file, so there are no Serato markers to read.";
      }
      if (source === "missing") {
        return "The file is missing, so its Serato markers cannot be read.";
      }
      if (source === null) {
        return "This track has no file record, so there are no Serato markers to read.";
      }
      return "FlowGraph has not read this file's Serato markers yet. Import from Serato to read them.";
  }
}

/**
 * Whether a number set on `hex` should be dark or light to stay legible.
 *
 * A cue's colour is the DJ's own data — the colour of the pad on their
 * controller — so the chip carries it, and the ink over it has to follow.
 * The crossover is where black and white give the same WCAG contrast; taking
 * the better side keeps every colour above 4.5:1.
 */
export function inkOn(hex: string): "dark" | "light" {
  return luminance(channels(hex)) > 0.179 ? "dark" : "light";
}

/** Red, green and blue, 0 to 255. */
const channels = (hex: string): number[] =>
  [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));

/** WCAG's relative luminance, 0 for black to 1 for white. */
function luminance(rgb: readonly number[]): number {
  const [red = 0, green = 0, blue = 0] = rgb.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** What 3:1 takes on the lightest ground a clip has, `--color-surface-overlay`. */
const LEAST_LINE_LUMINANCE = 0.136;

/**
 * A pad's colour for something as thin as a line on the app's dark ground.
 *
 * Serato's deep blue and its reds are all but black there. One that is too
 * dark is mixed with white until it has the 3:1 a mark needs, which keeps it
 * recognisably itself; the rest are left exactly as they are.
 */
export function lineColor(hex: string): string {
  const rgb = channels(hex);
  let mixed = rgb;
  for (let white = 0.05; luminance(mixed) < LEAST_LINE_LUMINANCE && white <= 1; white += 0.05) {
    mixed = rgb.map((channel) => Math.round(channel + (255 - channel) * white));
  }
  return `#${mixed.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}
