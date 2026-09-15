import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ACTIVE_SET,
  NODES,
  TRACKS,
  TRANSITIONS,
} from "../lib/workspace-data.js";
import {
  HISTORY_LIMIT,
  MESSAGE_CAP,
  useWorkspace,
  type EditKind,
  type HistoryEntry,
} from "./workspace.js";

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
    ["replaceTracks", () => useWorkspace.getState().replaceTracks(TRACKS)],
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
