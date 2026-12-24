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
    const [first, second] = await Promise.all([one.askForTurn(), two.askForTurn()]);
    expect(first?.isMine()).toBe(true);
    expect(second).toBeNull();
  });

  it("is over a while after the song was sent, or as soon as it did not start", async () => {
    const [one, two] = [await openTab(), await openTab()];
    const first = await one.askForTurn();
    one.songSent();
    await vi.advanceTimersByTimeAsync(one.TURN_MS - 1);
    expect(await two.askForTurn()).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(first?.isMine()).toBe(false);

    const second = await two.askForTurn();
    two.songSent();
    two.songRefused();
    await settle();
    expect(second?.isMine()).toBe(false);
    expect(await one.askForTurn()).not.toBeNull();
  });

  it("lasts for as long as Spotify takes to say what is on, and is given back when that is something", async () => {
    const [one, two] = [await openTab(), await openTab()];
    const turn = await one.askForTurn();
    await vi.advanceTimersByTimeAsync(one.TURN_MS * 3);
    expect(turn?.isMine()).toBe(true);
    expect(await two.askForTurn()).toBeNull();

    turn?.end();
    await settle();
    expect(await two.askForTurn()).not.toBeNull();
  });

  it("goes to whoever presses, and the tab that had it knows", async () => {
    const [one, two] = [await openTab(), await openTab()];
    const turn = await one.askForTurn();
    two.takeTurn();
    await settle();
    expect(turn?.isMine()).toBe(false);
    // The turn that was taken has no say in the one there is now, which runs from the press.
    turn?.end();
    one.songRefused();
    await settle();
    expect(await one.askForTurn()).toBeNull();
    await vi.advanceTimersByTimeAsync(one.TURN_MS);
    expect(await one.askForTurn()).not.toBeNull();
  });

  it("is the press's when both are made in one tab, whatever becomes of the other", async () => {
    const [one, two] = [await openTab(), await openTab()];
    const asked = one.askForTurn();
    one.takeTurn();
    (await asked)?.end();
    await settle();
    expect(await two.askForTurn()).toBeNull();
  });

  it("is not kept from the tab that has it already", async () => {
    const one = await openTab();
    one.takeTurn();
    await settle();
    expect((await one.askForTurn())?.isMine()).toBe(true);
  });

  it("is everybody's where a browser has no locks", async () => {
    vi.stubGlobal("navigator", {});
    const one = await openTab();
    expect((await one.askForTurn())?.isMine()).toBe(true);
  });
});
