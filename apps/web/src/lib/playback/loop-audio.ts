/**
 * The songs of a loop, decoded and held in memory.
 *
 * An `<audio>` element cannot be told to be at a place at a time, only to go
 * there, which it does when it has got there. A decoded song can: it is started
 * on the audio clock, to the sample. So a loop of files is played from memory.
 *
 * Only the part of each song that the loop has, and a little either side for
 * the loop to be adjusted in. A minute is 23 MB, so a loop with more than
 * `MOST_SECONDS` of audio in it is not held, and goes round on the page's clock
 * (`files-player.ts`).
 */

import { audioBytes } from "../waveform-audio.js";
import { LONGEST_MINUTES } from "../waveform-library.js";

/** The most audio held at once, over all the songs of a loop: about 115 MB. */
export const MOST_SECONDS = 5 * 60;
/** Held either side of what is heard, so that moving the loop's ends does not send for it again. */
const MARGIN_SECONDS = 8;

/** A stretch of a song, in the song's own time. */
export interface Stretch {
  readonly trackId: string;
  readonly fromSeconds: number;
  readonly untilSeconds: number;
}

/** A stretch that is in memory. */
export interface Clip extends Stretch {
  readonly buffer: AudioBuffer;
}

/** Decodes a whole file, at the rate it will be played at. */
export type DecodeFile = (
  trackId: string,
  sampleRate: number,
  signal: AbortSignal,
) => Promise<AudioBuffer>;

export const decodeFrom =
  (urlFor: (trackId: string) => string): DecodeFile =>
  async (trackId, sampleRate, signal) => {
    const bytes = await audioBytes(urlFor(trackId), signal);
    return new OfflineAudioContext(1, 1, sampleRate).decodeAudioData(bytes);
  };

/** Copies a stretch out of a decoded file, so that the rest can be let go of. */
function cut(
  whole: AudioBuffer,
  { trackId, fromSeconds, untilSeconds }: Stretch,
  context: BaseAudioContext,
): Clip {
  const { sampleRate, numberOfChannels } = whole;
  const first = Math.max(0, Math.floor((fromSeconds - MARGIN_SECONDS) * sampleRate));
  const end = Math.min(whole.length, Math.ceil((untilSeconds + MARGIN_SECONDS) * sampleRate));
  const buffer = context.createBuffer(numberOfChannels, Math.max(1, end - first), sampleRate);
  for (let channel = 0; channel < numberOfChannels; channel += 1) {
    buffer.copyToChannel(whole.getChannelData(channel).subarray(first, end), channel);
  }
  return {
    trackId,
    buffer,
    fromSeconds: first / sampleRate,
    // A file that is over sooner than the library has it is all there is of it.
    untilSeconds: end === whole.length ? Number.POSITIVE_INFINITY : end / sampleRate,
  };
}

const covers = (held: Stretch, wanted: Stretch): boolean =>
  held.fromSeconds <= wanted.fromSeconds && held.untilSeconds >= wanted.untilSeconds;

export class LoopAudio {
  private readonly clips = new Map<string, Clip>();
  /** Not tried again for this loop: a file that will not decode never will. */
  private readonly failed = new Set<string>();
  private loading: { readonly trackId: string; readonly abort: AbortController } | null = null;
  /** What was last asked for, which may not be what it was when a file was sent for. */
  private wanted: readonly Stretch[] = [];

  constructor(private readonly decode: DecodeFile) {}

  /**
   * Sees to it that these are held, and nothing else is, one file at a time.
   * Answers with them once they all are, and null until then or when they
   * cannot be.
   */
  hold(
    wanted: readonly Stretch[],
    context: BaseAudioContext,
  ): ReadonlyMap<string, Clip> | null {
    const seconds = wanted.reduce((sum, each) => sum + each.untilSeconds - each.fromSeconds, 0);
    this.wanted = wanted;
    const isTooMuch =
      seconds > MOST_SECONDS || wanted.some((each) => each.untilSeconds > LONGEST_MINUTES * 60);
    if (isTooMuch || wanted.some(({ trackId }) => this.failed.has(trackId))) {
      this.clear(false);
      return null;
    }
    for (const trackId of this.clips.keys()) {
      if (!wanted.some((each) => each.trackId === trackId)) this.clips.delete(trackId);
    }
    const missing = wanted.find((each) => {
      const held = this.clips.get(each.trackId);
      return held === undefined || !covers(held, each);
    });
    if (missing === undefined) {
      this.stopLoading();
      return this.clips;
    }
    const isComing =
      this.loading !== null && wanted.some(({ trackId }) => trackId === this.loading!.trackId);
    if (!isComing) this.load(missing.trackId, context);
    return null;
  }

  private load(trackId: string, context: BaseAudioContext): void {
    this.stopLoading();
    const loading = { trackId, abort: new AbortController() };
    this.loading = loading;
    this.decode(trackId, context.sampleRate, loading.abort.signal).then(
      (whole) => {
        if (this.loading !== loading) return;
        this.loading = null;
        const stretch = this.wanted.find((each) => each.trackId === trackId);
        if (stretch !== undefined) this.clips.set(trackId, cut(whole, stretch, context));
      },
      () => {
        if (this.loading !== loading) return;
        this.loading = null;
        this.failed.add(trackId);
      },
    );
  }

  private stopLoading(): void {
    this.loading?.abort.abort();
    this.loading = null;
  }

  /** Lets go of everything. A file that would not decode may be tried again after it. */
  clear(isOver = true): void {
    this.stopLoading();
    this.clips.clear();
    if (isOver) this.failed.clear();
  }
}
