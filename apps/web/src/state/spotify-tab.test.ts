import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../lib/api.js";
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
  askForTabPlayer,
  closeTabPlayer,
  hearAnswerForTab,
  heardFrom,
  offerTabPlayer,
  openTabPlayer,
} from "./spotify-tab.js";
import { useWorkspace } from "./workspace.js";

/**
 * Where Play goes when this tab is one of the devices, and what comes of a tab
 * that Spotify will not play in.
 */

const world = vi.hoisted(() => ({
  sdk: null as unknown as FakeSpotifySdk,
  lists: 0,
  /** The browser decodes protected sound. */
  canPlay: true,
  /** What the page asked for: Spotify's script, a key, a new key. */
  asked: [] as string[],
  /** Why there is no key, or no word on the connection. */
  error: null as Error | null,
  scopes: [] as string[],
}));

vi.mock("../lib/spotify-tab-player.js", async (original) => ({
  ...(await original<typeof TabPlayer>()),
  canPlaySpotify: async () => world.canPlay,
  loadSpotifySdk: async () => {
    world.asked.push("script");
    return world.sdk;
  },
}));
vi.mock("../lib/spotify-api.js", async (original) => ({
  ...(await original<typeof SpotifyApi>()),
  getSpotifyTabToken: async (isFresh = false) => {
    world.asked.push(isFresh ? "new key" : "key");
    if (world.error !== null) throw world.error;
    return "a-key";
  },
  beginSpotifyAuthorization: async () => "https://accounts.spotify.test/authorize",
  getSpotifyConnection: async () => {
    if (world.error !== null) throw world.error;
    return { connected: true, needsReconnect: false, scopes: world.scopes };
  },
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
  world.canPlay = true;
  world.asked = [];
  world.error = null;
  world.scopes = ["streaming"];
  forgetSpotifyDevices();
  useWorkspace.setState({ messages: [] });
});
afterEach(() => {
  closeTabPlayer();
  vi.unstubAllGlobals();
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
    learnSpotifyDevices(listOf("mac", MAC, device("ref-a", { name: "FlowGraph tab", type: "Tab" })));
    expect(names()).toEqual(["The mac", "FlowGraph tab"]);
  });

  it("is the only one of its kind that can be chosen", async () => {
    const tab = { name: "FlowGraph tab", type: "Tab" };
    learnSpotifyDevices(listOf(null, device("ref-other", tab)));
    expect(whereSpotifyPlays(state())).toBe("Spotify is not open");
    openTabPlayer();
    await opens("a");
    learnSpotifyDevices(listOf(null, device("ref-other", tab), device("ref-a", tab)));

    expect(openDevices(state()).map(({ isControllable }) => isControllable)).toEqual([false, true]);
    chooseSpotifyDevice("ref-other");
    expect(state().chosen).toBeNull();
    chooseSpotifyDevice("ref-a");
    expect(state().chosen?.ref).toBe("ref-a");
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
    openTabPlayer();
    await opens("a");
    activateTabPlayer();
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
    goWithShownDevice();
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

  it("stays the choice when it was chosen and is given up, as any device that is closed", async () => {
    learnSpotifyDevices(listOf("mac", MAC));
    openTabPlayer();
    await opens("a");
    chooseSpotifyDevice("ref-a");
    useWorkspace.setState({ messages: [] });
    heardItHasGone("ref-a");
    await opens("b");
    heardItHasGone("ref-b");
    await settle();

    expect(said()).toEqual([`${TAB_TROUBLE.refused} Choose another device to play on.`]);
    // The server says so of a device that is not there, and the set is held.
    expect(refToPlayOn(state())).toBe("ref-b");
    expect(whereSpotifyPlays(state())).toBe("Spotify is not open on FlowGraph tab");
    learnSpotifyDevices(listOf("mac", MAC));
    expect(said()).toHaveLength(1);
    chooseSpotifyDevice("mac");
    expect(refToPlayOn(state())).toBe("mac");
  });

  it("is opened once more, with a new key, when Spotify does not take the one it had", async () => {
    learnSpotifyDevices(listOf("mac", MAC));
    openTabPlayer();
    await opens("a");
    world.asked = [];
    world.sdk.newest.says("authentication_error");
    await opens("b");

    expect(world.asked).toEqual(["script", "new key"]);
    expect(said()).toEqual([]);
    expect(refToPlayOn(state())).toBe("ref-b");
    // Which it goes on with, as before.
    world.sdk.newest.askForKey();
    await settle();
    expect(world.asked.at(-1)).toBe("key");

    world.sdk.newest.says("authentication_error");
    expect(state().tabTrouble).toBe(TAB_TROUBLE.key);
    expect(said()).toEqual([`${TAB_TROUBLE.key} Songs play in the Spotify app instead.`]);
    expect(TAB_TROUBLE.key).toMatch(/Reload the page.*connect Spotify again/);
  });

  it("is opened again the next time as well when songs have played in it since", async () => {
    openTabPlayer();
    await opens("a");
    world.sdk.newest.says("authentication_error");
    await opens("b");
    heardFrom("ref-b");
    world.sdk.newest.says("authentication_error");
    await opens("c");
    expect(refToPlayOn(state())).toBe("ref-c");
  });

  it.each([
    "You are signed out of FlowGraph. Sign in and press Play.",
    "Spotify is not connected.",
  ])("does not say that songs play elsewhere when they do not (%s)", async (why) => {
    world.error = new ApiError(why, why.startsWith("You") ? 401 : 409);
    openTabPlayer();
    await settle();
    expect(said()).toEqual([why]);
  });

  it("is not given up when songs have played in it since", async () => {
    openTabPlayer();
    await opens("a");
    heardItHasGone("ref-a");
    await opens("b");
    heardFrom("ref-b");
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

describe("a browser that cannot play Spotify", () => {
  it("is asked before anything else, and gets no script, no key and no message", async () => {
    world.canPlay = false;
    learnSpotifyDevices(listOf("mac", MAC));
    openTabPlayer();
    await settle();

    expect(world.asked).toEqual([]);
    expect(world.sdk.players).toEqual([]);
    expect(said()).toEqual([]);
    // In the choice of devices, for who looks for it there.
    expect(state().tabTrouble).toBe(TAB_TROUBLE.browser);
    expect(refToPlayOn(state())).toBe("mac");
  });

  it("does not offer to ask Spotify for it", async () => {
    world.canPlay = false;
    await offerTabPlayer(() => true);
    expect(state().mayAskForTab).toBe(false);
    world.canPlay = true;
    await offerTabPlayer(() => false);
    expect(state().mayAskForTab).toBe(false);
    await offerTabPlayer(() => true);
    expect(state().mayAskForTab).toBe(true);
  });
});

describe("coming back from Spotify, which was asked for the tab", () => {
  /** A page at this address, with what the browser has kept for this tab. */
  function load(search: string, kept = new Map<string, string>()) {
    const location = { pathname: "/", search, hash: "", assign: vi.fn() };
    const history = {
      state: null,
      replaceState: vi.fn((_state: unknown, _title: string, address: string) => {
        location.search = new URL(address, "http://localhost").search;
      }),
    };
    const sessionStorage = {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
    };
    vi.stubGlobal("window", { location, history, sessionStorage });
    return { location, kept };
  }
  /** The DJ has gone to Spotify for it, and this is the page after that. */
  async function returned(search: string) {
    const { location, kept } = load("");
    askForTabPlayer();
    await settle();
    expect(location.assign).toHaveBeenCalledWith("https://accounts.spotify.test/authorize");
    const page = load(search, kept);
    hearAnswerForTab();
    await settle();
    return page;
  }

  it("says that it can play, and leaves nothing for the import to open", async () => {
    const { location, kept } = await returned("?set=1&spotify=connected");
    expect(location.search).toBe("?set=1");
    expect(said()).toEqual(["Spotify can play in this tab now. Press Play."]);
    expect(kept.size).toBe(0);
  });

  it("does not take the address's word for it", async () => {
    world.scopes = [];
    await returned("?spotify=connected");
    expect(said()).toEqual(["Spotify could not be connected. Try again."]);
  });

  it("does not say that it went wrong when that is not known", async () => {
    world.error = new TypeError("Failed to fetch");
    await returned("?spotify=connected");
    expect(said()).toEqual([
      "FlowGraph could not check whether Spotify can play in this tab now. Reload the page to see.",
    ]);
  });

  it("says so when the answer was no", async () => {
    await returned("?spotify=denied");
    expect(said()).toEqual(["Spotify was not connected — access was declined."]);
  });

  it("leaves the answer to the import when that is what asked", async () => {
    const { location } = load("?spotify=connected");
    hearAnswerForTab();
    await settle();
    expect(location.search).toBe("?spotify=connected");
    expect(said()).toEqual([]);
  });
});
