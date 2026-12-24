/**
 * The lines of a song's grid behind its waveform, as one CSS background: one
 * for every beat, a stronger one for every bar and a wide one for every sixteen
 * bars. By how wide and how strong they are, and not by colour, so that they
 * can be told apart in greyscale.
 *
 * A background and not elements: a set as close as it zooms has tens of
 * thousands of beats, and this is one property on one element.
 *
 * Where a line for every bar would be too many, there is one for every second,
 * every fourth and so on. They are counted from bar 1, so the lines that stay
 * are where the phrases start and nothing moves as the timeline is zoomed. The
 * line every sixteen bars is the wide one at any zoom, and how many are between
 * two of those shows how far apart they are.
 */

import { DEFAULT_BEATS_PER_BAR } from "@flowgraph/domain";

import { hasBars, type SongGrid } from "./song-grid.js";
import { LEAST_BAR_PX, LEAST_BEAT_PX } from "./timeline-clip-face.js";
import type { Part } from "./timeline-in-view.js";

/**
 * The most stretches of different tempo drawn at once, and how much of a clip
 * is ever drawn at once. A grid with a marker at every bar is a few layers for
 * each of them, and there it is left out until they are far enough apart.
 */
const MOST_SECTIONS = 64;
const DRAWN_PX = 4096;

/** The bars from one wide line to the next: a phrase, or two of eight. */
const BARS_PER_WIDE_LINE = 16;

const LINE = "var(--color-bar-line)";
/** Of the same ink, and half as much of it. */
const FAINT_LINE = `color-mix(in srgb, ${LINE} 50%, transparent)`;
/** Fine enough that what is rounded off does not add up over hundreds of lines. */
const px = (value: number): string => `${Number(value.toFixed(5))}px`;

/** A stretch of one tempo, as much of it as is on the clip. */
interface Stretch {
  /** Where it is on the clip. */
  readonly fromPx: number;
  readonly toPx: number;
  readonly beatPx: number;
  /** Where the first beat of bar 1 is, or would be at this tempo. */
  readonly firstPx: number;
}

type Clip = { readonly inSeconds: number; readonly durationSeconds: number };

/** The stretches on a clip. None where they would be too many to draw. */
function stretchesOn(
  { sections }: SongGrid,
  { inSeconds, durationSeconds }: Clip,
  pxPerSecond: number,
): Stretch[] {
  const toPx = (seconds: number) => (seconds - inSeconds) * pxPerSecond;
  const outSeconds = inSeconds + durationSeconds;
  const stretches = sections.flatMap(({ startSeconds, beatSeconds, firstBeat }, index) => {
    const from = index === 0 ? inSeconds : Math.max(inSeconds, startSeconds);
    const to = Math.min(outSeconds, sections[index + 1]?.startSeconds ?? outSeconds);
    if (!(toPx(from) < toPx(to))) return [];
    return [
      {
        fromPx: toPx(from),
        toPx: toPx(to),
        beatPx: beatSeconds * pxPerSecond,
        firstPx: toPx(startSeconds - firstBeat * beatSeconds),
      },
    ];
  });
  // Asked of the whole clip and not of what is in the window, so that the
  // lines do not come and go as it is scrolled.
  const isCrowded = stretches.some(({ fromPx }, index) => {
    const last = stretches[index + MOST_SECTIONS];
    return last !== undefined && last.fromPx - fromPx < DRAWN_PX;
  });
  return isCrowded ? [] : stretches;
}

/** Which lines there are: the same all along a clip, whatever its song's tempo does. */
interface Lines {
  /** Bars from one line to the next, or null where nobody knows where one starts. */
  readonly barsApart: number | null;
  readonly hasBeats: boolean;
}

function linesFor(grid: SongGrid, stretches: readonly Stretch[]): Lines {
  // A beat or two between two markers that are a hair out can be any tempo at
  // all. It has a line at most, and does not decide for the rest of the song.
  const long = stretches.filter(
    ({ fromPx, toPx, beatPx }) => toPx - fromPx > beatPx * DEFAULT_BEATS_PER_BAR * 0.99,
  );
  const beatPx = Math.min(...(long.length > 0 ? long : stretches).map((stretch) => stretch.beatPx));
  const hasBeats = beatPx >= LEAST_BEAT_PX;
  if (!hasBars(grid)) return { barsApart: null, hasBeats };
  let barsApart = 1;
  while (barsApart * beatPx * DEFAULT_BEATS_PER_BAR < LEAST_BAR_PX) barsApart *= 2;
  return { barsApart, hasBeats };
}

