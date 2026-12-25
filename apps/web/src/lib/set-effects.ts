/**
 * Effect clips on the timeline: where they may sit, how an edit moves them,
 * which row each is drawn on, and what each says about its place. What a clip
 * says it *does* is in `set-effect-text.ts`, beside the published versions' line.
 *
 * Pure, so the arithmetic behind "it snapped to the beat" is tested without a
 * pointer. Every time here is the song's own — seconds from the start of its
 * audio, as the API stores it (ADR-0015) — and nothing knows about pixels
 * except `stackRows`, which is handed boxes.
 */

import { beatsText, spanWords } from "./set-effect-text.js";
import type { EffectKind, EffectParams } from "./set-effects-api.js";
import {
  barBeatText,
  barsAfter,
  beatLengthAt,
  beatsIn,
  beatsOf,
  gridOf,
  lineBy,
  lineFrom,
  lineIn,
  nearestLine,
  nextLine,
  stepsOf,
  type Beats,
  type GridLine,
  type Snap,
  type SongBeats,
  type SongGrid,
} from "./song-grid.js";
import type { Box } from "./timeline-lanes.js";

/* --------------------------------------------------------------- kinds -- */

/** In the order the palette and the menus list them. */
export const EFFECT_KINDS: readonly EffectKind[] = ["filter", "echo", "reverb", "eq", "gain"];

/** The API calls a level change `gain`; on a mixer it is the level. */
export const EFFECT_LABEL: Readonly<Record<EffectKind, string>> = {
  filter: "Filter",
  echo: "Echo",
  reverb: "Reverb",
  eq: "EQ",
  gain: "Level",
};

/** True for a word this app gave a kind; a drop is data from outside. */
export function isEffectKind(value: string): value is EffectKind {
  return (EFFECT_KINDS as readonly string[]).includes(value);
}

/**
 * What a new clip does before anyone has adjusted it.
 *
 * The API's own defaults, repeated because the clip is drawn, and heard,
 * before the server has answered.
 */
export const DEFAULT_PARAMS: { readonly [K in EffectKind]: EffectParams<K> } = {
  filter: { mode: "highpass", from: 0, to: 0.7 },
  echo: { beats: 0.5, feedback: 0.5, mix: 0.5 },
  reverb: { mix: 0.35, decaySeconds: 2.5 },
  eq: { lowDb: -26, midDb: 0, highDb: 0 },
  gain: { from: 1, to: 0 },
};

/* ------------------------------------------------------------ position -- */

/** What an edit has to know about the song a clip sits on. */
export interface SongTime extends SongBeats {
  /** The whole song's, however much of it the set plays: a clip may sit anywhere in it. */
  readonly durationSeconds: number;
}

/** Where a clip is in its song. */
export interface EffectSpan {
  readonly startSeconds: number;
  readonly durationSeconds: number;
}

/** A new clip's length: a phrase, or about as long when bars cannot be counted. */
export const DEFAULT_BARS = 8;
export const DEFAULT_SECONDS = 15;

/** The shortest a clip placed freely can be made. Shorter cannot be heard as anything. */
const FREE_MIN_SECONDS = 0.05;
/** As near to a beat as makes no difference to hear: a cue is seldom exactly on one. */
const ON_BEAT_SECONDS = 0.05;

/** The API keeps times to the millisecond, so nothing finer is ever sent. */
export const toMs = (seconds: number): number => Math.round(seconds * 1000) / 1000;

/** Rounds down, for a length that must not run past the end of the song. */
const floorMs = (seconds: number): number => Math.floor(seconds * 1000 + 1e-6) / 1000;

export const clamp = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value));

/** True when a song's beats can be counted, so positions are beats and lengths bars. */
export function hasTempo(beats: Beats): beats is SongGrid | number {
  return gridOf(beats) !== null;
}

/** One beat of a song, at a moment of it, or half a second where it has none. */
export function snapStep(beats: Beats, atSeconds = 0): number {
  return beatLengthAt(stepsOf(beats), atSeconds);
}

/** The nearest beat or bar line, or the moment itself when it is being placed freely. */
function put(seconds: number, song: SongTime, snap: Snap): number {
  if (snap === "free") return seconds;
  const beats = beatsOf(song);
  return nearestLine(stepsOf(beats), seconds, lineIn(beats, snap));
}

