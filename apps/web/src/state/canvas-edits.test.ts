import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../lib/api.js";
import * as graphApi from "../lib/graph-api.js";
import { TRACKS, type WorkspaceTrack } from "../lib/workspace-data.js";
import { WRITE_LIMIT_MS, hasOpenWork, useWorkspace } from "./workspace.js";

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
 * The canvas over a connection that is slow, loses answers, or is overtaken by
 * another window.
 *
 * `graph-edits.test.ts` holds answers back; here a request can also be late on
 * the way there, so that a later one is done first, and an answer can be lost
 * after the server has done what was asked. The server is as strict as the real
 * one about the two things that matter for it: a layout is only taken for the
 * version it was made against, and holds 500 positions at the most.
 */

/* -------------------------------------------------------------- server -- */

type Request =
  | "addNode"
  | "addNodes"
  | "removeNode"
  | "removeNodes"
  | "saveLayout"
  | "getGraph"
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

let version = 1;
let placed: NodeRow[] = [];
let mixes: MixRow[] = [];
let made = 0;

/** A request the server has been sent. It may not have got there yet. */
interface Call {
  readonly name: Request;
  /** It gets there, and what it asks for is done. */
  readonly arrive: () => void;
  /** The answer, or the refusal, gets back. It has arrived by then. */
  readonly answer: () => Promise<void>;
  /** It is refused without having been looked at. */
  readonly refuse: (error?: Error) => Promise<void>;
  /** The connection is gone: nothing is heard of it again. */
  readonly lose: () => void;
}

/** The requests that are still open, oldest first. */
let open: Call[] = [];
/** Every request there has been, with how many rows it was about. */
let sent: { readonly name: Request; readonly rows: number }[] = [];
/** Answers each request as it comes in. */
let isAnswering = false;

const missing = (what: string) => new ApiError(`${what} not found`, 404);

function serve<Args extends unknown[]>(
  mock: unknown,
  name: Request,
  work: (...args: Args) => unknown,
  rowsOf: (...args: Args) => number = () => 1,
): void {
  const api = mock as { mockImplementation: (run: (...args: Args) => Promise<unknown>) => void };
  api.mockImplementation((...args) => {
    sent.push({ name, rows: rowsOf(...args) });
    let outcome: { readonly end: () => Promise<unknown> } | null = null;
    const arrive = () => {
      if (outcome !== null) return outcome;
      try {
        const answer = structuredClone(work(...args));
        outcome = { end: () => Promise.resolve(answer) };
      } catch (error) {
        outcome = { end: () => Promise.reject(error as Error) };
      }
      return outcome;
    };
    if (isAnswering) return arrive().end();
    return new Promise((resolve, reject) => {
      const close = () => (open = open.filter((other) => other !== call));
      const call: Call = {
        name,
        arrive: () => void arrive(),
        answer: async () => {
          close();
          arrive().end().then(resolve, reject);
          await flush();
        },
        refuse: async (error = new ApiError("The server said no.", 500)) => {
          close();
          reject(error);
          await flush();
        },
        lose: close,
      };
      open.push(call);
    });
  });
}

function request(name: Request): Call {
  const call = open.find((candidate) => candidate.name === name);
  if (call === undefined) {
    throw new Error(`No ${name} is open, only: ${open.map((other) => other.name).join()}`);
  }
  return call;
}

/** The request gets there and is done, and the answer never gets back. */
function loseAnswer(name: Request): void {
  const call = request(name);
  call.arrive();
  call.lose();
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
  if (!ids.every((id) => placed.some((node) => node.id === id))) throw missing("Node");
  placed = placed.filter((node) => !ids.includes(node.id));
}

function layOut(expected: number, positions: readonly graphApi.NodePosition[]): number {
  if (positions.length < 1 || positions.length > 500) {
    throw new ApiError("Request validation failed", 400);
  }
  if (expected !== version) throw new graphApi.GraphConflictError();
  for (const { id, x, y } of positions) {
    const node = placed.find((row) => row.id === id);
    if (node !== undefined) Object.assign(node, { x, y });
  }
  version += 1;
  return version;
}