/**
 * What there is to draw on a clip, or null for nothing. A grid that was counted
 * from a beat the DJ set is not drawn as one that was read from a file: whoever
 * draws it has to ask for that, and to show it.
 */
function drawn(
  grid: SongGrid | null,
  clip: Clip,
  pxPerSecond: number,
): (Lines & { readonly stretches: readonly Stretch[] }) | null {
  if (grid === null || (grid.isByHand && !grid.isRead)) return null;
  const stretches = stretchesOn(grid, clip, pxPerSecond);
  if (stretches.length === 0) return null;
  const lines = linesFor(grid, stretches);
  return lines.barsApart === null && !lines.hasBeats ? null : { ...lines, stretches };
}

/** What the lines on a clip are, for a DJ who sees them there. Null when it has none. */
export function barLinesText(
  grid: SongGrid | null,
  clip: Clip,
  pxPerSecond: number,
): string | null {
  const lines = drawn(grid, clip, pxPerSecond);
  if (lines === null) return null;
  const { barsApart: apart, hasBeats } = lines;
  if (apart === null) return "A faint line every beat";
  if (apart >= BARS_PER_WIDE_LINE) return `A line every ${apart} bars`;
  const each = apart === 1 ? "every bar" : `every ${apart} bars`;
  const bars = `line ${each}, a wider one every ${BARS_PER_WIDE_LINE}`;
  return hasBeats ? `A faint line every beat, a ${bars}` : `A ${bars}`;
}

/**
 * The background, or null where there is nothing to draw: a song whose beats
 * are only counted from its tempo does not know where a bar starts, and has
 * lines for its beats alone, once there is room for those.
 *
 * `part` is the box it is for, as far along the clip as it is drawn, and
 * `offset` how far the one that is measured from starts from the clip's edge.
 */
export function barLines(
  grid: SongGrid | null,
  clip: Clip,
  pxPerSecond: number,
  offset = 0,
  part: Part = { from: 0, to: clip.durationSeconds * pxPerSecond - offset },
): string | null {
  const lines = drawn(grid, clip, pxPerSecond);
  if (lines === null) return null;
  const { barsApart, hasBeats, stretches } = lines;

  const layers = stretches.flatMap(({ fromPx, toPx, beatPx, firstPx }) => {
    // Whole pixels for the layer, and what is over in where its lines start.
    // Where one tempo gives way to the next it is the whole pixel before that:
    // there is a beat just there, whose line would be cut off by the one after.
    const left = Math.max(Math.round(part.from), Math.floor(fromPx - offset));
    const right = toPx - offset < part.to ? Math.floor(toPx - offset) : Math.round(part.to);
    const width = right - left;
    if (width <= 0) return [];
    /** One line for every so many beats, counted from the first of bar 1. */
    const every = (beats: number, linePx: number, color: string): string[] => {
      const step = beatPx * beats;
      const first = Math.ceil((left + offset - firstPx) / step - 1e-6);
      const phase = Math.max(0, firstPx + first * step - offset - left);
      if (phase >= width) return [];
      const end = px(phase + linePx);
      return [
        // One line to a gradient. With every bar of a phrase in the same one it
        // is a table of dozens of stops, which a graphics card looks up in too
        // few steps to put a hairline where it is.
        `repeating-linear-gradient(90deg, ${color} ${px(phase)} ${end}, transparent ${end} ${px(phase + step)}) ${px(left - part.from)} 0 / ${px(width)} 100% no-repeat`,
      ];
    };
    const beatsApart = barsApart === null ? null : barsApart * DEFAULT_BEATS_PER_BAR;
    const wideApart = Math.max(BARS_PER_WIDE_LINE, barsApart ?? 0) * DEFAULT_BEATS_PER_BAR;
    return [
      ...(beatsApart !== null && beatsApart < wideApart ? every(beatsApart, 1, LINE) : []),
      ...(beatsApart !== null ? every(wideApart, 2, LINE) : []),
      ...(hasBeats ? every(1, 1, FAINT_LINE) : []),
    ];
  });
  return layers.length === 0 ? null : layers.join(", ");
}
