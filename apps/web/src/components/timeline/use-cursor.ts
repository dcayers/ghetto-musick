import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

import { useEdgeScroll } from "./use-edge-scroll.js";
import { cursorWaitsFor, type Hand } from "./hand.js";
import { useHold } from "./use-hold.js";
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
import {
  resumeFollowing,
  snapNow,
  snapStepLine,
  useTimelineEditor,
} from "../../state/timeline-editor.js";

/** Marks what the cursor's keys work on: the ruler, and the ground behind the clips. */
export const CURSOR_KEYS = { "data-cursor-keys": "" } as const;

const KEYS = [
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  PREVIOUS_CUE_KEY,
  NEXT_CUE_KEY,
] as const;
type CursorKey = (typeof KEYS)[number];
const isCursorKey = (key: string): key is CursorKey => (KEYS as readonly string[]).includes(key);

/**
 * Whether a key is the cursor's, with the focus where it is.
 *
 * The cues' two are wherever it is, as the zoom keys are, but not from under a
 * menu. By what they type and not where they are: the stop is Shift's on some
 * layouts. Home and End are from anywhere in the editor, where nothing else
 * has them but the rows of chips, which go to their own ends. The arrow keys
 * are what a clip, a mix or an effect with the focus is moved by, so for those
 * it has to be on the ruler or the ground.
 *
 * The page itself has the focus when nothing on it was given it, as after a
 * press of one of the buttons above.
 */
function isForCursor(key: CursorKey, isShifted: boolean, target: EventTarget | null): boolean {
  if (key === PREVIOUS_CUE_KEY || key === NEXT_CUE_KEY) {
    return !isTypingTarget(target) && !isTypingTarget(document.activeElement);
  }
  if (isShifted) return false;
  if (target === document.body) return true;
  if (!(target instanceof HTMLElement)) return false;
  // The loop's handles move by the same keys, and so does the overview's frame.
  if (target.dataset["loopHandle"] !== undefined || target.dataset["overview"] !== undefined) {
    return false;
  }
  if (key !== "Home" && key !== "End") return target.dataset["cursorKeys"] !== undefined;
  return (
    target.closest("[data-timeline-editor]") !== null &&
    target.closest('[role="toolbar"]') === null &&
    !isTypingTarget(target)
  );
}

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
  hand,
  clips,
  totalSeconds,
  scale,
  rulerRef,
  scrollerRef,
  gutter,
  isEnabled,
}: {
  hand: Hand;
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
  const pointer = useRef({ x: 0, alt: false });

  function follow(): void {
    const ruler = rulerRef.current;
    if (ruler === null) return;
    const { x, alt } = pointer.current;
    const snap = snapNow(alt);
    const seconds = (x - ruler.getBoundingClientRect().left) / scale.pxPerSecond;
    const caught = snap === "free"
      ? null
      : cueNear(stops, seconds, (clip) =>
          snapReach(
            scale.pxPerSecond,
            beatsOf(clip),
            clip.inSeconds + seconds - clip.startSeconds,
          ),
        );
    if (caught === null) scrubTo(placeCursor(seconds, clips, totalSeconds, snap));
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

  useEdgeScroll({ isHeld, pointer, scrollerRef, gutter, onScrolled: follow });

  const read = (event: ReactPointerEvent<HTMLElement>) => {
    pointer.current = { x: event.clientX, alt: event.altKey };
  };
  const hold = useHold({
    hand,
    what: "cursor",
    isHeld,
    onMove: (event) => {
      read(event);
      follow();
    },
    onEnd: (how) => letGo(how === "kept"),
  });
  /** For the ruler, which keeps the pointer for as long as it is held. */
  const handlers = {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      if (!isEnabled || !hold.take(event)) return;
      stopKeys();
      read(event);
      setIsHeld(true);
      follow();
    },
    ...hold.handlers,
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

  function press(key: CursorKey): void {
    const waitsFor = cursorWaitsFor(hand.holding());
    if (waitsFor !== null) say(waitsFor, KEY_REST_MS);
    else if (key === NEXT_CUE_KEY) jumpByKey(1);
    else if (key === PREVIOUS_CUE_KEY) jumpByKey(-1);
    else if (key === "Home") moveTo(0);
    else if (key === "End") moveTo(totalSeconds);
    else {
      const direction = key === "ArrowRight" ? 1 : -1;
      moveTo(stepCursor(keyedFrom(), direction, clips, totalSeconds, snapStepLine()));
    }
  }

  /** To the next hot cue in the set, or the one before, whichever song it is in. */
  function jumpByKey(direction: -1 | 1): void {
    const { status, audition } = usePlayback.getState();
    const isRunning =
      status === "playing" &&
      audition === null &&
      useTimelineEditor.getState().scrubSeconds === null;
    const stop = nextCue(stops, keyedFrom(), direction, isRunning);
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
    if (status !== "playing") {
      say(cursorSentence(to, clips), KEY_REST_MS);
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
      say(cursorSentence(to, clips), KEY_REST_MS - SEEK_REST_MS);
    }, SEEK_REST_MS);
  }

  // Stop goes back to where Play started. A key that has not come to rest by
  // then was about the playing that has ended, and moves nothing after it.
  useEffect(
    () =>
      usePlayback.subscribe(({ status }, previous) => {
        if (status !== "stopped" || previous.status === "stopped") return;
        if (resting.current === undefined) return;
        stopKeys();
        useTimelineEditor.getState().scrubTo(null);
      }),
    [],
  );

  const latestPress = useRef(press);
  latestPress.current = press;
  useEffect(() => {
    if (!isEnabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const { key, target } = event;
      if (!isCursorKey(key) || !isForCursor(key, event.shiftKey, target)) return;
      // Behind another tab, or under the booth.
      if (scrollerRef.current?.closest("[inert]") !== null) return;
      // The browser would scroll the timeline instead.
      event.preventDefault();
      latestPress.current(key);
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
