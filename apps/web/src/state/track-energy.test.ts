import { beforeEach, describe, expect, it, vi } from "vitest";

import * as apiModule from "../lib/api.js";
import { ACTIVE_SET, NODES, TRACKS, TRANSITIONS } from "../lib/workspace-data.js";
import { useWorkspace } from "./workspace.js";

/*
 * Only the request is replaced. `ApiError` stays real: the store's failure
 * message is built from what the request threw.
 */
vi.mock("../lib/api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof apiModule>()),
  updateTrackEnergy: vi.fn(),
}));

/**
 * Rating a track's energy, asserted at the store.
 *
 * The rating is the one write here that is optimistic and can be made faster
 * than the server answers — an arrow key steps it — so the cases that matter
 * are the ones no rendered surface shows: which value the server is left
 * holding after a burst, and what the screen says after a refusal.
 */

const request = vi.mocked(apiModule.updateTrackEnergy);

type TrackDto = Awaited<ReturnType<typeof apiModule.updateTrackEnergy>>;

/** The demo's "Innerbloom", rated 3. */
const TRACK_ID = "trk-innerbloom";
const START_ENERGY = 3;

/** What the server answers with: the same track, holding the rating it was sent. */
function saved(energy: number | null): TrackDto {
  return {
    id: TRACK_ID,
    workspaceId: "w1",
    title: "Innerbloom",
    artist: "RÜFÜS DU SOL",
    bpm: 122,
    keySignature: "8A",
    timeSignature: null,
    album: null,
    genre: null,
    durationSeconds: null,
    energy,
    source: "local",
    streamingProvider: null,
    tags: [],
    version: 2,
    createdAt: "2026-12-22T00:00:00.000Z",
    updatedAt: "2026-12-22T00:00:00.000Z",
  };
}

/** A promise the test resolves by hand, to hold a request open. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets every settled promise run its continuations. */
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
};

const energyOf = (trackId = TRACK_ID): number | null | undefined =>
  useWorkspace.getState().tracks.find((track) => track.id === trackId)?.energy;

function reset(source: "demo" | "live"): void {
  vi.clearAllMocks();
  useWorkspace.setState({
    source,
    graphId: source === "live" ? "g1" : null,
    setId: source === "live" ? "s1" : null,
    tracks: TRACKS,
    nodes: NODES,
    transitions: TRANSITIONS,
    set: ACTIVE_SET,
    saveState: "saved",
    messages: [],
    undoOffer: null,
    past: [],
    future: [],
  });
}

describe("rating a track's energy in the demo", () => {
  beforeEach(() => reset("demo"));

  it("changes the rating in this tab and sends nothing", () => {
    expect(energyOf()).toBe(START_ENERGY);

    useWorkspace.getState().setTrackEnergy(TRACK_ID, 5);

    expect(energyOf()).toBe(5);
    expect(request).not.toHaveBeenCalled();
    // The demo's own word for "this lives only here".
    expect(useWorkspace.getState().saveState).toBe("unsaved");
  });

  it("clears the rating with null", () => {
    useWorkspace.getState().setTrackEnergy(TRACK_ID, null);

    expect(energyOf()).toBeNull();
  });

  it("is not an undo step", () => {
    useWorkspace.getState().setTrackEnergy(TRACK_ID, 1);

    expect(useWorkspace.getState().past).toHaveLength(0);
  });

  it("leaves every other track alone", () => {
    const others = () =>
      useWorkspace
        .getState()
        .tracks.filter((track) => track.id !== TRACK_ID)
        .map((track) => track.energy);
    const before = others();

    useWorkspace.getState().setTrackEnergy(TRACK_ID, 1);

    expect(others()).toEqual(before);
  });

  it("ignores a track it does not have", () => {
    const before = useWorkspace.getState().tracks;

    useWorkspace.getState().setTrackEnergy("trk-nowhere", 4);

    expect(useWorkspace.getState().tracks).toBe(before);
    expect(useWorkspace.getState().saveState).toBe("saved");
  });
});

