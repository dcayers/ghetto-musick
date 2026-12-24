import { useRef, type ReactNode } from "react";

/**
 * What is in it, or while `isKept` what was in it when that began.
 *
 * React goes no further into something that is the very same element as last
 * time, so whatever is kept costs nothing to draw again. It is for what nobody
 * can see: a pinch draws the lanes at another scale at every frame, and forty
 * songs with all that is on them take several frames to work out.
 */
export function AsItWas({ isKept, children }: { isKept: boolean; children: ReactNode }) {
  const last = useRef<ReactNode>(null);
  if (!isKept || last.current === null) last.current = children;
  return last.current;
}
