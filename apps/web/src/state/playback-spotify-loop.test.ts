import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeSpotify, TimedAudioElement } from "../lib/playback/fake-listening.js";
import type * as SpotifyApi from "../lib/spotify-api.js";
import {
  TRACKS,
  type WorkspaceSet,
  type WorkspaceTrack,
  type WorkspaceTransition,
} from "../lib/workspace-data.js";
import { setSpotifyAccess, usePlayback } from "./playback.js";
import { useWorkspace } from "./workspace.js";

/**
 * A loop with a song on Spotify in it, and a DJ who also uses Spotify itself.
 *
 * The transport and the remote are the real ones, against a Spotify that keeps
 * time. What is asserted is what it was told, and when: a loop tells it to play
 * at every pass, so whatever it gets wrong it gets wrong again and again.
 */

const world = vi.hoisted(() => ({ spotify: null as unknown as FakeSpotify }));

vi.mock("../lib/spotify-api.js", async (original) => ({
  ...(await original<typeof SpotifyApi>()),
  playOnSpotify: (trackId: string, positionMs: number) => world.spotify.play(trackId, positionMs),
  pauseSpotify: () => world.spotify.pause(),
  getSpotifyPlayer: () => world.spotify.look(),
}));

const announce = vi.fn();
const announceFailure = vi.fn();
const PAUSED = "Paused in Spotify.";
const REPLACED = "Spotify is playing something else, so the set is paused here.";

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
const missing = (id: string) => track(id, { source: "missing" });

let opened = 0;
/** What Spotify has said of a song is remembered by the page, so every test has songs of its own. */
const fresh = (name: string) => `${name}${opened}`;

function open(tracks: WorkspaceTrack[], transitions: WorkspaceTransition[] = []): void {
  const set: WorkspaceSet = {
    id: `set-${opened}`,
    name: "Friday",
    targetBpm: null,
    targetKey: null,
    items: tracks.map(({ id }) => ({ id: `item-${id}`, trackId: id, notes: null })),
  };
  useWorkspace.setState({
    source: "live",
    setId: set.id,
    set,
    tracks,
    transitions,
    announce,
    announceFailure,
  });
}

const state = () => usePlayback.getState();
const loop = (startSeconds: number, endSeconds: number) =>
  state().setLoop({ startSeconds, endSeconds }, true);
const pass = (seconds: number) => vi.advanceTimersByTimeAsync(Math.round(seconds * 1000));
const plays = () => world.spotify.commands.filter((command) => command.startsWith("play"));

/** The most starts there were in any one minute. */
function mostInAMinute(): number {
  const { playsAt } = world.spotify;
  return Math.max(
    0,
    ...playsAt.map((from) => playsAt.filter((at) => at >= from && at < from + 60 - 1e-6).length),
  );
}

async function end(): Promise<void> {
  Object.assign(world.spotify, { refuses: {}, loses: {}, landsMs: 200, answersMs: 300 });
  state().stop();
  state().stop();
  state().clearLoop();
  await vi.advanceTimersByTimeAsync(10_000);
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance"],
  });
  vi.stubGlobal("Audio", TimedAudioElement);
  TimedAudioElement.lengths = new Map();
  TimedAudioElement.loadMs = 0;
  opened += 1;
  world.spotify = new FakeSpotify();
  announce.mockClear();
  announceFailure.mockClear();
  setSpotifyAccess("ready");
});

afterEach(async () => {
  await end();
  setSpotifyAccess("unconfigured");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a loop over the last seconds of a Spotify song", () => {
  it.each(["back at the start", "at the end", "nothing"] as const)(
    "leaves the song paused when they pause it, with Spotify that says %s of an end",
    async (saysOfTheEnd) => {
      const s = fresh("outro");
      open([onSpotify(s)]);
      world.spotify.saysOfTheEnd = saysOfTheEnd;
      loop(88, 100);
      state().play();
      await pass(3);
      world.spotify.listenerPauses();
      await pass(15);
      expect(plays()).toEqual([`play ${s} 88`]);
      expect(state().status).toBe("paused");
      expect(announce).toHaveBeenLastCalledWith(PAUSED);
    },
  );

  it.each([null, "autoplay-pick"])("leaves their own music on (autoplay: %s)", async (autoplay) => {
    const s = fresh("outro");
    open([onSpotify(s)]);
    world.spotify.autoplay = autoplay;
    loop(88, 100);
    state().play();
    await pass(4);
    world.spotify.listenerPlays("own-choice");
    await pass(15);
    expect(world.spotify.commands).toEqual([`play ${s} 88`]);
    expect(world.spotify.heard).toBe("own-choice");
    expect(state().status).toBe("paused");
    expect(announce).toHaveBeenLastCalledWith(REPLACED);
  });

  it.each([
    ["back at the start", null, 300],
    ["at the end", null, 300],
    ["nothing", null, 300],
    ["back at the start", "autoplay-pick", 300],
    // So slow that the song may be over by the time it is looked at.
    ["back at the start", null, 900],
    ["at the end", null, 900],
    ["back at the start", "autoplay-pick", 900],
  ] as const)(
    "goes round and round (says %s, goes on to %s, answers in %i ms)",
    async (saysOfTheEnd, autoplay, answersMs) => {
      const s = fresh("outro");
      open([onSpotify(s)]);
      Object.assign(world.spotify, { saysOfTheEnd, autoplay, answersMs });
      loop(88, 100);
      state().play();
      await pass(12 * 8 + 3);
      expect(state().status).toBe("playing");
      expect(plays().length).toBeGreaterThanOrEqual(8);
      expect(new Set(world.spotify.commands)).toEqual(new Set([`play ${s} 88`]));
    },
  );
});

