import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeSpotify, TimedAudioElement } from "../lib/playback/fake-listening.js";
import type * as SpotifyApi from "../lib/spotify-api.js";
import {
  SpotifyLimitError,
  type SpotifyDeviceProblem,
  type SpotifyOpenDevice,
  type SpotifyStartReason,
} from "../lib/spotify-api.js";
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
const NOT_CHOSEN = "It is not clear on which device Spotify should play.";
const CONNECTED_AS = `${CLOSED} FlowGraph is connected as Ada Vale.`;

const world = vi.hoisted(() => ({
  spotify: null as unknown as FakeSpotify,
  devices: [] as SpotifyOpenDevice[],
  /** Open as well, and Spotify leaves them out of its list. */
  unlisted: [] as SpotifyOpenDevice[],
  /** Listed, and no command wakes them. */
  areAsleep: false,
  /** Spotify is closed as soon as it has said what it is playing. */
  /** Nothing is on anywhere, and the player has nothing to say. */
  isNoneActive: false,
  closesAfterLook: false,
  /** Where Spotify is playing. */
  soundsOn: null as SpotifyOpenDevice | null,
  /** How far the song is behind because of the move. */
  lostMs: 0,
  readError: null as Error | null,
  problem: "no-device" as SpotifyDeviceProblem,
  /** The device each Play was for, in order. */
  aimed: [] as (string | null)[],
  /** What each of them came from. */
  startedBy: [] as SpotifyStartReason[],
  /** What a Play is answered with, when that is not about a device. */
  playError: null as Error | null,
  /** Where the listener puts music on just before the song that has waited is sent. */
  lateMusicOn: null as SpotifyOpenDevice | null,
  looks: 0,
}));

