/**
 * A song's effects, told in one line or a few, for the views that show them
 * and do not edit them: the Graph, the List and the Booth.
 *
 * Pure, and all of it said in the Timeline's own words (`set-effect-text.ts`),
 * so a clip is called the same thing wherever it is met.
 */

import {
  effectCountText,
  effectDetail,
  spanWords,
  type EffectSettings,
} from "./set-effect-text.js";
import type { EffectKind, SetEffect } from "./set-effects-api.js";
import { EFFECT_KINDS, EFFECT_LABEL, barsText, hasTempo, spanText } from "./set-effects.js";
import type { WorkspaceSet } from "./workspace-data.js";

const NONE: readonly SetEffect[] = [];

/** Each song's effects, in the order they are played. Songs with none are left out. */
export function effectsByItem(
  effects: readonly SetEffect[],
): ReadonlyMap<string, readonly SetEffect[]> {
  const byItem = new Map<string, SetEffect[]>();
  for (const effect of effects) {
    const others = byItem.get(effect.setItemId);
    if (others === undefined) byItem.set(effect.setItemId, [effect]);
    else others.push(effect);
  }
  for (const own of byItem.values()) own.sort((a, b) => a.startSeconds - b.startSeconds);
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
  set: WorkspaceSet,
  effects: readonly SetEffect[],
): ReadonlyMap<string, readonly SetEffect[]> {
  const byTrack = new Map<string, readonly SetEffect[]>();
  if (effects.length === 0) return byTrack;
  const byItem = effectsByItem(effects);
  for (const item of set.items) {
    const own = byItem.get(item.id);
    if (own === undefined) continue;
    byTrack.set(item.trackId, [...(byTrack.get(item.trackId) ?? NONE), ...own]);
  }
  return byTrack;
}

/** The kinds among some effects, each once, in the order the palette lists them. */
export function effectKinds(effects: readonly SetEffect[]): readonly EffectKind[] {
  return EFFECT_KINDS.filter((kind) => effects.some((effect) => effect.kind === kind));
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
  effect: SetEffect,
  bpm: number | null,
): { readonly at: string; readonly length: string } {
  const { starts, lasts } = spanWords(effect, bpm);
  const length = hasTempo(bpm) ? barsText(effect.durationSeconds, bpm) : `${lasts} long`;
  return { at: starts, length };
}

/** What the Timeline calls a clip: "Filter: High-pass closing, on Low Road at 1:00, 8 bars". */
export function effectName(effect: SetEffect, title: string, bpm: number | null): string {
  return `${EFFECT_LABEL[effect.kind]}: ${effectDetail(effect)}, on ${title} at ${spanText(effect, bpm)}`;
}

/** "2 effects: High-pass closing at 1:00, Echo ½ beat at 1:30". Null when there are none. */
export function effectsSentence(effects: readonly SetEffect[]): string | null {
  const count = effectCountText(effects.length);
  if (count === null) return null;
  const each = effects.map(
    (effect) => `${effectLine(effect)} at ${startAndLength(effect, null).at}`,
  );
  return `${count}: ${each.join(", ")}`;
}
