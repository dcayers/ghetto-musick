import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../lib/api.js";
import type * as SpotifyApi from "../lib/spotify-api.js";
import type { SpotifyDeviceList, SpotifyOpenDevice } from "../lib/spotify-api.js";
import {
  chooseSpotifyDevice,
  forgetSpotifyDevices,
  learnSpotifyDevices,
  onSpotifyDevices,
  playsOn,
  readSpotifyDevices,
  useSpotifyDevices,
  whereSpotifyPlays,
} from "./spotify-devices.js";
import { useWorkspace } from "./workspace.js";

const world = vi.hoisted(() => ({
  asked: 0,
  answer: (): Promise<unknown> => Promise.resolve(null),
}));

vi.mock("../lib/spotify-api.js", async (original) => ({
  ...(await original<typeof SpotifyApi>()),
  listSpotifyDevices: () => {
    world.asked += 1;
    return world.answer();
  },
}));

const device = (ref: string, over: Partial<SpotifyOpenDevice> = {}): SpotifyOpenDevice => ({
  ref,
  name: `The ${ref}`,
  type: "Computer",
  isActive: false,
  isControllable: true,
  ...over,
});
const MAC = device("mac");
const PHONE = device("phone", { type: "Smartphone" });
const TV = device("tv", { isControllable: false });
const listOf = (defaultRef: string | null, ...devices: SpotifyOpenDevice[]): SpotifyDeviceList => ({
  devices,
  defaultRef,
});

const state = () => useSpotifyDevices.getState();
const said = () => useWorkspace.getState().messages.map(({ message }) => message);

beforeEach(() => {
  forgetSpotifyDevices();
  useWorkspace.setState({ messages: [] });
  world.asked = 0;
});

describe("where Spotify will play", () => {
  it("is the device the server would take, until the DJ chooses", () => {
    learnSpotifyDevices(listOf("mac", PHONE, MAC));
    expect(whereSpotifyPlays(state())).toBe("Spotify: The mac");

    chooseSpotifyDevice("phone");
    expect(whereSpotifyPlays(state())).toBe("Spotify: The phone");
    expect(said()).toEqual(["Spotify will play on The phone."]);
  });

  it("says when there is nowhere, and tells that from not knowing", () => {
    expect(whereSpotifyPlays(state())).toBe("Spotify: device not known");
    learnSpotifyDevices(listOf(null));
    expect(whereSpotifyPlays(state())).toBe("Spotify is not open");
    learnSpotifyDevices(listOf(null, TV));
    expect(whereSpotifyPlays(state())).toBe("Spotify: no usable device");
  });

  it("cannot be set to a device that is not there or cannot be controlled", () => {
    learnSpotifyDevices(listOf("mac", MAC, TV));
    chooseSpotifyDevice("tv");
    chooseSpotifyDevice("phone");
    expect(state().chosenRef).toBeNull();
    expect(said()).toEqual([]);
  });
});

describe("a chosen device", () => {
  beforeEach(() => {
    learnSpotifyDevices(listOf("mac", PHONE, MAC));
    chooseSpotifyDevice("phone");
    useWorkspace.setState({ messages: [] });
  });

  it("stays chosen for as long as it is there", () => {
    learnSpotifyDevices(listOf("mac", MAC, PHONE));
    expect(playsOn(state())?.ref).toBe("phone");
    expect(said()).toEqual([]);
  });

  it("is given up when it is gone, and the DJ is told where Spotify plays instead", () => {
    learnSpotifyDevices(listOf("mac", MAC));
    expect(state().chosenRef).toBeNull();
    expect(said()).toEqual([
      "Spotify is no longer open on The phone. It will play on The mac.",
    ]);
    // Coming back does not bring the choice back.
    learnSpotifyDevices(listOf("mac", MAC, PHONE));
    expect(playsOn(state())?.ref).toBe("mac");
  });

  it("is not carried over to another account", () => {
    forgetSpotifyDevices();
    expect(state()).toMatchObject({ list: null, chosenRef: null });
  });
});

describe("reading the devices", () => {
  it("asks once for everyone who wants to know at the same time", async () => {
    const heard: SpotifyDeviceList[] = [];
    const stop = onSpotifyDevices((list) => heard.push(list));
    world.answer = () => Promise.resolve(listOf("mac", MAC));
    const both = Promise.all([readSpotifyDevices(), readSpotifyDevices()]);
    expect(state().isReading).toBe(true);
    await both;
    stop();

    expect(world.asked).toBe(1);
    expect(heard).toHaveLength(1);
    expect(state()).toMatchObject({ isReading: false, failure: null });
    expect(whereSpotifyPlays(state())).toBe("Spotify: The mac");
  });

  it("keeps what it knew when it is turned away, and says why", async () => {
    learnSpotifyDevices(listOf("mac", MAC));
    world.answer = () => Promise.reject(new ApiError("Spotify is limiting requests.", 503));
    await expect(readSpotifyDevices()).rejects.toThrow();
    expect(state()).toMatchObject({ isReading: false, failure: "Spotify is limiting requests." });
    expect(whereSpotifyPlays(state())).toBe("Spotify: The mac");

    world.answer = () => Promise.reject(new TypeError("Failed to fetch"));
    await expect(readSpotifyDevices()).rejects.toThrow();
    expect(state().failure).toBe(
      "FlowGraph's server could not be reached, so Spotify was not asked.",
    );
  });

  it("does not take in an answer about the account that was connected before", async () => {
    let answer: (list: SpotifyDeviceList) => void = () => undefined;
    world.answer = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    const asked = readSpotifyDevices();
    forgetSpotifyDevices();
    answer(listOf("mac", MAC));
    await asked;
    expect(state().list).toBeNull();
  });
});
