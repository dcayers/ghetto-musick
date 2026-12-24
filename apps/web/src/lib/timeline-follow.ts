/**
 * Following the playhead: when the timeline pages on under Play, and when the
 * DJ has taken it somewhere else.
 *
 * Positions are pixels from the start of what scrolls, as `scrollLeft` is.
 */

/** What of the timeline can be seen. */
export interface TimelineWindow {
  readonly scrollLeft: number;
  /** The scroller's own width. */
  readonly width: number;
  /** How much of the window's left the lanes' names cover. */
  readonly gutter: number;
}

/**
 * On: the view goes where the playhead goes. Off: it was told not to. Away:
 * it would, but the DJ has scrolled somewhere else, and is left there.
 */
export type FollowState = "on" | "away" | "off";

/** How far in from the left the playhead is after a page, as a share of the lanes on screen. */
const LEAD = 1 / 8;

export function isInSight(x: number, { scrollLeft, width, gutter }: TimelineWindow): boolean {
  return x >= scrollLeft + gutter && x <= scrollLeft + width;
}

/** The scroll position that has `x` near the left, with most of the window still to come. */
export function pageTo(x: number, { width, gutter }: TimelineWindow): number {
  return Math.max(0, Math.round(x - gutter - (width - gutter) * LEAD));
}

/**
 * The scroll position that brings a moment that was moved by hand into sight,
 * or null when it is there already. Going back it is put near the right, so
 * that the next step back does not have to scroll again.
 */
export function pageToShow(x: number, view: TimelineWindow): number | null {
  if (isInSight(x, view)) return null;
  if (x > view.scrollLeft + view.width) return pageTo(x, view);
  return Math.max(0, Math.round(x - view.gutter - (view.width - view.gutter) * (1 - LEAD)));
}

export type FollowMove =
  | { readonly kind: "stay" }
  | { readonly kind: "page"; readonly scrollLeft: number }
  /** Give up following: the DJ is at work somewhere the playhead is not. */
  | { readonly kind: "lapse" };

/**
 * What the view does as the playhead moves.
 *
 * Something in hand keeps it where it is. The playhead can leave while that
 * lasts, and paging as soon as it is put down would take away what the DJ has
 * just put there, so following lapses instead.
 */
export function followPlayhead(
  x: number,
  view: TimelineWindow,
  follow: FollowState,
  isHolding: boolean,
): FollowMove {
  if (follow !== "on" || isInSight(x, view)) return { kind: "stay" };
  return isHolding ? { kind: "lapse" } : { kind: "page", scrollLeft: pageTo(x, view) };
}

/**
 * Whether a scroll took the view away from the playhead. Paging never does,
 * because it always brings the playhead into sight, so this needs no way to
 * tell one from the other.
 */
export function isScrolledAway(x: number, view: TimelineWindow, follow: FollowState): boolean {
  return follow === "on" && !isInSight(x, view);
}
