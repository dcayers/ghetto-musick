import {
  useEffect,
  useLayoutEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
} from "react";

import type { Hand, Holdable } from "./hand.js";
import { currentPlatform, isApplePlatform } from "../../lib/shortcuts.js";

/**
 * How something came to be let go of: by the pointer that had it, or by
 * anything else, which puts it back. `gone` is the second as well: what was
 * held has been drawn again, or is not there any more.
 */
export type HoldEnd = "kept" | "put-back" | "gone";

/** Said when it is still in the set, for whoever is left with nothing in hand. */
export const SET_CHANGED =
  "The set changed while its edge was held, so nothing was saved. Drag it again.";

/** The same for effects, which are held by the whole of them as well. */
export const EFFECTS_CHANGED =
  "The set changed while this was held, so nothing was saved. Drag it again.";

/**
 * Whether a press takes hold of what is under it. On a Mac, one with Control
 * is a right-click: the browser says so after it, and a menu opens.
 */
export function takesHold(
  { button, ctrlKey }: { readonly button: number; readonly ctrlKey: boolean },
  platform = currentPlatform(),
): boolean {
  return button === 0 && !(ctrlKey && isApplePlatform(platform));
}

/**
 * Something on the timeline that is dragged by a handle of its own: the edge
 * of a clip or of a mix, or the cursor along the ruler.
 *
 * One pointer has it until that pointer lets go, and nothing else on the
 * timeline can be taken hold of meanwhile (`hand.ts`). While something is held a
 * good deal of the timeline waits for it, so it is never left held by nobody:
 * Escape puts it back, and so does whatever else takes it out of the hand. The
 * set can change in mid-drag, by the server's answer or by undo, and take the
 * handle with it; and the browser can keep the button's release to itself, for
 * a menu of its own.
 */
export function useHold({
  hand,
  what,
  isHeld,
  isGone = false,
  onMove,
  onEnd,
}: {
  /** The timeline's one hand, which every handle on it shares. */
  hand: Hand;
  what: Holdable;
  isHeld: boolean;
  /** True when the handle is there still and is not that thing's any more. */
  isGone?: boolean;
  onMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onEnd: (how: HoldEnd) => void;
}) {
  const hold = useRef<{ readonly pointerId: number; readonly handle: Element } | null>(null);
  function end(how: HoldEnd): void {
    hold.current = null;
    hand.letGo(hold);
    onEnd(how);
  }
  const latest = useRef(end);
  latest.current = end;

  useEffect(() => {
    if (!isHeld) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      latest.current("put-back");
    };
    // Heard at the window: with the handle gone it is said to the document,
    // which is outside of what React listens to.
    const onLost = (event: PointerEvent) => {
      if (event.pointerId === hold.current?.pointerId) latest.current("put-back");
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    window.addEventListener("lostpointercapture", onLost, { capture: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
      window.removeEventListener("lostpointercapture", onLost, { capture: true });
    };
  }, [isHeld]);

  // The browser says it has lost the pointer at the pointer's next move, and
  // it may not move again. A handle that has gone went in a render.
  useLayoutEffect(() => {
    if (isHeld && (isGone || hold.current?.handle.isConnected === false)) latest.current("gone");
  });

  // Leaving the view with something in hand leaves it as it was.
  useEffect(
    () => () => {
      if (hold.current !== null) latest.current("put-back");
    },
    [],
  );

  const isIts = (event: ReactPointerEvent<HTMLElement>): boolean =>
    event.pointerId === hold.current?.pointerId;

  return {
    /** For a press on the handle. False when it takes hold of nothing. */
    take: (event: ReactPointerEvent<HTMLElement>): boolean => {
      if (!takesHold(event) || !hand.take(hold, what)) return false;
      event.currentTarget.setPointerCapture(event.pointerId);
      hold.current = { pointerId: event.pointerId, handle: event.currentTarget };
      return true;
    },
    /** For the handle, which keeps the pointer for as long as it is held. */
    handlers: {
      onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
        if (!isIts(event)) return;
        // No button is down: it was let go of where this could not hear it.
        if (event.buttons === 0) end("put-back");
        else onMove(event);
      },
      onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
        if (isIts(event)) end("kept");
      },
      onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => {
        if (isIts(event)) end("put-back");
      },
    },
  };
}
