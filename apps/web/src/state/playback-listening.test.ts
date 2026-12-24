import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeSpotify, TimedAudioElement } from "../lib/playback/fake-listening.js";
import type * as SpotifyApi from "../lib/spotify-api.js";
import {
  TRACKS,
  type WorkspaceSet,
  type WorkspaceSetItem,
  type WorkspaceTrack,
  type WorkspaceTransition,
} from "../lib/workspace-data.js";
import { setSpotifyAccess, trackAudioUrl, usePlayback } from "./playback.js";
import { useWorkspace } from "./workspace.js";

/**
 * Listening to a set that is part files and part Spotify.
 *
 * The transport, the engine and the remote are the real ones. Only the audio
 * elements and Spotify are stood in for, by fakes that keep time, so what is
 * asserted is what somebody in the room would hear.
 */

const world = vi.hoisted(() => ({ spotify: null as unknown as FakeSpotify }));

vi.mock("../lib/spotify-api.js", async (original) => ({
  ...(await original<typeof SpotifyApi>()),
  playOnSpotify: (trackId: string, positionMs: number) => world.spotify.play(trackId, positionMs),
  pauseSpotify: () => world.spotify.pause(),
  getSpotifyPlayer: () => world.spotify.look(),
  // The fake's refusals are already the sentence the server would send.
  spotifyFailureMessage: (error: unknown) => (error as Error).message,
}));

const announce = vi.fn();
const announceFailure = vi.fn();

const track = (id: string, over: Partial<WorkspaceTrack>): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  title: `Title ${id}`,
  bpm: 120,
  durationSeconds: 100,
  isDemo: false,
  ...over,
});
const file = (id: string, over: Partial<WorkspaceTrack> = {}) =>
  track(id, { source: "local", ...over });
const onSpotify = (id: string, over: Partial<WorkspaceTrack> = {}) =>
  track(id, { source: "streaming", streamingProvider: "spotify", ...over });

const mix = (from: string, to: string, bars = 5): WorkspaceTransition =>
  ({
    id: `${from}${to}`,
    sourceTrackId: from,
    targetTrackId: to,
    technique: "blend",
    bars,
  }) as WorkspaceTransition;

let opened = 0;

/** Opens a set of these songs, in this order. */
function open(
  tracks: WorkspaceTrack[],
  {
    transitions = [],
    trims = {},
  }: {
    transitions?: WorkspaceTransition[];
    trims?: Record<string, Partial<WorkspaceSetItem>>;
  } = {},
): void {
  opened += 1;
  const setId = `set-${opened}`;
  const set: WorkspaceSet = {
    id: setId,
    name: "Friday",
    targetBpm: null,
    targetKey: null,
    items: tracks.map(({ id }) => ({ id: `item-${id}`, trackId: id, notes: null, ...trims[id] })),
  };
  useWorkspace.setState({
    source: "live",
    setId,
    set,
    tracks,
    transitions,
    announce,
    announceFailure,
  });
}

const state = () => usePlayback.getState();
/** The files being heard, by track id. */
const files = () =>
  TimedAudioElement.heard().map((url) => /tracks\/(.+)\/audio/.exec(url)?.[1] ?? url);
const holds = (trackId: string) =>
  TimedAudioElement.made.some((audio) => audio.src === trackAudioUrl(trackId));

/** Moments at which a file and Spotify were both heard. */
let together = 0;

/** Lets time go by, listening every ten milliseconds. */
async function pass(seconds: number): Promise<void> {
  for (let step = 0; step < Math.round(seconds * 100); step += 1) {
    await vi.advanceTimersByTimeAsync(10);
    if (world.spotify.heard !== null && files().length > 0) together += 1;
  }
}

/** Lets a long stretch go by, listening at each tick of the transport. */
async function skip(seconds: number): Promise<void> {
  for (let step = 0; step < Math.round(seconds * 20); step += 1) {
    await vi.advanceTimersByTimeAsync(50);
    if (world.spotify.heard !== null && files().length > 0) together += 1;
  }
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance"],
  });
  vi.stubGlobal("Audio", TimedAudioElement);
  TimedAudioElement.lengths = new Map();
  TimedAudioElement.loadMs = 0;
  world.spotify = new FakeSpotify();
  together = 0;
  announce.mockClear();
  announceFailure.mockClear();
  setSpotifyAccess("ready");
});

