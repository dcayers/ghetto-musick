/**
 * A tempo, and where the first beat is, from a DJ tapping along.
 *
 * Nothing here listens to a song. What goes in is when a button was pressed
 * and, where FlowGraph is playing the song, how far into it that was. So this
 * works for a song whose audio FlowGraph never has (ADR-0014), and what comes
 * out is as good as the DJ's hand: about half a beat per minute after a dozen
 * taps, and closer the longer they go on.
 */

import { TEMPO_MAX, TEMPO_MIN, isTempo, tempoText } from "./tempo-entry.js";

export interface Tap {
  /** In milliseconds, on a clock that only goes forward. */
  readonly atMs: number;
  /** How far into the song that was. Null when FlowGraph is not playing it. */
  readonly songSeconds: number | null;
}

export interface TapReading {
  /** To a tenth, which is as much as taps can tell. */
  readonly bpm: number;
  /**
   * Where the first tap is in the song, by all of them together. Null when it
   * is not known, or when the song was moved between the taps.
   */
  readonly firstBeatSeconds: number | null;
}

/** With fewer there is no telling a slip from the beat. */
export const TAPS_NEEDED = 4;

/** Longer than this between two taps, and the second one is a new start. */
export const PAUSE_MS = 2000;

/** How far from the beat a tap counts as a slip, in beats. */
const SLIP_BEATS = 1 / 8;

/** How much the song and the taps may disagree before the song was moved. */
const MOVED_SECONDS = 0.25;

/** Close enough to a whole number for that to be the likely tempo. */
const NEAR_WHOLE = 0.3;

/** The taps so far with one more, or only that one when it follows a pause. */
export function addTap(taps: readonly Tap[], tap: Tap): readonly Tap[] {
  const last = taps.at(-1);
  const isNewStart = last === undefined || tap.atMs - last.atMs > PAUSE_MS || tap.atMs < last.atMs;
  return isNewStart ? [tap] : [...taps, tap];
}

/**
 * The tempo a run of taps is at. Null for too few.
 *
 * A straight line through every tap, each counting the same, and not the time
 * from the first to the last: two taps are only as good as those two. One that
 * is off the beat by an eighth or more is a slip and is left out, so that it
 * does not pull the rest with it.
 */
export function readTaps(taps: readonly Tap[]): TapReading | null {
  if (taps.length < TAPS_NEEDED) return null;
  const counted = countBeats(taps);
  if (counted === null) return null;

  const rough = roughLine(counted);
  const steady = counted.filter(
    ({ beat, atMs }) => Math.abs(atMs - at(rough, beat)) <= rough.beatMs * SLIP_BEATS,
  );
  const line = steadyLine(steady.length < TAPS_NEEDED ? counted : steady);
  if (line === null) return null;
  return {
    bpm: Math.round(600_000 / line.beatMs) / 10,
    firstBeatSeconds: songSecondsAt(taps, line.firstMs),
  };
}

/**
 * Whether taps come to something a song can have. A key that bounces, or taps
 * on every other beat of a slow song, come to a number that no field takes.
 */
export const isUsable = (reading: TapReading | null): reading is TapReading =>
  reading !== null && isTempo(reading.bpm);

/** What so many taps come to, in words, or what is still wanted. */
export function tapText(count: number, reading: TapReading | null): string {
  if (count === 0) return "on every beat";
  if (reading === null) {
    const more = Math.max(TAPS_NEEDED - count, 1);
    return `${more} more ${more === 1 ? "tap" : "taps"}`;
  }
  if (reading.bpm > TEMPO_MAX) return "too fast for a tempo, tap once on every beat";
  if (reading.bpm < TEMPO_MIN) return "too slow for a tempo, tap on every beat";
  return `${tempoText(reading.bpm)} BPM from ${count} taps`;
}

/* ------------------------------------------------------ the arithmetic -- */

interface CountedTap {
  readonly atMs: number;
  /** Which beat it is on, counted from 0 at the first tap. */
  readonly beat: number;
}

