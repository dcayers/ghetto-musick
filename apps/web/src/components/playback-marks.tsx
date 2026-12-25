import { useCallback, useLayoutEffect, useRef, type CSSProperties, type RefObject } from "react";
import { isAudible } from "../lib/playback/plan.js";
import { afterTick, placeAt, tickOf, type Glide } from "../lib/playhead-glide.js";
import { clockText, isApproximate } from "../lib/set-clock.js";
import { cursorClock, endOfSet } from "../lib/timeline-cursor.js";
import type { TimeScale } from "../lib/timeline-lanes.js";
import type { TimelineLayout } from "../lib/timeline-layout.js";
import { withSnap } from "../lib/timeline-snap.js";
import { usePlayback, type PlaybackState } from "../state/playback.js";
import { useTimelineEditor } from "../state/timeline-editor.js";
import { cx } from "./primitives.js";

/**
 * Where Play is, drawn on the set.
 *
 * The marks are their own components so that the transport's ticking
 * re-renders a hairline and nothing else: the views that hold them read the
 * workspace store, which does not change while a track plays.
 *
 * They are `aria-hidden`. The transport strip already states the position and
 * names the track; a second copy per card would be forty more things to land
 * on.
 *
 * None is violet. Violet is selection (The One Voice Rule), and the playing
 * track is very often not the selected one.
 */

/**
 * True when what is on is somewhere in the set. A pair of songs being heard on
 * its own need not be, and then the set has nothing sounding to mark.
 */
function isInSet(state: PlaybackState): boolean {
  return state.status !== "stopped" && (state.audition === null || state.audition.inSet);
}

/** Room for a time beside its line, at the end of the set where there may be none. */
const TIME_WIDTH = 64;

/**
 * The scale from which the playhead's time has tenths where it stands: a tenth
 * is two pixels wide there. Any further out, it would say more than is drawn.
 */
const PX_PER_SECOND_FOR_TENTHS = 20;

/**
 * The cursor on the Timeline view: a hairline down the ruler and the lanes,
 * with its time on the ruler.
 *
 * Always there. While the set plays or is paused it is the playhead, in Ink.
 * Stopped, it is where Play will start: a quieter line, with an outline round
 * its time and not a fill, so that the two are told apart without colour. A
 * mix heard on its own leaves the cursor where it was, and then both show.
 *
 * As tall as the box it is put in, and measured from that box's left edge, so
 * the box is the ruler and the lanes: it starts at the ruler's zero and ends
 * with the last lane.
 */
export function TimelinePlayhead({
  scale,
  layout,
  moved = (seconds) => seconds,
}: {
  scale: TimeScale;
  layout: TimelineLayout;
  /** Where a cursor that is standing still goes under the edit in hand. */
  moved?: ((seconds: number) => number) | undefined;
}) {
  const isOn = usePlayback(isInSet);
  // Null while it runs. The line then sees to its own place, and nothing here
  // is drawn again for a tick.
  const standing = usePlayback((state) =>
    state.status === "playing" ? null : state.positionSeconds,
  );
  /** Null while the playhead is all there is. */
  const cursor = usePlayback((state) =>
    isInSet(state) && state.audition === null ? null : state.cursorSeconds,
  );
  const scrub = useTimelineEditor((state) => state.scrubSeconds);
  const caught = useTimelineEditor((state) => state.scrubSnap);
  const place = { scale, layout };
  const still = scrub ?? (standing === null ? null : moved(standing));
  return (
    <>
      {cursor !== null && (
        <StillLine
          {...place}
          isQuiet
          seconds={isOn ? cursor : (scrub ?? moved(cursor))}
          caught={isOn ? null : caught}
        />
      )}
      {isOn &&
        (still === null ? (
          <RunningLine {...place} />
        ) : (
          <StillLine {...place} seconds={still} caught={caught} />
        ))}
    </>
  );
}

/**
 * The same two on the strip that shows the whole set, as lines with no time:
 * the strip has no room for one, and the ruler under it has it.
 *
 * Told of in whole pixels. One is seconds of a long set, so for nearly every
 * tick there is nothing to draw.
 */
