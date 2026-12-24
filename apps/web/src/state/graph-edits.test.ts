import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../lib/api.js";
import * as graphApi from "../lib/graph-api.js";
import { NODE } from "../lib/placement-layout.js";
import { TRACKS, type WorkspaceTrack } from "../lib/workspace-data.js";
import { historySettled, useWorkspace } from "./workspace.js";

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

/**
 * Editing the graph faster than the server answers, and when it says no.
 *
 * The graph's half of `set-edits.test.ts`: a server that keeps the nodes and
 * the mixes itself, and whose reply to any one request can be held back or
 * turned into a refusal. The question each time is the same: do the screen,
 * the server and the undo stack still tell one story once everything has been
 * answered?
 */

/* -------------------------------------------------------------- server -- */

type Request =
  | "addNode"
  | "addNodes"
  | "removeNode"
  | "removeNodes"
  | "createTransition"
  | "updateTransition"
  | "deleteTransition";

interface NodeRow {
  id: string;
  trackId: string;
  x: number;
  y: number;
}

interface MixRow {
  id: string;
  fromTrackId: string;
  toTrackId: string;
  technique: string;
  bars: number | null;
  notes: string | null;
  isDeleted: boolean;
}

let placed: NodeRow[] = [];
let mixes: MixRow[] = [];
let made = 0;

/** What waits for the next request of each kind, oldest first. */
let held: { request: Request; refusal: Error | null; reply: Promise<void> }[] = [];
/** Lets every reply go, so that a test that failed halfway cannot hang the next. */
let releases: (() => void)[] = [];
/** Every request that arrived, in order. */
let arrived: string[] = [];

const REFUSED = new ApiError("The server said no.", 422);
const missing = (what: string) => new ApiError(`${what} not found`, 404);

/**
 * Keeps the reply to the next request of this kind back until the returned
 * function is called. A refused one changes nothing on the server; any other
 * has done its work by the time the reply is held.
 */
function hold(request: Request, refusal: Error | null = null): () => Promise<void> {
  let release!: () => void;
  held.push({ request, refusal, reply: new Promise((resolve) => (release = resolve)) });
  releases.push(release);
  return async () => {
    release();
    await flush();
  };
}

const refuse = (request: Request, refusal: Error = REFUSED) => void hold(request, refusal)();

async function serve<T>(request: Request, about: string, work: () => T): Promise<T> {
  arrived.push(`${request} ${about}`.trim());
  const index = held.findIndex((next) => next.request === request);
  const [next] = index === -1 ? [] : held.splice(index, 1);
  if (next?.refusal) {
    await next.reply;
    throw next.refusal;
  }
  const answer = work();
  await next?.reply;
  return answer;
}

/** One node per track: placing it again answers with the one there is. */
function place(input: { trackId: string; x: number; y: number }): NodeRow {
  const here = placed.find((node) => node.trackId === input.trackId);
  if (here !== undefined) return here;
  made += 1;
  const node = { id: `node-${made}`, trackId: input.trackId, x: input.x, y: input.y };
  placed.push(node);
  return node;
}

function takeOff(ids: readonly string[]): void {
  if (!ids.every((id) => placed.some((node) => node.id === id))) throw missing("Graph");
  placed = placed.filter((node) => !ids.includes(node.id));
}

function mixRow(id: string): MixRow {
  const row = mixes.find((mix) => mix.id === id && !mix.isDeleted);
  if (row === undefined) throw missing("Transition");
  return row;
}

const mixDto = (row: MixRow) => ({ ...row, tags: [], score: 0.5 }) as never;

