import { beforeEach, describe, expect, it } from "vitest";

import type { PlaybackEffect } from "./playback/effects.js";
import { FakeAudioContext, type FakeNode } from "./playback/fake-audio-context.js";
import { buildPlan, type PlaybackPlan } from "./playback/plan.js";
import { SpotifyEffects } from "./spotify-effects.js";
import type { TabPlace } from "./spotify-tab-player.js";
import { TRACKS, type WorkspaceSet, type WorkspaceTrack } from "./workspace-data.js";

/** Three songs of 100 s, one after the other: Spotify, Spotify, a file. */
const TRACK = { ...TRACKS[0]!, bpm: 120, durationSeconds: 100, isDemo: false };
const onSpotify = (id: string): WorkspaceTrack => ({
  ...TRACK,
  id,
  source: "streaming",
  streamingProvider: "spotify",
});
const tracks = [onSpotify("a"), onSpotify("b"), { ...TRACK, id: "f", source: "local" as const }];
const set: WorkspaceSet = {
  id: "set",
  name: "Friday",
  targetBpm: null,
  targetKey: null,
  items: tracks.map(({ id }) => ({ id: `item-${id}`, trackId: id, notes: null })),
};

/** From open to 632 Hz at the middle and 20 kHz at the end, over the second twenty seconds. */
const SWEEP: PlaybackEffect = {
  id: "sweep",
  setItemId: "item-a",
  startSeconds: 20,
  durationSeconds: 20,
  kind: "filter",
  params: { mode: "highpass", from: 0, to: 1 },
};
const ECHO: PlaybackEffect = {
  id: "echo",
  setItemId: "item-a",
  startSeconds: 90,
  durationSeconds: 10,
  kind: "echo",
  params: { beats: 1, feedback: 0.6, mix: 0.5 },
};

let context: FakeAudioContext;
let source: FakeNode;
let effects: SpotifyEffects;
let nowMs: number;
let place: TabPlace | null;
let asked: number;

const planOf = (...laid: PlaybackEffect[]): PlaybackPlan =>
  buildPlan(set, tracks, [], new Map(), "ready", laid, true);
const highpass = () => context.reached(source, "biquad", "highpass")[0]!.frequency.target;
/** Echoes that the song is still sent through. */
const echoes = () => context.reached(source, "delay").length;

/** A step of the transport, with what the player has answered to it. */
async function at(plan: PlaybackPlan, seconds: number, playing = true): Promise<void> {
  effects.sync(plan, seconds, playing);
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  context = new FakeAudioContext();
  source = context.createMediaElementSource(null);
  nowMs = 0;
  place = null;
  asked = 0;
  effects = new SpotifyEffects({
    now: () => nowMs,
    place: async () => {
      asked += 1;
      return place;
    },
  });
  effects.attach({ context: context.asContext(), source: source as unknown as AudioNode });
});

describe("effects on the sound of the tab", () => {
  it("lets everything through until there is something to do", async () => {
    expect([...source.downstream()]).toContain(context.destination);
    await at(planOf(SWEEP), 5);
    expect(highpass()).toBeLessThanOrEqual(10);
    // The last fader before the speakers is up, or the tab would be silent.
    const last = context.nodes.filter((node) => node.outputs.has(context.destination));
    expect(last.map((node) => node.gain.target)).toEqual([1]);
  });

  it("is where the plan has it, by the set's clock while the player has not said", async () => {
    await at(planOf(SWEEP), 30);
    expect(highpass()).toBeCloseTo(632, 0);
  });

  it("goes by where the song is, and not by the set's clock, which runs ahead of it", async () => {
    place = { positionMs: 29_000, isPaused: false };
    await at(planOf(SWEEP), 30);
    nowMs = 1_000;
    await at(planOf(SWEEP), 31);
    // A second after it was at 29.
    expect(highpass()).toBeCloseTo(632, 0);
  });

  it("does not go by a place that is somewhere else altogether", async () => {
    // The song before, or this one from before the DJ went elsewhere in it.
    place = { positionMs: 80_000, isPaused: false };
    await at(planOf(SWEEP), 30);
    await at(planOf(SWEEP), 30);
    expect(highpass()).toBeCloseTo(632, 0);
  });

  it("asks the player four times a second, and not at every step", async () => {
    for (; nowMs < 1_000; nowMs += 50) await at(planOf(SWEEP), nowMs / 1000);
    expect(asked).toBe(4);
  });

  it("goes on when the player cannot say", async () => {
    source = context.createMediaElementSource(null);
    effects = new SpotifyEffects({ now: () => nowMs, place: () => Promise.reject(new Error("no")) });
    effects.attach({ context: context.asContext(), source: source as unknown as AudioNode });
    await at(planOf(SWEEP), 25);
    nowMs = 5_000;
    await at(planOf(SWEEP), 30);
    expect(highpass()).toBeCloseTo(632, 0);
  });

  it("ends an echo with its song, so that it is never heard over the next one", async () => {
    const plan = planOf(ECHO);
    await at(plan, 95);
    expect(echoes()).toBe(1);
    nowMs = 5_050;
    await at(plan, 100.05);
    expect(echoes()).toBe(0);
  });

  it("leaves a song from a file alone, which has been through its own", async () => {
    const plan = planOf(SWEEP, { ...SWEEP, id: "on-file", setItemId: "item-f" });
    await at(plan, 30);
    nowMs = 200_000;
    await at(plan, 230);
    expect(highpass()).toBeLessThanOrEqual(10);
  });

  it("lets an echo go when the DJ goes somewhere else in the song", async () => {
    const plan = planOf(ECHO);
    await at(plan, 95);
    nowMs = 50;
    await at(plan, 10);
    expect(echoes()).toBe(0);
  });

  it("lets an echo go when a loop goes back, though Spotify has not yet", async () => {
    const plan = planOf(ECHO);
    place = { positionMs: 97_900, isPaused: false };
    await at(plan, 98);
    expect(echoes()).toBe(1);
    nowMs = 300;
    place = { positionMs: 98_200, isPaused: false };
    await at(plan, 80);
    expect(echoes()).toBe(0);
    nowMs = 600;
    place = { positionMs: 80_100, isPaused: false };
    await at(plan, 80.3);
    expect(echoes()).toBe(0);
  });

  it("goes back with Spotify in a loop so short that the two are never far apart", async () => {
    const plan = planOf(ECHO);
    place = { positionMs: 90_900, isPaused: false };
    await at(plan, 91);
    nowMs = 300;
    place = { positionMs: 91_200, isPaused: false };
    await at(plan, 89);
    // What is heard is still the old place.
    const [ringing] = context.reached(source, "delay");
    expect(ringing).toBeDefined();
    nowMs = 600;
    place = { positionMs: 89_100, isPaused: false };
    await at(plan, 89.3);
    nowMs = 650;
    await at(plan, 89.35);
    // Another is there already, two seconds before it is due. The old one is gone.
    expect(context.reached(source, "delay")).not.toContain(ringing);
  });

  it("stays as it is through a pause, and is gone after a stop", async () => {
    const plan = planOf(SWEEP);
    await at(plan, 30);
    await at(plan, 30, false);
    expect(highpass()).toBeCloseTo(632, 0);
    effects.reset();
    expect(highpass()).toBeLessThanOrEqual(10);
  });

  it("does nothing once the window is closed", async () => {
    effects.detach();
    const before = context.nodes.length;
    await at(planOf(SWEEP), 30);
    effects.reset();
    expect(context.nodes).toHaveLength(before);
    expect(asked).toBe(0);
  });
});
