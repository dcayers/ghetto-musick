import { create } from "zustand";

/**
 * Dragging a technique from the legend onto an edge.
 *
 * The browser's own drag and drop, the gesture that already carries a track
 * from the library to the canvas. React Flow drives its nodes and its pan from
 * pointer events and never sees these, so the two cannot compete for a drag.
 *
 * What is under the cursor lives here rather than in the canvas's state: the
 * canvas re-projects every edge when it renders, and a drag crossing the graph
 * changes this many times. An edge subscribes to its own answer, so only the
 * one entered and the one left are drawn again.
 */

/** The payload is a technique id. */
export const TECHNIQUE_MIME = "application/flowgraph-technique";

interface TechniqueDrag {
  /** Held here too: a browser hides a drag's payload until it is dropped. */
  readonly technique: string | null;
  /** The transition the drag is over. */
  readonly overId: string | null;
}

const IDLE: TechniqueDrag = { technique: null, overId: null };

const useTechniqueDrag = create<TechniqueDrag>()(() => IDLE);

export function startTechniqueDrag(technique: string): void {
  useTechniqueDrag.setState({ technique, overId: null });
}

/** Names the transition the drag is over, or null for none. */
export function hoverTechniqueDrag(transitionId: string | null): void {
  if (useTechniqueDrag.getState().overId === transitionId) return;
  useTechniqueDrag.setState({ overId: transitionId });
}

/** Ends the drag, dropped or not. */
export function endTechniqueDrag(): void {
  useTechniqueDrag.setState(IDLE);
}

/** The technique a drop would give this transition right now, or null. */
export function useTechniqueOver(transitionId: string | null): string | null {
  return useTechniqueDrag((state) =>
    transitionId !== null && state.overId === transitionId ? state.technique : null,
  );
}
