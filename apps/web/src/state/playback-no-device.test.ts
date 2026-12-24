import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeSpotify, TimedAudioElement } from "../lib/playback/fake-listening.js";
import type * as SpotifyApi from "../lib/spotify-api.js";
import type { SpotifyDeviceProblem, SpotifyOpenDevice } from "../lib/spotify-api.js";
import { TRACKS, type WorkspaceSet, type WorkspaceTrack } from "../lib/workspace-data.js";
import {
  playOnOfferedDevice,
  setSpotifyAccess,
  stopWaitingForSpotify,
  trySpotifyAgain,
  usePlayback,
} from "./playback.js";
import {
  chooseSpotifyDevice,
  forgetSpotifyDevices,
  learnSpotifyDevices,
  readSpotifyDevices,
  refreshSpotifyDevicesOnFocus,
  setSpotifyAccountName,
  useSpotifyDevices,
  whereSpotifyPlays,
} from "./spotify-devices.js";
import { useWorkspace } from "./workspace.js";

/**
 * Play when Spotify is open nowhere, against the real transport, remote and
 * message store. The rules of the wait are in `lib/spotify-recovery.ts`; this is what the
 * DJ meets: what stands on screen, and what is sent to Spotify.
 */

const CLOSED = "Spotify lists no open app for the connected account.";
const GONE = "The device Spotify was going to play on is no longer there.";
const CONNECTED_AS = `${CLOSED} FlowGraph is connected as Ada Vale.`;

const world = vi.hoisted(() => ({
  spotify: null as unknown as FakeSpotify,
  devices: [] as SpotifyOpenDevice[],
  /** Listed, and no command wakes them. */
  areAsleep: false,
  /** Spotify is closed as soon as it has said what it is playing. */
  closesAfterLook: false,
  /** Where Spotify is playing. */
  soundsOn: null as SpotifyOpenDevice | null,
  readError: null as Error | null,
  problem: "no-device" as SpotifyDeviceProblem,
  /** The device each Play was for, in order. */
  aimed: [] as (string | null)[],
  looks: 0,
}));

vi.mock("../lib/spotify-api.js", async (original) => {
  const real = await original<typeof SpotifyApi>();
  return {
    ...real,
    playOnSpotify: async (trackId: string, positionMs: number, deviceRef: string | null) => {
      world.aimed.push(deviceRef);
      const { devices, problem } = world;
      // As the server does it: the device that is named and no other.
      const target =
        deviceRef === null
          ? (devices.find((device) => device.isActive) ?? devices[0])
          : devices.find((device) => device.ref === deviceRef);
      if (target !== undefined && (!world.areAsleep || target.isActive)) {
        const started = await world.spotify.play(trackId, positionMs);
        world.soundsOn = target;
        return { ...started, device: { ...target, isActive: true } };
      }
      world.spotify.commands.push(`play ${trackId} ${Math.round(positionMs / 1000)}`);
      await new Promise((resolve) => setTimeout(resolve, 300));
      throw new real.SpotifyDeviceError(
        problem === "device-gone" ? GONE : CLOSED,
        409,
        problem,
        [...devices],
      );
    },
    pauseSpotify: () => world.spotify.pause(),
    getSpotifyPlayer: async () => {
      // Closed, it has nothing to say about a song either.
      world.spotify.isOpen = world.devices.length > 0;
      const seen = await world.spotify.look();
      if (world.closesAfterLook) world.devices = [];
      return { ...seen, device: seen.device && (world.soundsOn ?? seen.device) };
    },
    listSpotifyDevices: async () => {
      world.looks += 1;
      if (world.readError !== null) throw world.readError;
      const devices = [...world.devices];
      const target =
        devices.find((device) => device.isActive) ??
        devices.find((device) => device.type === "Computer") ??
        devices[0];
      return { devices, defaultRef: target?.ref ?? null };
    },
  };
});

const MAC: SpotifyOpenDevice = {
  ref: "mac",
  name: "Ada's MacBook",
  type: "Computer",
  isActive: false,
  isControllable: true,
};
const PHONE: SpotifyOpenDevice = {
  ...MAC,
  ref: "phone",
  name: "Ada's phone",
  type: "Smartphone",
};
const SPEAKER: SpotifyOpenDevice = {
  ...MAC,
  ref: "speaker",
  name: "Kitchen speaker",
  type: "Speaker",
};

