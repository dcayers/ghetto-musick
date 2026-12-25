import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../lib/api.js";
import * as libraryApi from "../lib/api.js";
import type { AdaptedGraph } from "../lib/adapt.js";
import * as graphApi from "../lib/graph-api.js";
import * as setApi from "../lib/set-api.js";
import {
  ACTIVE_SET,
  NODES,
  TRACKS,
  TRANSITIONS,
  type WorkspaceTrack,
} from "../lib/workspace-data.js";
import { contentsOf, type SongRow } from "./fake-set-edits.js";
import { historySettled, setWritesSettled, timedRead, useWorkspace } from "./workspace.js";

vi.mock("../lib/api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof libraryApi>()),
  updateTrackEnergy: vi.fn(),
}));
vi.mock("../lib/graph-api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof graphApi>()),
  addNode: vi.fn(),
  removeNode: vi.fn(),
  saveLayout: vi.fn(),
  getGraph: vi.fn(),
  createTransition: vi.fn(),
  deleteTransition: vi.fn(),
  updateTransition: vi.fn(),
}));
vi.mock("../lib/set-api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof setApi>()),
  addSetItem: vi.fn(),
  applySetEdits: vi.fn(),
  reorderSetItem: vi.fn(),
  trimSetItem: vi.fn(),
  getSet: vi.fn(),
}));

/**
 * Coming back to the browser tab.
 *
 * The graph and the library are read again then, and what they answer meets a
 * workspace that has been edited since the page loaded. What matters is what
 * a read may not touch: the set, the undo history, the selection, and any edit
 * the read is too old to know about.
 */

const graphs = vi.mocked(graphApi);
const sets = vi.mocked(setApi);
const library = vi.mocked(libraryApi);

const state = () => useWorkspace.getState();
const [FIRST, SECOND] = ACTIVE_SET.items as [
  (typeof ACTIVE_SET.items)[number],
  (typeof ACTIVE_SET.items)[number],
];
const MIX = TRANSITIONS.find((tx) => tx.id === "tx-awake-afterglow")!;

const PAGE_LOAD_SET = { set: { ...ACTIVE_SET, id: "s1" }, itemTracks: [] };

const graph = (over: Partial<AdaptedGraph> = {}): AdaptedGraph => ({
  graphId: "g1",
  graphVersion: 1,
  nodes: NODES,
  transitions: TRANSITIONS,
  nodeTracks: [],
  ...over,
});

const withBars = (bars: number) =>
  TRANSITIONS.map((tx) => (tx.id === MIX.id ? { ...tx, bars } : tx));

const barsOf = (id: string) => state().transitions.find((tx) => tx.id === id)?.bars;
const energyOf = (id: string) => state().tracks.find((track) => track.id === id)?.energy;

/** What the workspace does with a page load, and with every read after it. */
const deliver = (read: AdaptedGraph) =>
  state().hydrateLive({
    graph: read,
    tracks: TRACKS,
    // The query for the set never reads again, so this is always the set as it
    // was when the page loaded.
    set: PAGE_LOAD_SET,
    libraryTruncated: false,
  });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const transitionDto = (id: string, bars: number | null) =>
  ({
    id,
    fromTrackId: MIX.sourceTrackId,
    toTrackId: MIX.targetTrackId,
    technique: MIX.technique,
    tags: [],
    notes: null,
    score: 0.5,
    bars,
  }) as unknown as Awaited<ReturnType<typeof graphApi.updateTransition>>;

/** Reads the graph now, and gives back what puts the answer in the store. */
async function readGraph(answer: AdaptedGraph) {
  const { data, startedAt } = await timedRead(async () => answer);
  return () => state().refreshGraph(data, startedAt);
}

async function readTracks(answer: readonly WorkspaceTrack[]) {
  const { data, startedAt } = await timedRead(async () => answer);
  return () => state().replaceTracks(data, { truncated: false, startedAt });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  graphs.saveLayout.mockImplementation(async () => state().graphVersion + 1);
  graphs.updateTransition.mockImplementation(async (id, patch) =>
    transitionDto(id, patch.bars ?? null),
  );
  graphs.removeNode.mockResolvedValue(undefined);
  sets.trimSetItem.mockImplementation(
    async (_setId, itemId, points) =>
      ({ id: itemId, trackId: FIRST.trackId, notes: null, ...points }) as never,
  );
  // Every list is done, so the set is as it is on screen.
  sets.applySetEdits.mockImplementation(async (id) => {
    const songs = state().set.items.map(
      (item) => ({ inSeconds: null, outSeconds: null, ...item, notes: item.notes ?? null }) as SongRow,
    );
    return { ...contentsOf(id, { name: ACTIVE_SET.name, version: 1, songs, clips: [] }), ids: {} };
  });
  sets.reorderSetItem.mockResolvedValue({} as never);
  library.updateTrackEnergy.mockImplementation(async (_id, energy) => ({ energy }) as never);
  state().closeWorkspace();
  useWorkspace.setState({ messages: [] });
  deliver(graph());
});