function mixRow(id: string): MixRow {
  const row = mixes.find((mix) => mix.id === id && !mix.isDeleted);
  if (row === undefined) throw missing("Transition");
  return row;
}

const mixDto = (row: MixRow) => ({ ...row, tags: [], score: 0.5 });

function serveEverything(): void {
  const api = vi.mocked(graphApi);
  serve(api.addNode, "addNode", (_graph, input: NodeRow) => place(input));
  serve(
    api.addNodes,
    "addNodes",
    (_graph, nodes: NodeRow[]) => nodes.map(place),
    (_graph, nodes) => nodes.length,
  );
  serve(api.removeNode, "removeNode", (_graph, id: string) => takeOff([id]));
  serve(
    api.removeNodes,
    "removeNodes",
    (_graph, ids: string[]) => takeOff(ids),
    (_graph, ids) => ids.length,
  );
  serve(
    api.saveLayout,
    "saveLayout",
    (_graph, expected: number, positions: graphApi.NodePosition[]) => layOut(expected, positions),
    (_graph, _expected, positions) => positions.length,
  );
  serve(api.getGraph, "getGraph", () => ({
    graph: { id: "g1", version },
    nodes: placed.map((node) => ({
      ...node,
      track: { id: node.trackId, title: `Song ${node.trackId.toUpperCase()}`, artists: [], tags: [] },
    })),
    transitions: mixes.filter((mix) => !mix.isDeleted).map(mixDto),
  }));
  serve(api.createTransition, "createTransition", (input: Partial<MixRow>) => {
    const { fromTrackId = "", toTrackId = "", technique = "blend", notes = null } = input;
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
  });
  serve(api.updateTransition, "updateTransition", (id: string, patch: Partial<MixRow>) =>
    mixDto(Object.assign(mixRow(id), patch)),
  );
  serve(api.deleteTransition, "deleteTransition", (id: string) => {
    mixRow(id).isDeleted = true;
  });
}

/** What another window does to the graph. A layout it saves has a version of its own. */
function inAnotherWindow(trackId: string, x: number, y: number): void {
  layOut(version, [{ id: placed.find((node) => node.trackId === trackId)!.id, x, y }]);
}

/* ----------------------------------------------------------- workspace -- */

const state = () => useWorkspace.getState();

async function flush(): Promise<void> {
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
}
const wait = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
/** Until a layout that is to be saved has been sent. */
const pause = () => wait(700);

/** Answers what is open and all that follows from it, the oldest first or the newest. */
async function answerAll(from: "oldest" | "newest" = "oldest"): Promise<void> {
  if (from === "newest") for (const call of [...open].reverse()) call.arrive();
  while (open.length > 0) await open[0]!.answer();
  isAnswering = true;
  await wait(5_000);
  isAnswering = false;
}

const track = (id: string): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  title: `Song ${id.toUpperCase()}`,
  source: "local",
  isDemo: false,
});

const nodeOf = (trackId: string) => state().nodes.find((node) => node.trackId === trackId);
const drag = (trackId: string, x: number, y: number) => {
  state().moveNode(nodeOf(trackId)!.id, x, y);
};

const spell = (rows: readonly NodeRow[]) =>
  rows
    .map(({ id, trackId, x, y }) => `${trackId} ${x},${y} ${id}`)
    .sort()
    .join("\n");
/** The songs with where they are: "a 40,40". */
const onScreen = () =>
  state()
    .nodes.map(({ trackId, x, y }) => `${trackId} ${x},${y}`)
    .sort();

const labels = () => state().past.map((entry) => entry.label);
const said = () => state().messages.map((message) => message.message);
const failures = () =>
  state()
    .messages.filter((message) => message.tone === "failure")
    .map((message) => message.message);

/** Screen and server have the same songs, in the same places, and it is known. */
function expectAgreement(run = ""): void {
  expect(spell(state().nodes), run).toBe(spell(placed));
  const mixesHere = state().transitions.map(({ id, technique, bars }) => `${id} ${technique} ${bars}`);
  const mixesThere = mixes
    .filter((mix) => !mix.isDeleted)
    .map(({ id, technique, bars }) => `${id} ${technique} ${bars}`);
  expect(mixesHere.sort(), run).toEqual(mixesThere.sort());
  expect(hasOpenWork(), run).toBe(false);
  expect(state().saveState, run).toBe("saved");
}