describe("rating a track's energy against the API", () => {
  beforeEach(() => reset("live"));

  it("shows the rating at once and saves it", async () => {
    const answer = deferred<TrackDto>();
    request.mockReturnValueOnce(answer.promise);

    useWorkspace.getState().setTrackEnergy(TRACK_ID, 5);

    // Before the server has said anything.
    expect(energyOf()).toBe(5);
    expect(useWorkspace.getState().saveState).toBe("saving");
    expect(request).toHaveBeenCalledExactlyOnceWith(TRACK_ID, 5);

    answer.resolve(saved(5));
    await settle();

    expect(energyOf()).toBe(5);
    expect(useWorkspace.getState().saveState).toBe("saved");
    expect(useWorkspace.getState().messages).toHaveLength(0);
  });

  it("sends null to clear the rating", async () => {
    request.mockResolvedValueOnce(saved(null));

    useWorkspace.getState().setTrackEnergy(TRACK_ID, null);
    await settle();

    expect(request).toHaveBeenCalledExactlyOnceWith(TRACK_ID, null);
    expect(energyOf()).toBeNull();
  });

  it("sends nothing when the rating is the one the track already has", () => {
    useWorkspace.getState().setTrackEnergy(TRACK_ID, START_ENERGY);

    expect(request).not.toHaveBeenCalled();
    expect(useWorkspace.getState().saveState).toBe("saved");
  });

  it("puts the rating back and says so when the server refuses", async () => {
    request.mockRejectedValueOnce(new apiModule.ApiError("Track not found", 404));

    useWorkspace.getState().setTrackEnergy(TRACK_ID, 5);
    await settle();

    expect(energyOf()).toBe(START_ENERGY);
    expect(useWorkspace.getState().saveState).toBe("saved");
    const [failure] = useWorkspace.getState().messages;
    expect(failure?.tone).toBe("failure");
    // Named, with what it went back to: the dots moved twice, and the message
    // is the only thing that says why.
    expect(failure?.message).toContain("Innerbloom");
    expect(failure?.message).toContain(`${START_ENERGY} of 5`);
    expect(failure?.message).toContain("Track not found");
  });

  it("says 'not rated' when a refused rating falls back to none", async () => {
    useWorkspace.setState((state) => ({
      tracks: state.tracks.map((track) =>
        track.id === TRACK_ID ? { ...track, energy: null } : track,
      ),
    }));
    request.mockRejectedValueOnce(new apiModule.ApiError("Nope", 422));

    useWorkspace.getState().setTrackEnergy(TRACK_ID, 2);
    await settle();

    expect(energyOf()).toBeNull();
    expect(useWorkspace.getState().messages[0]?.message).toContain("not rated");
  });

  describe("when ratings are made faster than the server answers", () => {
    it("sends one at a time and ends on the last one asked for", async () => {
      const first = deferred<TrackDto>();
      request.mockReturnValueOnce(first.promise);
      request.mockImplementation(async (_trackId, energy) => saved(energy));

      const { setTrackEnergy } = useWorkspace.getState();
      setTrackEnergy(TRACK_ID, 4);
      setTrackEnergy(TRACK_ID, 5);
      setTrackEnergy(TRACK_ID, 1);

      // One request out; the other two are waiting for it, not racing it.
      expect(request).toHaveBeenCalledTimes(1);
      expect(energyOf()).toBe(1);

      first.resolve(saved(4));
      await settle();

      // The step in between was never sent: only the last one matters.
      expect(request.mock.calls).toEqual([
        [TRACK_ID, 4],
        [TRACK_ID, 1],
      ]);
      expect(energyOf()).toBe(1);
      expect(useWorkspace.getState().saveState).toBe("saved");
    });

    it("does not let a late answer paint over a later rating", async () => {
      const first = deferred<TrackDto>();
      const second = deferred<TrackDto>();
      request.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

      useWorkspace.getState().setTrackEnergy(TRACK_ID, 4);
      useWorkspace.getState().setTrackEnergy(TRACK_ID, 2);

      first.resolve(saved(4));
      await settle();

      // The answer for 4 is in, and the screen still shows the 2 asked for.
      expect(energyOf()).toBe(2);
      expect(useWorkspace.getState().saveState).toBe("saving");

      second.resolve(saved(2));
      await settle();
      expect(energyOf()).toBe(2);
      expect(useWorkspace.getState().saveState).toBe("saved");
    });

    it("skips the request when the rating comes back to what is being saved", async () => {
      const first = deferred<TrackDto>();
      request.mockReturnValueOnce(first.promise);

      useWorkspace.getState().setTrackEnergy(TRACK_ID, 4);
      useWorkspace.getState().setTrackEnergy(TRACK_ID, 5);
      useWorkspace.getState().setTrackEnergy(TRACK_ID, 4);

      first.resolve(saved(4));
      await settle();

      expect(request).toHaveBeenCalledTimes(1);
      expect(energyOf()).toBe(4);
    });

    it("falls back to the last rating the server took when a later one is refused", async () => {
      request
        .mockResolvedValueOnce(saved(4))
        .mockRejectedValueOnce(new apiModule.ApiError("Server said no", 422));

      useWorkspace.getState().setTrackEnergy(TRACK_ID, 4);
      useWorkspace.getState().setTrackEnergy(TRACK_ID, 5);
      await settle();

      // 4 was saved, so 4 is the truth — not the 3 the track started on.
      expect(energyOf()).toBe(4);
      expect(useWorkspace.getState().messages[0]?.message).toContain("4 of 5");
    });

    it("keeps two tracks' ratings apart", async () => {
      const other = TRACKS.find((track) => track.id !== TRACK_ID)!;
      const slow = deferred<TrackDto>();
      request.mockReturnValueOnce(slow.promise);
      request.mockImplementation(async (trackId, energy) => ({ ...saved(energy), id: trackId }));

      useWorkspace.getState().setTrackEnergy(TRACK_ID, 5);
      useWorkspace.getState().setTrackEnergy(other.id, 1);
      await settle();

      // The second track did not wait behind the first.
      expect(request).toHaveBeenCalledTimes(2);
      expect(energyOf(other.id)).toBe(1);
      // And one unfinished write keeps the indicator honest.
      expect(useWorkspace.getState().saveState).toBe("saving");

      slow.resolve(saved(5));
      await settle();
      expect(useWorkspace.getState().saveState).toBe("saved");
    });
  });
});
