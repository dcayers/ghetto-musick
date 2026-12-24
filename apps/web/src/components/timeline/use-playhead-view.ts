import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

import {
  followPlayhead,
  isInSight,
  isScrolledAway,
  pageToShow,
  type TimelineWindow,
} from "../../lib/timeline-follow.js";
import { usePlayback, type PlaybackState } from "../../state/playback.js";
import {
  keepPlace,
  placeOf,
  resumeFollowing,
  useTimelineEditor,
} from "../../state/timeline-editor.js";

/** Whether the set's own clock is running: the playhead is somewhere here, and moving. */
const isRunning = ({ status, audition }: PlaybackState): boolean =>
  status === "playing" && (audition === null || audition.inSet);

/**
 * What stretch of the timeline is on screen: the one it was left at, and then
 * the one the playhead is in.
 *
 * The transport is listened to outside React. It ticks twenty times a second,
 * and all but one tick in a few hundred change nothing about the view.
 */
export function usePlayheadView({
  viewKey,
  scrollerRef,
  width,
  gutter,
  toContentX,
  pxPerSecond,
  isEnabled,
  isHolding,
}: {
  /** What is being shown, which has its own place: a set, or a pair. */
  viewKey: string;
  scrollerRef: RefObject<HTMLElement | null>;
  /** The scroller's width, or zero until it has been measured. */
  width: number;
  gutter: number;
  /** Where a moment is, from the start of what scrolls. */
  toContentX: (seconds: number) => number;
  pxPerSecond: number;
  /** False for a lone pair, whose clock is not the set's. */
  isEnabled: boolean;
  /** True while anything is being dragged. */
  isHolding: boolean;
}) {
  const view = (scroller: HTMLElement): TimelineWindow => ({
    scrollLeft: scroller.scrollLeft,
    width,
    gutter,
  });

  /* ------------------------------------------------------------- follow -- */

  function follow(state: PlaybackState): void {
    const scroller = scrollerRef.current;
    const { follow: following, setFollow, scrubSeconds } = useTimelineEditor.getState();
    if (scroller === null || width === 0 || scrubSeconds !== null) return;
    const move = followPlayhead(
      toContentX(state.positionSeconds),
      view(scroller),
      following,
      isHolding,
    );
    if (move.kind === "page") scroller.scrollLeft = move.scrollLeft;
    else if (move.kind === "lapse") setFollow("away");
  }

  function onTransport(state: PlaybackState, previous: PlaybackState): void {
    if (isRunning(state)) {
      const isStarted =
        !isRunning(previous) || state.audition?.transitionId !== previous.audition?.transitionId;
      // Pressing Play is asking to be shown it.
      if (isStarted) resumeFollowing();
      follow(state);
      return;
    }
    if (isCarrying.current) return;
    // Moved while it stands still: by a key, or on the strip. Stop bringing it
    // back is not that, and the DJ is left looking at what they stopped on.
    const isMoved =
      state.cursorSeconds !== previous.cursorSeconds &&
      state.status === previous.status &&
      state.audition === null &&
      previous.audition === null &&
      state.plan === previous.plan;
    if (isMoved) show(state.cursorSeconds);
  }

  /**
   * Moves the cursor's time without going to it: for an edit that takes the
   * cursor along with its music, while the DJ looks at what they are editing.
   */
  const isCarrying = useRef(false);
  function carry(move: () => void): void {
    isCarrying.current = true;
    try {
      move();
    } finally {
      isCarrying.current = false;
    }
  }

  /** Brings a moment into sight, if it is out of it. */
  function show(seconds: number): void {
    const scroller = scrollerRef.current;
    if (scroller === null || width === 0 || isHolding) return;
    const to = pageToShow(toContentX(seconds), view(scroller));
    if (to !== null) scroller.scrollLeft = to;
  }

  const latest = useRef({ onTransport, follow });
  latest.current = { onTransport, follow };
  useEffect(() => {
    if (!isEnabled) return;
    return usePlayback.subscribe((state, previous) => latest.current.onTransport(state, previous));
  }, [isEnabled]);

  /** Follows from here on, or stops. Turned on, it goes to the playhead at once. */
  function toggleFollow(): void {
    const { follow: following, setFollow } = useTimelineEditor.getState();
    if (following === "on") {
      setFollow("off");
      return;
    }
    setFollow("on");
    const state = usePlayback.getState();
    if (isRunning(state)) follow(state);
    else show(state.cursorSeconds);
  }

  /* -------------------------------------------------------------- place -- */

  const shown = useRef<string | null>(null);
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null || width === 0 || shown.current === viewKey) return;
    shown.current = viewKey;
    const place = placeOf(viewKey);
    scroller.scrollLeft = (place?.leftSeconds ?? 0) * pxPerSecond;
    scroller.scrollTop = place?.top ?? 0;
    const state = usePlayback.getState();
    if (isEnabled && isRunning(state)) latest.current.follow(state);
  });

  /**
   * The view is somewhere else: by a scroll, or by a jump the DJ asked for, which
   * takes it from the playhead just as their own scroll does. Whatever makes
   * such a jump says so at once. The browser's own word comes with the next
   * frame, after a tick of the transport may have gone back to the playhead, and
   * not at all where another scale has left the scroll position as it was.
   */
  function onScroll(): void {
    const scroller = scrollerRef.current;
    if (scroller === null || shown.current !== viewKey) return;
    keepPlace(viewKey, {
      leftSeconds: scroller.scrollLeft / pxPerSecond,
      top: scroller.scrollTop,
    });
    const state = usePlayback.getState();
    if (!isEnabled || !isRunning(state)) return;
    const { follow: following, setFollow, scrubSeconds } = useTimelineEditor.getState();
    if (scrubSeconds !== null) return;
    if (isScrolledAway(toContentX(state.positionSeconds), view(scroller), following)) {
      setFollow("away");
    }
  }

  return { toggleFollow, onScroll, carry };
}

/**
 * The moment to zoom about when nothing is selected: the playhead while it is
 * being followed, or a cursor that has been put somewhere, if it is in sight.
 */
export function cursorToZoomAbout(x: (seconds: number) => number, view: TimelineWindow): number | null {
  const state = usePlayback.getState();
  const isFollowed = isRunning(state) && useTimelineEditor.getState().follow === "on";
  const isPlaced = !isRunning(state) && state.cursorSeconds > 0;
  if (!isFollowed && !isPlaced) return null;
  const seconds = isFollowed ? state.positionSeconds : state.cursorSeconds;
  return isInSight(x(seconds), view) ? seconds : null;
}

