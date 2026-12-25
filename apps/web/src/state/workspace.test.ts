import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../lib/api.js";
import * as graphApi from "../lib/graph-api.js";
import * as setApi from "../lib/set-api.js";
import {
  ACTIVE_SET,
  NODES,
  TRACKS,
  TRANSITIONS,
} from "../lib/workspace-data.js";
import { editsRoute, rowOfSet } from "./fake-set-edits.js";
import {
  HISTORY_LIMIT,
  MESSAGE_CAP,
  historySettled,
  useWorkspace,
  type EditKind,
  type HistoryEntry,
} from "./workspace.js";

/*
 * The request functions are replaced, the error classes are not: the store
 * branches on `instanceof GraphConflictError`, so the test has to throw the
 * real one.
 */
vi.mock("../lib/graph-api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof graphApi>()),
  addNode: vi.fn(),
  addNodes: vi.fn(),
  removeNode: vi.fn(),
  removeNodes: vi.fn(),
  saveLayout: vi.fn(),
  getGraph: vi.fn(),
  createTransition: vi.fn(),
  deleteTransition: vi.fn(),
  updateTransition: vi.fn(),
}));
vi.mock("../lib/set-api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof setApi>()),
  applySetEdits: vi.fn(),
}));

/**
 * The store, asserted directly.
 *
 * Two things here are silent-data-loss vectors and neither is reachable from
 * the E2E layer without a server: the message channel's eviction order (a
 * failure evicted by chatter is a failure the DJ never reads) and the history
 * stacks (an "Undo" that restores the wrong snapshot is worse than no undo at
 * all). Both are pure functions of the store in demo mode, so they are asserted
 * here rather than through a rendered surface.
 *
 * Demo mode throughout. `source: "demo"` makes every edit a local snapshot swap
 * with no request to mock, which is exactly the part these tests are about —
 * the network paths belong to the integration layer.
 */

function reset(): void {
  useWorkspace.setState({
    source: "demo",
    graphId: null,
    setId: null,
    tracks: TRACKS,
    libraryTruncated: false,
    nodes: NODES,
    transitions: TRANSITIONS,
    set: ACTIVE_SET,
    selectedTrackId: "trk-innerbloom",
    selectedTransitionId: null,
    multiSelectedTrackIds: [],
    saveState: "saved",
    messages: [],
    undoOffer: null,
    past: [],
    future: [],
  });
}

beforeEach(reset);

/** Runs one edit against an empty history and returns the entry it recorded. */
function recordOne(edit: () => void): HistoryEntry {
  useWorkspace.setState({ past: [], future: [] });
  edit();
  const { past } = useWorkspace.getState();
  expect(past).toHaveLength(1);
  return past[0]!;
}

