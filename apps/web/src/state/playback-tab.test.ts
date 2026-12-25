import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as EffectsWindow from "../lib/effects-window.js";
import { FakeSpotifySdk } from "../lib/fake-spotify-sdk.js";
import { FakeAudioContext } from "../lib/playback/fake-audio-context.js";
import { FakeSpotify, TimedAudioElement } from "../lib/playback/fake-listening.js";
import type * as SpotifyApi from "../lib/spotify-api.js";
import type { SpotifyOpenDevice, SpotifyStartReason } from "../lib/spotify-api.js";
import type * as TabPlayer from "../lib/spotify-tab-player.js";
import { TAB_TROUBLE } from "../lib/spotify-tab-player.js";
import { TRACKS, type WorkspaceSet, type WorkspaceTrack } from "../lib/workspace-data.js";
import {
  playOnOfferedDevice,
  setSetEffects,
  setSpotifyAccess,
  usePlayback,
} from "./playback.js";
import {
  chooseSpotifyDevice,
  forgetSpotifyDevices,
  readSpotifyDevices,
  useSpotifyDevices,
  whereSpotifyPlays,
} from "./spotify-devices.js";
import {
  goOnWithSpotifyEffects,
  turnOffSpotifyEffects,
  turnOnSpotifyEffects,
  useSpotifyEffects,
} from "./spotify-effects.js";
import { closeTabPlayer, openTabPlayer } from "./spotify-tab.js";
import { useWorkspace } from "./workspace.js";

/**
 * A set that plays in this tab, against the real transport, remote and messages:
 * what the DJ sees when Spotify loses the tab, when nothing is heard from it, and
 * when FlowGraph is open in another window as well.
 */

const world = vi.hoisted(() => ({
  spotify: null as unknown as FakeSpotify,
  sdk: null as unknown as FakeSpotifySdk,
  devices: [] as SpotifyOpenDevice[],
  /** Where Spotify is playing. */
  soundsOn: null as SpotifyOpenDevice | null,
  /** Spotify still lists the tab, and says that nothing is active when a song is sent there. */
  isAsleep: false,
  /** What Spotify names for this many looks yet, though the song is on another. */
  late: { device: null as SpotifyOpenDevice | null, looks: 0 },
  /** The list cannot be read. */
  isListDown: false,
  /** Spotify takes songs for the tab, and is then active nowhere. */
  isSilent: false,
  /** For how long after a start in the tab Spotify still says something else, in s, and what. */
  slow: { seconds: 0, says: "nothing" as "nothing" | "not begun" | "their own music" },
  startedAt: 0,
  /** The window for effects, while it is open. Null when the browser blocks it. */
  helper: null as { deps: EffectsWindow.EffectsWindowDeps; focused: number } | null,
  isHelperBlocked: false,
  /** Where a window from before the page was loaded again is given back. */
  giveBack: null as Parameters<typeof EffectsWindow.onEffectsWindowBack>[0] | null,
  /** The device that each Play was for, and what it came from. */
  plays: [] as { ref: string | null; by: SpotifyStartReason }[],
}));