vi.mock("../lib/spotify-api.js", async (original) => {
  const real = await original<typeof SpotifyApi>();
  return {
    ...real,
    playOnSpotify: async (
      trackId: string,
      positionMs: number,
      deviceRef: string | null,
      startedBy: SpotifyStartReason,
      mayGoElsewhere = false,
    ) => {
      world.aimed.push(deviceRef);
      world.startedBy.push(startedBy);
      if (world.playError !== null) throw world.playError;
      const { devices, readError, lateMusicOn } = world;
      const active = [...devices, ...world.unlisted].find((device) => device.isActive);
      const computers = devices.filter((device) => device.type === "Computer");
      // As the server does it: the device that is named and no other, unless it
      // has gone and need not be that one. Without one a press goes to more
      // devices than a set that goes on. This is a copy of that rule
      // (`spotify-playback.service.ts`), which has tests of its own. The
      // server also looks whether something is on before it goes elsewhere.
      let target = [...devices, ...world.unlisted].find((device) => device.ref === deviceRef);
      let { problem } = world;
      const isAnywhere = deviceRef === null || (mayGoElsewhere && target === undefined);
      // With an empty list a press goes to wherever Spotify is active.
      if (isAnywhere && devices.length === 0 && startedBy === "press") target = active;
      if (isAnywhere && devices.length > 0) {
        if (startedBy === "press") target = active ?? (readError === null ? computers[0] : undefined);
        else if (readError === null && computers.length === 1 && (active ?? computers[0]) === computers[0]) {
          target = computers[0];
        }
        if (target === undefined && deviceRef === null) problem = "device-not-chosen";
      }
      if (startedBy === "wait" && lateMusicOn !== null) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        throw new real.SpotifyDeviceError("Something is on.", 409, "in-use", [lateMusicOn]);
      }
      if (target !== undefined && (!world.areAsleep || target.isActive)) {
        const started = await world.spotify.play(trackId, positionMs);
        world.soundsOn = target;
        world.lostMs = 0;
        const isUnseen = deviceRef === null && readError !== null;
        return {
          ...started,
          device: isUnseen
            ? { ref: null, name: "Spotify", type: null, isActive: true }
            : { ...target, isActive: true },
        };
      }
      world.spotify.commands.push(`play ${trackId} ${Math.round(positionMs / 1000)}`);
      await new Promise((resolve) => setTimeout(resolve, 300));
      throw new real.SpotifyDeviceError(
        problem === "device-gone" ? GONE : problem === "device-not-chosen" ? NOT_CHOSEN : CLOSED,
        409,
        problem,
        readError === null ? [...devices] : null,
      );
    },
    pauseSpotify: () => world.spotify.pause(),
    getSpotifyPlayer: async () => {
      // Closed, it has nothing to say about a song either.
      const isAnyOpen = world.devices.length + world.unlisted.length > 0;
      world.spotify.isOpen = isAnyOpen && !world.isNoneActive;
      const seen = await world.spotify.look();
      if (world.closesAfterLook) world.devices = [];
      return {
        ...seen,
        progressMs: seen.progressMs === null ? null : seen.progressMs - world.lostMs,
        device: seen.device && (world.soundsOn ?? seen.device),
      };
    },
    listSpotifyDevices: async () => {
      world.looks += 1;
      if (world.readError !== null) throw world.readError;
      const devices = [...world.devices];
      const usable = devices.filter((device) => device.isControllable);
      const target =
        usable.find((device) => device.isActive) ??
        usable.find((device) => device.type === "Computer");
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
const OFFICE: SpotifyOpenDevice = { ...MAC, ref: "office", name: "Office iMac" };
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
    items: tracks.map(({ id }, index) => ({ id: `item-${index}`, trackId: id, notes: null })),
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
  world.unlisted = [];
  world.areAsleep = false;
  world.closesAfterLook = false;
  world.isNoneActive = false;
  world.soundsOn = null;
  world.lostMs = 0;
  world.readError = null;
  world.problem = "no-device";
  world.aimed = [];
  world.startedBy = [];
  world.playError = null;
  world.lateMusicOn = null;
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
    const closed = "Spotify is no longer active on any device. Open it, then press Play.";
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

  it("shows what else is open when the device it was on has closed", async () => {
    await nearlyRound();
    // Open all the time, and not the active one, so the player says nothing of it.
    world.devices = [OFFICE];
    world.isNoneActive = true;
    await pass(3);
    expect(state().status).toBe("paused");
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: Office iMac");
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
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify is not open on Ada's phone");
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

  it("is where the set goes on when a list leaves it out, and nothing says that it is closed", async () => {
    world.devices = [MAC, PHONE];
    await readSpotifyDevices();
    chooseSpotifyDevice("phone");
    open(onSpotify("s"), file("f"), onSpotify("t"));
    state().playFrom(90);
    await pass(30);
    // It is open, and Spotify plays on it. Only its list does not have it.
    world.unlisted = [PHONE];
    world.devices = [MAC];
    await readSpotifyDevices();
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: Ada's phone");
    expect(messages().at(-1)).toBe(
      "Spotify does not list Ada's phone right now. The set still goes there. " +
        "If Spotify is closed on it, open it again or choose another device.",
    );
    await pass(90);
    expect(world.aimed).toEqual(["phone", "phone"]);
    expect(world.soundsOn).toBe(PHONE);
    expect(messages().filter((said) => said.includes("not open") || said.includes("no longer"))).toEqual([]);
  });

  it("is the one of the moment a device appears, not of the moment Play was pressed", async () => {
    world.devices = [MAC, PHONE];
    world.areAsleep = true;
    world.problem = "no-active-device";
    await readSpotifyDevices();
    open(onSpotify("s"));
    state().play();
    await pass(1);
    // It was not tried on that one yet, and is.
    chooseSpotifyDevice("phone");
    await pass(1);
    expect(world.aimed).toEqual(["mac", "phone"]);
    expect(trouble()?.note).toBe(
      "Waiting for Ada's phone. The song starts by itself when it is ready.",
    );

    world.devices = [{ ...MAC, isActive: true }, PHONE, SPEAKER];
    await pass(20);
    expect(world.aimed).toEqual(["mac", "phone"]);
    expect(trouble()).toMatchObject({ phase: "waiting", offer: null });

    world.devices = [MAC, { ...PHONE, isActive: true }, SPEAKER];
    await pass(8);
    expect(world.aimed).toEqual(["mac", "phone", "phone"]);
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

describe("a set that comes to its first song on Spotify by itself", () => {
  /** A file of 100 seconds, with this open by the time it ends. Nobody touches the window. */
  async function comesTo(devices: SpotifyOpenDevice[], over: Partial<typeof world> = {}) {
    open(file("f"), onSpotify("s"));
    await readSpotifyDevices().catch(() => undefined);
    state().playFrom(90);
    await pass(5);
    world.devices = devices;
    Object.assign(world, over);
    await pass(7);
  }

  it("goes on on the only computer, and says so", async () => {
    await comesTo([MAC, SPEAKER]);
    expect([world.aimed, world.startedBy]).toEqual([[null], ["set"]]);
    expect(world.soundsOn).toBe(MAC);
    expect(messages()).toContain("Playing on Ada's MacBook.");
  });

  it("is held on a speaker that has turned up, says why, and goes on with one press", async () => {
    await comesTo([SPEAKER]);
    expect(state().status).toBe("paused");
    expect(world.soundsOn).toBeNull();
    expect(failures()).toEqual([`The set is paused here. ${NOT_CHOSEN}`]);
    expect(messages()).toEqual(failures());
    expect(trouble()).toMatchObject({
      phase: "waiting",
      note: "Waiting for Spotify. The song starts on the device you choose, or by itself when it is ready on a computer.",
      offer: { name: "Kitchen speaker", isActive: false },
    });
    // Not by itself, however long it is there.
    await pass(60);
    expect(world.aimed).toEqual([null]);

    playOnOfferedDevice();
    await pass(1);
    expect(state().status).toBe("playing");
    expect(world.soundsOn).toBe(SPEAKER);
    expect(failures()).toEqual([]);
  });

  it("does not take over a phone with somebody's music on it, which is said", async () => {
    await comesTo([{ ...PHONE, isActive: true }]);
    expect(world.soundsOn).toBeNull();
    expect(trouble()?.offer).toMatchObject({ name: "Ada's phone", isActive: true });
  });

  it("asks which of two computers, and starts on the one that is picked from the list", async () => {
    await comesTo([MAC, OFFICE]);
    expect(world.soundsOn).toBeNull();
    expect(trouble()?.offer).toMatchObject({ name: "Ada's MacBook" });

    chooseSpotifyDevice("office");
    await pass(1);
    expect(world.soundsOn).toBe(OFFICE);
  });

  it("is held when nobody can say what is open, and goes on by itself on a computer", async () => {
    await comesTo([MAC], { readError: new Error("Bad gateway") });
    expect(state().status).toBe("paused");
    expect(failures()).toEqual([`The set is paused here. ${NOT_CHOSEN}`]);

    world.readError = null;
    await pass(15);
    expect(world.soundsOn).toBe(MAC);
    expect(state().status).toBe("playing");
  });

  it("goes where the screen said that it would when Play was pressed, also with more open", async () => {
    world.devices = [MAC, OFFICE];
    await comesTo([MAC, OFFICE, { ...PHONE, isActive: true }]);
    expect([world.aimed, world.startedBy]).toEqual([["mac"], ["set"]]);

    state().stop();
    state().stop();
    await pass(2);
    world.aimed = [];
    world.soundsOn = null;
    world.devices = [MAC, OFFICE];
    world.problem = "device-gone";
    const SPARE = { ...OFFICE, ref: "spare", name: "Spare laptop" };
    await comesTo([OFFICE, SPARE]);
    expect(world.aimed).toEqual(["mac"]);
    expect(trouble()).toMatchObject({
      note: "Waiting for Ada's MacBook. The song starts by itself when it is ready.",
      offer: { name: "Office iMac" },
    });
  });

  it("goes on on the only computer when the one that it was going to has gone, and says so", async () => {
    world.devices = [MAC, OFFICE];
    await comesTo([OFFICE]);
    expect(world.aimed).toEqual(["mac"]);
    expect(world.soundsOn).toBe(OFFICE);
    expect(messages()).toContain("Playing on Office iMac.");
  });

  it("goes to the device that came on screen right after Play was pressed", async () => {
    world.devices = [{ ...MAC, isActive: true }, OFFICE];
    open(file("f"), onSpotify("s"));
    const reading = readSpotifyDevices();
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: looking for a device");
    state().playFrom(90);
    await reading;
    await pass(12);
    expect([world.aimed, world.startedBy]).toEqual([["mac"], ["set"]]);
  });

  it("goes to the computer that is left when its device has closed on the way", async () => {
    world.devices = [{ ...PHONE, isActive: true }];
    await readSpotifyDevices();
    open(file("f"), onSpotify("s"));
    state().playFrom(90);
    await pass(5);
    world.devices = [MAC];
    await readSpotifyDevices();
    // Not listed is not closed. That is for Spotify to say, when it is asked to play there.
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: Ada's phone");
    await pass(7);
    expect(world.aimed).toEqual(["phone"]);
    expect(world.soundsOn).toBe(MAC);
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: Ada's MacBook");
  });

  it("does not go by where an earlier set was, once Play was pressed with that closed", async () => {
    world.devices = [{ ...SPEAKER, isActive: true }];
    await readSpotifyDevices();
    open(onSpotify("s"));
    state().play();
    await pass(2);
    state().stop();
    state().stop();
    await pass(2);
    expect(world.soundsOn?.ref).toBe("speaker");

    world.devices = [];
    await readSpotifyDevices();
    await comesTo([MAC]);
    expect(world.soundsOn).toBe(MAC);
  });

  it("goes on on a device that a list had left out while the song was on it", async () => {
    world.devices = [{ ...SPEAKER, isActive: true }];
    await readSpotifyDevices();
    open(onSpotify("s"), onSpotify("t"));
    state().playFrom(80);
    await pass(2);
    world.devices = [MAC];
    await readSpotifyDevices();
    world.devices = [MAC, { ...SPEAKER, isActive: true }];
    await pass(20);
    expect(world.aimed).toEqual(["speaker", "speaker"]);
  });

  it("goes on on a device that Spotify never lists, after minutes of files too", async () => {
    const TV: SpotifyOpenDevice = { ...SPEAKER, ref: "tv", name: "Living room TV" };
    world.devices = [MAC, OFFICE];
    await readSpotifyDevices();
    open(onSpotify("s"), file("f"), onSpotify("t"));
    state().playFrom(80);
    await pass(3);
    // The DJ sends the song to the television, in Spotify.
    world.unlisted = [TV];
    world.soundsOn = TV;
    await pass(30);
    await readSpotifyDevices();
    await pass(95);
    expect(world.aimed).toEqual(["mac", "tv"]);
    expect(world.startedBy).toEqual(["press", "set"]);
    expect(world.soundsOn?.ref).toBe("tv");
    expect(state().status).toBe("playing");
  });

  it("goes to the device chosen since, when another set has the song that was cut off", async () => {
    world.devices = [MAC, PHONE];
    await readSpotifyDevices();
    open(file("f"), onSpotify("s"));
    state().playFrom(120);
    await pass(3);
    expect(world.aimed).toEqual(["mac"]);
    // Nothing is sent for this one any more, so nothing says that it is over.
    world.spotify.listenerPauses();
    await pass(6);
    expect(state().status).toBe("paused");

    chooseSpotifyDevice("phone");
    open(file("f"), onSpotify("s"));
    state().playFrom(90);
    await pass(20);
    expect(world.aimed).toEqual(["mac", "phone"]);
    expect(world.startedBy).toEqual(["press", "set"]);
  });

  it("goes on after a pause on a device that Spotify never lists", async () => {
    const TV: SpotifyOpenDevice = { ...SPEAKER, ref: "tv", name: "Living room TV" };
    world.unlisted = [{ ...TV, isActive: true }];
    world.soundsOn = TV;
    await readSpotifyDevices();
    open(onSpotify("s"));
    state().play();
    await pass(4);
    state().pause();
    await pass(70);
    // The window gets the focus, or the DJ opens the choice of devices.
    world.devices = [MAC];
    await readSpotifyDevices();
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: Living room TV");
    state().play();
    await pass(4);
    expect(state().status).toBe("playing");
    expect(world.aimed.at(-1)).toBe("tv");
    expect(world.soundsOn?.ref).toBe("tv");
    expect(failures()).toEqual([]);
  });

  it("goes on on a device that one list has missed, with another computer open", async () => {
    world.devices = [{ ...MAC, isActive: true }, OFFICE];
    await readSpotifyDevices();
    open(file("f"), onSpotify("s"));
    state().playFrom(60);
    await pass(20);
    world.devices = [OFFICE];
    await readSpotifyDevices();
    world.devices = [MAC, OFFICE];
    await pass(22);
    expect(world.aimed).toEqual(["mac"]);
    expect(world.soundsOn).toBe(MAC);
    expect(trouble()).toBeNull();
  });

  it("goes to no other device than the one the DJ chose, though that has gone", async () => {
    world.devices = [MAC, PHONE];
    await readSpotifyDevices();
    chooseSpotifyDevice("phone");
    world.problem = "device-gone";
    await comesTo([MAC]);
    expect(world.aimed).toEqual(["phone"]);
    expect(world.soundsOn).toBeNull();
    expect(state().status).toBe("paused");
  });

  it("is not a press because the DJ pressed something in the same song long before", async () => {
    world.devices = [{ ...MAC, isActive: true }];
    await readSpotifyDevices();
    open(onSpotify("s"), file("f"), onSpotify("s"));
    state().play();
    await pass(5);
    // So little that Spotify is not told of it.
    state().seek(state().positionSeconds + 0.2);
    await pass(100);
    expect(world.aimed).toEqual(["mac"]);

    world.devices = [{ ...PHONE, isActive: true }];
    await readSpotifyDevices();
    await pass(96);
    expect(world.startedBy).toEqual(["press", "set"]);
    expect(state().status).toBe("paused");
    expect(trouble()?.offer).toMatchObject({ name: "Ada's phone" });
  });

  it("is a press when the DJ goes to the song, also while Spotify is still busy with another", async () => {
    world.devices = [{ ...PHONE, isActive: true }];
    open(file("f"), onSpotify("s"), onSpotify("t"));
    state().playFrom(10);
    await pass(1);
    state().step(1);
    state().step(1);
    await pass(2);
    expect(world.startedBy).toEqual(["press", "press"]);
    expect(world.soundsOn?.ref).toBe("phone");
    await pass(110);
    expect(world.startedBy).toEqual(["press", "press"]);
  });
});

describe("a device that is offered", () => {
  it("is gone to when the DJ says yes, also when no list on screen has it", async () => {
    world.devices = [MAC];
    await readSpotifyDevices();
    open(file("f"), onSpotify("s"));
    state().playFrom(90);
    await pass(5);
    world.devices = [SPEAKER];
    world.problem = "device-gone";
    while (world.aimed.length === 0) await pass(0.05);
    // It came with the refusal. From then on nothing can be read.
    world.readError = new Error("Bad gateway");
    await pass(1);
    expect(useSpotifyDevices.getState().list?.devices).toEqual([MAC]);
    expect(trouble()?.offer).toMatchObject({ name: "Kitchen speaker" });

    playOnOfferedDevice();
    await pass(1);
    expect(world.aimed).toEqual(["mac", "speaker"]);
    expect(world.soundsOn).toBe(SPEAKER);
    expect(useSpotifyDevices.getState().chosen).toEqual({ ref: "speaker", name: SPEAKER.name });
  });
});

describe("a song that has waited", () => {
  it("goes on waiting for its own device when that one would not start", async () => {
    world.devices = [MAC];
    await readSpotifyDevices();
    open(onSpotify("s"));
    world.devices = [];
    state().play();
    await pass(1);

    // It is back and asleep, beside a phone that is on and quiet.
    world.areAsleep = true;
    world.problem = "no-active-device";
    world.devices = [MAC, { ...PHONE, isActive: true }];
    await pass(6);
    expect(world.aimed).toEqual(["mac", "mac"]);
    expect(trouble()?.note).toBe(
      "Waiting for Ada's MacBook. The song starts by itself when it is ready.",
    );
    // The phone is put down and picked up again.
    world.devices = [MAC, PHONE];
    await pass(6);
    world.devices = [MAC, { ...PHONE, isActive: true }];
    await pass(12);
    expect(world.aimed).toEqual(["mac", "mac"]);
    expect(trouble()?.offer).toMatchObject({ ref: "phone" });
  });

  it("is not started on another computer than the one the DJ was shown", async () => {
    world.devices = [MAC];
    await readSpotifyDevices();
    open(onSpotify("s"));
    world.devices = [];
    state().play();
    await pass(1);
    expect(world.aimed).toEqual(["mac"]);

    world.devices = [OFFICE];
    await pass(20);
    expect(world.aimed).toEqual(["mac"]);
    expect(trouble()).toMatchObject({ phase: "waiting", offer: { name: "Office iMac" } });
    world.devices = [OFFICE, MAC];
    await pass(6);
    expect(world.aimed).toEqual(["mac", "mac"]);
    expect(world.startedBy).toEqual(["press", "wait"]);
    expect(state().status).toBe("playing");
  });

  it("is not started over music that began right before it, and stays where it was", async () => {
    open(onSpotify("s"));
    state().play();
    await pass(1);
    world.devices = [MAC];
    world.lateMusicOn = { ...PHONE, isActive: true };
    await pass(6);
    expect(world.startedBy).toEqual(["press", "wait"]);
    expect(state()).toMatchObject({ status: "paused", positionSeconds: 0 });
    // One message, which says what has become of it. Spotify is told nothing.
    expect(messages()).toEqual([CONNECTED_AS]);
    expect(trouble()).toMatchObject({
      phase: "resting",
      update:
        "Spotify is ready on Ada's MacBook, but is playing something else on Ada's phone. Press Try again to play the set.",
    });
    expect(world.spotify.commands.some((command) => command.startsWith("pause"))).toBe(false);
    await pass(60);
    expect(world.aimed).toHaveLength(2);

    // Where the screen says that Spotify is by now, the message says otherwise.
    world.devices = [MAC, { ...PHONE, isActive: true }];
    await readSpotifyDevices();
    trySpotifyAgain();
    await pass(1);
    expect(world.soundsOn).toBe(MAC);
    expect(world.startedBy.at(-1)).toBe("press");
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: Ada's MacBook");
  });
});

describe("a press while the app's own start is on its way", () => {
  /** The song has waited, its device is there, and somebody was quicker to use it. */
  async function ownStartOverMusic(): Promise<void> {
    open(onSpotify("s"));
    state().play();
    await pass(1);
    world.devices = [MAC];
    world.lateMusicOn = { ...MAC, isActive: true };
    while (!world.startedBy.includes("wait")) await pass(0.05);
  }

  it("is played, though that start was refused because of what is on", async () => {
    await ownStartOverMusic();
    state().toggle();
    await pass(0.1);
    state().toggle();
    expect(state().status).toBe("playing");
    await pass(2);
    expect(world.startedBy).toEqual(["press", "wait", "press"]);
    expect(world.soundsOn).toBe(MAC);
    expect(state().status).toBe("playing");
    expect(trouble()).toBeNull();
  });

  it("is what it takes: a pause plays nothing", async () => {
    await ownStartOverMusic();
    state().toggle();
    await pass(2);
    expect(world.startedBy).toEqual(["press", "wait"]);
    expect(state().status).toBe("paused");
  });
});

describe("a loop that is changed while the set plays", () => {
  const over = { startSeconds: 10, endSeconds: 40 };

  it("is a press for its song when the playhead goes back to it, and its jumps are not", async () => {
    world.devices = [{ ...MAC, isActive: true }];
    open(onSpotify("s"), file("f"));
    state().playFrom(105);
    await pass(2);
    expect(world.startedBy).toEqual([]);
    expect(state().setLoop(over)).toBeNull();
    expect(state().positionSeconds).toBeCloseTo(10, 0);
    await pass(35);
    expect(world.startedBy).toEqual(["press", "set"]);
  });

  it("is that also when it is turned on, and nothing when the playhead stays", async () => {
    world.devices = [{ ...MAC, isActive: true }];
    open(onSpotify("s"), file("f"), onSpotify("t"));
    expect(state().setLoop(over, false)).toBeNull();
    state().playFrom(105);
    await pass(2);
    state().turnLoop(true);
    await pass(2);
    expect(world.startedBy).toEqual(["press"]);

    state().turnLoop(false);
    state().playFrom(195);
    await pass(2);
    // Ahead of the playhead, where the set comes to by itself.
    expect(state().setLoop({ startSeconds: 196, endSeconds: 230 })).toBeNull();
    await pass(6);
    expect(world.startedBy).toEqual(["press", "set"]);
  });

  it("does not lend its first jump the press, when it is set around the playhead", async () => {
    world.devices = [{ ...MAC, isActive: true }];
    open(onSpotify("s"));
    state().playFrom(10);
    await pass(25);
    expect(state().setLoop(over)).toBeNull();
    await pass(8);
    expect(world.startedBy).toEqual(["press", "set"]);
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

  it("is corrected, and said, when Play is pressed with no device on screen", async () => {
    // Nothing was open at the last look, so nothing could be named.
    await readSpotifyDevices();
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify is not open");
    world.devices = [SPEAKER, { ...PHONE, isActive: true }];
    open(onSpotify("s"));
    state().play();
    await pass(1);
    expect(world.aimed).toEqual([null]);
    expect(messages()).toContain("Playing on Ada's phone.");
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: Ada's phone");
  });

  it("is asked for when Play is pressed and there is only a speaker", async () => {
    await readSpotifyDevices();
    world.devices = [SPEAKER];
    open(onSpotify("s"));
    state().play();
    await pass(1);
    expect(world.soundsOn).toBeNull();
    expect(failures()).toEqual([NOT_CHOSEN]);
    expect(trouble()?.offer).toMatchObject({ name: "Kitchen speaker" });
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: no device chosen");

    playOnOfferedDevice();
    await pass(1);
    expect(world.soundsOn).toBe(SPEAKER);
    expect(failures()).toEqual([]);
  });

  it("is said at the first look when the devices cannot be read", async () => {
    world.readError = new Error("Bad gateway");
    world.devices = [{ ...PHONE, isActive: true }];
    open(onSpotify("s"));
    state().play();
    await pass(1);
    expect(state().status).toBe("playing");
    expect(messages().some((said) => said.startsWith("Playing on"))).toBe(false);
    await pass(2);
    expect(messages()).toContain("Playing on Ada's phone.");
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
    // Asked once, and not at every look at what is playing. And said once.
    expect(world.looks).toBe(looks + 1);
    expect(messages().filter((said) => said.startsWith("Playing on"))).toEqual([
      "Playing on Ada's phone.",
    ]);
    await pass(12);
    expect(world.aimed).toEqual(["mac", "phone"]);
  });

  /** The song goes on on this device, as when the DJ picks it in the Spotify app. */
  const moveTo = (device: SpotifyOpenDevice) => {
    world.devices = [MAC, PHONE, SPEAKER].map((each) => ({
      ...each,
      isActive: each.ref === device.ref,
    }));
    world.soundsOn = device;
  };

  /** Two songs, the first of them on the MacBook. */
  async function playingOnTheMac(fromSeconds: number): Promise<void> {
    moveTo(MAC);
    await readSpotifyDevices();
    open(onSpotify("s"), onSpotify("t"));
    state().playFrom(fromSeconds);
    await pass(1);
    expect(world.aimed).toEqual(["mac"]);
  }

  it("follows it at the next song when the devices cannot be read after the move", async () => {
    await playingOnTheMac(60);
    world.readError = new Error("Bad gateway");
    moveTo(PHONE);
    await pass(38);
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: Ada's phone");
    await pass(6);
    expect(world.aimed).toEqual(["mac", "phone"]);
    expect(messages().filter((said) => said.startsWith("Playing on"))).toHaveLength(1);
  });

  it("follows it at a loop's jump that comes with the first look after the move", async () => {
    moveTo(MAC);
    await readSpotifyDevices();
    open(onSpotify("s"));
    expect(state().setLoop({ startSeconds: 10, endSeconds: 40 })).toBeNull();
    state().playFrom(10);
    // The look before the jump is the only one in these seconds.
    await pass(28.5);
    moveTo(PHONE);
    await pass(5);
    expect(world.aimed).toEqual(["mac", "phone"]);
    await pass(30);
    expect(world.aimed).toEqual(["mac", "phone", "phone"]);
  });

  it("follows it when Spotify has to be put back in its place because of the move", async () => {
    await playingOnTheMac(10);
    await pass(14);
    moveTo(PHONE);
    // It lost four seconds over it.
    world.lostMs = 4_000;
    await pass(12);
    expect(world.aimed).toEqual(["mac", "phone"]);
  });

  it("goes by the move when that is newer than the choice, and by the choice when it is not", async () => {
    learnSpotifyDevices({ devices: [MAC, PHONE, SPEAKER], defaultRef: "mac" });
    chooseSpotifyDevice("mac");
    world.devices = [MAC, PHONE, SPEAKER];
    open(onSpotify("s"), onSpotify("t"), onSpotify("u"));
    state().playFrom(80);
    await pass(3);
    moveTo(PHONE);
    await pass(6);
    expect(useSpotifyDevices.getState().chosen).toEqual({ ref: "phone", name: "Ada's phone" });

    // They think again, here. The song is still on the phone, which is no news.
    chooseSpotifyDevice("speaker");
    await pass(8);
    expect(useSpotifyDevices.getState().chosen?.ref).toBe("speaker");
    await pass(8);
    expect(world.aimed).toEqual(["mac", "speaker"]);
  });

  it("keeps a song where it is when it is put back in its place, whatever was chosen", async () => {
    await playingOnTheMac(10);
    await pass(9);
    chooseSpotifyDevice("phone");
    // It has fallen behind, and the phone is closed by now.
    world.lostMs = 4_000;
    world.devices = [MAC];
    await pass(12);
    expect(world.aimed).toEqual(["mac", "mac"]);
    expect(state().status).toBe("playing");
    expect(messages().some((said) => said.startsWith("Playing on"))).toBe(false);

    // The choice is for what comes next.
    world.devices = [MAC, PHONE];
    await pass(75);
    expect(world.aimed).toEqual(["mac", "mac", "phone"]);
  });

  it("does that in the second part of a song that is split, too", async () => {
    moveTo(MAC);
    await readSpotifyDevices();
    open(onSpotify("s"));
    const { set } = useWorkspace.getState();
    const [item] = set!.items;
    const parts = [
      { ...item!, id: "first", outSeconds: 20 },
      { ...item!, id: "second", inSeconds: 20 },
    ];
    useWorkspace.setState({ set: { ...set!, items: parts } });
    state().play();
    await pass(8);
    chooseSpotifyDevice("phone");
    await pass(14);
    world.lostMs = 4_000;
    await pass(12);
    expect(state().positionSeconds).toBeGreaterThan(30);
    expect(world.aimed).toEqual(["mac", "mac"]);
  });

  it("does that after an edit that moves the song, in a loop as well", async () => {
    moveTo(MAC);
    await readSpotifyDevices();
    open(file("f"), onSpotify("s"));
    expect(state().setLoop({ startSeconds: 100, endSeconds: 160 })).toBeNull();
    state().playFrom(100);
    await pass(8);
    chooseSpotifyDevice("phone");
    // The file before it is taken out, and the music goes on.
    const { set } = useWorkspace.getState();
    useWorkspace.setState({ set: { ...set!, items: set!.items.slice(1) } });
    await pass(1);
    expect(state().positionSeconds).toBeLessThan(30);
    world.lostMs = 4_000;
    await pass(12);
    expect(world.aimed).toEqual(["mac", "mac"]);
  });

  it("goes to the choice at a loop's jump, which is no correction", async () => {
    moveTo(MAC);
    await readSpotifyDevices();
    open(onSpotify("s"));
    expect(state().setLoop({ startSeconds: 10, endSeconds: 40 })).toBeNull();
    state().playFrom(10);
    await pass(5);
    chooseSpotifyDevice("phone");
    await pass(28);
    expect(world.aimed).toEqual(["mac", "phone"]);
  });

  it.each<[string, () => void]>([
    ["Play from here, where the song is", () => state().playFrom(state().positionSeconds)],
    ["Play from here, a second back", () => state().playFrom(state().positionSeconds - 1)],
    ["the ruler, where the song is", () => state().seek(state().positionSeconds)],
  ])("sends the song to the device that was chosen since it started: %s", async (_name, press) => {
    await playingOnTheMac(10);
    await pass(5);
    chooseSpotifyDevice("phone");
    press();
    await pass(2);
    expect(world.aimed).toEqual(["mac", "phone"]);
    expect(world.soundsOn?.ref).toBe("phone");
    // Only for the choice. The same press again has nothing to change.
    state().playFrom(state().positionSeconds);
    await pass(2);
    expect(world.aimed).toEqual(["mac", "phone"]);
  });

  it("leaves a song where the DJ has moved it, when no device was chosen", async () => {
    await playingOnTheMac(10);
    // One that takes no commands, so the transport names the one it would go to.
    world.devices = [MAC, { ...SPEAKER, isActive: true, isControllable: false }];
    world.soundsOn = SPEAKER;
    await pass(12);
    state().playFrom(state().positionSeconds);
    await pass(2);
    expect(world.aimed).toEqual(["mac"]);
    expect(world.soundsOn?.ref).toBe("speaker");
  });

  it("does not say last where the song was before the press that sent it elsewhere", async () => {
    world.devices = [{ ...MAC, isActive: true }, PHONE];
    open(onSpotify("s"));
    state().play();
    await pass(0.1);
    // The first Play has not been answered, and nothing told of a device before it.
    learnSpotifyDevices({ devices: world.devices, defaultRef: "mac" });
    chooseSpotifyDevice("phone");
    state().playFrom(0);
    await pass(3);
    expect(world.aimed).toEqual([null, "phone"]);
    expect(messages()).not.toContain("Playing on Ada's MacBook.");
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: Ada's phone");
  });

  it("goes by the choice when the move was before it, and only seen after it", async () => {
    await playingOnTheMac(80);
    await pass(2);
    moveTo(PHONE);
    await pass(2);
    // The next look has yet to come, and the screen still says the MacBook.
    chooseSpotifyDevice("speaker");
    await pass(6);
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: Kitchen speaker");
    expect(messages()).not.toContain("Playing on Ada's phone.");
    await pass(10);
    expect(world.aimed).toEqual(["mac", "speaker"]);
  });

  it("does not take a player that is behind for a move, after the jump to the choice", async () => {
    // No list says that the MacBook is the active one. The set was on it.
    world.devices = [MAC, PHONE];
    await readSpotifyDevices();
    open(onSpotify("s"));
    expect(state().setLoop({ startSeconds: 10, endSeconds: 40 })).toBeNull();
    state().playFrom(10);
    await pass(10);
    chooseSpotifyDevice("phone");
    await pass(20.5);
    expect(world.aimed).toEqual(["mac", "phone"]);
    world.soundsOn = MAC;
    await pass(3);
    world.soundsOn = PHONE;
    await pass(57);
    expect(world.aimed).toEqual(["mac", "phone", "phone", "phone"]);
    expect(useSpotifyDevices.getState().chosen?.ref).toBe("phone");
    expect(messages().filter((said) => said.startsWith("Playing on"))).toEqual([]);
  });

  it("says where a song is that was put elsewhere than it was sent", async () => {
    await playingOnTheMac(10);
    moveTo(SPEAKER);
    // Not where anything was before, so the player is not behind.
    await pass(2);
    expect(messages()).toContain("Playing on Kitchen speaker.");
  });

  it("follows a move made right after the start, at the next press", async () => {
    await playingOnTheMac(10);
    moveTo(PHONE);
    await pass(3);
    state().playFrom(30);
    await pass(1);
    expect(world.aimed).toEqual(["mac", "phone"]);
  });

  it("follows it to a device that was the active one long ago", async () => {
    // The only list there is, and it is from before the set.
    moveTo(PHONE);
    await readSpotifyDevices();
    chooseSpotifyDevice("mac");
    open(onSpotify("s"), onSpotify("t"));
    world.soundsOn = MAC;
    state().play();
    await pass(20);
    state().playFrom(100);
    await pass(1);
    world.soundsOn = PHONE;
    await pass(3);
    state().playFrom(120);
    await pass(1);
    expect(world.aimed).toEqual(["mac", "mac", "phone"]);
  });

  it("does not take it for a move when the look before the song had named that device", async () => {
    world.devices = [{ ...MAC, isActive: true }, PHONE];
    await readSpotifyDevices();
    chooseSpotifyDevice("mac");
    open(onSpotify("s"), file("f"), onSpotify("t"));
    state().playFrom(90);
    // The DJ plays something of their own on the phone during the file, and pauses
    // it. No list says so.
    await pass(15);
    world.soundsOn = PHONE;
    world.spotify.listenerPlays("own-song");
    await pass(5);
    world.spotify.listenerPauses();
    await pass(90.5);
    expect(world.aimed).toEqual(["mac", "mac"]);
    world.soundsOn = PHONE;
    await pass(3);
    world.soundsOn = MAC;
    await pass(10);
    expect(useSpotifyDevices.getState().chosen?.ref).toBe("mac");
    expect(useSpotifyDevices.getState().playedOn?.isMovedTo).toBeUndefined();
    expect(messages().filter((said) => said.startsWith("Playing on"))).toEqual([]);
  });

  it("knows a player that is behind after two starts in a second, too", async () => {
    // No list says that the MacBook is the active one.
    world.devices = [MAC, PHONE];
    world.soundsOn = MAC;
    await readSpotifyDevices();
    chooseSpotifyDevice("mac");
    open(onSpotify("s"), onSpotify("t"));
    state().play();
    await pass(20);
    chooseSpotifyDevice("phone");
    state().playFrom(30);
    await pass(1);
    state().playFrom(40);
    await pass(0.5);
    world.soundsOn = MAC;
    await pass(2.5);
    state().playFrom(50);
    await pass(1);
    expect(world.aimed).toEqual(["mac", "phone", "phone", "phone"]);
    expect(messages()).not.toContain("Playing on Ada's MacBook.");
  });

  it("knows one that still names the device of a start that no look has seen", async () => {
    world.devices = [MAC, PHONE];
    await readSpotifyDevices();
    open(onSpotify("s"));
    state().play();
    await pass(1);
    // Not there: the DJ picks another at once.
    chooseSpotifyDevice("phone");
    state().playFrom(5);
    await pass(1);
    world.soundsOn = MAC;
    await pass(2.5);
    world.soundsOn = PHONE;
    await pass(10);
    expect(world.aimed).toEqual(["mac", "phone"]);
    expect(useSpotifyDevices.getState().chosen?.ref).toBe("phone");
    expect(messages()).not.toContain("Playing on Ada's MacBook.");
  });

  it("takes it for one when it goes back to where the set was played long ago", async () => {
    world.devices = [{ ...PHONE, isActive: true }, MAC];
    world.soundsOn = PHONE;
    await readSpotifyDevices();
    open(onSpotify("s"));
    state().play();
    await pass(10);
    state().stop();
    await pass(300);
    moveTo(MAC);
    await readSpotifyDevices();
    state().play();
    await pass(1);
    moveTo(PHONE);
    await pass(3);
    expect(messages()).toContain("Playing on Ada's phone.");
    state().playFrom(30);
    await pass(1);
    expect(world.aimed).toEqual(["phone", "mac", "phone"]);
  });

  it("does not take it for one when the server has gone elsewhere with the song", async () => {
    world.devices = [{ ...PHONE, isActive: true }, OFFICE];
    world.soundsOn = PHONE;
    await readSpotifyDevices();
    open(onSpotify("s"), onSpotify("t"));
    state().playFrom(10);
    await pass(8);
    // Put back in its place in the moment that the phone is closed.
    world.devices = [OFFICE];
    world.lostMs = 4_000;
    await pass(6);
    expect(world.aimed).toEqual(["phone", "phone"]);
    expect(messages()).toContain("Playing on Office iMac.");
    // So the set may leave that one as well.
    world.devices = [MAC];
    await pass(80);
    expect(world.aimed).toEqual(["phone", "phone", "office"]);
    expect(state().status).toBe("playing");
    expect(messages()).toContain("Playing on Ada's MacBook.");
  });

  it("asks before it leaves the device that the DJ moved the song to", async () => {
    await playingOnTheMac(70);
    await pass(3);
    moveTo(PHONE);
    await pass(5);
    // Which is closed, with the MacBook still open.
    world.devices = [MAC];
    world.problem = "device-gone";
    await pass(25);
    expect(world.aimed).toEqual(["mac", "phone"]);
    expect(state().status).toBe("paused");
    expect(trouble()).toMatchObject({
      note: "Waiting for Ada's phone. The song starts by itself when it is ready.",
      offer: { name: "Ada's MacBook" },
    });
  });

  it("takes no notice of where the listener's own music is", async () => {
    await playingOnTheMac(10);
    world.spotify.listenerPlays("own-song");
    moveTo(PHONE);
    world.readError = new Error("Bad gateway");
    await pass(6);
    expect(state().status).toBe("paused");
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: Ada's MacBook");
    expect(messages().some((said) => said.startsWith("Playing on"))).toBe(false);
  });

  it("gives up a device that nobody chose and that leaves the list, once the set is not playing", async () => {
    // A web player that is loaded again is another device, with the same name.
    await playingOnTheMac(10);
    state().pause();
    await pass(2);
    world.devices = [{ ...MAC, ref: "mac-again" }];
    await readSpotifyDevices();
    state().play();
    await pass(1);
    expect(world.aimed).toEqual(["mac", "mac-again"]);
    expect(failures()).toEqual([]);

    // With nothing open at all, that is what the screen says.
    state().pause();
    await pass(2);
    world.devices = [];
    await readSpotifyDevices();
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify is not open");
  });

  it("gives it up at Stop as well, when it has left the list during a file", async () => {
    world.devices = [{ ...MAC, isActive: true }, OFFICE];
    world.soundsOn = MAC;
    await readSpotifyDevices();
    open(onSpotify("s"), file("f"), onSpotify("t"));
    state().playFrom(90);
    await pass(15);
    // Closed there. The DJ comes back to the window while the file plays.
    world.devices = [OFFICE];
    world.soundsOn = null;
    await readSpotifyDevices();
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: Ada's MacBook");
    state().stop();
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: Office iMac");
    state().play();
    await pass(1);
    expect(world.aimed).toEqual(["mac", "office"]);
    expect(failures()).toEqual([]);
  });

  it("does not give up the device that the DJ chose, when that leaves the list", async () => {
    await playingOnTheMac(10);
    chooseSpotifyDevice("mac");
    state().pause();
    await pass(2);
    world.devices = [OFFICE];
    await readSpotifyDevices();
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: Ada's MacBook");
  });

  it("goes by what is used in Spotify once the set is not playing any more", async () => {
    await playingOnTheMac(10);
    state().pause();
    await pass(2);
    moveTo(PHONE);
    await readSpotifyDevices();
    expect(whereSpotifyPlays(useSpotifyDevices.getState())).toBe("Spotify: Ada's phone");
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

  it("is played over on the computer that the card names, listed or not", async () => {
    world.devices = [{ ...MAC, isActive: true }, OFFICE];
    world.soundsOn = MAC;
    await readSpotifyDevices();
    open(onSpotify("s"));
    state().play();
    await pass(10);
    state().pause();
    await pass(5);
    world.devices = [];
    state().play();
    await pass(4);
    world.spotify.listenerPlays("own-song");
    world.devices = [{ ...MAC, isActive: true }, OFFICE];
    await pass(30);
    expect(trouble()).toMatchObject({
      phase: "resting",
      update:
        "Spotify is ready on Ada's MacBook and is playing something else. Press Try again to play the set.",
    });

    // One list has missed it, and the card still names it.
    world.devices = [OFFICE];
    world.unlisted = [{ ...MAC, isActive: true }];
    await readSpotifyDevices();
    world.aimed = [];
    trySpotifyAgain();
    await pass(1);
    expect(world.aimed).toEqual(["mac"]);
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
        note: "Stopped waiting for Spotify after 3 minutes. Press Try again to play the set.",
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

  it("names the press when Spotify takes no more requests, until the set plays", async () => {
    world.devices = [MAC];
    world.playError = new SpotifyLimitError("Spotify is limiting requests right now.", 503, 100);
    open(onSpotify("s"));
    state().play();
    await pass(1);
    expect(failures()).toEqual([
      "Spotify is limiting requests right now. Wait 2 minutes, then press Play again.",
    ]);

    world.playError = null;
    state().play();
    await pass(1);
    expect(state().status).toBe("playing");
    expect(failures()).toEqual([]);
  });
});
