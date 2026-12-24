/**
 * Reduces one song's audio to its shape, off the page's own thread: it is tens
 * of millions of samples, and would hold up a frame or ten.
 *
 * Made for one song and stopped when it has answered, which is also what gives
 * the song's audio back at once rather than whenever memory is next tidied.
 */

import { reduceShape } from "./waveform-peaks.js";

export interface ReduceRequest {
  readonly channels: readonly Float32Array[];
  readonly seconds: number;
}

self.onmessage = ({ data }: MessageEvent<ReduceRequest>) => {
  self.postMessage(reduceShape(data.channels, data.seconds));
};
