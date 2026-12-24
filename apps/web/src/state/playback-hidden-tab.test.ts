import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { FakeSpotify, TimedAudioElement } from "../lib/playback/fake-listening.js";
import type * as SpotifyApi from "../lib/spotify-api.js";
import { TRACKS } from "../lib/workspace-data.js";
import { setSpotifyAccess, usePlayback } from "./playback.js";
import { useWorkspace } from "./workspace.js";

/**
 * A set on Spotify in a tab nobody is looking at.
 *
 * The page's timers run once a minute here, as Chromium has them after five
 * minutes hidden without a sound, and a worker's run as asked. In a file of its
 * own, because the page has one worker and makes it at the first Play.
 */

const world = vi.hoisted(() => ({ spotify: null as unknown as FakeSpotify }));

vi.mock("../lib/spotify-api.js", async (original) => ({
  ...(await original<typeof SpotifyApi>()),
  playOnSpotify: (trackId: string, positionMs: number) => world.spotify.play(trackId, positionMs),
  pauseSpotify: () => world.spotify.pause(),
  getSpotifyPlayer: () => world.spotify.look(),
}));

const A_MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance"],
  });
  const every = globalThis.setInterval;
  class FakeWorker {
    onmessage: (() => void) | null = null;
    private timer: ReturnType<typeof setInterval> | undefined;
    postMessage(everyMs: number | null): void {
      clearInterval(this.timer);
      if (everyMs !== null) this.timer = every(() => this.onmessage?.(), everyMs);
    }
  }
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("setInterval", (run: () => void, ms: number) => every(run, Math.max(ms, A_MINUTE)));
  vi.stubGlobal("Audio", TimedAudioElement);
  world.spotify = new FakeSpotify();
  setSpotifyAccess("ready");
});

afterEach(() => {
  usePlayback.getState().stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("changes song and stops on time in a hidden tab", async () => {
  const tracks = ["s", "t"].map((id) => ({
    ...TRACKS[0]!,
    id,
    title: id,
    durationSeconds: 100,
    source: "streaming" as const,
    streamingProvider: "spotify",
    isDemo: false,
  }));
  useWorkspace.setState({
    source: "live",
    setId: "hidden",
    set: {
      id: "hidden",
      name: "Friday",
      targetBpm: null,
      targetKey: null,
      items: [
        // Out at 25 of a hundred seconds, so nothing but a command stops it.
        { id: "one", trackId: "s", notes: null, outSeconds: 25 },
        { id: "two", trackId: "t", notes: null, outSeconds: 30 },
      ],
    },
    tracks,
    transitions: [],
    announce: vi.fn(),
    announceFailure: vi.fn(),
  });

  usePlayback.getState().play();
  await vi.advanceTimersByTimeAsync(24_000);
  expect(world.spotify.heard).toBe("sp-s");
  await vi.advanceTimersByTimeAsync(1_500);
  expect(world.spotify.heard).toBe("sp-t");
  await vi.advanceTimersByTimeAsync(30_000);
  expect(world.spotify.heard).toBeNull();
  expect(usePlayback.getState().status).toBe("stopped");
});
