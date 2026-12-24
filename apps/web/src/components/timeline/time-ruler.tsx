import { cx } from "../primitives.js";
import { clockText } from "../../lib/set-clock.js";
import type { TimeScale } from "../../lib/timeline-lanes.js";
import { laneWidth, rulerTicks, type TimelineLayout } from "../../lib/timeline-layout.js";
import { usePlayback } from "../../state/playback.js";

export const RULER_HEIGHT = 24;

/**
 * Elapsed time across the top, and while something is playing, the way to move
 * it: a press takes the playhead there.
 *
 * Hidden from the accessibility tree. The times are a picture of what the
 * header and every clip's name already state in words, and the seek is a
 * second way to do what the transport's position slider does, which has a
 * keyboard. Nothing plays from a press here while the transport is stopped:
 * starting sound is Play's to do.
 */
export function TimeRuler({
  layout,
  scale,
  canSeek,
}: {
  layout: TimelineLayout;
  scale: TimeScale;
  /** False where the times are not the set's, as they are not for a lone pair. */
  canSeek: boolean;
}) {
  const active = usePlayback((state) => state.status !== "stopped") && canSeek;
  const seek = usePlayback((state) => state.seek);
  const ticks = rulerTicks(layout.totalSeconds, scale.pxPerSecond);

  return (
    <div
      aria-hidden="true"
      data-testid="time-ruler"
      title={active ? "Press to play from here" : undefined}
      onClick={
        active
          ? (event) => {
              const left = event.currentTarget.getBoundingClientRect().left;
              seek(scale.toSeconds(event.clientX - left));
            }
          : undefined
      }
      className={cx(
        "border-border-quiet relative border-b",
        active && "hover:bg-surface-raised cursor-pointer",
      )}
      style={{ height: RULER_HEIGHT, width: laneWidth(layout, scale.pxPerSecond) }}
    >
      {ticks.map((seconds, index) => {
        const isFirst = index === 0;
        const isLast = index === ticks.length - 1 && index > 0;
        return (
          <span
            key={seconds}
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
      })}
    </div>
  );
}
