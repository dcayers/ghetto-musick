import { create } from "zustand";

import type { FollowState } from "../lib/timeline-follow.js";
import type { CopiedEffect } from "../lib/timeline-group.js";
import { useWorkspace } from "./workspace.js";

/**
 * How the timeline editor is being looked at, as opposed to what is in it.
 *
 * Its own store rather than a slice of the workspace's: none of this is part
 * of the plan or an undo step, and it changes many times a second under a
 * wheel, which nothing that draws the graph should re-render for. It outlives
 * the view, so a DJ who goes to the graph and back returns to the stretch they
 * left. It is not kept across a reload.
 */
export interface TimelineEditorState {
  /**
   * Pixels per second, for each thing that has been shown: by set, and by
   * pair for two songs on their own. What suits one says nothing about the
   * next. Null, or missing, fits the whole of it in the window.
   */
  zooms: Readonly<Record<string, number | null>>;
  setZoom: (key: string, zoom: number | null) => void;
  /**
   * Where the cursor is being dragged to, or null when it is not in hand. The
   * transport is told once, when it is let go: restarting two songs at every
   * pixel of a drag is not what was asked for.
   */
  scrubSeconds: number | null;
  /** What it has been caught by there: "at cue 2". Null on a beat, or nothing. */
  scrubSnap: string | null;
  scrubTo: (seconds: number | null, snap?: string | null) => void;
  /** Whether the view goes along with the playhead. */
  follow: FollowState;
  setFollow: (follow: FollowState) => void;
  /**
   * The effects that were copied or cut last. The app's own, and not the
   * computer's clipboard: they are of no use anywhere else. Kept from one set
   * to another, and not across a reload.
   */
  copied: readonly CopiedEffect[];
  setCopied: (copied: readonly CopiedEffect[]) => void;
}

export const useTimelineEditor = create<TimelineEditorState>((set) => ({
  zooms: {},
  setZoom: (key, zoom) => set(({ zooms }) => ({ zooms: { ...zooms, [key]: zoom } })),
  scrubSeconds: null,
  scrubSnap: null,
  scrubTo: (scrubSeconds, scrubSnap = null) => set({ scrubSeconds, scrubSnap }),
  follow: "on",
  setFollow: (follow) => set({ follow }),
  copied: [],
  setCopied: (copied) => set({ copied }),
}));

/** Takes up following again where a scroll had ended it. Off stays off. */
export function resumeFollowing(): void {
  const { follow, setFollow } = useTimelineEditor.getState();
  if (follow === "away") setFollow("on");
}

/* ------------------------------------------------------------ the place -- */

/** What was on screen. */
export interface TimelinePlace {
  /**
   * How far along it was scrolled, in seconds at the zoom of the time. Not in
   * pixels: one that fits its window is drawn at another scale in another one.
   */
  readonly leftSeconds: number;
  readonly top: number;
}

/*
 * Outside the store, because nothing is drawn from it. It is written at every
 * step of a scroll and read once, as the timeline opens.
 */
const places = new Map<string, TimelinePlace>();

export const placeOf = (key: string): TimelinePlace | undefined => places.get(key);
export const keepPlace = (key: string, place: TimelinePlace): void => {
  places.set(key, place);
};

/**
 * The selected transition, once the timeline has shown it, and until another
 * is selected. Coming back to one it has shown already is coming back, and
 * not being taken somewhere.
 */
let shownTransitionId: string | null = null;

export const hasShown = (transitionId: string): boolean => shownTransitionId === transitionId;
export const markShown = (transitionId: string | null): void => {
  shownTransitionId = transitionId;
};

useWorkspace.subscribe((state, previous) => {
  if (state.selectedTransitionId !== previous.selectedTransitionId) shownTransitionId = null;
});
