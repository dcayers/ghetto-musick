import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../lib/api.js";
import { FakeSpotify, TimedAudioElement } from "../lib/playback/fake-listening.js";
import type * as SpotifyApi from "../lib/spotify-api.js";
import {
  TRACKS,
  type WorkspaceSet,
  type WorkspaceSetItem,
  type WorkspaceTrack,
  type WorkspaceTransition,
} from "../lib/workspace-data.js";
import { learnLength } from "./learned-lengths.js";
import { setSpotifyAccess, trackAudioUrl, usePlayback } from "./playback.js";
import { useWorkspace } from "./workspace.js";

/**
 * Listening to a set that is part files and part Spotify.
 *
 * The transport, the engine and the remote are the real ones. Only the audio
 * elements and Spotify are stood in for, by fakes that keep time, so what is
 * asserted is what somebody in the room would hear.
 */

const world = vi.hoisted(() => ({
  spotify: null as unknown as FakeSpotify,
  /** Each time the list of devices was asked for, and whether from Spotify itself. */
  lists: [] as boolean[],
}));

vi.mock("../lib/spotify-api.js", async (original) => ({
  ...(await original<typeof SpotifyApi>()),
  playOnSpotify: (trackId: string, positionMs: number) => world.spotify.play(trackId, positionMs),
  pauseSpotify: () => world.spotify.pause(),
  getSpotifyPlayer: () => world.spotify.look(),
  listSpotifyDevices: (isFresh?: boolean) => {
    world.lists.push(isFresh === true);
    return Promise.reject(new Error("Nobody asks for them here."));
  },
}));

const announce = vi.fn();
const announceFailure = vi.fn();
/** Puts it on screen, where the mocks only listen. */
const showFailure = useWorkspace.getState().announceFailure;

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

/**
 * Opens a set of these songs, in this order, and returns its id. All in one
 * change of the store, as `openSet` does it.
 */
function open(
  tracks: WorkspaceTrack[],
  {
    transitions = [],
    trims = {},
    setId,
  }: {
    transitions?: WorkspaceTransition[];
    trims?: Record<string, Partial<WorkspaceSetItem>>;
    /** A set that was open before. A new one without it. */
    setId?: string;
  } = {},
): string {
  opened += 1;
  setId ??= `set-${opened}`;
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
  return setId;
}

const state = () => usePlayback.getState();
/** The files being heard, by track id. */
const files = () =>
  TimedAudioElement.heard().map((url) => /tracks\/(.+)\/audio/.exec(url)?.[1] ?? url);
const holds = (trackId: string) =>
  TimedAudioElement.made.some((audio) => audio.src === trackAudioUrl(trackId));

/** Moments at which a file and a song we had Spotify play were both heard. */
let together = 0;

/** Lets time go by, listening every ten milliseconds. */
async function pass(seconds: number): Promise<void> {
  for (let step = 0; step < Math.round(seconds * 100); step += 1) {
    await vi.advanceTimersByTimeAsync(10);
    if (world.spotify.heardFromUs !== null && files().length > 0) together += 1;
  }
}

/** Lets a long stretch go by, listening at each tick of the transport. */
async function skip(seconds: number): Promise<void> {
  for (let step = 0; step < Math.round(seconds * 20); step += 1) {
    await vi.advanceTimersByTimeAsync(50);
    if (world.spotify.heardFromUs !== null && files().length > 0) together += 1;
  }
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance"],
  });
  vi.stubGlobal("Audio", TimedAudioElement);
  TimedAudioElement.lengths = new Map();
  TimedAudioElement.loadMs = 0;
  TimedAudioElement.started = [];
  world.spotify = new FakeSpotify();
  world.lists.length = 0;
  together = 0;
  announce.mockClear();
  announceFailure.mockClear();
  setSpotifyAccess("ready");
});