/** A live workspace with these songs on its canvas, in a row, and others beside it. */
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
    graphVersion: version,
    setId: "s1",
    tracks: [...new Set([...trackIds, "a", "b", "c", "d", "e"])].map(track),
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

/** Every moment "Saved" was said with something still open. */
let lies: string[] = [];
let stopWatching = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  version = 1;
  placed = [];
  mixes = [];
  open = [];
  sent = [];
  isAnswering = false;
  serveEverything();
  lies = [];
  stopWatching = useWorkspace.subscribe(({ source, saveState }) => {
    if (source !== "live" || saveState !== "saved") return;
    const writes = open.filter(({ name }) => name !== "getGraph");
    if (writes.length > 0) lies.push(writes.map(({ name }) => name).join());
  });
});

afterEach(async () => {
  await answerAll();
  stopWatching();
  useWorkspace.setState({ source: "demo", graphId: null, setId: null });
  vi.useRealTimers();
});

/* --------------------------------------------------------------- tests -- */

describe("a layout that was saved and not answered for", () => {
  it("keeps what has been dragged since, and the steps back", async () => {
    openGraph(["a", "b"]);
    drag("a", 40, 40);
    await pause();
    loseAnswer("saveLayout");
    drag("b", 500, 90);
    await wait(WRITE_LIMIT_MS);
    await answerAll();

    expect(onScreen()).toEqual(["a 40,40", "b 500,90"]);
    expectAgreement();
    expect(labels()).toEqual(["Move Song A", "Move Song B"]);
    expect(said().join()).not.toContain("another window");
    expect(lies).toEqual([]);
  });

  it("is sent again when the server never had it", async () => {
    openGraph(["a", "b"]);
    drag("a", 40, 40);
    await pause();
    request("saveLayout").lose();
    drag("b", 500, 90);
    await wait(WRITE_LIMIT_MS);
    await answerAll();

    expect(onScreen()).toEqual(["a 40,40", "b 500,90"]);
    expectAgreement();
    expect(labels()).toEqual(["Move Song A", "Move Song B"]);
  });

  it("is known for its own when it gets there after the graph was read", async () => {
    openGraph(["a", "b"]);
    drag("a", 40, 40);
    await pause();
    const late = request("saveLayout");
    drag("b", 500, 90);
    await wait(WRITE_LIMIT_MS);
    // Read as it was, and only then does the first one get there.
    await request("getGraph").answer();
    late.arrive();
    await answerAll();

    expect(onScreen()).toEqual(["a 40,40", "b 500,90"]);
    expectAgreement();
    expect(labels()).toEqual(["Move Song A", "Move Song B"]);
    expect(said().join()).not.toContain("another window");
  });

  it("can be lost twice", async () => {
    openGraph(["a", "b"]);
    drag("a", 40, 40);
    await pause();
    loseAnswer("saveLayout");
    drag("a", 60, 60);
    await wait(WRITE_LIMIT_MS);
    if (open.some(({ name }) => name === "getGraph")) await request("getGraph").answer();
    await pause();
    loseAnswer("saveLayout");
    drag("b", 500, 90);
    await wait(WRITE_LIMIT_MS);
    await answerAll();

    expect(onScreen()).toEqual(["a 60,60", "b 500,90"]);
    expectAgreement();
    expect(labels()).toEqual(["Move Song A", "Move Song A", "Move Song B"]);
  });

  it("goes back where a step has put it back meanwhile", async () => {
    openGraph(["a", "b"]);
    drag("a", 40, 40);
    await pause();
    loseAnswer("saveLayout");
    state().undo();
    await wait(WRITE_LIMIT_MS);
    await answerAll();

    expect(onScreen()).toEqual(["a 0,0", "b 320,0"]);
    expectAgreement();
    expect(state().future.map((entry) => entry.label)).toEqual(["Move Song A"]);
  });

  it("does not write over what another window has done since", async () => {
    openGraph(["a", "b"]);
    drag("a", 40, 40);
    await pause();
    loseAnswer("saveLayout");
    inAnotherWindow("a", 900, 900);
    await wait(WRITE_LIMIT_MS);
    await answerAll();

    expect(onScreen()).toEqual(["a 900,900", "b 320,0"]);
    expectAgreement();
    expect(said().join()).toContain("changed in another window");
  });

  it("does not write over it when the server never had this one", async () => {
    openGraph(["a", "b"]);
    drag("a", 40, 40);
    await pause();
    request("saveLayout").lose();
    inAnotherWindow("b", 900, 900);
    await wait(WRITE_LIMIT_MS);
    await answerAll();

    expect(onScreen()).toEqual(["a 0,0", "b 900,900"]);
    expectAgreement();
    expect(said().join()).toContain("changed in another window");
  });
});

