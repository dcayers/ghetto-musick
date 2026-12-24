import { isAudible } from "../lib/playback/plan.js";
import { isApproximate } from "../lib/set-clock.js";
import { cursorClock, endOfSet } from "../lib/timeline-cursor.js";
import type { TimeScale } from "../lib/timeline-lanes.js";
import type { TimelineLayout } from "../lib/timeline-layout.js";
import { withSnap } from "../lib/timeline-snap.js";
import { formatDuration } from "../lib/workspace-data.js";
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
  const isMoving = usePlayback((state) => state.status === "playing");
  const isHearingMix = usePlayback((state) => state.audition !== null);
  const position = usePlayback((state) => state.positionSeconds);
  const cursor = usePlayback((state) => state.cursorSeconds);
  const scrub = useTimelineEditor((state) => state.scrubSeconds);
  const caught = useTimelineEditor((state) => state.scrubSnap);
  const place = { scale, layout };
  return (
    <>
      {(!isOn || isHearingMix) && (
        <CursorLine
          {...place}
          isQuiet
          seconds={isOn ? cursor : (scrub ?? moved(cursor))}
          caught={isOn ? null : caught}
        />
      )}
      {isOn && (
        <CursorLine
          {...place}
          seconds={scrub ?? (isMoving ? position : moved(position))}
          caught={caught}
          isStill={!isMoving || scrub !== null}
        />
      )}
    </>
  );
}

function CursorLine({
  seconds,
  scale,
  layout,
  caught,
  isQuiet = false,
  isStill = false,
}: {
  seconds: number;
  scale: TimeScale;
  layout: TimelineLayout;
  /** What it is snapped to while it is in hand. */
  caught: string | null;
  isQuiet?: boolean;
  /** Paused, or in hand. */
  isStill?: boolean;
}) {
  const x = scale.toX(seconds);
  const isNearEnd = x > scale.toX(layout.totalSeconds) - TIME_WIDTH && x > TIME_WIDTH;
  // To the tenth where it stands still and was put there by hand, and where it
  // was paused once a tenth can be seen. Tenths that run are a blur, and say
  // nothing.
  const time =
    isQuiet || (isStill && scale.pxPerSecond >= PX_PER_SECOND_FOR_TENTHS)
      ? cursorClock(seconds, endOfSet(layout.slots))
      : formatDuration(seconds);
  return (
    <div
      aria-hidden="true"
      data-testid={isQuiet ? "timeline-cursor" : "timeline-playhead"}
      className={cx(
        "pointer-events-none absolute inset-y-0 z-10 w-px",
        isQuiet ? "bg-ink-muted" : "bg-ink",
      )}
      style={{ left: x }}
    >
      <span
        className={cx(
          "absolute top-0 border px-1 font-mono text-meta leading-4 whitespace-nowrap tabular-nums",
          isNearEnd ? "right-0 rounded-l-sm" : "left-0 rounded-r-sm",
          isQuiet ? "border-ink-muted bg-surface text-ink" : "border-ink bg-ink text-canvas",
        )}
      >
        {isApproximate(seconds, layout) ? "≈" : ""}
        {withSnap(time, caught)}
      </span>
    </div>
  );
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
