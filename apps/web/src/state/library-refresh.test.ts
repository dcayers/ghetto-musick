import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { saveSong } from "../components/tempo/save-song.js";
import { adaptTrack } from "../lib/adapt.js";
import * as libraryApi from "../lib/api.js";
import * as setApi from "../lib/set-api.js";
import type { WorkspaceTrack } from "../lib/workspace-data.js";
import { refreshLibrary } from "./library-refresh.js";
import { timedRead, useWorkspace } from "./workspace.js";

vi.mock("../lib/api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof libraryApi>()),
  listAllTracks: vi.fn(),
  updateTrack: vi.fn(),
  updateTrackEnergy: vi.fn(),
}));
vi.mock("../lib/set-api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof setApi>()),
  getSet: vi.fn(),
}));
vi.mock("../lib/set-effects-api.js", () => ({ listSetEffects: vi.fn(async () => []) }));

/**
 * The library is read page by page, so what an import reads can be older than
 * a tempo the DJ has saved in the meantime.
 */

const library = vi.mocked(libraryApi);
type Song = Awaited<ReturnType<typeof libraryApi.updateTrack>>;

const songNamed = (id: string): Song =>
  ({
    id,
    title: `Song ${id}`,
    artist: "Somebody",
    album: null,
    genre: null,
    bpm: null,
    keySignature: null,
    firstBeatSeconds: null,
    setByHand: { bpm: false, keySignature: false },
    durationSeconds: 200,
    energy: null,
    source: "local",
    streamingProvider: null,
    tags: [],
    createdAt: "2026-01-01T00:00:00.000Z",
  }) as unknown as Song;

/** The library as the server has it. */
let server: Song[] = [];

const state = () => useWorkspace.getState();
const shown = (id: string) => state().tracks.find((track) => track.id === id);

function change(id: string, over: Partial<Song>): Song {
  server = server.map((song) => (song.id === id ? { ...song, ...over } : song));
  return server.find((song) => song.id === id)!;
}

/** What the server does with a save: only what is sent is written. */
function write(id: string, edits: libraryApi.TrackEdits): Song {
  const { setByHand = { bpm: false, keySignature: false } } = server.find(
    (song) => song.id === id,
  )!;
  return change(id, {
    ...edits,
    setByHand: {
      bpm: edits.bpm === undefined ? setByHand.bpm : edits.bpm !== null,
      keySignature:
        edits.keySignature === undefined ? setByHand.keySignature : edits.keySignature !== null,
    },
  } as Partial<Song>);
}

/** Starts a read of the library as it is now, and gives back what ends it. */
function startReading(refresh: () => Promise<void> = refreshLibrary, isTruncated = false) {
  let end!: () => void;
  const items = server;
  library.listAllTracks.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        end = () => resolve({ items, truncated: isTruncated });
      }),
  );
  const isDone = refresh();
  return async () => {
    end();
    await isDone;
  };
}

let setsOpened = 0;

/** Starts opening a set with every song in it as it is now, and gives back what ends it. */
function startOpening(): () => Promise<void> {
  let end!: () => void;
  setsOpened += 1;
  const id = `set-${setsOpened}`;
  const answer = {
    set: { id, name: id, targetBpm: null, targetKey: null },
    items: server.map((song) => ({
      id: `${id}-${song.id}`,
      trackId: song.id,
      notes: null,
      inSeconds: null,
      outSeconds: null,
      track: song,
    })),
  };
  vi.mocked(setApi.getSet).mockImplementationOnce(
    () => new Promise((resolve) => (end = () => resolve(answer as never))),
  );
  const isDone = state().switchSet(id);
  return async () => {
    await vi.advanceTimersByTimeAsync(0);
    end();
    await isDone;
  };
}

/** What coming back to the browser tab does. */
async function readForTab(): Promise<void> {
  const { startedAt, data } = await timedRead(() => libraryApi.listAllTracks());
  state().replaceTracks(data.items.map(adaptTrack), { truncated: data.truncated, startedAt });
}