function serveEverything(): void {
  const api = vi.mocked(graphApi);
  api.addNode.mockImplementation((_graph, input) =>
    serve("addNode", input.trackId, () => ({ ...place(input) }) as never),
  );
  api.addNodes.mockImplementation((_graph, nodes) =>
    serve("addNodes", nodes.map((node) => node.trackId).join(" "), () =>
      nodes.map((node) => ({ ...place(node) }) as never),
    ),
  );
  api.removeNode.mockImplementation((_graph, id) =>
    serve("removeNode", placed.find((node) => node.id === id)?.trackId ?? id, () => takeOff([id])),
  );
  api.removeNodes.mockImplementation((_graph, ids) =>
    serve("removeNodes", String(ids.length), () => takeOff(ids)),
  );
  api.saveLayout.mockImplementation(async (_graph, version) => version + 1);
  // As `GraphRepository.createTransition` has it: one row per pair and
  // technique, a live one untouched, a deleted one made anew.
  api.createTransition.mockImplementation((input) =>
    serve("createTransition", `${input.fromTrackId}${input.toTrackId}`, () => {
      const { fromTrackId, toTrackId, technique = "blend", notes = null } = input;
      const fresh = { bars: null, notes: notes === "" ? null : notes, isDeleted: false };
      const here = mixes.find(
        (mix) =>
          mix.fromTrackId === fromTrackId &&
          mix.toTrackId === toTrackId &&
          mix.technique === technique,
      );
      if (here !== undefined) return mixDto(here.isDeleted ? Object.assign(here, fresh) : here);
      made += 1;
      const row = { id: `mix-${made}`, fromTrackId, toTrackId, technique, ...fresh };
      mixes.push(row);
      return mixDto(row);
    }),
  );
  api.updateTransition.mockImplementation((id, patch) =>
    serve("updateTransition", id, () => mixDto(Object.assign(mixRow(id), patch))),
  );
  api.deleteTransition.mockImplementation((id) =>
    serve("deleteTransition", id, () => void (mixRow(id).isDeleted = true)),
  );
}

/* ----------------------------------------------------------- workspace -- */

const state = () => useWorkspace.getState();

/** Lets every reply that is not being held run its course. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
}

/** Lets the waits before a layout or a refinement is sent run out, too. */
async function settled(): Promise<void> {
  await flush();
  await historySettled();
  await vi.advanceTimersByTimeAsync(2_000);
  await flush();
}

const track = (id: string): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  title: `Song ${id.toUpperCase()}`,
  source: "local",
  isDemo: false,
});

const nodeOf = (trackId: string) => state().nodes.find((node) => node.trackId === trackId);

/** The songs on the canvas, in a settled order: "a b". */
const onScreen = () => state().nodes.map((node) => node.trackId).sort().join(" ");
/** Each mix with its length: "ab blend 32". */
const mixesOnScreen = () =>
  state()
    .transitions.map((tx) => `${tx.sourceTrackId}${tx.targetTrackId} ${tx.technique} ${tx.bars}`)
    .sort();

const labels = () => state().past.map((entry) => entry.label);
const failures = () =>
  state()
    .messages.filter((message) => message.tone === "failure")
    .map((message) => message.message);

/** Screen and server have the same rows under the same ids, with none half-made. */
function expectAgreement(): void {
  const byId = <Row extends { id: string }>(rows: Row[]) =>
    rows.sort((a, b) => a.id.localeCompare(b.id));
  expect(byId(state().nodes.map(({ id, trackId }) => ({ id, trackId })))).toEqual(
    byId(placed.map(({ id, trackId }) => ({ id, trackId }))),
  );
  expect(
    byId(
      state().transitions.map((tx) => ({
        id: tx.id,
        pair: `${tx.sourceTrackId}${tx.targetTrackId}`,
        technique: tx.technique,
        bars: tx.bars,
        notes: tx.notes,
      })),
    ),
  ).toEqual(
    byId(
      mixes
        .filter((mix) => !mix.isDeleted)
        .map((mix) => ({
          id: mix.id,
          pair: `${mix.fromTrackId}${mix.toTrackId}`,
          technique: mix.technique,
          bars: mix.bars,
          notes: mix.notes ?? "",
        })),
    ),
  );
}

