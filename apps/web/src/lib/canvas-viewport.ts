import type { VisibleArea } from "./placement-layout.js";

/**
 * What the library needs to know about the canvas's viewport.
 *
 * React Flow's viewport lives inside the canvas's own provider, which the
 * library panel sits outside of. Rather than hoisting the provider over the
 * whole workspace, the mounted canvas registers these two answers here and the
 * library asks for them when it places a selection. When no canvas is mounted
 * — a compact layout showing only the library — the answers are absent and
 * the caller falls back to placing beside what is already there.
 */
export interface CanvasViewport {
  /**
   * What is on screen and not under the canvas's chrome, in flow
   * coordinates; null while the canvas has no size.
   */
  visibleArea(): VisibleArea | null;
  /** Brings these tracks' nodes into view, clear of the chrome, if any is not. */
  reveal(trackIds: readonly string[]): void;
}

let mounted: CanvasViewport | null = null;

/** Called by the canvas on mount. Returns the matching unregister. */
export function registerCanvasViewport(viewport: CanvasViewport): () => void {
  mounted = viewport;
  return () => {
    if (mounted === viewport) mounted = null;
  };
}

export function canvasViewport(): CanvasViewport | null {
  return mounted;
}