export function OverviewMarks({
  scale,
  moved = (seconds) => seconds,
}: {
  scale: TimeScale;
  moved?: ((seconds: number) => number) | undefined;
}) {
  const scrub = useTimelineEditor((state) => state.scrubSeconds);
  const playhead = usePlayback((state) => {
    if (!isInSet(state)) return null;
    const { status, positionSeconds } = state;
    return scale.toX(scrub ?? (status === "playing" ? positionSeconds : moved(positionSeconds)));
  });
  const cursor = usePlayback((state) => {
    if (isInSet(state)) return state.audition === null ? null : scale.toX(state.cursorSeconds);
    return scale.toX(scrub ?? moved(state.cursorSeconds));
  });
  return (
    <>
      {cursor !== null && (
        <span
          aria-hidden="true"
          data-testid="overview-cursor"
          className="bg-ink-muted absolute inset-y-0 z-10 w-px"
          style={{ left: cursor }}
        />
      )}
      {playhead !== null && (
        <span
          aria-hidden="true"
          data-testid="overview-playhead"
          className="bg-ink absolute inset-y-0 z-10 w-px"
          style={{ left: playhead }}
        />
      )}
    </>
  );
}

/** Stopped, paused, or in hand. */
function StillLine({
  seconds,
  scale,
  layout,
  caught,
  isQuiet = false,
}: {
  seconds: number;
  scale: TimeScale;
  layout: TimelineLayout;
  /** What it is snapped to while it is in hand. */
  caught: string | null;
  isQuiet?: boolean;
}) {
  // To the tenth where it was put there by hand, and where it was paused once a
  // tenth can be seen.
  const time =
    isQuiet || scale.pxPerSecond >= PX_PER_SECOND_FOR_TENTHS
      ? `${isApproximate(seconds, layout) ? "≈" : ""}${cursorClock(seconds, endOfSet(layout.slots))}`
      : clockText(seconds, layout);
  return (
    <Line
      isQuiet={isQuiet}
      isNearEnd={isByEnd(seconds, scale, layout)}
      style={{ left: scale.toX(seconds) }}
    >
      {withSnap(time, caught)}
    </Line>
  );
}

/**
 * The playhead while the set plays, drawn at every frame. Its time is to the
 * second: tenths that run are a blur, and say nothing.
 */
function RunningLine({ scale, layout }: { scale: TimeScale; layout: TimelineLayout }) {
  const time = usePlayback((state) => clockText(state.positionSeconds, layout));
  const isNearEnd = usePlayback((state) => isByEnd(state.positionSeconds, scale, layout));
  const line = useRef<HTMLDivElement>(null);
  useGlide(line, scale);
  return (
    <Line lineRef={line} isNearEnd={isNearEnd} className="left-0 will-change-transform">
      {time}
    </Line>
  );
}

/** Whether there is no room for the time after the line. */
function isByEnd(seconds: number, scale: TimeScale, layout: TimelineLayout): boolean {
  const x = scale.toX(seconds);
  return x > scale.toX(layout.totalSeconds) - TIME_WIDTH && x > TIME_WIDTH;
}

function Line({
  lineRef,
  isQuiet = false,
  isNearEnd,
  className,
  style,
  children,
}: {
  lineRef?: RefObject<HTMLDivElement | null>;
  isQuiet?: boolean;
  isNearEnd: boolean;
  className?: string;
  style?: CSSProperties;
  children: string;
}) {
  return (
    <div
      ref={lineRef}
      aria-hidden="true"
      data-testid={isQuiet ? "timeline-cursor" : "timeline-playhead"}
      className={cx(
        "pointer-events-none absolute inset-y-0 z-10 w-px",
        isQuiet ? "bg-ink-muted" : "bg-ink",
        className,
      )}
      style={style}
    >
      <span
        className={cx(
          "absolute top-0 border px-1 font-mono text-meta leading-4 whitespace-nowrap tabular-nums",
          isNearEnd ? "right-0 rounded-l-sm" : "left-0 rounded-r-sm",
          isQuiet ? "border-ink-muted bg-surface text-ink" : "border-ink bg-ink text-canvas",
        )}
      >
        {children}
      </span>
    </div>
  );
}

/** Asked of the browser each time, because it can be changed while the page is open. */
const reducedMotion =
  typeof matchMedia === "undefined" ? null : matchMedia("(prefers-reduced-motion: reduce)");

