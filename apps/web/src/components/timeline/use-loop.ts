import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

import { editWaitsFor, type Hand } from "./hand.js";
import { useEdgeScroll } from "./use-edge-scroll.js";
import { isInEditor, useEditorKeys } from "./use-effect-keys.js";
import { useHold } from "./use-hold.js";
import { KEY_REST_MS, useSay } from "./use-say.js";
import { loopRefusal, type LoopRegion } from "../../lib/playback/loop.js";
import { LOOP_END_KEY, LOOP_KEY, LOOP_START_KEY } from "../../lib/shortcuts.js";
import { placeCursor, stepCursor, type CursorClip } from "../../lib/timeline-cursor.js";
import type { TimeScale } from "../../lib/timeline-lanes.js";
import {
  loopMarkText,
  loopStops,
  loopWords,
  placeLoopEdge,
  withEdge,
  type LoopEdge,
} from "../../lib/timeline-loop.js";
import { toggleLoop, usePlayback } from "../../state/playback.js";
import { snapNow, snapStepLine, useTimelineEditor } from "../../state/timeline-editor.js";
import { useWorkspace } from "../../state/workspace.js";

/** A press that has moved less than this is a press, not a drag. */
const DRAG_THRESHOLD_PX = 3;

type Grabbed =
  /** Along the bare ruler: from here to wherever it is let go. */
  | { readonly fromSeconds: number }
  /** One end of the loop there is. `offsetSeconds` is how far off it the press was. */
  | { readonly edge: LoopEdge; readonly region: LoopRegion; readonly offsetSeconds: number };

/**
 * Setting the loop on the timeline: Shift and a drag along the ruler, its two
 * handles, and `I`, `O` and `L`.
 *
 * The loop is the transport's. While it is in hand it is drawn as it would be
 * (`loopDraft`), and the transport is told as it is let go: a loop that is
 * playing would otherwise jump at every step of the drag.
 */
