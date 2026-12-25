import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeSpotify, TimedAudioElement } from "../lib/playback/fake-listening.js";
import type * as SpotifyApi from "../lib/spotify-api.js";
import {
  TRACKS,
  type WorkspaceSet,
  type WorkspaceSetItem,
  type WorkspaceTrack,
} from "../lib/workspace-data.js";
import { setSpotifyAccess, usePlayback } from "./playback.js";
import { useWorkspace } from "./workspace.js";

/**
 * What is pressed and edited while Spotify plays the set.
 *
 * The transport, the engine and the remote are the real ones, as in
 * `playback-listening.test.ts`. A set that says it is playing has to be heard,
 * and has to go on from where it is, whatever is done to it.
 */

const world = vi.hoisted(() => ({ spotify: null as unknown as FakeSpotify }));

vi.mock("../lib/spotify-api.js", async (original) => ({
  ...(await original<typeof SpotifyApi>()),
  playOnSpotify: (trackId: string, positionMs: number) => world.spotify.play(trackId, positionMs),
  pauseSpotify: () => world.spotify.pause(),
  getSpotifyPlayer: () => world.spotify.look(),
  listSpotifyDevices: () => Promise.reject(new Error("Nobody asks for them here.")),
}));

const announce = vi.fn();
const announceFailure = vi.fn();
const AT_MOST = "Spotify is told to play 6 times a minute at the most";

const track = (id: string, over: Partial<WorkspaceTrack>): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  title: `Title ${id}`,
  artist: "The Artist",
  bpm: 120,
  durationSeconds: 100,
  isDemo: false,
  ...over,
});
const file = (id: string) => track(id, { source: "local" });
const onSpotify = (id: string) =>
  track(id, { source: "streaming", streamingProvider: "spotify" });

let opened = 0;
/** What is open. An edit puts the same set back with other songs or places in them. */
let songs: WorkspaceTrack[] = [];
let trims: Record<string, Partial<WorkspaceSetItem>> = {};

function put(): void {
  const set: WorkspaceSet = {
    id: `edits-${opened}`,
    name: "Friday",
    targetBpm: null,
    targetKey: null,
    items: songs.map(({ id }) => ({ id: `item-${id}`, trackId: id, notes: null, ...trims[id] })),
  };
  useWorkspace.setState({
    source: "live",
    setId: set.id,
    set,
    tracks: songs,
    transitions: [],
    announce,
    announceFailure,
  });
}

function open(tracks: WorkspaceTrack[], startsAt: Record<string, number> = {}): void {
  opened += 1;
  songs = tracks;
  trims = Object.fromEntries(Object.entries(startsAt).map(([id, at]) => [id, { inSeconds: at }]));
  put();
}

/** Trims the start of a song, as an arrow key on the edge of its clip does. */
function trim(id: string, inSeconds: number): void {
  trims = { ...trims, [id]: { inSeconds } };
  put();
}

/** Trims the end of a song. */
function cut(id: string, outSeconds: number): void {
  trims = { ...trims, [id]: { ...trims[id], outSeconds } };
  put();
}

const state = () => usePlayback.getState();
const plays = () => world.spotify.commands.filter((command) => command.startsWith("play"));

/** The longest time that the set said it was playing and nothing was heard. */
let silence = 0;
let silent = 0;
/** Each time the clock was moved without a press. */
let jumps: string[] = [];

/** Lets time go by, listening twenty times a second. */
async function listen(seconds: number): Promise<void> {
  for (let step = 0; step < Math.round(seconds * 20); step += 1) {
    const before = state();
    await vi.advanceTimersByTimeAsync(50);
    const after = state();
    const isPlaying = before.status === "playing" && after.status === "playing";
    if (isPlaying && Math.abs(after.positionSeconds - before.positionSeconds) > 0.5) {
      jumps.push(`${before.positionSeconds.toFixed(1)} to ${after.positionSeconds.toFixed(1)}`);
    }
    const isHeard = world.spotify.heard !== null || TimedAudioElement.heard().length > 0;
    silent = isPlaying && !isHeard ? silent + 0.05 : 0;
    silence = Math.max(silence, silent);
  }
}