/** Opens a workspace with three songs that nobody has set anything for. */
function openLibrary(): void {
  server = ["a", "b", "c"].map(songNamed);
  state().closeWorkspace();
  state().hydrateLive({
    graph: { graphId: "g1", graphVersion: 1, nodes: [], transitions: [], nodeTracks: [] },
    tracks: server.map(adaptTrack),
    set: null,
    libraryTruncated: false,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  library.updateTrack.mockImplementation(async (id, edits) => write(id, edits));
  library.updateTrackEnergy.mockImplementation(
    async (id, energy) => change(id, { energy }) as never,
  );
  openLibrary();
});

afterEach(() => vi.useRealTimers());

describe("a song saved while an import reads the library", () => {
  it("keeps the tempo, the key and the first beat it was given", async () => {
    const endRead = startReading();
    await saveSong("a", { bpm: 125, keySignature: "8A", firstBeatSeconds: 0.5 });
    const saved = shown("a");
    await endRead();
    expect(shown("a")).toMatchObject({
      bpm: 125,
      keySignature: "8A",
      firstBeatSeconds: 0.5,
      provenance: { bpm: "manual", keySignature: "manual" },
    });
    // Nothing about it is new, so nothing draws it again.
    expect(shown("a")).toBe(saved);
  });

  it("keeps one that was taken away", async () => {
    await saveSong("a", { bpm: 125 });
    const endRead = startReading();
    await saveSong("a", { bpm: null });
    await endRead();
    expect(shown("a")).toMatchObject({ bpm: null, provenance: {} });
  });

  it("keeps the last of several", async () => {
    const endRead = startReading();
    await saveSong("a", { bpm: 125 });
    await saveSong("b", { bpm: 90 });
    await saveSong("a", { bpm: 126 });
    await endRead();
    expect([shown("a")?.bpm, shown("b")?.bpm]).toEqual([126, 90]);
  });

  it("does not keep out what the import has brought", async () => {
    server = [songNamed("new"), ...server];
    change("a", { title: "Another title" });
    change("b", { bpm: 100 });
    const endRead = startReading(refreshLibrary, true);
    await saveSong("a", { bpm: 125 });
    await endRead();
    expect(shown("new")?.title).toBe("Song new");
    expect(shown("a")).toMatchObject({ title: "Another title", bpm: 125 });
    expect(shown("b")?.bpm).toBe(100);
    expect(state().libraryTruncated).toBe(true);
  });

  it("takes everything else about the song from the read", async () => {
    let endRead!: (items: Song[]) => void;
    library.listAllTracks.mockReturnValueOnce(
      new Promise((resolve) => {
        endRead = (items) => resolve({ items, truncated: false });
      }),
    );
    const isDone = refreshLibrary();
    await saveSong("a", { bpm: 125 });
    // Another window, before its page was read.
    change("a", { title: "Another title", energy: 4 });
    endRead(server);
    await isDone;
    expect(shown("a")).toMatchObject({ title: "Another title", energy: 4, bpm: 125 });
  });

  it("is kept when the save was answered after the read had ended", async () => {
    const endRead = startReading();
    let answer!: () => void;
    library.updateTrack.mockImplementationOnce(
      (id, edits) =>
        new Promise((resolve) => {
          const song = write(id, edits);
          answer = () => resolve(song);
        }),
    );
    const isSaved = saveSong("a", { bpm: 125 });
    await endRead();
    answer();
    await isSaved;
    expect(shown("a")?.bpm).toBe(125);
  });

  it("is kept by a read for coming back to the tab as well, which still counts", async () => {
    change("b", { title: "Another title" });
    const endRead = startReading(readForTab);
    await saveSong("a", { bpm: 125 });
    await endRead();
    expect(shown("a")?.bpm).toBe(125);
    expect(shown("b")?.title).toBe("Another title");
  });
});

describe("a read of the library that began after a save", () => {
  it("is believed", async () => {
    await saveSong("a", { bpm: 125, keySignature: "8A", firstBeatSeconds: 0.5 });
    // Another window, since.
    write("a", { bpm: 126, keySignature: null, firstBeatSeconds: null });
    await startReading()();
    expect(shown("a")).toMatchObject({
      bpm: 126,
      keySignature: null,
      firstBeatSeconds: null,
      provenance: { bpm: "manual" },
    });
  });
});

describe("two reads of the library at once", () => {
  it.each([
    ["an import", refreshLibrary],
    ["coming back to the tab", readForTab],
  ])("shows what the later one found, and not %s begun before it", async (_what, refresh) => {
    const endEarly = startReading(refresh);
    change("b", { bpm: 100 });
    const endLate = startReading();
    await endLate();
    await endEarly();
    expect(shown("b")?.bpm).toBe(100);
  });

  it("does not put an import's older read over a newer one", async () => {
    const endImport = startReading();
    change("b", { bpm: 100 });
    const endTab = startReading(readForTab);
    await endTab();
    await endImport();
    expect(shown("b")?.bpm).toBe(100);
  });
});

describe("a song saved while a set is being opened", () => {
  it("keeps the tempo, the key and the first beat it was given", async () => {
    const endRead = startOpening();
    await vi.advanceTimersByTimeAsync(0);
    await saveSong("a", { bpm: 125, keySignature: "8A", firstBeatSeconds: 0.5 });
    const saved = shown("a");
    await endRead();
    expect(state().set.items).toHaveLength(3);
    expect(shown("a")).toBe(saved);
    expect(saved).toMatchObject({ bpm: 125, keySignature: "8A", firstBeatSeconds: 0.5 });
  });

  it("keeps a rating, whether it has been saved or is still on its way", async () => {
    let answer!: () => void;
    const endRead = startOpening();
    await vi.advanceTimersByTimeAsync(0);
    state().setTrackEnergy("a", 4);
    await vi.advanceTimersByTimeAsync(0);
    library.updateTrackEnergy.mockImplementationOnce(
      (id, energy) =>
        new Promise((resolve) => (answer = () => resolve(change(id, { energy }) as never))),
    );
    state().setTrackEnergy("b", 5);
    await vi.advanceTimersByTimeAsync(0);
    await endRead();
    expect([shown("a")?.energy, shown("b")?.energy]).toEqual([4, 5]);
    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(shown("b")?.energy).toBe(5);
  });

  it.each(["before", "after"])(
    "shows another window's rating when its own is refused %s the set is there",
    async (when) => {
      change("a", { energy: 5 });
      const endRead = startOpening();
      await vi.advanceTimersByTimeAsync(0);
      let refuse!: () => void;
      library.updateTrackEnergy.mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            refuse = () => reject(new libraryApi.ApiError("The server said no.", 422));
          }),
      );
      state().setTrackEnergy("a", 3);
      if (when === "before") refuse();
      else await endRead();
      await vi.advanceTimersByTimeAsync(0);
      if (when === "before") await endRead();
      else refuse();
      await vi.advanceTimersByTimeAsync(0);
      expect(shown("a")?.energy).toBe(5);
      expect(state().saveState).toBe("saved");
    },
  );

  it("goes back to the last rating that was saved, and not to an older one from the set", async () => {
    change("a", { energy: 5 });
    const endRead = startOpening();
    await vi.advanceTimersByTimeAsync(0);
    state().setTrackEnergy("a", 4);
    await vi.advanceTimersByTimeAsync(0);
    library.updateTrackEnergy.mockRejectedValueOnce(new libraryApi.ApiError("The server said no.", 422));
    state().setTrackEnergy("a", 3);
    await vi.advanceTimersByTimeAsync(0);
    await endRead();
    expect(shown("a")?.energy).toBe(4);
  });

  it("goes back to a rating from a newer read of the library, and not to that of the set", async () => {
    const endOpen = startOpening();
    await vi.advanceTimersByTimeAsync(0);
    change("a", { energy: 5 });
    await startReading()();
    let refuse!: () => void;
    library.updateTrackEnergy.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          refuse = () => reject(new libraryApi.ApiError("The server said no.", 422));
        }),
    );
    state().setTrackEnergy("a", 3);
    await endOpen();
    refuse();
    await vi.advanceTimersByTimeAsync(0);
    expect(shown("a")?.energy).toBe(5);
  });

  it("takes everything else about the song from the set", async () => {
    const endEarly = startOpening();
    await endEarly();
    // Another window, before the next one is read.
    change("a", { title: "Another title", energy: 4 });
    change("b", { bpm: 100 });
    const endRead = startOpening();
    await vi.advanceTimersByTimeAsync(0);
    await saveSong("a", { bpm: 125 });
    await endRead();
    expect(shown("a")).toMatchObject({ title: "Another title", energy: 4, bpm: 125 });
    expect(shown("b")?.bpm).toBe(100);
  });

  it("does not put what the set was read with over a newer read of the library", async () => {
    const endOpen = startOpening();
    await vi.advanceTimersByTimeAsync(0);
    change("b", { bpm: 100 });
    await startReading()();
    await endOpen();
    expect(shown("b")?.bpm).toBe(100);
  });
});