afterEach(async () => {
  // Every command answered, and nothing left running for the next test.
  world.spotify.refuses = {};
  world.spotify.loses = {};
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

describe("a Spotify start that fails while the listener's own music is on", () => {
  const GONE = "Spotify could not find this track.";
  /** What is pressed while the start is on its way, if anything is. */
  const presses = [
    ["nothing is pressed", () => undefined],
    ["Pause is pressed", () => state().pause()],
    ["Stop is pressed", () => state().stop()],
  ] as const;

  it.each(presses)("leaves it on when the start is refused and %s", async (_name, press) => {
    open([onSpotify("s"), file("f")]);
    world.spotify.listenerPlays("own-choice");
    world.spotify.refuses = { play: GONE };
    state().play();
    await pass(0.1);
    press();
    await pass(3);

    expect(state().status).not.toBe("playing");
    expect(world.spotify.commands).toEqual(["play s 0"]);
    expect(world.spotify.wronged).toEqual([]);
    expect(world.spotify.heard).toBe("own-choice");
  });

  it.each(presses)(
    "leaves it on when nobody can say whether the start arrived and %s",
    async (_name, press) => {
      open([onSpotify("s"), file("f")]);
      world.spotify.listenerPlays("own-choice");
      world.spotify.loses = { play: "before it landed" };
      state().play();
      await pass(0.1);
      press();
      await pass(3);

      expect(state().status).not.toBe("playing");
      expect(world.spotify.commands).toEqual(["play s 0"]);
      expect(world.spotify.heard).toBe("own-choice");
    },
  );

  it.each(presses)(
    "pauses the song when the start did arrive after all and %s",
    async (_name, press) => {
      open([onSpotify("s"), file("f")]);
      world.spotify.listenerPlays("own-choice");
      world.spotify.loses = { play: "after it landed" };
      state().play();
      await pass(0.1);
      press();
      await pass(3);

      expect(state().status).not.toBe("playing");
      expect(world.spotify.commands).toEqual(["play s 0", "pause"]);
      expect(world.spotify.wronged).toEqual([]);
      expect(world.spotify.heard).toBeNull();
    },
  );

  it.each([
    ["FlowGraph turned it down", 409, 0],
    ["there is a limit on requests", 503, 0],
    ["Spotify did not answer FlowGraph", 502, 1],
    ["FlowGraph itself failed", 500, 1],
  ])("asks what is on only when that can have changed: %s", async (_name, status, looks) => {
    open([onSpotify("s"), file("f")]);
    world.spotify.listenerPlays("own-choice");
    vi.spyOn(world.spotify, "play").mockRejectedValueOnce(new ApiError(GONE, status));
    const look = vi.spyOn(world.spotify, "look");
    state().play();
    await pass(3);

    expect(look).toHaveBeenCalledTimes(looks);
    expect(world.spotify.commands).toEqual([]);
    expect(world.spotify.heard).toBe("own-choice");
  });

  it("leaves it on when Spotify cannot be asked either", async () => {
    open([onSpotify("s"), file("f")]);
    world.spotify.listenerPlays("own-choice");
    world.spotify.loses = { play: "before it landed", look: "before it landed" };
    state().play();
    await pass(3);

    expect(world.spotify.commands).toEqual(["play s 0"]);
    expect(world.spotify.heard).toBe("own-choice");
    expect(announceFailure).toHaveBeenCalledTimes(1);
  });

  it("leaves it on though a song of ours could not be paused before that", async () => {
    open([onSpotify("s"), onSpotify("t")]);
    state().play();
    await pass(3);
    world.spotify.refuses = { pause: "No." };
    state().pause();
    await pass(1);
    // So they see to it themselves, and put on something else.
    world.spotify.listenerPlays("own-choice");
    world.spotify.refuses = { play: GONE };
    state().step(1);
    state().play();
    await pass(3);

    expect(state().status).toBe("paused");
    expect(world.spotify.wronged).toEqual([]);
    expect(world.spotify.heard).toBe("own-choice");
  });

  it("still pauses the song before it, which is ours", async () => {
    open([onSpotify("s"), onSpotify("t")]);
    state().play();
    await pass(3);
    world.spotify.refuses = { play: GONE };
    state().step(1);
    await pass(3);

    expect(state().status).toBe("paused");
    expect(announceFailure).toHaveBeenCalledExactlyOnceWith(GONE);
    expect(world.spotify.commands).toEqual(["play s 0", "play t 0", "pause"]);
    expect(world.spotify.heard).toBeNull();
  });

  it("does not start a file over a song that arrived without a word", async () => {
    open([onSpotify("s"), file("f")]);
    world.spotify.loses = { play: "after it landed" };
    state().play();
    await pass(0.1);
    state().step(1);
    await pass(3);

    expect(world.spotify.commands).toEqual(["play s 0", "pause"]);
    expect(files()).toEqual(["f"]);
    expect(together).toBe(0);
  });

  it("does not start a file when Spotify cannot say whether that song is on", async () => {
    open([onSpotify("s"), file("f")]);
    world.spotify.loses = { play: "after it landed", look: "before it landed" };
    state().play();
    await pass(0.1);
    state().step(1);
    await pass(3);

    expect(state().status).toBe("paused");
    expect(files()).toEqual([]);
    expect(announceFailure).toHaveBeenCalledExactlyOnceWith(
      "Spotify may still be playing, and could not be asked. " +
        "FlowGraph's server could not be reached, so Spotify was not told. " +
        "Pause it there, then press Play.",
    );
    // It can be, by the next Play.
    world.spotify.loses = {};
    state().play();
    await pass(3);
    expect(files()).toEqual(["f"]);
    expect(together).toBe(0);
  });
});

describe("a pause that fails after the DJ has pressed Play again", () => {
  const LIMITED = "Spotify is limiting requests right now.";

  it("goes on with the song", async () => {
    open([onSpotify("s"), file("f")]);
    state().play();
    await pass(5);
    world.spotify.refuses = { pause: LIMITED };
    state().pause();
    await pass(0.1);
    state().play();
    await pass(2);

    expect(state().status).toBe("playing");
    expect(world.spotify.heard).toBe("sp-s");
    expect(world.spotify.commands).toEqual(["play s 0", "pause", "play s 5"]);
    expect(announceFailure).not.toHaveBeenCalled();
  });

  it("goes on to the song that was picked meanwhile", async () => {
    open([onSpotify("s"), onSpotify("t"), file("f")]);
    state().play();
    await pass(5);
    world.spotify.refuses = { pause: LIMITED };
    state().pause();
    await pass(0.1);
    state().step(1);
    state().play();
    await pass(2);

    expect(state().status).toBe("playing");
    expect(world.spotify.heard).toBe("sp-t");
    expect(announceFailure).not.toHaveBeenCalled();
  });

  it("does not start a file that was picked meanwhile, and says why", async () => {
    open([onSpotify("s"), file("f")]);
    state().play();
    await pass(5);
    world.spotify.refuses = { pause: LIMITED };
    state().pause();
    await pass(0.1);
    state().step(1);
    state().play();
    await pass(2);

    expect(state().status).toBe("paused");
    expect(files()).toEqual([]);
    expect(together).toBe(0);
    expect(announceFailure).toHaveBeenCalledExactlyOnceWith(
      `Spotify did not pause. ${LIMITED} Pause it there, then press Play.`,
    );
  });

  it("still says so when Pause was pressed once more", async () => {
    open([onSpotify("s"), file("f")]);
    state().play();
    await pass(5);
    world.spotify.refuses = { pause: LIMITED };
    state().pause();
    await pass(0.1);
    state().play();
    state().pause();
    await pass(2);

    expect(state().status).toBe("paused");
    expect(announceFailure).toHaveBeenCalledExactlyOnceWith(`Spotify did not pause. ${LIMITED}`);
  });
});

describe("a pause ahead of a file that fails", () => {
  const LOST = "FlowGraph's server could not be reached, so Spotify was not told.";
  const NOT_PAUSED = `Spotify did not pause. ${LOST} Pause it there, then press Play.`;
  const COULD_NOT_ASK = `Spotify may still be playing, and could not be asked. ${LOST} Pause it there, then press Play.`;
  /** A song that is cut for a file, and that goes on by itself if it is left to. */
  function start(next: WorkspaceTrack[] = [file("f")]): void {
    world.spotify.lengths.set("sp-long", 300);
    open([onSpotify("long", { durationSeconds: 300 }), ...next], {
      trims: { long: { outSeconds: 10 } },
    });
    state().play();
  }
  const down = () =>
    Object.assign(world.spotify, {
      loses: { play: "before it landed", pause: "before it landed", look: "before it landed" },
      failsMs: 20,
    });
  afterEach(() => (world.spotify.failsMs = null));

  it("holds before the file is due, and says what to do before Play", async () => {
    start();
    await pass(8);
    down();
    await pass(4);
    expect(state().status).toBe("paused");
    expect(state().positionSeconds).toBeLessThan(10);
    expect(announceFailure).toHaveBeenCalledExactlyOnceWith(NOT_PAUSED);

    // Done as told, so the next press of Play is their word that it is quiet.
    world.spotify.listenerPauses();
    state().play();
    await pass(3);
    expect(files()).toEqual(["f"]);
    expect(together).toBe(0);
    expect(announceFailure).toHaveBeenCalledTimes(1);
  });

  it("does not take Play for their word when they were told nothing of it", async () => {
    // Paused by the DJ. Nothing was to come in, so there was nothing to do first.
    start();
    await pass(5);
    down();
    state().pause();
    await pass(1);
    expect(announceFailure).toHaveBeenCalledExactlyOnceWith(`Spotify did not pause. ${LOST}`);

    state().step(1);
    state().play();
    await pass(3);
    expect(files()).toEqual([]);
    expect(together).toBe(0);
    expect(state().status).toBe("paused");
    expect(announceFailure).toHaveBeenLastCalledWith(COULD_NOT_ASK);
  });

  it("says nothing of a Play at the end of the set, where nothing is to come", async () => {
    start([]);
    await pass(8);
    down();
    await pass(4);
    // It could not be asked either, so it was not told to pause.
    expect(announceFailure).toHaveBeenCalledExactlyOnceWith(
      "Spotify may still be playing Title long, and could not be asked. Pause it there.",
    );
  });

  it("is said once when it takes long to fail, and Play then goes by what Spotify says", async () => {
    start();
    await pass(8);
    world.spotify.refuses = { pause: "Spotify took too long to answer." };
    world.spotify.failsMs = 15_000;
    await pass(12);
    const said = "Spotify did not pause. It has not answered. Pause it there, then press Play.";
    expect(announceFailure).toHaveBeenCalledExactlyOnceWith(said);
    await pass(10);
    expect(state().status).toBe("paused");
    expect(announceFailure).toHaveBeenCalledTimes(1);
  });

  it("does not start the file for a Play that is pressed before it has failed", async () => {
    start();
    await pass(8);
    world.spotify.refuses = { pause: "Spotify took too long to answer." };
    world.spotify.failsMs = 15_000;
    await pass(12);
    // Without having paused it there. Spotify says so, and it is told once more.
    state().play();
    world.spotify.failsMs = 300;
    await pass(6);
    expect(files()).toEqual([]);
    expect(together).toBe(0);
    expect(state().status).toBe("paused");
    expect(announceFailure).toHaveBeenLastCalledWith(
      "Spotify did not pause. Spotify took too long to answer. Pause it there, then press Play.",
    );
    // And no more than that: neither asked nor told again and again.
    const { looks, commands } = world.spotify;
    const before = [looks, commands.length];
    await pass(10);
    expect([world.spotify.looks, world.spotify.commands.length]).toEqual(before);
  });
});

describe("opening another set", () => {
  /** A song without a length in the library, whose length this page has learned. */
  let learned: WorkspaceTrack;
  beforeEach(async () => {
    learned = file(`learned-${opened}`, { durationSeconds: null });
    TimedAudioElement.lengths.set(trackAudioUrl(learned.id), 30);
    open([learned]);
    learnLength(learned.id, 30);
    await pass(0.1);
    expect(state().plan.totalSeconds).toBe(30);
  });

  const fileFrom = file("long", { durationSeconds: 3600 });
  const spotifyFrom = onSpotify("long", { durationSeconds: 3600 });
  it.each([
    // Where the one before is, there is a song on Spotify in the new one.
    ["a file, at a song on Spotify", fileFrom, 50, []],
    ["Spotify, at a song on Spotify", spotifyFrom, 50, ["pause"]],
    // And there, a file.
    ["a file, at a file", fileFrom, 150, []],
    ["Spotify, at a file", spotifyFrom, 150, ["pause"]],
  ])("only stops %s", async (_name, long, seconds, stop) => {
    world.spotify.lengths.set("sp-long", 3600);
    TimedAudioElement.lengths.set(trackAudioUrl("long"), 3600);
    open([long]);
    state().playFrom(seconds);
    await pass(3);
    expect(state().status).toBe("playing");
    world.spotify.commands.length = 0;
    TimedAudioElement.started = [];

    open([learned, onSpotify("s"), file("f")]);
    expect(state().status).toBe("stopped");
    expect(state().positionSeconds).toBe(0);
    await pass(3);
    expect(world.spotify.commands).toEqual(stop);
    expect(world.spotify.heard).toBeNull();
    expect(TimedAudioElement.started).toEqual([]);
  });

  it("keeps the cursor of each, however long the other is", () => {
    const long = file("long", { durationSeconds: 3600 });
    const longSet = open([long]);
    state().seek(2400);
    const shortSet = open([learned, file("f")]);
    expect(state().cursorSeconds).toBe(0);
    state().seek(20);

    open([long], { setId: longSet });
    expect(state().cursorSeconds).toBe(2400);
    open([learned, file("f")], { setId: shortSet });
    expect(state().cursorSeconds).toBe(20);
  });

  it("keeps the cursor of one that was playing where Play started", async () => {
    const long = file("long", { durationSeconds: 3600 });
    TimedAudioElement.lengths.set(trackAudioUrl("long"), 3600);
    const longSet = open([long]);
    state().playFrom(2400);
    await pass(3);
    open([learned, file("f")]);
    open([long], { setId: longSet });
    expect(state().cursorSeconds).toBe(2400);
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
    world.spotify.lengths.set("sp-early", 96);
    open([onSpotify("early"), file("f")]);
    state().play();
    await skip(98);

    expect(state().status).toBe("playing");
    expect(files()).toEqual(["f"]);
    expect(together).toBe(0);
  });
});

describe("a set that is over while Spotify plays", () => {
  /** The second of two songs is on, 20 seconds before its end. */
  async function on() {
    const songs = [onSpotify("first"), onSpotify("last")];
    const setId = open(songs);
    state().playFrom(180);
    await pass(8);
    return { songs, setId };
  }
  const ways: Array<[string, (set: Awaited<ReturnType<typeof on>>) => unknown]> = [
    ["the song is taken out", ({ songs, setId }) => open(songs.slice(0, 1), { setId })],
    [
      "the song is trimmed to before the playhead",
      ({ songs, setId }) => open(songs, { setId, trims: { last: { outSeconds: 60 } } }),
    ],
    ["another set is opened", () => open([file("other")])],
    ["it is at its end", () => pass(12)],
  ];

  it.each(ways)("pauses our song when %s", async (_name, end) => {
    end(await on());
    await pass(14);
    expect(state().status).toBe("stopped");
    expect(world.spotify.heard).toBeNull();
    expect(world.spotify.commands.at(-1)).toBe("pause");
    expect(announceFailure).not.toHaveBeenCalled();
  });

  it.each(ways)("leaves the listener's own music on when %s", async (_name, end) => {
    const set = await on();
    world.spotify.listenerPlays("own-choice");
    end(set);
    await pass(14);
    expect(world.spotify.heard).toBe("own-choice");
    expect(world.spotify.wronged).toEqual([]);
    expect(world.spotify.commands).toEqual(["play last 80"]);
    expect(announceFailure).not.toHaveBeenCalled();
  });

  it.each(ways)("names the song that may play on when it cannot ask, and %s", async (_name, end) => {
    const set = await on();
    world.spotify.loses = { look: "before it landed" };
    end(set);
    await pass(14);
    expect(state().status).toBe("stopped");
    expect(world.spotify.commands).toEqual(["play last 80"]);
    expect(announceFailure).toHaveBeenCalledExactlyOnceWith(
      "Spotify may still be playing Title last, and could not be asked. Pause it there.",
    );
  });
});

describe("edits while a Spotify song is on", () => {
  /** Trimmed at its start, so that the clock is that much further in the song. */
  const trimTo = (setId: string, inSeconds: number) =>
    open([onSpotify("s"), file("f")], { setId, trims: { s: { inSeconds } } });

  it("is one play for an arrow key that is held down on a clip's edge", async () => {
    const setId = open([onSpotify("s"), file("f")]);
    state().play();
    await pass(8);
    const looks = world.spotify.looks;
    for (let press = 1; press <= 90; press += 1) {
      trimTo(setId, press / 4);
      await vi.advanceTimersByTimeAsync(1000 / 30);
    }
    // The song has played on from where it was, without a gap.
    expect(world.spotify.commands).toEqual(["play s 0"]);
    expect(world.spotify.heardFromUs).toBe("sp-s");
    await pass(3);
    expect(world.spotify.commands).toHaveLength(2);
    // One for the edits, and the ones that go every five seconds anyway.
    expect(world.spotify.looks - looks).toBeLessThanOrEqual(3);
    expect(state().status).toBe("playing");
  });

  it.each([1800, 3000])(
    "does not stop the set for one just after a start that took %i ms to be answered",
    async (answersMs) => {
      world.spotify.listenerPlays("own-choice");
      // It still says what was on before for a while after it has answered.
      Object.assign(world.spotify, { answersMs, landsMs: answersMs + 1700, seesMs: 100 });
      const setId = open([onSpotify("s"), file("f")]);
      state().play();
      await pass(answersMs / 1000 + 0.6);
      trimTo(setId, 10);
      await pass(answersMs / 250 + 6);
      expect(state().status).toBe("playing");
      expect(announce).not.toHaveBeenCalledWith(
        "Spotify is playing something else, so the set is paused here.",
      );
      expect(world.spotify.heardFromUs).toBe("sp-s");
    },
  );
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

/*
 * The songs have ids of their own here. What Spotify says of the length of its
 * copy is remembered by track, for as long as the page is open.
 */
describe("seeking back past the real end of a song", () => {
  it("goes on to the mix at once, for a file", async () => {
    // A minute shorter than the library says, with a mix over its last ten seconds.
    TimedAudioElement.lengths.set(trackAudioUrl("a"), 40);
    open([file("a"), file("b")], { transitions: [mix("a", "b")] });
    state().play();
    await skip(42);
    expect(state().positionSeconds).toBeCloseTo(92, 0);

    // Twice, because the second time is no different.
    for (let time = 0; time < 2; time += 1) {
      state().seek(60);
      await pass(0.5);
      expect(files()).toEqual(["b"]);
      expect(state().positionSeconds).toBeCloseTo(90.5, 0);
    }
  });

  it("goes on to the file after it at once, for a song on Spotify", async () => {
    world.spotify.lengths.set("sp-before-file", 80);
    open([onSpotify("before-file"), file("f")]);
    state().play();
    await skip(83);
    expect(files()).toEqual(["f"]);

    for (let time = 0; time < 2; time += 1) {
      state().seek(90);
      await pass(0.5);
      expect(files()).toEqual(["f"]);
      expect(state().positionSeconds).toBeCloseTo(100.5, 0);
    }
    expect(world.spotify.commands).toEqual(["play before-file 0", "pause"]);
  });

  it("goes on to the next song at once, when Spotify plays both", async () => {
    world.spotify.lengths.set("sp-before-song", 80);
    open([onSpotify("before-song"), onSpotify("t")]);
    state().play();
    await skip(83);
    expect(world.spotify.heard).toBe("sp-t");

    state().seek(90);
    await pass(1);
    expect(world.spotify.heard).toBe("sp-t");
    expect(state().positionSeconds).toBeCloseTo(101, 0);
    // Nothing was asked for from where there is nothing.
    expect(world.spotify.commands).toEqual(["play before-song 0", "play t 0", "play t 0"]);
  });

  describe("before Spotify has said how long its copy is", () => {
    const openUnknown = (id: string) => {
      world.spotify.lengths.set(`sp-${id}`, 80);
      open([onSpotify(id), file("f")]);
      state().playFrom(85);
    };

    it("goes on at the first look", async () => {
      openUnknown("unknown");
      await pass(3);
      expect(files()).toEqual(["f"]);
      expect(state().positionSeconds).toBeCloseTo(100.5, 0);
    });

    it("takes what Spotify went on to by itself for the listener's", async () => {
      world.spotify.autoplay = "autoplay-pick";
      openUnknown("unknown-too");
      await pass(3);
      expect(state().status).toBe("paused");
      expect(announce).toHaveBeenLastCalledWith(
        "Spotify is playing something else, so the set is paused here.",
      );
    });
  });

  it.each([
    ["a file", file("paused")],
    ["a song on Spotify", onSpotify("paused")],
  ])("goes on when Play is pressed there after a pause, for %s", async (_name, song) => {
    TimedAudioElement.lengths.set(trackAudioUrl("paused"), 80);
    world.spotify.lengths.set("sp-paused", 80);
    open([song, file("b")]);
    state().play();
    await skip(83);
    state().pause();
    state().seek(90);
    await pass(1);
    expect(files()).toEqual([]);
    state().play();
    await pass(1);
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

describe("a loop with Spotify in it", () => {
  /** Lets passes go by with no early look at what is sent. */
  const commands = () => world.spotify.commands;

  it("is one play command a pass, and nothing else", async () => {
    open([file("a"), onSpotify("s"), file("b")]);
    expect(state().setLoop({ startSeconds: 120, endSeconds: 132 })).toBeNull();
    state().play();
    await pass(12 * 5 + 1);
    expect(commands()).toEqual(Array.from({ length: 6 }, () => "play s 20"));
    expect(state().positionSeconds).toBeCloseTo(121, 0);
    state().stop();
    await pass(2);
    expect(commands().slice(6)).toEqual(["pause"]);
  });

  it("is one a pass for two songs on Spotify in a row as well, each when it is due", async () => {
    open([onSpotify("s"), onSpotify("t")]);
    // Each of them has to have ten seconds of it, or it is told more than six times a minute.
    expect(state().setLoop({ startSeconds: 92, endSeconds: 108 })).toBe(
      "A loop with 2 Spotify songs in it has to be at least 20 seconds long, because Spotify is told to play each of them at every pass. Make it longer.",
    );
    expect(state().setLoop({ startSeconds: 90, endSeconds: 110 })).toBeNull();
    state().play();
    await pass(20 * 3 + 1);
    const round = ["play s 90", "play t 0"];
    expect(commands()).toEqual([...round, ...round, ...round, "play s 90"]);
  });

  it("stops Spotify before a file, once a pass, as it does in the set", async () => {
    open([onSpotify("s"), file("f")]);
    state().setLoop({ startSeconds: 92, endSeconds: 108 });
    state().play();
    await pass(16 * 3 + 1);
    const round = ["play s 92", "pause"];
    expect(commands()).toEqual([...round, ...round, ...round, "play s 92"]);
    expect(together).toBe(0);
  });

  it("stops the file before Spotify is told to play again", async () => {
    open([file("f"), onSpotify("s")]);
    state().setLoop({ startSeconds: 92, endSeconds: 112 });
    state().play();
    await pass(20 * 3 + 1);
    expect(commands()).toEqual(Array.from({ length: 3 }, () => ["play s 0", "pause"]).flat());
    expect(files()).toEqual(["f"]);
    expect(together).toBe(0);
  });

  it("sends nothing for a loop that is set, moved, turned and cleared while stopped", async () => {
    open([onSpotify("s"), file("f")]);
    state().setLoop({ startSeconds: 20, endSeconds: 40 });
    state().setLoop({ startSeconds: 24, endSeconds: 40 });
    state().turnLoop(false);
    state().turnLoop(true);
    state().clearLoop();
    await pass(2);
    expect(commands()).toEqual([]);
  });

  it("sends nothing for a loop that is put round the playhead", async () => {
    open([onSpotify("s")]);
    state().play();
    await pass(20);
    state().setLoop({ startSeconds: 10, endSeconds: 30 });
    await pass(5);
    state().setLoop({ startSeconds: 12, endSeconds: 34 });
    await pass(5);
    expect(commands()).toEqual(["play s 0"]);
    await pass(5);
    expect(commands()).toEqual(["play s 0", "play s 12"]);
  });

  it("is refused when it is shorter than ten seconds, and says what to do", () => {
    open([onSpotify("s"), file("f")]);
    expect(state().setLoop({ startSeconds: 20, endSeconds: 28 })).toBe(
      "A loop with a Spotify song in it has to be at least 10 seconds long, because Spotify takes a moment to jump back. Make it longer.",
    );
    expect(state().loop).toBeNull();
    // The files beside it can be looped as short as they like.
    expect(state().setLoop({ startSeconds: 120, endSeconds: 121 })).toBeNull();
  });

  it("does not pause what the listener has put on instead", async () => {
    open([onSpotify("s")]);
    state().setLoop({ startSeconds: 20, endSeconds: 40 });
    state().play();
    await pass(8);
    world.spotify.listenerPlays("own-choice");
    await skip(30);
    expect(state().status).toBe("paused");
    expect(commands()).toEqual(["play s 20"]);
    expect(world.spotify.heard).toBe("own-choice");
    expect(world.spotify.wronged).toEqual([]);
  });

  it("comes round when Spotify's copy of the song is over before the loop is", async () => {
    world.spotify.lengths.set("sp-short", 96);
    open([onSpotify("short")]);
    state().setLoop({ startSeconds: 80, endSeconds: 100 });
    state().play();
    await pass(18);
    expect(state().positionSeconds).toBeGreaterThan(80);
    expect(state().positionSeconds).toBeLessThan(84);
    expect(commands()).toEqual(["play short 80", "play short 80"]);
  });
});

describe("a set that comes to a song on Spotify by itself", () => {
  const TAKEN = "Spotify is playing something else. Press Play to play Title s there.";
  /** When the song after a file of a hundred seconds was sent for, by the set's clock. */
  const lateBy = (startedAt: number) => world.spotify.playsAt.at(-1)! - startedAt - 100;

  it("does not play over what the listener has put on during the file", async () => {
    open([file("f"), onSpotify("s")]);
    state().play();
    await skip(40);
    world.spotify.listenerPlays("own-1");
    await skip(70);

    expect(world.spotify.heard).toBe("own-1");
    expect(world.spotify.commands).toEqual([]);
    expect(state().status).toBe("paused");
    expect(state().positionSeconds).toBeCloseTo(100, 0);
    expect(announceFailure.mock.calls).toEqual([[TAKEN]]);

    // Their word that the song may have Spotify now, which is not asked about.
    const { looks } = world.spotify;
    state().play();
    expect(world.spotify.commands).toEqual(["play s 0"]);
    expect(world.spotify.looks).toBe(looks);
    await pass(1);
    expect(world.spotify.heard).toBe("sp-s");
    expect(state().status).toBe("playing");
  });

  it("plays the file to its end before it stops for that", async () => {
    open([file("f"), onSpotify("s")]);
    state().play();
    await skip(20);
    world.spotify.listenerPlays("own-1");
    await skip(79.9);
    expect(files()).toEqual(["f"]);
    expect(state().status).toBe("playing");
    await pass(1);
    expect(files()).toEqual([]);
    expect(state().status).toBe("paused");
  });

  it.each([
    ["nothing was on", () => undefined],
    [
      "their music is paused",
      () => {
        world.spotify.listenerPlays("own-1");
        world.spotify.listenerPauses();
      },
    ],
  ])("asks once and is on time when %s", async (_name, listener) => {
    open([file("f"), onSpotify("s")]);
    state().play();
    const startedAt = performance.now() / 1000;
    listener();
    await skip(100.2);
    expect(world.spotify.commands).toEqual(["play s 0"]);
    expect(world.spotify.looks).toBe(1);
    expect(lateBy(startedAt)).toBeLessThan(0.06);
    await pass(1);
    expect(world.spotify.heard).toBe("sp-s");
  });

  it.each([
    ["is refused", { refuses: { look: "Spotify wants to be left alone." } }],
    ["gets lost", { loses: { look: "before it landed" as const } }],
    ["is not answered in time", { answersMs: 6000 }],
  ])("starts the song on time when the question %s", async (_name, trouble) => {
    open([file("f"), onSpotify("s")]);
    state().play();
    const startedAt = performance.now() / 1000;
    Object.assign(world.spotify, trouble);
    await skip(101);
    expect(world.spotify.commands).toEqual(["play s 0"]);
    expect(world.spotify.looks).toBe(1);
    expect(lateBy(startedAt)).toBeLessThan(0.11);
    expect(world.spotify.heard).toBe("sp-s");
    expect(state().status).toBe("playing");
    expect(announceFailure).not.toHaveBeenCalled();
  });

  it("asks a slow Spotify that much sooner, once it is known to be slow", async () => {
    world.spotify.answersMs = 4000;
    open([file("f"), onSpotify("s"), file("g"), onSpotify("t")]);
    state().play();
    await skip(250);
    world.spotify.listenerPlays("own-1");
    await skip(60);
    expect(world.spotify.heard).toBe("own-1");
    expect(state().status).toBe("paused");
    expect(state().positionSeconds).toBeCloseTo(300, 0);
  });

  it.each([
    ["Next", () => state().step(1)],
    ["a place in the song", () => state().seek(130)],
    ["Play at the song", () => state().playFrom(100)],
    [
      "Play after a pause at the song",
      () => {
        state().pause();
        state().seek(100);
        state().play();
      },
    ],
  ])("does not ask when it is pressed for: %s", async (_name, press) => {
    open([file("f"), onSpotify("s")]);
    state().play();
    await skip(40);
    world.spotify.listenerPlays("own-1");
    press();
    expect(world.spotify.commands).toHaveLength(1);
    expect(world.spotify.looks).toBe(0);
    await pass(1);
    expect(world.spotify.heard).toBe("sp-s");
  });

  it("asks before a song in a mix that is heard on its own", async () => {
    const songs = [file("f"), onSpotify("s")];
    open(songs, { transitions: [mix("f", "s", 4)] });
    world.spotify.listenerPlays("own-1");
    state().hearMix("fs");
    expect(state().audition).not.toBeNull();
    await skip(30);
    expect(world.spotify.heard).toBe("own-1");
    expect(world.spotify.commands).toEqual([]);
    expect(state().status).toBe("paused");
    expect(announceFailure.mock.calls).toEqual([[TAKEN]]);
    state().play();
    await pass(1);
    expect(world.spotify.heard).toBe("sp-s");
  });

  it("does when the file is over sooner than the library says", async () => {
    TimedAudioElement.lengths.set(trackAudioUrl("f"), 60);
    open([file("f"), onSpotify("s")]);
    state().play();
    await skip(20);
    world.spotify.listenerPlays("own-1");
    await skip(60);
    expect(world.spotify.heard).toBe("own-1");
    expect(world.spotify.commands).toEqual([]);
    expect(announceFailure.mock.calls).toEqual([[TAKEN]]);
  });

  it("does when the file is taken out of the set while it plays", async () => {
    const setId = open([file("f"), onSpotify("s")]);
    state().play();
    await skip(20);
    world.spotify.listenerPlays("own-1");
    open([onSpotify("s")], { setId });
    await skip(5);
    expect(world.spotify.heard).toBe("own-1");
    expect(world.spotify.commands).toEqual([]);
    expect(announceFailure.mock.calls).toEqual([[TAKEN]]);
  });

  it("goes on when their music is over by the time of the song", async () => {
    open([file("f"), onSpotify("s")]);
    state().play();
    const startedAt = performance.now() / 1000;
    world.spotify.listenerPlays("own-1");
    await skip(99);
    expect(world.spotify.looks).toBe(1);
    world.spotify.listenerPauses();
    await skip(3);
    expect(world.spotify.heard).toBe("sp-s");
    expect(lateBy(startedAt)).toBeLessThan(0.5);
    expect(state().status).toBe("playing");
    expect(announceFailure).not.toHaveBeenCalled();
  });

  it("is held for it when that cannot be asked", async () => {
    open([file("f"), onSpotify("s")]);
    state().play();
    world.spotify.listenerPlays("own-1");
    await skip(99);
    world.spotify.refuses = { look: "Spotify wants to be left alone." };
    await skip(3);
    expect(world.spotify.commands).toEqual([]);
    expect(announceFailure.mock.calls).toEqual([[TAKEN]]);
  });

  it.each([0.05, 0.3, 0.6, 0.95])(
    "leaves their music on when the song is trimmed %f s into the wait for an answer",
    async (into) => {
      world.spotify.answersMs = 1000;
      const setId = open([file("f"), onSpotify("s")]);
      state().play();
      await skip(20);
      world.spotify.listenerPlays("own-1");
      open([onSpotify("s")], { setId });
      await pass(into);
      expect(world.spotify.looks).toBe(1);
      open([onSpotify("s")], { setId, trims: { s: { inSeconds: 3 } } });
      await skip(3);
      expect(world.spotify.heard).toBe("own-1");
      expect(world.spotify.commands).toEqual([]);
      expect(announceFailure.mock.calls).toEqual([[TAKEN]]);
    },
  );

  it("plays the song from its new start when nothing is on by then", async () => {
    world.spotify.answersMs = 1000;
    const setId = open([file("f"), onSpotify("s")]);
    state().play();
    await skip(20);
    open([onSpotify("s")], { setId });
    await pass(0.3);
    open([onSpotify("s")], { setId, trims: { s: { inSeconds: 3 } } });
    await skip(3);
    expect(world.spotify.commands).toEqual(["play s 23"]);
    expect(world.spotify.heard).toBe("sp-s");
    expect(state().status).toBe("playing");
  });

  it.each([
    ["Play from there", () => state().playFrom(state().positionSeconds)],
    ["the place on the ruler", () => state().seek(state().positionSeconds)],
    [
      "Play after a pause",
      () => {
        state().pause();
        state().play();
      },
    ],
  ])("starts the song it waits at for a press: %s", async (_name, press) => {
    world.spotify.answersMs = 1500;
    const setId = open([file("f"), onSpotify("s")]);
    state().play();
    await skip(20);
    world.spotify.listenerPlays("own-1");
    open([onSpotify("s")], { setId });
    await pass(0.3);
    expect(world.spotify.commands).toEqual([]);
    press();
    expect(world.spotify.commands).toHaveLength(1);
    await skip(4);
    expect(world.spotify.heard).toBe("sp-s");
    expect(state().status).toBe("playing");
    expect(announceFailure).not.toHaveBeenCalled();
  });

  it("is silent for two seconds at the most when nothing told of the song, however slow Spotify is", async () => {
    world.spotify.answersMs = 7000;
    const songs = [onSpotify("s", { durationSeconds: 40 }), file("f"), onSpotify("t")];
    const setId = open(songs);
    state().play();
    await skip(60);
    expect(files()).toEqual(["f"]);
    open([songs[0]!, songs[2]!], { setId });
    let silent = 0;
    while (world.spotify.heard === null && silent < 10) {
      await pass(0.05);
      silent += 0.05;
    }
    // And the time it takes to land.
    expect(silent).toBeLessThan(2.4);
    expect(world.spotify.heard).toBe("sp-t");
  });

  describe("with a loop further on in the set", () => {
    /** The loop is round the last file only, minutes from here. */
    const further = [file("x"), file("y"), file("z")];
    const scenes: [string, WorkspaceTrack[], string[]][] = [
      ["a file, then Spotify", [file("a"), onSpotify("s1")], ["sp-s1"]],
      ["Spotify, then a file", [onSpotify("s2"), file("b")], ["b"]],
      ["two songs on Spotify", [onSpotify("s3"), onSpotify("s4")], ["sp-s4"]],
    ];
    it.each(scenes)(
      "goes by the rules of the set when Spotify cannot be asked: %s",
      async (_name, songs, heard) => {
        open([...songs, ...further]);
        expect(state().setLoop({ startSeconds: 440, endSeconds: 460 })).toBeNull();
        state().playFrom(60);
        await skip(10);
        world.spotify.refuses = { look: "Spotify wants to be left alone." };
        await skip(32);
        expect([...files(), world.spotify.heard].filter((song) => song !== null)).toEqual(heard);
        expect(state().status).toBe("playing");
        expect(state().positionSeconds).toBeGreaterThan(101.5);
        expect(announceFailure).not.toHaveBeenCalled();
      },
    );

    it("asks before the song that the loop starts with", async () => {
      open([file("a"), onSpotify("s5")]);
      state().setLoop({ startSeconds: 100, endSeconds: 130 });
      state().playFrom(80);
      world.spotify.listenerPlays("own-1");
      await skip(25);
      expect(world.spotify.heard).toBe("own-1");
      expect(world.spotify.commands).toEqual([]);
      expect(state().status).toBe("paused");
    });
  });

  describe("when a loop is put behind the playhead during a file", () => {
    /** The DJ drags the end of a loop back, or turns on one that is over. */
    const ways: [string, () => void][] = [
      [
        "its end is pulled back",
        () => {
          state().setLoop({ startSeconds: 60, endSeconds: 180 });
          state().playFrom(110);
        },
      ],
      [
        "it is turned on",
        () => {
          state().setLoop({ startSeconds: 60, endSeconds: 105 }, false);
          state().playFrom(110);
        },
      ],
    ];
    const change = () => state().setLoop({ startSeconds: 60, endSeconds: 105 }, true);

    it.each(ways)("leaves the listener's music on: %s", async (_name, begin) => {
      open([onSpotify("s"), file("f")]);
      begin();
      await skip(6);
      world.spotify.listenerPlays("own-1");
      change();
      expect(state().positionSeconds).toBe(60);
      await skip(3);
      expect(world.spotify.heard).toBe("own-1");
      expect(world.spotify.commands).toEqual([]);
      expect(announceFailure.mock.calls).toEqual([[TAKEN]]);
      state().play();
      await skip(1);
      expect(world.spotify.heard).toBe("sp-s");
    });

    it.each(ways)("plays the song at its start when nothing is on: %s", async (_name, begin) => {
      open([onSpotify("s"), file("f")]);
      begin();
      await skip(6);
      change();
      await skip(2);
      expect(world.spotify.heard).toBe("sp-s");
      expect(state().status).toBe("playing");
    });
  });

  describe("the message it is held with", () => {
    const shown = () => useWorkspace.getState().messages.map(({ message }) => message);
    beforeEach(() => {
      announceFailure.mockImplementation(showFailure);
    });
    afterEach(() => {
      announceFailure.mockReset();
      useWorkspace.setState({ messages: [] });
    });

    async function held(): Promise<string> {
      const setId = open([file("f"), onSpotify("s"), file("g")]);
      state().playFrom(90);
      world.spotify.listenerPlays("own-1");
      await skip(12);
      expect(shown()).toEqual([TAKEN]);
      return setId;
    }

    it.each<[string, (setId: string) => void]>([
      ["Stop is pressed", () => state().stop()],
      ["Next is pressed", () => state().step(1)],
      ["the song is taken out", (setId) => open([file("f"), file("g")], { setId })],
      ["a file is put in its place", (setId) => open([file("f"), file("h"), file("g")], { setId })],
      ["another set is opened", () => open([onSpotify("s"), file("g")])],
    ])("goes when %s", async (_name, act) => {
      act(await held());
      await pass(0.1);
      expect(shown()).toEqual([]);
    });

    it("stays when the DJ goes to another place in the song", async () => {
      await held();
      state().seek(130);
      expect(shown()).toEqual([TAKEN]);
      state().play();
      expect(shown()).toEqual([]);
    });

    it("has the devices looked at, for Play to go to the right one", async () => {
      await held();
      expect(world.lists).toEqual([true]);
    });

    it("goes for a song that did not start as well", async () => {
      open([onSpotify("s"), file("g")]);
      world.spotify.refuses = { play: "Spotify could not find this track." };
      state().play();
      await pass(1);
      expect(shown()).toEqual(["Spotify could not find this track."]);
      state().step(1);
      expect(shown()).toEqual([]);
    });

    it("stays after a Stop when it says that Spotify plays on", async () => {
      open([onSpotify("s"), file("g")], { trims: { s: { outSeconds: 60 } } });
      state().playFrom(50);
      await skip(4);
      world.spotify.refuses = { pause: "Spotify is not listening." };
      await skip(8);
      const [message] = shown();
      expect(message).toMatch(/^Spotify did not pause\./);
      state().stop();
      await pass(1);
      expect(shown()).toEqual([message]);
      expect(world.spotify.heard).toBe("sp-s");
    });
  });

  it("says what to press for as long as it is held, and not after the press", async () => {
    announceFailure.mockImplementation(showFailure);
    const shown = () => useWorkspace.getState().messages.map(({ message }) => message);
    try {
      open([file("f"), onSpotify("s")]);
      state().play();
      await skip(20);
      world.spotify.listenerPlays("own-1");
      await skip(200);
      expect(shown()).toEqual([TAKEN]);
      state().play();
      expect(shown()).toEqual([]);

      // Nor any other message of this kind.
      await skip(20);
      world.spotify.isOpen = false;
      await skip(20);
      expect(state().status).toBe("paused");
      expect(shown()).toEqual([expect.stringMatching(/Open it, then press Play\.$/)]);
      world.spotify.isOpen = true;
      state().play();
      expect(shown()).toEqual([]);
    } finally {
      announceFailure.mockReset();
      useWorkspace.setState({ messages: [] });
    }
  });

  it("leaves a song of the set alone that they have put on again themselves", async () => {
    open([onSpotify("s"), file("f"), onSpotify("t")], {
      trims: { s: { outSeconds: 40 } },
    });
    state().play();
    await skip(90);
    expect(world.spotify.commands).toEqual(["play s 0", "pause"]);
    world.spotify.listenerResumes();
    await skip(55);
    expect(world.spotify.heard).toBe("sp-s");
    expect(world.spotify.commands).toEqual(["play s 0", "pause"]);
    expect(state().status).toBe("paused");
  });

  it("asks before each, and not more than thirteen times in any minute", async () => {
    const songs = [1, 2, 3, 4, 5, 6].flatMap((n) => [
      file(`f${n}`, { durationSeconds: 5 * n }),
      onSpotify(`s${n}`, { durationSeconds: 12 }),
    ]);
    const askedAt: number[] = [];
    const { look } = world.spotify;
    Object.assign(world.spotify, {
      look: () => {
        askedAt.push(performance.now() / 1000);
        return look();
      },
    });
    open(songs);
    state().play();
    await skip(176);
    expect(state().status).toBe("playing");
    expect(world.spotify.playsAt).toHaveLength(6);
    for (const playedAt of world.spotify.playsAt) {
      const before = askedAt.filter((at) => at < playedAt && at >= playedAt - 2.1);
      expect(before).toHaveLength(1);
    }
    const inAMinute = askedAt.map((from) => askedAt.filter((at) => at >= from && at < from + 60));
    expect(Math.max(...inAMinute.map(({ length }) => length))).toBeLessThanOrEqual(13);
    expect(announceFailure).not.toHaveBeenCalled();
    expect(together).toBe(0);
  });

  /*
   * What cannot be helped: between the look and the song the listener can still
   * put something on. ADR-0014 has this number.
   */
  it.each([
    { answersMs: 300, seesMs: 150, landsMs: 200 },
    { answersMs: 1000, seesMs: 500, landsMs: 500 },
    { answersMs: 1800, seesMs: 100, landsMs: 500 },
  ])("plays over them only from the look until the song has landed: %o", async (is) => {
    const STEP = 0.2;
    const gap = 2 - is.seesMs / 1000 + is.landsMs / 1000;
    let replaced = 0;
    for (let at = 96; at < 101.5; at += STEP) {
      opened += 1;
      world.spotify = new FakeSpotify();
      Object.assign(world.spotify, is);
      open([file("f"), onSpotify(`s${opened}`)]);
      state().playFrom(94);
      await skip(at - 94);
      // It lands on what they do. It was sent before that, and they can see it.
      const isSent = world.spotify.commands.length > 0;
      if (isSent && !world.spotify.isBeingStarted) break;
      world.spotify.listenerPlays("own-1");
      await skip(100 - at + 2);
      if (world.spotify.heard !== "own-1") replaced += STEP;
      state().stop();
      state().stop();
      await skip(1);
    }
    expect(replaced).toBeGreaterThan(0);
    expect(replaced).toBeLessThan(gap + 2 * STEP);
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

  /** What can go wrong with a command, and mostly does not. */
  const troubles: ReadonlyArray<Partial<Pick<FakeSpotify, "refuses" | "loses">>> = [
    {},
    {},
    {},
    {},
    { refuses: { pause: "No." } },
    { refuses: { play: "No." } },
    { loses: { play: "after it landed" } },
    { loses: { play: "before it landed" } },
    { loses: { pause: "after it landed" } },
    { loses: { pause: "before it landed" } },
  ];

  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])(
    "a file and Spotify are never heard together, and only our own song is paused (seed %i)",
    async (seed) => {
      const roll = dice(seed);
      const ids = ["a", "b", "c", "d", "e", "f"].map((id) => `${id}${seed}`);
      const songs = ids.map((id, index) =>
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
        // A loop, of songs and lengths as they come: one that cannot be is refused.
        () => {
          const from = roll(170);
          state().setLoop({ startSeconds: from, endSeconds: from + 4 + roll(30) }, true);
        },
        () => state().turnLoop(!(state().loop?.isOn ?? false)),
      ];
      const said: string[] = [];
      for (let press = 0; press < 32; press += 1) {
        const index = roll(presses.length);
        // A slow Spotify, a quick one, one that sometimes says no, and one
        // that sometimes is not heard from.
        world.spotify.landsMs = 50 + roll(1500);
        world.spotify.answersMs = world.spotify.landsMs + roll(500);
        const { refuses = {}, loses = {} } = troubles[roll(troubles.length)]!;
        Object.assign(world.spotify, { refuses, loses });
        // Between two runs of Play the listener has Spotify to themselves. In
        // the middle of one there are the five seconds until it is looked at,
        // in which a planned pause still stops them (ADR-0014).
        const isTheirs = state().status !== "playing" && world.spotify.isSettled && roll(3) === 0;
        if (isTheirs) world.spotify.listenerPlays("own-choice");
        // Mostly from a set that is playing: that is where there is something to leave.
        if (state().status !== "playing" && roll(5) > 0) state().play();
        presses[index]!();
        await pass(0.1 + roll(40) / 10);
        const { needless, wronged } = world.spotify;
        said.push(
          `${press}: ${index}${isTheirs ? " over their music" : ""}, ${JSON.stringify({ refuses, loses })}`,
        );
        expect({ together, needless, wronged }, said.join("\n")).toEqual({
          together: 0,
          needless: [],
          wronged: [],
        });
      }

      // Nothing was asked of Spotify but to play a song from here, and to pause.
      expect(world.spotify.commands.length).toBeGreaterThan(8);
      for (const command of world.spotify.commands) {
        expect(command).toMatch(/^(play [a-f]\d+ \d+|pause)$/);
      }
    },
  );
});