/** How long until a song is heard. */
async function untilHeard(id: string, atMost = 20): Promise<number> {
  const from = performance.now();
  while (world.spotify.heard !== `sp-${id}` && performance.now() - from < atMost * 1000) {
    await listen(0.05);
  }
  return (performance.now() - from) / 1000;
}

/**
 * Six edits that Spotify is told of one after the other, which is all of a
 * minute's. A next song on Spotify that comes within the minute is one of them.
 */
async function useUpTheMinute(id: string, from: number, bySeconds = 2): Promise<void> {
  const before = plays().length;
  for (let edit = 1; edit <= 6; edit += 1) {
    trim(id, from + edit * bySeconds);
    await listen(1.2);
  }
  expect(plays()).toHaveLength(before + 6);
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance"],
  });
  vi.stubGlobal("Audio", TimedAudioElement);
  TimedAudioElement.lengths = new Map();
  TimedAudioElement.loadMs = 0;
  world.spotify = new FakeSpotify();
  silence = silent = 0;
  jumps = [];
  announce.mockClear();
  announceFailure.mockClear();
  setSpotifyAccess("ready");
});

afterEach(async () => {
  world.spotify.answersMs = 300;
  state().stop();
  state().stop();
  state().clearLoop();
  await vi.advanceTimersByTimeAsync(20_000);
  setSpotifyAccess("unconfigured");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the next song of a set on Spotify", () => {
  it.each([300, 1000, 2000])(
    "is heard as soon as a press just before it is answered, after %i ms",
    async (answersMs) => {
      open([onSpotify("a"), onSpotify("b")]);
      state().playFrom(20);
      await listen(8);
      world.spotify.answersMs = answersMs;
      state().seek(99.5);
      await listen(0.5);
      expect(await untilHeard("b")).toBeLessThan(Math.max(0, answersMs / 1000 - 0.5) + 0.35);
      await listen(3);
      expect(state().status).toBe("playing");
      expect(announceFailure).not.toHaveBeenCalled();
    },
  );

  it("is heard when edits have used up the plays of the minute", async () => {
    open([onSpotify("a"), onSpotify("b")]);
    state().playFrom(20);
    await listen(5);
    await useUpTheMinute("a", 0);
    world.spotify.answersMs = 1000;
    state().seek(100 - 12 - 0.5);
    await listen(0.5);
    expect(await untilHeard("b")).toBeLessThan(0.85);
    await listen(10);
    expect(state().status).toBe("playing");
    expect(silence).toBeLessThan(1);
  });

  it("does not wait for the end of an edit to a song after it", async () => {
    open([onSpotify("a"), onSpotify("b"), onSpotify("c")]);
    state().playFrom(90);
    await listen(8);
    for (let press = 1; press <= 120; press += 1) {
      trim("c", press / 4);
      await listen(0.05);
    }
    expect(state().positionSeconds).toBeGreaterThan(103);
    expect(plays()).toEqual(["play a 90", "play b 0"]);
    expect(silence).toBeLessThan(0.5);
  });
});

