import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Ticker, type TickWorker } from "./ticker.js";

/** A worker that posts when the test says so. */
class FakeWorker implements TickWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  readonly told: Array<number | null> = [];
  postMessage(everyMs: number | null): void {
    this.told.push(everyMs);
  }
  post(): void {
    this.onmessage?.({} as MessageEvent);
  }
  fail(): void {
    this.onerror?.({} as ErrorEvent);
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
});
afterEach(() => {
  vi.useRealTimers();
});

function harness(worker: FakeWorker | null = new FakeWorker()) {
  const createWorker = vi.fn(() => worker);
  return { ticker: new Ticker({ createWorker }), createWorker, worker: worker!, tick: vi.fn() };
}

describe("Ticker", () => {
  it("ticks by the page's own timer until the worker is heard from", () => {
    const { ticker, worker, tick } = harness();
    ticker.start(tick, 50);
    expect(worker.told).toEqual([50]);
    vi.advanceTimersByTime(100);
    expect(tick).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(40);
    worker.post();
    expect(tick).toHaveBeenCalledTimes(3);
    // The page's timer has been let go of: only the worker ticks now.
    vi.advanceTimersByTime(1000);
    expect(tick).toHaveBeenCalledTimes(3);
    worker.post();
    expect(tick).toHaveBeenCalledTimes(4);
  });

  it("answers a pile of messages with one tick", () => {
    const { ticker, worker, tick } = harness();
    ticker.start(tick, 50);
    vi.advanceTimersByTime(45);
    worker.post();
    tick.mockClear();
    vi.advanceTimersByTime(1000);
    for (let n = 0; n < 20; n += 1) worker.post();
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it("stops, whatever is still on its way", () => {
    const { ticker, worker, tick } = harness();
    const stop = ticker.start(tick, 50);
    stop();
    expect(worker.told).toEqual([50, null]);
    vi.advanceTimersByTime(1000);
    worker.post();
    expect(tick).not.toHaveBeenCalled();
  });

  it("keeps one worker for every run", () => {
    const { ticker, createWorker, worker, tick } = harness();
    ticker.start(tick, 50)();
    ticker.start(tick, 50);
    expect(createWorker).toHaveBeenCalledTimes(1);
    expect(worker.told).toEqual([50, null, 50]);
    vi.advanceTimersByTime(20);
    worker.post();
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it("goes on by the page's timer when the worker fails, and in a browser with none", () => {
    const failing = harness();
    failing.ticker.start(failing.tick, 50);
    vi.advanceTimersByTime(20);
    failing.worker.post();
    failing.worker.fail();
    vi.advanceTimersByTime(100);
    expect(failing.tick).toHaveBeenCalledTimes(3);

    const without = harness(null);
    without.ticker.start(without.tick, 50);
    vi.advanceTimersByTime(100);
    expect(without.tick).toHaveBeenCalledTimes(2);
  });
});
