import { describe, expect, it } from "vitest";

import { WaitingQueue } from "./waveform-queue.js";

/** A queue whose work is finished by hand, with a record of what it did. */
function harness() {
  const log: string[] = [];
  const signals = new Map<string, AbortSignal>();
  let finish: (() => void) | null = null;
  const queue = new WaitingQueue((key, signal) => {
    log.push(key);
    signals.set(key, signal);
    return new Promise((resolve) => (finish = resolve));
  });
  return {
    queue,
    log,
    signal: (key: string) => signals.get(key)!,
    /** Lets the running piece finish, and the next one start. */
    finish: async () => {
      finish?.();
      await new Promise((wake) => setTimeout(wake, 0));
    },
  };
}

describe("a queue somebody has to be waiting in", () => {
  it("does one piece at a time, in the order they were asked for", async () => {
    const { queue, log, finish } = harness();
    for (const key of ["a", "b", "c"]) queue.want(key);

    expect(log).toEqual(["a"]);
    await finish();
    expect(log).toEqual(["a", "b"]);
    await finish();
    expect(log).toEqual(["a", "b", "c"]);
  });

  it("does a piece once however many are waiting for it", async () => {
    const { queue, log, finish } = harness();
    queue.want("a");
    queue.want("a");
    queue.want("b");
    queue.want("b");
    await finish();
    await finish();

    expect(log).toEqual(["a", "b"]);
  });

  it("drops a piece nobody is waiting for any more", async () => {
    const { queue, log, finish } = harness();
    queue.want("a");
    const leave = queue.want("b");
    queue.want("c");
    leave();
    await finish();

    expect(log).toEqual(["a", "c"]);
  });

  it("keeps a piece while one of two is still waiting, and leaving twice counts once", async () => {
    const { queue, log, finish, signal } = harness();
    const leave = queue.want("a");
    queue.want("a");
    leave();
    leave();
    expect(signal("a").aborted).toBe(false);

    const leaveB = queue.want("b");
    queue.want("b");
    leaveB();
    await finish();
    expect(log).toEqual(["a", "b"]);
  });

  it("cancels the running piece, and waits for it to let go before the next", async () => {
    const { queue, log, finish, signal } = harness();
    const leave = queue.want("a");
    queue.want("b");
    leave();

    expect(signal("a").aborted).toBe(true);
    expect(log).toEqual(["a"]);
    await finish();
    expect(log).toEqual(["a", "b"]);
  });

  it("starts a cancelled piece again when it is asked for again", async () => {
    const { queue, log, finish, signal } = harness();
    const leave = queue.want("a");
    leave();
    queue.want("a");
    await finish();

    expect(log).toEqual(["a", "a"]);
    expect(signal("a").aborted).toBe(false);
  });

  it("puts what is wanted first ahead of the rest, without interrupting", async () => {
    const { queue, log, finish, signal } = harness();
    for (const key of ["a", "b", "c"]) queue.want(key);
    // Already in line, and now in more of a hurry.
    queue.want("c", true);
    expect(signal("a").aborted).toBe(false);
    await finish();
    await finish();
    await finish();

    expect(log).toEqual(["a", "c", "b"]);
  });
});
