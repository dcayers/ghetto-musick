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

import { spanWords, tenths } from "./set-effect-text.js";
import type { EffectKind, EffectParams } from "./set-effects-api.js";
import {
  barBeatText,
  barsAfter,
  beatBy,
  beatFrom,
  beatLengthAt,
  beatsIn,
  beatsOf,
  gridOf,
  nearestLine,
  nextLine,
  stepsOf,
  type Beats,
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

/** The nearest beat, or the moment itself when it is being placed freely. */
function snap(seconds: number, song: SongTime, isFree: boolean): number {
  return isFree ? seconds : nearestLine(stepsOf(beatsOf(song)), seconds);
}

/** The shortest a clip can be at a moment, in a song that may itself be shorter. */
function shortest(song: SongTime, isFree: boolean, atSeconds: number): number {
  return Math.min(
    isFree ? FREE_MIN_SECONDS : snapStep(beatsOf(song), atSeconds),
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
  isFree = false,
  fromSeconds = 0,
): EffectSpan {
  const grid = beatsOf(song);
  const steps = stepsOf(grid);
  const { durationSeconds } = song;
  const room = Math.max(0, durationSeconds - shortest(song, isFree, durationSeconds));
  // The last beat with one after it, not a sliver at the very end. A song can
  // be over before its first beat, and then its start is all there is.
  const latest = isFree ? room : Math.max(0, beatBy(steps, room, ON_BEAT_SECONDS));
  // A song that comes in a moment after a beat comes in on it, and what is on
  // that beat starts with the song: never before it, and not a beat later.
  const earliest = isFree
    ? fromSeconds
    : Math.max(fromSeconds, beatFrom(steps, fromSeconds, ON_BEAT_SECONDS));
  const start = clamp(snap(atSeconds, song, isFree), Math.min(earliest, latest), latest);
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
  isFree = false,
): EffectSpan {
  const durationSeconds = Math.min(span.durationSeconds, floorMs(song.durationSeconds));
  const latest = floorMs(song.durationSeconds - durationSeconds);
  return {
    startSeconds: toMs(clamp(snap(toSeconds, song, isFree), 0, latest)),
    durationSeconds,
  };
}

export type EffectEdge = "start" | "end";

/**
 * The same clip with one edge somewhere else and the other where it was.
 *
 * A clip that hangs past the end of its song is held to the end first: that is
 * where its edge is drawn, so that is the edge being pulled.
 */
export function stretchSpan(
  span: EffectSpan,
  edge: EffectEdge,
  toSeconds: number,
  song: SongTime,
  isFree = false,
): EffectSpan {
  const drawn = drawnSpan(span, song.durationSeconds);
  const least = shortest(song, isFree, drawn.startSeconds);
  const at = snap(toSeconds, song, isFree);
  return edge === "start"
    ? spanBetween(clamp(at, 0, Math.max(0, drawn.endSeconds - least)), drawn.endSeconds, song)
    : spanBetween(
        drawn.startSeconds,
        clamp(at, Math.min(drawn.startSeconds + least, song.durationSeconds), song.durationSeconds),
        song,
      );
}

/** Both ends to the millisecond, and neither past the end of the song. */
function spanBetween(start: number, end: number, song: SongTime): EffectSpan {
  const startSeconds = toMs(start);
  const endSeconds = Math.min(toMs(end), floorMs(song.durationSeconds));
  return { startSeconds, durationSeconds: Math.max(0.001, toMs(endSeconds - startSeconds)) };
}

/** The next beat that way. Between two beats, the nearer end of the gap comes first. */
export function nextStep(seconds: number, direction: -1 | 1, beats: Beats): number {
  return nextLine(stepsOf(beats), seconds, direction);
}

/** One beat along, or null when it is already against that end of the song. */
export function nudgeSpan(span: EffectSpan, direction: -1 | 1, song: SongTime): EffectSpan | null {
  const next = moveSpan(span, nextStep(span.startSeconds, direction, beatsOf(song)), song);
  return next.startSeconds === span.startSeconds ? null : next;
}

/** One beat longer or shorter at the end, or null when there is no more to give. */
export function growSpan(span: EffectSpan, direction: -1 | 1, song: SongTime): EffectSpan | null {
  const { endSeconds } = drawnSpan(span, song.durationSeconds);
  const next = stretchSpan(span, "end", nextStep(endSeconds, direction, beatsOf(song)), song);
  return Math.abs(next.durationSeconds - span.durationSeconds) < 0.0015 ? null : next;
}

/**
 * Where a copy goes: straight after the clip, cut short where the song ends.
 * Null when the clip already runs to the end.
 */
export function spanAfter(span: EffectSpan, song: SongTime): EffectSpan | null {
  const start = span.startSeconds + span.durationSeconds;
  const room = song.durationSeconds - start;
  if (room < shortest(song, false, start) - 0.0015) return null;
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
export function stepText(beats: Beats): string {
  return hasTempo(beats) ? "a beat" : "half a second";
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

const QUARTERS = ["", "¼", "½", "¾"] as const;

/** Bars and beats of one: "8 bars", "30¼ bars", "2 beats". Tenths off the beat. */
export function barsText(seconds: number, bpm: number): string {
  return beatsText(seconds / snapStep(bpm));
}

function beatsText(beats: number): string {
  const whole = Math.round(beats);
  const isOnBeat = Math.abs(beats - whole) < 0.02;
  if (!isOnBeat) {
    return beats < 4 ? `${tenths(beats)} beats` : `${tenths(beats / 4)} bars`;
  }
  if (whole > 0 && whole < 4) return `${whole} beat${whole === 1 ? "" : "s"}`;
  return `${Math.floor(whole / 4)}${QUARTERS[whole % 4]} bar${whole === 4 ? "" : "s"}`;
}

/* --------------------------------------------------------------- heard -- */

/**
 * Why an effect on this song will not be heard, or null when it will be.
 *
 * Only a file played here goes through the effects (ADR-0016). Said on the
 * clip because the plan is still true and still editable: it is what the DJ
 * will do in the booth, only not something Play can demonstrate.
 */
export function plannedOnlyReason(
  title: string,
  medium: "file" | "spotify" | null,
  silentBecause: string | null = null,
): string | null {
  if (medium === "file") return null;
  if (medium === "spotify") {
    return `Planned only: Spotify plays ${title}, and its sound cannot be changed`;
  }
  // The player's own reason, a clause that follows the title and a colon.
  return `Planned only: Play cannot sound this${silentBecause === null ? "" : `. ${title}: ${silentBecause}`}`;
}
