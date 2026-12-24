import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as SpotifyTurn from "./spotify-turn.js";

/** One browser's locks, as far as they are used here: one name, and nobody queues. */
function fakeLocks() {
  let held: { steal: (error: Error) => void } | null = null;
  return {
    async request(
      _name: string,
      options: { ifAvailable?: boolean; steal?: boolean },
      callback: (lock: object | null) => unknown,
    ): Promise<unknown> {
      await Promise.resolve();
      if (held !== null) {
        if (options.steal !== true) return callback(null);
        held.steal(new DOMException("taken", "AbortError"));
      }
      return new Promise((resolve, reject) => {
        const mine = { steal: reject };
        held = mine;
        void Promise.resolve(callback({})).then((value) => {
          if (held === mine) held = null;
          resolve(value);
        });
      });
    },
  };
}

/** Each tab has the module to itself. */
async function openTab(): Promise<typeof SpotifyTurn> {
  vi.resetModules();
  return import("./spotify-turn.js");
}
const settle = () => vi.advanceTimersByTimeAsync(1);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("navigator", { locks: fakeLocks() });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("whose turn it is to start a song", () => {
  it("is one tab's of the two that ask at once", async () => {
    const [one, two] = [await openTab(), await openTab()];
    expect(await Promise.all([one.askForTurn(), two.askForTurn()])).toEqual([true, false]);
    expect([one.hasTurn(), two.hasTurn()]).toEqual([true, false]);
  });

  it("is over after a while, or as soon as nothing came of the start", async () => {
    const [one, two] = [await openTab(), await openTab()];
    await one.askForTurn();
    await vi.advanceTimersByTimeAsync(one.TURN_MS - 1);
    expect(await two.askForTurn()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(one.hasTurn()).toBe(false);
    expect(await two.askForTurn()).toBe(true);

    two.endTurn();
    await settle();
    expect(two.hasTurn()).toBe(false);
    expect(await one.askForTurn()).toBe(true);
  });

  it("goes to whoever presses, and the tab that had it knows", async () => {
    const [one, two] = [await openTab(), await openTab()];
    await one.askForTurn();
    two.takeTurn();
    await settle();
    expect([one.hasTurn(), two.hasTurn()]).toEqual([false, true]);
    // The turn that was taken runs out, and has no say in the one there is now.
    one.endTurn();
    await settle();
    expect(await one.askForTurn()).toBe(false);
  });

  it("is not kept from the tab that has it already", async () => {
    const one = await openTab();
    one.takeTurn();
    await settle();
    expect(await one.askForTurn()).toBe(true);
    expect(one.hasTurn()).toBe(true);
  });

  it("is everybody's where a browser has no locks", async () => {
    vi.stubGlobal("navigator", {});
    const one = await openTab();
    expect(await one.askForTurn()).toBe(true);
    expect(one.hasTurn()).toBe(true);
  });
});
