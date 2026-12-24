import type { ReactNode, RefObject } from "react";

import { cx } from "../primitives.js";
import { CURSOR_KEYS, type useCursor } from "./use-cursor.js";
import { clockText } from "../../lib/set-clock.js";
import { NEXT_CUE_KEY, PREVIOUS_CUE_KEY } from "../../lib/shortcuts.js";
import { clipUnder, type CursorClip } from "../../lib/timeline-cursor.js";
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
}: {
  rulerRef: RefObject<HTMLDivElement | null>;
  layout: TimelineLayout;
  scale: TimeScale;
  clips: readonly CursorClip[];
  /** Null where the times are not the set's, as they are not for a lone pair. */
  cursor: ReturnType<typeof useCursor> | null;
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
    <CursorSlider
      rulerRef={rulerRef}
      totalSeconds={layout.totalSeconds}
      clips={clips}
      cursor={cursor}
      size={size}
    >
      {marks}
    </CursorSlider>
  );
}

/** Its own component for its value, which moves once a second under Play. */
function CursorSlider({
  rulerRef,
  totalSeconds,
  clips,
  cursor,
  size,
  children,
}: {
  rulerRef: RefObject<HTMLDivElement | null>;
  totalSeconds: number;
  clips: readonly CursorClip[];
  cursor: ReturnType<typeof useCursor>;
  size: { readonly height: number; readonly width: number };
  children: ReactNode;
}) {
  const isPlaying = usePlayback((state) => state.status === "playing");
  const position = usePlayback((state) =>
    Math.floor(state.audition === null ? state.positionSeconds : state.cursorSeconds),
  );
  const scrub = useTimelineEditor((state) =>
    state.scrubSeconds === null ? null : Math.floor(state.scrubSeconds),
  );
  const seconds = scrub ?? position;
  const song = clipUnder(clips, seconds);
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
      aria-valuemax={Math.floor(totalSeconds)}
      aria-valuenow={seconds}
      aria-valuetext={`${formatDuration(seconds)}${song === null ? "" : `, in ${song.title}`}`}
      title={isPlaying ? "Press to play from here" : "Press to put the cursor here"}
      {...cursor.handlers}
      // `touch-pan-y`, or a finger along it scrolls the timeline instead.
      className={cx(
        "border-border-quiet hover:bg-surface-raised relative touch-pan-y border-b select-none",
        cursor.isHeld ? "cursor-ew-resize" : "cursor-pointer",
      )}
      style={size}
    >
      {children}
    </div>
  );
}