/** A live workspace with songs a to e, and the ones named here on its canvas. */
function openGraph(trackIds: readonly string[]): void {
  placed = trackIds.map((trackId, index) => ({
    id: `node-${trackId}`,
    trackId,
    x: index * 320,
    y: 0,
  }));
  useWorkspace.setState({
    source: "live",
    graphId: "g1",
    graphVersion: 1,
    setId: "s1",
    tracks: ["a", "b", "c", "d", "e"].map(track),
    nodes: placed.map((node) => ({ ...node })),
    transitions: [],
    selectedTrackId: null,
    selectedTransitionId: null,
    multiSelectedTrackIds: [],
    saveState: "saved",
    messages: [],
    undoOffer: null,
    past: [],
    future: [],
  });
}

const undo = async () => {
  state().undo();
  await settled();
};
const redo = async () => {
  state().redo();
  await settled();
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  placed = [];
  mixes = [];
  held = [];
  releases = [];
  arrived = [];
  serveEverything();
});

afterEach(async () => {
  for (const release of releases) release();
  await settled();
  vi.useRealTimers();
  useWorkspace.setState({ source: "demo", graphId: null, setId: null });
});

/* --------------------------------------------------------------- tests -- */

describe("a song taken off the canvas before the server has answered for it", () => {
  /** Both ways a song can be on the canvas before it has a row. */
  const places: [string, Request, () => void][] = [
    ["on its own", "addNode", () => state().addTrackToGraph("b", 320, 0)],
    ["in a batch", "addNodes", () => void state().addTracksToGraph([{ trackId: "b", x: 320, y: 0 }])],
  ];
  /** Both ways to take the removal back. */
  const recoveries: [string, () => void][] = [
    ["the toast's Undo", () => state().takeUndo()],
    ["Cmd-Z", () => void state().undo()],
  ];

  for (const [how, request, add] of places) {
    it(`stays off when it was placed ${how}`, async () => {
      openGraph(["a"]);
      const answer = hold(request);
      add();
      state().removeNode(nodeOf("b")!.id, "Song B");
      await answer();
      await settled();

      expect(onScreen()).toBe("a");
      expectAgreement();
    });

    for (const [recovery, takeBack] of recoveries) {
      it(`comes back with ${recovery} when it was placed ${how}`, async () => {
        openGraph(["a"]);
        const answer = hold(request);
        add();
        state().removeNode(nodeOf("b")!.id, "Song B");
        takeBack();
        await flush();
        await answer();
        await settled();

        expect(onScreen()).toBe("a b");
        expectAgreement();
        expect(failures()).toEqual([]);
      });

      it(`comes back with ${recovery} after the answer, when it was placed ${how}`, async () => {
        openGraph(["a"]);
        const answer = hold(request);
        add();
        state().removeNode(nodeOf("b")!.id, "Song B");
        await answer();
        await settled();
        takeBack();
        await settled();

        expect(onScreen()).toBe("a b");
        expectAgreement();
      });

      it(`goes with the refusal after ${recovery}, when it was placed ${how}`, async () => {
        openGraph(["a"]);
        const answer = hold(request, REFUSED);
        add();
        state().removeNode(nodeOf("b")!.id, "Song B");
        takeBack();
        await flush();
        await answer();
        await settled();

        expect(onScreen()).toBe("a");
        expectAgreement();
        expect(failures()).toHaveLength(1);
      });
    }
  }
});

describe("a mix taken out before the server has answered for it", () => {
  it("comes back with Cmd-Z, with the length it had", async () => {
    openGraph(["a", "b"]);
    const answer = hold("createTransition");
    state().createTransition("a", "b", "blend");
    state().updateTransition(state().transitions[0]!.id, { bars: 32 });
    state().removeTransition(state().transitions[0]!.id);
    state().undo();
    await flush();
    await answer();
    await settled();

    expect(mixesOnScreen()).toEqual(["ab blend 32"]);
    expectAgreement();
    expect(failures()).toEqual([]);
  });
});

