/**
 * Effect clips on the timeline: where they may sit, how an edit moves them,
 * which row each is drawn on, and what each says it does.
 *
 * Pure, so the arithmetic behind "it snapped to the beat" is tested without a
 * pointer. Every time here is the song's own — seconds from the start of its
 * audio, as the API stores it (ADR-0015) — and nothing knows about pixels
 * except `stackRows`, which is handed boxes.
 */

import { effectText } from "./set-effect-text.js";
import type { EffectKind, EffectParams, SetEffect } from "./set-effects-api.js";
import type { Box } from "./timeline-lanes.js";
import { secondsPerBar } from "./timeline-layout.js";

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

/** At this a band is silent, not merely quiet. The contract's lowest value. */
export const EQ_KILL_DB = -26;

/* ------------------------------------------------------------ position -- */

/** What an edit has to know about the song a clip sits on. */
export interface SongTime {
  readonly durationSeconds: number;
  /** Null when it is not known, and beats cannot be counted. */
  readonly bpm: number | null;
}

/** Where a clip is in its song. */
export interface EffectSpan {
  readonly startSeconds: number;
  readonly durationSeconds: number;
}

/** A new clip's length: a phrase, or about as long when bars cannot be counted. */
export const DEFAULT_BARS = 8;
export const DEFAULT_SECONDS = 15;

/** What a clip snaps to in a song whose tempo is not known. */
const UNKNOWN_STEP_SECONDS = 0.5;

/** The shortest a clip placed freely can be made. Shorter cannot be heard as anything. */
const FREE_MIN_SECONDS = 0.05;

/** The API keeps times to the millisecond, so nothing finer is ever sent. */
const toMs = (seconds: number): number => Math.round(seconds * 1000) / 1000;

/** Rounds down, for a length that must not run past the end of the song. */
const floorMs = (seconds: number): number => Math.floor(seconds * 1000 + 1e-6) / 1000;

const clamp = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value));

/** True when a song's tempo is known, so positions are beats and lengths bars. */
export function hasTempo(bpm: number | null): bpm is number {
  return bpm !== null && bpm > 0;
}

/** One beat, or half a second. Counted from the start of the song's audio. */
export function snapStep(bpm: number | null): number {
  return hasTempo(bpm) ? secondsPerBar(bpm) / 4 : UNKNOWN_STEP_SECONDS;
}

/** The nearest beat, or the moment itself when it is being placed freely. */
function snap(seconds: number, bpm: number | null, isFree: boolean): number {
  if (isFree) return seconds;
  const step = snapStep(bpm);
  return Math.round(seconds / step) * step;
}

/** The shortest a clip can be here, in a song that may itself be shorter. */
function shortest(song: SongTime, isFree: boolean): number {
  return Math.min(isFree ? FREE_MIN_SECONDS : snapStep(song.bpm), song.durationSeconds);
}

