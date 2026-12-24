import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeSpotify, TimedAudioElement } from "../lib/playback/fake-listening.js";
import { loopRefusal } from "../lib/playback/loop.js";
import type * as SpotifyApi from "../lib/spotify-api.js";
import {
  TRACKS,
  TRANSITIONS,
  type WorkspaceSet,
  type WorkspaceSetItem,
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

/** A mix between two songs that is drawn as a blend, and played as a cut beside Spotify. */
const mix = (from: string, to: string, bars: number): WorkspaceTransition => ({
  ...TRANSITIONS[0]!,
  id: `${from}-${to}`,
  sourceTrackId: from,
  targetTrackId: to,
  technique: "blend",
  bars,
});

function open(
  tracks: WorkspaceTrack[],
  transitions: WorkspaceTransition[] = [],
  trims: Record<string, Partial<WorkspaceSetItem>> = {},
): void {
  const set: WorkspaceSet = {
    id: `set-${opened}`,
    name: "Friday",
    targetBpm: null,
    targetKey: null,
    items: tracks.map(({ id }) => ({ id: `item-${id}`, trackId: id, notes: null, ...trims[id] })),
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

/** Lets time go by, and says for how much of it a file and a Spotify song were both heard. */
async function heardTogether(seconds: number): Promise<number> {
  let together = 0;
  for (let step = 0; step < Math.round(seconds * 20); step += 1) {
    await vi.advanceTimersByTimeAsync(50);
    if (world.spotify.heardFromUs !== null && TimedAudioElement.heard().length > 0) together += 0.05;
  }
  return together;
}
/** No connection to Spotify, which is found out at once. */
const DOWN = {
  loses: { look: "before it landed", play: "before it landed", pause: "before it landed" },
  failsMs: 20,
} as const;
const UP = { loses: {}, failsMs: null } as const;

/** Songs that start one soon after the other, in a loop that is as short as it may be. */
function clustered(count: number, everySeconds: number) {
  const songs = Array.from({ length: count }, (_, at) =>
    onSpotify(fresh(`c${at}-`), { durationSeconds: at === count - 1 ? 200 : everySeconds }),
  );
  open(songs);
  let until = 10 * count;
  while (until < 180 && loopRefusal(state().plan, { startSeconds: 0, endSeconds: until }) !== null) {
    until += 1;
  }
  return { songs, from: 0, until };
}

/** The most starts there were in any one minute. */
function mostInAMinute(playsAt: readonly number[] = world.spotify.playsAt): number {
  return Math.max(
    0,
    ...playsAt.map((from) => playsAt.filter((at) => at >= from && at < from + 60 - 1e-6).length),
  );
}

async function end(): Promise<void> {
  Object.assign(world.spotify, { refuses: {}, ...UP, landsMs: 200, beginsMs: 0, answersMs: 300 });
  state().stop();
  state().stop();
  state().clearLoop();
  if (state().looping) state().setLooping(false);
  await vi.advanceTimersByTimeAsync(10_000);
}

// There is one transport and one remote for the page. A case that is given up on
// for being slow goes on in the next ones, and they fail for it.
vi.setConfig({ testTimeout: 20_000 });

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

describe("a loop that ends just after a song on Spotify starts", () => {
  const answers = [300, 1000, 1800, 2500, 3500];
  it.each([0.3, 0.6, 1].flatMap((into) => answers.map((ms) => [into, ms] as const)))(
    "goes round when that is %f s, with Spotify that answers in %i ms",
    async (into, answersMs) => {
      const [a, b] = [fresh("a"), fresh("b")];
      open([onSpotify(a), onSpotify(b)]);
      world.spotify.answersMs = answersMs;
      world.spotify.landsMs = answersMs / 2;
      loop(80, 100 + into);
      state().playFrom(90);
      // A pass is 20 s and a bit, and the clock waits for two answers in it at the most.
      await pass(10 + 3 * (21 + (4 * answersMs) / 1000));
      expect(state().status).toBe("playing");
      expect(plays().slice(0, 6)).toEqual([
        `play ${a} 90`,
        `play ${b} 0`,
        `play ${a} 80`,
        `play ${b} 0`,
        `play ${a} 80`,
        `play ${b} 0`,
      ]);
      expect(announceFailure).not.toHaveBeenCalled();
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
    await pass(2);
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

  it.each([300, 2000])(
    "does not play over what they put on during a file in the loop (answers take %i ms)",
    async (answersMs) => {
      const s = fresh("s");
      world.spotify.answersMs = answersMs;
      open([onSpotify(s), file("f")]);
      loop(84, 120);
      state().play();
      // In the file of the second pass, when it is known how long an answer takes.
      await pass(36 + 26);
      expect(plays()).toHaveLength(2);
      const sent = world.spotify.commands.length;
      world.spotify.listenerPlays("own-choice");
      await pass(16);
      expect(world.spotify.commands).toHaveLength(sent);
      expect(world.spotify.heard).toBe("own-choice");
      expect(state().status).toBe("paused");
      expect(state().positionSeconds).toBeCloseTo(84, 0);
      expect(announceFailure).toHaveBeenCalledExactlyOnceWith(
        `Spotify is playing something else. Press Play to play Title ${s} there.`,
      );
      // One press is enough.
      state().play();
      expect(plays()).toHaveLength(3);
      await pass(3);
      expect(world.spotify.heard).toBe(`sp-${s}`);
    },
  );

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

describe("a loop from a Spotify song into a file while Spotify cannot be asked", () => {
  /** The song is cut for the file after fifteen seconds, and goes on by itself if it is left to. */
  function start(): void {
    const s = fresh("s");
    world.spotify.lengths.set(`sp-${s}`, 200);
    open([onSpotify(s, { durationSeconds: 200 }), file("f")], [], {
      [s]: { outSeconds: 100 },
    });
    loop(85, 115);
    state().play();
  }
  const MAY_BE_PLAYING =
    "Spotify may still be playing, and could not be asked. FlowGraph's server could not be reached, " +
    "so Spotify was not told. Pause it there, then press Play.";

  it("does not start the file over the song, and says so", async () => {
    start();
    await pass(8);
    Object.assign(world.spotify, DOWN);
    expect(await heardTogether(24)).toBe(0);
    expect(TimedAudioElement.heard()).toEqual([]);
    expect(state().status).toBe("paused");
    expect(announceFailure).toHaveBeenCalledExactlyOnceWith(MAY_BE_PLAYING);

    // The DJ has been told, so the next press of Play is their word that it is quiet.
    world.spotify.listenerPauses();
    state().play();
    await pass(1);
    expect(TimedAudioElement.heard()).toHaveLength(1);
  });

  it("does not either, whenever the connection goes and however soon it is back", async () => {
    const wrong: string[] = [];
    for (const drop of [1, 2]) {
      for (let from = 13; from < 15; from += 0.25) {
        opened += 1;
        world.spotify = new FakeSpotify();
        start();
        await pass(from);
        Object.assign(world.spotify, DOWN);
        let together = await heardTogether(drop);
        Object.assign(world.spotify, UP);
        together += await heardTogether(8);
        if (together > 0) wrong.push(`${drop} s from ${from}: ${together.toFixed(1)} s`);
        await end();
      }
    }
    expect(wrong).toEqual([]);
  });

  it("does not where a planned mix cuts the song short", async () => {
    const s = fresh("s");
    open([onSpotify(s), file("f")], [mix(s, "f", 8)]);
    loop(76, 104);
    state().play();
    await pass(8);
    Object.assign(world.spotify, DOWN);
    expect(await heardTogether(14)).toBe(0);
    expect(announceFailure).toHaveBeenCalledExactlyOnceWith(MAY_BE_PLAYING);
  });
});

describe("a loop that is paused because Spotify could not be asked", () => {
  /** A file, and a song on Spotify at each side of it. */
  async function held(): Promise<string> {
    const [s, t] = [fresh("s"), fresh("t")];
    for (const id of [s, t]) world.spotify.lengths.set(`sp-${id}`, 300);
    open([onSpotify(s), file("f"), onSpotify(t)]);
    loop(90, 210);
    state().play();
    state().seek(201);
    await pass(5);
    Object.assign(world.spotify, DOWN);
    await pass(8);
    expect(state().status).toBe("paused");
    expect(world.spotify.heard).toBe(`sp-${t}`);
    return t;
  }

  it.each([
    ["Next", () => state().step(1)],
    ["a click on it", () => state().seek(150)],
  ])("does not start a file at the next Play, after %s", async (_name, go) => {
    await held();
    // Nothing has been said of a file, or of pausing Spotify first.
    expect(announceFailure).toHaveBeenCalledTimes(1);
    expect(announceFailure.mock.lastCall![0]).toMatch(/^The loop is paused.* Press Play to go on\.$/);
    go();
    expect(state().positionSeconds).toBeGreaterThanOrEqual(100);
    expect(state().positionSeconds).toBeLessThan(200);
    state().play();
    expect(await heardTogether(5)).toBe(0);
    expect(TimedAudioElement.heard()).toEqual([]);
    expect(state().status).toBe("paused");
    expect(announceFailure.mock.lastCall![0]).toMatch(/Pause it there, then press Play\.$/);

    world.spotify.listenerPauses();
    state().play();
    await pass(1);
    expect(TimedAudioElement.heard()).toHaveLength(1);
  });

  it("does not say that it may be playing the set when it has not been told to", async () => {
    open([file("f"), onSpotify(fresh("s"))]);
    loop(90, 115);
    state().play();
    await pass(8);
    Object.assign(world.spotify, DOWN);
    await pass(5);
    expect(world.spotify.commands).toEqual([]);
    expect(announceFailure).toHaveBeenCalledExactlyOnceWith(
      "The loop is paused, because Spotify could not be asked what it is playing. " +
        "Press Play to go on.",
    );
  });

  it("does not say so either when it is the one that paused it", async () => {
    const s = fresh("s");
    open([onSpotify(s), file("f")]);
    loop(85, 115);
    state().play();
    await pass(25);
    expect(world.spotify.commands).toEqual([`play ${s} 85`, "pause"]);
    world.spotify.answersMs = 60_000;
    await pass(15);
    expect(announceFailure).toHaveBeenCalledExactlyOnceWith(
      "The loop is paused, because Spotify has not said what it is playing. Press Play to go on.",
    );
  });
});

describe("a loop when Spotify is slower than it was", () => {
  it.each([1000, 1500, 2000, 3000, 5000, 7000])(
    "goes on by an answer that takes %i ms, when it says that the music is ours",
    async (answersMs) => {
      const s = fresh("s");
      open([onSpotify(s)]);
      loop(40, 50);
      state().play();
      await pass(9);
      world.spotify.answersMs = answersMs;
      // One that is late out of nowhere is asked again, and the next one counts.
      await pass(1 + (2 * answersMs) / 1000 + 0.3);
      expect(plays()).toEqual([`play ${s} 40`, `play ${s} 40`]);
      await pass(40);
      expect(state().status).toBe("playing");
      expect(announceFailure).not.toHaveBeenCalled();
    },
  );

  /** By how much each pass was longer than the loop, once the last five answers were all like this. */
  function lateBy(length: number): number[] {
    const { playsAt } = world.spotify;
    return playsAt.slice(1).map((at, pass) => at - playsAt[pass]! - length).slice(5);
  }

  it.each([300, 1500, 3500, 4500, 5500, 6500, 7500])(
    "is on time at every pass when every answer takes %i ms",
    async (answersMs) => {
      for (const length of [10, 12, 16, 20]) {
        // The play and the question of a pass, one after the other, can take longer than it.
        const over = Math.max(0, (2 * answersMs) / 1000 - length);
        opened += 1;
        world.spotify = new FakeSpotify();
        world.spotify.answersMs = answersMs;
        open([onSpotify(fresh("s"))]);
        loop(40, 40 + length);
        state().play();
        // The first passes can each be longer by an answer or two.
        await pass(length * 9 + (10 * answersMs) / 1000);
        expect(lateBy(length).length).toBeGreaterThan(3);
        expect(Math.max(...lateBy(length))).toBeLessThan(over + 0.2);
        expect(state().status).toBe("playing");
        await end();
      }
    },
  );

  it("is as late as an answer when they take now longer and now shorter", async () => {
    const { spotify } = world;
    const { look } = spotify;
    let seed = 5;
    /** Anything from 0.2 to 1.2 s, and the same every time. */
    const next = () => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff;
      return 200 + Math.floor((seed / 0x80000000) * 1000);
    };
    Object.assign(spotify, {
      look: () => {
        spotify.answersMs = next();
        const answer = look();
        spotify.answersMs = 300;
        return answer;
      },
    });
    open([onSpotify(fresh("s"))]);
    loop(40, 50);
    state().play();
    await pass(600);
    const late = lateBy(10);
    expect(late.length).toBeGreaterThan(50);
    expect(late.reduce((sum, seconds) => sum + seconds, 0) / late.length).toBeLessThan(0.6);
    expect(Math.max(...late)).toBeLessThan(1.3);
  });

  it("still does not play over them for an answer that is late out of nowhere", async () => {
    const s = fresh("s");
    open([onSpotify(s)]);
    loop(40, 50);
    state().play();
    await pass(9);
    // Looked at soon, and a long time on the way.
    Object.assign(world.spotify, { answersMs: 2000, seesMs: 100 });
    await pass(1);
    Object.assign(world.spotify, { answersMs: 300 });
    world.spotify.listenerPauses();
    await pass(10);
    expect(plays()).toEqual([`play ${s} 40`]);
    expect(announce).toHaveBeenLastCalledWith(PAUSED);
  });
});

describe("a loop when the connection goes for a moment", () => {
  it.each([0.3, 0.6, 0.9])("goes on after %f s without one at the jump", async (drop) => {
    const s = fresh("s");
    open([onSpotify(s)]);
    loop(40, 50);
    state().play();
    await pass(9.65);
    Object.assign(world.spotify, DOWN);
    await pass(drop);
    Object.assign(world.spotify, UP);
    await pass(5);
    expect(plays()).toEqual([`play ${s} 40`, `play ${s} 40`]);
    expect(state().status).toBe("playing");
    expect(announceFailure).not.toHaveBeenCalled();
  });

  it("says that the song may still be playing when it stops for that", async () => {
    const s = fresh("s");
    open([onSpotify(s)]);
    loop(40, 50);
    state().play();
    await pass(9.6);
    Object.assign(world.spotify, DOWN);
    await pass(2.4);
    Object.assign(world.spotify, UP);
    await pass(20);
    expect(world.spotify.commands).toEqual([`play ${s} 40`]);
    expect(world.spotify.heard).toBe(`sp-${s}`);
    expect(state().status).toBe("paused");
    expect(announceFailure).toHaveBeenCalledExactlyOnceWith(
      "The loop is paused, because Spotify could not be asked whether it is still playing the set. " +
        "It may still be playing there. Press Play to go on.",
    );
  });
});

describe("a pause just as a pass is over", () => {
  /** To the end of the set, where going on past the loop would be the end of it. */
  it.each(["Pause is pressed", "it is paused in Spotify"])(
    "is a place in the loop, when %s",
    async (how) => {
      const wrong: string[] = [];
      for (let ms = 200; ms < 320; ms += 10) {
        opened += 1;
        world.spotify = new FakeSpotify();
        open([onSpotify(fresh("s"))]);
        loop(90, 100);
        state().play();
        // Long enough for the answers of the last case to be forgotten.
        await pass(29);
        while (plays().length < 4) await pass(0.05);
        await pass(9.5);
        // A little sooner than those, so that it can be there between two ticks.
        world.spotify.answersMs = 300 - (ms % 100);
        await pass(0.25 + ms / 1000);
        if (how === "Pause is pressed") state().pause();
        else world.spotify.listenerPauses();
        await pass(3);
        const at = state().positionSeconds;
        state().play();
        await pass(2);
        if (at >= 100 || state().status !== "playing") wrong.push(`${ms} ms: ${at}`);
        await end();
      }
      expect(wrong).toEqual([]);
    },
  );
});

describe("a mix that is heard again and again", () => {
  const at174 = { bpm: 174 };

  it("plays once when it is too short to go round, and says why", async () => {
    const [s, t] = [fresh("s"), fresh("t")];
    open([onSpotify(s, at174), onSpotify(t, at174)], [mix(s, t, 1)]);
    state().setLooping(true);
    announce.mockClear();
    state().hearMix(`${s}-${t}`);
    expect(announce).toHaveBeenLastCalledWith(
      `Hearing the mix into Title ${t}. Plays as a cut: Spotify does not allow its audio to be ` +
        "blended. It plays once: with 2 Spotify songs in it, it has to be at least 20 seconds " +
        "long to repeat.",
    );
    await pass(60);
    expect(plays()).toHaveLength(2);
    expect(state().audition).toBeNull();
    expect(state().status).toBe("stopped");
  });

  it("says why it ends when an edit has made it too short to go round", async () => {
    const [s, t] = [fresh("s"), fresh("t")];
    const at = (bpm: number) =>
      open([onSpotify(s, { bpm }), onSpotify(t, { bpm })], [mix(s, t, 4)]);
    at(128);
    state().setLooping(true);
    state().hearMix(`${s}-${t}`);
    await pass(30);
    expect(plays().length).toBeGreaterThan(2);
    // The tempo is set by hand while it plays, and with it how long the bars are.
    at(174);
    await pass(25);
    expect(state().audition).toBeNull();
    expect(announce).toHaveBeenLastCalledWith(
      `End of the mix into Title ${t}. It plays once now: with 2 Spotify songs in it, it has to ` +
        "be at least 20 seconds long to repeat.",
    );

    // Said as it starts, it is not said again.
    state().hearMix(`${s}-${t}`);
    expect(announce).toHaveBeenLastCalledWith(expect.stringMatching(/It plays once: with 2/));
    await pass(25);
    expect(announce).toHaveBeenLastCalledWith(`End of the mix into Title ${t}.`);

    // Long enough again while it plays, it goes round.
    state().hearMix(`${s}-${t}`);
    await pass(5);
    at(128);
    await pass(40);
    expect(state().audition).not.toBeNull();
  });

  it("counts what is heard of it", async () => {
    const s = fresh("s");
    open([onSpotify(s, at174), { ...missing("gone"), ...at174 }], [mix(s, "gone", 1)]);
    state().setLooping(true);
    state().hearMix(`${s}-gone`);
    expect(announce).toHaveBeenLastCalledWith(
      expect.stringMatching(
        /It plays once: with a Spotify song in it, at least 10 seconds of it have to be heard for it to repeat\.$/,
      ),
    );
    await pass(60);
    expect(plays()).toHaveLength(1);
  });

  it("goes round when it is long enough", async () => {
    const [s, t] = [fresh("s"), fresh("t")];
    open([onSpotify(s), onSpotify(t)], [mix(s, t, 4)]);
    state().setLooping(true);
    state().hearMix(`${s}-${t}`);
    await pass(60);
    expect(plays().length).toBeGreaterThanOrEqual(5);
    expect(state().status).toBe("playing");
    expect(announceFailure).not.toHaveBeenCalled();
  });

  it("goes round with one play and no pause when it starts and ends on Spotify", async () => {
    const [s, t] = [fresh("s"), fresh("t")];
    open([missing("gone"), onSpotify(s), onSpotify(t)], [mix("gone", s, 8)]);
    state().setLooping(true);
    state().hearMix(`gone-${s}`);
    await pass(60);
    expect(plays().length).toBeGreaterThan(2);
    expect(new Set(world.spotify.commands)).toEqual(new Set([plays()[0]]));
  });

  it.each([900, 1800, 3000])(
    "leaves the DJ's own music on when Spotify gets as slow as %i ms",
    async (answersMs) => {
      const undone: number[] = [];
      // The last half of a pass, which is 24 seconds long, up to where the play is due.
      for (let at = 13; at < 24; at += 1) {
        opened += 1;
        world.spotify = new FakeSpotify();
        const s = fresh("s");
        open([missing("gone"), onSpotify(s), track("f", {})], [mix("gone", s, 8)]);
        state().setLooping(true);
        state().hearMix(`gone-${s}`);
        while (plays().length < 3) await pass(0.05);
        await pass(1);
        // It was quick until now, so it is asked too late to be in time.
        Object.assign(world.spotify, { answersMs, seesMs: answersMs / 2 });
        await pass(at - 1);
        const before = plays().length;
        world.spotify.listenerPlays("own-choice");
        await pass(40);
        if (plays().length > before) undone.push(at);
        expect(state().status).not.toBe("playing");
        await end();
      }
      expect(undone).toEqual([]);
    },
  );

  it("stops when Spotify's copy of a song in it is over sooner", async () => {
    const [s, t] = [fresh("s"), fresh("t")];
    // Six seconds of the first song are missing at its end, where the mix is.
    world.spotify.lengths.set(`sp-${s}`, 90);
    open([onSpotify(s), onSpotify(t)], [mix(s, t, 4)]);
    state().setLooping(true);
    state().hearMix(`${s}-${t}`);
    await pass(120);
    expect(state().audition).toBeNull();
    expect(plays().length).toBeLessThanOrEqual(3);
    expect(announceFailure).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^The mix does not repeat\. A song in it is over sooner/),
    );
  });
});

describe("an edit while a mix is heard on its own", () => {
  const songs = ["a", "b", "c", "d"].map((id) => file(id));
  const mixes = [mix("c", "d", 8)];
  /** Five seconds into a loop in B, with the mix after it being heard instead. */
  async function hearing(): Promise<void> {
    open(songs, mixes);
    loop(120, 136);
    state().play();
    await pass(5);
    state().hearMix("c-d");
    await pass(3);
    expect(state().audition).not.toBeNull();
  }

  it("takes the place that the set goes back to along with the loop", async () => {
    await hearing();
    open(songs.slice(1), mixes);
    expect(state().loop).toMatchObject({ startSeconds: 20, endSeconds: 36 });
    await pass(1);
    state().stop();
    expect(announce).toHaveBeenLastCalledWith("Stopped. Back at 0:25.");
    state().play();
    await pass(30);
    expect(state().positionSeconds).toBeGreaterThanOrEqual(20);
    expect(state().positionSeconds).toBeLessThan(36);
    state().stop();
    expect(state().positionSeconds).toBeCloseTo(20);
  });

  it("is back in the loop when its song has been taken out and is back", async () => {
    await hearing();
    open([songs[0]!, ...songs.slice(2)], mixes);
    expect(state().loop).toBeNull();
    open(songs, mixes);
    expect(state().loop).toMatchObject({ startSeconds: 120, endSeconds: 136 });
    state().stop();
    expect(announce).toHaveBeenLastCalledWith("Stopped. Back at 2:05.");
  });

  it("leaves a place outside the loop where it is", async () => {
    open(songs, mixes);
    loop(20, 36);
    state().playFrom(150);
    await pass(5);
    state().hearMix("c-d");
    await pass(3);
    open([songs[0]!, songs[1]!, songs[2]!, songs[3]!, file("e")], mixes);
    state().stop();
    expect(announce).toHaveBeenLastCalledWith("Stopped. Back at 2:35.");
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
  /**
   * Slow and quick, with each thing it can say of a song that is over. An answer
   * is on its way for half of the time it takes.
   */
  const slow = { landsMs: 200, answersMs: 300, seesMs: 150 };
  const quick = { landsMs: 600, answersMs: 100, seesMs: 50 };
  const spotifys = [
    { ...slow, saysOfTheEnd: "back at the start", autoplay: null },
    { ...quick, saysOfTheEnd: "back at the start", autoplay: "autoplay-pick" },
    { ...slow, saysOfTheEnd: "at the end", autoplay: null },
    { ...quick, saysOfTheEnd: "nothing", autoplay: null },
  ] as const;
  /**
   * How many of the moments may fall in the time when an answer is on its way.
   * What they do then is not in it, and the play that goes out on it undoes it
   * once. That is 0.15 seconds a pass at the most here, and a step is longer.
   */
  const ALLOWED = 1;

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
    let undone = 0;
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
      const { isAnswering } = spotify;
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
      if (isAnswering && now.sent.length > 0) {
        undone += 1;
      } else if (JSON.stringify(now) !== JSON.stringify(should)) {
        wrong.push(`${at} s, ${JSON.stringify(is)}: ${JSON.stringify(now)}`);
      }
      state().stop();
      state().stop();
      state().clearLoop();
      await pass(2);
    }
    expect(tried).toBeGreaterThan((length + 1) / STEP);
    expect(wrong).toEqual([]);
    expect(undone).toBeLessThanOrEqual(ALLOWED);
  });

  /*
   * What cannot be helped: the way back of the answer, and the time the play
   * takes to get there. ADR-0014 has these numbers.
   */
  it.each([
    { answersMs: 300, seesMs: 150, landsMs: 200 },
    { answersMs: 600, seesMs: 300, landsMs: 400 },
    { answersMs: 1000, seesMs: 500, landsMs: 500 },
    { answersMs: 1000, seesMs: 100, landsMs: 500 },
    { answersMs: 3000, seesMs: 1500, landsMs: 500 },
    { answersMs: 5000, seesMs: 2500, landsMs: 500 },
  ])("undoes a pause only while an answer or a play is on its way: %o", async (is) => {
    const gap = (is.answersMs - is.seesMs + is.landsMs) / 1000;
    const FINE = gap > 1.5 ? 0.25 : 0.1;
    let undone = 0;
    // From well before the jump to well after it.
    for (let at = 9.7 - gap; at < 11.6; at += FINE) {
      opened += 1;
      world.spotify = new FakeSpotify();
      Object.assign(world.spotify, is);
      open([onSpotify(fresh("s"))]);
      loop(40, 50);
      state().play();
      // Until the answers of the last case are forgotten.
      await pass(25);
      while (plays().length < (gap > 1.5 ? 7 : 4)) await pass(0.05);
      await pass(at);
      if (world.spotify.heard === null) continue;
      world.spotify.listenerPauses();
      await pass(3 + gap);
      if (world.spotify.heard !== null) undone += FINE;
      await end();
    }
    expect(undone).toBeGreaterThan(0);
    // To the nearest tick of the transport and step of this test.
    expect(undone).toBeLessThanOrEqual(gap + 2 * FINE);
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
  const SHORTEST = "as short as it may be";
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
      // Three of them start in the first three seconds of every pass.
      "one over four songs, most of them short",
      () => ({
        songs: [
          onSpotify(fresh("s"), { durationSeconds: 1 }),
          onSpotify(fresh("t"), { durationSeconds: 1 }),
          onSpotify(fresh("u"), { durationSeconds: 1 }),
          onSpotify(fresh("v")),
        ],
        from: 0,
        until: 40,
      }),
    ],
    ...[
      ...[3, 4, 5, 6].map((count) => [count, 1] as const),
      ...[4, 5, 7, 8].map((count) => [count, 10] as const),
    ].map(([count, everySeconds]): Scene => [
      `one over ${count} songs that start ${everySeconds} s apart, as short as it may be`,
      () => clustered(count, everySeconds),
    ]),
    [
      // Ten seconds apart, until the third turns out to be over sooner.
      "one over four songs, with a shorter copy in the middle of it",
      () => ({
        songs: [
          onSpotify(fresh("s"), { durationSeconds: 10 }),
          onSpotify(fresh("t"), { durationSeconds: 10 }),
          onSpotify(fresh("u"), { durationSeconds: 10 }),
          onSpotify(fresh("v")),
        ],
        from: 0,
        until: 47,
      }),
      (spotify) => spotify.lengths.set(`sp-${fresh("t")}`, 4),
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

  describe.each([
    ["when its music begins at once", 0],
    ["when its music begins 3.5 s late", 3500],
    ["when its music begins 5 s late", 5000],
  ])("%s", (_when, beginsMs) => {
    it.each(scenes)("is six times a minute at most: %s", async (name, make, arrange) => {
      const { songs, from, until } = make();
      open(songs);
      world.spotify.beginsMs = beginsMs;
      arrange?.(world.spotify);
      loop(from, until);
      state().play();
      await pass(60 * MINUTES);
      expect(plays().length).toBeGreaterThan(0);
      // The first was pressed for.
      expect(mostInAMinute(world.spotify.playsAt.slice(1))).toBeLessThanOrEqual(6);
      if (name.endsWith(SHORTEST)) expect(state().status).toBe("playing");
    });
  });

  /** The longest that nothing was heard for, in so many seconds, with the transport playing. */
  async function longestSilence(seconds: number): Promise<number> {
    let [silent, longest] = [0, 0];
    for (let step = 0; step < seconds * 20; step += 1) {
      await pass(0.05);
      const isSilent =
        state().status === "playing" &&
        world.spotify.heard === null &&
        TimedAudioElement.heard().length === 0;
      silent = isSilent ? silent + 0.05 : 0;
      longest = Math.max(longest, silent);
    }
    return longest;
  }

  /** So many songs, each so long by the library and so long in Spotify, and a loop round them. */
  function sixty(lengths: readonly (readonly [library: number, copy: number])[]): void {
    const songs = lengths.map(([durationSeconds], at) =>
      onSpotify(fresh(`n${at}-`), { durationSeconds }),
    );
    open(songs);
    lengths.forEach(([, copy], at) => world.spotify.lengths.set(`sp-${songs[at]!.id}`, copy));
    loop(0, 60);
  }

  it.each([0, 5, 10, 19, 37, 55])(
    "always has something to hear when the lengths are right, from %i s",
    async (from) => {
      sixty(Array.from({ length: 6 }, () => [10, 10] as const));
      state().playFrom(from);
      expect(await longestSilence(150)).toBeLessThan(0.8);
      expect(state().status).toBe("playing");
      expect(announceFailure).not.toHaveBeenCalled();
      expect(plays().length).toBeGreaterThan(14);
    },
  );

  it.each([
    ["six copies are of 3 s in place of 10", [3, 3, 3, 3, 3, 3], 10],
    ["five of them are", [3, 3, 3, 3, 3, 10], 10],
    ["one is of 4 s", [10, 10, 4, 10, 10, 10], 10],
    ["one is, and Play is pressed in the middle of a song", [10, 10, 4, 10, 10, 10], 35],
  ])("stops and says why in place of a long silence when %s", async (_name, copies, from) => {
    sixty(copies.map((copy) => [10, copy] as const));
    state().playFrom(from);
    expect(await longestSilence(150)).toBeLessThan(1);
    expect(state().status).toBe("stopped");
    expect(world.spotify.heard).toBeNull();
    expect(announceFailure.mock.calls).toEqual([
      [expect.stringMatching(/^The loop has stopped\. A song in it is over sooner than your/)],
    ]);
  });

  it("does not stop for a second or two", async () => {
    sixty([[10, 10], [10, 8.5], [10, 10], [10, 10], [10, 10], [10, 10]]);
    state().playFrom(15);
    expect(await longestSilence(58)).toBeLessThan(2.5);
    expect(state().status).toBe("playing");
  });

  it("puts a song back in its place while there is room for it", async () => {
    const s = fresh("s");
    open([onSpotify(s)]);
    world.spotify.beginsMs = 3500;
    loop(0, 60);
    state().play();
    await pass(59);
    expect(plays().length).toBeGreaterThan(1);
  });

  it.each(
    [174, 128, 90].flatMap((bpm) =>
      [1, 4, 8].flatMap((bars) =>
        (["Spotify", "a file", "nothing"] as const).map((other) => [bpm, bars, other] as const),
      ),
    ),
  )(
    "is six times a minute at most: a mix heard again and again, at %i BPM, of %i bars, with %s",
    async (bpm, bars, other) => {
      const s = fresh("s");
      const into = { Spotify: onSpotify(fresh("t")), "a file": file("f"), nothing: missing("m") };
      const t = { ...into[other], bpm };
      open([onSpotify(s, { bpm }), t], [mix(s, t.id, bars)]);
      state().setLooping(true);
      state().hearMix(`${s}-${t.id}`);
      await pass(60 * MINUTES);
      expect(plays().length).toBeGreaterThan(0);
      expect(mostInAMinute()).toBeLessThanOrEqual(6);
    },
  );
});
