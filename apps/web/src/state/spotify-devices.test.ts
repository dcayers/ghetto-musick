import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../lib/api.js";
import { elapsedMs } from "../lib/elapsed.js";
import type * as SpotifyApi from "../lib/spotify-api.js";
import {
  SpotifyLimitError,
  type SpotifyDeviceList,
  type SpotifyOpenDevice,
} from "../lib/spotify-api.js";
import {
  activeSince,
  chooseSpotifyDevice,
  forgetSpotifyDevices,
  goWithShownDevice,
  heardOfNoDevice,
  heardOnDevice,
  learnSpotifyDevices,
  onSpotifyDevices,
  playsOn,
  readSpotifyDevices,
  refToPlayOn,
  refreshSpotifyDevicesOnFocus,
  useSpotifyDevices,
  whereSpotifyPlays,
} from "./spotify-devices.js";
import { useWorkspace } from "./workspace.js";

const world = vi.hoisted(() => ({
  asked: 0,
  answer: (_isFresh: boolean): Promise<unknown> => Promise.resolve(null),
}));

vi.mock("../lib/spotify-api.js", async (original) => ({
  ...(await original<typeof SpotifyApi>()),
  listSpotifyDevices: (isFresh = false) => {
    world.asked += 1;
    return world.answer(isFresh);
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

const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);

afterEach(() => {
  vi.useRealTimers();
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "performance"] });
  forgetSpotifyDevices();
  useWorkspace.setState({ messages: [] });
  world.asked = 0;
});

describe("where Spotify will play", () => {
  it("is settled by a press of Play, for the songs that come later", () => {
    learnSpotifyDevices(listOf("mac", MAC, PHONE));
    goWithShownDevice();
    expect(state().playedOn).toEqual({ ref: "mac", name: "The mac", isOpen: true });

    // Pressed again with nothing to be seen, it is not that one any more.
    learnSpotifyDevices(listOf(null));
    goWithShownDevice();
    expect(state().playedOn).toBeNull();
  });

  it("asks for a choice when there is neither an active device nor a computer", () => {
    learnSpotifyDevices(listOf(null, device("speaker", { type: "Speaker" })));
    expect(whereSpotifyPlays(state())).toBe("Spotify: no device chosen");
    expect(refToPlayOn(state())).toBeNull();
  });

  it("is what the answer says that was on its way when Play was pressed, and no later one", async () => {
    vi.useFakeTimers();
    world.answer = () => Promise.resolve(listOf("mac", MAC));
    const reading = readSpotifyDevices();
    goWithShownDevice();
    await reading;
    expect(state().playedOn).toMatchObject({ ref: "mac" });

    forgetSpotifyDevices();
    world.answer = () => Promise.reject(new Error("Bad gateway"));
    const failing = readSpotifyDevices().catch(() => undefined);
    goWithShownDevice();
    await failing;
    learnSpotifyDevices(listOf("mac", MAC));
    expect(state().playedOn).toBeNull();
  });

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
    expect(state().chosen).toBeNull();
    expect(said()).toEqual([]);
  });

  it("is named in the Play, whether it was chosen or only shown", () => {
    expect(refToPlayOn(state())).toBeNull();
    learnSpotifyDevices(listOf("mac", PHONE, MAC));
    expect(refToPlayOn(state())).toBe("mac");
    chooseSpotifyDevice("phone");
    expect(refToPlayOn(state())).toBe("phone");
    // For the server to say that it is not there, and not to play elsewhere.
    learnSpotifyDevices(listOf("mac", MAC));
    expect(refToPlayOn(state())).toBe("phone");
  });

  it("can be the default by choice, and then stays when another becomes the active one", () => {
    learnSpotifyDevices(listOf("mac", PHONE, MAC));
    chooseSpotifyDevice("mac");
    expect(said()).toEqual(["Spotify will play on The mac."]);
    learnSpotifyDevices(listOf("phone", { ...PHONE, isActive: true }, MAC));
    expect(whereSpotifyPlays(state())).toBe("Spotify: The mac");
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

  it("stays chosen when it is gone, and nothing plays elsewhere because of it", () => {
    learnSpotifyDevices(listOf("mac", MAC));
    expect(playsOn(state())).toBeNull();
    expect(whereSpotifyPlays(state())).toBe("Spotify is not open on The phone");
    expect(said()).toEqual([
      "Spotify is no longer open on The phone. Open it there again, or choose another device.",
    ]);
    // Once is enough.
    learnSpotifyDevices(listOf("mac", MAC));
    expect(said()).toHaveLength(1);

    learnSpotifyDevices(listOf("mac", MAC, PHONE));
    expect(whereSpotifyPlays(state())).toBe("Spotify: The phone");
  });

  it("is said to be out of reach, and not closed, when it takes no commands any more", () => {
    learnSpotifyDevices(listOf("mac", MAC, { ...PHONE, isControllable: false }));
    expect(state().chosen?.ref).toBe("phone");
    expect(whereSpotifyPlays(state())).toBe("Spotify: The phone cannot be used");
    expect(said()).toEqual([
      "Spotify does not let other apps control The phone any more. Choose another device.",
    ]);
  });

  it("is not talked about while a message about a Play that failed is up", () => {
    useSpotifyDevices.setState({
      trouble: { message: "Gone.", phase: "waiting", update: null, note: null, offer: null },
    });
    learnSpotifyDevices(listOf("mac", MAC));
    useSpotifyDevices.setState({ trouble: null });
    expect(said()).toEqual([]);
  });

  it("is not carried over to another account", () => {
    forgetSpotifyDevices();
    expect(state()).toMatchObject({ list: null, chosen: null });
  });
});