const track = (id: string, over: Partial<WorkspaceTrack>): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  title: `Title ${id}`,
  bpm: 120,
  durationSeconds: 100,
  isDemo: false,
  ...over,
});
const onSpotify = (id: string) =>
  track(id, { source: "streaming", streamingProvider: "spotify" });
const file = (id: string) => track(id, { source: "local" });

let opened = 0;
function open(...tracks: WorkspaceTrack[]): void {
  opened += 1;
  const setId = `no-device-${opened}`;
  const set: WorkspaceSet = {
    id: setId,
    name: "Friday",
    targetBpm: null,
    targetKey: null,
    items: tracks.map(({ id }) => ({ id: `item-${id}`, trackId: id, notes: null })),
  };
  useWorkspace.setState({ source: "live", setId, set, tracks, transitions: [], messages: [] });
}

const state = () => usePlayback.getState();
const trouble = () => useSpotifyDevices.getState().trouble;
const messages = () => useWorkspace.getState().messages.map(({ message }) => message);
const failures = () =>
  useWorkspace
    .getState()
    .messages.filter(({ tone }) => tone === "failure")
    .map(({ message }) => message);

async function pass(seconds: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(seconds * 1000);
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance", "Date"],
  });
  vi.stubGlobal("Audio", TimedAudioElement);
  // One tab. Two are in `spotify-turn.test.ts`, and in a browser in the e2e tests.
  vi.stubGlobal("navigator", {});
  world.spotify = new FakeSpotify();
  world.devices = [];
  world.areAsleep = false;
  world.closesAfterLook = false;
  world.soundsOn = null;
  world.readError = null;
  world.problem = "no-device";
  world.aimed = [];
  world.looks = 0;
  forgetSpotifyDevices();
  setSpotifyAccountName("Ada Vale");
  setSpotifyAccess("ready");
});

