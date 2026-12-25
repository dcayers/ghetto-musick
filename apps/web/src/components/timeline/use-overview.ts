import { useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";

import type { Hand } from "./hand.js";
import { useHold } from "./use-hold.js";
import type { TimeScale } from "../../lib/timeline-lanes.js";
import { dragEdge, middleAfter, middleOf, type FrameEdge } from "../../lib/timeline-overview.js";
import type { Stretch } from "../../lib/timeline-zoom.js";
import { resumeFollowing, useTimelineEditor } from "../../state/timeline-editor.js";

/** What of the strip is under a press: an end of the frame, the frame, or neither. */
export const FRAME_PART = "data-frame-part";
type FramePart = FrameEdge | "body";

const partUnder = (target: EventTarget): FramePart | null =>
  ((target as Element).closest(`[${FRAME_PART}]`)?.getAttribute(FRAME_PART) as FramePart) ?? null;

/** How far the pointer goes before a press on the frame, or on an end of it, is a drag. */
const DRAG_FROM_PX = 3;

/** What the strip asks of the timeline. */
export interface OverviewView {
  /** What is in the window now, the room at an end of the set and all. */
  readonly shown: () => Stretch;
  /** Brings a moment to the middle of the window. */
  readonly goTo: (seconds: number) => void;
  /** Fills the window with exactly this, and keeps an end of it where it is. */
  readonly fill: (stretch: Stretch, still: FrameEdge) => void;
  /** Puts back what was in the window, and the zoom it was at. */
  readonly restore: (stretch: Stretch, zoom: number | null) => void;
}

/**
 * Going about the set on the strip that shows all of it: a press brings a
 * moment to the middle of the window, the frame is dragged along, an end of it
 * zooms, and Escape puts back what was there.
 *
 * Only what is in the window changes. Nothing here touches the set, its cursor
 * or what is selected.
 */
export function useOverview({
  hand,
  view,
  scale,
  zoom,
  viewportPx,
  totalSeconds,
}: {
  hand: Hand;
  view: OverviewView;
  /** The strip's own: all of the set, over its width. */
  scale: TimeScale;
  zoom: number | null;
  viewportPx: number;
  totalSeconds: number;
}) {
  const [held, setHeld] = useState<FramePart | null>(null);
  const drag = useRef<{
    readonly part: FramePart;
    /** Where the pointer was, and what was in the window, when the drag began. */
    readonly originX: number;
    readonly from: Stretch;
    /** Where the frame or an end of it was pressed, for as long as it has not been moved. */
    readonly pressedAt: number | null;
    readonly before: {
      readonly shown: Stretch;
      readonly zoom: number | null;
      readonly wasFollowing: boolean;
    };
  } | null>(null);

  function onMove({ clientX }: { readonly clientX: number }): void {
    let now = drag.current;
    if (now === null) return;
    if (now.pressedAt !== null) {
      const moved = clientX - now.originX;
      if (Math.abs(moved) < DRAG_FROM_PX) return;
      // Those few pixels are not gone along by, or it would start with a leap: one
      // of them can be a whole screen. The rest of this movement is. The first of
      // a quick hand is a long one, and can be the only one there is.
      const originX = now.originX + Math.sign(moved) * DRAG_FROM_PX;
      now = drag.current = { ...now, originX, pressedAt: null };
    }
    const by = (clientX - now.originX) / scale.pxPerSecond;
    if (now.part === "body") {
      view.goTo(middleOf(now.from) + by);
      return;
    }
    view.fill(
      dragEdge(now.from, now.part, by, { viewportPx, totalSeconds }),
      now.part === "start" ? "end" : "start",
    );
  }

  const hold = useHold({
    hand,
    what: "view",
    isHeld: held !== null,
    onMove,
    onEnd: (how) => {
      const last = drag.current;
      drag.current = null;
      setHeld(null);
      if (last === null) return;
      if (how === "kept") {
        if (last.pressedAt !== null) view.goTo(last.pressedAt);
        return;
      }
      view.restore(last.before.shown, last.before.zoom);
      if (last.before.wasFollowing) resumeFollowing();
    },
  });

  const handlers = {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      const strip = event.currentTarget.querySelector("[data-strip]");
      if (strip === null || !hold.take(event)) return;
      const part = partUnder(event.target);
      const at = Math.min(
        totalSeconds,
        Math.max(0, (event.clientX - strip.getBoundingClientRect().left) / scale.pxPerSecond),
      );
      const shown = view.shown();
      const before = {
        shown,
        zoom,
        wasFollowing: useTimelineEditor.getState().follow === "on",
      };
      setHeld(part ?? "body");
      // Off the frame it comes to the pointer at once, and goes on from there.
      const half = (shown.endSeconds - shown.startSeconds) / 2;
      drag.current = {
        part: part ?? "body",
        originX: event.clientX,
        from: part === null ? { startSeconds: at - half, endSeconds: at + half } : shown,
        pressedAt: part === null ? null : at,
        before,
      };
      if (part === null) view.goTo(at);
    },
    ...hold.handlers,
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (hand.holding() !== null) return;
      const middle = middleAfter(event.key, view.shown(), totalSeconds);
      if (middle === null) return;
      event.preventDefault();
      view.goTo(middle);
    },
  };

  return { held, handlers };
}