describe("a mix between songs that are not on the canvas", () => {
  const isFreeOf = (trackId: string) => {
    const node = nodeOf(trackId)!;
    return state().nodes.every(
      (other) =>
        other === node ||
        Math.abs(other.x - node.x) >= NODE.width ||
        Math.abs(other.y - node.y) >= NODE.height,
    );
  };

  it("puts the missing song beside the one it mixes with, on screen at once and then on the server", async () => {
    openGraph(["a"]);
    const answer = hold("createTransition");

    expect(state().createTransition("a", "b", "blend")).toEqual({ refused: null, placed: ["b"] });
    expect(onScreen()).toBe("a b");
    // To the right of the song it comes out of, the way an edge runs.
    expect(nodeOf("b")).toMatchObject({ x: 320, y: 0 });
    expect(state()).toMatchObject({
      selectedTransitionId: state().transitions[0]!.id,
      saveState: "saving",
    });

    // One that is refused must not leave a song behind, so the mix goes first.
    expect(arrived).toEqual(["createTransition ab"]);
    await answer();
    await settled();
    expect(arrived).toEqual(["createTransition ab", "addNodes b"]);
    expectAgreement();
    expect(placed.find((node) => node.trackId === "b")).toMatchObject({ x: 320, y: 0 });
    expect(state()).toMatchObject({
      selectedTransitionId: state().transitions[0]!.id,
      saveState: "saved",
    });
    expect(labels()).toEqual(["Draw Blend into Song B"]);
  });

  it("puts a song to the left of the one it leads into", () => {
    openGraph(["a"]);
    state().createTransition("b", "a", "blend");
    expect(nodeOf("b")).toMatchObject({ x: -320, y: 0 });
  });

  it("puts two missing songs side by side, on top of nothing", async () => {
    openGraph(["a"]);
    expect(state().createTransition("b", "c", "blend").placed).toEqual(["b", "c"]);
    expect(nodeOf("c")!.x - nodeOf("b")!.x).toBe(320);
    expect(nodeOf("c")!.y).toBe(nodeOf("b")!.y);
    expect([isFreeOf("b"), isFreeOf("c")]).toEqual([true, true]);
    await settled();
    expectAgreement();
  });

  it("goes round a song that is already in that place", () => {
    openGraph(["a", "c"]);
    state().createTransition("a", "b", "blend");
    expect(isFreeOf("b")).toBe(true);
    expect(nodeOf("c")).toMatchObject({ x: 320, y: 0 });
  });

  it("places nothing when both songs are there", async () => {
    openGraph(["a", "b"]);
    expect(state().createTransition("a", "b", "blend")).toEqual({ refused: null, placed: [] });
    await settled();
    expect(arrived).toEqual(["createTransition ab"]);
    expectAgreement();
  });

  it("is one step to undo and to redo, the mix and the song together", async () => {
    openGraph(["a"]);
    state().createTransition("a", "b", "blend");
    await settled();

    await undo();
    expect(onScreen()).toBe("a");
    expect(mixesOnScreen()).toEqual([]);
    expectAgreement();

    await redo();
    expect(onScreen()).toBe("a b");
    expect(nodeOf("b")).toMatchObject({ x: 320, y: 0 });
    expect(mixesOnScreen()).toEqual(["ab blend null"]);
    expectAgreement();

    await undo();
    expect(onScreen()).toBe("a");
    expectAgreement();
    expect(failures()).toEqual([]);
  });

  it("does the same in the demo, where nothing is sent", () => {
    openGraph(["a"]);
    useWorkspace.setState({ source: "demo", graphId: null });
    expect(state().createTransition("a", "b", "blend").placed).toEqual(["b"]);
    expect(onScreen()).toBe("a b");
    state().undo();
    expect([onScreen(), mixesOnScreen()]).toEqual(["a", []]);
    state().redo();
    expect([onScreen(), mixesOnScreen()]).toEqual(["a b", ["ab blend null"]]);
    expect(arrived).toEqual([]);
  });

  it("leaves neither the mix nor the song when the mix is refused", async () => {
    openGraph(["a"]);
    const answer = hold("createTransition", REFUSED);
    state().createTransition("a", "b", "blend");
    state().moveNode(nodeOf("b")!.id, 900, 900);
    await answer();
    await settled();

    expect(onScreen()).toBe("a");
    expect(mixesOnScreen()).toEqual([]);
    expect(arrived).toEqual(["createTransition ab"]);
    expectAgreement();
    // The move went with the song it was of.
    expect(labels()).toEqual([]);
    expect(failures()).toEqual(["The server said no."]);
    expect(state().saveState).toBe("saved");
  });

  it("keeps the mix when only the song is refused, and an undo then takes out just the mix", async () => {
    openGraph(["a"]);
    refuse("addNodes");
    state().createTransition("a", "b", "blend");
    await settled();

    expect(onScreen()).toBe("a");
    expect(mixesOnScreen()).toEqual(["ab blend null"]);
    expectAgreement();
    expect(failures()).toEqual([
      "The Blend into Song B is saved, but could not put Song B on the canvas. The server said no.",
    ]);

    await undo();
    expect(mixesOnScreen()).toEqual([]);
    await redo();
    expect(onScreen()).toBe("a");
    expect(mixesOnScreen()).toEqual(["ab blend null"]);
    expectAgreement();
    expect(failures()).toHaveLength(1);
  });

  it("keeps a song dragged while it was being placed where it was dragged to", async () => {
    openGraph(["a"]);
    const answer = hold("addNodes");
    state().createTransition("a", "b", "blend");
    await flush();
    state().moveNode(nodeOf("b")!.id, 40, 500);
    await answer();
    await settled();

    expect(nodeOf("b")).toMatchObject({ x: 40, y: 500 });
    expect(vi.mocked(graphApi).saveLayout).toHaveBeenCalledWith("g1", 1, [
      { id: nodeOf("b")!.id, x: 40, y: 500 },
    ]);
    expectAgreement();
  });

  it("still places the song when the mix is taken out before it was answered for", async () => {
    openGraph(["a"]);
    const answer = hold("createTransition");
    state().createTransition("a", "b", "blend");
    state().removeTransition(state().transitions[0]!.id);
    await answer();
    await settled();

    // Only the mix was taken out. The song is on the canvas, and stays there.
    expect(onScreen()).toBe("a b");
    expect(mixesOnScreen()).toEqual([]);
    expectAgreement();
  });

  it("puts everything back when the server refuses the whole undo", async () => {
    openGraph(["a"]);
    state().createTransition("a", "b", "blend");
    await settled();
    refuse("deleteTransition");
    await undo();

    expect(onScreen()).toBe("a b");
    expect(mixesOnScreen()).toEqual(["ab blend null"]);
    expectAgreement();
    expect(labels()).toEqual(["Draw Blend into Song B"]);
  });

  it("says so when an undo takes out the mix and cannot take the song off", async () => {
    openGraph(["a"]);
    state().createTransition("a", "b", "blend");
    await settled();
    refuse("removeNodes");
    await undo();

    expect(onScreen()).toBe("a b");
    expect(mixesOnScreen()).toEqual([]);
    expectAgreement();
    expect(failures()).toEqual([
      "Took the mix out, but could not take Song B off the canvas. The server said no.",
    ]);

    // What is left to do again is the mix.
    await redo();
    expect(onScreen()).toBe("a b");
    expect(mixesOnScreen()).toEqual(["ab blend null"]);
    expectAgreement();
  });

  it("says so when a redo puts back the mix and cannot place the song", async () => {
    openGraph(["a"]);
    state().createTransition("a", "b", "blend");
    await settled();
    await undo();
    refuse("addNodes");
    await redo();

    expect(onScreen()).toBe("a");
    expect(mixesOnScreen()).toEqual(["ab blend null"]);
    expectAgreement();
    expect(failures()).toEqual([
      "Put the mix back, but could not put Song B on the canvas. The server said no.",
    ]);

    await undo();
    expect(mixesOnScreen()).toEqual([]);
    expectAgreement();
  });

  it("puts nothing on the canvas for a repeat of a mix there is", async () => {
    openGraph(["a"]);
    state().createTransition("a", "b", "blend");
    await settled();
    state().removeNode(nodeOf("b")!.id, "Song B");
    await settled();
    arrived = [];

    expect(state().createTransition("a", "b", "blend")).toEqual({
      refused: "Those tracks are already connected with that technique.",
      placed: [],
    });
    expect(onScreen()).toBe("a");
    expect(arrived).toEqual([]);
  });
});

