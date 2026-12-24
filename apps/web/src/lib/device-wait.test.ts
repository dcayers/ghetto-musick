import { describe, expect, it } from "vitest";

import type { SpotifyDeviceList, SpotifyOpenDevice } from "./spotify-api.js";
import {
  DeviceWait,
  LONGEST_GAP_MS,
  LOOK_FOR_DEVICE_EVERY_MS,
  LOOK_FOR_DEVICE_MS,
  appearedSince,
  type FoundDevice,
} from "./device-wait.js";

const device = (ref: string | null, over: Partial<SpotifyOpenDevice> = {}): SpotifyOpenDevice => ({
  ref,
  name: `Name of ${ref}`,
  type: "Computer",
  isActive: false,
  isControllable: true,
  ...over,
});
const list = (...devices: SpotifyOpenDevice[]): SpotifyDeviceList => ({
  devices,
  defaultRef: devices.find((each) => each.isControllable)?.ref ?? null,
});

describe("a device that has appeared", () => {
  it("is one that was not there before", () => {
    expect(appearedSince([], list(device("mac")))).toEqual({
      ref: "mac",
      name: "Name of mac",
      isNew: true,
    });
  });

  it("is not one that was there, or the same Play would fail every few seconds", () => {
    expect(appearedSince([device("mac")], list(device("mac")))).toBeNull();
  });

  it("is one that was asleep and has been woken up", () => {
    const awake = list(device("mac", { isActive: true }));
    expect(appearedSince([device("mac")], awake)).toMatchObject({ ref: "mac", isNew: false });
    expect(appearedSince([device("mac", { isActive: true })], awake)).toBeNull();
  });

  it("is one that lets itself be controlled now and did not then", () => {
    const before = [device("mac", { isControllable: false })];
    expect(appearedSince(before, list(device("mac")))).toMatchObject({ ref: "mac" });
  });

  it("is never one that cannot be played on", () => {
    expect(
      appearedSince([], list(device("tv", { isControllable: false }), device(null))),
    ).toBeNull();
  });

  it("is the one Play would go to, when several appear at once", () => {
    const both = { devices: [device("phone"), device("mac")], defaultRef: "mac" };
    expect(appearedSince([], both)).toMatchObject({ ref: "mac" });
    expect(appearedSince([device("mac")], both)).toMatchObject({ ref: "phone" });
  });

  it("is the one the DJ chose and no other, while that is the choice", () => {
    expect(appearedSince([device("mac")], list(device("mac"), device("phone")), "mac")).toBeNull();
  });
});

/** The wait on a clock that is moved by hand, with a Spotify that is asked by hand. */
function harness() {
  let clock = 0;
  let timers: { at: number; callback: () => void }[] = [];
  const state = { answer: list() as SpotifyDeviceList | null };
  const looks: number[] = [];
  const found: FoundDevice[] = [];
  let ranOut = 0;
  const wait: DeviceWait = new DeviceWait({
    now: () => clock,
    after: (ms, callback) => {
      const timer = { at: clock + ms, callback };
      timers.push(timer);
      return () => {
        timers = timers.filter((each) => each !== timer);
      };
    },
    look: async () => {
      looks.push(clock / 1000);
      if (state.answer === null) throw new Error("turned away");
      wait.saw(state.answer);
    },
    onFound: (device) => found.push(device),
    onRanOut: () => {
      ranOut += 1;
    },
  });
  /** Lets time go by, a second at a time. */
  async function pass(seconds: number): Promise<void> {
    for (let second = 0; second < seconds; second += 1) {
      clock += 1000;
      const due = timers.filter((timer) => timer.at <= clock);
      timers = timers.filter((timer) => timer.at > clock);
      for (const timer of due) timer.callback();
      await Promise.resolve().then(() => undefined).then(() => undefined);
    }
  }
  return { wait, state, looks, found, pass, ranOut: () => ranOut, pending: () => timers.length };
}

const NOTHING_OPEN = { devices: [], chosenRef: null };

describe("waiting for a device", () => {
  it("looks every five seconds, finds the one that appears, and looks no more", async () => {
    const h = harness();
    h.wait.start(NOTHING_OPEN);
    await h.pass(11);
    expect(h.looks).toEqual([5, 10]);

    h.state.answer = list(device("mac"));
    await h.pass(30);
    expect(h.looks).toEqual([5, 10, 15]);
    expect(h.found).toEqual([{ ref: "mac", name: "Name of mac", isNew: true }]);
    expect(h.pending()).toBe(0);
  });

  it("gives up after three minutes and 35 looks", async () => {
    const h = harness();
    h.wait.start(NOTHING_OPEN);
    await h.pass(1000);
    expect(LOOK_FOR_DEVICE_MS / LOOK_FOR_DEVICE_EVERY_MS).toBe(36);
    expect(h.looks).toHaveLength(35);
    expect(h.ranOut()).toBe(1);
    expect(h.found).toEqual([]);
    expect(h.pending()).toBe(0);
  });

  it("asks less and less often while it is turned away, and as before once it is not", async () => {
    const h = harness();
    h.state.answer = null;
    h.wait.start(NOTHING_OPEN);
    await h.pass(120);
    expect(h.looks).toEqual([5, 15, 35, 75, 115]);
    expect(LONGEST_GAP_MS).toBe(40_000);

    h.state.answer = list();
    await h.pass(46);
    expect(h.looks.slice(5)).toEqual([155, 160, 165]);
  });

  it("does nothing more once it is stopped, not even with an answer on its way", async () => {
    const h = harness();
    h.wait.start(NOTHING_OPEN);
    await h.pass(6);
    h.wait.stop();
    h.state.answer = list(device("mac"));
    h.wait.saw(h.state.answer);
    await h.pass(300);
    expect(h.looks).toEqual([5]);
    expect(h.found).toEqual([]);
    expect(h.ranOut()).toBe(0);
  });

  it("takes a list that was read for something else", () => {
    const h = harness();
    h.wait.start(NOTHING_OPEN);
    h.wait.saw(list(device("mac")));
    expect(h.found).toHaveLength(1);
    expect(h.looks).toEqual([]);
  });

  it("goes by the first list it gets when Spotify would not say what was open", () => {
    const h = harness();
    h.wait.start({ devices: null, chosenRef: null });
    h.wait.saw(list(device("mac")));
    expect(h.found).toEqual([]);
    h.wait.saw(list(device("mac"), device("phone")));
    expect(h.found).toMatchObject([{ ref: "phone" }]);
  });

  it("finds a device again that was there when Play failed and has been closed since", () => {
    const h = harness();
    h.wait.start({ devices: [device("mac")], chosenRef: null });
    h.wait.saw(list());
    h.wait.saw(list(device("mac")));
    expect(h.found).toMatchObject([{ ref: "mac" }]);
  });

  it("waits for the chosen device, and for any once that one is gone", () => {
    const h = harness();
    h.wait.start({ devices: [device("mac")], chosenRef: "mac" });
    h.wait.saw(list(device("mac"), device("phone")));
    expect(h.found).toEqual([]);
    h.wait.saw(list());
    h.wait.saw(list(device("phone")));
    expect(h.found).toMatchObject([{ ref: "phone" }]);
  });
});
