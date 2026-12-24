import { describe, expect, it } from "vitest";

import { ApiError } from "./api.js";
import {
  SpotifyLimitError,
  type SpotifyDeviceList,
  type SpotifyOpenDevice,
} from "./spotify-api.js";
import {
  DeviceWait,
  LONGEST_GAP_MS,
  LOOK_FOR_DEVICE_EVERY_MS,
  LOOK_FOR_DEVICE_MS,
  gapAfterFailure,
  nextDevice,
  type Before,
  type FoundDevice,
  type NoDevice,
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

describe("what the devices that are open come to", () => {
  /** With no device chosen or known, and all that was there tried. Unless the test says otherwise. */
  const next = (before: SpotifyOpenDevice[], now: SpotifyDeviceList, over: Partial<Before> = {}) =>
    nextDevice(
      {
        devices: before,
        triedRef: null,
        isNoneTried: false,
        wanted: null,
        offeredRef: null,
        ...over,
      },
      now.devices,
    );
  const chosen = { ref: "phone", isChosen: true };
  /** The set was on it, and the DJ has not chosen it. */
  const known = { ref: "home", isChosen: false };
  const phone = (over: Partial<SpotifyOpenDevice> = {}) =>
    device("phone", { type: "Smartphone", ...over });

  it("is a computer to start on, when one is there that was not", () => {
    expect(next([], list(device("mac")))).toEqual({
      device: { ref: "mac", name: "Name of mac", isActive: false, isNew: true },
      isToStart: true,
    });
  });

  it("is nothing when it is as it was, or the same Play would fail every few seconds", () => {
    expect(next([device("mac")], list(device("mac")))).toBeNull();
  });

  it("is one that was asleep and has been woken up", () => {
    const awake = list(device("mac", { isActive: true }));
    expect(next([device("mac")], awake)).toMatchObject({
      device: { ref: "mac", isNew: false },
      isToStart: true,
    });
    expect(next([device("mac", { isActive: true })], awake)).toBeNull();
  });

  it("is one that lets itself be controlled now and did not then", () => {
    const before = [device("mac", { isControllable: false })];
    expect(next(before, list(device("mac")))).toMatchObject({ device: { ref: "mac" } });
  });

  it("is never one that cannot be played on", () => {
    expect(next([], list(device("tv", { isControllable: false }), device(null)))).toBeNull();
  });

  it.each(["Smartphone", "Speaker", "TV", "Something new", null])(
    "is only offered when nobody chose it and it is a %s",
    (type) => {
      expect(next([], list(device("it", { type })))).toMatchObject({
        device: { ref: "it" },
        isToStart: false,
      });
    },
  );

  it("is the only computer, and none when there are two or another device is in use", () => {
    expect(next([], list(phone(), device("mac")))).toMatchObject({
      device: { ref: "mac" },
      isToStart: true,
    });
    expect(next([], list(phone({ isActive: true }), device("mac")))).toMatchObject({
      device: { ref: "phone", isActive: true },
      isToStart: false,
    });
    for (const isActive of [true, false]) {
      expect(next([], list(device("mac"), device("office", { isActive })))).toMatchObject({
        device: { ref: isActive ? "office" : "mac" },
        isToStart: false,
      });
    }
  });

  it("is the one the set was on, and another computer only to offer", () => {
    const wanted = { wanted: known, triedRef: "home", isNoneTried: true };
    expect(next([], list(device("office")), wanted)).toMatchObject({
      device: { ref: "office" },
      isToStart: false,
    });
    expect(next([], list(device("office"), device("home")), wanted)).toMatchObject({
      device: { ref: "home" },
      isToStart: true,
    });
  });

  it("is the one the DJ chose, whatever it is, and no other while that is there", () => {
    const both = list(device("mac"), phone());
    expect(next([], both, { wanted: chosen })).toMatchObject({
      device: { ref: "phone" },
      isToStart: true,
    });
    expect(next([phone()], both, { wanted: chosen, triedRef: "phone" })).toBeNull();
  });

  it("is the one the DJ chooses after a Play that was not sent to it", () => {
    const both = [device("mac"), phone()];
    for (const tried of [{ triedRef: "mac" }, { triedRef: null, isNoneTried: true }]) {
      expect(next(both, list(...both), { ...tried, wanted: chosen })).toMatchObject({
        device: { ref: "phone", isNew: false },
        isToStart: true,
      });
    }
  });

  it("is the one the set was going to, when nothing was tried on that", () => {
    const going = { ...known, ref: "mac" };
    const open = [device("mac"), device("office")];
    const none = { wanted: going, isNoneTried: true };
    expect(next(open, list(...open), none)).toMatchObject({
      device: { ref: "mac" },
      isToStart: true,
    });
    // It would fail as it did before.
    for (const tried of [{ wanted: going }, { ...none, triedRef: "mac" }]) {
      expect(next(open, list(...open), tried)?.isToStart).not.toBe(true);
    }
  });

  it("is another one to offer, never to start on, once the chosen one is gone", () => {
    const others = list(device("mac"), device("tv", { type: "TV" }));
    for (const before of [[], [device("mac"), device("tv", { type: "TV" })]]) {
      expect(next(before, others, { wanted: chosen, isNoneTried: true })).toMatchObject({
        device: { ref: "mac" },
        isToStart: false,
      });
    }
    const restricted = list(phone({ isControllable: false }), device("mac"));
    expect(next([], restricted, { wanted: chosen })).toMatchObject({
      device: { ref: "mac" },
      isToStart: false,
    });
    expect(next([], list(), { wanted: chosen, isNoneTried: true })).toBeNull();
  });

  it("is one that was there all along to offer, when Play was sent to none", () => {
    expect(next([device("mac")], list(device("mac")), { isNoneTried: true })).toMatchObject({
      device: { ref: "mac", isNew: false },
      isToStart: false,
    });
  });

  it("is offered for as long as it is there, whatever the order of the list", () => {
    const [a, b] = [phone(), device("speaker", { type: "Speaker" })];
    expect(next([], list(b, a), { offeredRef: "phone" })).toMatchObject({
      device: { ref: "phone" },
    });
    expect(next([], list({ ...b, isActive: true }, a), { offeredRef: "phone" })).toMatchObject({
      device: { ref: "phone" },
    });
    expect(next([], list(b), { offeredRef: "phone" })).toMatchObject({
      device: { ref: "speaker" },
    });
  });
});

/** The wait on a clock that is moved by hand, with a Spotify that is asked by hand. */
function harness() {
  let clock = 0;
  let timers: { at: number; callback: () => void }[] = [];
  const state = {
    answer: list() as SpotifyDeviceList | Error,
    chosenRef: null as string | null,
    tooSoonRef: null as string | null,
  };
  const looks: number[] = [];
  const found: FoundDevice[] = [];
  const offered: (string | null)[] = [];
  const noUse: string[] = [];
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
      if (state.answer instanceof Error) throw state.answer;
      wait.saw(state.answer);
    },
    wanted: () => (state.chosenRef === null ? null : { ref: state.chosenRef, isChosen: true }),
    isTooSoon: (ref) => ref === state.tooSoonRef,
    onFound: (device) => found.push(device),
    onOffer: (device) => {
      if (offered.at(-1) !== (device?.ref ?? null)) offered.push(device?.ref ?? null);
    },
    onNoUse: (why) => noUse.push(why),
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
  return {
    wait,
    state,
    looks,
    found,
    offered,
    noUse,
    pass,
    ranOut: () => ranOut,
    pending: () => timers.length,
    /** Lets time go by without a timer running, as while the machine is asleep. */
    sleep: (seconds: number) => {
      clock += seconds * 1000;
    },
  };
}

