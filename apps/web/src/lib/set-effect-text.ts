import { DEFAULT_BEATS_PER_BAR } from "@flowgraph/domain";

import { EQ_KILL_DB } from "./playback/effects.js";
import type { SetVersionEffect } from "./set-version-api.js";
import { secondsPerBar } from "./timeline-layout.js";

/**
 * An effect clip in words: what it is, where in the song, for how long, and
 * how it is set — ADR-0015.
 *
 * "High-pass, closing · 1:00 for 0:15 · 8 bars · 0% to 70%"
 *
 * Pure, so the sentences and the rounding are tested without a renderer. It
 * takes only what every effect has, a live one or a published one, and none of
 * the ids that tell those apart.
 */

/** A clip's kind with that kind's settings, wherever the clip is stored. */
export type EffectSettings<E = SetVersionEffect> = E extends SetVersionEffect
  ? Pick<E, "kind" | "params">
  : never;

type EffectPlace = Pick<SetVersionEffect, "startSeconds" | "durationSeconds">;
type EffectClip = EffectSettings & EffectPlace;

/** The parts of the line, so a view can weigh them differently. */
export interface EffectText {
  readonly what: string;
  /** Where in the song and how long, on the song's own clock. */
  readonly when: string;
  /** The length in bars, or null when the track's tempo is not known. */
  readonly bars: string | null;
  readonly settings: string;
}

export function effectText(effect: EffectClip, bpm: number | null): EffectText {
  const { starts, lasts, bars } = spanWords(effect, bpm);
  return {
    what: effectTitle(effect),
    when: `${starts} for ${lasts}`,
    bars,
    settings: effectSettings(effect),
  };
}

/** A clip's place in its song, in pieces, for a view with its own sentence. */
export interface SpanWords {
  readonly starts: string;
  readonly lasts: string;
  /** The length in bars, or null when the track's tempo is not known. */
  readonly bars: string | null;
}

export function spanWords(span: EffectPlace, bpm: number | null): SpanWords {
  return {
    starts: clockTenths(span.startSeconds),
    lasts: lengthTenths(span.durationSeconds),
    bars: lengthInBars(span.durationSeconds, bpm),
  };
}

/**
 * What a clip does in a few words, to go beside its kind on the timeline:
 * "High-pass closing" next to Filter, "½ beat" next to Echo, "Bass out" next
 * to EQ.
 *
 * Shorter than `effectText`, which has a line to itself. A clip is often no
 * wider than this, so it gives the one thing that tells it from the next.
 */
export function effectDetail(effect: EffectSettings): string {
  switch (effect.kind) {
    case "filter": {
      const { from, to } = effect.params;
      return from === to
        ? `${FILTER_NAMES[effect.params.mode]} at ${percent(from)}`
        : `${FILTER_NAMES[effect.params.mode]} ${movement(from, to, "closing", "opening")}`;
    }
    case "echo":
      return `${BEAT_FRACTIONS[effect.params.beats]} beat`;
    case "reverb":
      return `${tenths(effect.params.decaySeconds)} s tail`;
    case "eq": {
      const { lowDb, midDb, highDb } = effect.params;
      const bands = [
        { name: "bass", db: lowDb },
        { name: "mids", db: midDb },
        { name: "highs", db: highDb },
      ];
      const out = bands.filter(({ db }) => db <= EQ_KILL_DB).map(({ name }) => name);
      const parts = [
        ...(out.length > 0 ? [`${out.join(" and ")} out`] : []),
        ...bands
          .filter(({ db }) => db > EQ_KILL_DB && db !== 0)
          .map(({ name, db }) => `${name} ${decibels(db)}`),
      ];
      return parts.length === 0 ? "Flat" : capitalised(parts.join(", "));
    }
    case "gain": {
      const { from, to } = effect.params;
      if (from === to) return `At ${percent(from)}`;
      if (to === 0) return "Fade out";
      if (from === 0) return "Fade in";
      return `${movement(from, to, "Up", "Down")} to ${percent(to)}`;
    }
  }
}

/** The kind, and for the two that move, which way. */
function effectTitle(effect: EffectSettings): string {
  switch (effect.kind) {
    case "filter": {
      const { mode, from, to } = effect.params;
      return `${FILTER_NAMES[mode]}, ${movement(from, to, "closing", "opening")}`;
    }
    case "echo":
      return "Echo";
    case "reverb":
      return "Reverb";
    case "eq":
      return "EQ";
    case "gain":
      return `Level, ${movement(effect.params.from, effect.params.to, "rising", "falling")}`;
  }
}

const FILTER_NAMES = { highpass: "High-pass", lowpass: "Low-pass" } as const;

/**
 * Which way a setting goes. A filter's amount is how far it is closed, so a
 * rising one closes.
 */
