import { usePartInView } from "./in-view.js";
import type { TrimClip } from "./use-trim.js";
import { beatsOf, hasBars, type SongGrid } from "../../lib/song-grid.js";
import { barLines, barLinesText } from "../../lib/timeline-bar-lines.js";
import { formatCueTime } from "../../lib/track-analysis.js";

/**
 * A grid the DJ had a hand in is drawn like one that was read from the file,
 * which is what `barLines` has to be told, and dashed.
 */
const asDrawn = (grid: SongGrid | null): SongGrid | null =>
  grid?.isByHand ? { ...grid, isRead: true } : grid;

/**
 * A song's bars behind its waveform, and its beats once there is room for them,
 * as far as they are in the window.
 *
 * Solid where they were read from the file. Dashed where they are counted: from
 * a first beat the DJ set, or from the start of the audio for a song that has
 * only a tempo, whose beats alone are drawn. Those are as exact as whoever set
 * them was, and a small error in a tempo adds up over a song, which lines read
 * from the file do not have.
 */
export function GridLines({
  clip,
  x,
  width,
  offset,
  pxPerSecond,
}: {
  clip: TrimClip;
  /** Where the box they are in starts on the lanes, and how wide it is. */
  x: number;
  width: number;
  /** How far that box starts from the clip's own edge. */
  offset: number;
  pxPerSecond: number;
}) {
  const part = usePartInView(x, width);
  const grid = beatsOf(clip);
  const background =
    part === null ? null : barLines(asDrawn(grid), clip, pxPerSecond, offset, part);
  if (part === null || background === null) return null;
  const isRead = grid?.isRead ?? false;
  return (
    <span
      aria-hidden="true"
      data-grid-lines=""
      data-bars-by-hand={grid?.isByHand ? "" : undefined}
      className={
        isRead
          ? "absolute inset-y-0"
          : "absolute inset-y-0 [mask-image:repeating-linear-gradient(0deg,black_0_4px,transparent_4px_8px)]"
      }
      style={{ left: part.from, width: part.to - part.from, background }}
    />
  );
}

/**
 * What the lines on a clip are, in words, and where they are counted from if
 * that is not the song's file. A sentence each.
 */
export function gridLinesText(
  clip: TrimClip,
  firstBeatSeconds: number | null | undefined,
  pxPerSecond: number | null,
): string[] {
  const grid = beatsOf(clip);
  const lines = pxPerSecond === null ? null : barLinesText(asDrawn(grid), clip, pxPerSecond);
  const from = grid?.isByHand
    ? firstBeatSeconds == null
      ? null
      : `Bars counted from ${formatCueTime(firstBeatSeconds * 1000)}, set by hand`
    : lines !== null && !hasBars(grid)
      ? "Beats counted from 0:00 at its tempo"
      : null;
  return [from, lines].filter((text) => text !== null);
}
