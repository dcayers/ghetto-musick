/**
 * A song's effects, told in one line or a few, for the views that show them
 * and do not edit them: the Graph, the List and the Booth.
 *
 * Pure, and all of it said in the Timeline's own words (`set-effect-text.ts`),
 * so a clip is called the same thing wherever it is met.
 *
 * An effect stays on its song when a trim cuts it out of what plays. It is
 * still counted here, so that the total is the set's own, and always told as
 * not played. The Booth is the exception and leaves it out: a cue is called to
 * be acted on.
 */

import { resolvedSetItems, setClock } from "./set-clock.js";
import {
  effectCountText,
  effectDetail,
  spanWords,
  type EffectSettings,
} from "./set-effect-text.js";
import type { EffectKind, SetEffect } from "./set-effects-api.js";
import {
  EFFECT_KINDS,
  EFFECT_LABEL,
  barsText,
  hasTempo,
  spanText,
  toMs,
  type EffectSpan,
} from "./set-effects.js";
import { playedPart, trimNotes, type PlayedSong } from "./set-effects-layout.js";
import type { TimelineSlot } from "./timeline-layout.js";
import type { WorkspaceSet, WorkspaceTrack, WorkspaceTransition } from "./workspace-data.js";

/** What the set plays of an effect. */
export interface PlayedEffect {
  /** False when its song comes in after it, or goes out before it. */
  readonly isPlayed: boolean;
  /** The stretch of it that is heard, on its song's own clock. The whole of it unless a trim cuts in. */
  readonly heard: EffectSpan;
  /** What the trim does to it, in the Timeline's words. None when nothing. */
  readonly notes: readonly string[];
}

/** An effect on a song in the set, with what the set plays of it. */
export interface SongEffect extends PlayedEffect {
  readonly effect: SetEffect;
}

const NONE: readonly SongEffect[] = [];

/** How much of a track one place in a set plays, by its slot on that set's clock. */
export function playedSong(slot: TimelineSlot, wholeSeconds: number | null): PlayedSong {
  return {
    inSeconds: slot.inSeconds,
    // The clock stands in a length for one that is not known. Nothing can be
    // said to come after an end that is only a guess.
    outSeconds: slot.assumed
      ? Number.POSITIVE_INFINITY
      : toMs(slot.inSeconds + slot.durationSeconds),
    audioSeconds:
      wholeSeconds !== null && wholeSeconds > 0 ? wholeSeconds : Number.POSITIVE_INFINITY,
  };
}

/** What of an effect is heard, by the Timeline's own rule for it. */
export function playedEffect(effect: EffectSpan, title: string, song: PlayedSong): PlayedEffect {
  const part = playedPart(effect, song);
  const isPlayed = part.unplayed === null;
  const notes = trimNotes(title, part, song);
  const from = part.isCutIn ? part.startSeconds : effect.startSeconds;
  const until = part.isCutOut ? part.endSeconds : effect.startSeconds + effect.durationSeconds;
  return {
    isPlayed,
    heard: { startSeconds: from, durationSeconds: toMs(until - from) },
    // One past the end of the audio is not a trim's doing, and has no reason given.
    notes: isPlayed || notes.length > 0 ? notes : ["Not played"],
  };
}

/** Each song's effects, in the order they are played. Songs with none are left out. */
export function effectsByItem(
  effects: readonly SetEffect[],
  set: WorkspaceSet,
  tracks: readonly WorkspaceTrack[],
  transitions: readonly WorkspaceTransition[],
): ReadonlyMap<string, readonly SongEffect[]> {
  const byItem = new Map<string, readonly SongEffect[]>();
  if (effects.length === 0) return byItem;
  const { slots } = setClock(set, tracks, transitions);
  for (const [index, { item, track }] of resolvedSetItems(set, tracks).entries()) {
    const own = effects.filter((effect) => effect.setItemId === item.id);
    if (own.length === 0) continue;
    const song = playedSong(slots[index]!, track.durationSeconds);
    byItem.set(
      item.id,
      own
        .sort((a, b) => a.startSeconds - b.startSeconds)
        .map((effect) => ({ effect, ...playedEffect(effect, track.title, song) })),
    );
  }
  return byItem;
}