/** Where every beat is: the first one, and how far apart they are. */
interface Line {
  readonly firstMs: number;
  readonly beatMs: number;
}

const at = ({ firstMs, beatMs }: Line, beat: number): number => firstMs + beat * beatMs;

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

const mean = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * Which beat each tap is on, so that a beat the DJ missed is a gap and not a
 * slower tempo.
 *
 * Counted from where the beat is due rather than from the tap before, which
 * may itself have been late. Half of each miss is taken on the way, to stay
 * with a hand that is a little faster than the first guess at it. Two taps can
 * be on one beat: a finger that bounced, or a slip beside the real one.
 */
function countBeats(taps: readonly Tap[]): readonly CountedTap[] | null {
  const beatMs = median(taps.slice(1).map((tap, index) => tap.atMs - taps[index]!.atMs));
  if (beatMs <= 0) return null;
  let beat = 0;
  let dueMs = taps[0]!.atMs;
  return taps.map(({ atMs }) => {
    const beats = Math.max(0, Math.round((atMs - dueMs) / beatMs));
    beat += beats;
    dueMs += beats * beatMs;
    dueMs += (atMs - dueMs) / 2;
    return { atMs, beat };
  });
}

/**
 * A line a slip does not move, to find the slips by. Each tap is put with the
 * one half the run further on, and the middle answer of all those is taken.
 */
function roughLine(taps: readonly CountedTap[]): Line {
  const half = taps.length >> 1;
  const beatMs = median(
    taps.slice(half).flatMap((later, index) => {
      const earlier = taps[index]!;
      const beats = later.beat - earlier.beat;
      return beats === 0 ? [] : [(later.atMs - earlier.atMs) / beats];
    }),
  );
  return { beatMs, firstMs: median(taps.map(({ atMs, beat }) => atMs - beat * beatMs)) };
}

/** The line closest to all of them, by least squares. */
function steadyLine(taps: readonly CountedTap[]): Line | null {
  const middleBeat = mean(taps.map(({ beat }) => beat));
  const middleMs = mean(taps.map(({ atMs }) => atMs));
  let spread = 0;
  let together = 0;
  for (const { beat, atMs } of taps) {
    spread += (beat - middleBeat) ** 2;
    together += (beat - middleBeat) * (atMs - middleMs);
  }
  const beatMs = together / spread;
  if (!Number.isFinite(beatMs) || beatMs <= 0) return null;
  return { beatMs, firstMs: middleMs - middleBeat * beatMs };
}

/**
 * A moment of the taps' clock as one in the song. The two run side by side
 * while the song plays, so how far apart they are is one number, and every tap
 * is a reading of it.
 */
function songSecondsAt(taps: readonly Tap[], atMs: number): number | null {
  const apart = taps.flatMap((tap) =>
    tap.songSeconds === null ? [] : [tap.songSeconds - tap.atMs / 1000],
  );
  if (apart.length === 0 || Math.max(...apart) - Math.min(...apart) > MOVED_SECONDS) return null;
  // A tap on the very first beat can come out a hair before the song starts.
  return Math.max(0, Math.round((median(apart) + atMs / 1000) * 1000) / 1000);
}

/* ------------------------------------------------- half, double, whole -- */

const toHundredths = (bpm: number): number => Math.round(bpm * 100) / 100;

/** For a song that was counted at every beat and should be at every other. */
export const halfTempo = (bpm: number): number => toHundredths(bpm / 2);

/** For one that was counted at every other beat. */
export const doubleTempo = (bpm: number): number => toHundredths(bpm * 2);

/**
 * The whole number a tempo is close to, or null when it is on one already or
 * is not close to any. Most dance music is made at a whole tempo, so one that
 * comes out at 127.9 is likely 128.
 */
export function wholeTempoNear(bpm: number): number | null {
  const whole = Math.round(bpm);
  const isNear = Math.abs(bpm - whole) <= NEAR_WHOLE + 1e-9;
  return isNear && whole !== bpm ? whole : null;
}
