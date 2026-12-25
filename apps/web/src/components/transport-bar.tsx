import { useMemo, useState } from "react";
import { Slider, SliderThumb, SliderTrack } from "react-aria-components";
import {
  ChevronFirst,
  ExternalLink,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Square,
} from "lucide-react";
import { IconButton } from "./ui.js";
import { cx, Truncate } from "./primitives.js";
import { LoopControl } from "./loop-control.js";
import { SpotifyDeviceControl } from "./spotify/device-control.js";
import { SpotifyEffectsControl } from "./spotify/effects-control.js";
import { letGoOfKeyboard } from "./transport-keys.js";
import {
  playBlocker,
  playBlockerFix,
  soundingAt,
  stepTarget,
} from "../lib/playback/plan.js";
import { cursorClock } from "../lib/timeline-cursor.js";
import { skipNote } from "../lib/skip-note.js";
import { formatDuration } from "../lib/workspace-data.js";
import type { SpotifyNowPlaying } from "../lib/playback/spotify-remote.js";
import { hasSpotifySongs, usePlayback } from "../state/playback.js";
import { useWorkspace } from "../state/workspace.js";

/**
 * The transport — where Play is in the set, and the way to move it.
 *
 * A strip under the top bar for as long as something is playing or paused. It
 * is not part of any one view because Play is not: the graph, the timeline and
 * the list all show the same set, and the DJ should be able to switch between
 * them without losing the controls or the place.
 *
 * Over the Timeline it is there while nothing plays too, because the cursor
 * is: it says where Play will start, and moves it.
 *
 * The position is the set clock's, so the time here and the time on the
 * Timeline view's ruler are the same number.
 *
 * While one mix is being heard on its own, the strip is that mix's: it says
 * so, the bar runs from the start of what is heard to its end, and the
 * buttons for other tracks give way to one that starts the mix again. The
 * times stay the set clock's when the mix is in the set.
 */
export function TransportBar() {
  const isOn = usePlayback((state) => state.status !== "stopped");
  const hasCursor = usePlayback((state) => state.plan.entries.length > 0);
  const isTimeline = useWorkspace((state) => state.view === "timeline");
  return isOn || (isTimeline && hasCursor) ? <Transport /> : null;
}

