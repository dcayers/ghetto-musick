/**
 * Trimming a clip: where its in and out points may go, what they snap to, and
 * what is said about them (ADR-0018).
 *
 * Pure, so "it stopped at the end of the song" is tested without a pointer.
 * Every time here is the song's own, counted from the start of its audio. How
 * a trim moves everything after it on the set's clock is `timeline-layout.ts`'s
 * business and none of this module's.
 */

import { clockTenths } from "./set-effect-text.js";
import { clamp, nextStep, toMs } from "./set-effects.js";
import type { TrimPoints } from "./set-api.js";
import {
  barLengthAt,
  beatLengthAt,
  beatsOf,
  lineBy,
  lineFrom,
  lineIn,
  nearestLine,
  stepsOf,
  type GridLine,
  type Snap,
  type SongBeats,
} from "./song-grid.js";
import { snapTo, type SnapPoint } from "./timeline-snap.js";

export type { TrimPoints };

/** The point being moved: where the clip comes in, or where it goes out. */
export type TrimEdge = "in" | "out";

/** The part of the song that plays, with neither end left to be worked out. */
export interface Stretch {
  readonly inSeconds: number;
  readonly outSeconds: number;
}

/** What a trim has to know about the song under the clip. */
export interface TrimSong extends SongBeats {
  /** The whole song's length, or the one assumed for it. */
  readonly audioSeconds: number;
}

/**
 * The least of a song that can be left: one bar, or as long as one usually is.
 *
 * Shorter is not a song any more but a sample, and at most zooms it is a clip
 * too thin to take hold of again.
 */
const SHORTEST_WITHOUT_TEMPO = 2;

/** That in words. */
const shortestText = (song: TrimSong): string =>
  beatsOf(song) === null ? "two seconds" : "one bar";

/** Times are kept to the millisecond, so two this close are the same one. */
const SAME = 0.0015;

export function shortestStretch(song: TrimSong, atSeconds = 0): number {
  const grid = beatsOf(song);
  const least = grid === null ? SHORTEST_WITHOUT_TEMPO : barLengthAt(grid, atSeconds);
  return Math.min(least, song.audioSeconds);
}

/**
 * The stretch with one point somewhere else and the other where it was.
 *
 * Snapped to the beat or the bar line, or to half a second when the tempo is
 * not known. The two ends of the audio are somewhere to snap to as well: a song
 * hardly ever starts or ends on a beat, and one pulled out to its end should
 * play to its end.
 */
export function trimTo(
  stretch: Stretch,
  edge: TrimEdge,
  toSeconds: number,
  song: TrimSong,
  snap: Snap = "beat",
): Stretch {
  const beats = beatsOf(song);
  const steps = stepsOf(beats);
  const line = snap === "free" ? null : lineIn(beats, snap);
  const isOnBars = line === "bar";
  const nearest = line === null ? toSeconds : nearestLine(steps, toSeconds, line);
  const { audioSeconds } = song;
  if (edge === "in") {
    const isAtStart = Math.abs(toSeconds) < Math.abs(nearest - toSeconds);
    const last = stretch.outSeconds - shortestStretch(song, stretch.outSeconds);
    const latest = Math.max(0, isOnBars ? lineBy(steps, last, line) : last);
    return { ...stretch, inSeconds: toMs(clamp(isAtStart ? 0 : nearest, 0, latest)) };
  }
  // The end wins over a beat that is as near, and a bar line only when it is
  // nearer: the last one can be most of a bar before the end.
  const left = audioSeconds - toSeconds;
  const isAtEnd =
    line !== null &&
    left < (isOnBars ? Math.abs(nearest - toSeconds) : beatLengthAt(steps, toSeconds) / 2);
  const at = isAtEnd ? audioSeconds : nearest;
  const first = stretch.inSeconds + shortestStretch(song, stretch.inSeconds);
  const earliest = Math.min(audioSeconds, isOnBars ? lineFrom(steps, first, line) : first);
  return {
    ...stretch,
    outSeconds: Math.min(audioSeconds, toMs(clamp(at, earliest, audioSeconds))),
  };
}