vi.mock("../lib/effects-window.js", () => {
  const openEffectsWindow = (deps: EffectsWindow.EffectsWindowDeps) => {
    if (world.isHelperBlocked) return null;
    const helper = { deps, focused: 0 };
    world.helper = helper;
    return {
      focus: () => (helper.focused += 1),
      close: () => {
        world.helper = null;
        deps.onClosed();
      },
    };
  };
  return {
    canHearTab: () => true,
    openEffectsWindow,
    onEffectsWindowBack: (onBack: typeof world.giveBack) => {
      world.giveBack = onBack;
    },
  };
});
vi.mock("../lib/spotify-tab-player.js", async (original) => ({
  ...(await original<typeof TabPlayer>()),
  canPlaySpotify: async () => true,
  loadSpotifySdk: async () => world.sdk,
}));
vi.mock("../lib/spotify-api.js", async (original) => {
  const real = await original<typeof SpotifyApi>();
  const isTab = ({ type }: SpotifyOpenDevice) => type === "Tab";
  const isActive = (device: SpotifyOpenDevice) => device.isActive;
  const isComputer = ({ type }: SpotifyOpenDevice) => type === "Computer";
  /** As the server picks one for a press: never a tab that is not named. */
  const pick = () => {
    const others = world.devices.filter((device) => !isTab(device));
    return others.find(isActive) ?? others.find(isComputer);
  };
  return {
    ...real,
    getSpotifyTabToken: async () => "a-key",
    openSpotifyTab: async (id: string) => `ref-${id}`,
    listSpotifyDevices: async () => {
      if (world.isListDown) throw new TypeError("Failed to fetch");
      return { devices: [...world.devices], defaultRef: pick()?.ref ?? null };
    },
    playOnSpotify: async (
      trackId: string,
      positionMs: number,
      ref: string | null,
      by: SpotifyStartReason,
    ) => {
      world.plays.push({ ref, by });
      const target = ref === null ? pick() : world.devices.find((device) => device.ref === ref);
      if (target === undefined || (world.isAsleep && isTab(target))) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        const code = ref === null ? "no-device" : "device-gone";
        throw new real.SpotifyDeviceError(
          "It is not there.",
          409,
          target === undefined ? code : "no-active-device",
          [...world.devices],
        );
      }
      world.soundsOn = target;
      const started = await world.spotify.play(trackId, positionMs);
      world.startedAt = performance.now();
      return { ...started, device: target };
    },
    pauseSpotify: () => world.spotify.pause(),
    getSpotifyPlayer: async () => {
      world.spotify.isOpen = !(world.isSilent && world.soundsOn?.type === "Tab");
      const seen = await world.spotify.look();
      const { late, slow } = world;
      if (world.soundsOn?.type === "Tab" && performance.now() - world.startedAt < slow.seconds * 1000) {
        if (slow.says === "nothing") {
          return { ...seen, device: null, item: null, isPlaying: false, progressMs: null };
        }
        if (slow.says === "not begun") {
          return { ...seen, device: world.soundsOn, isPlaying: false, progressMs: 0 };
        }
        const item = seen.item && { ...seen.item, spotifyId: "own-1" };
        return { ...seen, device: { ...MAC, isActive: true }, item, isPlaying: true };
      }
      late.looks -= 1;
      return { ...seen, device: seen.device && (late.looks >= 0 ? late.device : world.soundsOn) };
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
const tab = (id: string): SpotifyOpenDevice => ({
  ...MAC,
  ref: `ref-${id}`,
  name: "FlowGraph tab",
  type: "Tab",
});

const track = (id: string, over: Partial<WorkspaceTrack>): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  title: `Title ${id}`,
  bpm: 120,
  durationSeconds: 100,
  isDemo: false,
  ...over,
});
const SONG = track("s", { source: "streaming", streamingProvider: "spotify" });
const FILE = track("f", { source: "local" });

let opened = 0;
/** A set with these, or with one song for Spotify. */
function openSet(...tracks: WorkspaceTrack[]): void {
  if (tracks.length === 0) tracks = [SONG];
  opened += 1;
  const setId = `in-tab-${opened}`;
  const set: WorkspaceSet = {
    id: setId,
    name: "Friday",
    targetBpm: null,
    targetKey: null,
    items: tracks.map(({ id }) => ({ id: `${setId}-${id}`, trackId: id, notes: null })),
  };
  useWorkspace.setState({ source: "live", setId, set, tracks, transitions: [], messages: [] });
}

const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);
const transport = () => usePlayback.getState();
const devices = () => useSpotifyDevices.getState();
const screen = () => whereSpotifyPlays(devices());
const messages = () => useWorkspace.getState().messages.map(({ message }) => message);