describe("a graph that is read again while songs are going on and off the canvas", () => {
  /** Another window has laid out the graph, so the layout from here is refused. */
  const overtake = async () => {
    inAnotherWindow("a", 0, 700);
    drag("a", 40, 40);
    await pause();
    await request("saveLayout").answer();
  };

  const placings: [string, Request, () => void][] = [
    ["placed", "addNode", () => state().addTrackToGraph("c", 640, 0)],
    [
      "placed with others",
      "addNodes",
      () =>
        void state().addTracksToGraph([
          { trackId: "c", x: 640, y: 0 },
          { trackId: "d", x: 960, y: 0 },
        ]),
    ],
    ["placed with a mix", "addNodes", () => void state().createTransition("b", "c", "blend")],
  ];
  it.each(placings)("keeps a song that is being %s", async (_how, name, add) => {
    openGraph(["a", "b"]);
    add();
    await flush();
    if (open[0]?.name === "createTransition") await request("createTransition").answer();
    await overtake();
    // Read before the song has got there.
    await request("getGraph").answer();
    expect(nodeOf("c")).toBeDefined();
    await request(name).answer();
    await answerAll();

    expect(nodeOf("c")).toBeDefined();
    expect(nodeOf("a")).toMatchObject({ x: 0, y: 700 });
    expectAgreement();
    expect(lies).toEqual([]);
  });

  it("keeps one that got there while the graph was being read", async () => {
    openGraph(["a", "b"]);
    await overtake();
    request("getGraph").arrive();
    state().addTrackToGraph("c", 640, 0);
    await request("addNode").answer();
    expect(nodeOf("c")).toBeDefined();
    await request("getGraph").answer();
    await answerAll();

    expect(nodeOf("c")).toBeDefined();
    expectAgreement();
    expect(lies).toEqual([]);
  });

  it("has one song and not two when the read has it before the answer does", async () => {
    openGraph(["a", "b"]);
    state().addTrackToGraph("c", 640, 0);
    await overtake();
    request("addNode").arrive();
    await request("getGraph").answer();
    expect(state().nodes.filter((node) => node.trackId === "c")).toHaveLength(1);
    await request("addNode").answer();
    await answerAll();

    expect(state().nodes.filter((node) => node.trackId === "c")).toHaveLength(1);
    expectAgreement();
  });

  it("does not bring back a song that is being taken off", async () => {
    openGraph(["a", "b"]);
    state().removeNode("node-b", "Song B");
    await overtake();
    // Read before the removal has got there.
    await request("getGraph").answer();
    expect(nodeOf("b")).toBeUndefined();
    await request("removeNode").answer();
    await answerAll();

    expect(nodeOf("b")).toBeUndefined();
    expectAgreement();
    expect(lies).toEqual([]);
  });

  it("does not bring back several that are being taken off", async () => {
    openGraph(["a"]);
    state().addTracksToGraph([
      { trackId: "c", x: 640, y: 0 },
      { trackId: "d", x: 960, y: 0 },
    ]);
    await request("addNodes").answer();
    state().undo();
    await flush();
    await overtake();
    await request("getGraph").answer();
    expect(nodeOf("c")).toBeUndefined();
    await request("removeNodes").answer();
    await answerAll();

    expect(onScreen()).toEqual(["a 0,700"]);
    expectAgreement();
  });

  it("does not bring back one that went while the graph was being read", async () => {
    openGraph(["a", "b"]);
    await overtake();
    request("getGraph").arrive();
    state().removeNode("node-b", "Song B");
    await request("removeNode").answer();
    await request("getGraph").answer();
    await answerAll();

    expect(nodeOf("b")).toBeUndefined();
    expectAgreement();
  });

  it("shows a song again that the server would not take off", async () => {
    openGraph(["a", "b"]);
    state().removeNode("node-b", "Song B");
    await overtake();
    await request("getGraph").answer();
    await request("removeNode").refuse();
    await answerAll();

    expect(nodeOf("b")).toBeDefined();
    expectAgreement();
    expect(failures().join()).toContain("said no");
  });

  it("takes a song away again that the server would not place", async () => {
    openGraph(["a", "b"]);
    state().addTrackToGraph("c", 640, 0);
    await overtake();
    await request("getGraph").answer();
    await request("addNode").refuse();
    await answerAll();

    expect(nodeOf("c")).toBeUndefined();
    expectAgreement();
  });
});

