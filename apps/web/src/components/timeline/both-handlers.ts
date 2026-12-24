import type { PointerEvent as ReactPointerEvent } from "react";

/** What something that is held hears of its pointer. */
export interface HeldHandlers {
  readonly onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
}

/**
 * For one element that two things can be dragged from. Each knows its own
 * pointer and lets the other's go by.
 */
export const bothHandlers = (a: HeldHandlers, b: HeldHandlers): HeldHandlers => ({
  onPointerMove: (event) => {
    a.onPointerMove(event);
    b.onPointerMove(event);
  },
  onPointerUp: (event) => {
    a.onPointerUp(event);
    b.onPointerUp(event);
  },
  onPointerCancel: (event) => {
    a.onPointerCancel(event);
    b.onPointerCancel(event);
  },
});
