import { memo, useMemo } from "react";

import { BarStrokes, Waveform, waveformTint } from "../primitives.js";
import { usePartInView } from "./in-view.js";
import { useFineShape, useWaveform } from "../../lib/waveform-hook.js";
import { PEAK_BUCKETS, resampleStretch } from "../../lib/waveform-peaks.js";
import { peaksAreInvented, type WorkspaceTrack } from "../../lib/workspace-data.js";

/**
 * A song no wider than this is drawn whole. It is a window or two, and the
 * drawing is then never made again, whatever is scrolled or trimmed.
 */
const WHOLE_UP_TO_PX = 3000;
/** From one bar to the next in a wider one: each stands for two pixels of music. */
const PITCH_PX = 2;
const VIEW_HEIGHT = 20;
/** The band that stands in for the shape of a wide song: as high as a quiet stretch of one. */
const BAND_HEIGHT = 6;

/**
 * Bars for a clip's width, in steps rather than continuously. The peaks are
 * generated per count, so a count that followed the width would redraw a
 * different shape at every step of a zoom.
 */
function waveformBars(width: number): number {
  return width < 120 ? 24 : width < 320 ? 48 : width < 900 ? 96 : width < 1800 ? 192 : 512;
}

/**
 * The waveform, kept from re-rendering while a mix or an edge is dragged:
 * every clip after it moves on every step, and none of them changes shape.
 */
const WholeWaveform = memo(Waveform);

/**
 * A song's whole shape at the timeline's scale, for a box that shows part of
 * it. `left` is where its first second falls in that box, so a trim slides the
 * box over the shape and the shape itself is never drawn again.
 *
 * `x` is where the box is on the lanes. A song that is wider than a window or
 * two is drawn no further than it can be seen.
 */
export function SongWaveform({
  track,
  x,
  left,
  width,
  isSelected = false,
}: {
  track: WorkspaceTrack;
  x: number;
  left: number;
  width: number;
  isSelected?: boolean;
}) {
  const color = isSelected ? "var(--color-waveform-active)" : undefined;
  if (width > WHOLE_UP_TO_PX) {
    return <WideWaveform track={track} x={x} left={left} width={width} color={color} />;
  }
  return (
    <span className="absolute inset-y-0 flex items-center" style={{ left, width }}>
      <WholeWaveform
        trackId={track.id}
        bars={waveformBars(width)}
        energy={track.energy}
        muted={peaksAreInvented(track.source)}
        className="h-full max-h-9"
        {...(color === undefined ? {} : { color })}
      />
    </span>
  );
}

function WideWaveform({
  track,
  x,
  left,
  width,
  color,
}: {
  track: WorkspaceTrack;
  x: number;
  left: number;
  width: number;
  color: string | undefined;
}) {
  const part = usePartInView(x + left, width);
  return part === null ? null : (
    <span className="absolute inset-y-0 flex items-center" style={{ left }}>
      <Stretch
        trackId={track.id}
        energy={track.energy}
        isInvented={peaksAreInvented(track.source)}
        color={color}
        width={width}
        from={part.from}
        to={part.to}
      />
    </span>
  );
}

/**
 * Some of a song's shape, from one pixel of its whole width to another.
 *
 * As `Waveform` draws it: the same box and the same height, and the shape it
 * has stretched until the finer one is there.
 *
 * Not the placeholder, though, until the file has been read or where there is
 * none. Its bars would be as wide as a beat here, beside lines for the beats,
 * and look like something in the music. A plain band is what is known: that
 * there is a song.
 */
const Stretch = memo(function Stretch({
  trackId,
  energy,
  isInvented,
  color,
  width,
  from,
  to,
}: {
  trackId: string;
  energy: number | null;
  /** True where there is no local file, so the shape can only be a placeholder. */
  isInvented: boolean;
  color: string | undefined;
  /** Of the whole song. */
  width: number;
  from: number;
  to: number;
}) {
  const { ref, state, spanSeconds } = useWaveform(trackId, !isInvented, "read");
  const bars = width / PITCH_PX;
  const fine = useFineShape(trackId, ref, !isInvented && bars > PEAK_BUCKETS);
  const peaks = !isInvented && state.status === "ready" ? (fine ?? state.peaks) : null;
  const isDim = isInvented || state.status === "failed";
  const fill = color ?? waveformTint(energy, isDim);

  // Whole bars, counted from the start of the song, so that they do not change
  // as it is scrolled.
  const first = Math.floor(from / PITCH_PX);
  const last = Math.ceil(to / PITCH_PX);
  const levels = useMemo(
    () => (peaks === null ? null : resampleStretch(peaks, { from: first, to: last }, bars, spanSeconds)),
    [peaks, first, last, bars, spanSeconds],
  );
  return (
    <svg
      ref={ref}
      viewBox={`0 0 ${(last - first) * 2} ${VIEW_HEIGHT}`}
      preserveAspectRatio="none"
      className="absolute h-full max-h-9"
      style={{ left: first * PITCH_PX, width: (last - first) * PITCH_PX }}
      aria-hidden="true"
      data-peaks={levels === null ? "placeholder" : "real"}
      data-fine={levels !== null && fine !== null ? "" : undefined}
    >
      {levels === null ? (
        <rect
          y={(VIEW_HEIGHT - BAND_HEIGHT) / 2}
          width="100%"
          height={BAND_HEIGHT}
          fill={fill}
          opacity={0.4}
        />
      ) : (
        <BarStrokes levels={levels} height={VIEW_HEIGHT} color={fill} />
      )}
    </svg>
  );
});