describe("a song taken off the canvas and put straight back", () => {
  const recoveries: [string, () => void][] = [
    ["the toast's Undo", () => state().takeUndo()],
    ["Cmd-Z", () => void state().undo()],
    ["dropping it again", () => state().addTrackToGraph("b", 700, 70)],
    ["placing it with others", () => void state().addTracksToGraph([{ trackId: "b", x: 700, y: 70 }])],
    ["a mix that brings it along", () => void state().createTransition("a", "b", "cut")],
  ];

  it.each(recoveries)("is there after %s, whichever is done first", async (_how, putBack) => {
    openGraph(["a", "b"]);
    state().removeNode("node-b", "Song B");
    await flush();
    putBack();
    await flush();
    if (open.some(({ name }) => name === "createTransition")) {
      await request("createTransition").answer();
    }
    await answerAll("newest");

    expect(nodeOf("b")).toBeDefined();
    expect(placed.some((node) => node.trackId === "b")).toBe(true);
    expectAgreement();
    // And it can be dragged like any other.
    drag("b", 800, 80);
    await pause();
    await answerAll();
    expectAgreement();
    expect(nodeOf("b")).toMatchObject({ x: 800, y: 80 });
  });

  it("is there when the removal was done and never answered for", async () => {
    openGraph(["a", "b"]);
    state().removeNode("node-b", "Song B");
    await flush();
    state().takeUndo();
    await flush();
    loseAnswer("removeNode");
    await wait(WRITE_LIMIT_MS);
    await answerAll();

    expect(nodeOf("b")).toBeDefined();
    expectAgreement();
  });

  it("is shown as the server has it when the removal gets there after all", async () => {
    openGraph(["a", "b"]);
    state().removeNode("node-b", "Song B");
    await flush();
    state().takeUndo();
    await wait(WRITE_LIMIT_MS);
    // Given up on, so the song was asked for: and only then it is taken off.
    await answerAll("newest");

    expectAgreement();
  });

  it("is off in the end when that was what was done last", async () => {
    openGraph(["a", "b"]);
    state().removeNode("node-b", "Song B");
    await flush();
    state().takeUndo();
    await flush();
    state().removeNode(nodeOf("b")!.id, "Song B");
    await flush();
    await answerAll("newest");

    expect(nodeOf("b")).toBeUndefined();
    expectAgreement();
  });

  it("is put back when several were taken off as one", async () => {
    openGraph(["a"]);
    state().addTracksToGraph([
      { trackId: "c", x: 640, y: 0 },
      { trackId: "d", x: 960, y: 0 },
    ]);
    await request("addNodes").answer();
    state().undo();
    await flush();
    state().addTrackToGraph("c", 700, 70);
    await flush();
    await answerAll("newest");

    expect(state().nodes.map((node) => node.trackId).sort()).toEqual(["a", "c"]);
    expectAgreement();
  });

  it("does not wait for the removal of another song", async () => {
    openGraph(["a", "b"]);
    state().removeNode("node-b", "Song B");
    state().addTrackToGraph("c", 640, 0);
    await flush();
    expect(open.map(({ name }) => name)).toEqual(["removeNode", "addNode"]);
  });
});

