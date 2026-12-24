/**
 * A timer on a thread of its own, for `ticker.ts`: a browser slows the timers
 * of a tab nobody is looking at, and leaves a worker's alone.
 *
 * Told how often to post, in milliseconds, or null to stop.
 */

let timer: ReturnType<typeof setInterval> | undefined;

self.onmessage = ({ data }: MessageEvent<number | null>) => {
  clearInterval(timer);
  timer = data === null ? undefined : setInterval(() => self.postMessage(null), data);
};
