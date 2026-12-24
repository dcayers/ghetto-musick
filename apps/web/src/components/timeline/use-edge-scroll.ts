import { useEffect, useRef, type RefObject } from "react";

/** How close to the edge of the window something in hand starts it scrolling. */
const SCROLL_EDGE_PX = 40;
/** The most it scrolls by in one frame. */
const SCROLL_STEP_PX = 14;

/**
 * Scrolls the timeline while something is held against an edge of its window:
 * the way to a place that is not on screen. `onScrolled` puts what is held
 * back under the pointer, which has not moved.
 */
export function useEdgeScroll({
  isHeld,
  pointer,
  scrollerRef,
  gutter,
  onScrolled,
}: {
  isHeld: boolean;
  /** Where the pointer is, in the window. */
  pointer: RefObject<{ readonly x: number }>;
  scrollerRef: RefObject<HTMLElement | null>;
  /** Pixels at the left of the window that the lanes' names cover. */
  gutter: number;
  onScrolled: () => void;
}): void {
  const latest = useRef(onScrolled);
  latest.current = onScrolled;

  useEffect(() => {
    if (!isHeld) return;
    let frame = requestAnimationFrame(function scroll() {
      const scroller = scrollerRef.current;
      if (scroller !== null) {
        const { left, right } = scroller.getBoundingClientRect();
        const { x } = pointer.current;
        const past =
          Math.max(0, x - (right - SCROLL_EDGE_PX)) -
          Math.max(0, left + gutter + SCROLL_EDGE_PX - x);
        const by = Math.max(-1, Math.min(1, past / SCROLL_EDGE_PX)) * SCROLL_STEP_PX;
        const before = scroller.scrollLeft;
        if (by !== 0) scroller.scrollLeft += by;
        if (scroller.scrollLeft !== before) latest.current();
      }
      frame = requestAnimationFrame(scroll);
    });
    return () => cancelAnimationFrame(frame);
  }, [isHeld, pointer, scrollerRef, gutter]);
}