/** The same numbers for the same seed, so that a run that fails can be repeated. */
function seeded(seed: number) {
  let last = seed;
  return (below: number) => {
    last = (last * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((last / 2_147_483_648) * below);
  };
}

const details = (track: WorkspaceTrack) => ({
  id: track.id,
  bpm: track.bpm,
  keySignature: track.keySignature,
  firstBeatSeconds: track.firstBeatSeconds,
  provenance: track.provenance,
  energy: track.energy,
});

describe("any run of saves, ratings, imports, reads and sets opened", () => {
  it("never shows an older tempo, key or first beat than was saved", async () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      openLibrary();
      const pick = seeded(seed);
      const open: (() => Promise<void>)[] = [];
      const steps: string[] = [];
      for (let step = 0; step < 25; step += 1) {
        const { id } = server[pick(server.length)]!;
        const kind = pick(7);
        if (kind === 0) {
          steps.push("import");
          server = [songNamed(`s${seed}-${step}`), ...server];
          open.push(startReading());
        } else if (kind === 1) {
          steps.push("tab");
          open.push(startReading(readForTab));
        } else if (kind === 6) {
          steps.push("open a set");
          open.push(startOpening());
          await vi.advanceTimersByTimeAsync(0);
        } else if (kind === 2 && open.length > 0) {
          const which = pick(open.length);
          steps.push(`end ${which}`);
          await open.splice(which, 1)[0]!();
        } else if (kind === 3 && shown(id) !== undefined) {
          steps.push(`rate ${id}`);
          state().setTrackEnergy(id, 1 + pick(5));
          await vi.advanceTimersByTimeAsync(0);
        } else if (shown(id) !== undefined) {
          const edits = [
            { bpm: pick(4) === 0 ? null : 60 + pick(100) },
            { keySignature: pick(4) === 0 ? null : `${1 + pick(12)}A` },
            { firstBeatSeconds: pick(4) === 0 ? null : pick(100) / 10 },
          ][pick(3)]!;
          steps.push(`save ${id} ${JSON.stringify(edits)}`);
          await saveSong(id, edits);
        }
        // Nobody else edits here, so what is shown is what the server has.
        const isShown = state().tracks.map(details);
        const isThere = state().tracks.map((track) =>
          details(adaptTrack(server.find((song) => song.id === track.id)!)),
        );
        expect(isShown, `seed ${seed}: ${steps.join(", ")}`).toEqual(isThere);
      }
      for (const end of open) await end();
      const ids = state().tracks.map((track) => track.id);
      expect([...ids].sort(), `seed ${seed}`).toEqual(server.map((song) => song.id).sort());
    }
  });
});