describe("the device that the player names", () => {
  const mac = { ref: "mac", name: "The mac" };
  const phone = { ref: "phone", name: "The phone" };

  it("is not closed by a list of the same moment that leaves it out", async () => {
    heardOnDevice(mac);
    await pass(9);
    learnSpotifyDevices(listOf(null));
    expect(whereSpotifyPlays(state())).toBe("Spotify: The mac");
    // Said once more, and so it goes on.
    heardOnDevice(mac);
    await pass(9);
    learnSpotifyDevices(listOf(null));
    expect(whereSpotifyPlays(state())).toBe("Spotify: The mac");

    await pass(1);
    learnSpotifyDevices(listOf(null));
    expect(whereSpotifyPlays(state())).toBe("Spotify is not open");
    // The set was going there all the same.
    goWithShownDevice(false);
    expect(state().playedOn).toEqual({ ...mac, isOpen: false });
  });

  it("is closed by that list once ten seconds have gone by without another word", async () => {
    vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
    learnSpotifyDevices(listOf("mac", MAC, PHONE));
    heardOnDevice(phone);
    await pass(2);
    learnSpotifyDevices(listOf("mac", MAC));
    await pass(7);
    expect(whereSpotifyPlays(state())).toBe("Spotify: The phone");
    await pass(1);
    expect(whereSpotifyPlays(state())).toBe("Spotify: The mac");

    // Not when the player has named it again since, which was the last word on it.
    heardOnDevice(phone);
    await pass(2);
    learnSpotifyDevices(listOf("mac", MAC));
    await pass(5);
    heardOnDevice(phone);
    await pass(60);
    expect(whereSpotifyPlays(state())).toBe("Spotify: The phone");
    learnSpotifyDevices(listOf("mac", MAC));
    expect(whereSpotifyPlays(state())).toBe("Spotify: The mac");

    // Nor when a newer list has it.
    heardOnDevice(phone);
    learnSpotifyDevices(listOf("mac", MAC));
    await pass(2);
    learnSpotifyDevices(listOf("mac", MAC, PHONE));
    await pass(20);
    expect(whereSpotifyPlays(state())).toBe("Spotify: The phone");
  });

  it("was the active one only by a list that is new enough to tell", async () => {
    vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
    await pass(1);
    const before = elapsedMs();
    await pass(1);
    heardOnDevice(phone);
    learnSpotifyDevices(listOf("mac", { ...MAC, isActive: true }));
    const after = elapsedMs();
    expect(activeSince(before)).toBe("mac");
    expect(activeSince(after)).toBeNull();
    // Looked at again when the ten seconds are over, it is as old as it was.
    await pass(20);
    expect(whereSpotifyPlays(state())).toBe("Spotify: The mac");
    expect(activeSince(after)).toBeNull();
  });

  it("is closed at once when Spotify says that it is", () => {
    heardOnDevice(mac);
    heardOfNoDevice();
    learnSpotifyDevices(listOf(null));
    expect(whereSpotifyPlays(state())).toBe("Spotify is not open");
  });

  it("counts over the choice when the DJ moved the song after making it, and not before", async () => {
    learnSpotifyDevices(listOf("mac", MAC, PHONE));
    heardOnDevice(mac);
    const lookBefore = elapsedMs();
    await pass(2);
    chooseSpotifyDevice("phone");
    await pass(2);
    heardOnDevice({ ref: "tv", name: "The TV" }, lookBefore);
    expect(state().chosen).toEqual(phone);

    heardOnDevice(mac, elapsedMs());
    expect(state().chosen).toEqual(mac);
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

  it("shows what has just been opened, also when an older answer is on its way", async () => {
    world.answer = (isFresh) =>
      Promise.resolve(isFresh ? listOf("mac", MAC, PHONE) : listOf("mac", MAC));
    world.asked = 0;
    const looking = readSpotifyDevices();
    const opening = [readSpotifyDevices(true), readSpotifyDevices(true)];
    await looking;
    expect(state().list?.devices).toEqual([MAC]);
    await Promise.all(opening);
    expect(state().list?.devices).toEqual([MAC, PHONE]);
    expect(world.asked).toBe(2);
  });

  it("gives up on an answer that does not come, and asks again after that", async () => {
    vi.useFakeTimers();
    world.answer = () => new Promise(() => undefined);
    const failure = readSpotifyDevices().then(
      () => null,
      (error: unknown) => error,
    );
    await pass(25);
    expect(await failure).toBeInstanceOf(Error);
    expect(state().isReading).toBe(false);

    world.answer = () => Promise.resolve(listOf("mac", MAC));
    await readSpotifyDevices();
    expect(state().list?.devices).toEqual([MAC]);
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

  it("is not done again for a window that has only just been away", async () => {
    world.answer = () => Promise.resolve(listOf("mac", MAC));
    await readSpotifyDevices();
    for (let focus = 0; focus < 10; focus += 1) {
      await pass(1);
      refreshSpotifyDevicesOnFocus();
    }
    // At 5 and at 10 seconds.
    expect(world.asked).toBe(3);
  });

  it("is not done for a window while Spotify is to be left alone", async () => {
    world.answer = () =>
      Promise.reject(new SpotifyLimitError("Spotify is limiting requests right now", 503, 60));
    await expect(readSpotifyDevices()).rejects.toThrow();
    for (let focus = 0; focus < 59; focus += 1) {
      await pass(1);
      refreshSpotifyDevicesOnFocus();
    }
    expect(world.asked).toBe(1);
    await pass(1);
    refreshSpotifyDevicesOnFocus();
    expect(world.asked).toBe(2);
    await pass(0);

    // It did not say for how long this time. The gap is longer after each.
    forgetSpotifyDevices();
    world.asked = 0;
    world.answer = () => Promise.reject(new TypeError("Failed to fetch"));
    for (let focus = 0; focus < 31; focus += 1) {
      refreshSpotifyDevicesOnFocus();
      await pass(1);
    }
    // At 0, 10 and 30 seconds.
    expect(world.asked).toBe(3);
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