export function useLoop({
  hand,
  clips,
  totalSeconds,
  scale,
  rulerRef,
  scrollerRef,
  gutter,
  isEnabled,
  putCursor,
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
  /** For a press with Shift that went nowhere, which is a press like any other. */
  putCursor: (seconds: number) => void;
}) {
  const say = useSay();
  const draw = useTimelineEditor((state) => state.drawLoop);

  /** Where the cursor stands, or null while it is running along. */
  function standing(): number | null {
    const { status, audition, cursorSeconds } = usePlayback.getState();
    return status === "playing" && audition === null ? null : cursorSeconds;
  }

  function commit(region: LoopRegion, isOn?: boolean, afterMs = 0): boolean {
    const refusal = usePlayback.getState().setLoop(region, isOn);
    if (refusal !== null) {
      useWorkspace.getState().announceFailure(refusal);
      return false;
    }
    useTimelineEditor.getState().markLoop(null);
    const { loop } = usePlayback.getState();
    if (loop !== null) {
      say(`Loop ${isOn === true ? "on, " : ""}${loopWords(loop, clips)}.`, afterMs);
    }
    return true;
  }

  /* ------------------------------------------------------------ pointer -- */

  const [heldEdge, setHeldEdge] = useState<LoopEdge | "new" | null>(null);
  const grabbed = useRef<Grabbed | null>(null);
  const pointer = useRef({ x: 0, alt: false, fromX: 0 });

  const underPointer = (): number =>
    (pointer.current.x - (rulerRef.current?.getBoundingClientRect().left ?? 0)) /
    scale.pxPerSecond;
  const place = (seconds: number) =>
    placeLoopEdge(seconds, {
      clips,
      stops: loopStops(clips, standing()),
      totalSeconds,
      snap: snapNow(pointer.current.alt),
      pxPerSecond: scale.pxPerSecond,
    });

  function follow(): void {
    const held = grabbed.current;
    if (held === null) return;
    const { x, fromX } = pointer.current;
    const { loopDraft } = useTimelineEditor.getState();
    if (loopDraft === null && Math.abs(x - fromX) < DRAG_THRESHOLD_PX) return;
    if ("edge" in held) {
      const { seconds, text } = place(underPointer() - held.offsetSeconds);
      const region = withEdge(held.region, held.edge, seconds);
      draw({ ...region, edge: held.edge, snap: text, ...isShort(region) });
      return;
    }
    const { seconds, text } = place(underPointer());
    const { fromSeconds } = held;
    const region = {
      startSeconds: Math.min(fromSeconds, seconds),
      endSeconds: Math.max(fromSeconds, seconds),
    };
    draw({ ...region, edge: seconds < fromSeconds ? "start" : "end", snap: text, ...isShort(region) });
  }
  const isShort = (region: LoopRegion) => ({
    isRefused: loopRefusal(usePlayback.getState().plan, region) !== null,
  });

  function letGo(isKept: boolean): void {
    const held = grabbed.current;
    const { loopDraft } = useTimelineEditor.getState();
    grabbed.current = null;
    setHeldEdge(null);
    draw(null);
    if (!isKept || held === null) return;
    if (loopDraft === null) {
      if (!("edge" in held)) putCursor(held.fromSeconds);
      return;
    }
    const { startSeconds, endSeconds } = loopDraft;
    commit({ startSeconds, endSeconds }, "edge" in held ? undefined : true);
  }

  useEdgeScroll({ isHeld: heldEdge !== null, pointer, scrollerRef, gutter, onScrolled: follow });

  const hold = useHold({
    hand,
    what: "loop",
    isHeld: heldEdge !== null,
    onMove: (event) => {
      pointer.current = { ...pointer.current, x: event.clientX, alt: event.altKey };
      follow();
    },
    onEnd: (how) => letGo(how === "kept"),
  });

  function take(event: ReactPointerEvent<HTMLElement>, edge: LoopEdge | null): void {
    if (!isEnabled || !hold.take(event)) return;
    pointer.current = { x: event.clientX, alt: event.altKey, fromX: event.clientX };
    const { loop } = usePlayback.getState();
    if (edge === null || loop === null) {
      grabbed.current = { fromSeconds: place(underPointer()).seconds };
    } else {
      const at = edge === "start" ? loop.startSeconds : loop.endSeconds;
      grabbed.current = { edge, region: loop, offsetSeconds: underPointer() - at };
    }
    setHeldEdge(edge ?? "new");
  }

  /* --------------------------------------------------------------- keys -- */

  function clear(): void {
    usePlayback.getState().clearLoop();
    say("Loop cleared.");
    rulerRef.current?.focus();
  }

  function onHandleKey(event: ReactKeyboardEvent<HTMLElement>, edge: LoopEdge): void {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const { loop } = usePlayback.getState();
    if (loop === null || hand.holding() !== null) return;
    const { key } = event;
    const from = edge === "start" ? loop.startSeconds : loop.endSeconds;
    const step = (direction: -1 | 1) =>
      stepCursor(from, direction, clips, totalSeconds, snapStepLine());
    const to =
      key === "ArrowLeft" || key === "ArrowDown"
        ? step(-1)
        : key === "ArrowRight" || key === "ArrowUp"
          ? step(1)
          : key === "Home" && edge === "start"
            ? 0
            : key === "End" && edge === "end"
              ? totalSeconds
              : null;
    if (key === "Escape") clear();
    else if (to === null) return;
    else if (to !== from) commit(withEdge(loop, edge, to), undefined, KEY_REST_MS);
    event.preventDefault();
    event.stopPropagation();
  }

  /** One end, where the cursor is: exactly there, or, running along, on the line nearest to it. */
  function mark(edge: LoopEdge): void {
    const seconds =
      standing() ??
      placeCursor(usePlayback.getState().positionSeconds, clips, totalSeconds, snapNow());
    const { loop, clearLoop } = usePlayback.getState();
    const { loopMark, markLoop } = useTimelineEditor.getState();
    const { setId } = useWorkspace.getState();
    const other: LoopEdge = edge === "start" ? "end" : "start";
    const otherSeconds =
      loop !== null
        ? loop[`${other}Seconds`]
        : loopMark !== null && loopMark.setId === setId && loopMark.edge === other
          ? loopMark.seconds
          : null;
    const isOrdered =
      otherSeconds !== null && (edge === "start" ? seconds < otherSeconds : seconds > otherSeconds);
    if (isOrdered) {
      commit(
        edge === "start"
          ? { startSeconds: seconds, endSeconds: otherSeconds }
          : { startSeconds: otherSeconds, endSeconds: seconds },
        loop === null ? true : undefined,
      );
      return;
    }
    // The other end is on the wrong side of it, so this is the first of a new one.
    if (loop !== null) clearLoop();
    markLoop({ setId, edge, seconds });
    say(loopMarkText(edge, seconds));
  }

  /** As `mark`, for a key or the menu. Not while anything is in hand. */
  function markHere(edge: LoopEdge): void {
    const waitsFor = editWaitsFor(hand.holding(), "set the loop");
    if (waitsFor !== null) say(waitsFor);
    else mark(edge);
  }

  /** Takes back the one end that has been marked. */
  function forgetMark(): void {
    const { loopMark, markLoop } = useTimelineEditor.getState();
    if (loopMark === null) return;
    markLoop(null);
    say(`Loop ${loopMark.edge} taken away.`);
  }

  useEditorKeys(
    (event) => {
      if (event.metaKey || event.ctrlKey || !isInEditor()) return;
      const key = event.key.toLowerCase();
      const { loopMark } = useTimelineEditor.getState();
      if (key === "escape" && loopMark !== null && hand.holding() === null) {
        forgetMark();
        event.preventDefault();
        return;
      }
      if (key !== LOOP_START_KEY && key !== LOOP_END_KEY && key !== LOOP_KEY) return;
      event.preventDefault();
      if (event.repeat) return;
      if (key !== LOOP_KEY) {
        markHere(key === LOOP_START_KEY ? "start" : "end");
        return;
      }
      const waitsFor = editWaitsFor(hand.holding(), "set the loop");
      if (waitsFor !== null) say(waitsFor);
      else toggleLoop();
    },
    { scrollerRef, isEnabled },
  );

  // Leaving the view with an end in hand leaves the loop as it was.
  useEffect(() => () => useTimelineEditor.getState().drawLoop(null), []);

  return {
    isHeld: heldEdge !== null,
    /** For the ruler: a press with Shift. */
    onRulerPress: (event: ReactPointerEvent<HTMLElement>) => take(event, null),
    onHandlePress: take,
    onHandleKey,
    markHere,
    forgetMark,
    /** For whatever was pressed, which keeps the pointer for as long as it is held. */
    handlers: hold.handlers,
  };
}
