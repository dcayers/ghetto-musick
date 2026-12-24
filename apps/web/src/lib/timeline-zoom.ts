/**
 * The timeline editor's zoom: how many pixels a second takes.
 *
 * Fitting the set is the resting state, not a number that happens to fit: it
 * follows the window and the set's length, so it is held as "no zoom chosen"
 * (null) and worked out when it is drawn.
 */

import type { MixSpan } from "./timeline-mix.js";

/**
 * The narrowest a fitted set is drawn: a five-minute track is 36px, which is
 * its number and its tempo. A longer set scrolls.
 */
export const MIN_FIT = 0.12;
/** The widest: a lone track does not become a wall. */
export const MAX_FIT = 1.5;
/** As close as it goes: a bar at club tempo is about 15px. */
export const MAX_PX_PER_SECOND = 8;
/** One press of a zoom control. */
export const ZOOM_STEP = 1.5;

/** The least distance between two mixes that keeps their controls apart. */
const MIX_SPACING_PX = 32;
/** The most one very short track may stretch a fitted set for that. */
const MAX_SPACING_FLOOR = 0.3;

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

/** The scale that fits a set into `availablePx`, within the bounds above. */
export function fitScale(
  totalSeconds: number,
  availablePx: number,
  closestMixSeconds: number | null = null,
): number {
  const floor =
    closestMixSeconds !== null && closestMixSeconds > 0
      ? Math.max(MIN_FIT, Math.min(MAX_SPACING_FLOOR, MIX_SPACING_PX / closestMixSeconds))
      : MIN_FIT;
  if (totalSeconds <= 0 || availablePx <= 0) return floor;
  return Math.min(MAX_FIT, Math.max(floor, availablePx / totalSeconds));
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
