/**
 * What makes the transport's clock be read, twenty times a second, whether or
 * not anybody is looking at the tab.
 *
 * A page's own timers will not do. In a hidden tab that makes no sound, and a
 * set on Spotify makes none, Chromium runs them once a second, and after five
 * minutes once a minute (measured in ADR-0014, amendment of 2026-12-24). Every
 * command to Spotify waits for a tick, so an out point or a change of song
 * would come that much late. A dedicated worker's timers are not slowed.
 *
 * A tick only says "look at the clock". How much time has passed is read from
 * the clock and never counted from ticks, so one that is late or left out
 * costs nothing but its lateness.
 */

/** As much of a `Worker` as is used here. */
export interface TickWorker {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(everyMs: number | null): void;
}

export interface TickerOptions {
  /** Makes the worker, or answers null where there are none. Called once. */
  readonly createWorker?: () => TickWorker | null;
  /** Milliseconds, monotonic. */
  readonly now?: () => number;
}

function createTickWorker(): TickWorker | null {
  if (typeof Worker === "undefined") return null;
  try {
    return new Worker(new URL("./tick-worker.ts", import.meta.url), { type: "module" });
  } catch {
    // Refused by a content policy, say. The page's own timer still runs.
    return null;
  }
}

export class Ticker {
  private worker: TickWorker | null | undefined;
  private readonly createWorker: () => TickWorker | null;
  private readonly now: () => number;

  constructor(options: TickerOptions = {}) {
    this.createWorker = options.createWorker ?? createTickWorker;
    this.now = options.now ?? (() => performance.now());
  }

  /** Calls `tick` every so often until the returned function is called. */
  start(tick: () => void, everyMs: number): () => void {
    let isOn = true;
    let last = this.now();
    const step = () => {
      // A page held up for a second has twenty messages waiting when it comes
      // back, and one look at the clock answers them all.
      if (!isOn || this.now() - last < everyMs / 5) return;
      tick();
      last = this.now();
    };

    // The page's timer runs until the worker is heard from. It takes a moment
    // to load, and one that never does leaves things as they were.
    let timer: ReturnType<typeof setInterval> | null = setInterval(step, everyMs);
    const stopTimer = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };

    if (this.worker === undefined) this.worker = this.createWorker();
    const { worker } = this;
    if (worker !== null) {
      worker.onmessage = () => {
        if (isOn) stopTimer();
        step();
      };
      worker.onerror = () => {
        this.worker = null;
        if (isOn) timer ??= setInterval(step, everyMs);
      };
      worker.postMessage(everyMs);
    }

    return () => {
      isOn = false;
      stopTimer();
      worker?.postMessage(null);
    };
  }
}
