import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeAudioElement } from "../lib/playback/fake-audio-context.js";
import type { SetEffect } from "../lib/set-effects-api.js";
import {
  TRACKS,
  type WorkspaceSetItem,
  type WorkspaceTrack,
  type WorkspaceTransition,
} from "../lib/workspace-data.js";
import { playFromSelected } from "./play-from.js";
import { usePlayback } from "./playback.js";
import { useSetEffects } from "./set-effects.js";
import { useWorkspace } from "./workspace.js";

/**
 * Playing from what is selected, against the stores that know what that is.
 *
 * Three songs of 100 s at 120 BPM. The first two are mixed over ten seconds,
 * so they come in at 0:00, 1:30 and 3:10, and the first is on twice.
 */

const announce = vi.fn();

const track = (id: string): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  title: `Title ${id}`,
  bpm: 120,
  durationSeconds: 100,
  source: "local",
  isDemo: false,
});

const item = (id: string, trackId: string, over: Partial<WorkspaceSetItem> = {}) =>
  ({ id, trackId, notes: null, ...over }) as WorkspaceSetItem;

const transition = (id: string, from: string, to: string) =>
  ({
    id,
    sourceTrackId: from,
    targetTrackId: to,
    technique: "blend",
    bars: 5,
  }) as WorkspaceTransition;

const effect = (setItemId: string, startSeconds: number, durationSeconds: number) =>
  ({
    id: "fx",
    setId: "s1",
    setItemId,
    kind: "filter",
    startSeconds,
    durationSeconds,
    params: { mode: "highpass", from: 0, to: 0.7 },
  }) as unknown as SetEffect;

const items = [item("one", "a"), item("two", "b"), item("three", "a")];

function select(
  selection: Partial<
    Record<"selectedTrackId" | "selectedItemId" | "selectedTransitionId", string | null>
  >,
): void {
  useWorkspace.setState({
    selectedTrackId: null,
    selectedItemId: null,
    selectedTransitionId: null,
    ...selection,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
  vi.stubGlobal("Audio", FakeAudioElement);
  announce.mockClear();
  useWorkspace.setState({
    source: "live",
    setId: "s1",
    set: { id: "s1", name: "Friday", targetBpm: null, targetKey: null, items },
    tracks: [track("a"), track("b"), track("c")],
    transitions: [transition("ab", "a", "b"), transition("ca", "c", "a")],
    announce,
  });
  select({});
});

afterEach(() => {
  useSetEffects.setState({ effects: [], selectedEffectId: null });
  usePlayback.getState().stop();
  usePlayback.getState().stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const playing = () => {
  const { status, positionSeconds, audition } = usePlayback.getState();
  return { status, positionSeconds, mix: audition?.transitionId ?? null };
};

describe("playing from what is selected", () => {
  it("plays from where the selected song comes in, the copy of it that was picked", () => {
    select({ selectedTrackId: "a", selectedItemId: "three" });
    playFromSelected();
    expect(playing()).toEqual({ status: "playing", positionSeconds: 190, mix: null });
  });

  it("plays from the first place of a song that was picked and not a place in the set", () => {
    select({ selectedTrackId: "b" });
    playFromSelected();
    expect(playing()).toEqual({ status: "playing", positionSeconds: 90, mix: null });
  });

  it("plays on through the selected mix, from four bars before it", () => {
    select({ selectedTransitionId: "ab" });
    playFromSelected();
    expect(playing()).toEqual({ status: "playing", positionSeconds: 82, mix: null });
  });

  it("plays a mix the set does not have on its own", () => {
    select({ selectedTransitionId: "ca" });
    playFromSelected();
    expect(playing()).toMatchObject({ status: "playing", mix: "ca" });
  });

  it("plays from the start of the selected effect, whatever else is selected", () => {
    useSetEffects.setState({ effects: [effect("two", 40, 8)], selectedEffectId: "fx" });
    playFromSelected();
    // Forty seconds into the second song, which comes in at 1:30.
    expect(playing()).toEqual({ status: "playing", positionSeconds: 130, mix: null });
  });

  it("plays from where a trimmed song lets the effect start", () => {
    useWorkspace.setState(({ set }) => ({
      set: { ...set, items: [item("one", "a", { inSeconds: 20 }), ...items.slice(1)] },
    }));
    useSetEffects.setState({ effects: [effect("one", 10, 30)], selectedEffectId: "fx" });
    playFromSelected();
    expect(playing()).toEqual({ status: "playing", positionSeconds: 0, mix: null });
  });

  it("says why an effect that is trimmed away has nowhere to play from", () => {
    useWorkspace.setState(({ set }) => ({
      set: { ...set, items: [item("one", "a", { inSeconds: 50 }), ...items.slice(1)] },
    }));
    useSetEffects.setState({ effects: [effect("one", 10, 8)], selectedEffectId: "fx" });
    playFromSelected();
    expect(playing().status).toBe("stopped");
    expect(announce).toHaveBeenCalledWith(expect.stringMatching(/^Filter: Not played: /));
  });

  it("goes there when the set is already playing", () => {
    usePlayback.getState().play();
    vi.advanceTimersByTime(5000);
    select({ selectedTrackId: "b" });
    playFromSelected();
    expect(playing()).toEqual({ status: "playing", positionSeconds: 90, mix: null });
  });

  it("says what to do when nothing is selected, and when the song is not in the set", () => {
    playFromSelected();
    expect(announce).toHaveBeenLastCalledWith("Select a song, a mix or an effect to play from.");
    select({ selectedTrackId: "c" });
    playFromSelected();
    expect(announce).toHaveBeenLastCalledWith(
      "Title c is not in the set, so there is nowhere to play it from.",
    );
    expect(playing().status).toBe("stopped");
  });
});