describe("a song that is over where it was before an edit", () => {
  it("goes on from its new place while the key is still held", async () => {
    open([onSpotify("a"), onSpotify("b")], { a: 60 });
    state().playFrom(33);
    await listen(3);
    // At 96 of 100 seconds. In eight seconds its start goes from 60 back to 20.
    for (let press = 1; press <= 160; press += 1) {
      trim("a", 60 - press / 4);
      await listen(0.05);
    }
    await listen(3);
    expect(jumps).toEqual([]);
    expect(silence).toBeLessThan(0.7);
    expect(state().status).toBe("playing");
    // The clock rests while Spotify is asked.
    expect(state().positionSeconds).toBeGreaterThan(45.5);
    expect(world.spotify.heard).toBe("sp-a");
    expect(plays().length).toBeLessThanOrEqual(3);
  });

  /** The six are used up, and the song is trimmed back near its end. */
  async function overWithoutRoom() {
    open([onSpotify("a"), file("f")], { a: 40 });
    state().playFrom(33);
    await listen(3);
    await useUpTheMinute("a", 40);
    trim("a", 0);
    await listen(12);
  }

  it("holds the set there when Spotify may not be told again, and says why once", async () => {
    await overWithoutRoom();
    expect(plays()).toHaveLength(7);
    expect(state().status).toBe("paused");
    expect(jumps).toEqual([]);
    expect(silence).toBeLessThan(0.7);
    expect(world.spotify.heard).toBeNull();
    expect(announceFailure.mock.calls).toEqual([
      [
        // Held before it is over, so that Spotify does not go on to another song.
        "The set is paused, because the song had about 1 second left where it was before your " +
          `edit, and ${AT_MOST}. Press Play to go on from here.`,
      ],
    ]);
  });

  it("says that the song is over when it is", async () => {
    open([onSpotify("a"), file("f")], { a: 40 });
    state().playFrom(33);
    await listen(3);
    await useUpTheMinute("a", 40);
    // The song has been stopped for the file, which is about to come.
    while (state().positionSeconds < 47.9) await listen(0.05);
    trim("a", 0);
    await listen(5);
    expect(state().status).toBe("paused");
    expect(announceFailure.mock.calls).toEqual([
      [
        "The set is paused, because the song is over where it was before your edit, and " +
          `${AT_MOST}. Press Play to go on from here.`,
      ],
    ]);
  });

  it("goes on from there with Play, at once", async () => {
    await overWithoutRoom();
    const at = state().positionSeconds;
    state().play();
    await listen(1);
    expect(plays().at(-1)).toBe(`play a ${Math.round(at)}`);
    expect(world.spotify.heard).toBe("sp-a");
    await listen(10);
    expect(state().status).toBe("playing");
    expect(state().positionSeconds).toBeCloseTo(at + 11, 0);
  });
});

describe("a song that an edit brings under the playhead", () => {
  it("is not a seventh play of the minute, and the set waits for Play", async () => {
    open([onSpotify("a"), file("f")]);
    state().playFrom(66);
    await listen(5);
    await useUpTheMinute("a", 0);
    // The song ends at 60 then, so the file is there, and then the song is again.
    trim("a", 40);
    await listen(3);
    expect(TimedAudioElement.heard()).toHaveLength(1);
    trim("a", 0);
    await listen(3);
    expect(plays()).toHaveLength(7);
    expect(state().status).toBe("paused");
    expect(announceFailure.mock.calls).toEqual([
      [`The set is paused, because ${AT_MOST}. Press Play to go on from here.`],
    ]);
    state().play();
    await listen(1);
    expect(world.spotify.heard).toBe("sp-a");
  });
});