describe("the message channel", () => {
  it("holds a failure as non-transient, so no timer can take it away", () => {
    useWorkspace.getState().announceFailure("Could not read your Serato library.");

    const [message] = useWorkspace.getState().messages;
    expect(message).toMatchObject({
      message: "Could not read your Serato library.",
      tone: "failure",
      transient: false,
    });
  });

  it("clears the chatter on announce(null) and leaves failures standing", () => {
    const { announce, announceFailure } = useWorkspace.getState();
    announce("Added Innerbloom to the set.");
    announceFailure("Could not save the transition.");
    announce("Moved Innerbloom to position 2.");

    announce(null);

    const { messages } = useWorkspace.getState();
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ tone: "failure" });
  });

  it("evicts the oldest transient first, so chatter cannot push out a failure", () => {
    const { announce, announceFailure } = useWorkspace.getState();
    // The failure is the OLDEST entry, which is the case a plain
    // drop-the-front eviction gets wrong and a first-transient one gets right.
    announceFailure("the failure");
    announce("first");
    announce("second");
    // One past the cap.
    announce("third");

    const { messages } = useWorkspace.getState();
    expect(messages).toHaveLength(MESSAGE_CAP);
    expect(messages.map((message) => message.message)).toEqual([
      "the failure",
      "second",
      "third",
    ]);
  });

  it("only evicts a failure when every held message is one", () => {
    const { announceFailure } = useWorkspace.getState();
    announceFailure("one");
    announceFailure("two");
    announceFailure("three");
    announceFailure("four");

    expect(useWorkspace.getState().messages.map((message) => message.message)).toEqual([
      "two",
      "three",
      "four",
    ]);
  });

  it("keeps messages and the undo offer on separate channels", () => {
    const { announce, announceFailure, offerUndo } = useWorkspace.getState();

    offerUndo({ message: "Removed Opus from the canvas.", run: () => {} });
    expect(useWorkspace.getState().messages).toEqual([]);

    announce("Something else happened.");
    announceFailure("And something failed.");
    // Neither touched the standing recovery. That separation is the whole fix:
    // a delete's offer used to ride on the message and vanish with it.
    expect(useWorkspace.getState().undoOffer).not.toBeNull();
  });

  it("replaces a superseded offer rather than queueing it", () => {
    const first = vi.fn();
    const { offerUndo } = useWorkspace.getState();
    offerUndo({ message: "first", run: first });
    offerUndo({ message: "second", run: () => {} });

    expect(useWorkspace.getState().undoOffer?.message).toBe("second");
    expect(first).not.toHaveBeenCalled();
  });

  it("runs an offer once, clears the slot first, and says so", () => {
    const run = vi.fn();
    useWorkspace.getState().offerUndo({ message: "Removed Opus.", run });

    useWorkspace.getState().takeUndo();
    // A second press has nothing to take — the slot was cleared before `run`.
    useWorkspace.getState().takeUndo();

    expect(run).toHaveBeenCalledTimes(1);
    expect(useWorkspace.getState().undoOffer).toBeNull();
    const { messages } = useWorkspace.getState();
    expect(messages[messages.length - 1]?.message).toBe("Undo: done");
  });

  it("mints a fresh id for a repeated string, so a live region speaks twice", () => {
    const { announce } = useWorkspace.getState();
    announce("Export is not available yet");
    const first = useWorkspace.getState().messages[0]!.id;
    announce("Export is not available yet");
    const [, second] = useWorkspace.getState().messages;

    expect(second!.id).toBeGreaterThan(first);
  });

  it("draws message and offer ids from one counter, so both are safe as keys", () => {
    const { announce, offerUndo } = useWorkspace.getState();
    announce("a");
    offerUndo({ message: "b", run: () => {} });
    announce("c");

    const { messages, undoOffer } = useWorkspace.getState();
    const ids = [...messages.map((message) => message.id), undoOffer!.id];
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("what does and does not enter the history", () => {
  const cases: ReadonlyArray<[EditKind, () => void]> = [
    [
      "place-track",
      () => {
        const { removeNode, addTrackToGraph } = useWorkspace.getState();
        removeNode("node-opus");
        useWorkspace.setState({ past: [], future: [] });
        addTrackToGraph("trk-opus", 10, 20);
      },
    ],
    [
      "place-tracks",
      () =>
        useWorkspace.getState().addTracksToGraph([
          { trackId: "trk-fill-1", x: 0, y: 600 },
          { trackId: "trk-fill-2", x: 320, y: 600 },
        ]),
    ],
    ["remove-track", () => useWorkspace.getState().removeNode("node-opus")],
    ["move-track", () => useWorkspace.getState().moveNode("node-opus", 999, 999)],
    [
      "draw-transition",
      () => useWorkspace.getState().createTransition("trk-awake", "trk-opus", "cut"),
    ],
    [
      "remove-transition",
      () => useWorkspace.getState().removeTransition("tx-awake-afterglow"),
    ],
    [
      "refine-transition",
      () => useWorkspace.getState().updateTransition("tx-awake-afterglow", { bars: 32 }),
    ],
    [
      "add-to-set",
      () => useWorkspace.getState().addTrackToSet("trk-the-less-i-know"),
    ],
    [
      "remove-from-set",
      () => useWorkspace.getState().removeSetItem("item-trk-glue"),
    ],
    ["reorder-set", () => useWorkspace.getState().reorderSet(0, 2)],
  ];

  for (const [kind, edit] of cases) {
    it(`records ${kind}`, () => {
      const entry = recordOne(edit);
      expect(entry.kind).toBe(kind);
      // The control has to name its target: "Undo" alone, reached by keyboard
      // with no surrounding context, does not say what is about to change.
      expect(entry.label.length).toBeGreaterThan(0);
    });
  }

  const inert: ReadonlyArray<[string, () => void]> = [
    ["selectTrack", () => useWorkspace.getState().selectTrack("trk-opus")],
    ["selectTransition", () => useWorkspace.getState().selectTransition("tx-opus-losing-it")],
    ["setMultiSelection", () => useWorkspace.getState().setMultiSelection(["trk-opus"])],
    ["clearSelection", () => useWorkspace.getState().clearSelection()],
    ["setView", () => useWorkspace.getState().setView("timeline")],
    ["setOverlayMetric", () => useWorkspace.getState().setOverlayMetric("bpm")],
    ["setFilters", () => useWorkspace.getState().setFilters({ query: "opus" })],
    ["resetFilters", () => useWorkspace.getState().resetFilters()],
    ["togglePanel", () => useWorkspace.getState().togglePanel("library")],
    ["setPanelSize", () => useWorkspace.getState().setPanelSize("library", 300)],
    ["toggleSection", () => useWorkspace.getState().toggleSection("cues", false)],
    ["setBoothOpen", () => useWorkspace.getState().setBoothOpen(true)],
    ["announce", () => useWorkspace.getState().announce("hello")],
    ["announceFailure", () => useWorkspace.getState().announceFailure("nope")],
    ["offerUndo", () => useWorkspace.getState().offerUndo({ message: "m", run: () => {} })],
    ["dismissUndo", () => useWorkspace.getState().dismissUndo()],
    ["replaceTracks", () => useWorkspace.getState().replaceTracks(TRACKS, { truncated: false })],
  ];

  for (const [name, action] of inert) {
    it(`leaves the history alone for ${name}`, () => {
      useWorkspace.setState({ past: [], future: [] });
      action();
      expect(useWorkspace.getState().past).toEqual([]);
    });
  }

  it("records nothing when a node settles where it already was", () => {
    const node = NODES.find((entry) => entry.id === "node-opus")!;
    useWorkspace.setState({ past: [], future: [] });
    useWorkspace.getState().moveNode(node.id, node.x, node.y);
    expect(useWorkspace.getState().past).toEqual([]);
  });

  it("clears both stacks when a live graph replaces the demo snapshot", () => {
    useWorkspace.getState().removeNode("node-opus");
    useWorkspace.getState().undo();
    expect(useWorkspace.getState().future).not.toEqual([]);

    useWorkspace.getState().hydrateLive({
      graph: {
        graphId: "g1",
        graphVersion: 1,
        nodes: [],
        transitions: [],
        nodeTracks: [],
      },
      tracks: [],
      set: null,
      libraryTruncated: false,
    });

    expect(useWorkspace.getState().past).toEqual([]);
    expect(useWorkspace.getState().future).toEqual([]);
  });

  it("caps the past at HISTORY_LIMIT, dropping the oldest", () => {
    const { moveNode } = useWorkspace.getState();
    for (let step = 1; step <= HISTORY_LIMIT + 5; step += 1) {
      moveNode("node-opus", step, step);
    }
    const { past } = useWorkspace.getState();
    expect(past).toHaveLength(HISTORY_LIMIT);
    // The oldest entry is gone, not the newest.
    expect(past[past.length - 1]!.reapply[0]).toMatchObject({
      op: "moveNode",
      x: HISTORY_LIMIT + 5,
    });
  });
});

describe("stepping through the history", () => {
  it("restores the exact slices a removal took away, and puts them back", () => {
    const before = useWorkspace.getState();
    const nodes = before.nodes;
    const transitions = before.transitions;

    useWorkspace.getState().removeNode("node-afterglow");
    expect(useWorkspace.getState().nodes).not.toEqual(nodes);

    expect(useWorkspace.getState().undo()).toBeNull();
    expect(useWorkspace.getState().nodes).toEqual(nodes);
    // Afterglow is a branch point: its transitions have to come back with it.
    expect(useWorkspace.getState().transitions).toEqual(transitions);

    expect(useWorkspace.getState().redo()).toBeNull();
    expect(useWorkspace.getState().nodes.some((node) => node.id === "node-afterglow")).toBe(
      false,
    );
  });

  it("moves the entry between the stacks rather than copying it", () => {
    useWorkspace.getState().removeNode("node-opus");
    expect(useWorkspace.getState().past).toHaveLength(1);

    useWorkspace.getState().undo();
    expect(useWorkspace.getState().past).toHaveLength(0);
    expect(useWorkspace.getState().future).toHaveLength(1);

    useWorkspace.getState().redo();
    expect(useWorkspace.getState().past).toHaveLength(1);
    expect(useWorkspace.getState().future).toHaveLength(0);
  });

  it("refuses an empty stack with a sentence, and says it as a failure", () => {
    const reason = useWorkspace.getState().undo();
    expect(reason).toBe("There is nothing to undo.");
    expect(useWorkspace.getState().messages[0]).toMatchObject({ tone: "failure" });

    expect(useWorkspace.getState().redo()).toBe("There is nothing to redo.");
  });

  it("drops the standing offer, so a toast Undo cannot re-run a Cmd-Z", () => {
    useWorkspace.getState().removeNode("node-opus");
    expect(useWorkspace.getState().undoOffer).not.toBeNull();

    useWorkspace.getState().undo();
    // Taking the toast's Undo now would restore a node that is already back.
    expect(useWorkspace.getState().undoOffer).toBeNull();
  });

  it("clears the redo stack and the standing offer on the next edit", () => {
    useWorkspace.getState().removeNode("node-opus");
    useWorkspace.getState().undo();
    expect(useWorkspace.getState().future).toHaveLength(1);

    useWorkspace.getState().offerUndo({ message: "standing", run: () => {} });
    useWorkspace.getState().moveNode("node-glue", 5, 5);

    expect(useWorkspace.getState().future).toEqual([]);
    // The rule that makes the toast's Undo and Cmd-Z the same operation rather
    // than two that can point at different edits.
    expect(useWorkspace.getState().undoOffer).toBeNull();
  });

  it("survives a tool change or a rail toggle, which push nothing", () => {
    useWorkspace.getState().removeNode("node-opus");
    const offer = useWorkspace.getState().undoOffer;

    useWorkspace.getState().togglePanel("library");
    useWorkspace.getState().setOverlayMetric("bpm");
    useWorkspace.getState().selectTrack("trk-glue");

    expect(useWorkspace.getState().undoOffer).toBe(offer);
  });

  it("round-trips a set removal with its note intact", () => {
    useWorkspace.setState({
      set: {
        ...ACTIVE_SET,
        items: ACTIVE_SET.items.map((item) =>
          item.trackId === "trk-glue" ? { ...item, notes: "drop the low end" } : item,
        ),
      },
    });
    const items = useWorkspace.getState().set.items;

    useWorkspace.getState().removeSetItem("item-trk-glue");
    useWorkspace.getState().undo();

    expect(useWorkspace.getState().set.items).toEqual(items);
  });
});

describe("batchEdit", () => {
  it("groups a marquee drag into one step", () => {
    useWorkspace.setState({ past: [], future: [] });
    const { batchEdit, moveNode } = useWorkspace.getState();

    batchEdit("Move 3 tracks", () => {
      moveNode("node-awake", 11, 11);
      moveNode("node-glue", 22, 22);
      moveNode("node-opus", 33, 33);
    });

    const { past } = useWorkspace.getState();
    expect(past).toHaveLength(1);
    expect(past[0]).toMatchObject({ kind: "batch", label: "Move 3 tracks" });
    expect(past[0]!.reapply).toHaveLength(3);
  });

  it("reverts members in reverse order", () => {
    useWorkspace.setState({ past: [], future: [] });
    const { batchEdit, moveNode } = useWorkspace.getState();

    batchEdit("Move 2 tracks", () => {
      moveNode("node-awake", 11, 11);
      moveNode("node-glue", 22, 22);
    });

    const entry = useWorkspace.getState().past[0]!;
    expect(entry.revert.map((op) => (op.op === "moveNode" ? op.trackId : op.op))).toEqual([
      "trk-glue",
      "trk-awake",
    ]);
  });

  it("restores every member in one undo", () => {
    const nodes = useWorkspace.getState().nodes;
    const { batchEdit, moveNode } = useWorkspace.getState();

    batchEdit("Move 2 tracks", () => {
      moveNode("node-awake", 11, 11);
      moveNode("node-glue", 22, 22);
    });
    useWorkspace.getState().undo();

    expect(useWorkspace.getState().nodes).toEqual(nodes);
  });

  it("records nothing for a batch that changed nothing", () => {
    useWorkspace.setState({ past: [], future: [] });
    useWorkspace.getState().batchEdit("Move nothing", () => {});
    expect(useWorkspace.getState().past).toEqual([]);
  });

  it("folds a nested batch into the outermost one", () => {
    useWorkspace.setState({ past: [], future: [] });
    const { batchEdit, moveNode } = useWorkspace.getState();

    batchEdit("Outer", () => {
      moveNode("node-awake", 11, 11);
      batchEdit("Inner", () => {
        moveNode("node-glue", 22, 22);
      });
    });

    const { past } = useWorkspace.getState();
    expect(past).toHaveLength(1);
    expect(past[0]!.label).toBe("Outer");
    expect(past[0]!.reapply).toHaveLength(2);
  });
});

describe("refinement coalescing", () => {
  it("folds repeated refinements of one transition into a single step", () => {
    useWorkspace.setState({ past: [], future: [] });
    const { updateTransition } = useWorkspace.getState();

    updateTransition("tx-awake-afterglow", { bars: 16 });
    updateTransition("tx-awake-afterglow", { bars: 24 });
    updateTransition("tx-awake-afterglow", { bars: 32 });

    // One history step maps to exactly one server PATCH, which is why the
    // coalescing window equals the patch debounce.
    expect(useWorkspace.getState().past).toHaveLength(1);

    useWorkspace.getState().undo();
    const restored = useWorkspace
      .getState()
      .transitions.find((tx) => tx.id === "tx-awake-afterglow");
    const original = TRANSITIONS.find((tx) => tx.id === "tx-awake-afterglow");
    expect(restored?.bars).toBe(original?.bars);
  });

  it("keeps refinements of two different transitions apart", () => {
    useWorkspace.setState({ past: [], future: [] });
    const { updateTransition } = useWorkspace.getState();

    updateTransition("tx-awake-afterglow", { bars: 16 });
    updateTransition("tx-glue-losing-it", { bars: 16 });

    expect(useWorkspace.getState().past).toHaveLength(2);
  });
});

describe("the history and the message channel", () => {
  it("survives any amount of status traffic", () => {
    const { removeNode, moveNode } = useWorkspace.getState();
    removeNode("node-opus", "Opus");
    moveNode("node-glue", 5, 5);
    const { past, undoOffer } = useWorkspace.getState();

    const { announce, announceFailure, dismissMessage } = useWorkspace.getState();
    for (let i = 0; i < MESSAGE_CAP * 3; i += 1) announce(`chatter ${i}`);
    announceFailure("something unrelated failed");
    announce(null);
    for (const message of useWorkspace.getState().messages) dismissMessage(message.id);

    // The critique's bug: a "Grid shown" toast used to destroy the only undo.
    expect(useWorkspace.getState().past).toBe(past);
    expect(useWorkspace.getState().undoOffer).toBe(undoOffer);
    expect(useWorkspace.getState().undo()).toBeNull();
    expect(useWorkspace.getState().nodes.find((node) => node.id === "node-glue")).toMatchObject({
      x: NODES.find((node) => node.id === "node-glue")!.x,
    });
  });

  it("walks back several steps across graph and set edits, then forward again", () => {
    const start = useWorkspace.getState();
    const { removeNode, removeTransition, reorderSet, addTrackToSet } = useWorkspace.getState();
    removeNode("node-opus", "Opus");
    removeTransition("tx-awake-afterglow");
    reorderSet(0, 2);
    addTrackToSet("trk-the-less-i-know");
    const end = useWorkspace.getState();
    expect(end.past).toHaveLength(4);

    for (let i = 0; i < 4; i += 1) useWorkspace.getState().undo();
    expect(useWorkspace.getState().nodes).toEqual(start.nodes);
    expect(useWorkspace.getState().transitions).toEqual(start.transitions);
    expect(useWorkspace.getState().set).toEqual(start.set);

    for (let i = 0; i < 4; i += 1) useWorkspace.getState().redo();
    expect(useWorkspace.getState().nodes).toEqual(end.nodes);
    expect(useWorkspace.getState().transitions).toEqual(end.transitions);
    expect(useWorkspace.getState().set).toEqual(end.set);
  });
});

/* ------------------------------------------------------------- live mode -- */

/**
 * Undo against a server.
 *
 * The server is the source of truth, so every step here is a request, and
 * these assert the three things that can go wrong between a keypress and its
 * response: two steps racing on ids the server has not issued yet, a refusal
 * that must leave the workspace and the stacks as they were, and a conflict
 * that means the stacks no longer describe anything real.
 */
describe("undo and redo against the server", () => {
  const api = vi.mocked(graphApi);
  const sets = vi.mocked(setApi);

  /** The set as the server has it. */
  let server = { row: rowOfSet(ACTIVE_SET) };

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

  function nodeDto(id: string, trackId: string, x: number, y: number) {
    return { id, trackId, x, y } as unknown as Awaited<ReturnType<typeof graphApi.addNode>>;
  }

  function transitionDto(id: string, fromTrackId: string, toTrackId: string, technique: string) {
    return {
      id,
      fromTrackId,
      toTrackId,
      technique,
      tags: [],
      notes: null,
      score: 0.5,
      bars: null,
    } as unknown as Awaited<ReturnType<typeof graphApi.createTransition>>;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    api.removeNode.mockResolvedValue(undefined);
    api.deleteTransition.mockResolvedValue(undefined);
    api.saveLayout.mockImplementation(async () => useWorkspace.getState().graphVersion + 1);
    server = { row: rowOfSet(useWorkspace.getState().set) };
    sets.applySetEdits.mockImplementation((...sent) => editsRoute(server)(...sent));
    useWorkspace.setState({ source: "live", graphId: "g1", graphVersion: 1, setId: "s1" });
  });

  afterEach(async () => {
    await historySettled();
    await vi.runAllTimersAsync();
    vi.useRealTimers();
  });

  it("stages a re-placed node under a pending id until the server names it", async () => {
    useWorkspace.getState().removeNode("node-opus", "Opus");
    await vi.runAllTimersAsync();

    const post = deferred<Awaited<ReturnType<typeof graphApi.addNode>>>();
    api.addNode.mockReturnValueOnce(post.promise);
    useWorkspace.getState().undo();

    // The snapshot's id is the one the DELETE just retired. Showing it would
    // let a drag during the round trip write to a row that does not exist.
    const pending = useWorkspace.getState().nodes.find((node) => node.trackId === "trk-opus");
    expect(pending?.id.startsWith("pending-")).toBe(true);

    post.resolve(nodeDto("node-opus-2", "trk-opus", 700, -20));
    await historySettled();
    const placed = useWorkspace.getState().nodes.find((node) => node.trackId === "trk-opus");
    expect(placed?.id).toBe("node-opus-2");
    // And the stack moved with it, so a redo deletes the new row, not the old.
    useWorkspace.getState().redo();
    await historySettled();
    expect(api.removeNode).toHaveBeenLastCalledWith("g1", "node-opus-2");
  });

  it("runs quick steps one after another, each against the ids the last one left", async () => {
    const { moveNode, removeNode } = useWorkspace.getState();
    moveNode("node-opus", 10, 10);
    removeNode("node-opus", "Opus");
    await vi.runAllTimersAsync();
    api.saveLayout.mockClear();

    const post = deferred<Awaited<ReturnType<typeof graphApi.addNode>>>();
    api.addNode.mockReturnValueOnce(post.promise);
    // Two presses before the first response.
    useWorkspace.getState().undo();
    useWorkspace.getState().undo();
    // The second is waiting, not running against the pending id.
    expect(useWorkspace.getState().past).toHaveLength(1);

    post.resolve(nodeDto("node-opus-2", "trk-opus", 10, 10));
    await historySettled();
    await vi.runAllTimersAsync();

    expect(useWorkspace.getState().past).toHaveLength(0);
    expect(useWorkspace.getState().future).toHaveLength(2);
    expect(api.addNode).toHaveBeenCalledWith("g1", { trackId: "trk-opus", x: 10, y: 10 });
    // The move back was written against the server's new id.
    const positions = api.saveLayout.mock.calls.flatMap(([, , batch]) => [...batch]);
    expect(positions).toContainEqual({ id: "node-opus-2", x: 700, y: -20 });
    expect(positions.some((position) => position.id === "node-opus")).toBe(false);
  });

  it("rolls a refused undo back, keeps it on the stack, and says so until dismissed", async () => {
    const transitions = useWorkspace.getState().transitions;
    useWorkspace.getState().removeTransition("tx-awake-afterglow");
    await vi.runAllTimersAsync();
    const afterRemoval = useWorkspace.getState().transitions;

    api.createTransition.mockRejectedValueOnce(new ApiError("Failed to create transition", 422));
    useWorkspace.getState().undo();
    await historySettled();

    // Nothing the server refused is left on screen…
    expect(useWorkspace.getState().transitions).toEqual(afterRemoval);
    // …and the step is still there to take again.
    expect(useWorkspace.getState().past).toHaveLength(1);
    expect(useWorkspace.getState().future).toHaveLength(0);
    const failure = useWorkspace.getState().messages.at(-1);
    expect(failure).toMatchObject({ tone: "failure", transient: false });
    expect(failure?.message).toContain("Could not undo Remove");
    expect(failure?.message).toContain("Undo will try it again");

    // Recoverable: the same press works once the server does. It answers with
    // the note it was sent.
    api.createTransition.mockImplementationOnce(async ({ notes }) => ({
      ...transitionDto("tx-new", "trk-awake", "trk-afterglow", "long-blend"),
      notes: notes ?? null,
    }));
    api.updateTransition.mockResolvedValueOnce(
      transitionDto("tx-new", "trk-awake", "trk-afterglow", "long-blend"),
    );
    useWorkspace.getState().undo();
    await historySettled();
    const restored = useWorkspace.getState().transitions.find((tx) => tx.id === "tx-new");
    // The fields the API has no column for come back from the snapshot.
    const original = transitions.find((tx) => tx.id === "tx-awake-afterglow")!;
    expect(restored).toMatchObject({ bars: 32, fx: original.fx, notes: original.notes });
    expect(api.updateTransition).toHaveBeenCalledWith("tx-new", { bars: 32 });
  });

  it("drops the steps queued behind one the server refused", async () => {
    const { moveNode, removeNode } = useWorkspace.getState();
    moveNode("node-glue", 1, 1);
    removeNode("node-opus", "Opus");
    await vi.runAllTimersAsync();

    api.addNode.mockRejectedValueOnce(new ApiError("Failed to place track", 422));
    useWorkspace.getState().undo();
    useWorkspace.getState().undo();
    await historySettled();

    // The move was pressed on the assumption the removal would come back
    // first. It did not, so neither ran.
    expect(useWorkspace.getState().past).toHaveLength(2);
    expect(useWorkspace.getState().nodes.find((node) => node.id === "node-glue")).toMatchObject({
      x: 1,
      y: 1,
    });
  });

  it("reloads on a graph conflict, and says the history went with it", async () => {
    useWorkspace.getState().removeNode("node-opus", "Opus");
    await vi.runAllTimersAsync();

    api.addNode.mockRejectedValueOnce(new graphApi.GraphConflictError());
    api.getGraph.mockResolvedValueOnce({
      graph: { id: "g1", version: 9 },
      nodes: [],
      transitions: [],
    } as never);
    useWorkspace.getState().undo();
    await historySettled();

    const state = useWorkspace.getState();
    expect(state.graphVersion).toBe(9);
    expect(state.past).toEqual([]);
    expect(state.future).toEqual([]);
    // Losing the history is a failure the DJ has to read, not chatter.
    expect(state.messages.at(-1)).toMatchObject({ tone: "failure" });
    expect(state.messages.at(-1)?.message).toContain("Undo history was cleared");
  });

  it("undoes a set reorder with a write, not just a local swap", async () => {
    const items = useWorkspace.getState().set.items;
    useWorkspace.getState().reorderSet(0, 2);
    await vi.runAllTimersAsync();

    useWorkspace.getState().undo();
    await historySettled();

    expect(useWorkspace.getState().set.items).toEqual(items);
    expect(sets.applySetEdits).toHaveBeenCalledTimes(2);
    expect(server.row.songs.map(({ id }) => id)).toEqual(items.map(({ id }) => id));
  });
});

describe("a library too long to load whole", () => {
  const emptyGraph = { graphId: "g1", graphVersion: 1, nodes: [], transitions: [], nodeTracks: [] };

  it("is remembered from the first load, so the panel can keep saying so", () => {
    useWorkspace.getState().hydrateLive({
      graph: emptyGraph,
      tracks: TRACKS,
      set: null,
      libraryTruncated: true,
    });

    expect(useWorkspace.getState().libraryTruncated).toBe(true);
  });

  it("follows the latest read: an import that brings the list back in full clears it", () => {
    useWorkspace.setState({ libraryTruncated: true });
    useWorkspace.getState().replaceTracks(TRACKS, { truncated: false });
    expect(useWorkspace.getState().libraryTruncated).toBe(false);

    // And the reverse — the re-read after an import is a load like any other.
    useWorkspace.getState().replaceTracks(TRACKS, { truncated: true });
    expect(useWorkspace.getState().libraryTruncated).toBe(true);
  });
});

/* ---------------------------------------------------- multi-select place -- */

/**
 * Placing a library selection.
 *
 * Twelve tracks used to be twelve gestures and, worse, twelve Cmd-Zs. These
 * assert the three promises the batch makes: a track already on the canvas is
 * skipped and named rather than moved, the whole batch is one step in the
 * history, and against a server it is one request each way — so an undo can
 * never leave half the block behind.
 */
describe("placing several tracks at once", () => {
  const FILLERS = ["trk-fill-1", "trk-fill-2", "trk-fill-3"];
  const placements = (ids: readonly string[]) =>
    ids.map((trackId, index) => ({ trackId, x: index * 320, y: 600 }));

  it("places the unplaced tracks and reports the rest as skipped", () => {
    const before = useWorkspace.getState().nodes;
    const outcome = useWorkspace
      .getState()
      .addTracksToGraph(placements(["trk-opus", ...FILLERS]));

    expect(outcome).toEqual({ placed: FILLERS, skipped: ["trk-opus"], refused: null });
    const { nodes } = useWorkspace.getState();
    expect(nodes).toHaveLength(before.length + 3);
    // The track already there was not moved.
    expect(nodes.find((node) => node.trackId === "trk-opus")).toEqual(
      before.find((node) => node.trackId === "trk-opus"),
    );
    expect(nodes.filter((node) => node.trackId === "trk-opus")).toHaveLength(1);
  });

  it("selects the placed block on the canvas", () => {
    useWorkspace.getState().addTracksToGraph(placements(FILLERS));
    const state = useWorkspace.getState();
    expect(state.multiSelectedTrackIds).toEqual(FILLERS);
    expect(state.selectedTrackId).toBe(FILLERS[0]);
  });

  it("records one entry, and one undo removes every track it placed", () => {
    const before = useWorkspace.getState().nodes;
    const entry = recordOne(() => useWorkspace.getState().addTracksToGraph(placements(FILLERS)));
    expect(entry.kind).toBe("place-tracks");
    expect(entry.label).toBe("Place 3 tracks");

    useWorkspace.getState().undo();
    expect(useWorkspace.getState().nodes).toEqual(before);

    useWorkspace.getState().redo();
    expect(useWorkspace.getState().nodes.map((node) => node.trackId)).toEqual([
      ...before.map((node) => node.trackId),
      ...FILLERS,
    ]);
  });

  it("names a single track in the history label", () => {
    const entry = recordOne(() =>
      useWorkspace.getState().addTracksToGraph(placements(["trk-fill-1"])),
    );
    const title = TRACKS.find((track) => track.id === "trk-fill-1")!.title;
    expect(entry.label).toBe(`Place ${title}`);
  });

  it("does nothing, and records nothing, when every track is already placed", () => {
    useWorkspace.setState({ past: [] });
    const outcome = useWorkspace
      .getState()
      .addTracksToGraph(placements(["trk-opus", "trk-awake"]));
    expect(outcome).toEqual({ placed: [], skipped: ["trk-opus", "trk-awake"], refused: null });
    expect(useWorkspace.getState().past).toEqual([]);
  });

  it("refuses a batch over the limit with a sentence, and changes nothing", () => {
    const many = Array.from({ length: 201 }, (_, index) => `trk-fill-${index}`).filter((id) =>
      TRACKS.some((track) => track.id === id),
    );
    // Padded with ids the store has never seen: the limit is on the request,
    // not on what the demo library happens to hold.
    while (many.length < 201) many.push(`trk-extra-${many.length}`);
    const before = useWorkspace.getState().nodes;

    const outcome = useWorkspace.getState().addTracksToGraph(placements(many));
    expect(outcome.refused).toMatch(/at most 200/);
    expect(useWorkspace.getState().nodes).toBe(before);
  });

  it("ignores a track listed twice", () => {
    const outcome = useWorkspace
      .getState()
      .addTracksToGraph(placements(["trk-fill-1", "trk-fill-1"]));
    expect(outcome.placed).toEqual(["trk-fill-1"]);
    expect(
      useWorkspace.getState().nodes.filter((node) => node.trackId === "trk-fill-1"),
    ).toHaveLength(1);
  });

  describe("against the server", () => {
    const api = vi.mocked(graphApi);

    function nodeDtos(prefix: string, ids: readonly string[]) {
      return placements(ids).map(
        ({ trackId, x, y }) => ({ id: `${prefix}-${trackId}`, trackId, x, y }),
      ) as unknown as Awaited<ReturnType<typeof graphApi.addNodes>>;
    }

    beforeEach(() => {
      vi.clearAllMocks();
      useWorkspace.setState({ source: "live", graphId: "g1", graphVersion: 1, setId: "s1" });
    });

    afterEach(async () => {
      await historySettled();
    });

    it("sends the batch as one request and adopts the server's ids", async () => {
      api.addNodes.mockResolvedValueOnce(nodeDtos("srv", FILLERS));
      useWorkspace.getState().addTracksToGraph(placements(FILLERS));

      // Drawn at once, under pending ids.
      const pending = useWorkspace
        .getState()
        .nodes.filter((node) => FILLERS.includes(node.trackId));
      expect(pending.every((node) => node.id.startsWith("pending-"))).toBe(true);

      await vi.waitFor(() => expect(useWorkspace.getState().saveState).toBe("saved"));
      expect(api.addNodes).toHaveBeenCalledTimes(1);
      expect(api.addNodes).toHaveBeenCalledWith("g1", placements(FILLERS));
      expect(api.addNode).not.toHaveBeenCalled();
      const placed = useWorkspace
        .getState()
        .nodes.filter((node) => FILLERS.includes(node.trackId))
        .map((node) => node.id);
      expect(placed).toEqual(FILLERS.map((id) => `srv-${id}`));
    });

    it("undoes with one batch removal of the server's ids, and redoes with one batch place", async () => {
      api.addNodes.mockResolvedValueOnce(nodeDtos("srv", FILLERS));
      useWorkspace.getState().addTracksToGraph(placements(FILLERS));
      await vi.waitFor(() => expect(useWorkspace.getState().saveState).toBe("saved"));

      api.removeNodes.mockResolvedValueOnce(undefined);
      useWorkspace.getState().undo();
      await historySettled();
      expect(api.removeNodes).toHaveBeenCalledTimes(1);
      expect(api.removeNodes).toHaveBeenCalledWith(
        "g1",
        FILLERS.map((id) => `srv-${id}`),
      );
      expect(api.removeNode).not.toHaveBeenCalled();
      expect(
        useWorkspace.getState().nodes.some((node) => FILLERS.includes(node.trackId)),
      ).toBe(false);

      api.addNodes.mockResolvedValueOnce(nodeDtos("again", FILLERS));
      useWorkspace.getState().redo();
      await historySettled();
      expect(api.addNodes).toHaveBeenCalledTimes(2);
      expect(
        useWorkspace
          .getState()
          .nodes.filter((node) => FILLERS.includes(node.trackId))
          .map((node) => node.id),
      ).toEqual(FILLERS.map((id) => `again-${id}`));

      // And the stack followed the new ids, so the next undo removes them.
      api.removeNodes.mockResolvedValueOnce(undefined);
      useWorkspace.getState().undo();
      await historySettled();
      expect(api.removeNodes).toHaveBeenLastCalledWith(
        "g1",
        FILLERS.map((id) => `again-${id}`),
      );
    });

    it("takes the whole block back and says so when the server refuses", async () => {
      const before = useWorkspace.getState().nodes;
      api.addNodes.mockRejectedValueOnce(new ApiError("Track does not exist in this workspace", 404));
      useWorkspace.getState().addTracksToGraph(placements(FILLERS));

      await vi.waitFor(() => expect(useWorkspace.getState().nodes).toEqual(before));
      expect(useWorkspace.getState().past).toEqual([]);
      const failure = useWorkspace.getState().messages.at(-1);
      expect(failure).toMatchObject({ tone: "failure", transient: false });
      expect(failure?.message).toBe(
        "Could not place those 3 tracks. Track does not exist in this workspace.",
      );
    });

    it("refuses an undo while the batch is still saving, rather than guessing ids", async () => {
      let resolve!: (value: Awaited<ReturnType<typeof graphApi.addNodes>>) => void;
      api.addNodes.mockReturnValueOnce(new Promise((res) => (resolve = res)));
      useWorkspace.getState().addTracksToGraph(placements(FILLERS));

      expect(useWorkspace.getState().undo()).toMatch(/still saving/);
      expect(api.removeNodes).not.toHaveBeenCalled();

      resolve(nodeDtos("srv", FILLERS));
      await vi.waitFor(() => expect(useWorkspace.getState().saveState).toBe("saved"));
    });
  });
});