/** The shortest a clip can be at a moment, in a song that may itself be shorter. */
function shortest(song: SongTime, snap: Snap, atSeconds: number): number {
  return Math.min(
    snap === "free" ? FREE_MIN_SECONDS : snapStep(beatsOf(song), atSeconds),
    song.durationSeconds,
  );
}

/**
 * A new clip at a moment: the default length, cut short where the song ends.
 *
 * Of a song that comes in late, `fromSeconds` is where. Together with a song
 * whose length is where it goes out, that lays a new clip over what plays,
 * where it will be heard. It can be moved off it afterwards.
 */
export function placeSpan(
  atSeconds: number,
  song: SongTime,
  snap: Snap = "beat",
  fromSeconds = 0,
): EffectSpan {
  const grid = beatsOf(song);
  const steps = stepsOf(grid);
  const { durationSeconds } = song;
  const room = Math.max(0, durationSeconds - shortest(song, snap, durationSeconds));
  const line = snap === "free" ? null : lineIn(grid, snap);
  // The last line with a beat after it, not a sliver at the very end. A song
  // can be over before its first beat, and then its start is all there is.
  const latest = line === null ? room : Math.max(0, lineBy(steps, room, line, ON_BEAT_SECONDS));
  // A song that comes in a moment after a beat comes in on it, and what is on
  // that beat starts with the song: never before it, and not a beat later.
  const earliest =
    line === null
      ? fromSeconds
      : Math.max(fromSeconds, lineFrom(steps, fromSeconds, line, ON_BEAT_SECONDS));
  // What plays of it can be too short to have a bar line. It still has beats.
  if (line === "bar" && latest < earliest) return placeSpan(atSeconds, song, "beat", fromSeconds);
  const start = clamp(put(atSeconds, song, snap), Math.min(earliest, latest), latest);
  const end = grid === null ? start + DEFAULT_SECONDS : barsAfter(grid, start, DEFAULT_BARS);
  return spanBetween(start, end, song);
}

/**
 * The same clip starting somewhere else, on this song or on another one.
 *
 * It keeps its length, so it stops where its end meets the end of the song. A
 * clip longer than the song it lands on is cut to fit.
 */
export function moveSpan(
  span: EffectSpan,
  toSeconds: number,
  song: SongTime,
  snap: Snap = "beat",
): EffectSpan {
  const durationSeconds = Math.min(span.durationSeconds, floorMs(song.durationSeconds));
  const latest = floorMs(song.durationSeconds - durationSeconds);
  return {
    startSeconds: toMs(clamp(put(toSeconds, song, snap), 0, latest)),
    durationSeconds,
  };
}

export type EffectEdge = "start" | "end";

/**
 * The same clip with one edge somewhere else and the other where it was.
 *
 * A clip that hangs past the end of its song is held to the end first: that is
 * where its edge is drawn, so that is the edge being pulled. The least that is
 * left of it is a beat. With bars, it is as far as the bar line past that.
 */
export function stretchSpan(
  span: EffectSpan,
  edge: EffectEdge,
  toSeconds: number,
  song: SongTime,
  snap: Snap = "beat",
): EffectSpan {
  const drawn = drawnSpan(span, song.durationSeconds);
  const beats = beatsOf(song);
  const isOnBars = snap === "bar" && lineIn(beats, snap) === "bar";
  const least = shortest(song, snap, drawn.startSeconds);
  const at = put(toSeconds, song, snap);
  if (edge === "start") {
    const last = drawn.endSeconds - least;
    const latest = isOnBars ? lineBy(stepsOf(beats), last, "bar") : last;
    return spanBetween(clamp(at, 0, Math.max(0, latest)), drawn.endSeconds, song);
  }
  const first = drawn.startSeconds + least;
  const earliest = isOnBars ? lineFrom(stepsOf(beats), first, "bar") : first;
  return spanBetween(
    drawn.startSeconds,
    clamp(at, Math.min(earliest, song.durationSeconds), song.durationSeconds),
    song,
  );
}

