/**
 * The timeline editor's zoom: how many pixels a second takes.
 *
 * Fitting the set is the resting state, not a number that happens to fit: it
 * follows the window and the set's length, so it is held as "no zoom chosen"
 * (null) and worked out when it is drawn.
 */

import { COMPACT_LABEL_WIDTH, type MixSpan } from "./timeline-mix.js";

/**
 * How wide the set's typical song is drawn at the furthest out: its number, and
 * its title written down it. Twenty songs of a real set fit a laptop's window
 * at this; forty do not, and scroll. Any narrower and what is on screen is a
 * row of numbers, which is not worth having the whole set in view for.
 *
 * Counted in the width of a clip, not in pixels per second, because that is
 * what can and cannot be read. A set of ninety-second edits needs four times
 * the scale that a set of six-minute songs does to be as legible.
 */
export const MIN_CLIP_PX = 36;
/**
 * The closest a fitted set is drawn, one step out from `MAX_PX_PER_SECOND`. A
 * set of four or five minutes fills a wide window at this. One song on its own
 * does not become a wall, and there is still somewhere to zoom to.
 */
export const MAX_FIT = 5;
/** As close as it goes: a bar at club tempo is about 15px. */
export const MAX_PX_PER_SECOND = 8;
/** One press of a zoom control. */
export const ZOOM_STEP = 1.5;

/**
 * The least distance between two mixes, which has their labels side by side.
 * No more than that: a gap between the two closest would push the last song of
 * twenty out of a laptop's window.
 */
const MIX_SPACING_PX = COMPACT_LABEL_WIDTH;
/** The most one very short song may stretch a fitted set for that. */
const MAX_SPACING_STRETCH = 2;
/** A song's length, for a set that has none to go by. */
const TYPICAL_SECONDS = 300;

/** The least time between two neighbouring mixes, or null with fewer than two. */
export function closestMixes(spans: readonly MixSpan[]): number | null {
  let closest: number | null = null;
  for (let index = 1; index < spans.length; index += 1) {
    const a = spans[index - 1]!;
    const b = spans[index]!;
    const apart = (b.startSeconds + b.endSeconds - a.startSeconds - a.endSeconds) / 2;
    if (closest === null || apart < closest) closest = apart;
  }
  return closest;
}

/** The middle one of the lengths played, or null with no songs. */
export function typicalLength(playedSeconds: readonly number[]): number | null {
  if (playedSeconds.length === 0) return null;
  const sorted = [...playedSeconds].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)]!;
}

/** What is in a set, as far as it decides how far out the set may be drawn. */
export interface FitContent {
  readonly closestMixSeconds?: number | null;
  readonly typicalSongSeconds?: number | null;
}

/** The furthest out a set is ever drawn, in pixels per second. */
function furthestOut({ closestMixSeconds, typicalSongSeconds }: FitContent): number {
  const typical = typicalSongSeconds || TYPICAL_SECONDS;
  const forClips = Math.min(MAX_FIT, MIN_CLIP_PX / typical);
  if (!closestMixSeconds || closestMixSeconds <= 0) return forClips;
  return Math.min(
    MAX_FIT,
    Math.max(forClips, Math.min(forClips * MAX_SPACING_STRETCH, MIX_SPACING_PX / closestMixSeconds)),
  );
}

/**
 * The scale that fits a set into `availablePx`, within the bounds above. A set
 * too long to be read at that is drawn as far out as it can be, and scrolls:
 * `isWhole` says which.
 */
export function fitScale(
  totalSeconds: number,
  availablePx: number,
  content: FitContent = {},
): { readonly pxPerSecond: number; readonly isWhole: boolean } {
  const furthest = furthestOut(content);
  if (totalSeconds <= 0 || availablePx <= 0) return { pxPerSecond: furthest, isWhole: true };
  const fitted = availablePx / totalSeconds;
  return {
    pxPerSecond: Math.min(MAX_FIT, Math.max(furthest, fitted)),
    isWhole: fitted >= furthest,
  };
}

/** The scale drawn: the zoom chosen, but never further out than the whole set. */
export function drawnScale(zoom: number | null, fit: number): number {
  return zoom === null ? fit : Math.max(fit, Math.min(MAX_PX_PER_SECOND, zoom));
}

/**
 * The zoom after scaling by `factor`. Null, which is "fit", once it is out as
 * far as the whole set: from there it should follow the window again.
 */
export function zoomBy(current: number, factor: number, fit: number): number | null {
  const next = Math.min(MAX_PX_PER_SECOND, current * factor);
  return next <= fit * 1.001 ? null : next;
}

/** Pixels a wheel "line" and "page" stand for, where the browser counts in them. */
const WHEEL_UNIT = [1, 16, 400] as const;

/**
 * What one wheel event scales by. Exponential, so scrolling up and back down
 * by the same amount returns to where it started, and capped so one notch of a
 * coarse mouse wheel is a step rather than a leap.
 */
export function wheelFactor(deltaY: number, deltaMode: number): number {
  const px = deltaY * (WHEEL_UNIT[deltaMode] ?? 1);
  return Math.exp(-Math.max(-120, Math.min(120, px)) * 0.004);
}

/** The widest a mix is drawn on arrival, as a share of the lane on screen. */
const MIX_SHARE = 0.6;
/** The narrowest: its label fits inside it, with both edges clear to take hold of. */
const MIX_COMFORT_PX = 220;
/** A mix with no length has nothing to scale by, so its surroundings decide. */
const UNSET_MIX_SCALE = 2;

/**
 * The scale at which a mix can be comfortably edited: the current one when it
 * already can be, otherwise the nearest that makes it so.
 */
export function comfortableScale(
  current: number,
  overlapSeconds: number,
  viewportPx: number,
): number {
  if (overlapSeconds <= 0) return Math.max(current, UNSET_MIX_SCALE);
  const widest = (viewportPx * MIX_SHARE) / overlapSeconds;
  const narrowest = Math.min(MIX_COMFORT_PX / overlapSeconds, widest);
  return Math.min(MAX_PX_PER_SECOND, Math.max(narrowest, Math.min(widest, current)));
}

/** Between what is held in view and the edges of the window. */
const HOLD_MARGIN_PX = 8;

/**
 * The scroll position nearest to this one that has the whole of a box in the
 * window, clear of the gutter. A box wider than the window cannot be, and is
 * left where it is.
 *
 * `box` is measured from the start of what scrolls, and `gutter` is how much of
 * the window's left the lanes' names cover.
 */
export function scrollToHold(
  scrollLeft: number,
  box: { readonly x: number; readonly width: number },
  gutter: number,
  windowWidth: number,
): number {
  const from = gutter + HOLD_MARGIN_PX;
  const to = windowWidth - HOLD_MARGIN_PX;
  if (box.width > to - from) return scrollLeft;
  return Math.min(box.x - from, Math.max(box.x + box.width - to, scrollLeft));
}