describe("a loop in a song on Spotify", () => {
  /** When each play was sent, in seconds. */
  let sentAt: number[] = [];

  /** Listens on, and keeps when Spotify is told to play. */
  async function count(seconds: number): Promise<void> {
    for (let step = 0; step < Math.round(seconds * 20); step += 1) {
      const { length } = plays();
      await listen(0.05);
      for (let sent = length; sent < plays().length; sent += 1) {
        sentAt.push(performance.now() / 1000);
      }
    }
  }
  const mostInAMinute = () =>
    Math.max(...sentAt.map((from) => sentAt.filter((at) => at >= from && at < from + 59.9).length));

  /**
   * Six edits that Spotify is told of, and then ten seconds of a song of 200 in
   * a loop. The song is about 22 seconds further on by then.
   */
  async function loopWithoutRoom(startSeconds: number) {
    world.spotify.lengths.set("sp-a", 200);
    open([track("a", { ...onSpotify("a"), durationSeconds: 200 })]);
    state().playFrom(startSeconds + 1);
    await count(3);
    sentAt = [];
    for (let press = 1; press <= 6; press += 1) {
      trim("a", press * 2);
      await count(1.2);
    }
    expect(sentAt).toHaveLength(6);
    // The clock is at the start of its last second.
    const endSeconds = state().positionSeconds + 1;
    expect(state().setLoop({ startSeconds: endSeconds - 10.5, endSeconds })).toBeNull();
  }

  beforeEach(() => {
    sentAt = [];
  });

  it("is asked about when its end is trimmed to before the playhead", async () => {
    open([onSpotify("a")]);
    state().setLoop({ startSeconds: 10, endSeconds: 90 });
    state().playFrom(50);
    await listen(4);
    world.spotify.listenerPlays("own-choice");
    cut("a", 50);
    await listen(3);
    expect(world.spotify.commands).toEqual(["play a 50"]);
    expect(world.spotify.heard).toBe("own-choice");
    expect(state().status).toBe("paused");
  });

  it("waits for its turn when edits have used up the minute, and says so once", async () => {
    await loopWithoutRoom(30);
    await count(150);
    expect(mostInAMinute()).toBe(6);
    expect(state().status).toBe("playing");
    expect(world.spotify.heard).toBe("sp-a");
    expect(silence).toBeLessThan(0.7);
    expect(announceFailure).not.toHaveBeenCalled();
    const said = announce.mock.calls.flat().filter((message) => String(message).includes(AT_MOST));
    expect(said).toEqual([
      expect.stringMatching(
        /^Spotify is told to play 6 times a minute at the most\. The loop goes on in about \d+ seconds, or at once when you pause and press Play\.$/,
      ),
    ]);
  });

  it("goes on at once with Pause and Play while it waits", async () => {
    await loopWithoutRoom(30);
    await count(4);
    const { length } = plays();
    const at = state().positionSeconds;
    state().pause();
    await listen(1);
    state().play();
    await listen(2);
    expect(plays()).toHaveLength(length + 1);
    expect(state().positionSeconds).toBeCloseTo(at + 2, 0);
    expect(world.spotify.heard).toBe("sp-a");
  });

  it("is held when the song is over in Spotify before there is room", async () => {
    await loopWithoutRoom(150);
    await listen(60);
    expect(plays()).toHaveLength(7);
    expect(state().status).toBe("paused");
    expect(world.spotify.heard).toBeNull();
    expect(silence).toBeLessThan(0.7);
    expect(announceFailure.mock.calls).toEqual([
      [`The loop is paused, because ${AT_MOST}. Press Play to go on from here.`],
    ]);
  });

  it("plays on without a play when it is turned off while it waits", async () => {
    await loopWithoutRoom(30);
    await listen(4);
    const { length } = plays();
    state().clearLoop();
    await listen(1);
    expect(state().status).toBe("playing");
    expect(plays()).toHaveLength(length);
    expect(world.spotify.heard).toBe("sp-a");
    expect(silence).toBeLessThan(0.7);
    expect(announceFailure).not.toHaveBeenCalled();
  });

  it("comes past the end of a song that it starts just before, however slow Spotify is", async () => {
    open([onSpotify("a"), onSpotify("b")]);
    cut("a", 58.69);
    world.spotify.answersMs = 1500;
    state().setLoop({ startSeconds: 58.63, endSeconds: 88.63 });
    state().playFrom(80);
    await count(100);
    expect(mostInAMinute()).toBeLessThanOrEqual(6);
    expect(state().status).toBe("playing");
    expect(plays().slice(1, 5)).toEqual(["play a 59", "play b 0", "play a 59", "play b 0"]);
  });
});

describe("the end of a set on Spotify", () => {
  /** Plays to the end, with this for an answer to the question ahead of it. */
  async function toTheEnd(lastAnswerMs: number, before: readonly number[]) {
    open([onSpotify("a")]);
    world.spotify.autoplay = "sp-other";
    state().playFrom(60);
    let looks = 0;
    while (state().status === "playing") {
      // The next one that is asked for takes this long.
      if (state().positionSeconds > 94) world.spotify.answersMs = lastAnswerMs;
      else if (world.spotify.looks !== looks) {
        looks = world.spotify.looks;
        world.spotify.answersMs = before[looks % before.length]!;
      }
      await listen(0.05);
    }
    await listen(10);
  }

  it.each([500, 1000, 1500])(
    "is quiet in time when the last answer takes %i ms, and the quickest took 300",
    async (lastAnswerMs) => {
      await toTheEnd(lastAnswerMs, [300, 1400]);
      expect(world.spotify.heard).toBeNull();
      expect(world.spotify.commands.at(-1)).toBe("pause");
      expect(announceFailure).not.toHaveBeenCalled();
    },
  );

  it("says once that Spotify plays on when the answer is too late even so", async () => {
    await toTheEnd(8000, [300]);
    // Not ours to pause.
    expect(world.spotify.commands).toEqual(["play a 60"]);
    expect(world.spotify.heard).toBe("sp-other");
    expect(announceFailure.mock.calls).toEqual([
      [
        "Spotify is still playing something that FlowGraph did not start, so it is left on. " +
          "You can pause it there.",
      ],
    ]);
  });
});