/**
 * Each track's effects in a set, in the order they are played.
 *
 * By track and not by set item, because the graph draws a track once however
 * often the set plays it. The effects of every time it is played are added
 * up, the first time's first.
 */
export function effectsByTrack(
  effects: readonly SetEffect[],
  set: WorkspaceSet,
  tracks: readonly WorkspaceTrack[],
  transitions: readonly WorkspaceTransition[],
): ReadonlyMap<string, readonly SongEffect[]> {
  const byTrack = new Map<string, readonly SongEffect[]>();
  const byItem = effectsByItem(effects, set, tracks, transitions);
  for (const item of set.items) {
    const own = byItem.get(item.id);
    if (own === undefined) continue;
    byTrack.set(item.trackId, [...(byTrack.get(item.trackId) ?? NONE), ...own]);
  }
  return byTrack;
}

/** True when two of these would be drawn and told the same. */
export function isSameSongEffect(a: SongEffect, b: SongEffect): boolean {
  return (
    a.effect === b.effect &&
    a.isPlayed === b.isPlayed &&
    a.notes.length === b.notes.length &&
    a.notes.every((note, index) => note === b.notes[index])
  );
}

/**
 * The kinds among some effects, each once, in the order the palette lists
 * them. A kind is played when any effect of it is.
 */
export function effectKinds(
  effects: readonly SongEffect[],
): readonly { readonly kind: EffectKind; readonly isPlayed: boolean }[] {
  return EFFECT_KINDS.flatMap((kind) => {
    const own = effects.filter(({ effect }) => effect.kind === kind);
    return own.length === 0 ? [] : [{ kind, isPlayed: own.some(({ isPlayed }) => isPlayed) }];
  });
}

/**
 * What a clip does, on its own: "High-pass closing", "Echo ½ beat", "Bass out".
 *
 * `effectDetail` goes beside the name of its kind, as it does on a clip. Here
 * there is no such label, so the kind is said where the detail leaves it open.
 */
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

/** `spanText` in its two parts: when a clip starts, on its song's own clock, and how long it is. */
export function startAndLength(
  span: EffectSpan,
  bpm: number | null,
): { readonly at: string; readonly length: string } {
  const { starts, lasts } = spanWords(span, bpm);
  const length = hasTempo(bpm) ? barsText(span.durationSeconds, bpm) : `${lasts} long`;
  return { at: starts, length };
}

/** What the Timeline calls a clip: "Filter: High-pass closing, on Low Road at 1:00, 8 bars". */
export function effectName(effect: SetEffect, title: string, bpm: number | null): string {
  return `${EFFECT_LABEL[effect.kind]}: ${effectDetail(effect)}, on ${title} at ${spanText(effect, bpm)}`;
}

/** "2 effects", or "2 effects, 1 not played". Null when there are none. */
export function effectsCount(effects: readonly SongEffect[]): string | null {
  const count = effectCountText(effects.length);
  const unplayed = effects.filter(({ isPlayed }) => !isPlayed).length;
  if (count === null || unplayed === 0) return count;
  return effects.length === 1 ? `${count}, not played` : `${count}, ${unplayed} not played`;
}

/**
 * "2 effects: High-pass closing at 1:00, Echo ½ beat at 1:30". Null when there
 * are none. Where only some are played, each of the others says it is not.
 */
export function effectsSentence(effects: readonly SongEffect[]): string | null {
  const count = effectsCount(effects);
  if (count === null) return null;
  const isAnyPlayed = effects.some(({ isPlayed }) => isPlayed);
  const each = effects.map(
    ({ effect, isPlayed }) =>
      `${effectLine(effect)} at ${startAndLength(effect, null).at}${isPlayed || !isAnyPlayed ? "" : " (not played)"}`,
  );
  return `${count}: ${each.join(", ")}`;
}
