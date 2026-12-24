import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeAudioElement } from "../lib/playback/fake-audio-context.js";
import {
  TRACKS,
  type WorkspaceSet,
  type WorkspaceTrack,
  type WorkspaceTransition,
} from "../lib/workspace-data.js";
import { setSetEffects, toggleAudition, trackAudioUrl, usePlayback } from "./playback.js";
import { useWorkspace } from "./workspace.js";

/**
 * Hearing one mix, against the workspace store.
 *
 * What a mix is and what the transport does with it are tested in
 * `lib/playback`. Held here is what only exists once they meet the workspace:
 * an edit made while listening is heard, and a transition is still the same
 * one after the server has renamed it.
 */

const announce = vi.fn();
const announceFailure = vi.fn();

const track = (id: string, over: Partial<WorkspaceTrack> = {}): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  title: `Title ${id}`,
  bpm: 120,
  durationSeconds: 100,
  source: "local",
  isDemo: false,
  ...over,
});

const transition = (
  id: string,
  from: string,
  to: string,
  over: Partial<WorkspaceTransition> = {},
): WorkspaceTransition =>
  ({
    id,
    sourceTrackId: from,
    targetTrackId: to,
    technique: "blend",
    bars: 5,
    ...over,
  }) as WorkspaceTransition;

const setOf = (id: string, ...trackIds: string[]): WorkspaceSet => ({
  id,
  name: "Friday",
  targetBpm: null,
  targetKey: null,
  items: trackIds.map((trackId, index) => ({ id: `${id}-item-${index}`, trackId, notes: null })),
});

const state = () => usePlayback.getState();
const pass = (seconds: number) => vi.advanceTimersByTime(seconds * 1000);
const holding = (trackId: string) =>
  FakeAudioElement.made.find((audio) => audio.src === trackAudioUrl(trackId));

/** Edits a transition as the inspector does, without a server to send it to. */
function edit(id: string, change: Partial<WorkspaceTransition>): void {
  useWorkspace.setState(({ transitions }) => ({
    transitions: transitions.map((tx) => (tx.id === id ? { ...tx, ...change } : tx)),
  }));
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance"],
  });
  vi.stubGlobal("Audio", FakeAudioElement);
  announce.mockClear();
  announceFailure.mockClear();
  // Three songs of 100 s; the first two are mixed over ten, 90 to 100.
  useWorkspace.setState({
    source: "live",
    setId: "s1",
    set: setOf("s1", "a", "b", "c"),
    tracks: [track("a"), track("b"), track("c"), track("d", { source: "missing" })],
    transitions: [transition("ab", "a", "b"), transition("ca", "c", "a")],
    announce,
    announceFailure,
  });
});

afterEach(() => {
  state().stop();
  state().stop();
  state().setLooping(false);
  setSetEffects([]);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("hearing one mix, wired to the workspace", () => {
  it("plays the window of the set and gives the set its place back", () => {
    state().play();
    state().seek(150);
    state().pause();
    state().hearMix("ab");

    expect(state().audition).toMatchObject({ transitionId: "ab", startSeconds: 82, endSeconds: 108 });
    expect(holding("a")).toMatchObject({ currentTime: 82, paused: false });

    pass(26.1);
    expect(state()).toMatchObject({ status: "paused", positionSeconds: 150, audition: null });
  });

  it("plays two songs that are not neighbours in the set, leaving its plan alone", () => {
    const { plan } = state();
    state().hearMix("ca");

    expect(state().audition).toMatchObject({ transitionId: "ca", inSet: false, startSeconds: 82 });
    expect(holding("c")).toMatchObject({ currentTime: 82, paused: false });
    expect(state().plan).toBe(plan);
    expect(state().positionSeconds).toBe(0);
  });

  it("follows an edit to the mix, heard on the next time round", () => {
    state().setLooping(true);
    state().hearMix("ab");
    pass(2);
    // Ten bars are twenty seconds: the second song now comes in at 80.
    edit("ab", { bars: 10 });

    expect(state().audition).toMatchObject({ startSeconds: 72, endSeconds: 108 });
    expect(state().audition!.positionSeconds).toBeCloseTo(84, 1);

    pass(24.05);
    expect(state().audition!.positionSeconds).toBeCloseTo(72, 0);
    pass(8.5);
    expect(holding("b")?.paused).toBe(false);
  });

  it("names a technique chosen while listening, as the set does", () => {
    state().hearMix("ab");
    pass(8.1);
    expect(state().soundingNow.names).toEqual([]);
    edit("ab", { technique: "backspin" });
    // Half a second before the middle: the record is let go of at 94.
    pass(4.4);
    expect(state().soundingNow).toMatchObject({ transitionId: "ab", names: ["Backspin"] });
  });

  it("moves into the set's clock when the pair is put in the set", () => {
    state().hearMix("ca");
    pass(3);
    useWorkspace.setState({ set: setOf("s1", "b", "c", "a") });

    expect(state().audition).toMatchObject({ inSet: true, startSeconds: 182 });
    // Three seconds in, as it was.
    expect(state().positionSeconds).toBeCloseTo(185, 1);
  });

  it("stays with a transition the server has given its own id", () => {
    state().hearMix("ab");
    pass(2);
    useWorkspace.setState({
      transitions: [transition("0192-from-the-server", "a", "b"), transition("ca", "c", "a")],
    });
    expect(state().audition?.transitionId).toBe("0192-from-the-server");
    expect(state().status).toBe("playing");
  });

  it("ends when the transition is deleted", () => {
    state().hearMix("ab");
    useWorkspace.setState({ transitions: [] });
    expect(state()).toMatchObject({ status: "stopped", audition: null });
    expect(announce).toHaveBeenLastCalledWith("The mix into Title b is gone.");
  });

  it("ends when another set is opened", () => {
    state().hearMix("ca");
    useWorkspace.setState({ setId: "s2", set: setOf("s2", "a") });
    expect(state()).toMatchObject({ status: "stopped", audition: null });
  });

  it("refuses one it cannot play, and goes on with the one it is playing", () => {
    useWorkspace.setState(({ transitions, tracks }) => ({
      tracks: [...tracks, track("e", { source: "missing" })],
      transitions: [...transitions, transition("de", "d", "e")],
    }));
    state().hearMix("ab");
    state().hearMix("de");

    expect(announceFailure).toHaveBeenCalledWith(
      "Cannot play the mix into Title e. Neither song can be played. Title d: its file is missing. Title e: its file is missing.",
    );
    // An edit that follows is still about the mix that is on.
    edit("ab", { bars: 10 });
    expect(state().audition).toMatchObject({ transitionId: "ab", startSeconds: 72 });
  });

  it("starts and stops from one control", () => {
    toggleAudition("ab");
    expect(state().audition?.transitionId).toBe("ab");
    // Another mix's control changes to it.
    toggleAudition("ca");
    expect(state().audition?.transitionId).toBe("ca");
    toggleAudition("ca");
    expect(state()).toMatchObject({ status: "stopped", audition: null });
  });
});
