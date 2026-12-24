import { create } from "zustand";

/**
 * How the timeline editor is being looked at, as opposed to what is in it.
 *
 * Its own store rather than a slice of the workspace's: zoom is not part of
 * the plan, is not an undo step, and changes many times a second under a
 * wheel, which nothing that draws the graph should re-render for. It outlives
 * the view, so a DJ who goes to the graph and back returns to the zoom they
 * left. It is not kept across a reload.
 */
export interface TimelineEditorState {
  /** Pixels per second, or null to fit the whole set in the window. */
  zoom: number | null;
  setZoom: (zoom: number | null) => void;
}

export const useTimelineEditor = create<TimelineEditorState>((set) => ({
  zoom: null,
  setZoom: (zoom) => set({ zoom }),
}));