afterEach(async () => {
  // Every command answered, and nothing left running for the next test.
  world.spotify.refuses = {};
  world.spotify.answersMs = 300;
  state().stop();
  state().stop();
  state().setLooping(false);
  await vi.advanceTimersByTimeAsync(20_000);
  setSpotifyAccess("unconfigured");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const CLOSED = "Open Spotify on this computer, then press Play again.";

describe("a Spotify start that fails after the transport has moved on", () => {
  it.each(["pause", "stop"] as const)(
    "does not leave the next Play in silence, after %s",
    async (press) => {
      open([onSpotify("s"), file("f")]);
      world.spotify.refuses = { play: CLOSED };
      state().play();
      await pass(0.1);
      state()[press]();
      await pass(1);

      // The DJ opens Spotify.
      world.spotify.refuses = {};
      state().play();
      await pass(1);
      expect(state().status).toBe("playing");
      expect(world.spotify.heard).toBe("sp-s");
    },
  );

  it("does not pause the song that is on by then", async () => {
    open([onSpotify("s"), file("f")]);
    world.spotify.refuses = { play: CLOSED };
    state().play();
    await pass(0.1);
    state().step(1);
    await pass(2);

    expect(state().status).toBe("playing");
    expect(files()).toEqual(["f"]);
    expect(announceFailure).not.toHaveBeenCalled();
  });
});

describe("the listener using Spotify near where the plan stops a song", () => {
  // Four minutes on Spotify, played from 0:30 to 1:30, and then a file.
  const openTrimmed = () => {
    world.spotify.lengths.set("sp-s", 240);
    open([onSpotify("s", { durationSeconds: 240 }), file("f")], {
      trims: { s: { inSeconds: 30, outSeconds: 90 } },
    });
  };

  it("pauses the set when they pause near an out point", async () => {
    openTrimmed();
    state().play();
    await skip(54);
    world.spotify.listenerPauses();
    await skip(5);

    expect(state().status).toBe("paused");
    expect(state().positionSeconds).toBeLessThan(60);
    expect(announce).toHaveBeenLastCalledWith("Paused in Spotify.");
    expect(files()).toEqual([]);
  });

  it("leaves their own music alone near an out point", async () => {
    openTrimmed();
    state().play();
    await skip(54);
    world.spotify.listenerPlays("own-choice");
    await skip(8);

    expect(state().status).toBe("paused");
    expect(world.spotify.wronged).toEqual([]);
    expect(world.spotify.heard).toBe("own-choice");
  });

  it("does not start a looped mix again when they pause it", async () => {
    world.spotify.lengths.set("sp-s", 240);
    open([onSpotify("s", { durationSeconds: 240 }), onSpotify("t", { durationSeconds: 240 })], {
      transitions: [mix("s", "t")],
    });
    world.spotify.lengths.set("sp-t", 240);
    state().setLooping(true);
    state().hearMix("st");
    // Eight seconds of the first, ten of mix cut at the middle, eight of the second.
    await skip(20);
    world.spotify.listenerPauses();
    await skip(8);

    expect(state().status).toBe("paused");
    expect(world.spotify.heard).toBeNull();
  });

  it("still moves on when an untrimmed song runs out by itself", async () => {
    // Spotify's copy is four seconds shorter than the library's length.
    world.spotify.lengths.set("sp-s", 96);
    open([onSpotify("s"), file("f")]);
    state().play();
    await skip(98);

    expect(state().status).toBe("playing");
    expect(files()).toEqual(["f"]);
    expect(together).toBe(0);
  });
});

describe("leaving a Spotify song for a file by hand", () => {
  const openBoth = () =>
    open([onSpotify("s"), file("f"), file("g")], { transitions: [mix("f", "g")] });

  it.each([
    ["Next", () => state().step(1)],
    ["a seek", () => state().seek(140)],
    ["a mix heard on its own", () => state().hearMix("fg")],
  ])("never plays the two together, after %s", async (_name, leave) => {
    openBoth();
    state().play();
    await pass(5);
    expect(world.spotify.heard).toBe("sp-s");
    leave();
    await pass(3);

    expect(files()).toEqual(["f"]);
    expect(together).toBe(0);
  });

  it("does not while the start of the Spotify song is still on its way", async () => {
    openBoth();
    world.spotify.landsMs = 900;
    world.spotify.answersMs = 1000;
    state().play();
    await pass(0.2);
    state().step(1);
    await pass(4);

    expect(files()).toEqual(["f"]);
    expect(together).toBe(0);
  });

  it("holds the clock meanwhile, so that none of the file is missed", async () => {
    openBoth();
    world.spotify.landsMs = 1500;
    world.spotify.answersMs = 1600;
    state().play();
    await pass(5);
    state().step(1);
    await pass(1.5);
    expect(state().positionSeconds).toBeCloseTo(100, 1);
    await pass(1.1);
    expect(state().positionSeconds).toBeCloseTo(101, 0);
    expect(files()).toEqual(["f"]);
  });

  it("does not start the file over a Spotify that could not be paused", async () => {
    openBoth();
    state().play();
    await pass(5);
    world.spotify.refuses = { pause: "Spotify could not be reached." };
    state().step(1);
    await pass(3);

    expect(files()).toEqual([]);
    expect(world.spotify.heard).toBe("sp-s");
    expect(state().status).toBe("paused");
    expect(announceFailure).toHaveBeenCalledTimes(1);
    expect(announceFailure).toHaveBeenLastCalledWith(
      "Spotify did not pause. Spotify could not be reached. Pause it there, then press Play.",
    );
  });
});

describe("a file whose length the library does not know", () => {
  it("hands over at its real end when it is shorter than was assumed", async () => {
    TimedAudioElement.lengths.set(trackAudioUrl("a"), 200);
    TimedAudioElement.lengths.set(trackAudioUrl("b"), 360);
    open([file("a", { durationSeconds: null }), file("b", { durationSeconds: 360 })], {
      transitions: [mix("a", "b", 10)],
    });
    expect(state().plan.totalSeconds).toBe(700);
    state().play();
    await skip(1);

    // Twenty seconds of mix, out of the song's real last twenty.
    expect(state().plan.entries[0]!.endSeconds).toBe(200);
    expect(state().plan.entries[1]!.startSeconds).toBe(180);
    expect(state().plan.totalSeconds).toBe(540);
    await skip(189);
    expect(files().sort()).toEqual(["a", "b"]);
    await skip(12);
    expect(files()).toEqual(["b"]);
  });

  it("is played to its real end when it is longer", async () => {
    TimedAudioElement.lengths.set(trackAudioUrl("a"), 500);
    TimedAudioElement.lengths.set(trackAudioUrl("b"), 360);
    open([file("a", { durationSeconds: null }), file("b", { durationSeconds: 360 })]);
    state().play();
    await skip(1);
    // Past where it was assumed to end, and on to where it does.
    state().seek(355);
    await skip(10);
    expect(files()).toEqual(["a"]);
    state().seek(495);
    await skip(6);
    expect(files()).toEqual(["b"]);
  });
});

describe("a file that is shorter than the library says", () => {
  it("is moved on from when it runs out", async () => {
    TimedAudioElement.lengths.set(trackAudioUrl("a"), 60);
    open([file("a"), file("b")]);
    state().play();
    await skip(61);
    expect(files()).toEqual(["b"]);
    expect(state().positionSeconds).toBeCloseTo(101, 0);
  });
});

describe("the file after songs that are skipped", () => {
  it("is loaded before it is reached", async () => {
    open([file("a"), track("gone", { source: "missing", durationSeconds: 200 }), file("b")]);
    state().play();
    await skip(91);
    expect(holds("b")).toBe(false);
    await skip(2);
    expect(holds("b")).toBe(true);
    await skip(7.1);
    expect(files()).toEqual(["b"]);
  });
});

describe("whatever is pressed", () => {
  /** The same numbers for the same seed, so that a failure can be played again. */
  function dice(seed: number): (below: number) => number {
    let state = seed;
    return (below) => {
      state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
      return Math.floor((state / 0x80000000) * below);
    };
  }

  it.each([1, 2, 3, 4, 5, 6])(
    "a file and Spotify are never heard together (seed %i)",
    async (seed) => {
      const roll = dice(seed);
      const songs = ["a", "b", "c", "d", "e", "f"].map((id, index) =>
        (index + seed) % 2 === 0
          ? file(id, { durationSeconds: 30 })
          : onSpotify(id, { durationSeconds: 30 }),
      );
      for (const { id } of songs) {
        // Now and then a copy that is shorter than the library says.
        const seconds = roll(3) === 0 ? 26 : 30;
        world.spotify.lengths.set(`sp-${id}`, seconds);
        TimedAudioElement.lengths.set(trackAudioUrl(id), seconds);
      }
      const transitions = songs
        .slice(1)
        .map(({ id }, index) => mix(songs[index]!.id, id, roll(4)));
      open(songs, { transitions });
      world.spotify.autoplay = "autoplay-pick";

      const presses = [
        () => state().toggle(),
        () => state().step(1),
        () => state().step(-1),
        () => state().seek(roll(170)),
        () => state().playFrom(roll(170)),
        () => state().hearMix(transitions[roll(transitions.length)]!.id),
        () => state().stop(),
      ];
      const said: string[] = [];
      for (let press = 0; press < 25; press += 1) {
        const index = roll(presses.length);
        // A slow Spotify, a quick one, and one that sometimes says no.
        world.spotify.landsMs = 50 + roll(1500);
        world.spotify.answersMs = world.spotify.landsMs + roll(500);
        world.spotify.refuses = [{}, {}, {}, { pause: "No." }, { play: "No." }][roll(5)]!;
        // Mostly from a set that is playing: that is where there is something to leave.
        if (state().status !== "playing" && roll(5) > 0) state().play();
        presses[index]!();
        await pass(0.1 + roll(40) / 10);
        said.push(`${press}: ${index}, together ${together}`);
      }

      expect(together, said.join("\n")).toBe(0);
      // Nothing was asked of Spotify but to play a song from here, and to pause.
      expect(world.spotify.commands.length).toBeGreaterThan(8);
      for (const command of world.spotify.commands) {
        expect(command).toMatch(/^(play [a-f] \d+|pause)$/);
      }
    },
  );
});