afterEach(async () => {
  state().stop();
  state().stop();
  state().clearLoop();
  await pass(20);
  setSpotifyAccess("unconfigured");
  useWorkspace.setState({ messages: [] });
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Play when Spotify is open nowhere", () => {
  it("says it once, with the account, and holds where the song was to start", async () => {
    open(onSpotify("s"));
    state().play();
    await pass(1);

    // "Playing Friday." is gone with it: nothing is playing.
    expect(messages()).toEqual([CONNECTED_AS]);
    expect(state()).toMatchObject({ status: "paused", positionSeconds: 0 });
    expect(trouble()).toMatchObject({ message: CONNECTED_AS, phase: "waiting" });
  });

  it("does not make up an account name", async () => {
    setSpotifyAccountName(null);
    open(onSpotify("s"));
    state().play();
    await pass(1);
    expect(messages()).toEqual([CLOSED]);
  });

  it("stands as one message however often Play is pressed", async () => {
    open(onSpotify("s"));
    for (let press = 0; press < 4; press += 1) {
      state().play();
      await pass(1);
    }
    expect(messages()).toEqual([CONNECTED_AS]);
    expect(world.spotify.commands).toHaveLength(4);
  });

  it("starts the song that was asked for when a device appears", async () => {
    open(onSpotify("s"));
    state().playFrom(40);
    await pass(12);
    expect(state()).toMatchObject({ status: "paused", positionSeconds: 40 });

    world.devices = [MAC];
    await pass(6);
    expect(world.spotify.commands).toEqual(["play s 40", "play s 40"]);
    expect(world.aimed).toEqual([null, "mac"]);
    expect(world.spotify.heard).toBe("sp-s");
    expect(state().status).toBe("playing");
    expect(messages()).toEqual(["Spotify opened on Ada's MacBook. Playing."]);
    expect(trouble()).toBeNull();

    // It is playing now, so nobody asks what is open any more.
    const looks = world.looks;
    await pass(30);
    expect(world.looks).toBe(looks);
  });

  it("goes back to where the DJ last pressed Play from, wherever that was before", async () => {
    open(onSpotify("s"));
    state().play();
    await pass(1);
    state().playFrom(60);
    await pass(1);
    expect(state()).toMatchObject({ status: "paused", positionSeconds: 60 });
    state().stop();
    expect(state()).toMatchObject({ status: "stopped", positionSeconds: 60 });
  });

  it("stays where the DJ has moved to while Spotify was being asked", async () => {
    open(onSpotify("s"));
    state().playFrom(20);
    await pass(0.1);
    state().seek(70);
    await pass(1);
    expect(state().status).toBe("paused");
    expect(state().positionSeconds).toBeGreaterThanOrEqual(70);
    expect(state().positionSeconds).toBeLessThan(71);
  });

  it("leaves the place that Stop goes back to alone when the set got as far as the song", async () => {
    open(file("f"), onSpotify("s"));
    state().playFrom(95);
    await pass(8);
    expect(failures()).toEqual([CONNECTED_AS]);
    expect(state().status).toBe("paused");
    expect(state().positionSeconds).toBeGreaterThanOrEqual(100);
    expect(state().positionSeconds).toBeLessThan(101);
    state().stop();
    expect(state().positionSeconds).toBe(95);
  });

  it.each([
    ["Stop", () => state().stop()],
    ["Stop waiting", () => stopWaitingForSpotify()],
    ["the cursor", () => state().seek(60)],
    [
      "Dismiss",
      () => {
        const [message] = useWorkspace.getState().messages;
        useWorkspace.getState().dismissMessage(message!.id);
      },
    ],
  ])("starts nothing by itself after %s", async (_name, press) => {
    open(onSpotify("s"));
    state().play();
    await pass(7);
    press();
    const looks = world.looks;
    world.devices = [MAC];
    await pass(300);
    expect(world.spotify.commands).toEqual(["play s 0"]);
    expect(world.looks).toBe(looks);
    expect(state().status).not.toBe("playing");
  });

  it("does not start over a file that was put on instead", async () => {
    open(onSpotify("s"), file("f"));
    state().play();
    await pass(1);
    state().playFrom(100);
    expect(trouble()).toBeNull();
    world.devices = [MAC];
    await pass(60);
    expect(world.spotify.commands).toEqual(["play s 0"]);
    expect(state().status).toBe("playing");
  });

  it("tries again when it is told to, and takes the message down when that works", async () => {
    open(onSpotify("s"));
    state().play();
    await pass(1);
    stopWaitingForSpotify();
    expect(trouble()?.phase).toBe("resting");

    world.devices = [MAC];
    trySpotifyAgain();
    expect(trouble()?.phase).toBe("trying");
    await pass(1);
    expect(world.spotify.heard).toBe("sp-s");
    // It was "Spotify is not open" until now.
    expect(messages()).toEqual(["Playing on Ada's MacBook."]);
  });

  it("plays the set when it is told to try again after Stop", async () => {
    open(onSpotify("s"));
    state().play();
    await pass(1);
    state().stop();
    expect(trouble()?.phase).toBe("resting");
    world.devices = [MAC];
    trySpotifyAgain();
    await pass(1);
    expect(state().status).toBe("playing");
  });
});

describe("a loop whose song finds no device when it comes round", () => {
  const plays = () => world.spotify.commands.filter((command) => command.startsWith("play"));

  /** In the last seconds of the first pass, which is over 30 s after its start. */
  async function nearlyRound(): Promise<void> {
    world.devices = [MAC];
    open(onSpotify("s"));
    expect(state().setLoop({ startSeconds: 10, endSeconds: 40 })).toBeNull();
    state().playFrom(10);
    await pass(29);
    expect(state().status).toBe("playing");
    expect(plays()).toHaveLength(1);
  }

  it("is held by the look before the jump, with a message and no wait", async () => {
    await nearlyRound();
    world.devices = [];
    await pass(10);
    const closed = "Spotify is no longer open on any device. Open it, then press Play.";
    expect(failures()).toEqual([closed]);
    expect(state().status).toBe("paused");
    expect(trouble()).toBeNull();

    // Closing it is something the listener did. Opening it again starts nothing.
    world.devices = [MAC];
    await readSpotifyDevices();
    await pass(60);
    expect(plays()).toHaveLength(1);
    expect(failures()).toEqual([closed]);
    expect(state().status).toBe("paused");
  });

  it("ends in one message and one wait when it closes between that look and the jump", async () => {
    await nearlyRound();
    world.closesAfterLook = true;
    await pass(60);
    expect(plays()).toHaveLength(2);
    expect(failures()).toEqual([CONNECTED_AS]);
    expect(state().status).toBe("paused");
    expect(trouble()?.phase).toBe("waiting");
  });
});

