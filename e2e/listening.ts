import type { Page } from "@playwright/test";

/**
 * Hearing what the page plays, for specs that ask whether a song is on.
 *
 * Nobody listens to an end-to-end run, so the speakers are stood in for:
 * `connect` is wrapped so that whatever the app sends to them also goes to an
 * analyser. The songs of `AUDIO_TRACKS` are made of pure tones, so which song
 * is heard, and how much of it, is a number.
 */

/** What the init script leaves on the page. */
interface Heard {
  contexts: AudioContext[];
  tap: AnalyserNode | null;
}

/**
 * Records every context the page makes, and listens in on what it plays.
 * Runs in the page, before any of its scripts: hand it to `addInitScript`.
 */
export function listenIn(): void {
  const heard: Heard = { contexts: [], tap: null };
  (window as unknown as { __heard: Heard }).__heard = heard;
  const Native = window.AudioContext;
  window.AudioContext = class extends Native {
    constructor(options?: AudioContextOptions) {
      super(options);
      heard.contexts.push(this);
    }
  };
  const connect = AudioNode.prototype.connect as (this: AudioNode, ...args: unknown[]) => unknown;
  AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
    if (args[0] instanceof AudioDestinationNode && this.context instanceof Native) {
      if (heard.tap === null) {
        heard.tap = this.context.createAnalyser();
        heard.tap.fftSize = 8192;
        heard.tap.smoothingTimeConstant = 0;
      }
      connect.call(this, heard.tap);
    }
    return connect.apply(this, args);
  } as typeof AudioNode.prototype.connect;
}

/** How loud the page is playing each frequency right now, in dB. */
export function levelsAt(page: Page, frequencies: readonly number[]): Promise<number[]> {
  return page.evaluate((wanted) => {
    const { tap } = (window as unknown as { __heard: Heard }).__heard;
    if (tap === null) return wanted.map(() => -200);
    const bins = new Float32Array(tap.frequencyBinCount);
    tap.getFloatFrequencyData(bins);
    const width = tap.context.sampleRate / tap.fftSize;
    return wanted.map((hz) => {
      const near = Math.round(hz / width);
      // The two bins either side: a tone rarely lands on one exactly.
      return Math.max(-200, ...bins.slice(Math.max(0, near - 2), near + 3));
    });
  }, frequencies);
}

export const contextStates = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (window as unknown as { __heard: Heard }).__heard.contexts.map((context) => context.state),
  );

/** Audible, and gone. A quarter-level tone reads about -20 dB. */
export const HEARD = -40;
export const GONE = -70;
