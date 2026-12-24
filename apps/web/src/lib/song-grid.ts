/**
 * Where a song's beats are: the one place that knows.
 *
 * A song Serato has analysed has a beat grid, and a real one does not start at
 * 0:00 of the file: the first beat of one is at 0:00.422, and a beat counted
 * from the start of the audio is off by most of a beat all the way through. So
 * the grid is used wherever there is one.
 *
 * A song without one is counted at its tempo from the first beat the DJ set for
 * it (ADR-0019), or from 0:00 where none is set. The second is right about how
 * long a beat is and only guesses where it falls, so it has no bars: `hasBars`
 * tells it from the others, for anything that would name one or stop at it.
 *
 * Pure, and in the song's own seconds throughout, as trims and effects are.
 */

import { DEFAULT_BEATS_PER_BAR } from "@flowgraph/domain";

import { nameOfBeat } from "./track-analysis.js";
import type { BeatGridMarker, MusicalPosition } from "./track-analysis-api.js";
import { secondsPerBar } from "./timeline-layout.js";

/** A stretch of a song at one tempo. */
export interface GridSection {
  /** Where its first beat is. */
  readonly startSeconds: number;
  readonly beatSeconds: number;
  /** Which beat of the song that is, counted from 0 at the grid's first. */
  readonly firstBeat: number;
}

export interface SongGrid {
  /**
   * True for a grid read from the song's file, which knows which beat is the
   * first of a bar. One made from a tempo does not.
   */
  readonly isRead: boolean;
  /**
   * True for one counted from a first beat that the DJ set. They said that it
   * starts a bar, so it knows its bars too, and it is only as exact as they
   * were: whatever draws it shows which of the two it is.
   */
  readonly isByHand?: true;
  /**
   * In order, and never empty. The first is carried backwards to the start of
   * the audio, and each lasts until the next one starts.
   */
  readonly sections: readonly [GridSection, ...GridSection[]];
}

/** A song's beats as they are known: its grid, or only its tempo, or neither. */
export type Beats = SongGrid | number | null;

/** What a song carries to have its beats counted. */
export interface SongBeats {
  /** Null when it is not known. */
  readonly bpm: number | null;
  /** The grid read from its file, or counted from the first beat the DJ set. */
  readonly grid?: SongGrid | null;
}

/** Times are kept to the millisecond, so one on a beat is only ever almost on it. */
const SAME = 0.0015;

const steady = (beatSeconds: number): SongGrid => ({
  isRead: false,
  sections: [{ startSeconds: 0, beatSeconds, firstBeat: 0 }],
});

/** Half a second at a time, for moving about in a song whose beats cannot be counted. */
const HALF_SECONDS = steady(0.5);

/**
 * A song's beats from its analysis, or from its tempo when that has no grid to
 * use. Null when it has neither, and there are no beats to count.
 */
export function songGrid(
  beatGrid: readonly BeatGridMarker[] | null | undefined,
  bpm: number | null,
): SongGrid | null {
  return readGrid(beatGrid ?? []) ?? gridOf(bpm);
}

/** The grid in an analysis, or null when it is empty or cannot place a beat. */
export function readGrid(beatGrid: readonly BeatGridMarker[]): SongGrid | null {
  const sections: GridSection[] = [];
  let firstBeat = 0;
  for (const [index, marker] of beatGrid.entries()) {
    const next = beatGrid[index + 1];
    const startSeconds = marker.positionMs / 1000;
    // How long a section is in beats is what the grid says it is, so its last
    // beat meets the next one's first however the tempo was rounded.
    const beatSeconds =
      next === undefined
        ? 60 / marker.bpm
        : (next.positionMs - marker.positionMs) / 1000 / (marker.beatsUntilNext ?? 0);
    if (!Number.isFinite(startSeconds) || !Number.isFinite(beatSeconds) || beatSeconds <= 0) {
      return null;
    }
    sections.push({ startSeconds, beatSeconds, firstBeat });
    firstBeat += marker.beatsUntilNext ?? 0;
  }
  const [first, ...rest] = sections;
  return first === undefined ? null : { isRead: true, sections: [first, ...rest] };
}

