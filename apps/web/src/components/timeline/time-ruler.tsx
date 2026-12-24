import type { ReactNode, RefObject } from "react";

import { cx } from "../primitives.js";
import { bothHandlers } from "./both-handlers.js";
import { CURSOR_KEYS, type useCursor } from "./use-cursor.js";
import type { useLoop } from "./use-loop.js";
import { clockText } from "../../lib/set-clock.js";
import { NEXT_CUE_KEY, PREVIOUS_CUE_KEY } from "../../lib/shortcuts.js";
import { clipUnder, cursorClock, endOfSet, type CursorClip } from "../../lib/timeline-cursor.js";
import type { TimeScale } from "../../lib/timeline-lanes.js";
import { laneWidth, rulerTicks, type TimelineLayout } from "../../lib/timeline-layout.js";
import { formatDuration } from "../../lib/workspace-data.js";
import { usePlayback } from "../../state/playback.js";
import { useTimelineEditor } from "../../state/timeline-editor.js";

export const RULER_HEIGHT = 24;

/**
 * Elapsed time across the top, and the way to move the cursor along it: a
 * press puts it there, and a drag takes it along.
 *
 * Nothing starts to sound from here while the transport is stopped: that is
 * Play's to do. While something is playing, letting go plays on from there.
 *
 * A slider to a keyboard and a screen reader, whose value is the cursor's
 * time. The ticks are a picture of what the header and every clip's name
 * already state in words, and are hidden from the accessibility tree.
 */
export function TimeRuler({
  rulerRef,
  layout,
  scale,
  clips,
  cursor,
  loop,
  children,
}: {
  rulerRef: RefObject<HTMLDivElement | null>;
  layout: TimelineLayout;
  scale: TimeScale;
  clips: readonly CursorClip[];
  /** Null where the times are not the set's, as they are not for a lone pair. */
  cursor: ReturnType<typeof useCursor> | null;
  loop: ReturnType<typeof useLoop>;
  /** What lies on it and has handles of its own. A slider can hold no other. */
  children?: ReactNode;
}) {
  const ticks = rulerTicks(layout.totalSeconds, scale.pxPerSecond);
  const size = { height: RULER_HEIGHT, width: laneWidth(layout, scale.pxPerSecond) };
  const marks = ticks.map((seconds, index) => {
    const isFirst = index === 0;
    const isLast = index === ticks.length - 1 && index > 0;
    return (
      <span
        key={seconds}
        aria-hidden="true"
        className="pointer-events-none absolute top-0 bottom-0"
        style={{ left: scale.toX(seconds) }}
      >
        <span className="bg-border-quiet absolute bottom-0 h-1.5 w-px" />
        <span
          className={cx(
            "text-ink-muted absolute top-0.5 font-mono text-meta whitespace-nowrap tabular-nums",
            isFirst ? "left-0" : isLast ? "right-0" : "-translate-x-1/2",
          )}
        >
          {clockText(seconds, layout)}
        </span>
      </span>
    );
  });

  if (cursor === null) {
    return (
      <div
        ref={rulerRef}
        aria-hidden="true"
        data-testid="time-ruler"
        className="border-border-quiet relative border-b"
        style={size}
      >
        {marks}
      </div>
    );
  }
  return (
    <div className="relative">
      <CursorSlider rulerRef={rulerRef} clips={clips} cursor={cursor} loop={loop} size={size}>
        {marks}
      </CursorSlider>
      {children}
    </div>
  );
}

/** To the tenth, which is as much of a time as is ever shown. */
const toTenths = (seconds: number): number => Math.round(seconds * 10) / 10;

/** Its own component for its value, which moves once a second under Play. */
function CursorSlider({
  rulerRef,
  clips,
  cursor,
  loop,
  size,
  children,
}: {
  rulerRef: RefObject<HTMLDivElement | null>;
  clips: readonly CursorClip[];
  cursor: ReturnType<typeof useCursor>;
  loop: ReturnType<typeof useLoop>;
  size: { readonly height: number; readonly width: number };
  children: ReactNode;
}) {
  const isPlaying = usePlayback((state) => state.status === "playing");
  const isHearingMix = usePlayback((state) => state.audition !== null);
  // The song is asked of the moment itself: at a join, a time that has been
  // rounded can be in the one before.
  const position = usePlayback((state) => {
    const seconds = state.audition === null ? state.positionSeconds : state.cursorSeconds;
    return state.status === "playing" && state.audition === null ? Math.round(seconds) : seconds;
  });
  const playingIn = usePlayback((state) =>
    state.status === "playing" ? (clipUnder(clips, state.positionSeconds)?.title ?? null) : null,
  );
  const scrub = useTimelineEditor((state) => state.scrubSeconds);
  const seconds = scrub ?? position;
  // As the cursor's own line has it: seconds while it runs along, and tenths
  // where it was put.
  const isRunning = isPlaying && !isHearingMix && scrub === null;
  const time = isRunning ? formatDuration(seconds) : cursorClock(seconds, endOfSet(clips));
  const song = isRunning ? playingIn : (clipUnder(clips, seconds)?.title ?? null);
  return (
    <div
      ref={rulerRef}
      {...CURSOR_KEYS}
      data-testid="time-ruler"
      role="slider"
      tabIndex={0}
      aria-label="Cursor"
      aria-keyshortcuts={`ArrowLeft ArrowRight Home End ${PREVIOUS_CUE_KEY} ${NEXT_CUE_KEY}`}
      aria-valuemin={0}
      aria-valuemax={toTenths(endOfSet(clips))}
      aria-valuenow={toTenths(seconds)}
      aria-valuetext={`${time}${song === null ? "" : `, in ${song}`}`}
      title={`Press to ${isPlaying ? "play from here" : "put the cursor here"}. Hold Shift and drag to set a loop.`}
      // The loop or the cursor has the pointer, and never both of them.
      {...bothHandlers(cursor.handlers, loop.handlers)}
      onPointerDown={(event) =>
        event.shiftKey ? loop.onRulerPress(event) : cursor.handlers.onPointerDown(event)
      }
      // `touch-pan-y`, or a finger along it scrolls the timeline instead.
      className={cx(
        "border-border-quiet hover:bg-surface-raised relative touch-pan-y border-b select-none",
        cursor.isHeld || loop.isHeld ? "cursor-ew-resize" : "cursor-pointer",
      )}
      style={size}
    >
      {children}
    </div>
  );
}