/** Spotify's player in this tab opens, as this device of the account's. */
async function opens(id: string): Promise<void> {
  await pass(0);
  world.devices = [...world.devices, tab(id)];
  world.sdk.newest.says("ready", { device_id: id });
  await pass(0.1);
}
async function press(seconds = 3): Promise<void> {
  transport().play();
  await pass(seconds);
}
async function stop(): Promise<void> {
  transport().stop();
  await pass(6);
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance", "Date"],
  });
  vi.stubGlobal("Audio", TimedAudioElement);
  vi.stubGlobal("navigator", {});
  world.spotify = new FakeSpotify();
  world.sdk = new FakeSpotifySdk();
  world.devices = [];
  world.soundsOn = null;
  world.isSilent = false;
  world.slow = { seconds: 0, says: "nothing" };
  world.isAsleep = false;
  world.isListDown = false;
  world.late = { device: null, looks: 0 };
  world.plays = [];
  world.helper = null;
  world.isHelperBlocked = false;
  forgetSpotifyDevices();
  setSpotifyAccess("ready");
  openSet();
});
afterEach(async () => {
  transport().stop();
  transport().stop();
  turnOffSpotifyEffects();
  setSetEffects([]);
  await pass(20);
  closeTabPlayer();
  setSpotifyAccess("unconfigured");
  useWorkspace.setState({ messages: [] });
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a tab that Spotify has lost", () => {
  /** A song has played in the tab. Then the lid was closed for a while. */
  async function sleep(): Promise<void> {
    openTabPlayer();
    await opens("a");
    await press();
    await stop();
    world.sdk.newest.says("not_ready", { device_id: "a" });
    world.devices = [];
    world.plays = [];
    await readSpotifyDevices(true);
  }

  it("is opened by the next press, and the song starts in it by itself", async () => {
    await sleep();
    expect(screen()).toBe("Spotify is not open");
    await press(1);
    expect(devices().trouble?.phase).toBe("waiting");
    await opens("b");
    await pass(6);

    expect(world.sdk.players.map(({ isConnected }) => isConnected)).toEqual([false, true]);
    expect(world.plays).toEqual([
      { ref: null, by: "press" },
      { ref: "ref-b", by: "wait" },
    ]);
    expect(transport().status).toBe("playing");
    expect(world.spotify.heard).toBe("sp-s");
  });

  it("is what the song waits for when it was chosen, under its new name", async () => {
    openTabPlayer();
    await opens("a");
    world.devices = [...world.devices, MAC];
    await readSpotifyDevices(true);
    chooseSpotifyDevice("ref-a");
    world.sdk.newest.says("not_ready", { device_id: "a" });
    world.devices = [MAC];
    await press(1);
    expect(devices().trouble?.note).toContain("Waiting for FlowGraph tab.");
    await opens("b");
    await pass(6);

    expect(world.plays.map(({ ref }) => ref)).toEqual(["ref-a", "ref-b"]);
    expect(world.sdk.players).toHaveLength(2);
    expect(transport().status).toBe("playing");
  });

  it("is opened again when Spotify lists it and does not wake it up", async () => {
    openTabPlayer();
    await opens("a");
    world.isAsleep = true;
    await press(1);
    expect(world.sdk.players).toHaveLength(2);
    world.isAsleep = false;
    world.devices = [];
    await opens("b");
    await pass(6);
    expect(world.plays.at(-1)).toEqual({ ref: "ref-b", by: "wait" });
    expect(transport().status).toBe("playing");
  });

  it("is not opened, or counted as refused, before anybody presses Play", async () => {
    openTabPlayer();
    await opens("a");
    await press();
    await readSpotifyDevices(true);
    transport().pause();
    await pass(1);
    world.sdk.newest.says("not_ready", { device_id: "a" });
    // Listed for a while yet, and then not.
    await readSpotifyDevices(true);
    world.devices = [];
    await readSpotifyDevices(true);
    await pass(5);
    expect(world.sdk.players).toHaveLength(1);

    // Opened by the press. A refusal after that is the first.
    transport().play();
    await opens("b");
    await pass(6);
    await stop();
    world.devices = [];
    await press(1);
    expect(devices().tabTrouble).toBeNull();
    expect(world.sdk.players).toHaveLength(3);
  });

  it("is where the next song goes after a stop, when the one before went to the app", async () => {
    world.devices = [MAC];
    openTabPlayer();
    await readSpotifyDevices(true);
    await press();
    await opens("a");
    await pass(3);
    expect(world.plays).toEqual([{ ref: "mac", by: "press" }]);
    transport().stop();
    await pass(1);
    expect(screen()).toBe("Spotify: FlowGraph tab");
    await press();
    expect(world.plays.at(-1)).toEqual({ ref: "ref-a", by: "press" });
  });

  it("does not keep a song from another device that is open", async () => {
    await sleep();
    world.devices = [MAC];
    await readSpotifyDevices(true);
    expect(screen()).toBe("Spotify: Ada's MacBook");
    await press();
    expect(world.plays).toEqual([{ ref: "mac", by: "press" }]);
    expect(transport().status).toBe("playing");
  });
});