afterEach(async () => {
  await setWritesSettled();
  await historySettled();
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  state().closeWorkspace();
});

describe("a workspace that is already open", () => {
  it("keeps the set, the undo history and the selection when the graph comes back changed", async () => {
    state().trimSetItem(FIRST.id, { inSeconds: 12, outSeconds: null });
    state().removeSetItem(SECOND.id);
    state().updateTransition(MIX.id, { bars: 48 });
    state().selectSetItem(FIRST.id);
    await vi.runAllTimersAsync();
    const { set, past, selectedItemId } = state();

    // The mix was edited here, so the server's graph differs from the one the
    // page loaded, and the set beside it is still the page load's.
    deliver(graph({ transitions: withBars(48) }));

    expect(state().set).toBe(set);
    expect(state().set.items[0]).toMatchObject({ id: FIRST.id, inSeconds: 12 });
    expect(state().past).toBe(past);
    expect(state().past.map((entry) => entry.kind)).toEqual([
      "trim-item",
      "remove-from-set",
      "refine-transition",
    ]);
    expect(state().selectedItemId).toBe(selectedItemId);
    expect(barsOf(MIX.id)).toBe(48);
  });

  it("stays on the set that was opened since", async () => {
    sets.getSet.mockResolvedValueOnce({
      set: { id: "s2", name: "Warehouse", targetBpm: null, targetKey: null },
      items: [],
    } as never);
    await state().switchSet("s2");

    deliver(graph({ graphVersion: 2 }));
    expect(state()).toMatchObject({ setId: "s2", set: { name: "Warehouse" } });
  });

  it("is opened anew for the next person to sign in", () => {
    state().removeSetItem(SECOND.id);
    state().closeWorkspace();
    expect(state()).toMatchObject({ source: "demo", graphId: null, setId: null, past: [] });

    deliver(graph({ graphId: "g2" }));
    expect(state()).toMatchObject({ source: "live", graphId: "g2", setId: "s1" });
  });
});

describe("reading the graph again", () => {
  it("shows what another window did to it, and keeps undo for the set", async () => {
    state().trimSetItem(FIRST.id, { inSeconds: 12, outSeconds: null });
    await vi.runAllTimersAsync();

    const moved = NODES.map((node) => (node.id === "node-opus" ? { ...node, x: 5, y: 6 } : node));
    const apply = await readGraph(
      graph({ graphVersion: 7, nodes: moved, transitions: withBars(64) }),
    );
    apply();

    expect(state().nodes.find((node) => node.id === "node-opus")).toMatchObject({ x: 5, y: 6 });
    expect(barsOf(MIX.id)).toBe(64);
    // Or the next drag would be refused for a version nobody here has seen.
    expect(state().graphVersion).toBe(7);

    // Undoing the trim leaves the other window's work alone.
    state().undo();
    await historySettled();
    expect(state().set.items[0]?.inSeconds ?? null).toBeNull();
    expect(barsOf(MIX.id)).toBe(64);
    expect(state().nodes.find((node) => node.id === "node-opus")).toMatchObject({ x: 5, y: 6 });
  });

  it("keeps what the API has no column for", async () => {
    const fx = MIX.fx;
    expect(fx.length).toBeGreaterThan(0);
    const bare = withBars(64).map((tx) => ({ ...tx, fx: [], warnings: [] }));
    (await readGraph(graph({ transitions: bare })))();

    expect(state().transitions.find((tx) => tx.id === MIX.id)).toMatchObject({ bars: 64, fx });
  });

  it("leaves everything as it was when nothing changed", async () => {
    const before = state();
    (await readGraph(graph({ nodes: NODES.map((node) => ({ ...node })) })))();
    expect(state()).toBe(before);
  });

  it("takes a mix between songs that are not on the canvas like any other", async () => {
    const offCanvas = NODES.filter((node) => node.trackId !== MIX.sourceTrackId);
    (await readGraph(graph({ nodes: offCanvas, transitions: withBars(64) })))();
    expect(state().nodes).toEqual(offCanvas);
    expect(barsOf(MIX.id)).toBe(64);

    // The read has every mix there is, so one it leaves out was deleted.
    const without = TRANSITIONS.filter((tx) => tx.id !== MIX.id);
    (await readGraph(graph({ nodes: offCanvas, transitions: without })))();
    expect(state().transitions.some((tx) => tx.id === MIX.id)).toBe(false);
  });

  it("lets go of a transition that is gone", async () => {
    state().selectTransition(MIX.id);
    (await readGraph(graph({ transitions: TRANSITIONS.filter((tx) => tx.id !== MIX.id) })))();
    expect(state().selectedTransitionId).toBeNull();
  });

  it("ignores another graph, and a read older than the open workspace", async () => {
    const before = state();
    (await readGraph(graph({ graphId: "g9", nodes: [] })))();
    expect(state()).toBe(before);

    const early = await readGraph(graph({ nodes: [] }));
    state().closeWorkspace();
    deliver(graph());
    early();
    expect(state().nodes).toEqual(NODES);
  });

  it("does not overwrite an edit made while the read was open", async () => {
    const apply = await readGraph(graph());
    state().updateTransition(MIX.id, { bars: 48 });
    apply();
    expect(barsOf(MIX.id)).toBe(48);

    // Nor once that edit has been saved: the read is still the older of the two.
    await vi.runAllTimersAsync();
    apply();
    expect(barsOf(MIX.id)).toBe(48);
  });

  it("does not overwrite an edit that is queued or on its way", async () => {
    // Queued: a move waits a moment before it is sent.
    state().moveNode("node-opus", 40, 50);
    (await readGraph(graph()))();
    expect(state().nodes.find((node) => node.id === "node-opus")).toMatchObject({ x: 40, y: 50 });
    await vi.runAllTimersAsync();
    useWorkspace.setState({ past: [] });

    // On its way: the server may have answered the read first.
    const answer = deferred<undefined>();
    graphs.deleteTransition.mockReturnValueOnce(answer.promise);
    state().removeTransition(MIX.id);
    useWorkspace.setState({ past: [] });
    (await readGraph(graph()))();
    expect(state().transitions.some((tx) => tx.id === MIX.id)).toBe(false);
    answer.resolve(undefined);
  });

  it("waits while there is a graph edit to undo, whose step holds the graph as it was", async () => {
    state().moveNode("node-opus", 40, 50);
    await vi.runAllTimersAsync();
    const { nodes, past } = state();

    (await readGraph(graph({ graphVersion: 9, transitions: withBars(64) })))();
    expect(state().nodes).toBe(nodes);
    expect(state().past).toBe(past);
    expect(barsOf(MIX.id)).toBe(MIX.bars);
  });
});

