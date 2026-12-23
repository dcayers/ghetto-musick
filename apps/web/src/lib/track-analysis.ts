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
  const floorBeat = (position.bar - 1) * beatsPerBar + (position.beat - 1);
  const exact = floorBeat + position.fraction;
  const nearest = Math.round(exact);
  const onBeat = Math.abs(exact - nearest) <= ON_BEAT_TOLERANCE_BEATS;
  const whole = onBeat ? nearest : floorBeat;

  // Before the grid starts there is no bar to name: bars count from 1.
  if (whole < 0) return "Before bar 1";

  const bar = Math.floor(whole / beatsPerBar) + 1;
  const beat = (whole % beatsPerBar) + 1;
  if (onBeat) return `Bar ${bar} · beat ${beat}`;
  // Off the beat by more than the tolerance, so the tenth is between 1 and 9.
  return `Bar ${bar} · beat ${beat}.${Math.round(position.fraction * 10)}`;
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
  const channel = (offset: number) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return luminance > 0.179 ? "dark" : "light";
}