/**
 * Keeps a line where the playhead is: at each frame while the set plays, and at
 * each tick alone for who has asked for less motion.
 *
 * Moved by hand and not by React, and with a transform, so that a frame costs
 * the line and lays nothing out. Zoomed out it is on the same pixel for many
 * frames, and then a frame costs nothing.
 */
function useGlide(line: RefObject<HTMLElement | null>, scale: TimeScale): void {
  const glide = useRef<Glide | null>(null);
  const drawnAt = useRef<number | null>(null);
  const latestScale = useRef(scale);

  const draw = useCallback(
    (nowMs: number): void => {
      if (line.current === null || glide.current === null) return;
      const seconds = reducedMotion?.matches ? glide.current.seconds : placeAt(glide.current, nowMs);
      // On the pixels of the screen, which can be finer than the page's: between
      // two of them a hairline is a blur.
      const x =
        Math.round(seconds * latestScale.current.pxPerSecond * devicePixelRatio) /
        devicePixelRatio;
      if (x === drawnAt.current) return;
      drawnAt.current = x;
      line.current.style.transform = `translateX(${x}px)`;
    },
    [line],
  );

  useLayoutEffect(() => {
    const hear = (state: PlaybackState) => {
      const nowMs = performance.now();
      glide.current = afterTick(glide.current, tickOf(state, nowMs));
      draw(nowMs);
    };
    hear(usePlayback.getState());
    const stop = usePlayback.subscribe((state, previous) => {
      // Word of what is on in Spotify is not word of the clock.
      if (state.spotify === previous.spotify) hear(state);
    });
    let frame = requestAnimationFrame(function next(nowMs) {
      draw(nowMs);
      frame = requestAnimationFrame(next);
    });
    return () => {
      stop();
      cancelAnimationFrame(frame);
    };
  }, [draw]);

  // At another zoom it is somewhere else, in the same frame as everything is.
  useLayoutEffect(() => {
    latestScale.current = scale;
    draw(performance.now());
  }, [draw, scale]);
}

/**
 * Where something in hand has snapped to, down the lanes. Dashed, as what is
 * not settled is, and in Ink, as the mark of where a drop would go is.
 */
export function SnapGuide({ x, text }: { x: number; text: string }) {
  return (
    <div
      aria-hidden="true"
      data-testid="snap-guide"
      data-snap={text}
      className="border-ink pointer-events-none absolute -inset-y-1 z-20 border-l border-dashed"
      style={{ left: x }}
    />
  );
}

/** The same for the cursor, caught by a cue as it is dragged along the ruler. */
export function CursorSnapGuide({ scale }: { scale: TimeScale }) {
  const seconds = useTimelineEditor((state) => state.scrubSeconds);
  const text = useTimelineEditor((state) => state.scrubSnap);
  if (seconds === null || text === null) return null;
  return <SnapGuide x={scale.toX(seconds)} text={text} />;
}

/**
 * How far through its own track a card is, as a line along its bottom edge.
 *
 * For the bottom panel, whose cards are all one width: a playhead there would
 * measure nothing, but "this one, about a third in" still reads. Drawn only
 * on a card whose track is sounding, so during a mix two cards carry one.
 */
export function CardProgress({ index }: { index: number }) {
  const fraction = usePlayback((state) => {
    if (!isInSet(state)) return null;
    const entry = state.plan.entries[index];
    if (!entry || !isAudible(entry)) return null;
    const position = state.positionSeconds;
    if (position < entry.startSeconds || position >= entry.endSeconds) return null;
    const length = entry.endSeconds - entry.startSeconds;
    // To the nearest half percent, so the selector's answer — and with it the
    // render — changes a few times a second rather than twenty.
    return length > 0 ? Math.round(((position - entry.startSeconds) / length) * 200) / 200 : 0;
  });
  if (fraction === null) return null;
  return (
    <span
      aria-hidden="true"
      className="bg-meter-track pointer-events-none absolute inset-x-1.5 bottom-[3px] z-10 h-0.5 overflow-hidden rounded-full"
    >
      <span className="bg-ink block h-full rounded-full" style={{ width: `${fraction * 100}%` }} />
    </span>
  );
}