/** A new clip at a moment: the default length, cut short where the song ends. */
export function placeSpan(atSeconds: number, song: SongTime, isFree = false): EffectSpan {
  const step = snapStep(song.bpm);
  const room = Math.max(0, song.durationSeconds - shortest(song, isFree));
  // The last beat with one after it, not a sliver at the very end.
  const latest = isFree ? room : Math.floor(room / step + 1e-6) * step;
  const start = clamp(snap(atSeconds, song.bpm, isFree), 0, latest);
  const length = hasTempo(song.bpm) ? DEFAULT_BARS * secondsPerBar(song.bpm) : DEFAULT_SECONDS;
  return spanBetween(start, start + length, song);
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
    startSeconds: toMs(clamp(snap(toSeconds, song.bpm, isFree), 0, latest)),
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
  const least = shortest(song, isFree);
  const drawn = drawnSpan(span, song.durationSeconds);
  const at = snap(toSeconds, song.bpm, isFree);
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
function nextStep(seconds: number, direction: -1 | 1, bpm: number | null): number {
  const step = snapStep(bpm);
  const beats = seconds / step;
  const nearest = Math.round(beats);
  // Stored to the millisecond, so a clip on a beat is only ever almost on it.
  const isOnBeat = Math.abs(beats - nearest) * step < 0.0015;
  if (isOnBeat) return (nearest + direction) * step;
  return (direction === 1 ? Math.ceil(beats) : Math.floor(beats)) * step;
}

/** One beat along, or null when it is already against that end of the song. */
export function nudgeSpan(span: EffectSpan, direction: -1 | 1, song: SongTime): EffectSpan | null {
  const next = moveSpan(span, nextStep(span.startSeconds, direction, song.bpm), song);
  return next.startSeconds === span.startSeconds ? null : next;
}

/** One beat longer or shorter at the end, or null when there is no more to give. */
export function growSpan(span: EffectSpan, direction: -1 | 1, song: SongTime): EffectSpan | null {
  const { endSeconds } = drawnSpan(span, song.durationSeconds);
  const next = stretchSpan(span, "end", nextStep(endSeconds, direction, song.bpm), song);
  return Math.abs(next.durationSeconds - span.durationSeconds) < 0.0015 ? null : next;
}

/**
 * Where a copy goes: straight after the clip, cut short where the song ends.
 * Null when the clip already runs to the end.
 */
export function spanAfter(span: EffectSpan, song: SongTime): EffectSpan | null {
  const start = span.startSeconds + span.durationSeconds;
  const room = song.durationSeconds - start;
  if (room < shortest(song, false) - 0.0015) return null;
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
  /** On the set's clock. */
  readonly startSeconds: number;
  readonly durationSeconds: number;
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
      setSeconds - (song.startSeconds + song.durationSeconds),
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

/** A clip's kind with that kind's settings, and nothing about where it is. */
export type EffectSettings<E = SetEffect> = E extends SetEffect
  ? Pick<E, "kind" | "params">
  : never;

const BEATS = { 0.25: "¼", 0.5: "½", 0.75: "¾", 1: "1" } as const;

const percent = (amount: number): string => `${Math.round(amount * 100)}%`;

/** To one decimal place, and none when it is a whole number. */
const tenths = (value: number): string => String(Math.round(value * 10) / 10);

/**
 * What a clip does, for beside its kind: "High-pass closing" next to Filter,
 * "½ beat" next to Echo.
 */
export function effectDetail(effect: EffectSettings): string {
  switch (effect.kind) {
    case "filter": {
      const { mode, from, to } = effect.params;
      const name = mode === "highpass" ? "High-pass" : "Low-pass";
      // The amount is how far the filter is closed, so a rising one closes.
      return from === to ? `${name} at ${percent(from)}` : `${name} ${to > from ? "closing" : "opening"}`;
    }
    case "echo":
      return `${BEATS[effect.params.beats]} beat`;
    case "reverb":
      return `${tenths(effect.params.decaySeconds)} s tail`;
    case "eq": {
      const { lowDb, midDb, highDb } = effect.params;
      const bands = [
        { name: "bass", db: lowDb },
        { name: "mids", db: midDb },
        { name: "highs", db: highDb },
      ];
      const out = bands.filter((band) => band.db <= EQ_KILL_DB).map((band) => band.name);
      const set = bands
        .filter((band) => band.db > EQ_KILL_DB && band.db !== 0)
        .map((band) => `${band.name} ${band.db > 0 ? "+" : "−"}${tenths(Math.abs(band.db))} dB`);
      const parts = [...(out.length > 0 ? [`${out.join(" and ")} out`] : []), ...set];
      return parts.length === 0 ? "Flat" : capitalised(parts.join(", "));
    }
    case "gain": {
      const { from, to } = effect.params;
      if (from === to) return `At ${percent(from)}`;
      if (to === 0) return "Fade out";
      if (from === 0) return "Fade in";
      return `${to > from ? "Up" : "Down"} to ${percent(to)}`;
    }
  }
}

/** What a clip does, on its own: "High-pass closing", "Echo ½ beat", "Bass out". */
export function effectLine(effect: EffectSettings): string {
  const detail = effectDetail(effect);
  switch (effect.kind) {
    case "echo":
    case "reverb":
      return `${EFFECT_LABEL[effect.kind]} ${detail}`;
    case "eq":
      return detail === "Flat" ? "EQ flat" : detail;
    case "gain":
      return detail.startsWith("Fade") ? detail : `Level ${detail.toLowerCase()}`;
    default:
      return detail;
  }
}

const capitalised = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * A clip's place in its song: "1:00, 8 bars" when the tempo is known, and
 * "1:00, 0:15 long" when it is not.
 */
export function spanText(span: EffectSpan, bpm: number | null): string {
  // Only the times and the bars are read, so any kind will do.
  const { when, bars } = effectText({ kind: "gain", params: DEFAULT_PARAMS.gain, ...span }, bpm);
  const [start, length] = when.split(" for ") as [string, string];
  return bars === null ? `${start}, ${length} long` : `${start}, ${bars}`;
}

/** What one press of an arrow key moves a clip by, in this song. */
export function stepText(bpm: number | null): string {
  return hasTempo(bpm) ? "a beat" : "half a second";
}

/**
 * Where a clip is while it is being dragged: "30¼ bars in · 8 bars long".
 *
 * Bars *in*, not "bar 31": they are counted from the start of the audio at the
 * song's tempo, and which bar that makes it needs a beat grid to say.
 */
export function spanReadout(span: EffectSpan, bpm: number | null): string {
  const { when } = effectText({ kind: "gain", params: DEFAULT_PARAMS.gain, ...span }, bpm);
  const [start, length] = when.split(" for ") as [string, string];
  return hasTempo(bpm)
    ? `${start} · ${barsText(span.startSeconds, bpm)} in · ${barsText(span.durationSeconds, bpm)} long`
    : `${start} · ${length} long`;
}

const QUARTERS = ["", "¼", "½", "¾"] as const;

/** Bars and beats of one: "8 bars", "30¼ bars", "2 beats". Tenths off the beat. */
export function barsText(seconds: number, bpm: number): string {
  const beats = seconds / snapStep(bpm);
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