describe("a song that is over before Spotify has answered", () => {
  // Only for a loop up to a song's very end, and an answer slower than those
  // before it. What it says is then what it says when the listener did it.
  it.each([
    ["nothing", null, PAUSED],
    ["back at the start", "autoplay-pick", REPLACED],
  ] as const)(
    "stops the loop where that can be the listener (says %s, goes on to %s)",
    async (saysOfTheEnd, autoplay, said) => {
      const s = fresh("outro");
      open([onSpotify(s)]);
      Object.assign(world.spotify, { saysOfTheEnd, autoplay });
      loop(88, 100);
      state().play();
      await pass(11);
      world.spotify.answersMs = 900;
      await pass(15);
      expect(world.spotify.commands).toEqual([`play ${s} 88`]);
      expect(state().status).toBe("paused");
      expect(announce).toHaveBeenLastCalledWith(said);
    },
  );
});

describe("the look before a jump", () => {
  it("is one question a pass more, and none in the second before it", async () => {
    open([onSpotify(fresh("s"), { durationSeconds: 240 })]);
    world.spotify.lengths.set(`sp-${fresh("s")}`, 240);
    loop(40, 52);
    state().play();
    await pass(12 * 5 + 1);
    expect(plays()).toHaveLength(6);
    // Two seconds after each start, five after that, and before the jump.
    expect(world.spotify.looks).toBeLessThanOrEqual(3 * 5);
  });

  it("holds the clock while Spotify is slow, so that none of the loop's start is missed", async () => {
    const s = fresh("s");
    open([onSpotify(s)]);
    loop(40, 52);
    state().play();
    await pass(11);
    world.spotify.answersMs = 1000;
    world.spotify.landsMs = 200;
    await pass(3);
    // Asked before the jump and answered after it: from the start all the same.
    expect(plays()).toEqual([`play ${s} 40`, `play ${s} 40`]);
    expect(state().positionSeconds).toBeLessThan(41.6);
  });

  it("is taken again when it fails, and the loop goes on", async () => {
    const s = fresh("s");
    open([onSpotify(s)]);
    loop(40, 52);
    state().play();
    await pass(11);
    world.spotify.loses = { look: "before it landed" };
    await pass(1);
    world.spotify.loses = {};
    await pass(1);
    expect(plays()).toEqual([`play ${s} 40`, `play ${s} 40`]);
    expect(state().status).toBe("playing");
    expect(announceFailure).not.toHaveBeenCalled();
  });

  it("stops the loop, and says so, when Spotify cannot be asked", async () => {
    open([onSpotify(fresh("s"))]);
    loop(40, 56);
    state().play();
    await pass(1);
    world.spotify.loses = { look: "before it landed" };
    await pass(20);
    expect(plays()).toHaveLength(1);
    expect(state().status).toBe("paused");
    expect(announceFailure).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^The loop is paused, because Spotify could not be asked/),
    );
  });

  it("goes before the pause for a file too, so that their own music is not stopped", async () => {
    open([onSpotify(fresh("s")), file("f")]);
    loop(84, 104);
    state().play();
    await pass(14.5);
    world.spotify.listenerPlays("own-choice");
    await pass(10);
    expect(world.spotify.commands).toHaveLength(1);
    expect(world.spotify.wronged).toEqual([]);
    expect(world.spotify.heard).toBe("own-choice");
    expect(state().status).toBe("paused");
    expect(announce).toHaveBeenLastCalledWith(REPLACED);
  });

  it("is not waited for when a place in the loop is pressed", async () => {
    const s = fresh("s");
    open([onSpotify(s)]);
    loop(40, 60);
    state().play();
    await pass(5);
    state().seek(55);
    await pass(0.05);
    expect(plays()).toEqual([`play ${s} 40`, `play ${s} 55`]);
  });
});

