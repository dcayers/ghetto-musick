/**
 * A song's shape: how loud it is from one moment to the next.
 *
 * All pure. `reduceShape` turns decoded audio into buckets once per file, a
 * fixed number for the whole song and a finer lot for looking at it closely.
 * `resamplePeaks` turns those into the bars a given width has room for,
 * `resampleStretch` does it for a part of that width, and `barsPath` turns the
 * bars into one SVG path.
 *
 * Two numbers are kept per bucket. The peak is the loudest sample in it, and
 * the RMS is its average power. In modern masters the peak is close to full
 * level nearly everywhere, so on its own it draws a breakdown and a drop as
 * the same solid block. The RMS is what tells them apart.
 */

/**
 * Buckets per file: more than one for each bar of a song that is drawn whole,
 * wherever that is. It is little enough (8 KB) to keep for every song there is.
 */
export const PEAK_BUCKETS = 4096;

/**
 * Buckets a second of the finer shape, for a song that is drawn wider than any
 * window: one for each pixel as close as the timeline zooms. (A test holds it to
 * `MAX_PX_PER_SECOND`, which would bring half the timeline into the worker.) Six
 * minutes are 52 KB, so it is kept for the songs that were looked at last and
 * not for all of them.
 */
export const FINE_BUCKETS_PER_SECOND = 72;

/**
 * The quietest a file's loudest moment may be and still fill the height. Below
 * it (-20 dB) the file stays small, because blowing up near-silence would draw
 * its noise as though it were music.
 */
const QUIETEST_FULL_HEIGHT = 0.1;

export interface Peaks {
  /** The file's own length, which can differ from what the library says. */
  readonly seconds: number;
  /** Loudest sample in each bucket, 0–255, where 255 is the file's loudest. */
  readonly peak: Uint8Array;
  /** Average power in each bucket on the same scale, so never above the peak. */
  readonly rms: Uint8Array;
}

/**
 * Reduces decoded audio to buckets. Every channel counts: a sound on one side
 * only is still a sound.
 *
 * A file with fewer samples than buckets gets one bucket for each sample, and
 * one with none gets no buckets.
 */
export function reducePeaks(
  channels: readonly Float32Array[],
  seconds: number,
  buckets: number = PEAK_BUCKETS,
): Peaks {
  const length = channels[0]?.length ?? 0;
  const count = Math.min(buckets, length);
  const loudest = new Float32Array(count);
  const power = new Float32Array(count);

  for (let bucket = 0; bucket < count; bucket += 1) {
    const from = Math.floor((bucket * length) / count);
    const to = Math.floor(((bucket + 1) * length) / count);
    let max = 0;
    let sum = 0;
    for (const channel of channels) {
      for (let index = from; index < to; index += 1) {
        const sample = channel[index]!;
        const size = sample < 0 ? -sample : sample;
        if (size > max) max = size;
        sum += sample * sample;
      }
    }
    loudest[bucket] = max;
    power[bucket] = Math.sqrt(sum / ((to - from) * channels.length));
  }

  // One gain for both, so the RMS keeps its place inside the peak.
  const top = loudest.reduce((max, value) => Math.max(max, value), 0);
  const scale = 255 / Math.max(top, QUIETEST_FULL_HEIGHT);
  const quantise = (values: Float32Array) =>
    Uint8Array.from(values, (value) => Math.min(255, Math.round(value * scale)));
  return { seconds, peak: quantise(loudest), rms: quantise(power) };
}

/** What one decode of a file is worth keeping. */
export interface Shape {
  readonly peaks: Peaks;
  /** The same audio in more buckets, or the same ones for a song too short to have more. */
  readonly fine: Peaks;
}

/**
 * Both at once, while the audio is there: decoding it is what costs. The gain
 * is worked out from the loudest sample of the file in both, so that a song
 * keeps its height when the finer one takes the other's place.
 */
export function reduceShape(channels: readonly Float32Array[], seconds: number): Shape {
  const peaks = reducePeaks(channels, seconds);
  const buckets = Math.ceil(seconds * FINE_BUCKETS_PER_SECOND);
  return {
    peaks,
    fine: buckets > PEAK_BUCKETS ? reducePeaks(channels, seconds, buckets) : peaks,
  };
}

/** The bars of a drawn waveform, 0–1. */
export interface Bars {
  readonly peak: readonly number[];
  readonly rms: readonly number[];
}

/**
 * The shape as this many bars across `spanSeconds`.
 *
 * The span is what the drawing's width stands for, which is the library's
 * length for the song. Where that is not the file's own length, each bar still
 * shows the audio at its own time, and time past the end of the file is
 * silence. Null is a song whose length the library does not know: the file is
 * drawn across the whole width.
 */
export function resamplePeaks(peaks: Peaks, bars: number, spanSeconds: number | null): Bars {
  return resampleStretch(peaks, { from: 0, to: bars }, bars, spanSeconds);
}

/**
 * Some of those bars, from one to another. They are the same ones whatever part
 * of the song is asked for, so a part that is scrolled into meets the last
 * without a seam.
 */
export function resampleStretch(
  peaks: Peaks,
  { from: firstBar, to: endBar }: { readonly from: number; readonly to: number },
  bars: number,
  spanSeconds: number | null,
): Bars {
  const buckets = peaks.peak.length;
  const span = spanSeconds !== null && spanSeconds > 0 ? spanSeconds : peaks.seconds;
  const bucketsPerBar = peaks.seconds > 0 ? (buckets * span) / peaks.seconds / bars : 0;
  const peak: number[] = [];
  const rms: number[] = [];

  for (let bar = firstBar; bar < endBar; bar += 1) {
    const from = Math.floor(bar * bucketsPerBar);
    // At least one bucket each, for a width with more bars than buckets.
    const to = Math.min(buckets, Math.max(from + 1, Math.floor((bar + 1) * bucketsPerBar)));
    let max = 0;
    let sum = 0;
    for (let index = from; index < to; index += 1) {
      max = Math.max(max, peaks.peak[index]!);
      sum += peaks.rms[index]! ** 2;
    }
    peak.push(max / 255);
    rms.push(to > from ? Math.sqrt(sum / (to - from)) / 255 : 0);
  }
  return { peak, rms };
}

/** Distance between the bars of a drawn waveform, on screen. */
const BAR_PITCH_PX = 3;

/** How many bars a width has room for. */
export function barsForWidth(widthPx: number): number {
  return Math.min(PEAK_BUCKETS, Math.max(1, Math.round(widthPx / BAR_PITCH_PX)));
}

/**
 * Bars as one path of vertical strokes about the middle of `height`, each two
 * units along from the last.
 *
 * One path and not one element per bar: a zoomed-in clip has a thousand bars,
 * and a timeline has dozens of clips.
 */
export function barsPath(levels: readonly number[], height: number): string {
  const middle = height / 2;
  // Clear of the edge by the round cap of the stroke.
  const reach = middle - 1;
  let path = "";
  for (const [index, level] of levels.entries()) {
    const half = level * reach;
    path += `M${index * 2 + 1} ${(middle - half).toFixed(2)}V${(middle + half).toFixed(2)}`;
  }
  return path;
}
