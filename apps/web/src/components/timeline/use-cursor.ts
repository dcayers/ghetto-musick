import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

import { useEdgeScroll } from "./use-edge-scroll.js";
import { KEY_REST_MS, useSay } from "./use-say.js";
import { isTypingTarget } from "../canvas-tools.js";
import { NEXT_CUE_KEY, PREVIOUS_CUE_KEY } from "../../lib/shortcuts.js";
import { beatsOf } from "../../lib/song-grid.js";
import {
  cueNear,
  cueStops,
  cursorSentence,
  nextCue,
  placeCursor,
  stepCursor,
  type CursorClip,
} from "../../lib/timeline-cursor.js";
import type { TimeScale } from "../../lib/timeline-lanes.js";
import { atCueText, snapReach } from "../../lib/timeline-snap.js";
import { usePlayback } from "../../state/playback.js";
import { resumeFollowing, useTimelineEditor } from "../../state/timeline-editor.js";

/** Marks what the cursor's keys work on: the ruler, and the ground behind the clips. */
export const CURSOR_KEYS = { "data-cursor-keys": "" } as const;

/** How long the keys rest before a set that is playing is moved. */
const SEEK_REST_MS = 200;

/**
 * Moving the cursor on the timeline: a press or a drag along the ruler, the
 * arrow keys, Home and End, and a press or a key that takes it to a hot cue.
 *
 * Where it is belongs to the transport. While it is in hand it is drawn where
 * it is held (`scrubSeconds`), and the transport is told as it is let go.
 */
