import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TRACKS, type WorkspaceSet, type WorkspaceTrack } from "../lib/workspace-data.js";
import { toggleLoop, trackAudioUrl, usePlayback } from "./playback.js";
import { useWorkspace } from "./workspace.js";

/**
 * Play against the workspace store, with the browser's parts stood in.
 *
 * The rules are tested in `lib/playback`. What is held here is the wiring
 * that only exists once they meet the workspace: the open set becomes the
 * plan, another set ends the run, and a file that will not play is asked
 * about, skipped, and tried again on the next Play.
 */

/**
 * As much of an `<audio>` element as a deck touches.
 *
 * `made` is never emptied: the engine makes its two decks once, the first
 * time anything plays, and keeps them for the life of the module.
 */
class FakeAudio {
  static readonly made: FakeAudio[] = [];
  src = "";
  preload = "";
  currentTime = 0;
  volume = 1;
  paused = true;
  readyState = 4;
  seeking = false;
  ended = false;
  private readonly listeners = new Map<string, Array<() => void>>();

  constructor() {
    FakeAudio.made.push(this);
  }
  addEventListener(type: string, listener: () => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
  load(): void {}
  play(): Promise<void> {
    this.paused = false;
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
  removeAttribute(name: string): void {
    if (name === "src") this.src = "";
  }
}

function holding(trackId: string): FakeAudio | undefined {
  return FakeAudio.made.find((audio) => audio.src === trackAudioUrl(trackId));
}

function track(id: string, source: WorkspaceTrack["source"] = "local"): WorkspaceTrack {
  return {
    ...TRACKS[0]!,
    id,
    title: `Title ${id}`,
    durationSeconds: 100,
    source,
    isDemo: false,
  };
}

function setOf(id: string, name: string, ...trackIds: string[]): WorkspaceSet {
  return {
    id,
    name,
    targetBpm: null,
    targetKey: null,
    items: trackIds.map((trackId, index) => ({ id: `${id}-item-${index}`, trackId, notes: null })),
  };
}

const announce = vi.fn();
const announceFailure = vi.fn();

function open(set: WorkspaceSet, tracks: WorkspaceTrack[]): void {
  useWorkspace.setState({
    source: "live",
    setId: set.id,
    set,
    tracks,
    transitions: [],
    announce,
    announceFailure,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
  vi.stubGlobal("Audio", FakeAudio);
  announce.mockClear();
  announceFailure.mockClear();
  open(setOf("s1", "Friday", "a", "b"), [track("a"), track("b")]);
});

afterEach(() => {
  usePlayback.getState().stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("playback, wired to the workspace", () => {
  it("serves audio from the track's own route", () => {
    expect(trackAudioUrl("01a2")).toBe("/v1/tracks/01a2/audio");
  });

  it("plans the open set", () => {
    const { plan, status } = usePlayback.getState();
    expect(status).toBe("stopped");
    expect(plan.entries.map((entry) => entry.trackId)).toEqual(["a", "b"]);
    expect(plan.totalSeconds).toBe(200);
  });

  it("plays the first track through an audio element", () => {
    usePlayback.getState().toggle();

    expect(usePlayback.getState().status).toBe("playing");
    expect(holding("a")?.paused).toBe(false);
    expect(announce).toHaveBeenCalledWith("Playing Friday.");
  });

  it("moves with the clock while playing, and not while paused", () => {
    usePlayback.getState().play();
    vi.advanceTimersByTime(2000);
    expect(usePlayback.getState().positionSeconds).toBeCloseTo(2, 1);

    usePlayback.getState().pause();
    expect(holding("a")?.paused).toBe(true);
    vi.advanceTimersByTime(5000);
    expect(usePlayback.getState().positionSeconds).toBeCloseTo(2, 1);
  });

  it("follows an edit to the set without losing its place", () => {
    usePlayback.getState().play();
    vi.advanceTimersByTime(1000);

    useWorkspace.setState({
      set: setOf("s1", "Friday", "a", "b", "a"),
    });

    const { plan, status, positionSeconds } = usePlayback.getState();
    expect(plan.entries).toHaveLength(3);
    expect(status).toBe("playing");
    expect(positionSeconds).toBeCloseTo(1, 1);
  });

  it("ends the run when another set is opened", () => {
    usePlayback.getState().play();
    vi.advanceTimersByTime(1000);

    open(setOf("s2", "Saturday", "b"), [track("a"), track("b")]);

    const { status, positionSeconds, plan } = usePlayback.getState();
    expect(status).toBe("stopped");
    expect(positionSeconds).toBe(0);
    expect(plan.entries.map((entry) => entry.trackId)).toEqual(["b"]);
    expect(FakeAudio.made.every((audio) => audio.src === "")).toBe(true);
  });

  it("keeps a cursor for each set, and starts a set opened fresh at zero", () => {
    const friday = setOf("s4", "Friday", "a", "b");
    const saturday = setOf("s5", "Saturday", "b", "a");
    const tracks = [track("a"), track("b")];
    open(friday, tracks);
    usePlayback.getState().seek(120);

    open(saturday, tracks);
    expect(usePlayback.getState()).toMatchObject({ cursorSeconds: 0, positionSeconds: 0 });
    usePlayback.getState().seek(30);

    open(friday, tracks);
    expect(usePlayback.getState()).toMatchObject({ cursorSeconds: 120, positionSeconds: 120 });
    open(saturday, tracks);
    expect(usePlayback.getState().cursorSeconds).toBe(30);
  });

  it("leaves a set that was playing with its cursor where Play started", () => {
    const friday = setOf("s6", "Friday", "a", "b");
    const tracks = [track("a"), track("b")];
    open(friday, tracks);
    usePlayback.getState().seek(50);
    usePlayback.getState().play();
    vi.advanceTimersByTime(3000);

    open(setOf("s7", "Saturday", "b"), tracks);
    open(friday, tracks);
    expect(usePlayback.getState()).toMatchObject({ status: "stopped", cursorSeconds: 50 });
  });

  it("keeps a loop for each set, and off where it was left off", () => {
    const friday = setOf("s8", "Friday", "a", "b");
    const saturday = setOf("s9", "Saturday", "b", "a");
    const tracks = [track("a"), track("b")];
    open(friday, tracks);
    expect(usePlayback.getState().setLoop({ startSeconds: 120, endSeconds: 140 })).toBeNull();

    open(saturday, tracks);
    expect(usePlayback.getState().loop).toBeNull();
    usePlayback.getState().setLoop({ startSeconds: 10, endSeconds: 20 });
    toggleLoop();

    open(friday, tracks);
    expect(usePlayback.getState().loop).toMatchObject({ startSeconds: 120, isOn: true });
    open(saturday, tracks);
    expect(usePlayback.getState().loop).toMatchObject({ startSeconds: 10, isOn: false });
  });

  it("says what turning a loop on and off comes to", () => {
    open(setOf("s10", "Friday", "a", "b"), [track("a"), track("b")]);
    toggleLoop();
    expect(announce).toHaveBeenLastCalledWith(expect.stringMatching(/^There is no loop yet\./));

    usePlayback.getState().setLoop({ startSeconds: 80, endSeconds: 96 });
    toggleLoop();
    expect(announce).toHaveBeenLastCalledWith("Loop off.");
    toggleLoop();
    expect(announce).toHaveBeenLastCalledWith("Loop on, 1:20 to 1:36.");
    expect(announceFailure).not.toHaveBeenCalled();
  });

  it("will not start a set with nothing to play, and says why", () => {
    open(setOf("s3", "Streams", "a"), [track("a", "streaming")]);

    usePlayback.getState().toggle();

    expect(usePlayback.getState().status).toBe("stopped");
    expect(announceFailure).toHaveBeenCalledWith(
      "Cannot play Streams: none of this set's tracks has a local file to play.",
    );
    expect(FakeAudio.made.every((audio) => audio.src === "")).toBe(true);
  });

  describe("a file that will not play", () => {
    function serverSays(status: number, message?: string) {
      const fetchMock = vi.fn(async () =>
        new Response(message === undefined ? null : JSON.stringify({ message }), { status }),
      );
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    }

    it("is skipped, with the server's reason", async () => {
      const fetchMock = serverSays(404, "This track's audio file is not on this computer right now");
      usePlayback.getState().play();

      holding("a")!.emit("error");
      await vi.advanceTimersByTimeAsync(0);

      const { plan, status, positionSeconds } = usePlayback.getState();
      expect(fetchMock).toHaveBeenCalledWith(
        trackAudioUrl("a"),
        expect.objectContaining({ headers: { Range: "bytes=0-0" } }),
      );
      expect(plan.entries[0]!.silentBecause).toBe("its file is not on this computer right now");
      // On to the next track rather than sitting in silence.
      expect(status).toBe("playing");
      expect(positionSeconds).toBeGreaterThanOrEqual(100);
      expect(holding("b")?.paused).toBe(false);
      expect(announceFailure).toHaveBeenCalledWith(
        "Cannot play Title a: its file is not on this computer right now.",
      );
    });

    it("blames the browser when the server sends the file fine", async () => {
      serverSays(206);
      usePlayback.getState().play();

      holding("a")!.emit("error");
      await vi.advanceTimersByTimeAsync(0);

      expect(usePlayback.getState().plan.entries[0]!.silentBecause).toBe(
        "this browser cannot play its file format",
      );
    });

    it("stops when it was the only thing to play", async () => {
      serverSays(404, "This track's audio file is not on this computer right now");
      open(setOf("s4", "Solo", "a"), [track("a")]);
      usePlayback.getState().play();

      holding("a")!.emit("error");
      await vi.advanceTimersByTimeAsync(0);

      expect(usePlayback.getState().status).toBe("stopped");
    });

    it("is tried again the next time Play is pressed", async () => {
      serverSays(404, "This track's audio file is not on this computer right now");
      usePlayback.getState().play();
      holding("a")!.emit("error");
      await vi.advanceTimersByTimeAsync(0);
      usePlayback.getState().stop();
      expect(usePlayback.getState().plan.entries[0]!.silentBecause).not.toBeNull();

      // The drive is back.
      usePlayback.getState().play();

      const { plan, positionSeconds } = usePlayback.getState();
      expect(plan.entries[0]!.silentBecause).toBeNull();
      expect(positionSeconds).toBe(0);
      expect(holding("a")?.paused).toBe(false);
    });
  });
});