describe("a tab that nothing is heard from", () => {
  it("is given up at the second song, though Spotify takes each of them", async () => {
    world.devices = [MAC];
    world.isSilent = true;
    openTabPlayer();
    await opens("a");
    await press(14);
    expect(messages()).toContain(
      "Spotify is not playing in this tab any more. Press Play to go on.",
    );
    await opens("b");
    await press(14);
    expect(devices().tabTrouble).toBe(TAB_TROUBLE.refused);
    expect(screen()).toBe("Spotify: Ada's MacBook");

    await press(14);
    expect(world.plays.map(({ ref }) => ref)).toEqual(["ref-a", "ref-b", "mac"]);
    expect(world.sdk.players).toHaveLength(2);
    expect(transport().status).toBe("playing");
  });

  it("is not given up when songs have been heard from it since", async () => {
    openTabPlayer();
    await opens("a");
    for (const next of ["b", "c"]) {
      world.devices = [];
      await press(1);
      await opens(next);
      await pass(12);
      expect(transport().status).toBe("playing");
      await stop();
    }
    expect(devices().tabTrouble).toBeNull();
    expect(screen()).toBe("Spotify: FlowGraph tab");
  });

  it("is not waited for once it is given up, and the song starts in the app when that opens", async () => {
    openTabPlayer();
    await opens("a");
    world.devices = [];
    await press(1);
    await opens("b");
    world.devices = [];
    await pass(6);
    expect(devices().tabTrouble).toBe(TAB_TROUBLE.refused);
    expect(messages()).toContain(`${TAB_TROUBLE.refused} Songs play in the Spotify app instead.`);
    expect(devices().trouble?.note).toBe(
      "Waiting for Spotify. The song starts by itself when it is ready on a computer.",
    );

    world.devices = [MAC];
    await pass(8);
    expect(world.plays.at(-1)).toEqual({ ref: "mac", by: "wait" });
    expect(transport().status).toBe("playing");
  });
});

describe("the first seconds of a song in the tab", () => {
  it.each(["nothing", "not begun", "their own music"] as const)(
    "are not taken for the end of it, whatever Spotify still says (%s)",
    async (says) => {
      world.slow = { seconds: 9, says };
      world.devices = [{ ...MAC, isActive: true }];
      await readSpotifyDevices(true);
      openTabPlayer();
      await opens("a");
      await press(30);

      expect(transport().status).toBe("playing");
      expect(world.plays).toEqual([{ ref: "ref-a", by: "press" }]);
      expect(world.sdk.players).toHaveLength(1);
      expect(devices().trouble).toBeNull();
      expect(messages().filter((said) => !said.startsWith("Playing Friday"))).toEqual([]);
      expect(screen()).toBe("Spotify: FlowGraph tab");
    },
  );

  it.each(["autoplay_failed", "playback_error"])(
    "are over when its player says that something is wrong (%s)",
    async (event) => {
      world.slow = { seconds: 9, says: "not begun" };
      openTabPlayer();
      await opens("a");
      await press(1);
      world.sdk.newest.says(event);
      await pass(4);
      expect(transport().status).toBe("paused");
    },
  );

  it("are over once it has been heard: a pause in Spotify is one", async () => {
    openTabPlayer();
    await opens("a");
    await press(3);
    world.spotify.listenerPauses();
    await pass(5);
    expect(transport().status).toBe("paused");
    expect(messages()).toContain("Paused in Spotify.");
  });

  it("are over once it has been heard: nothing on after that is the end of it", async () => {
    openTabPlayer();
    await opens("a");
    await press(3);
    expect(transport().spotify?.deviceName).toBe("FlowGraph tab");
    world.isSilent = true;
    await pass(5);
    expect(transport().status).toBe("paused");
  });

  it("are the tab's alone: the app is taken at its word", async () => {
    world.devices = [MAC];
    await readSpotifyDevices(true);
    await press(1);
    world.spotify.isOpen = true;
    world.soundsOn = null;
    await pass(3);
    expect(transport().status).toBe("paused");
  });
});