/** Both ends to the millisecond, and neither past the end of the song. */
function spanBetween(start: number, end: number, song: SongTime): EffectSpan {
  const startSeconds = toMs(start);
  const endSeconds = Math.min(toMs(end), floorMs(song.durationSeconds));
  return { startSeconds, durationSeconds: Math.max(0.001, toMs(endSeconds - startSeconds)) };
}

/** The next beat or bar line that way. Between two, the nearer end of the gap comes first. */
export function nextStep(
  seconds: number,
  direction: -1 | 1,
  beats: Beats,
  line: GridLine = "beat",
): number {
  return nextLine(stepsOf(beats), seconds, direction, lineIn(beats, line));
}

/** One step along, or null when it is already against that end of the song. */
export function nudgeSpan(
  span: EffectSpan,
  direction: -1 | 1,
  song: SongTime,
  line: GridLine = "beat",
): EffectSpan | null {
  const to = nextStep(span.startSeconds, direction, beatsOf(song), line);
  const next = moveSpan(span, to, song, line);
  return next.startSeconds === span.startSeconds ? null : next;
}

/** One step longer or shorter at the end, or null when there is no more to give. */
export function growSpan(
  span: EffectSpan,
  direction: -1 | 1,
  song: SongTime,
  line: GridLine = "beat",
): EffectSpan | null {
  const { endSeconds } = drawnSpan(span, song.durationSeconds);
  const to = nextStep(endSeconds, direction, beatsOf(song), line);
  const next = stretchSpan(span, "end", to, song, line);
  const moved = next.startSeconds + next.durationSeconds - endSeconds;
  // Held to a bar line, the only one left can be the other way.
  const isBackwards = moved * direction < -0.0015;
  return isBackwards || Math.abs(next.durationSeconds - span.durationSeconds) < 0.0015
    ? null
    : next;
}

/**
 * Where a copy goes: straight after the clip, cut short where the song ends.
 * Null when the clip already runs to the end.
 */
export function spanAfter(span: EffectSpan, song: SongTime): EffectSpan | null {
  const start = span.startSeconds + span.durationSeconds;
  const room = song.durationSeconds - start;
  if (room < shortest(song, "beat", start) - 0.0015) return null;
  return spanBetween(start, start + span.durationSeconds, song);
}

/**
 * The part of a clip that is over its song.
 *
 * A clip can hang past the end: the library's length was wrong when it was
 * made, or the file has been replaced since. It is drawn as far as the song
 * goes and says so.
 */
export function drawnSpan(
  span: EffectSpan,
  songSeconds: number,
): { readonly startSeconds: number; readonly endSeconds: number; readonly isCut: boolean } {
  const end = span.startSeconds + span.durationSeconds;
  return {
    startSeconds: Math.min(span.startSeconds, songSeconds),
    endSeconds: Math.min(end, songSeconds),
    // The library counts whole seconds, so a clip on the very end of the
    // audio is up to one past it and nothing is wrong.
    isCut: end > songSeconds + 1,
  };
}

/* -------------------------------------------------------------- target -- */

/** A song on the timeline that a clip could be laid on. */
export interface EffectTarget {
  readonly itemId: string;
  readonly deck: "a" | "b";
  /** When it comes in, on the set's clock. */
  readonly startSeconds: number;
  /** Where in its own audio it comes in. */
  readonly inSeconds: number;
  /** How long it plays. */
  readonly playedSeconds: number;
}

/**
 * The song under a pointer, or null when there is none.
 *
 * The deck comes from the pointer's height, because during a mix two songs
 * play at the same moment and time alone cannot say which was meant. A
 * pointer a little off the end of a song still means that song: the last beat
 * of one is a place people aim for, and `reachSeconds` is how far off they
 * may be.
 */
export function songAt<T extends EffectTarget>(
  songs: readonly T[],
  deck: "a" | "b",
  setSeconds: number,
  reachSeconds = 0,
): T | null {
  let nearest: T | null = null;
  let best = reachSeconds;
  for (const song of songs) {
    if (song.deck !== deck) continue;
    const away = Math.max(
      song.startSeconds - setSeconds,
      setSeconds - (song.startSeconds + song.playedSeconds),
      0,
    );
    if (away > best || (nearest !== null && away >= best)) continue;
    nearest = song;
    best = away;
  }
  return nearest;
}

