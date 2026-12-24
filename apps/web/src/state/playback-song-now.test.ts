import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeSpotify, TimedAudioElement } from "../lib/playback/fake-listening.js";
import type * as SpotifyApi from "../lib/spotify-api.js";
import { TRACKS, type WorkspaceSet, type WorkspaceTrack } from "../lib/workspace-data.js";
import { setSpotifyAccess, songNow, usePlayback } from "./playback.js";
import { useWorkspace } from "./workspace.js";

/**
 * `songNow`: where a song is by what plays it, with the audio elements and
 * Spotify stood in for by fakes that keep time.
 */

const world = vi.hoisted(() => ({ spotify: null as unknown as FakeSpotify }));

vi.mock("../lib/spotify-api.js", async (original) => ({
  ...(await original<typeof SpotifyApi>()),
  playOnSpotify: (trackId: string, positionMs: number) => world.spotify.play(trackId, positionMs),
  pauseSpotify: () => world.spotify.pause(),
  getSpotifyPlayer: () => world.spotify.look(),
}));

const track = (id: string, over: Partial<WorkspaceTrack>): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  title: `Title ${id}`,
  artist: "The Artist",
  bpm: null,
  durationSeconds: 100,
  isDemo: false,
  ...over,
});
const FILE = track("f", { source: "local" });
const STREAMED = track("s", { source: "streaming", streamingProvider: "spotify" });

function open(tracks: WorkspaceTrack[], inSeconds?: number): void {
  const set: WorkspaceSet = {
    id: `set-${tracks.map(({ id }) => id).join()}`,
    name: "Friday",
    targetBpm: null,
    targetKey: null,
    items: tracks.map(({ id }) => ({
      id: `item-${id}`,
      trackId: id,
      notes: null,
      ...(inSeconds === undefined ? {} : { inSeconds }),
    })),
  };
  useWorkspace.setState({
    source: "live",
    setId: set.id,
    set,
    tracks,
    transitions: [],
    announce: vi.fn(),
    announceFailure: vi.fn(),
  });
}

const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);
const playing = (id: string) => TimedAudioElement.made.find((audio) => audio.src.includes(`/${id}/`))!;

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance"],
  });
  vi.stubGlobal("Audio", TimedAudioElement);
  TimedAudioElement.lengths = new Map();
  TimedAudioElement.loadMs = 0;
  world.spotify = new FakeSpotify();
  setSpotifyAccess("ready");
});

afterEach(async () => {
  usePlayback.getState().stop();
  await vi.advanceTimersByTimeAsync(20_000);
  setSpotifyAccess("unconfigured");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("where a song is now", () => {
  it("is where its file is, and not where the transport's clock is", async () => {
    open([FILE], 10);
    usePlayback.getState().play();
    await pass(4);
    expect(songNow("f")).toBeCloseTo(14, 1);
    // A fifth of a second out, which Play lets be.
    playing("f").currentTime -= 0.2;
    const at = playing("f").currentTime;
    expect(songNow("f")).toBeCloseTo(at, 3);
    await pass(0.5);
    expect(songNow("f")! - usePlayback.getState().positionSeconds).toBeLessThan(10);
  });

  it("is nowhere while nothing plays, or for a song that is not on", async () => {
    open([FILE, STREAMED]);
    expect(songNow("f")).toBeNull();
    usePlayback.getState().play();
    await pass(2);
    expect(songNow("s")).toBeNull();
    usePlayback.getState().pause();
    expect(songNow("f")).toBeNull();
  });

  it("is where Spotify said it was, carried on, with nothing more asked of it", async () => {
    open([STREAMED]);
    world.spotify.landsMs = 290;
    usePlayback.getState().play();
    await pass(1);
    // It has been told to play and not been asked yet.
    expect(songNow("s")).toBeNull();
    await pass(3);
    const heard = (await answered()).progressMs! / 1000;
    expect(Math.abs(songNow("s")! - heard)).toBeLessThan(0.2);
    // Behind the set's clock by what the command took to land.
    expect(usePlayback.getState().positionSeconds - songNow("s")!).toBeGreaterThan(0.1);
    expect(world.spotify.commands).toEqual(["play s 0"]);
    usePlayback.getState().pause();
    expect(songNow("s")).toBeNull();
  });
});

/** What Spotify would say just now, by the test's own question. */
async function answered() {
  const asked = world.spotify.look();
  await pass(0.3);
  return asked;
}
