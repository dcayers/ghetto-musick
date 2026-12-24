import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";

import { useEdgeScroll } from "./use-edge-scroll.js";
import type { Hand } from "./hand.js";
import { takesHold, useHold } from "./use-hold.js";
import type { PlacedEffect } from "../../lib/set-effects-layout.js";
import { boxBetween, effectsTouching, type LanesBox } from "../../lib/timeline-group.js";
import type { LaneStack, TimeScale } from "../../lib/timeline-lanes.js";
import { useSetEffects } from "../../state/set-effects.js";

/** A press that has moved less than this is a press, not a drag. */
const DRAG_THRESHOLD_PX = 3;

interface Drawing {
  /** The corner that was pressed: a moment of the set, and pixels down the lanes. */
  readonly seconds: number;
  readonly y: number;
  readonly originX: number;
  readonly originY: number;
  /** True when what it touches goes with what is selected already. */
  readonly isAdding: boolean;
  hasMoved: boolean;
}

/** Whether a press adds to what is selected, or takes from it, and starts nothing else. */
export const isAdding = (event: {
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
}): boolean => event.shiftKey || event.metaKey || event.ctrlKey;

/**
 * Selecting effects with a box drawn over the lanes.
 *
 * It starts on the empty part of an effects lane, where a press has nothing to
 * take hold of, and from there goes anywhere: over both decks' effects, and off
 * the edge of the window, which scrolls. What it touches is lit as it is drawn
 * and selected when it is let go of. Escape leaves everything as it was.
 *
 * Not for a finger, which pans the timeline there.
 */
export function useEffectBox({
  hand,
  placed,
  stack,
  scale,
  lanesRef,
  scrollerRef,
  gutter,
  isEnabled,
  onSelect,
}: {
  hand: Hand;
  placed: readonly PlacedEffect[];
  stack: LaneStack;
  scale: TimeScale;
  lanesRef: RefObject<HTMLElement | null>;
  scrollerRef: RefObject<HTMLElement | null>;
  /** Pixels at the left of the window that the lanes' names cover. */
  gutter: number;
  /** False for a lone pair. */
  isEnabled: boolean;
  /** What the box leaves selected, the first in the set first. */
  onSelect: (effectIds: readonly string[]) => void;
}) {
  const drawing = useRef<Drawing | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const [isPressed, setIsPressed] = useState(false);
  const [box, setBox] = useState<LanesBox | null>(null);
  /** What would be selected if it were let go of now. Null while none is drawn. */
  const [caught, setCaught] = useState<readonly string[] | null>(null);
  // Read as it is let go of, which can be before the last movement is drawn.
  const latestCaught = useRef<readonly string[]>([]);

  function follow(): void {
    const current = drawing.current;
    const lanes = lanesRef.current?.getBoundingClientRect();
    if (current === null || lanes === undefined) return;
    const { x, y } = pointer.current;
    if (!current.hasMoved) {
      if (Math.hypot(x - current.originX, y - current.originY) < DRAG_THRESHOLD_PX) return;
      current.hasMoved = true;
    }
    const within = (value: number, most: number) => Math.max(0, Math.min(most, value));
    const next = boxBetween(
      // By the clock and not by pixels: the zoom keys work with a box in hand.
      { x: scale.toX(current.seconds), y: current.y },
      { x: within(x - lanes.left, lanes.width), y: within(y - lanes.top, lanes.height) },
    );
    setBox(next);
    const touched = effectsTouching(placed, stack, next);
    const { selectedEffectIds } = useSetEffects.getState();
    const ids = current.isAdding ? [...new Set([...selectedEffectIds, ...touched])] : touched;
    latestCaught.current = ids;
    // For every movement, so only for a change.
    setCaught((before) =>
      before !== null && before.length === ids.length && before.every((id, at) => id === ids[at])
        ? before
        : ids,
    );
  }

  const hold = useHold({
    hand,
    what: "box",
    isHeld: isPressed,
    onMove: (event) => {
      pointer.current = { x: event.clientX, y: event.clientY };
      follow();
    },
    onEnd: (how) => {
      const wasDrawn = drawing.current?.hasMoved === true;
      drawing.current = null;
      setIsPressed(false);
      setBox(null);
      setCaught(null);
      if (how === "kept" && wasDrawn) onSelect(latestCaught.current);
    },
  });

  useEdgeScroll({ isHeld: box !== null, pointer, scrollerRef, gutter, onScrolled: follow });

  // Its first corner is at a moment, which is somewhere else at another scale,
  // and the pointer has not moved.
  const { pxPerSecond } = scale;
  const latestFollow = useRef(follow);
  latestFollow.current = follow;
  useLayoutEffect(() => latestFollow.current(), [pxPerSecond]);

  function onPointerDown(event: ReactPointerEvent<HTMLElement>): void {
    if (!isEnabled || event.pointerType === "touch" || !takesHold(event)) return;
    // Everything there is to take hold of is in the running order's own items.
    if (event.target instanceof Element && event.target.closest("[data-item]") !== null) return;
    const lanes = event.currentTarget.getBoundingClientRect();
    const y = event.clientY - lanes.top;
    const isOnEffectsLane = stack.lanes.some(
      (lane) => lane.kind === "effects" && y >= lane.top && y < lane.top + lane.height,
    );
    if (!isOnEffectsLane || !hold.take(event)) return;
    // Or the browser starts selecting text under the pointer. It would also
    // have given the ground the focus, and with it the cursor's keys.
    event.preventDefault();
    event.currentTarget
      .closest<HTMLElement>("[data-cursor-keys]")
      ?.focus({ preventScroll: true });
    pointer.current = { x: event.clientX, y: event.clientY };
    drawing.current = {
      seconds: (event.clientX - lanes.left) / scale.pxPerSecond,
      y,
      originX: event.clientX,
      originY: event.clientY,
      isAdding: isAdding(event),
      hasMoved: false,
    };
    setIsPressed(true);
  }

  return {
    /** The box as it is drawn, or null. */
    box,
    /** What to light in place of what is selected, while a box is drawn. */
    caught: useMemo(() => (caught === null ? null : new Set(caught)), [caught]),
    isHeld: isPressed,
    handlers: { onPointerDown, ...hold.handlers },
  };
}