/* ---------------------------------------------------------------- rows -- */

/**
 * The row each clip is drawn on, so that none covers another.
 *
 * Taken in the order given, each on the first row with room for it. The order
 * is the order they were made in, not where they start: dragging one clip
 * across another then moves at most the newer of the two, and letting go
 * never rearranges the lane.
 *
 * Boxes rather than times, because a clip is drawn wide enough to press
 * however short it is, and two short ones side by side would overlap.
 */
export function stackRows(boxes: readonly Box[]): { rows: number[]; count: number } {
  const taken: Box[][] = [];
  const rows = boxes.map((box) => {
    const isClear = (other: Box) =>
      box.x >= other.x + other.width || other.x >= box.x + box.width;
    const free = taken.findIndex((row) => row.every(isClear));
    const row = free === -1 ? taken.length : free;
    (taken[row] ??= []).push(box);
    return row;
  });
  return { rows, count: taken.length };
}

/* --------------------------------------------------------------- words -- */

/**
 * A clip's place in its song: "1:00, 8 bars" when the tempo is known, and
 * "1:00, 0:15 long" when it is not.
 */
export function spanText(span: EffectSpan, beats: Beats): string {
  const { starts, lasts } = spanWords(span, null);
  return `${starts}, ${spanBarsText(span, beats) ?? `${lasts} long`}`;
}

/** What one press of an arrow key moves a clip by, in this song. */
export function stepText(beats: Beats, line: GridLine = "beat"): string {
  if (!hasTempo(beats)) return "half a second";
  return lineIn(beats, line) === "bar" ? "a bar" : "a beat";
}

/** Where a clip is while it is being dragged: "0:55.9 · bar 32 beat 1 · 8 bars long". */
export function spanReadout(span: EffectSpan, beats: Beats): string {
  const { starts, lasts } = spanWords(span, null);
  const along = alongText(span.startSeconds, beats);
  return [
    starts,
    ...(along === null ? [] : [along]),
    `${spanBarsText(span, beats) ?? lasts} long`,
  ].join(" · ");
}

/**
 * How far into a song a moment is, in bars: "bar 32 beat 1" with the song's
 * beat grid, and "30¼ bars in" with only its tempo. Those are counted from the
 * start of the audio, and which bar that makes it is what a grid is needed to
 * say. Null when the song has neither.
 */
export function alongText(seconds: number, beats: Beats): string | null {
  const grid = gridOf(beats);
  if (grid === null) return null;
  return barBeatText(grid, seconds) ?? `${beatsText(beatsIn(grid, 0, seconds))} in`;
}

/** How long a clip is in the song's own bars, or null when they cannot be counted. */
export function spanBarsText(span: EffectSpan, beats: Beats): string | null {
  const grid = gridOf(beats);
  return grid === null ? null : beatsText(beatsIn(grid, span.startSeconds, span.durationSeconds));
}

/** Bars and beats of one, at a tempo: "8 bars", "30¼ bars", "2 beats". */
export function barsText(seconds: number, bpm: number): string {
  return beatsText(seconds / snapStep(bpm));
}

/* --------------------------------------------------------------- heard -- */

/**
 * Why an effect on this song will not be heard, or null when it will be.
 *
 * A file played here goes through the effects (ADR-0016), and so does a song that
 * Spotify plays in this tab once the DJ has turned that on (ADR-0014). Said on the
 * clip because the plan is still true and still editable: it is what the DJ
 * will do in the booth, only not something Play can demonstrate.
 */
export function plannedOnlyReason(
  title: string,
  medium: "file" | "spotify" | null,
  silentBecause: string | null = null,
  hasSpotifyEffects = false,
): string | null {
  if (medium === "file" || (medium === "spotify" && hasSpotifyEffects)) return null;
  if (medium === "spotify") {
    return `Planned only: Spotify plays ${title}, and effects on Spotify songs are off`;
  }
  // The player's own reason, a clause that follows the title and a colon.
  return `Planned only: Play cannot sound this${silentBecause === null ? "" : `. ${title}: ${silentBecause}`}`;
}
