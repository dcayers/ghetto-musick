import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeSpotifySdk } from "../lib/fake-spotify-sdk.js";
import type * as SpotifyApi from "../lib/spotify-api.js";
import type { SpotifyDeviceList, SpotifyOpenDevice } from "../lib/spotify-api.js";
import type * as TabPlayer from "../lib/spotify-tab-player.js";
import { TAB_TROUBLE } from "../lib/spotify-tab-player.js";
import {
  chooseSpotifyDevice,
  forgetSpotifyDevices,
  goWithShownDevice,
  heardItHasGone,
  heardOnDevice,
  learnSpotifyDevices,
  openDevices,
  refToPlayOn,
  useSpotifyDevices,
  whereSpotifyPlays,
} from "./spotify-devices.js";
import {
  activateTabPlayer,
  closeTabPlayer,
  openTabPlayer,
  songTakenFor,
} from "./spotify-tab.js";
import { useWorkspace } from "./workspace.js";

/**
 * Where Play goes when this tab is one of the devices, and what comes of a tab
 * that Spotify will not play in.
 */

const world = vi.hoisted(() => ({ sdk: null as unknown as FakeSpotifySdk, lists: 0 }));

vi.mock("../lib/spotify-tab-player.js", async (original) => ({
  ...(await original<typeof TabPlayer>()),
  loadSpotifySdk: async () => world.sdk,
}));
vi.mock("../lib/spotify-api.js", async (original) => ({
  ...(await original<typeof SpotifyApi>()),
  getSpotifyTabToken: async () => "a-key",
  openSpotifyTab: async (deviceId: string) => `ref-${deviceId}`,
  listSpotifyDevices: async () => {
    world.lists += 1;
    return useSpotifyDevices.getState().list ?? { devices: [], defaultRef: null };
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
const MAC = device("mac", { isActive: true });
const PHONE = device("phone", { type: "Smartphone" });
const listOf = (defaultRef: string | null, ...devices: SpotifyOpenDevice[]): SpotifyDeviceList => ({
  devices,
  defaultRef,
});

const state = () => useSpotifyDevices.getState();
const said = () => useWorkspace.getState().messages.map(({ message }) => message);
const settle = () => vi.advanceTimersByTimeAsync(0);

/** Spotify's player in the tab opens, as this device of Spotify's. */
async function opens(deviceId: string) {
  await settle();
  world.sdk.newest.says("ready", { device_id: deviceId });
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers();
  world.sdk = new FakeSpotifySdk();
  world.lists = 0;
  forgetSpotifyDevices();
  useWorkspace.setState({ messages: [] });
});
afterEach(() => {
  closeTabPlayer();
  vi.useRealTimers();
});

describe("a tab that is a Spotify player", () => {
  it("is where Play goes, whatever else is open, from when it is ready", async () => {
    learnSpotifyDevices(listOf("mac", MAC, PHONE));
    openTabPlayer();
    await settle();
    expect(refToPlayOn(state())).toBe("mac");

    await opens("a");
    expect(whereSpotifyPlays(state())).toBe("Spotify: FlowGraph tab");
    expect(refToPlayOn(state())).toBe("ref-a");
    // Something may be waiting for a place to play.
    expect(world.lists).toBe(1);
  });

  it("is in the choice, listed by Spotify or not, and once", async () => {
    openTabPlayer();
    await opens("a");
    const names = () => openDevices(state()).map(({ name }) => name);
    expect(names()).toEqual(["FlowGraph tab"]);

    learnSpotifyDevices(listOf("mac", MAC));
    expect(names()).toEqual(["FlowGraph tab", "The mac"]);
    learnSpotifyDevices(listOf("mac", MAC, device("ref-a", { name: "FlowGraph tab" })));
    expect(names()).toEqual(["The mac", "FlowGraph tab"]);
  });

  it("gives way to the device the DJ chooses, and comes back when it is chosen", async () => {
    openTabPlayer();
    await opens("a");
    learnSpotifyDevices(listOf("mac", MAC, PHONE));

    chooseSpotifyDevice("phone");
    expect(refToPlayOn(state())).toBe("phone");
    chooseSpotifyDevice("ref-a");
    expect(refToPlayOn(state())).toBe("ref-a");
    expect(said()).toEqual(["Spotify will play on The phone.", "Spotify will play on FlowGraph tab."]);

    // No word of its being left out of a list: its player says that it is there.
    learnSpotifyDevices(listOf("mac", MAC));
    expect(said()).toHaveLength(2);
  });

  it("gives way to the device the DJ moves the song to in Spotify", async () => {
    openTabPlayer();
    await opens("a");
    learnSpotifyDevices(listOf("mac", MAC, PHONE));
    goWithShownDevice();
    heardOnDevice({ ref: "ref-a", name: "FlowGraph tab" });
    heardOnDevice({ ref: "phone", name: "The phone" }, 0);
    expect(refToPlayOn(state())).toBe("phone");
  });

  it("is left out while Spotify has lost it, and is the choice again after", async () => {
    learnSpotifyDevices(listOf("mac", MAC));
    openTabPlayer();
    await opens("a");
    world.sdk.newest.says("not_ready", { device_id: "a" });
    expect(refToPlayOn(state())).toBe("mac");

    await opens("a");
    expect(refToPlayOn(state())).toBe("ref-a");
  });

  it("lets the sound start with a press", async () => {
    activateTabPlayer();
    openTabPlayer();
    await opens("a");
    activateTabPlayer();
    expect(world.sdk.newest.activations).toBe(1);
  });

  it("is closed with the account", async () => {
    openTabPlayer();
    await opens("a");
    closeTabPlayer();
    expect(state().tab).toBeNull();
    expect(world.sdk.newest.isConnected).toBe(false);
  });
});

describe("a tab that Spotify will not play in", () => {
  it("is opened again, and is what was chosen under its new name", async () => {
    openTabPlayer();
    await opens("a");
    chooseSpotifyDevice("ref-a");

    heardItHasGone("ref-a");
    expect(state().tab).toBeNull();
    await opens("b");

    expect(world.sdk.players.map(({ isConnected }) => isConnected)).toEqual([false, true]);
    expect(refToPlayOn(state())).toBe("ref-b");
    expect(whereSpotifyPlays(state())).toBe("Spotify: FlowGraph tab");
  });

  it("is given up when it is refused twice, and the other devices are used as before", async () => {
    learnSpotifyDevices(listOf("mac", MAC));
    openTabPlayer();
    await opens("a");
    chooseSpotifyDevice("ref-a");
    goWithShownDevice();
    useWorkspace.setState({ messages: [] });
    heardItHasGone("ref-a");
    await opens("b");
    heardItHasGone("ref-b");
    await settle();

    expect(state().tabTrouble).toBe(TAB_TROUBLE.refused);
    expect(said()).toEqual([`${TAB_TROUBLE.refused} Songs play in the Spotify app instead.`]);
    expect(refToPlayOn(state())).toBe("mac");
    // Not tried again until the page is loaded again, or the account is another.
    openTabPlayer();
    await settle();
    expect(world.sdk.players).toHaveLength(2);
  });

  it("is not given up when songs have played in it since", async () => {
    openTabPlayer();
    await opens("a");
    heardItHasGone("ref-a");
    await opens("b");
    songTakenFor("ref-b");
    heardItHasGone("ref-b");
    await opens("c");
    expect(refToPlayOn(state())).toBe("ref-c");
  });

  it("says why, and the other devices are used as before", async () => {
    learnSpotifyDevices(listOf("mac", MAC));
    openTabPlayer();
    await settle();
    world.sdk.newest.says("account_error");

    expect(said()).toEqual([`${TAB_TROUBLE.account} Songs play in the Spotify app instead.`]);
    expect(refToPlayOn(state())).toBe("mac");
  });
});