describe("a loop that comes round too soon", () => {
  it("is refused when most of it has no audio, and Spotify is told nothing", async () => {
    open([onSpotify(fresh("s")), missing("gone")]);
    expect(loop(98, 130)).toBe(
      "Only 2 seconds of this loop can be heard, because Title gone has no audio to play. " +
        "A loop with a Spotify song in it needs at least 10, because Spotify takes a moment to jump back. " +
        "Move it, or make it longer.",
    );
    expect(state().loop).toBeNull();
    // Ten seconds of it is enough, however much is passed over.
    expect(loop(90, 130)).toBeNull();
  });

  it("stops going round when a song in it cannot be played any more", async () => {
    open([onSpotify(fresh("s")), file("f")]);
    loop(95, 130);
    state().play();
    await pass(2);
    // Its file is gone.
    open([onSpotify(fresh("s")), missing("f")]);
    await pass(30);
    expect(plays()).toHaveLength(1);
    expect(state().loop?.refusal).toMatch(/^Only 5 seconds of this loop can be heard/);
  });

  it("stops, and says why, when Spotify's copy of the song is over sooner", async () => {
    const s = fresh("s");
    // Ten seconds shorter than the library says.
    open([onSpotify(s, { durationSeconds: 110 })]);
    expect(loop(98, 110)).toBeNull();
    state().play();
    await pass(30);
    expect(plays()).toEqual([`play ${s} 98`]);
    expect(state().status).toBe("stopped");
    expect(announceFailure).toHaveBeenCalledExactlyOnceWith(
      "The loop has stopped. A song in it is over sooner than your library says, and what is left " +
        "is under 10 seconds, which is too short with a Spotify song in it. " +
        "Move the loop, or turn it off.",
    );
  });

  it("does not stop their own music when it stops for that", async () => {
    const s = fresh("s");
    open([onSpotify(s, { durationSeconds: 110 })]);
    // It has been looked at three seconds before the end, and not since.
    loop(94, 110);
    state().play();
    await pass(4);
    world.spotify.listenerPlays("own-choice");
    await pass(30);
    expect(world.spotify.commands).toEqual([`play ${s} 94`]);
    expect(world.spotify.wronged).toEqual([]);
    expect(world.spotify.heard).toBe("own-choice");
    expect(state().status).not.toBe("playing");
  });

  it("does not take a start in the middle of the loop for a short pass", async () => {
    const s = fresh("s");
    open([onSpotify(s)]);
    loop(40, 60);
    state().seek(55);
    state().play();
    await pass(30);
    expect(plays()).toEqual([`play ${s} 55`, `play ${s} 40`, `play ${s} 40`]);
    state().seek(57);
    await pass(5);
    expect(state().status).toBe("playing");
    expect(announceFailure).not.toHaveBeenCalled();
  });
});

describe("Pause and Play with a loop on", () => {
  it("goes on where it was paused, past the loop", async () => {
    const s = fresh("s");
    open([onSpotify(s, { durationSeconds: 240 })]);
    world.spotify.lengths.set(`sp-${s}`, 240);
    loop(80, 96);
    state().play();
    await pass(3);
    state().seek(120);
    await pass(5);
    state().pause();
    await pass(2);
    state().play();
    await pass(1);
    expect(announce).toHaveBeenLastCalledWith("Playing from 2:05.");
    expect(world.spotify.commands).toEqual([
      `play ${s} 80`,
      `play ${s} 120`,
      "pause",
      `play ${s} 125`,
    ]);
    // From a stop it is the loop's start.
    state().stop();
    await pass(1);
    state().play();
    await pass(1);
    expect(plays().at(-1)).toBe(`play ${s} 80`);
  });
});

/* The rest is what one test at one moment does not show. */