function Transport() {
  const status = usePlayback((state) => state.status);
  const audition = usePlayback((state) => state.audition);
  const setPosition = usePlayback((state) => state.positionSeconds);
  const setPlan = usePlayback((state) => state.plan);
  const position = audition?.positionSeconds ?? setPosition;
  const plan = audition?.plan ?? setPlan;
  const toggle = usePlayback((state) => state.toggle);
  const stop = usePlayback((state) => state.stop);
  const seek = usePlayback((state) =>
    state.audition === null ? state.seek : state.seekInMix,
  );
  const step = usePlayback((state) => state.step);
  const spotify = usePlayback((state) => state.spotify);
  const loop = usePlayback((state) => state.loop);
  // About a song on Spotify only while the DJ has effects on for those.
  const doing = usePlayback((state) => state.soundingNow.names).join(" · ");
  const isStopped = status === "stopped";
  // As the top bar's Play: one that only Spotify's connection is stopping can
  // be pressed, and says what to do.
  const cannotPlay = usePlayback(
    (state) =>
      state.status === "stopped" &&
      playBlocker(state.plan) !== null &&
      playBlockerFix(state.plan) === null,
  );

  /*
   * While the thumb is held the bar shows where it is being dragged to, and
   * the audio stays where it was. Seeking on every pixel of a drag would
   * restart two decks dozens of times a second; one seek on release is what
   * the DJ asked for.
   *
   * Held with what it is a place in. A mix can end while the thumb is down,
   * and a time in the mix is then no place in the set.
   */
  const playingOf = audition?.transitionId ?? null;
  const [scrub, setScrub] = useState<{ of: string | null; seconds: number } | null>(null);
  const shown = scrub !== null && scrub.of === playingOf ? scrub.seconds : position;
  // Whole seconds outward, so that both ends of a mix can be reached.
  const from = audition === null ? 0 : Math.floor(audition.startSeconds);
  const until =
    audition === null
      ? Math.max(1, Math.round(plan.totalSeconds))
      : Math.ceil(audition.endSeconds);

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
  // About a mix on its own, the note is what to expect of it.
  const note = audition === null ? skipNote(plan, position, loop) : audition.note;
  // The track Spotify is playing, and what Spotify has said about it so far.
  const onSpotify = !isStopped && current !== null && current.medium === "spotify";
  const credit =
    onSpotify && spotify !== null && spotify.trackId === current.trackId ? spotify : null;
  // Where Spotify will play, until it does: then the credit says where it is.
  const usesSpotify = useMemo(() => hasSpotifySongs(plan), [plan]);
  const isDeviceShown = usesSpotify && !(onSpotify && playing);

  return (
    <section
      aria-label="Playback"
      onClickCapture={letGoOfKeyboard}
      // One row where there is room. In a narrow window a Spotify track's
      // details wrap onto a second row of their own (see below), so the strip
      // has a least height, not a fixed one.
      className="border-border-quiet bg-surface flex min-h-10 shrink-0 flex-wrap items-center gap-x-3 border-b px-3"
    >
      <div className="flex shrink-0 items-center gap-0.5">
        <IconButton
          icon={SkipBack}
          label={audition === null ? "Previous track" : "Start this mix again"}
          onPress={() => step(-1)}
        />
        <IconButton
          icon={playing ? Pause : Play}
          label={playing ? "Pause" : "Play"}
          iconClassName="fill-current"
          isDisabled={cannotPlay}
          onPress={toggle}
        />
        {audition === null && (
          <IconButton
            icon={SkipForward}
            label={hasNext ? "Next track" : "Next track — this is the last one with audio"}
            isDisabled={!hasNext}
            onPress={() => step(1)}
          />
        )}
      </div>

      {/* Standing still it is the cursor's time, as the Timeline says it. */}
      <span className="text-ink min-w-12 shrink-0 text-right text-body tabular-nums">
        {isStopped && scrub === null
          ? cursorClock(position, plan.totalSeconds)
          : formatDuration(shown)}
      </span>

      <Slider
        value={Math.min(shown, plan.totalSeconds)}
        minValue={from}
        maxValue={until}
        step={1}
        onChange={(seconds) =>
          setScrub((held) => ({ of: held === null ? playingOf : held.of, seconds }))
        }
        onChangeEnd={(value) => {
          setScrub(null);
          if (scrub === null || scrub.of === playingOf) seek(value);
        }}
        aria-label={audition === null ? "Position in the set" : "Position in the mix"}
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

      {/* What is on. A narrow window has no room for it beside the controls.
          For a file it is left out there, as it always was. For a Spotify
          track it cannot be: Spotify's policy asks for the cover art, the
          title and artist, and the credit with its link for as long as its
          audio is on. So there it takes a row of its own under the controls,
          which also keeps Stop on the screen. A mix heard on its own takes
          that row too: a strip that did not say so would pass for the set. */}
      <div
        className={cx(
          "min-w-0 items-center gap-3 md:flex md:flex-1",
          onSpotify || audition !== null
            ? "order-last flex w-full pb-2 md:order-none md:w-auto md:pb-0"
            : "hidden",
        )}
      >
        {onSpotify && credit?.artworkUrl != null && (
          // Decorative to a screen reader, which is read the title.
          <img
            src={credit.artworkUrl}
            alt=""
            width={24}
            height={24}
            className="size-6 shrink-0 rounded-sm"
          />
        )}

        {/* Not a live region: the store already announces starts, skips and
            the end, and a title read out at every handover would talk over
            whatever the DJ is doing. */}
        <p className="text-ink flex min-w-0 flex-1 items-baseline gap-3 text-body">
          {audition !== null && (
            <span className="flex max-w-[60%] min-w-0 shrink-0 items-baseline gap-1 font-medium">
              {/* The gap is what is seen; the space is for whoever has it read out. */}
              <span className="shrink-0">Hearing the mix into{" "}</span>
              <Truncate>{audition.into}</Truncate>
            </span>
          )}
          {current !== null && (
            // Capped beside a note so a long title cannot push the note off the
            // strip: of the two, the note is the one the DJ has not seen before.
            <span
              className={cx(
                "flex min-w-0 items-baseline gap-1.5",
                (note !== null || doing !== "") && "max-w-[55%]",
              )}
            >
              {/* Nothing is on. This is what the cursor is over. */}
              {isStopped && <span className="text-ink-muted shrink-0">Cursor in{" "}</span>}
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
          {/* What is being done to the sound, for as long as it is: the names
              of the effects under the playhead and of the technique. */}
          {doing !== "" && (
            <span className="border-border-quiet rounded-control text-ink flex max-w-[40%] min-w-0 shrink-0 border px-1.5 text-label">
              <span className="sr-only">Effects sounding: </span>
              <Truncate>{doing}</Truncate>
            </span>
          )}
          {/* A neutral notice, as streaming-only is everywhere else: nothing is
              wrong with the track, it simply has no file here to play. */}
          {note !== null && (
            <Truncate className="text-ink-muted min-w-0 flex-1">{note}</Truncate>
          )}
        </p>

        {onSpotify && (playing || credit !== null) && (
          <SpotifyCredit title={current.title} now={credit} />
        )}
      </div>

      {isDeviceShown && <SpotifyDeviceControl isBare={credit !== null} />}
      <SpotifyEffectsControl isNeeded={usesSpotify} />

      <LoopControl />

      {/* The same button either way: Stop, and Stop again. */}
      <IconButton
        icon={isStopped ? ChevronFirst : Square}
        label={
          isStopped
            ? "Back to the start"
            : audition === null
              ? "Stop playback"
              : "Stop hearing this mix"
        }
        onPress={stop}
      />
    </section>
  );
}

/**
 * Says the sound is Spotify's, and links back to it.
 *
 * Shown at every width, with the title beside it: Spotify's policy asks for
 * the attribution and the link whenever its audio is on, not only when there
 * is room. It also says where the sound comes from: Spotify's player in this
 * tab, or a Spotify app on the device named here.
 */
function SpotifyCredit({ title, now }: { title: string; now: SpotifyNowPlaying | null }) {
  // The server answers "Spotify" when Spotify would not name the device, and
  // a device can be called that too. Either way once is enough.
  const device = now?.deviceName?.trim() ?? "";
  const label =
    device !== "" && device.toLowerCase() !== "spotify" ? `Spotify · ${device}` : "Spotify";
  if (now === null) {
    // Asked for and not yet answered: the name without a link to follow.
    return <span className="text-ink-muted shrink-0 text-meta">Spotify</span>;
  }
  return (
    <a
      href={now.url}
      target="_blank"
      rel="noreferrer noopener"
      aria-label={`${title} is playing on ${label}. Open it in Spotify`}
      className="text-ink-muted hover:text-ink flex max-w-36 shrink-0 items-center gap-1 text-meta md:max-w-48"
    >
      <Truncate>{label}</Truncate>
      <ExternalLink size={11} aria-hidden="true" className="shrink-0" />
    </a>
  );
}
