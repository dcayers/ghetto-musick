import { useState } from "react";
import { Slider, SliderThumb, SliderTrack } from "react-aria-components";
import { Pause, Play, SkipBack, SkipForward, Square } from "lucide-react";
import { IconButton } from "./ui.js";
import { cx, Truncate } from "./primitives.js";
import {
  comingSkips,
  comingSkipsMessage,
  soundingAt,
  stepTarget,
} from "../lib/playback/plan.js";
import { formatDuration } from "../lib/workspace-data.js";
import { usePlayback } from "../state/playback.js";

/**
 * The transport — where Play is in the set, and the way to move it.
 *
 * A strip under the top bar that exists only while something is playing or
 * paused. It is not part of any one view because Play is not: the graph, the
 * timeline and the list all show the same set, and the DJ should be able to
 * switch between them without losing the controls or the place.
 *
 * The position is the set clock's, so the time here and the time on the
 * Timeline view's ruler are the same number.
 */
export function TransportBar() {
  const active = usePlayback((state) => state.status !== "stopped");
  // Unmounted while stopped, so an idle workspace subscribes to nothing that
  // ticks.
  return active ? <ActiveTransport /> : null;
}

function ActiveTransport() {
  const status = usePlayback((state) => state.status);
  const position = usePlayback((state) => state.positionSeconds);
  const plan = usePlayback((state) => state.plan);
  const toggle = usePlayback((state) => state.toggle);
  const stop = usePlayback((state) => state.stop);
  const seek = usePlayback((state) => state.seek);
  const step = usePlayback((state) => state.step);

  /*
   * While the thumb is held the bar shows where it is being dragged to, and
   * the audio stays where it was. Seeking on every pixel of a drag would
   * restart two decks dozens of times a second; one seek on release is what
   * the DJ asked for.
   */
  const [scrub, setScrub] = useState<number | null>(null);
  const shown = scrub ?? position;

  const playing = status === "playing";
  /*
   * Named from what can be heard, not from the clock. The clock's "current"
   * track is the latest one to have come in, and during a planned mix into a
   * track with no audio that is a track nobody can hear: the strip said the
   * next song was on while the last one was still the only thing playing.
   */
  const sounding = soundingAt(plan, position);
  const current = sounding[sounding.length - 1]?.entry ?? null;
  // Two tracks sounding is a mix: name both, outgoing first.
  const outgoing = sounding.length > 1 ? sounding[0]!.entry : null;
  const hasNext = stepTarget(plan, position, 1) !== null;
  // Said for as long as it is true, from the first second: by the time the
  // skip happens it is too late to explain why the music stopped.
  const skipNote = comingSkipsMessage(comingSkips(plan, position));

  return (
    <section
      aria-label="Playback"
      className="border-border-quiet bg-surface flex h-10 shrink-0 items-center gap-3 border-b px-3"
    >
      <div className="flex shrink-0 items-center gap-0.5">
        <IconButton icon={SkipBack} label="Previous track" onPress={() => step(-1)} />
        <IconButton
          icon={playing ? Pause : Play}
          label={playing ? "Pause" : "Play"}
          iconClassName="fill-current"
          onPress={toggle}
        />
        <IconButton
          icon={SkipForward}
          label={hasNext ? "Next track" : "Next track — this is the last one with audio"}
          isDisabled={!hasNext}
          onPress={() => step(1)}
        />
      </div>

      <span className="text-ink w-10 shrink-0 text-right text-body tabular-nums">
        {formatDuration(shown)}
      </span>

      <Slider
        value={Math.min(shown, plan.totalSeconds)}
        minValue={0}
        maxValue={Math.max(1, Math.round(plan.totalSeconds))}
        step={1}
        onChange={setScrub}
        onChangeEnd={(value) => {
          setScrub(null);
          seek(value);
        }}
        aria-label="Position in the set"
        // Read as a length of time, not a bare number.
        formatOptions={{ style: "unit", unit: "second", unitDisplay: "long" }}
        className="min-w-24 flex-1"
      >
        {/* The same trough and fill as `LevelSlider`, for the reason given
            there: the fill is the value, so the trough has to sit below it. */}
        <SliderTrack className="bg-meter-track relative h-1 w-full rounded-full">
          {({ state }) => (
            <>
              <div
                className="bg-accent absolute h-1 rounded-full"
                style={{ width: `${state.getThumbPercent(0) * 100}%` }}
              />
              <SliderThumb className="border-accent bg-ink top-1/2 size-3 rounded-full border" />
            </>
          )}
        </SliderTrack>
      </Slider>

      <span className="text-ink-muted w-10 shrink-0 text-body tabular-nums">
        {formatDuration(plan.totalSeconds)}
      </span>

      {/* What is on. Not a live region: the store already announces starts,
          skips and the end, and a title read out at every handover would
          talk over whatever the DJ is doing. */}
      <p className="text-ink hidden min-w-0 flex-1 items-baseline gap-3 text-body md:flex">
        {current !== null && (
          // Capped beside a note so a long title cannot push the note off the
          // strip: of the two, the note is the one the DJ has not seen before.
          <span
            className={cx(
              "flex min-w-0 items-baseline gap-1.5",
              skipNote !== null && "max-w-[55%]",
            )}
          >
            {outgoing !== null ? (
              <>
                <Truncate className="text-ink-muted">{outgoing.title}</Truncate>
                <span className="text-ink-subtle shrink-0" aria-hidden="true">
                  →
                </span>
                <span className="sr-only">mixing into</span>
                <Truncate>{current.title}</Truncate>
              </>
            ) : (
              <>
                <Truncate>{current.title}</Truncate>
                <Truncate className="text-ink-muted">{current.artist}</Truncate>
              </>
            )}
          </span>
        )}
        {/* A neutral notice, as streaming-only is everywhere else: nothing is
            wrong with the track, it simply has no file here to play. */}
        {skipNote !== null && (
          <Truncate className="text-ink-muted min-w-0 flex-1">{skipNote}</Truncate>
        )}
      </p>

      <IconButton icon={Square} label="Stop playback" onPress={stop} />
    </section>
  );
}