function movement(from: number, to: number, up: string, down: string): string {
  return from === to ? "held" : to > from ? up : down;
}

function effectSettings(effect: EffectSettings): string {
  switch (effect.kind) {
    case "filter":
    case "gain": {
      const { from, to } = effect.params;
      return from === to ? percent(from) : `${percent(from)} to ${percent(to)}`;
    }
    case "echo": {
      const { beats, feedback, mix } = effect.params;
      return `${BEAT_FRACTIONS[beats]} beat, feedback ${percent(feedback)}, mix ${percent(mix)}`;
    }
    case "reverb":
      return `mix ${percent(effect.params.mix)}, ${tenths(effect.params.decaySeconds)} s tail`;
    case "eq": {
      const { lowDb, midDb, highDb } = effect.params;
      const bands = [bandText("low", lowDb), bandText("mid", midDb), bandText("high", highDb)];
      return bands.filter((band) => band !== null).join(", ") || "flat";
    }
  }
}

const BEAT_FRACTIONS = { 0.25: "¼", 0.5: "½", 0.75: "¾", 1: "1" } as const;

/** One EQ band, or null for one left alone, which is not worth a word. */
function bandText(band: string, db: number): string | null {
  if (db === 0) return null;
  if (db <= EQ_KILL_DB) return `${band} killed`;
  return `${band} ${decibels(db)}`;
}

/** With a true minus sign, so it is as wide as the plus. */
const decibels = (db: number) => `${db > 0 ? "+" : "−"}${tenths(Math.abs(db))} dB`;

const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const percent = (amount: number) => `${Math.round(amount * 100)}%`;

/** To one decimal place, and none when it is a whole number. */
export const tenths = (value: number) => String(Math.round(value * 10) / 10);

/**
 * "1:00", or "1:00.5" when it does not fall on a second.
 *
 * `formatDuration` rounds to the second. A clip snapped to a beat rarely starts
 * on one, and a half-beat echo would read as lasting "0:00".
 */
export function clockTenths(seconds: number): string {
  // Whole tenths throughout, so 59.96 carries into the minute.
  const total = Math.round(seconds * 10);
  const hours = Math.floor(total / 36_000);
  const minutes = Math.floor((total % 36_000) / 600);
  const secs = String(Math.floor((total % 600) / 10)).padStart(2, "0");
  const fraction = total % 10 === 0 ? "" : `.${total % 10}`;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${secs}${fraction}`
    : `${minutes}:${secs}${fraction}`;
}

/** A length is never nothing, so one too short to show says that instead. */
export function lengthTenths(seconds: number): string {
  return seconds < 0.05 ? "under 0:00.1" : clockTenths(seconds);
}

/**
 * How long the clip is in bars, or in beats when it is shorter than one.
 *
 * Only the length. Which bar it *starts* on needs the track's beat grid, which
 * a published version does not hold: a tempo alone says how long a bar is, not
 * where the first one falls.
 */
function lengthInBars(seconds: number, bpm: number | null): string | null {
  // Before `secondsPerBar`, which stands in an estimate for a missing tempo.
  if (bpm === null || bpm <= 0) return null;
  const beats = (seconds / secondsPerBar(bpm)) * DEFAULT_BEATS_PER_BAR;
  return tenths(beats) === "0" ? null : beatsText(beats);
}

const QUARTERS = ["", "¼", "½", "¾"] as const;
/** As near to a beat as makes no difference to read. */
const ON_BEAT = 0.02;

/**
 * So many beats in the words a length has everywhere: "8 bars", "30¼ bars" and
 * "2 beats" on the beat, and to a tenth where it falls between two.
 */
export function beatsText(beats: number): string {
  const whole = Math.round(beats);
  const inBars = tenths(beats / DEFAULT_BEATS_PER_BAR);
  if (Math.abs(beats - whole) >= ON_BEAT) {
    // Four beats by what is shown are a bar.
    return Number(tenths(beats)) < DEFAULT_BEATS_PER_BAR
      ? counted(tenths(beats), "beat")
      : counted(inBars, "bar");
  }
  if (whole > 0 && whole < DEFAULT_BEATS_PER_BAR) return counted(String(whole), "beat");
  const quarters = QUARTERS[whole % DEFAULT_BEATS_PER_BAR]!;
  return counted(`${Math.floor(whole / DEFAULT_BEATS_PER_BAR)}${quarters}`, "bar");
}

const counted = (count: string, noun: string) => `${count} ${noun}${count === "1" ? "" : "s"}`;

/** "2 effects", or null when there are none or none were recorded. */
export function effectCountText(count: number | null): string | null {
  return count === null || count === 0 ? null : counted(String(count), "effect");
}
