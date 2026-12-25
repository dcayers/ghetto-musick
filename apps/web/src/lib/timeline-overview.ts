/**
 * The overview of the timeline: the whole set on one strip, and on it a frame
 * round the stretch that the lanes are showing.
 *
 * Everything the frame does is worked out on the set's clock, from where it was
 * when it was taken hold of. A pixel of the strip can be five seconds of music
 * and four hundred pixels of the lanes, so nothing read off the screen halfway
 * through a drag is good enough to go on from.
 */

import { clockText } from "./set-clock.js";
import type { TimeScale } from "./timeline-lanes.js";
import type { TimelineLayout } from "./timeline-layout.js";
import { MAX_PX_PER_SECOND, type Stretch } from "./timeline-zoom.js";

/** The two ends of the frame, which zoom. */
export type FrameEdge = "start" | "end";

/** What part of the lanes is in the window, on the set's clock, room at its ends and all. */
export function stretchShown(
  /** The left of the window, from 0:00 on the lanes, in pixels. Under zero at the start. */
  fromPx: number,
  viewportPx: number,
  pxPerSecond: number,
): Stretch {
  return {
    startSeconds: fromPx / pxPerSecond,
    endSeconds: (fromPx + viewportPx) / pxPerSecond,
  };
}

/** As much of a stretch as is in the set. */
export function withinSet({ startSeconds, endSeconds }: Stretch, totalSeconds: number): Stretch {
  const within = (seconds: number) => Math.min(totalSeconds, Math.max(0, seconds));
  return { startSeconds: within(startSeconds), endSeconds: within(endSeconds) };
}

export const middleOf = ({ startSeconds, endSeconds }: Stretch): number =>
  (startSeconds + endSeconds) / 2;

/** The narrowest a frame is drawn: both its sides, and something between them. */
export const MIN_FRAME_PX = 6;

/**
 * Where the frame is drawn. As close as the timeline zooms, a two-hour set has
 * four pixels of its strip in the window, so a narrow one is drawn wider than
 * it is, about its middle.
 */
export function frameBox(
  shown: Stretch,
  scale: TimeScale,
  stripPx: number,
): { readonly x: number; readonly width: number } {
  const from = scale.toX(shown.startSeconds);
  const width = Math.min(stripPx, Math.max(MIN_FRAME_PX, scale.toX(shown.endSeconds) - from));
  const middle = scale.toX(middleOf(shown));
  const x = width > MIN_FRAME_PX ? from : middle - width / 2;
  return { x: Math.min(stripPx - width, Math.max(0, x)), width };
}

/**
 * What an end of the frame has been dragged to, with the other end where it
 * was: no shorter than as close as the timeline zooms, and no further than the
 * set goes.
 */
export function dragEdge(
  from: Stretch,
  edge: FrameEdge,
  bySeconds: number,
  { viewportPx, totalSeconds }: { readonly viewportPx: number; readonly totalSeconds: number },
): Stretch {
  const shortest = viewportPx / MAX_PX_PER_SECOND;
  // It may start past an end of the set, in the room that is left there.
  return edge === "start"
    ? {
        startSeconds: Math.min(
          from.endSeconds - shortest,
          Math.max(Math.min(0, from.startSeconds), from.startSeconds + bySeconds),
        ),
        endSeconds: from.endSeconds,
      }
    : {
        startSeconds: from.startSeconds,
        endSeconds: Math.max(
          from.startSeconds + shortest,
          Math.min(Math.max(totalSeconds, from.endSeconds), from.endSeconds + bySeconds),
        ),
      };
}

/**
 * The zoom at which a stretch is exactly what is in the window. Null, which is
 * "fit", where that is all of the set, or no closer than it.
 */
export function zoomOver(
  { startSeconds, endSeconds }: Stretch,
  {
    viewportPx,
    totalSeconds,
    fit,
  }: { readonly viewportPx: number; readonly totalSeconds: number; readonly fit: number },
): number | null {
  // "Fit" has room at both ends of the set as well, so it is a little further
  // out than the set itself. Short of it there would be a few pixels to scroll.
  if (startSeconds <= 0 && endSeconds >= totalSeconds) return null;
  const next = Math.min(MAX_PX_PER_SECOND, viewportPx / (endSeconds - startSeconds));
  return next <= fit * 1.001 ? null : next;
}

/** How far the arrow keys go, as a share of what is in the window. */
const STEP = 1 / 4;

/**
 * Where a key takes the middle of the window to, or null for a key that is not
 * the frame's. An arrow is a quarter of the window, Page Up and Page Down all of
 * it, and Home and End the ends of the set.
 */
export function middleAfter(key: string, shown: Stretch, totalSeconds: number): number | null {
  const length = shown.endSeconds - shown.startSeconds;
  const by = (share: number) => {
    const to = middleOf(shown) + share * length;
    // Not further than there is anything to scroll to, or the key back would
    // be spent on coming back from there.
    return Math.max(Math.min(length / 2, totalSeconds), Math.min(totalSeconds - length / 2, to));
  };
  switch (key) {
    case "ArrowLeft":
    case "ArrowDown":
      return by(-STEP);
    case "ArrowRight":
    case "ArrowUp":
      return by(STEP);
    // As on any slider: up is more, and more of a set is later.
    case "PageUp":
      return by(1);
    case "PageDown":
      return by(-1);
    case "Home":
      return 0;
    case "End":
      return totalSeconds;
    default:
      return null;
  }
}

/** "20:15 to 21:10 of 1:02:33": what is in view, and of how much. */
export function shownWords(shown: Stretch, layout: TimelineLayout): string {
  const { startSeconds, endSeconds } = withinSet(shown, layout.totalSeconds);
  return `${clockText(startSeconds, layout)} to ${clockText(endSeconds, layout)} of ${clockText(layout.totalSeconds, layout)}`;
}