/**
 * As `trimTo`, taking the first of the points near the edge that it can be put
 * at before the beat or the bar line. `near` is nearest first, and empty when
 * it is free.
 */
export function snapTrim(
  stretch: Stretch,
  edge: TrimEdge,
  toSeconds: number,
  song: TrimSong,
  near: readonly SnapPoint[],
  snap: Snap = "beat",
): { readonly stretch: Stretch; readonly snap: SnapPoint | null } {
  const snapped = snapTo(near, ({ seconds }) => {
    const placed = trimTo(stretch, edge, seconds, song, "free");
    const at = edge === "in" ? placed.inSeconds : placed.outSeconds;
    return Math.abs(at - seconds) < SAME ? placed : null;
  });
  return snapped === null
    ? { stretch: trimTo(stretch, edge, toSeconds, song, snap), snap: null }
    : { stretch: snapped.placed, snap: snapped.point };
}

/**
 * One end put on a hot cue, or why it cannot go there: a clause that follows
 * the cue's name in the menu.
 */
export function trimToCue(
  stretch: Stretch,
  edge: TrimEdge,
  cueSeconds: number,
  song: TrimSong,
): { readonly stretch: Stretch } | { readonly reason: string } {
  const { inSeconds, outSeconds } = stretch;
  const from = edge === "in" ? inSeconds : outSeconds;
  if (Math.abs(cueSeconds - from) < SAME) {
    return { reason: edge === "in" ? "already comes in here" : "already goes out here" };
  }
  if (cueSeconds > song.audioSeconds) return { reason: "later than the song is drawn" };
  const left = edge === "in" ? outSeconds - cueSeconds : cueSeconds - inSeconds;
  if (left <= 0) return { reason: edge === "in" ? "it goes out before this" : "it comes in after this" };
  const least = shortestStretch(song, edge === "in" ? outSeconds : inSeconds);
  if (left < least - SAME) return { reason: `would leave less than ${shortestText(song)}` };
  return { stretch: trimTo(stretch, edge, cueSeconds, song, "free") };
}

/** One beat or bar earlier or later at one end, or null when it can go no further. */
export function nudgeTrim(
  stretch: Stretch,
  edge: TrimEdge,
  direction: -1 | 1,
  song: TrimSong,
  line: GridLine = "beat",
): Stretch | null {
  const from = edge === "in" ? stretch.inSeconds : stretch.outSeconds;
  const beats = beatsOf(song);
  // A beat is placed freely, because the next one is already a beat: snapping
  // it again would pull the last one before the end of the song back to the end.
  const snap = lineIn(beats, line) === "bar" ? "bar" : "free";
  const next = trimTo(stretch, edge, nextStep(from, direction, beats, line), song, snap);
  const to = edge === "in" ? next.inSeconds : next.outSeconds;
  // Held to a bar line, the only one left can be the other way.
  return (to - from) * direction < SAME ? null : next;
}

/**
 * The points to keep once a stretch has been moved.
 *
 * An end that is the song's own is kept as no point at all, so a song that
 * turns out to be longer still plays to its end. An out point that was not
 * moved is kept just as it was stored, wherever that is: only an edit to it
 * may change what it says.
 */
export function movedPoints(
  stored: TrimPoints,
  from: Stretch,
  to: Stretch,
  song: TrimSong,
): TrimPoints {
  const out = to.outSeconds >= song.audioSeconds ? null : to.outSeconds;
  return {
    inSeconds: to.inSeconds <= 0 ? null : to.inSeconds,
    outSeconds: to.outSeconds === from.outSeconds ? stored.outSeconds : out,
  };
}

export const UNTRIMMED: TrimPoints = { inSeconds: null, outSeconds: null };