describe("a song in the tab that could not be stopped", () => {
  it.each(["the tab", "the app"])("says how to stop it, in %s", async (where) => {
    openSet(SONG, FILE);
    world.devices = [MAC];
    await readSpotifyDevices(true);
    if (where === "the tab") {
      openTabPlayer();
      await opens("a");
    }
    transport().playFrom(90);
    await pass(5);
    world.spotify.refuses = { pause: "Spotify could not be reached." };
    await pass(30);
    expect(transport().status).toBe("paused");
    expect(messages().at(-1)).toBe(
      "Spotify did not pause. Spotify could not be reached. " +
        (where === "the tab" ? "Reload the page to stop it" : "Pause it there") +
        ", then press Play.",
    );
  });

  it("says so at the end of the set as well", async () => {
    // The set plays less of it than there is, and is over before Spotify has said a word.
    world.spotify.lengths.set("sp-s", 200);
    world.slow = { seconds: 9, says: "nothing" };
    openTabPlayer();
    await opens("a");
    transport().playFrom(97);
    await pass(8);
    expect(messages()).toContain(
      "Spotify may still be playing Title s, and could not be asked. Reload the page to stop it.",
    );
  });

  it.each([
    ["the tab", "Reload the page to stop it."],
    ["their phone", "You can pause it there."],
  ])("goes by where Spotify plays on after the set, which is %s", async (where, how) => {
    world.spotify.autoplay = "sp-other";
    openTabPlayer();
    await opens("a");
    transport().playFrom(60);
    while (transport().positionSeconds < 94) await pass(0.05);
    // The last answer comes after the end.
    world.spotify.answersMs = 8000;
    while (transport().status === "playing") await pass(0.05);
    if (where === "their phone") {
      world.soundsOn = { ...MAC, ref: "phone", name: "Ada's phone", type: "Smartphone" };
    }
    await pass(20);
    expect(world.spotify.heard).toBe("sp-other");
    expect(messages()).toContain(
      `Spotify is still playing something that FlowGraph did not start, so it is left on. ${how}`,
    );
  });
});

describe("a tab that is given up", () => {
  /** Spotify's player does not take its key, twice. */
  async function giveUp(): Promise<void> {
    world.sdk.newest.says("authentication_error");
    await opens("b");
    world.sdk.newest.says("authentication_error");
    world.devices = world.devices.filter(({ type }) => type !== "Tab");
    await pass(0);
    expect(devices().tabTrouble).toBe(TAB_TROUBLE.key);
  }
  /** The set plays a file, and the next song is for Spotify. The app is open all along. */
  async function duringFile(isChosen: boolean): Promise<void> {
    openSet(FILE, SONG);
    world.devices = [MAC];
    await readSpotifyDevices(true);
    openTabPlayer();
    await opens("a");
    if (isChosen) chooseSpotifyDevice("ref-a");
    await press(10);
    expect(world.plays).toEqual([]);
    await giveUp();
    await pass(100);
  }

  it("holds a set that the DJ sent to it, and asks about the device that is open", async () => {
    await duringFile(true);
    // Nothing is sent to anywhere, the tab that is gone included.
    expect(world.plays).toEqual([]);
    expect(world.spotify.heard).toBeNull();
    expect(transport().status).toBe("paused");
    expect(messages()).toContain(`${TAB_TROUBLE.key} Choose another device to play on.`);
    expect(devices().trouble).toMatchObject({
      phase: "waiting",
      note: "Waiting for Spotify. The song starts on the device you choose.",
      offer: { ref: "mac" },
    });

    playOnOfferedDevice();
    await pass(3);
    expect(world.plays).toEqual([{ ref: "mac", by: "press" }]);
    expect(transport().status).toBe("playing");
  });

  it("starts nothing when another computer opens, once it was chosen", async () => {
    await duringFile(true);
    world.devices = [];
    await readSpotifyDevices(true);
    world.devices = [{ ...MAC, isActive: true }];
    await pass(30);
    expect(world.plays).toEqual([]);
    expect(devices().trouble?.offer?.ref).toBe("mac");
  });

  it("does not keep a set that went to it by itself", async () => {
    await duringFile(false);
    expect(messages()).toContain(`${TAB_TROUBLE.key} Songs play in the Spotify app instead.`);
    expect(world.plays).toEqual([{ ref: null, by: "set" }]);
    expect(transport().status).toBe("playing");
    expect(world.soundsOn?.ref).toBe("mac");
  });
});