describe("reading the library again", () => {
  const RATED = TRACKS.find((track) => track.energy === 3)!;
  const rated = (energy: number | null) =>
    TRACKS.map((track) => (track.id === RATED.id ? { ...track, energy } : track));

  it("adds what was imported elsewhere and takes corrected details, and nothing else", async () => {
    state().trimSetItem(FIRST.id, { inSeconds: 12, outSeconds: null });
    await vi.runAllTimersAsync();
    const { set, past, nodes } = state();

    const imported = { ...RATED, id: "trk-imported", title: "Brand New" };
    const corrected = TRACKS.map((track, index) =>
      index === 3 ? { ...track, bpm: 99 } : track,
    );
    (await readTracks([imported, ...corrected]))();

    expect(state().tracks.find((track) => track.id === "trk-imported")?.title).toBe("Brand New");
    expect(state().tracks.find((track) => track.id === TRACKS[3]!.id)?.bpm).toBe(99);
    // The tracks nobody touched are the same objects, so nothing redraws them.
    expect(state().tracks.find((track) => track.id === RATED.id)).toBe(RATED);
    expect(state()).toMatchObject({ set, past, nodes });
  });

  it("changes nothing when nothing changed", async () => {
    const { tracks } = state();
    (await readTracks(TRACKS.map((track) => ({ ...track, tags: [...track.tags] }))))();
    expect(state().tracks).toBe(tracks);
  });

  it("keeps an energy rating newer than the read, sent or not", async () => {
    const answer = deferred<never>();
    library.updateTrackEnergy.mockReturnValueOnce(answer.promise);
    const early = await readTracks(rated(1));
    state().setTrackEnergy(RATED.id, 2);
    early();
    expect(energyOf(RATED.id)).toBe(2);

    // Begun while the rating was on its way: the server may have read first.
    const during = await readTracks(rated(1));
    during();
    expect(energyOf(RATED.id)).toBe(2);
    answer.resolve({ energy: 2 } as never);
    await vi.runAllTimersAsync();
    during();
    expect(energyOf(RATED.id)).toBe(2);

    // Begun after it was saved, so this one knows.
    (await readTracks(rated(4)))();
    expect(energyOf(RATED.id)).toBe(4);
  });

  it("goes back to the server's rating when one is refused", async () => {
    const before = energyOf(RATED.id);
    library.updateTrackEnergy.mockRejectedValueOnce(new ApiError("No", 422));
    state().setTrackEnergy(RATED.id, 5);
    await vi.runAllTimersAsync();
    expect(energyOf(RATED.id)).toBe(before);
  });

  it("ignores a read that an import has overtaken", async () => {
    const early = await readTracks(TRACKS);
    const corrected = TRACKS.map((track) => ({ ...track, bpm: 101 }));
    state().replaceTracks(corrected, { truncated: false });
    early();
    expect(state().tracks.every((track) => track.bpm === 101)).toBe(true);
  });
});
