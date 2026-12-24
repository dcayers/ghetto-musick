import { useLayoutEffect, useRef } from "react";

import { cx } from "../primitives.js";

/**
 * Where the thing in hand is, over it while it is held.
 *
 * Centred on what it is put in, and moved over as far as it takes to stay in
 * the window. Most effects are laid near the start or the end of a song, and
 * the first song's start is against the edge.
 */
export function Readout({
  text,
  clearLeft,
  testId,
  isBelow = false,
}: {
  text: string;
  /** Pixels at the left of the window that the lanes' names cover. */
  clearLeft: number;
  testId: string;
  /** Under it, for what is at the top of the timeline. */
  isBelow?: boolean;
}) {
  const ref = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    const view = element?.closest('[data-testid="timeline-scroller"]')?.getBoundingClientRect();
    if (!element || view === undefined) return;
    element.style.translate = "-50% 0";
    const box = element.getBoundingClientRect();
    const over =
      Math.max(0, view.left + clearLeft - box.left) - Math.max(0, box.right - view.right + 8);
    element.style.translate = `calc(-50% + ${Math.round(over)}px) 0`;
  });
  return (
    <span
      ref={ref}
      aria-hidden="true"
      data-testid={testId}
      className={cx(
        "border-border bg-surface-overlay text-ink rounded-control pointer-events-none absolute left-1/2 z-30 border px-2 py-1 font-mono text-label whitespace-nowrap tabular-nums shadow-lg",
        isBelow ? "top-full mt-1" : "bottom-full mb-1",
      )}
    >
      {text}
    </span>
  );
}