describe("many presses in a row", () => {
  it("are two plays a second, the first at once and the last where the clock is", async () => {
    open([onSpotify("a"), onSpotify("b")]);
    world.spotify.answersMs = 100;
    state().playFrom(10);
    await listen(5);
    // A key on the cursor that is held for five seconds.
    state().seek(20);
    expect(plays()).toEqual(["play a 10", "play a 20"]);
    for (let press = 1; press <= 150; press += 1) {
      state().seek(20 + press / 4);
      await vi.advanceTimersByTimeAsync(33);
    }
    const last = state().positionSeconds;
    await listen(0.6);
    const { length } = plays();
    expect(length).toBeGreaterThan(9);
    expect(length).toBeLessThanOrEqual(13);
    expect(Math.abs(Number(plays().at(-1)!.split(" ")[2]) - last)).toBeLessThanOrEqual(1);
    await listen(8);
    expect(plays()).toHaveLength(length);
  });

  it("start a song at its first beat, also soon after a Play that failed", async () => {
    open([onSpotify("a")]);
    world.spotify.refuses = { play: "Spotify is not open anywhere." };
    world.spotify.answersMs = 50;
    state().play();
    await listen(0.1);
    expect(state().status).toBe("paused");
    world.spotify.refuses = {};
    state().play();
    const from = plays().length;
    for (let step = 0; step < 20 && plays().length === from; step += 1) await listen(0.05);
    expect(plays().length).toBe(from + 1);
    expect(state().positionSeconds).toBeLessThan(0.06);
    await listen(5);
    expect(state().status).toBe("playing");
    expect(world.spotify.heard).toBe("sp-a");
  });

  it.each([300, 1500, 3000])(
    "start the last song that was pressed for at its start, with answers of %i ms",
    async (answersMs) => {
      open([onSpotify("a"), onSpotify("b"), onSpotify("c")]);
      state().playFrom(20);
      await listen(5);
      world.spotify.answersMs = answersMs;
      state().seek(100);
      await listen(0.3);
      state().seek(200);
      await untilHeard("c");
      expect(plays()).toEqual(["play a 20", "play b 0", "play c 0"]);
      await listen(3);
      expect(state().positionSeconds).toBeLessThan(203.3);
      expect(announceFailure).not.toHaveBeenCalled();
    },
  );

  it("do not wait for Spotify for ever, and say so", async () => {
    open([onSpotify("a"), onSpotify("b"), onSpotify("c")]);
    state().playFrom(20);
    await listen(5);
    world.spotify.answersMs = 15_000;
    state().seek(100);
    await listen(0.3);
    state().seek(200);
    await listen(9);
    expect(state().status).toBe("paused");
    expect(state().positionSeconds).toBe(200);
    expect(announceFailure.mock.calls).toEqual([
      ["The set is paused, because Spotify has not answered. Press Play to go on from here."],
    ]);
  });

  it("are taken back by a Pause, which is sent at once", async () => {
    open([onSpotify("a"), onSpotify("b")]);
    world.spotify.answersMs = 100;
    state().playFrom(10);
    await listen(5);
    state().seek(20);
    await listen(0.15);
    state().seek(30);
    await listen(0.05);
    state().pause();
    expect(world.spotify.commands).toEqual(["play a 10", "play a 20", "pause"]);
    await listen(5);
    expect(world.spotify.commands).toHaveLength(3);
    expect(world.spotify.heard).toBeNull();
  });
});