describe("a loop that is paused because Spotify could not be asked", () => {
  it("is a message and nothing more: no device is missing", async () => {
    world.devices = [MAC];
    open(onSpotify("s"));
    expect(state().setLoop({ startSeconds: 10, endSeconds: 40 })).toBeNull();
    state().playFrom(10);
    await pass(3);
    world.spotify.refuses = { look: "Spotify could not be reached." };
    await pass(60);

    expect(state().status).toBe("paused");
    expect(failures()).toHaveLength(1);
    expect(failures()[0]).toMatch(/^The loop is paused, because Spotify could not be asked/);
    expect(trouble()).toBeNull();
    const looks = world.looks;
    await pass(60);
    expect(world.looks).toBe(looks);
    expect(world.aimed).toEqual([null]);
  });
});

describe("the device that was chosen", () => {
  it("is the one Play uses, for every song", async () => {
    world.devices = [MAC, PHONE];
    learnSpotifyDevices({ devices: [MAC, PHONE], defaultRef: "mac" });
    chooseSpotifyDevice("phone");
    open(onSpotify("s"), onSpotify("t"));
    state().playFrom(95);
    await pass(8);
    expect(world.aimed).toEqual(["phone", "phone"]);
  });

  it("is the only one, when it is gone: another is offered, and it takes a press", async () => {
    learnSpotifyDevices({ devices: [MAC, PHONE], defaultRef: "mac" });
    chooseSpotifyDevice("phone");
    open(onSpotify("s"), onSpotify("t"));
    world.devices = [SPEAKER];
    world.problem = "device-gone";
    state().playFrom(95);
    await pass(1);
    expect(failures()).toEqual([`${GONE} FlowGraph is connected as Ada Vale.`]);
    // Said on the card, and not a second time beside it.
    expect(messages()).toEqual(failures());
    expect(trouble()).toMatchObject({
      phase: "waiting",
      note: "Waiting for Ada's phone. The song starts by itself when it is ready.",
      offer: { ref: "speaker", name: "Kitchen speaker" },
    });

    await pass(30);
    expect(world.aimed).toEqual(["phone"]);
    playOnOfferedDevice();
    await pass(8);
    // And so do the songs after it.
    expect(world.aimed).toEqual(["phone", "speaker", "speaker"]);
    expect(useSpotifyDevices.getState().chosen?.ref).toBe("speaker");
  });

  it("is the one of the moment a device appears, not of the moment Play was pressed", async () => {
    world.devices = [MAC, PHONE];
    world.areAsleep = true;
    world.problem = "no-active-device";
    await readSpotifyDevices();
    open(onSpotify("s"));
    state().play();
    await pass(1);
    chooseSpotifyDevice("phone");
    expect(trouble()?.note).toBe(
      "Waiting for Ada's phone. The song starts by itself when it is ready.",
    );

    world.devices = [{ ...MAC, isActive: true }, PHONE, SPEAKER];
    await pass(20);
    expect(world.aimed).toEqual(["mac"]);
    expect(trouble()).toMatchObject({ phase: "waiting", offer: null });

    world.devices = [MAC, { ...PHONE, isActive: true }, SPEAKER];
    await pass(6);
    expect(world.aimed).toEqual(["mac", "phone"]);
    expect(messages().at(-1)).toBe("Spotify is ready on Ada's phone. Playing.");
  });

  it("starts on it again when it comes back while the message is up", async () => {
    learnSpotifyDevices({ devices: [MAC, PHONE], defaultRef: "mac" });
    chooseSpotifyDevice("phone");
    open(onSpotify("s"));
    world.devices = [MAC];
    world.problem = "device-gone";
    state().play();
    await pass(1);
    world.devices = [MAC, PHONE];
    await pass(6);
    expect(world.aimed).toEqual(["phone", "phone"]);
  });
});

