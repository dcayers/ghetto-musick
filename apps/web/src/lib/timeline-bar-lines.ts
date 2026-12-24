/**
 * A song's bar lines behind its waveform, as one CSS background.
 *
 * A background and not elements: a set at the closest zoom has thousands of
 * bars, and this is one property on something that is drawn anyway.
 */

import { DEFAULT_BEATS_PER_BAR } from "@flowgraph/domain";

import type { SongGrid } from "./song-grid.js";
import { LEAST_BAR_PX } from "./timeline-clip-face.js";

/**
 * The most stretches of different tempo drawn on one clip. A grid with a marker
 * at every bar is one layer for each of them, and there it is left out.
 */
const MOST_SECTIONS = 64;

const LINE = "var(--color-bar-line)";
const px = (value: number): string => `${Number(value.toFixed(3))}px`;

/**
 * The background, or null where there is nothing to draw: a song whose beats
 * are only counted from its tempo, which does not know where a bar starts, or
 * one zoomed out until its bars are too close together.
 *
 * `offset` is how far the box it is for starts from the clip's own edge.
 */
export function barLines(
  grid: SongGrid | null,
  { inSeconds, durationSeconds }: { readonly inSeconds: number; readonly durationSeconds: number },
  pxPerSecond: number,
  offset = 0,
): string | null {
  if (grid === null || !grid.isRead) return null;
  const toX = (seconds: number) => (seconds - inSeconds) * pxPerSecond - offset;
  const outSeconds = inSeconds + durationSeconds;
  const layers = grid.sections.flatMap(({ startSeconds, beatSeconds, firstBeat }, index) => {
    const from = index === 0 ? inSeconds : Math.max(inSeconds, startSeconds);
    const to = Math.min(outSeconds, grid.sections[index + 1]?.startSeconds ?? outSeconds);
    const bar = beatSeconds * DEFAULT_BEATS_PER_BAR * pxPerSecond;
    if (to <= from || bar < LEAST_BAR_PX) return [];
    // Whole pixels for the layer, and what is over in where its lines start.
    const left = Math.round(toX(from));
    const width = Math.round(toX(to)) - left;
    if (width <= 0) return [];
    const toBarLine = (DEFAULT_BEATS_PER_BAR - (firstBeat % DEFAULT_BEATS_PER_BAR)) % DEFAULT_BEATS_PER_BAR;
    const first = toX(startSeconds + toBarLine * beatSeconds) - left;
    const phase = ((first % bar) + bar) % bar;
    const line = `${LINE} ${px(phase)} ${px(phase + 1)}`;
    const gap = `transparent ${px(phase + 1)} ${px(phase + bar)}`;
    return [
      `repeating-linear-gradient(90deg, ${line}, ${gap}) ${px(left)} 0 / ${px(width)} 100% no-repeat`,
    ];
  });
  return layers.length === 0 || layers.length > MOST_SECTIONS ? null : layers.join(", ");
}
