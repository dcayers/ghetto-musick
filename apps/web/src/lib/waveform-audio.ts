/**
 * Getting from a track's file to its peaks, with the browser's own parts: the
 * audio route, Web Audio's decoder, and a worker.
 */

import { WaveformError, type FileFacts } from "./waveform-library.js";
import type { Peaks } from "./waveform-peaks.js";
import type { ReduceRequest } from "./waveform-worker.js";

/** Sends for a track's audio, or says why there is none in the words the shapes use. */
async function fetchAudio(url: string, init: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { credentials: "include", ...init });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new WaveformError("unreachable");
  }
  if (response.ok) return response;
  if (response.status !== 404) throw new WaveformError("unreachable");
  const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
  const isNotAudio = String(body?.message).includes("not an audio file");
  throw new WaveformError(isNotAudio ? "unreadable" : "missing");
}

/** The size and date of the file, for the price of its first byte. */
export async function audioFacts(url: string, signal: AbortSignal): Promise<FileFacts> {
  const response = await fetchAudio(url, { signal, headers: { Range: "bytes=0-0" } });
  const size = /\/(\d+)$/.exec(response.headers.get("content-range") ?? "")?.[1];
  // Without both there is nothing to know the file by.
  const modified = response.headers.get("last-modified");
  if (size === undefined || modified === null) throw new WaveformError("unreachable");
  return { sizeBytes: Number(size), modified };
}

export async function audioBytes(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetchAudio(url, { signal });
  try {
    return await response.arrayBuffer();
  } catch (error) {
    if (signal.aborted) throw error;
    throw new WaveformError("unreachable");
  }
}

/** How long the file is, from its header: the browser fetches only as much as it needs. */
export function audioSeconds(url: string, signal: AbortSignal): Promise<number> {
  const audio = new Audio();
  return new Promise<number>((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    audio.addEventListener("loadedmetadata", () => {
      if (Number.isFinite(audio.duration)) resolve(audio.duration);
      else reject(new WaveformError("unreadable"));
    });
    audio.addEventListener("error", () => reject(new WaveformError("unreadable")));
    audio.preload = "metadata";
    audio.src = url;
  }).finally(() => {
    // Stops it fetching.
    audio.removeAttribute("src");
    audio.load();
  });
}

/**
 * The rate files are decoded at. Nearly all music is at this rate already, and
 * then there is nothing to convert. A lower rate saves no memory: the file is
 * decoded at its own rate first, and converting it takes longer than decoding.
 */
const DECODE_RATE = 44_100;

/** Decodes a whole file and reduces it. */
export async function analyseAudio(bytes: ArrayBuffer): Promise<Peaks> {
  // An offline context, because it decodes without a press of anything and is
  // never something the page could play through.
  const context = new OfflineAudioContext(1, 1, DECODE_RATE);
  const audio = await context.decodeAudioData(bytes);
  const channels = Array.from({ length: audio.numberOfChannels }, (_, index) =>
    audio.getChannelData(index),
  );
  return reduceInWorker({ channels, seconds: audio.duration });
}

function reduceInWorker(request: ReduceRequest): Promise<Peaks> {
  const worker = new Worker(new URL("./waveform-worker.ts", import.meta.url), { type: "module" });
  return new Promise<Peaks>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<Peaks>) => resolve(data);
    worker.onerror = () => reject(new WaveformError("unreadable"));
    try {
      // Handed over rather than copied, or the song would be in memory twice.
      worker.postMessage(
        request,
        request.channels.map((channel) => channel.buffer as ArrayBuffer),
      );
    } catch {
      // Safari does not let go of a decoded file's samples.
      worker.postMessage(request);
    }
  }).finally(() => worker.terminate());
}
