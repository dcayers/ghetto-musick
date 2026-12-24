import { isAudible } from "../lib/playback/plan.js";
import { usePlayback, type PlaybackState } from "../state/playback.js";

/**
 * Where Play is, drawn on the set.
 *
 * Both marks are their own components so that the transport's ticking
 * re-renders a hairline and nothing else: the views that hold them read the
 * workspace store, which does not change while a track plays.
 *
 * Both are `aria-hidden`. The transport strip already states the position and
 * names the track; a second copy per card would be forty more things to land
 * on.
 *
 * Neither is violet. Violet is selection (The One Voice Rule), and the playing
 * track is very often not the selected one.
 */

/**
 * True when what is on is somewhere in the set. A pair of songs being heard on
 * its own need not be, and then the set has nothing sounding to mark.
 */
function isInSet(state: PlaybackState): boolean {
  return state.status !== "stopped" && (state.audition === null || state.audition.inSet);
}

/**
 * A hairline down the Timeline view at the transport's position.
 *
 * As tall as the box it is put in, and measured from that box's left edge, so
 * the box is the ruler and the lanes: it starts at the ruler's zero and ends
 * with the last lane.
 */
export function TimelinePlayhead({ pxPerSecond }: { pxPerSecond: number }) {
  const active = usePlayback(isInSet);
  const position = usePlayback((state) => state.positionSeconds);
  if (!active) return null;
  return (
    <div
      aria-hidden="true"
      data-testid="timeline-playhead"
      className="bg-ink pointer-events-none absolute inset-y-0 z-10 w-px"
      style={{ left: Math.round(position * pxPerSecond) }}
    />
  );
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