const NOTHING_OPEN: NoDevice = { devices: [], problem: "no-device", triedRef: null };
/** Play named the first of these, and Spotify would not start on it. */
const asleep = (...devices: SpotifyOpenDevice[]): NoDevice => ({
  devices,
  problem: "no-active-device",
  triedRef: devices[0]?.ref ?? null,
});

describe("waiting for a device", () => {
  it("lets one be for a while that would not start a moment ago, and then starts on it", async () => {
    const h = harness();
    h.wait.start(NOTHING_OPEN);
    h.state.answer = list(device("mac"));
    h.state.tooSoonRef = "mac";
    await h.pass(11);
    expect([h.looks, h.found]).toEqual([[5, 10], []]);

    h.state.tooSoonRef = null;
    await h.pass(5);
    expect(h.found).toMatchObject([{ ref: "mac" }]);
  });

  it("looks every five seconds, finds the one that appears, and looks no more", async () => {
    const h = harness();
    h.wait.start(NOTHING_OPEN);
    await h.pass(11);
    expect(h.looks).toEqual([5, 10]);

    h.state.answer = list(device("mac"));
    await h.pass(30);
    expect(h.looks).toEqual([5, 10, 15]);
    expect(h.found).toEqual([{ ref: "mac", name: "Name of mac", isActive: false, isNew: true }]);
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
    h.state.answer = new ApiError("Spotify did not answer as expected.", 502);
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
    h.wait.start({ devices: null, problem: "no-active-device", triedRef: "mac" });
    h.wait.saw(list(device("mac")));
    expect(h.found).toEqual([]);
    h.wait.saw(list(device("mac", { isActive: true })));
    expect(h.found).toMatchObject([{ ref: "mac" }]);
  });

  it("takes the first computer it hears of when Play could name none", () => {
    const h = harness();
    h.wait.start({ devices: null, problem: "device-not-chosen", triedRef: null });
    h.wait.saw(list(device("mac")));
    expect(h.found).toMatchObject([{ ref: "mac" }]);
  });

  it("goes on when it is told to, with the last list and the time it had left", async () => {
    const h = harness();
    h.wait.start(NOTHING_OPEN);
    await h.pass(100);
    h.wait.saw(list(device("mac")));
    expect(h.found).toMatchObject([{ ref: "mac" }]);

    // Read by something else, while Spotify is asked about the first.
    h.wait.saw(list(device("mac"), device("phone")));
    h.state.chosenRef = "phone";
    h.wait.resume();
    expect(h.found).toMatchObject([{ ref: "mac" }, { ref: "phone" }]);

    h.state.chosenRef = "tv";
    h.wait.resume();
    h.state.answer = list(device("mac"));
    await h.pass(79);
    expect(h.offered.at(-1)).toBe("mac");
    expect(h.ranOut()).toBe(0);
    await h.pass(1);
    expect(h.ranOut()).toBe(1);
    // There is nothing left to go on with.
    h.wait.resume();
    expect(h.pending()).toBe(0);
  });

  it("finds a device again that was there when Play failed and has been closed since", () => {
    const h = harness();
    h.wait.start(asleep(device("mac")));
    h.wait.saw(list());
    h.wait.saw(list(device("mac")));
    expect(h.found).toMatchObject([{ ref: "mac" }]);
  });

  it("waits for the chosen device only, and offers another once that one is gone", () => {
    const h = harness();
    h.state.chosenRef = "phone";
    h.wait.start(asleep(device("phone")));
    h.wait.saw(list(device("phone"), device("mac")));
    expect(h.offered).toEqual([null]);
    h.wait.saw(list(device("mac")));
    // Offered for as long as it is there, and started on by nobody but the DJ.
    h.wait.saw(list(device("mac")));
    expect(h.offered).toEqual([null, "mac"]);
    expect(h.found).toEqual([]);

    h.wait.saw(list(device("mac"), device("phone")));
    expect(h.found).toMatchObject([{ ref: "phone", isNew: true }]);
  });

  it("offers what was open when Play had no device to be sent to, without a look first", async () => {
    const h = harness();
    const [speaker, sleepy] = [device("speaker", { type: "Speaker" }), device("mac")];
    h.wait.start({ devices: [speaker], problem: "device-not-chosen", triedRef: null });
    expect(h.offered).toEqual(["speaker"]);
    expect(h.looks).toEqual([]);
    h.state.answer = list(speaker);
    await h.pass(20);
    expect(h.offered).toEqual(["speaker"]);

    // One that Play was sent to, and that did not play, is not worth a question.
    const other = harness();
    other.wait.start(asleep(sleepy, speaker));
    expect(other.offered).toEqual([]);
  });

  it("tries a device that is chosen once when it cannot be said which one was tried before", () => {
    const h = harness();
    h.wait.start({ devices: [device("mac"), device("phone")], problem: "no-active-device", triedRef: null });
    h.wait.saw(list(device("mac"), device("phone")));
    expect(h.found).toEqual([]);
    h.state.chosenRef = "phone";
    h.wait.saw(list(device("mac"), device("phone")));
    expect(h.found).toMatchObject([{ ref: "phone", isNew: false }]);
  });

  it("goes by the choice there is when a list arrives, not by the one Play was pressed with", () => {
    const h = harness();
    h.wait.start(asleep(device("mac"), device("phone")));
    h.state.chosenRef = "phone";
    h.wait.saw(list(device("mac", { isActive: true }), device("studio")));
    expect(h.found).toEqual([]);
    h.wait.saw(list(device("mac", { isActive: true }), device("phone")));
    expect(h.found).toMatchObject([{ ref: "phone" }]);
  });

  it("goes on while a device is offered, and takes the offer back when it leaves", async () => {
    const h = harness();
    h.wait.start(NOTHING_OPEN);
    h.state.answer = list(device("phone", { type: "Smartphone" }));
    await h.pass(11);
    h.state.answer = list();
    await h.pass(5);
    expect(h.offered).toEqual(["phone", null]);
    h.state.answer = list(device("mac"));
    await h.pass(5);
    expect(h.found).toMatchObject([{ ref: "mac" }]);
  });

  it("starts nothing on a list that comes when the time is up, however it got up", () => {
    const h = harness();
    h.wait.start(NOTHING_OPEN);
    h.sleep(8 * 3600);
    // The window gets the focus before a single timer has run.
    h.wait.saw(list(device("mac")));
    expect(h.found).toEqual([]);
    expect(h.ranOut()).toBe(1);
    expect(h.pending()).toBe(0);
  });

  it("leaves Spotify alone for as long as it said", async () => {
    const h = harness();
    h.state.answer = new SpotifyLimitError("Spotify is limiting requests right now.", 503, 100);
    h.wait.start(NOTHING_OPEN);
    await h.pass(104);
    expect(h.looks).toEqual([5]);
    h.state.answer = list();
    await h.pass(7);
    expect(h.looks).toEqual([5, 105, 110]);

    // Twice as long as before when it did not say, and never less than it did.
    expect(gapAfterFailure(5_000, new TypeError("Failed to fetch"))).toBe(10_000);
    expect(gapAfterFailure(20_000, new SpotifyLimitError("", 503, 3))).toBe(40_000);
  });

  it.each([
    [409, "Spotify access has expired. Connect Spotify again."],
    [401, "You are signed out of FlowGraph. Sign in and press Play."],
  ])("is over when a %s says that asking again is no use", async (status, why) => {
    const h = harness();
    h.state.answer = new ApiError("Spotify access has expired. Connect Spotify again.", status);
    h.wait.start(NOTHING_OPEN);
    await h.pass(300);
    expect(h.looks).toEqual([5]);
    expect(h.noUse).toEqual([why]);
    expect(h.ranOut()).toBe(0);
  });
});
