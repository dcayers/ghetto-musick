/**
 * A song's shape: how loud it is from one moment to the next.
 *
 * All pure. `reducePeaks` turns decoded audio into a fixed number of buckets
 * once per file, `resamplePeaks` turns those into the bars a given width has
 * room for, and `barsPath` turns the bars into one SVG path.
 *
 * Two numbers are kept per bucket. The peak is the loudest sample in it, and
 * the RMS is its average power. In modern masters the peak is close to full
 * level nearly everywhere, so on its own it draws a breakdown and a drop as
 * the same solid block. The RMS is what tells them apart.
 */

/**
 * Buckets per file. The closest zoom of the timeline is 8 px a second, so a
 * song at the length limit is 7,200 px wide there, and this is still more than
 * one bucket for each bar drawn.
 */
export const PEAK_BUCKETS = 4096;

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
  const buckets = peaks.peak.length;
  const span = spanSeconds !== null && spanSeconds > 0 ? spanSeconds : peaks.seconds;
  const bucketsPerBar = peaks.seconds > 0 ? (buckets * span) / peaks.seconds / bars : 0;
  const peak: number[] = [];
  const rms: number[] = [];

  for (let bar = 0; bar < bars; bar += 1) {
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
