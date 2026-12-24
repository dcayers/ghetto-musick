import { describe, expect, it } from "vitest";

import type { SpotifyDeviceList, SpotifyOpenDevice } from "./spotify-api.js";
import { LOOK_FOR_DEVICE_MS, type NoDevice } from "./device-wait.js";
import { SpotifyRecovery, type HeldAt, type SpotifyTrouble } from "./spotify-recovery.js";

const CLOSED = "Spotify lists no open app.";
const ASLEEP = "Spotify says it has no active device.";

const MAC: SpotifyOpenDevice = {
  ref: "mac",
  name: "Ada's MacBook",
  type: "Computer",
  isActive: false,
  isControllable: true,
};
const NOTHING_OPEN = { devices: [], chosenRef: null };
const listOf = (...devices: SpotifyOpenDevice[]): SpotifyDeviceList => ({
  devices,
  defaultRef: devices[0]?.ref ?? null,
});

/**
 * A transport that has asked Spotify to play a song, on a clock moved by hand.
 * What Spotify answers is said by the test.
 */
function harness() {
  let clock = 0;
  let timers: { at: number; callback: () => void }[] = [];
  let up: string[] = [];
  let at: HeldAt = {
    status: "playing",
    setId: "friday",
    transitionId: null,
    positionSeconds: 40,
    trackId: "song",
  };
  const state = { open: listOf() };
  const said: string[] = [];
  const starts: (string | null)[] = [];
  const shown: { trouble: SpotifyTrouble | null } = { trouble: null };
  let looks = 0;

  const move = (to: Partial<HeldAt>) => {
    at = { ...at, ...to };
    recovery.transportChanged();
  };
  const recovery: SpotifyRecovery = new SpotifyRecovery({
    now: () => clock,
    after: (ms, callback) => {
      const timer = { at: clock + ms, callback };
      timers.push(timer);
      return () => {
        timers = timers.filter((each) => each !== timer);
      };
    },
    look: async () => {
      looks += 1;
      recovery.sawDevices(state.open);
    },
    transport: () => at,
    playAgain: () => {
      starts.push(recovery.deviceRef);
      move({ status: "playing" });
    },
    pause: () => move({ status: "paused" }),
    announce: (message) => said.push(message),
    isUp: (message) => up.includes(message),
    takeDown: (message) => {
      up = up.filter((held) => held !== message);
      recovery.messagesChanged();
    },
    onChange: (trouble) => {
      shown.trouble = trouble;
    },
  });
  /** Spotify's answer to the Play that is on its way: it cannot. */
  const fail = (message = CLOSED, noDevice: NoDevice | null = NOTHING_OPEN) =>
    recovery.failed(
      message,
      () => {
        move({ status: "paused" });
        up.push(message);
        recovery.messagesChanged();
      },
      noDevice ?? undefined,
    );

  return {
    recovery,
    state,
    said,
    starts,
    fail,
    move,
    dismiss: (message = CLOSED) => {
      up = up.filter((held) => held !== message);
      recovery.messagesChanged();
    },
    up: () => up,
    looks: () => looks,
    trouble: () => shown.trouble,
    phase: () => shown.trouble?.phase ?? null,
    async pass(seconds: number): Promise<void> {
      for (let second = 0; second < seconds; second += 1) {
        clock += 1000;
        const due = timers.filter((timer) => timer.at <= clock);
        timers = timers.filter((timer) => timer.at > clock);
        for (const timer of due) timer.callback();
        await Promise.resolve().then(() => undefined).then(() => undefined);
      }
    },
  };
}

describe("a Play that found no device", () => {
  it("starts the song on the device that appears, and says where", async () => {
    const h = harness();
    h.fail();
    expect(h.trouble()).toEqual({ message: CLOSED, phase: "waiting", ranOut: false });

    h.state.open = listOf(MAC);
    await h.pass(5);
    expect(h.starts).toEqual(["mac"]);
    expect(h.phase()).toBe("trying");

    h.recovery.started("Ada's MacBook");
    expect(h.said).toEqual(["Spotify opened on Ada's MacBook. Playing."]);
    // The message was true until now.
    expect(h.up()).toEqual([]);
    expect(h.trouble()).toBeNull();
    // The next song goes where Play would send it.
    expect(h.recovery.deviceRef).toBeNull();
  });

  it("says so when it is a device that was only asleep", async () => {
    const h = harness();
    h.fail(ASLEEP, { devices: [MAC], chosenRef: null });
    h.state.open = listOf(MAC);
    await h.pass(20);
    expect(h.starts).toEqual([]);

    h.state.open = listOf({ ...MAC, isActive: true });
    await h.pass(5);
    h.recovery.started("Ada's MacBook");
    expect(h.said).toEqual(["Spotify is ready on Ada's MacBook. Playing."]);
  });

  it("stops waiting after three minutes, and still offers to try again", async () => {
    const h = harness();
    h.fail();
    await h.pass(LOOK_FOR_DEVICE_MS / 1000);
    expect(h.trouble()).toEqual({ message: CLOSED, phase: "resting", ranOut: true });

    h.state.open = listOf(MAC);
    const looks = h.looks();
    await h.pass(600);
    expect(h.looks()).toBe(looks);
    expect(h.starts).toEqual([]);

    h.recovery.tryAgain();
    expect(h.starts).toEqual([null]);
  });
});