describe("a press before the player is there, on a page that was loaded again", () => {
  it.each([true, false])("waits for this tab and not for the old one (listed: %s)", async (stays) => {
    world.devices = [tab("old")];
    openTabPlayer();
    await readSpotifyDevices(true);
    expect(screen()).toBe("Spotify is not open");
    await press(1);
    if (!stays) world.devices = [];
    await opens("new");
    await pass(6);

    expect(screen()).toBe("Spotify: FlowGraph tab");
    expect(world.plays).toEqual([
      { ref: null, by: "press" },
      { ref: "ref-new", by: "wait" },
    ]);
    expect(transport().status).toBe("playing");
  });
});

describe("FlowGraph in two windows", () => {
  /** Play is pressed in the other window, for this song from its start. */
  function pressedThere(spotifyId = "sp-s"): void {
    world.devices = world.devices.map((device) => ({ ...device, isActive: false }));
    world.soundsOn = { ...tab("other"), isActive: true };
    world.devices = [...world.devices, world.soundsOn];
    world.spotify.listenerPlays(spotifyId as `own-${string}`);
  }

  it.each(["sp-s", "own-other"])(
    "leaves a song to the window it was pressed in, the same one too (%s)",
    async (song) => {
      openTabPlayer();
      await opens("a");
      await press(20);
      const { commands } = world.spotify;
      const before = commands.length;
      pressedThere(song);
      await pass(30);

      expect(transport().status).toBe("paused");
      expect(messages()).toContain(
        "Spotify is playing in another FlowGraph tab, so the set is paused here.",
      );
      transport().stop();
      await pass(30);
      // Neither started over there, nor stopped, nor followed.
      expect(commands).toHaveLength(before);
      expect(world.spotify.heard).toBe(song);
      expect(screen()).toBe("Spotify: FlowGraph tab");
      expect(devices().playedOn?.ref).not.toBe("ref-other");
    },
  );

  it("plays here after a press here", async () => {
    openTabPlayer();
    await opens("a");
    pressedThere();
    await readSpotifyDevices(true);
    await press();
    expect(world.plays).toEqual([{ ref: "ref-a", by: "press" }]);
    expect(transport().status).toBe("playing");
  });

  it("goes on when Spotify is late to say that the song is here now", async () => {
    openTabPlayer();
    await opens("a");
    pressedThere();
    world.late = { device: world.soundsOn, looks: 1 };
    await press(30);
    expect(transport().status).toBe("playing");
    expect(world.spotify.commands).toEqual(["play s 0"]);
    expect(devices().playedOn?.ref).toBe("ref-a");
    // Which it would say of a song that was moved.
    expect(messages()).not.toContain("Playing on FlowGraph tab.");
  });

  it("does not ask whether to play in the other window", async () => {
    openTabPlayer();
    await opens("a");
    world.devices = [];
    pressedThere("own-other");
    world.isListDown = true;
    await press(1);
    expect(devices().trouble?.phase).toBe("waiting");
    expect(devices().trouble?.offer).toBeNull();
  });

  it("starts nothing in the other window from one that has no player", async () => {
    pressedThere();
    await readSpotifyDevices(true);
    expect(screen()).toBe("Spotify is not open");
    chooseSpotifyDevice("ref-other");
    expect(devices().chosen).toBeNull();
    await press(200);

    expect(world.plays).toEqual([{ ref: null, by: "press" }]);
    expect(world.spotify.commands).toEqual([]);
    expect(devices().trouble?.offer ?? null).toBeNull();
  });
});