/**
 * The grid a DJ makes with a tempo and the first beat of a bar. Null without
 * either.
 *
 * They may have taken any bar for it, from the middle of the song where the
 * drums are clear. So bar 1 is the first that starts in the song's audio, as
 * far back from there as whole bars go, and the beat they set stays exactly
 * where they put it whatever the tempo is changed to.
 */
export function handGrid(
  bpm: number | null,
  firstBeatSeconds: number | null | undefined,
): SongGrid | null {
  if (bpm === null || bpm <= 0 || firstBeatSeconds == null) return null;
  const beatSeconds = secondsPerBar(bpm) / DEFAULT_BEATS_PER_BAR;
  // A little over, for a first beat that is a whole number of bars in.
  const barsBefore = Math.floor(firstBeatSeconds / secondsPerBar(bpm) + 1e-6);
  return {
    isRead: false,
    isByHand: true,
    sections: [
      { startSeconds: firstBeatSeconds, beatSeconds, firstBeat: barsBefore * DEFAULT_BEATS_PER_BAR },
    ],
  };
}

/** Whether a song's bars are known, and not only how long one is. */
export const hasBars = (grid: SongGrid | null): grid is SongGrid =>
  grid !== null && (grid.isRead || grid.isByHand === true);

/** The same for beats that may be only a tempo, which is counted from 0:00. */
export function gridOf(beats: Beats): SongGrid | null {
  if (typeof beats !== "number") return beats;
  return beats > 0 ? steady(secondsPerBar(beats) / DEFAULT_BEATS_PER_BAR) : null;
}

/** A song's beats: its grid, or its tempo until there is one. */
export function beatsOf(song: SongBeats): SongGrid | null {
  return song.grid ?? gridOf(song.bpm);
}

/** Somewhere to step to in any song: its beats, or half seconds where it has none. */
export function stepsOf(beats: Beats): SongGrid {
  return gridOf(beats) ?? HALF_SECONDS;
}

/* ------------------------------------------------------------ counting -- */

/** The last section to start by a moment or a beat, or the first of them all. */
function sectionBy({ sections }: SongGrid, isStarted: (section: GridSection) => boolean): GridSection {
  return sections.findLast(isStarted) ?? sections[0];
}

const sectionAt = (grid: SongGrid, seconds: number): GridSection =>
  sectionBy(grid, (section) => section.startSeconds <= seconds);

/** Beats from the grid's first to a moment: a fraction between two, negative before it. */
export function beatAt(grid: SongGrid, seconds: number): number {
  const { startSeconds, beatSeconds, firstBeat } = sectionAt(grid, seconds);
  return firstBeat + (seconds - startSeconds) / beatSeconds;
}

/** When a beat is, counted from 0 at the grid's first. */
export function timeOfBeat(grid: SongGrid, beat: number): number {
  const section = sectionBy(grid, ({ firstBeat }) => firstBeat <= beat);
  return section.startSeconds + (beat - section.firstBeat) * section.beatSeconds;
}

/** How long the beat at a moment lasts. */
export function beatLengthAt(grid: SongGrid, seconds: number): number {
  return sectionAt(grid, seconds).beatSeconds;
}

/** How long a bar is, counted at the tempo of a moment. */
export function barLengthAt(grid: SongGrid, seconds: number): number {
  return beatLengthAt(grid, seconds) * DEFAULT_BEATS_PER_BAR;
}

/** How many beats a stretch of a song lasts. */
export function beatsIn(grid: SongGrid, startSeconds: number, lengthSeconds: number): number {
  const endSeconds = startSeconds + lengthSeconds;
  const section = sectionAt(grid, startSeconds);
  return section === sectionAt(grid, endSeconds)
    ? lengthSeconds / section.beatSeconds
    : beatAt(grid, endSeconds) - beatAt(grid, startSeconds);
}

export function barsIn(grid: SongGrid, startSeconds: number, lengthSeconds: number): number {
  return beatsIn(grid, startSeconds, lengthSeconds) / DEFAULT_BEATS_PER_BAR;
}

/** The moment so many bars after another. */
export function barsAfter(grid: SongGrid, seconds: number, bars: number): number {
  const beats = bars * DEFAULT_BEATS_PER_BAR;
  const section = sectionAt(grid, seconds);
  const to = seconds + beats * section.beatSeconds;
  return section === sectionAt(grid, to) ? to : timeOfBeat(grid, beatAt(grid, seconds) + beats);
}