export function useCursor({
  clips,
  totalSeconds,
  scale,
  rulerRef,
  scrollerRef,
  gutter,
  isEnabled,
}: {
  clips: readonly CursorClip[];
  totalSeconds: number;
  scale: TimeScale;
  rulerRef: RefObject<HTMLElement | null>;
  scrollerRef: RefObject<HTMLElement | null>;
  gutter: number;
  /** False for a lone pair, whose clock is not the set's. */
  isEnabled: boolean;
}) {
  const say = useSay();
  const scrubTo = useTimelineEditor((state) => state.scrubTo);
  const stops = useMemo(() => cueStops(clips), [clips]);

  /* ------------------------------------------------------------ pointer -- */

  const [isHeld, setIsHeld] = useState(false);
  const pointer = useRef({ x: 0, isFree: false });

  function follow(): void {
    const ruler = rulerRef.current;
    if (ruler === null) return;
    const { x, isFree } = pointer.current;
    const seconds = (x - ruler.getBoundingClientRect().left) / scale.pxPerSecond;
    const caught = isFree
      ? null
      : cueNear(stops, seconds, (clip) =>
          snapReach(
            scale.pxPerSecond,
            beatsOf(clip),
            clip.inSeconds + seconds - clip.startSeconds,
          ),
        );
    if (caught === null) scrubTo(placeCursor(seconds, clips, totalSeconds, isFree));
    else scrubTo(caught.seconds, atCueText(caught.cues[0]!));
  }

  /** Puts it down somewhere that was pressed, as letting go of it on the ruler does. */
  function putAt(seconds: number): void {
    if (!isEnabled) return;
    stopKeys();
    usePlayback.getState().seek(seconds);
    resumeFollowing();
    say(cursorSentence(seconds, clips));
  }

  function letGo(isKept: boolean): void {
    const { scrubSeconds } = useTimelineEditor.getState();
    setIsHeld(false);
    scrubTo(null);
    if (!isKept || scrubSeconds === null) return;
    usePlayback.getState().seek(scrubSeconds);
    // It is here, where the DJ is looking, because they put it here.
    resumeFollowing();
  }

  const latest = useRef({ follow, letGo });
  latest.current = { follow, letGo };

  useEdgeScroll({
    isHeld,
    pointer,
    scrollerRef,
    gutter,
    onScrolled: () => latest.current.follow(),
  });

  useEffect(() => {
    if (!isHeld) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      latest.current.letGo(false);
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [isHeld]);

  const read = (event: ReactPointerEvent<HTMLElement>) => {
    pointer.current = { x: event.clientX, isFree: event.altKey };
  };
  /** For the ruler, which keeps the pointer for as long as it is held. */
  const handlers = {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0 || !isEnabled) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      stopKeys();
      read(event);
      setIsHeld(true);
      follow();
    },
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
      if (!isHeld) return;
      read(event);
      follow();
    },
    onPointerUp: () => {
      if (isHeld) letGo(true);
    },
    onPointerCancel: () => {
      if (isHeld) letGo(false);
    },
  };

  /* --------------------------------------------------------------- keys -- */

  const resting = useRef<number | undefined>(undefined);
  function stopKeys(): void {
    window.clearTimeout(resting.current);
    resting.current = undefined;
  }

  /** Where the keys move it from: where it is drawn. */
  function keyedFrom(): number {
    const { audition, positionSeconds, cursorSeconds } = usePlayback.getState();
    const { scrubSeconds } = useTimelineEditor.getState();
    return scrubSeconds ?? (audition === null ? positionSeconds : cursorSeconds);
  }

  function moveByKey(key: string): boolean {
    const from = keyedFrom();
    const to =
      key === "ArrowLeft"
        ? stepCursor(from, -1, clips, totalSeconds)
        : key === "ArrowRight"
          ? stepCursor(from, 1, clips, totalSeconds)
          : key === "Home"
            ? 0
            : key === "End"
              ? totalSeconds
              : null;
    if (to === null) return false;
    moveTo(to);
    return true;
  }

  /** To the next hot cue in the set, or the one before, whichever song it is in. */
  function jumpByKey(direction: -1 | 1): void {
    const stop = nextCue(stops, keyedFrom(), direction);
    if (stop !== null) {
      moveTo(stop.seconds);
      return;
    }
    say(
      stops.length === 0
        ? "No song in this set has a hot cue to go to."
        : `No hot cue ${direction === 1 ? "after" : "before"} the cursor.`,
      KEY_REST_MS,
    );
  }

  function moveTo(to: number): void {
    const { status, seek } = usePlayback.getState();
    stopKeys();
    say(cursorSentence(to, clips), KEY_REST_MS);
    if (status !== "playing") {
      seek(to);
      return;
    }
    // Held down, a key repeats thirty times a second, and each seek starts two
    // songs again. The line goes along with the key; the music waits for it.
    scrubTo(to);
    resting.current = window.setTimeout(() => {
      stopKeys();
      scrubTo(null);
      usePlayback.getState().seek(to);
    }, SEEK_REST_MS);
  }

  const keys = useRef({ moveByKey, jumpByKey });
  keys.current = { moveByKey, jumpByKey };
  useEffect(() => {
    if (!isEnabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const { target } = event;
      // Wherever focus is, as the zoom keys are, but not from under a menu. By
      // what it types and not where it is: the stop is Shift's on some layouts.
      const jump = event.key === NEXT_CUE_KEY ? 1 : event.key === PREVIOUS_CUE_KEY ? -1 : null;
      if (jump !== null) {
        if (isTypingTarget(target) || isTypingTarget(document.activeElement)) return;
        if (scrollerRef.current?.closest("[inert]") !== null) return;
        event.preventDefault();
        keys.current.jumpByKey(jump);
        return;
      }
      if (event.shiftKey) return;
      // The page itself has the keys when nothing on it was given them, as
      // after a press of one of the buttons above.
      const isOurs =
        target === document.body ||
        (target instanceof HTMLElement && target.dataset["cursorKeys"] !== undefined);
      // Behind another tab, or under the booth.
      if (!isOurs || scrollerRef.current?.closest("[inert]") !== null) return;
      // The browser would scroll the timeline instead.
      if (keys.current.moveByKey(event.key)) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [isEnabled, scrollerRef]);

  // Leaving the view with the cursor in hand puts it down where it was.
  useEffect(
    () => () => {
      window.clearTimeout(resting.current);
      useTimelineEditor.getState().scrubTo(null);
    },
    [],
  );

  return { isHeld, handlers, putAt };
}
