import { AudioLines, Funnel, SlidersVertical, Volume2, Waves, type LucideIcon } from "lucide-react";

import type { EffectKind, SetEffect } from "../../lib/set-effects-api.js";
import { EQ_KILL_DB } from "../../lib/playback/effects.js";

/**
 * One hue a kind. Written out whole, because a token whose name is put
 * together at runtime is dropped from the built stylesheet.
 */
export const EFFECT_COLOR: Readonly<Record<EffectKind, string>> = {
  filter: "var(--color-fx-filter)",
  echo: "var(--color-fx-echo)",
  reverb: "var(--color-fx-reverb)",
  eq: "var(--color-fx-eq)",
  gain: "var(--color-fx-level)",
};

const EFFECT_ICON: Readonly<Record<EffectKind, LucideIcon>> = {
  filter: Funnel,
  echo: AudioLines,
  reverb: Waves,
  eq: SlidersVertical,
  gain: Volume2,
};

/** A kind's own mark, which tells it apart where the hue cannot. */
export function EffectMark({
  kind,
  size = 12,
  color = EFFECT_COLOR[kind],
}: {
  kind: EffectKind;
  size?: number;
  /** For a clip that is lit, whose mark is black on the hue. */
  color?: string;
}) {
  const Icon = EFFECT_ICON[kind];
  return <Icon size={size} aria-hidden="true" className="shrink-0" style={{ color }} />;
}

/** A level or a filter amount as a height: 0 along the bottom, 100 at the top. */
const HEIGHT = 100;

/**
 * What a clip does across its length, behind its label.
 *
 * The filter and the level are the two that move, and their line is the move
 * itself: how open the filter is, how loud the song is. The other three hold
 * still, so theirs is a picture of the sound: repeats dying away, a tail
 * draining, three bands at their heights.
 *
 * Drawn in a square that is stretched to the clip, so it is right at any zoom
 * without being worked out again.
 */
export function EffectShape({ effect, color }: { effect: SetEffect; color: string }) {
  return (
    <svg
      viewBox={`0 0 100 ${HEIGHT}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 size-full"
      fill={color}
      fillOpacity={0.22}
    >
      <path d={shapeOf(effect)} />
    </svg>
  );
}

function shapeOf(effect: SetEffect): string {
  switch (effect.kind) {
    case "filter":
      return ramp(1 - effect.params.from, 1 - effect.params.to);
    case "gain":
      // 150% is as far as the level goes.
      return ramp(effect.params.from / 1.5, effect.params.to / 1.5);
    case "echo": {
      const { feedback, mix } = effect.params;
      return Array.from({ length: 8 }, (_, repeat) =>
        bar(repeat * 12.5, 6, (0.3 + 0.7 * mix) * Math.max(0.08, feedback ** repeat)),
      ).join("");
    }
    case "reverb": {
      const top = HEIGHT * (1 - (0.35 + 0.65 * effect.params.mix));
      return `M0 ${HEIGHT}V${top}Q25 ${HEIGHT * 0.92} 100 ${HEIGHT * 0.96}V${HEIGHT}Z`;
    }
    case "eq": {
      const { lowDb, midDb, highDb } = effect.params;
      return [lowDb, midDb, highDb]
        .map((db, band) => bar(band * (100 / 3) + 1, 100 / 3 - 2, (db - EQ_KILL_DB) / (6 - EQ_KILL_DB)))
        .join("");
    }
  }
}

/** A straight line between two heights, 0 to 1, filled underneath. */
const ramp = (from: number, to: number): string =>
  `M0 ${HEIGHT}V${HEIGHT * (1 - from)}L100 ${HEIGHT * (1 - to)}V${HEIGHT}Z`;

const bar = (x: number, width: number, height: number): string =>
  `M${x} ${HEIGHT}V${HEIGHT * (1 - Math.max(0, Math.min(1, height)))}H${x + width}V${HEIGHT}Z`;
