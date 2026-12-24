import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeAudioContext, FakeAudioElement } from "../lib/playback/fake-audio-context.js";
import type { PlaybackEffect } from "../lib/playback/effects.js";
import { TRACKS, type WorkspaceSet, type WorkspaceTrack } from "../lib/workspace-data.js";

/**
 * Effects against the workspace store: from `setSetEffects` to the nodes, and
 * from the playhead to `soundingNow`.
 *
 * In a file of its own because a browser either has Web Audio or does not,
 * and the store finds out once. Each test loads the modules afresh.
 */

const announce = vi.fn();
const announceFailure = vi.fn();
let contexts: FakeAudioContext[] = [];

const track = (id: string): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  title: `Title ${id}`,
  bpm: 120,
  durationSeconds: 100,
  source: "local",
  isDemo: false,
});

const SET: WorkspaceSet = {
  id: "s1",
  name: "Friday",
  targetBpm: null,
  targetKey: null,
  items: ["a", "b"].map((trackId, index) => ({ id: `item-${index}`, trackId, notes: null })),
};

const ECHO: PlaybackEffect = {
  id: "echo",
  setItemId: "item-0",
  kind: "echo",
  startSeconds: 2,
  durationSeconds: 3,
  params: { beats: 0.5, feedback: 0.4, mix: 0.6 },
};
const LEVEL: PlaybackEffect = {
  id: "level",
  setItemId: "item-0",
  kind: "gain",
  startSeconds: 0,
  durationSeconds: 90,
  params: { from: 0.5, to: 0.5 },
};

async function load() {
  vi.resetModules();
  const { useWorkspace } = await import("./workspace.js");
  const playback = await import("./playback.js");
  useWorkspace.setState({
    source: "live",
    setId: SET.id,
    set: SET,
    tracks: [track("a"), track("b")],
    transitions: [],
    announce,
    announceFailure,
  });
  return { ...playback, useWorkspace, state: () => playback.usePlayback.getState() };
}

function withWebAudio(): void {
  vi.stubGlobal(
    "AudioContext",
    class extends FakeAudioContext {
      constructor() {
        super();
        contexts.push(this);
      }
    },
  );
}

/** The nodes of a kind that the first deck's sound passes through. */
function onDeck(kind: "delay" | "gain") {
  const [context] = contexts;
  const source = context!.nodes.find((node) => node.kind === "source")!;
  return context!.reached(source, kind);
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance"],
  });
  vi.stubGlobal("Audio", FakeAudioElement);
  vi.stubGlobal("location", { href: "http://localhost:3000/", origin: "http://localhost:3000" });
  FakeAudioElement.made.length = 0;
  contexts = [];
  announce.mockClear();
  announceFailure.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("effects, wired to the workspace", () => {
  it("makes no context until Play is pressed, and one for both decks", async () => {
    withWebAudio();
    const { state } = await load();
    expect(contexts).toHaveLength(0);

    state().play();
    expect(contexts).toHaveLength(1);
    expect(contexts[0]!.state).toBe("running");
    expect(contexts[0]!.nodes.filter((node) => node.kind === "source")).toHaveLength(2);
    state().stop();
  });

  it("makes no context for a set that only Spotify plays", async () => {
    withWebAudio();
    const { state, setSpotifyAccess, useWorkspace } = await load();
    useWorkspace.setState({
      tracks: [track("a"), track("b")].map((each) => ({
        ...each,
        source: "streaming",
        streamingProvider: "spotify",
      })),
    });
    setSpotifyAccess("ready");
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => undefined)));
    state().play();
    expect(state().status).toBe("playing");
    expect(contexts).toHaveLength(0);
    state().stop();
  });

  it("hears an effect added while playing, without losing its place", async () => {
    withWebAudio();
    const { state, setSetEffects } = await load();
    state().play();
    vi.advanceTimersByTime(3000);
    expect(onDeck("delay")).toHaveLength(0);
    const { currentTime } = FakeAudioElement.made[0]!;

    setSetEffects([ECHO]);

    expect(onDeck("delay")[0]!.delayTime.value).toBe(0.25);
    expect(state().status).toBe("playing");
    expect(state().positionSeconds).toBeCloseTo(3, 1);
    expect(FakeAudioElement.made[0]!.currentTime).toBe(currentTime);

    setSetEffects([{ ...ECHO, params: { beats: 1, feedback: 0.4, mix: 0.6 } } as PlaybackEffect]);
    expect(onDeck("delay")[0]!.delayTime.target).toBe(0.5);
    state().stop();
  });

  it("says which effects are sounding, as the playhead passes them", async () => {
    withWebAudio();
    const { state, setSetEffects } = await load();
    setSetEffects([ECHO, LEVEL]);
    expect(state().soundingNow.effectIds).toEqual([]);

    state().play();
    expect(state().soundingNow).toEqual({
      effectIds: ["level"],
      transitionId: null,
      names: ["Level"],
    });
    vi.advanceTimersByTime(2500);
    expect(state().soundingNow.effectIds).toEqual(["echo", "level"]);

    // The same object from tick to tick, so nothing that reads it re-renders.
    const before = state().soundingNow;
    vi.advanceTimersByTime(500);
    expect(state().soundingNow).toBe(before);

    state().pause();
    expect(state().soundingNow).toBe(before);
    state().play();
    vi.advanceTimersByTime(2500);
    expect(state().soundingNow.effectIds).toEqual(["level"]);
    state().stop();
    expect(state().soundingNow).toEqual({ effectIds: [], transitionId: null, names: [] });
  });

  it("holds the context still through a pause, and lets it go after a stop", async () => {
    withWebAudio();
    const { state } = await load();
    state().play();
    state().pause();
    expect(contexts[0]!.state).toBe("suspended");
    state().play();
    expect(contexts[0]!.state).toBe("running");
    state().stop();
    vi.advanceTimersByTime(1000);
    expect(contexts[0]!.state).toBe("suspended");
  });
});