/** Everything that ends the wait. After each, a device that opens starts nothing. */
describe("music that nobody asked for", () => {
  type Harness = ReturnType<typeof harness>;
  const endings: [string, (h: Harness) => void, SpotifyTrouble["phase"] | null][] = [
    ["the DJ presses Stop waiting", (h) => h.recovery.cancel(), "resting"],
    ["the DJ dismisses the message", (h) => h.dismiss(), null],
    ["the DJ presses Stop", (h) => h.move({ status: "stopped", positionSeconds: 0 }), "resting"],
    ["the cursor is moved", (h) => h.move({ positionSeconds: 90 }), "resting"],
    ["another song is under the cursor", (h) => h.move({ trackId: "other" }), "resting"],
    ["another set is opened", (h) => h.move({ status: "stopped", setId: "saturday" }), null],
    ["something else is played", (h) => h.move({ status: "playing", trackId: null }), null],
    ["a mix is heard on its own", (h) => h.move({ status: "playing", transitionId: "mix" }), null],
  ];

  it.each(endings)("is not started once %s", async (_name, end, phase) => {
    const h = harness();
    h.fail();
    await h.pass(7);
    end(h);
    expect(h.phase()).toBe(phase);

    const looks = h.looks();
    h.state.open = listOf(MAC);
    await h.pass(600);
    h.recovery.sawDevices(h.state.open);
    expect(h.starts).toEqual([]);
    expect(h.looks()).toBe(looks);
  });

  it("is stopped when the message is dismissed as the song is being started", async () => {
    const h = harness();
    h.fail();
    h.state.open = listOf(MAC);
    await h.pass(5);
    h.dismiss();
    expect(h.recovery.deviceRef).toBeNull();
    h.recovery.sawDevices(h.state.open);
    expect(h.starts).toEqual(["mac"]);
    expect(h.trouble()).toBeNull();
  });
});

describe("a second Play", () => {
  it("takes the place of the wait, and starts another when it fails too", async () => {
    const h = harness();
    h.fail();
    await h.pass(170);
    h.move({ status: "playing" });
    expect(h.phase()).toBe("trying");
    const looks = h.looks();
    await h.pass(20);
    expect(h.looks()).toBe(looks);

    h.fail();
    expect(h.up()).toEqual([CLOSED]);
    // It is a new press, and has the whole time.
    await h.pass(170);
    expect(h.phase()).toBe("waiting");
  });

  it("takes the message down when it works", () => {
    const h = harness();
    h.fail();
    h.move({ status: "playing" });
    h.recovery.started("Ada's MacBook");
    expect(h.up()).toEqual([]);
    expect(h.trouble()).toBeNull();
    // Said by the transport already.
    expect(h.said).toEqual([]);
  });

  it("takes the message down when it works after the wait was over", () => {
    const h = harness();
    h.fail();
    h.move({ status: "playing", trackId: "a file" });
    expect(h.up()).toEqual([CLOSED]);
    h.recovery.started("Ada's MacBook");
    expect(h.up()).toEqual([]);
  });

  it("leaves one message when it fails in another way", () => {
    const h = harness();
    h.fail();
    h.move({ status: "playing" });
    h.fail(ASLEEP, { devices: [MAC], chosenRef: null });
    expect(h.up()).toEqual([ASLEEP]);
    h.move({ status: "playing" });
    h.fail("Spotify could not find this track.", null);
    expect(h.up()).toEqual(["Spotify could not find this track."]);
  });
});

describe("a start of the app's own that fails", () => {
  it("goes on waiting, for no longer than the DJ's press had left", async () => {
    const h = harness();
    h.fail();
    await h.pass(100);
    h.state.open = listOf(MAC);
    await h.pass(5);
    expect(h.starts).toEqual(["mac"]);
    h.fail(ASLEEP, { devices: [MAC], chosenRef: null });
    expect(h.up()).toEqual([ASLEEP]);
    expect(h.phase()).toBe("waiting");

    // The same device, listed the same way, is not tried again.
    await h.pass(70);
    expect(h.starts).toEqual(["mac"]);
    await h.pass(10);
    expect(h.trouble()).toEqual({ message: ASLEEP, phase: "resting", ranOut: true });
  });
});
