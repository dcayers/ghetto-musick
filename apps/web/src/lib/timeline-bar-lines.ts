/**
 * A song's bar lines behind its waveform, as one CSS background.
 *
 * A background and not elements: a set at the closest zoom has thousands of
 * bars, and this is one property on something that is drawn anyway.
 *
 * Where a line for every bar would be too many, there is one for every second,
 * every fourth and so on. They are counted from bar 1, so the lines that stay
 * are where the phrases start and nothing moves as the timeline is zoomed. The
 * line every sixteen bars is the wide one at any zoom, and how many are between
 * two of those shows how far apart they are.
 */

import { DEFAULT_BEATS_PER_BAR } from "@flowgraph/domain";

import type { SongGrid } from "./song-grid.js";
import { LEAST_BAR_PX } from "./timeline-clip-face.js";

/**
 * The most stretches of different tempo drawn on one clip. A grid with a marker
 * at every bar is one layer for each of them, and there it is left out.
 */
const MOST_SECTIONS = 64;

/** The bars from one wide line to the next: a phrase, or two of eight. */
const BARS_PER_WIDE_LINE = 16;

const LINE = "var(--color-bar-line)";
const LINE_PX = 1;
const WIDE_LINE_PX = 2;
const px = (value: number): string => `${Number(value.toFixed(3))}px`;

/** A stretch of one tempo, as much of it as is on the clip. */
interface Stretch {
  /** Where it is on the clip. */
  readonly fromPx: number;
  readonly toPx: number;
  readonly barPx: number;
  /** Where bar 1 is, or would be at this tempo. */
  readonly firstBarPx: number;
}

type Clip = { readonly inSeconds: number; readonly durationSeconds: number };

/** The stretches on a clip. None for a song that does not know where a bar starts. */
function stretchesOn(
  grid: SongGrid | null,
  { inSeconds, durationSeconds }: Clip,
  pxPerSecond: number,
): Stretch[] {
  if (grid === null || !grid.isRead) return [];
  const toPx = (seconds: number) => (seconds - inSeconds) * pxPerSecond;
  const outSeconds = inSeconds + durationSeconds;
  const stretches = grid.sections.flatMap(({ startSeconds, beatSeconds, firstBeat }, index) => {
    const from = index === 0 ? inSeconds : Math.max(inSeconds, startSeconds);
    const to = Math.min(outSeconds, grid.sections[index + 1]?.startSeconds ?? outSeconds);
    if (!(toPx(from) < toPx(to))) return [];
    return [
      {
        fromPx: toPx(from),
        toPx: toPx(to),
        barPx: beatSeconds * DEFAULT_BEATS_PER_BAR * pxPerSecond,
        firstBarPx: toPx(startSeconds - firstBeat * beatSeconds),
      },
    ];
  });
  return stretches.length > MOST_SECTIONS ? [] : stretches;
}

/**
 * The bars from one line to the next: as few as keep them far enough apart, and
 * the same all along the clip, whatever its song's tempo does.
 */
function barsApart(stretches: readonly Stretch[]): number {
  // A beat or two between two markers that are a hair out can be any tempo at
  // all. It has a line at most, and does not decide for the rest of the song.
  const long = stretches.filter(({ fromPx, toPx, barPx }) => toPx - fromPx > barPx * 0.99);
  const narrowest = Math.min(...(long.length > 0 ? long : stretches).map(({ barPx }) => barPx));
  let bars = 1;
  while (bars * narrowest < LEAST_BAR_PX) bars *= 2;
  return bars;
}

/** What the lines on a clip are, for a DJ who sees them there. Null when it has none. */
export function barLinesText(
  grid: SongGrid | null,
  clip: Clip,
  pxPerSecond: number,
): string | null {
  const stretches = stretchesOn(grid, clip, pxPerSecond);
  if (stretches.length === 0) return null;
  const apart = barsApart(stretches);
  if (apart >= BARS_PER_WIDE_LINE) return `A line every ${apart} bars`;
  const each = apart === 1 ? "every bar" : `every ${apart} bars`;
  return `A line ${each}, a wider one every ${BARS_PER_WIDE_LINE}`;
}

/**
 * The background, or null where there is nothing to draw: a song whose beats
 * are only counted from its tempo, which does not know where a bar starts.
 *
 * `offset` is how far the box it is for starts from the clip's own edge.
 */
export function barLines(
  grid: SongGrid | null,
  clip: Clip,
  pxPerSecond: number,
  offset = 0,
): string | null {
  const stretches = stretchesOn(grid, clip, pxPerSecond);
  if (stretches.length === 0) return null;
  const apart = barsApart(stretches);
  const layers = stretches.flatMap(({ fromPx, toPx, barPx, firstBarPx }) => {
    // Whole pixels for the layer, and what is over in where its lines start.
    const left = Math.round(fromPx - offset);
    const width = Math.round(toPx - offset) - left;
    const step = barPx * apart;
    // The first line on it, counted from the one at bar 1.
    const first = Math.ceil((left + offset - firstBarPx) / step - 1e-6);
    const phase = Math.max(0, firstBarPx + first * step - offset - left);
    if (phase >= width) return [];
    // From one wide line to the next, or no further than there is room for.
    const count = Math.min(
      Math.max(1, BARS_PER_WIDE_LINE / apart),
      Math.ceil((width - phase) / step),
    );
    const stops = Array.from({ length: count }, (_, index) => {
      const at = phase + index * step;
      const isWide = ((first + index) * apart) % BARS_PER_WIDE_LINE === 0;
      const end = px(at + (isWide ? WIDE_LINE_PX : LINE_PX));
      return `${LINE} ${px(at)} ${end}, transparent ${end} ${px(at + step)}`;
    });
    return [
      `repeating-linear-gradient(90deg, ${stops.join(", ")}) ${px(left)} 0 / ${px(width)} 100% no-repeat`,
    ];
  });
  return layers.length === 0 ? null : layers.join(", ");
}