describe("a browser without Web Audio", () => {
  const SAID =
    "This browser cannot play filters, echoes, reverbs or EQ, so the set plays without them.";
  const timesSaid = () => announce.mock.calls.filter(([message]) => message === SAID).length;

  it("plays the set, and says once that its effects cannot be heard", async () => {
    const { state, setSetEffects } = await load();
    setSetEffects([ECHO, LEVEL]);
    state().play();
    expect(timesSaid()).toBe(1);
    expect(FakeAudioElement.made[0]!.paused).toBe(false);
    // The one thing a plain element can do.
    expect(FakeAudioElement.made[0]!.volume).toBe(0.5);

    vi.advanceTimersByTime(3000);
    // Nothing claims to sound that does not.
    expect(state().soundingNow.names).toEqual(["Level"]);
    state().stop();
    state().play();
    expect(timesSaid()).toBe(1);
    state().stop();
  });

  it("says nothing over a set that loses nothing by it", async () => {
    const { state, setSetEffects } = await load();
    state().play();
    vi.advanceTimersByTime(1000);
    expect(timesSaid()).toBe(0);
    // Until there is something to lose, even half way through.
    setSetEffects([ECHO]);
    expect(timesSaid()).toBe(1);
    state().stop();
  });

  it("carries on from the same place when the context will not start", async () => {
    withWebAudio();
    const { state, setSetEffects } = await load();
    setSetEffects([ECHO]);
    vi.stubGlobal(
      "AudioContext",
      class extends FakeAudioContext {
        constructor() {
          super();
          contexts.push(this);
          this.onResume = () => new Promise(() => undefined);
        }
      },
    );
    state().play();
    await vi.advanceTimersByTimeAsync(6000);

    expect(contexts[0]!.state).toBe("closed");
    expect(timesSaid()).toBe(1);
    expect(state().status).toBe("playing");
    // A new element, not routed anywhere, playing from where the set is.
    const playing = FakeAudioElement.made.filter((audio) => !audio.paused);
    expect(playing).toHaveLength(1);
    expect(FakeAudioElement.made.indexOf(playing[0]!)).toBeGreaterThanOrEqual(2);
    expect(playing[0]!.currentTime).toBeGreaterThan(4.9);
    state().stop();
  });

  it("is what an API on another origin is played through", async () => {
    withWebAudio();
    vi.stubEnv("VITE_API_URL", "https://api.example.test");
    const { state } = await load();
    state().play();
    expect(contexts).toHaveLength(0);
    expect(FakeAudioElement.made[0]!.paused).toBe(false);
    state().stop();
  });
});
