import { create } from "zustand";

import type { FollowState } from "../lib/timeline-follow.js";
import type { LoopRegion } from "../lib/playback/loop.js";
import { resolvedSetItems, setClock } from "../lib/set-clock.js";
import type { GridLine, Snap } from "../lib/song-grid.js";
import { lostMarkText, type LoopEdge } from "../lib/timeline-loop.js";
import type { CopiedEffect } from "../lib/timeline-group.js";
import {
  DEFAULT_SNAP,
  isSnapMode,
  snapChosen,
  snapFor,
  snapToggled,
  stepLineFor,
  type SnapMode,
  type SnapSetting,
} from "../lib/timeline-snap.js";
import { useWorkspace } from "./workspace.js";

/**
 * How the timeline editor is being looked at, as opposed to what is in it.
 *
 * Its own store rather than a slice of the workspace's: none of this is part
 * of the plan or an undo step, and it changes many times a second under a
 * wheel, which nothing that draws the graph should re-render for. It outlives
 * the view, so a DJ who goes to the graph and back returns to the stretch they
 * left. It is not kept across a reload, but for what things snap to, which is
 * how a DJ works and not where they were.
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
  /** What drags, trims and the arrow keys go by. Kept in the browser. */
  snap: SnapSetting;
  setSnap: (mode: SnapMode) => void;
  /** Off, or back on to what it was. Answers with what it is now. */
  toggleSnap: () => SnapMode;
  /** The loop as it would be if it were let go of now, or null when it is not in hand. */
  loopDraft: LoopDraft | null;
  drawLoop: (draft: LoopDraft | null) => void;
  /** The one end of a loop that has been marked, until the other one is. */
  loopMark: LoopMark | null;
  markLoop: (mark: LoopMark | null) => void;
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

/** A loop in hand. */
export interface LoopDraft extends LoopRegion {
  readonly edge: LoopEdge;
  /** What that end has been caught by: "at cue 2". */
  readonly snap: string | null;
  /** It could not be looped as it is. */
  readonly isRefused: boolean;
}

export interface LoopMark {
  /** The set it is in, which is not the next one that is opened. */
  readonly setId: string | null;
  readonly edge: LoopEdge;
  readonly seconds: number;
}

const SNAP_KEY = "flowgraph.timeline.snap.v1";

/** What was kept, as far as it is anything this app writes. */
function readSnap(): SnapSetting {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(SNAP_KEY);
    const kept = (raw === null ? {} : JSON.parse(raw)) as Partial<SnapSetting> | null;
    const last = kept?.last === "bars" ? "bars" : DEFAULT_SNAP.last;
    return isSnapMode(kept?.mode) ? snapChosen({ mode: "off", last }, kept.mode) : DEFAULT_SNAP;
  } catch {
    return DEFAULT_SNAP;
  }
}

function keepSnap(snap: SnapSetting): SnapSetting {
  try {
    localStorage.setItem(SNAP_KEY, JSON.stringify(snap));
  } catch {
    // Not being able to keep it is not a reason not to do it.
  }
  return snap;
}

export const useTimelineEditor = create<TimelineEditorState>((set, get) => ({
  zooms: {},
  setZoom: (key, zoom) => set(({ zooms }) => ({ zooms: { ...zooms, [key]: zoom } })),
  scrubSeconds: null,
  scrubSnap: null,
  scrubTo: (scrubSeconds, scrubSnap = null) => set({ scrubSeconds, scrubSnap }),
  snap: readSnap(),
  setSnap: (mode) => set(({ snap }) => ({ snap: keepSnap(snapChosen(snap, mode)) })),
  toggleSnap: () => {
    const snap = keepSnap(snapToggled(get().snap));
    set({ snap });
    return snap.mode;
  },
  loopDraft: null,
  drawLoop: (loopDraft) => set({ loopDraft }),
  loopMark: null,
  markLoop: (loopMark) => set({ loopMark }),
  follow: "on",
  setFollow: (follow) => set({ follow }),
  copied: [],
  setCopied: (copied) => set({ copied }),
}));

/** What something in hand snaps to just now. Alt turns the setting round while it is held. */
export const snapNow = (isAltHeld = false): Snap =>
  snapFor(useTimelineEditor.getState().snap, isAltHeld);

/** What a press of an arrow key goes by just now. */
export const snapStepLine = (): GridLine => stepLineFor(useTimelineEditor.getState().snap);

/** Takes up following again where a scroll had ended it. Off stays off. */
export function resumeFollowing(): void {
  const { follow, setFollow } = useTimelineEditor.getState();
  if (follow === "away") setFollow("on");
}

/* ------------------------------------------------------- half of a loop -- */

type Songs = Pick<ReturnType<typeof useWorkspace.getState>, "set" | "tracks" | "transitions">;

/** Two times closer than this are the same one: they are kept to the millisecond. */
const SAME = 0.0015;

/** What plays at a moment of the set: each song, and where it has got to in itself. */
function musicAt({ set, tracks, transitions }: Songs, seconds: number) {
  const songs = resolvedSetItems(set, tracks);
  return setClock(set, tracks, transitions).slots.flatMap((slot, index) => {
    const into = seconds - slot.startSeconds;
    return into < -SAME || into > slot.durationSeconds + SAME
      ? []
      : [{ trackId: songs[index]!.track.id, seconds: slot.inSeconds + into }];
  });
}

/*
 * One end of a loop, marked and waiting for the other, is a time on the set's
 * clock. An edit that puts other music there would have the loop start in a
 * place the DJ never marked, so the mark goes, and that is said. One that
 * leaves the music where it was leaves the mark.
 */
useWorkspace.subscribe((state, previous) => {
  const { loopMark, markLoop } = useTimelineEditor.getState();
  if (loopMark === null) return;
  const isUntouched =
    state.set === previous.set &&
    state.tracks === previous.tracks &&
    state.transitions === previous.transitions;
  // A mark is only shown in its own set, and is there again with it.
  if (isUntouched || state.setId !== previous.setId || state.setId !== loopMark.setId) return;
  const now = musicAt(state, loopMark.seconds);
  const isStill = musicAt(previous, loopMark.seconds).some((was) =>
    now.some(
      (is) => is.trackId === was.trackId && Math.abs(is.seconds - was.seconds) <= SAME,
    ),
  );
  if (isStill) return;
  markLoop(null);
  state.announce(lostMarkText(loopMark.edge));
});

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