/* ------------------------------------------------------------- finding -- */

export type GridLine = "beat" | "bar";

/** What something is put on: the nearest line, or nothing, exactly where it is held. */
export type Snap = GridLine | "free";

/**
 * The line that can be used in a song. Which beat is the first of a bar is only
 * known from its file or from the DJ, so a song without a grid is held to its
 * beats whatever was asked for: a bar line that is off by a beat is worse than
 * none.
 */
export const lineIn = (beats: Beats, line: GridLine): GridLine =>
  hasBars(gridOf(beats)) ? line : "beat";

const beatsPer = (line: GridLine): number => (line === "bar" ? DEFAULT_BEATS_PER_BAR : 1);

/** The beat or the bar line nearest a moment. It can be before the audio starts. */
export function nearestLine(grid: SongGrid, seconds: number, line: GridLine = "beat"): number {
  const per = beatsPer(line);
  return timeOfBeat(grid, Math.round(beatAt(grid, seconds) / per) * per);
}

/**
 * The next beat or bar line that way. Between two, the nearer end of the gap
 * comes first; on one, the one after it.
 */
export function nextLine(
  grid: SongGrid,
  seconds: number,
  direction: -1 | 1,
  line: GridLine = "beat",
): number {
  const per = beatsPer(line);
  const at = beatAt(grid, seconds) / per;
  const nearest = Math.round(at);
  const isOnLine = Math.abs(timeOfBeat(grid, nearest * per) - seconds) < SAME;
  const to = isOnLine ? nearest + direction : direction === 1 ? Math.ceil(at) : Math.floor(at);
  return timeOfBeat(grid, to * per);
}

/** The line a moment is on, or as near to as `withinSeconds`. Null between two. */
function lineOn(
  grid: SongGrid,
  seconds: number,
  line: GridLine,
  withinSeconds: number,
): number | null {
  const nearest = nearestLine(grid, seconds, line);
  return Math.abs(nearest - seconds) < withinSeconds ? nearest : null;
}

/**
 * The last beat or bar line at or before a moment. One that is after it by less
 * than `withinSeconds` is at it, which is a rounding unless more is asked for.
 */
export function lineBy(
  grid: SongGrid,
  seconds: number,
  line: GridLine = "beat",
  withinSeconds = SAME,
): number {
  const per = beatsPer(line);
  return (
    lineOn(grid, seconds, line, withinSeconds) ??
    timeOfBeat(grid, Math.floor(beatAt(grid, seconds) / per) * per)
  );
}

/** The first one at or after a moment, by the same rule. */
export function lineFrom(
  grid: SongGrid,
  seconds: number,
  line: GridLine = "beat",
  withinSeconds = SAME,
): number {
  const per = beatsPer(line);
  return (
    lineOn(grid, seconds, line, withinSeconds) ??
    timeOfBeat(grid, Math.ceil(beatAt(grid, seconds) / per) * per)
  );
}

/* -------------------------------------------------------------- naming -- */

/**
 * The bar and beat a moment is in, counted from 1, and how far past that beat
 * it is. The same answer as the API's for a cue (`musicalPositionAt`): within
 * a millisecond of a beat is on it.
 */
export function positionAt(grid: SongGrid, seconds: number): MusicalPosition {
  const exact = beatAt(grid, seconds);
  const nearest = Math.round(exact);
  const tolerance = 0.001 / beatLengthAt(grid, seconds) + 1e-9;
  const beats = Math.abs(exact - nearest) <= tolerance ? nearest : exact;
  const whole = Math.floor(beats);
  const bar = Math.floor(whole / DEFAULT_BEATS_PER_BAR);
  return { bar: bar + 1, beat: whole - bar * DEFAULT_BEATS_PER_BAR + 1, fraction: beats - whole };
}

/**
 * A moment by its bar and beat: "bar 32 beat 1", "bar 32 beat 1.4" for one
 * between two beats, "before bar 1" for one in the lead-in. Null for beats that
 * are only counted from a tempo, which cannot say which bar anything is in.
 */
export function barBeatText(beats: Beats, seconds: number): string | null {
  const grid = gridOf(beats);
  if (!hasBars(grid)) return null;
  const named = nameOfBeat(beatAt(grid, seconds));
  return named === null ? "before bar 1" : `bar ${named.bar} beat ${named.beat}`;
}
