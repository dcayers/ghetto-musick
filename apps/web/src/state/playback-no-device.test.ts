import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeSpotify, TimedAudioElement } from "../lib/playback/fake-listening.js";
import type * as SpotifyApi from "../lib/spotify-api.js";
import type { SpotifyDeviceProblem, SpotifyOpenDevice } from "../lib/spotify-api.js";
import { TRACKS, type WorkspaceSet, type WorkspaceTrack } from "../lib/workspace-data.js";
import {
  setSpotifyAccess,
  stopWaitingForSpotify,
  trySpotifyAgain,
  usePlayback,
} from "./playback.js";
import {
  chooseSpotifyDevice,
  forgetSpotifyDevices,
  learnSpotifyDevices,
  setSpotifyAccountName,
  useSpotifyDevices,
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
      const isThere =
        deviceRef === null
          ? devices.length > 0
          : devices.some((device) => device.ref === deviceRef);
      if (isThere) return world.spotify.play(trackId, positionMs);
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
    getSpotifyPlayer: () => world.spotify.look(),
    listSpotifyDevices: async () => {
      world.looks += 1;
      const devices = [...world.devices];
      return { devices, defaultRef: devices[0]?.ref ?? null };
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
const PHONE: SpotifyOpenDevice = { ...MAC, ref: "phone", name: "Ada's phone" };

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
    toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance"],
  });
  vi.stubGlobal("Audio", TimedAudioElement);
  world.spotify = new FakeSpotify();
  world.devices = [];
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
    expect(messages()).toEqual(["Spotify opened on Dee's MacBook. Playing."]);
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
    expect(messages()).toEqual([]);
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
  it("ends in one message and one wait, not one for every pass", async () => {
    world.devices = [MAC];
    open(onSpotify("s"));
    expect(state().setLoop({ startSeconds: 10, endSeconds: 40 })).toBeNull();
    state().playFrom(10);
    await pass(3);
    expect(world.spotify.heard).toBe("sp-s");

    // Closed in the middle of a pass.
    world.devices = [];
    await pass(60);
    expect(failures()).toHaveLength(1);
    expect(state().status).toBe("paused");
    const played = world.spotify.commands.filter((command) => command.startsWith("play"));
    expect(played).toHaveLength(2);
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

  it("is given up when it is gone, and Try again goes to what is there", async () => {
    learnSpotifyDevices({ devices: [MAC, PHONE], defaultRef: "mac" });
    chooseSpotifyDevice("phone");
    open(onSpotify("s"));
    world.devices = [MAC];
    world.problem = "device-gone";
    state().play();
    await pass(1);
    expect(failures()).toEqual([`${GONE} FlowGraph is connected as Ada Vale.`]);
    expect(useSpotifyDevices.getState().chosenRef).toBeNull();

    // The other device was there all along. Playing on it is for the DJ to say.
    await pass(30);
    expect(world.aimed).toEqual(["phone"]);
    trySpotifyAgain();
    await pass(1);
    expect(world.aimed).toEqual(["phone", null]);
    expect(world.spotify.heard).toBe("sp-s");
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