describe("a layout the server will not have", () => {
  const many = (count: number) => Array.from({ length: count }, (_, index) => `t${index}`);

  it("is sent in parts when it is more than one request may carry", async () => {
    openGraph(many(1_100));
    state().batchEdit("Move 1100 tracks", () => {
      for (const trackId of many(1_100)) drag(trackId, 5_000 + nodeOf(trackId)!.x, 50);
    });
    await pause();
    await answerAll();

    const layouts = sent.filter(({ name }) => name === "saveLayout");
    expect(layouts.map(({ rows }) => rows)).toEqual([500, 500, 100]);
    expect(placed.every((node) => node.y === 50)).toBe(true);
    expectAgreement();
    expect(failures()).toEqual([]);
  });

  it("is given up on, and what was not saved is said once", async () => {
    openGraph(["a", "b"]);
    drag("a", 40, 40);
    await pause();
    await request("saveLayout").refuse(new ApiError("Request validation failed", 400));
    await wait(10_000);
    expect(sent.filter(({ name }) => name === "saveLayout")).toHaveLength(1);
    await answerAll();

    expect(failures()).toHaveLength(1);
    expect(failures()[0]).toContain("Song A");
    // It says where the song is, and that is where it is.
    expect(onScreen()).toEqual(["a 0,0", "b 320,0"]);
    // Nor is there a step back from where it never was.
    expect(labels()).toEqual([]);
    expectAgreement();
  });

  it("leaves the steps to where the songs did get to", async () => {
    openGraph(["a", "b"]);
    drag("a", 40, 0);
    await pause();
    await request("saveLayout").answer();
    drag("a", 40, 60);
    drag("b", 320, 60);
    await pause();
    await request("saveLayout").refuse(new ApiError("Request validation failed", 400));
    await answerAll();

    expect(failures()[0]).toContain("2 songs");
    expect(onScreen()).toEqual(["a 40,0", "b 320,0"]);
    expect(labels()).toEqual(["Move Song A"]);
    expectAgreement();
    state().undo();
    await pause();
    await answerAll();
    expect(onScreen()).toEqual(["a 0,0", "b 320,0"]);
    expectAgreement();
  });

  it("is over when the graph cannot be read either, once it can be", async () => {
    openGraph(["a", "b"]);
    drag("a", 40, 40);
    await pause();
    await request("saveLayout").refuse(new ApiError("Not signed in", 401));
    await request("getGraph").refuse(new ApiError("Not signed in", 401));
    expect(failures()).toHaveLength(1);
    expect(hasOpenWork()).toBe(true);
    await answerAll();

    expect(sent.filter(({ name }) => name === "saveLayout")).toHaveLength(1);
    expect(onScreen()).toEqual(["a 0,0", "b 320,0"]);
    expectAgreement();
  });

  it("does not take with it what has been dragged since", async () => {
    openGraph(["a", "b"]);
    drag("a", 40, 40);
    await pause();
    drag("b", 500, 90);
    await request("saveLayout").refuse(new ApiError("Request validation failed", 400));
    await pause();
    await answerAll();

    expect(onScreen()).toEqual(["a 0,0", "b 500,90"]);
    expectAgreement();
  });

  it("is tried again while the server is only out of order, and said once", async () => {
    openGraph(["a", "b"]);
    drag("a", 40, 40);
    for (let turn = 0; turn < 4; turn += 1) {
      await wait(30_000);
      await request("saveLayout").refuse();
    }
    expect(hasOpenWork()).toBe(true);
    expect(failures()).toHaveLength(1);
    await wait(30_000);
    await answerAll();

    expect(onScreen()).toEqual(["a 40,40", "b 320,0"]);
    expectAgreement();
  });
});