describe("effects on a song that Spotify plays in this tab", () => {
  const sounding = () => transport().soundingNow.names;
  let context: FakeAudioContext;

  /** A set of one song with a filter over all of it, playing in the tab. */
  async function playInTab(): Promise<void> {
    openTabPlayer();
    await opens("a");
    const { items } = useWorkspace.getState().set;
    setSetEffects([
      {
        id: "sweep",
        setItemId: items[0]!.id,
        startSeconds: 0,
        durationSeconds: 100,
        kind: "filter",
        params: { mode: "highpass", from: 0.5, to: 0.5 },
      },
    ]);
    await press();
  }
  /** The DJ shares the tab in the small window. */
  function share(): void {
    context = new FakeAudioContext();
    const source = context.createMediaElementSource(null) as unknown as AudioNode;
    world.helper!.deps.onSound({ context: context.asContext(), source });
  }
  const highpass = () =>
    context.nodes.find(({ kind, type }) => kind === "biquad" && type === "highpass")!.frequency
      .target;

  it("are a plan until the DJ turns them on, and are heard from then on", async () => {
    await playInTab();
    expect(sounding()).toEqual([]);

    turnOnSpotifyEffects();
    expect(useSpotifyEffects.getState().status).toBe("asking");
    await pass(1);
    expect(sounding()).toEqual([]);

    share();
    await pass(1);
    expect(useSpotifyEffects.getState().status).toBe("on");
    expect(sounding()).toEqual(["High-pass"]);
    expect(highpass()).toBeCloseTo(632, 0);
    // The song played on, and Spotify was told nothing of it.
    expect(world.plays).toHaveLength(1);
    expect(world.spotify.commands).toHaveLength(1);
    expect(transport().status).toBe("playing");
  });

  it("are off again when the window is closed, and the song plays on", async () => {
    await playInTab();
    turnOnSpotifyEffects();
    share();
    await pass(1);
    turnOffSpotifyEffects();
    await pass(1);
    expect(sounding()).toEqual([]);
    expect(messages()).toContain("Effects on Spotify songs are off.");
    expect(world.spotify.commands).toHaveLength(1);
    expect(transport().status).toBe("playing");
  });

  it("are not said to be heard on another device", async () => {
    await playInTab();
    turnOnSpotifyEffects();
    share();
    await stop();
    world.devices = [...world.devices, MAC];
    await readSpotifyDevices(true);
    chooseSpotifyDevice("mac");
    expect(transport().plan.hasSpotifyEffects).toBeUndefined();
    chooseSpotifyDevice("ref-a");
    expect(transport().plan.hasSpotifyEffects).toBe(true);
  });

  it("go on by themselves when the page was loaded again and the tab is still shared", async () => {
    goOnWithSpotifyEffects();
    await playInTab();
    expect(sounding()).toEqual([]);

    const { openEffectsWindow } = await import("../lib/effects-window.js");
    world.giveBack!((deps) => openEffectsWindow(deps)!);
    share();
    await pass(1);
    expect(useSpotifyEffects.getState().status).toBe("on");
    expect(sounding()).toEqual(["High-pass"]);
    // Nobody asked for anything just now.
    expect(messages()).not.toContain(
      "Effects are heard on Spotify songs now. Keep the small window open.",
    );
    turnOffSpotifyEffects();
    expect(useSpotifyEffects.getState().status).toBe("off");
  });

  it("do not take a second window while they have one", () => {
    goOnWithSpotifyEffects();
    turnOnSpotifyEffects();
    let isTaken = false;
    world.giveBack!(() => {
      isTaken = true;
      return { close: () => undefined, focus: () => undefined };
    });
    expect(isTaken).toBe(false);
  });

  it("say so when the browser blocks the window, and bring it forward when it is open", () => {
    world.isHelperBlocked = true;
    turnOnSpotifyEffects();
    expect(messages().at(-1)).toContain("Allow pop-ups for FlowGraph");
    expect(useSpotifyEffects.getState().status).toBe("off");

    world.isHelperBlocked = false;
    turnOnSpotifyEffects();
    turnOnSpotifyEffects();
    expect(world.helper?.focused).toBe(1);
  });
});