describe("a DJ who uses Spotify at any moment of a pass", () => {
  const STEP = 0.25;
  /** Slow and quick, with each thing it can say of a song that is over. */
  const spotifys = [
    { landsMs: 200, answersMs: 300, saysOfTheEnd: "back at the start", autoplay: null },
    { landsMs: 600, answersMs: 100, saysOfTheEnd: "back at the start", autoplay: "autoplay-pick" },
    { landsMs: 200, answersMs: 300, saysOfTheEnd: "at the end", autoplay: null },
    { landsMs: 600, answersMs: 100, saysOfTheEnd: "nothing", autoplay: null },
  ] as const;

  it.each(
    [10, 12, 16].flatMap((length) =>
      (["mid-song", "at the song's end"] as const).flatMap((place) =>
        (["pause it", "put on their own music"] as const).map(
          (does) => [length, place, does] as const,
        ),
      ),
    ),
  )("a loop of %i s, %s: nothing is played after they %s", async (length, place, does) => {
    const startSeconds = place === "mid-song" ? 40 : 100 - length;
    const wrong: string[] = [];
    let tried = 0;
    // All of the first pass, and over the jump into the second.
    for (let at = STEP; at < length + 3; at += STEP) {
      const is = spotifys[tried % spotifys.length]!;
      opened += 1;
      world.spotify = new FakeSpotify();
      Object.assign(world.spotify, is);
      open([onSpotify(fresh("s"))]);
      announce.mockClear();
      loop(startSeconds, startSeconds + length);
      state().play();
      await pass(at);
      // A start that is on its way lands over whatever they do, and nobody can
      // see that they did it. It was sent before they did.
      if (world.spotify.isBeingStarted) continue;
      tried += 1;
      const { spotify } = world;
      const sent = [...spotify.commands];
      if (does === "pause it") spotify.listenerPauses();
      else spotify.listenerPlays("own-choice");
      // Until it would have come round once more, and a look after that.
      await pass(length + 3);
      const now = {
        sent: spotify.commands.slice(sent.length),
        heard: spotify.heard,
        status: state().status,
        said: announce.mock.lastCall?.[0] as string,
      };
      const should = {
        sent: [],
        heard: does === "pause it" ? null : "own-choice",
        status: "paused",
        said: does === "pause it" ? PAUSED : REPLACED,
      };
      if (JSON.stringify(now) !== JSON.stringify(should)) {
        wrong.push(`${at} s, ${JSON.stringify(is)}: ${JSON.stringify(now)}`);
      }
      state().stop();
      state().stop();
      state().clearLoop();
      await pass(2);
    }
    expect(tried).toBeGreaterThan((length + 1) / STEP);
    expect(wrong).toEqual([]);
  });
});

describe("how often Spotify is told to play", () => {
  const MINUTES = 3;
  /** Songs, the loop round them, and what Spotify has of them. */
  type Scene = [
    name: string,
    make: () => { songs: WorkspaceTrack[]; from: number; until: number },
    arrange?: (spotify: FakeSpotify) => void,
  ];
  const scenes: Scene[] = [
    ["the shortest loop there is", () => ({ songs: [onSpotify(fresh("s"))], from: 40, until: 50 })],
    [
      "one at a song's end",
      () => ({ songs: [onSpotify(fresh("s"))], from: 90, until: 100 }),
      (spotify) => (spotify.autoplay = "autoplay-pick"),
    ],
    [
      "one with two seconds to hear",
      () => ({ songs: [onSpotify(fresh("s")), missing("gone")], from: 98, until: 130 }),
    ],
    [
      "one over two songs",
      () => ({ songs: [onSpotify(fresh("s")), onSpotify(fresh("t"))], from: 95, until: 105 }),
    ],
    [
      "a longer one over two songs",
      () => ({ songs: [onSpotify(fresh("s")), onSpotify(fresh("t"))], from: 92, until: 112 }),
    ],
    [
      "one over three songs",
      () => ({
        songs: [
          onSpotify(fresh("s")),
          onSpotify(fresh("t"), { durationSeconds: 5 }),
          onSpotify(fresh("u")),
        ],
        from: 95,
        until: 110,
      }),
    ],
    [
      "one whose song Spotify has a shorter copy of",
      () => ({ songs: [onSpotify(fresh("s"), { durationSeconds: 110 })], from: 98, until: 110 }),
    ],
    [
      "one with two shorter copies in the middle of it",
      () => ({
        songs: [
          onSpotify(fresh("s"), { durationSeconds: 110 }),
          onSpotify(fresh("t"), { durationSeconds: 110 }),
          file("f"),
        ],
        from: 98,
        until: 222,
      }),
      (spotify) => spotify.lengths.set(`sp-${fresh("t")}`, 3),
    ],
    [
      "one with a file in it",
      () => ({ songs: [file("f"), onSpotify(fresh("s"))], from: 95, until: 105 }),
    ],
    [
      "one that Spotify never says it is moving in",
      () => ({ songs: [onSpotify(fresh("s"))], from: 40, until: 56 }),
      (spotify) => {
        const { look } = spotify;
        Object.assign(spotify, {
          look: async () => ({ ...(await look()), progressMs: 40_000 }),
        });
      },
    ],
  ];

  it.each(scenes)("is six times a minute at most: %s", async (_name, make, arrange) => {
    const { songs, from, until } = make();
    open(songs);
    arrange?.(world.spotify);
    loop(from, until);
    state().play();
    await pass(60 * MINUTES);
    expect(mostInAMinute()).toBeLessThanOrEqual(6);
  });
});