/** An item's own points, from among these. None for one that is not there. */
export function pointsOf(
  items: readonly (Partial<TrimPoints> & { readonly id: string })[],
  itemId: string,
): TrimPoints {
  const item = items.find(({ id }) => id === itemId);
  return { inSeconds: item?.inSeconds ?? null, outSeconds: item?.outSeconds ?? null };
}

export const samePoints = (a: TrimPoints, b: TrimPoints): boolean =>
  a.inSeconds === b.inSeconds && a.outSeconds === b.outSeconds;

/**
 * The time that is meant by one that was typed, or null for one past the end of
 * the song. By what is shown, which is tenths: a song is hardly ever a whole
 * number of them, and one that says it is 4:05 long ends at 4:05, whichever way
 * that was rounded.
 */
export function typedPoint(seconds: number, audioSeconds: number | null): number | null {
  if (audioSeconds === null) return seconds;
  if (clockTenths(seconds) === clockTenths(audioSeconds)) return audioSeconds;
  return seconds > audioSeconds ? null : seconds;
}

/** True when a set item has either point, whether or not it takes anything off. */
export function isTrimmed(points: Partial<TrimPoints>): boolean {
  return (points.inSeconds ?? null) !== null || (points.outSeconds ?? null) !== null;
}

/* --------------------------------------------------------------- words -- */

/** The clip's numbers over it while an edge is held: "in 0:32 · plays 3:10". */
export function trimReadout(edge: TrimEdge, stretch: Stretch): string {
  const at = edge === "in" ? stretch.inSeconds : stretch.outSeconds;
  return `${edge} ${clockTenths(at)} · ${playsText(stretch)}`;
}

/** The same as a sentence: "Opus comes in at 0:32 and plays 3:10." */
export function trimSentence(title: string, edge: TrimEdge, stretch: Stretch): string {
  const at = clockTenths(edge === "in" ? stretch.inSeconds : stretch.outSeconds);
  return `${title} ${edge === "in" ? "comes in" : "goes out"} at ${at} and ${playsText(stretch)}.`;
}

/** "Opus was not trimmed to cue 1, Way in: it goes out before this." */
export const notToCueSentence = (title: string, cue: string, reason: string): string =>
  `${title} was not trimmed to ${cue}: ${reason}.`;

/** Why a point would not move any further, for a key that did nothing. */
export function trimLimit(
  title: string,
  edge: TrimEdge,
  direction: -1 | 1,
  song: TrimSong,
): string {
  if (edge === "in" && direction === -1) return `${title} already plays from its start.`;
  if (edge === "out" && direction === 1) return `${title} already plays to its end.`;
  return `${title} is as short as it can be: ${shortestText(song)}.`;
}

/** "plays 3:10", or "plays 3:10 of 4:02" beside a length that is known. */
export function playsText(stretch: Stretch, ofSeconds: number | null = null): string {
  const plays = `plays ${clockTenths(stretch.outSeconds - stretch.inSeconds)}`;
  return ofSeconds === null ? plays : `${plays} of ${clockTenths(ofSeconds)}`;
}

/**
 * A time as it is typed: "1:30", "1:30.5", "90" or "1:02:03". Null when it is
 * not one. A comma is a decimal point on many keyboards.
 */
export function parseTime(text: string): number | null {
  const parts = text.trim().replace(",", ".").split(":");
  if (parts.length > 3) return null;
  let seconds = 0;
  for (const [index, part] of parts.entries()) {
    const isLast = index === parts.length - 1;
    if (!(isLast ? /^\d+(\.\d+)?$|^\.\d+$/ : /^\d+$/).test(part)) return null;
    const value = Number(part);
    // "1:75" is a slip, not a minute and seventy-five seconds.
    if (index > 0 && value >= 60) return null;
    seconds = seconds * 60 + value;
  }
  return toMs(seconds);
}