describe("where the transport says Spotify plays", () => {
  it("is where it plays, though another device has become the active one", async () => {
    world.devices = [MAC, PHONE];
    await readSpotifyDevices();
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: Ada's MacBook");

    // The phone was used, and this window never lost the focus.
    world.devices = [MAC, { ...PHONE, isActive: true }];
    open(onSpotify("s"));
    state().play();
    await pass(1);
    expect(world.aimed).toEqual(["mac"]);
    expect(world.soundsOn).toBe(MAC);
  });

  it("is corrected, and said, when a song starts on another than the one shown", async () => {
    // Nothing was open at the last look, so nothing could be named.
    await readSpotifyDevices();
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify is not open");
    world.devices = [PHONE];
    open(onSpotify("s"));
    state().play();
    await pass(1);
    expect(world.aimed).toEqual([null]);
    expect(messages()).toContain("Playing on Ada's phone.");
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: Ada's phone");
  });

  it("follows a song that the DJ moves to another device, for the songs after it", async () => {
    world.devices = [{ ...MAC, isActive: true }, PHONE];
    await readSpotifyDevices();
    open(onSpotify("s"), onSpotify("t"));
    state().playFrom(80);
    await pass(3);
    const looks = world.looks;
    world.devices = [MAC, { ...PHONE, isActive: true }];
    world.soundsOn = PHONE;
    await pass(10);
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: Ada's phone");
    // Asked once, and not at every look at what is playing.
    expect(world.looks).toBe(looks + 1);
    await pass(12);
    expect(world.aimed).toEqual(["mac", "phone"]);
  });
});

describe("the DJ's own music", () => {
  it.each([
    ["when Spotify is opened with it on", "no-device", []],
    ["when it was put on to wake Spotify up, as the message says to", "no-active-device", [MAC]],
  ] as const)("is not started over %s", async (_name, problem, before) => {
    world.devices = [...before];
    world.areAsleep = true;
    world.problem = problem;
    await readSpotifyDevices();
    open(onSpotify("s"));
    state().play();
    await pass(1);
    expect(trouble()?.phase).toBe("waiting");
    world.aimed = [];

    world.spotify.listenerPlays("own-song");
    world.soundsOn = MAC;
    world.devices = [{ ...MAC, isActive: true }];
    await pass(30);
    expect(world.aimed).toEqual([]);
    expect(world.spotify.heard).toBe("own-song");
    expect(trouble()).toMatchObject({
      phase: "resting",
      update:
        "Spotify is ready on Ada's MacBook and is playing something else. Press Try again to play the set.",
    });

    // Only the DJ says that it may be, and then it is.
    trySpotifyAgain();
    await pass(1);
    expect(world.aimed).toEqual(["mac"]);
    expect(world.spotify.heard).toBe("sp-s");
    expect(trouble()).toBeNull();
  });
});

describe("a wait that a night's sleep is in", () => {
  it.each(["the timers", "the window that gets the focus"])(
    "starts nothing in the morning, whoever is first: %s",
    async (first) => {
      open(onSpotify("s"));
      state().play();
      await pass(30);
      // The lid is shut. Timers stand still, and so may `performance.now()`.
      vi.setSystemTime(Date.now() + 8 * 3_600_000);
      world.devices = [MAC];
      if (first !== "the timers") refreshSpotifyDevicesOnFocus();
      await pass(60);
      expect(world.aimed).toEqual([null]);
      expect(trouble()).toMatchObject({
        phase: "resting",
        note: "Stopped waiting for Spotify after 3 minutes.",
      });
    },
  );
});

describe("a pause that Spotify turns down", () => {
  it("is not taken for the start before it", async () => {
    world.devices = [MAC];
    open(onSpotify("s"));
    state().play();
    await pass(3);
    world.spotify.refuses = { pause: "Spotify could not be reached." };
    state().pause();
    await pass(1);
    expect(failures()).toEqual(["Spotify did not pause. Spotify could not be reached."]);
    expect(trouble()).toBeNull();
  });
});

describe("an error that is not about a device", () => {
  it("is a message and nothing more", async () => {
    world.devices = [MAC];
    world.spotify.refuses = { play: "Spotify could not find this track." };
    open(onSpotify("s"));
    state().play();
    await pass(1);
    expect(failures()).toEqual(["Spotify could not find this track."]);
    expect(trouble()).toBeNull();
    const looks = world.looks;
    await pass(60);
    expect(world.looks).toBe(looks);
  });
});