describe("undo and redo of a mix, which the server makes again under its old id", () => {
  it("can be done as often as the DJ likes", async () => {
    openGraph(["a", "b"]);
    state().createTransition("a", "b", "blend");
    await settled();
    const { id } = state().transitions[0]!;

    for (let round = 0; round < 2; round += 1) {
      await undo();
      expect(mixesOnScreen()).toEqual([]);
      await redo();
      expect(state().transitions.map((tx) => tx.id)).toEqual([id]);
    }
    state().updateTransition(id, { bars: 32 });
    await settled();
    state().removeTransition(id);
    await settled();
    await undo();
    expect(mixesOnScreen()).toEqual(["ab blend 32"]);
    await undo();
    expect(mixesOnScreen()).toEqual(["ab blend null"]);
    expectAgreement();
    expect(failures()).toEqual([]);
  });
});

describe("a mix another window has made in the meantime", () => {
  const theirs = () =>
    void mixes.push({
      id: "mix-theirs",
      fromTrackId: "a",
      toTrackId: "b",
      technique: "blend",
      bars: 16,
      notes: "theirs",
      isDeleted: false,
    });

  it("is shown with the length and the note it has", async () => {
    openGraph(["a", "b"]);
    theirs();
    state().createTransition("a", "b", "blend");
    await settled();
    expect(mixesOnScreen()).toEqual(["ab blend 16"]);
    expectAgreement();
  });

  it("takes what an undo puts back, on screen and on the server", async () => {
    openGraph(["a", "b"]);
    state().createTransition("a", "b", "blend");
    await settled();
    state().updateTransition(state().transitions[0]!.id, { bars: 32, notes: "mine" });
    await settled();
    state().removeTransition(state().transitions[0]!.id);
    await settled();
    mixes = [];
    theirs();
    await undo();
    expect(state().transitions[0]).toMatchObject({ bars: 32, notes: "mine" });
    expectAgreement();
  });
});

describe("the message about a song taken off the canvas", () => {
  it("counts the mixes that were drawn, not the ones the canvas never showed", async () => {
    openGraph(["a", "b", "c"]);
    state().createTransition("a", "b", "blend");
    state().createTransition("b", "c", "blend");
    await settled();
    state().removeNode(nodeOf("c")!.id, "Song C");
    await settled();

    state().removeNode(nodeOf("b")!.id, "Song B");
    expect(state().undoOffer?.message).toBe(
      "Removed Song B. Its 1 transition stay in the workspace.",
    );
    state().removeNode(nodeOf("a")!.id, "Song A");
    expect(state().undoOffer?.message).toBe("Removed Song A from the canvas.");
    await settled();
    // All of them are still there for a set to play.
    expect(mixesOnScreen()).toEqual(["ab blend null", "bc blend null"]);
    expectAgreement();
  });
});
