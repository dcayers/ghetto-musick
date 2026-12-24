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
  /** When it was sent. */
  readonly at: number;
  /** It gets there, and what it asks for is done. */
  readonly arrive: () => void;
  /** The answer, or the refusal, gets back. It has arrived by then. */
  readonly answer: () => Promise<void>;
  /** It is refused without having been looked at. One that has arrived is not. */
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
/** What has been done and sent, for a run that goes wrong. */
let did: string[] = [];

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
    did.push(`  ${name} ${JSON.stringify(args)}`);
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
        at: Date.now(),
        arrive: () => void arrive(),
        answer: async () => {
          close();
          arrive().end().then(resolve, reject);
          await flush();
        },
        refuse: async (error = new ApiError("The server said no.", 500)) => {
          if (outcome !== null) throw new Error(`${name} has been done already`);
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
  serve(api.updateTransition, "updateTransition", (id: string, patch: Partial<MixRow>) => {
    const row = mixRow(id);
    const { technique = row.technique } = patch;
    const other = mixes.find(
      (mix) =>
        mix !== row &&
        mix.fromTrackId === row.fromTrackId &&
        mix.toTrackId === row.toTrackId &&
        mix.technique === technique,
    );
    if (other?.isDeleted === false) throw new graphApi.TransitionConflictError();
    mixes = mixes.filter((mix) => mix !== other);
    return mixDto(Object.assign(row, patch));
  });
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
  mixes = [];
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

/** Every moment "Saved" was said with something still open, and not given up on. */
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
  did = [];
  isAnswering = false;
  serveEverything();
  lies = [];
  stopWatching = useWorkspace.subscribe(({ source, saveState }) => {
    if (source !== "live" || saveState !== "saved") return;
    const writes = open.filter(
      ({ name, at }) => name !== "getGraph" && Date.now() - at < WRITE_LIMIT_MS,
    );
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

/** What the runs of edits further down have found, one at a time. */
describe("a song that has gone and come back", () => {
  it("can still be moved back when putting it back was refused at first", async () => {
    openGraph(["a", "b"]);
    drag("a", 60, 60);
    await pause();
    await answerAll();
    state().removeNode("node-a");
    await answerAll();
    state().takeUndo();
    state().removeNode(nodeOf("a")!.id);
    await request("addNode").refuse();
    await answerAll();

    state().undo();
    await answerAll();
    expect(onScreen()).toEqual(["a 60,60", "b 320,0"]);
    expectAgreement();
    state().undo();
    await pause();
    await answerAll();
    expect(onScreen()).toEqual(["a 0,0", "b 320,0"]);
    expectAgreement();
  });

  it("is taken off with others that were not wanted, though one is gone already", async () => {
    openGraph([]);
    void state().addTracksToGraph(["a", "b"].map((trackId) => ({ trackId, x: 0, y: 0 })));
    await flush();
    for (const { id } of state().nodes) state().removeNode(id);
    request("addNodes").arrive();
    // Gone some other way by the time the two are to be deleted.
    placed = placed.filter(({ trackId }) => trackId !== "a");
    await answerAll();

    expect(onScreen()).toEqual([]);
    expectAgreement();
    expect(failures()).toEqual([]);
  });

  it("is on screen when the server would not say whether it is gone", async () => {
    openGraph(["a"]);
    state().addTrackToGraph("b", 40, 40);
    await flush();
    state().removeNode(nodeOf("b")!.id);
    await request("addNode").answer();
    request("removeNode").lose();
    await wait(WRITE_LIMIT_MS);
    await answerAll();

    expect(onScreen()).toEqual(["a 0,0", "b 40,40"]);
    expectAgreement();
  });

  it("is not lost sight of when an answer comes in the middle of a reload", async () => {
    openGraph(["a", "b"]);
    state().removeNode("node-b");
    await wait(WRITE_LIMIT_MS);
    // Given up on and shown again, and then the graph changes somewhere else.
    await request("getGraph").answer();
    expect(onScreen()).toEqual(["a 0,0", "b 320,0"]);
    inAnotherWindow("a", 10, 10);
    drag("a", 50, 50);
    await pause();
    await request("saveLayout").answer();
    request("getGraph").arrive();
    await request("removeNode").answer();
    await answerAll();

    expect(onScreen()).toEqual(["a 10,10"]);
    expectAgreement();
  });

  it("is not back when the answer comes while the canvas is read again", async () => {
    openGraph(["a", "b"]);
    state().removeNode("node-b");
    await wait(WRITE_LIMIT_MS);
    request("getGraph").arrive();
    await request("removeNode").answer();
    await answerAll();

    expect(onScreen()).toEqual(["a 0,0"]);
    expectAgreement();
  });

  it("is saved where a step leaves it, which is not where it once was", async () => {
    openGraph(["a", "b"]);
    drag("b", 500, 0);
    drag("a", 0, 90);
    await pause();
    await answerAll();
    state().removeNode("node-a");
    await answerAll();
    // Drawing a mix puts it back, and taking the mix out leaves it there.
    void state().createTransition("a", "b", "blend");
    await answerAll();
    state().undo();
    await request("deleteTransition").answer();
    await request("removeNodes").refuse();
    await answerAll();
    expect(onScreen()).toHaveLength(2);

    for (let steps = labels().length; steps > 0; steps -= 1) {
      state().undo();
      await pause();
      await answerAll();
      expectAgreement();
    }
  });

  it("does not come back with a reload when the server would not say that it was placed", async () => {
    openGraph(["a", "b"]);
    state().addTrackToGraph("c", 40, 40);
    await flush();
    loseAnswer("addNode");
    state().removeNode(nodeOf("c")!.id);
    await wait(WRITE_LIMIT_MS - 100);
    // Still to be saved when that is given up on, and refused for its version.
    inAnotherWindow("b", 10, 1_000);
    drag("a", 50, 50);
    await pause();
    await request("saveLayout").answer();
    await answerAll();

    expect(onScreen()).toEqual(["a 0,0", "b 10,1000"]);
    expectAgreement();
  });

  it("does not have another window's layout taken for the one that moved it", async () => {
    openGraph(["a", "b", "c"]);
    drag("a", 50, 50);
    await pause();
    request("saveLayout").lose();
    state().removeNode("node-a");
    await request("removeNode").answer();
    inAnotherWindow("c", 10, 1_000);
    await wait(WRITE_LIMIT_MS);
    await answerAll();

    expect(onScreen()).toEqual(["b 320,0", "c 10,1000"]);
    expectAgreement();
  });
});

/**
 * The same question of runs of edits nobody thought to write down: whatever the
 * connection does to them, the screen has to end as the server is.
 *
 * Each seed is a DJ working faster than the server, over a line on which
 * requests overtake each other and answers go missing, with now and then
 * somebody else at the same graph. A seed that fails here fails every time.
 */
describe("any run of edits to the canvas", () => {
  const SEEDS = 60;

  /** A small seeded generator (mulberry32), so that a run can be repeated. */
  function dice(seed: number) {
    let a = seed;
    const roll = () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
    return { chance: (odds: number) => roll() < odds, below: (n: number) => Math.floor(roll() * n) };
  }

  const TECHNIQUES = ["blend", "cut", "echo-out"] as const;
  const PAIRS = [["a", "b"], ["b", "c"], ["c", "d"], ["a", "b"]] as const;

  async function work(seed: number, { losses = 0, others = 0, refusals = 0 }): Promise<void> {
    const { chance, below } = dice(seed);
    openGraph(["a", "b"]);
    did = [];
    const hasArrived = new Set<Call>();
    const start = Date.now();
    for (let turn = 0; turn < 16; turn += 1) {
      const kind = below(12);
      const node = state().nodes[below(state().nodes.length)];
      const mix = state().transitions[below(state().transitions.length)];
      const trackId = "abcde"[below(5)]!;
      const at = [below(20) * 10, below(20) * 10] as const;
      if (kind === 0) state().addTrackToGraph(trackId, ...at);
      else if (kind === 1) {
        void state().addTracksToGraph(
          [...new Set([trackId, "abcde"[below(5)]!])].map((id) => ({ trackId: id, x: at[0], y: at[1] })),
        );
      } else if (kind <= 3 && node) state().removeNode(node.id, node.trackId);
      else if (kind === 4) state().takeUndo();
      else if (kind === 5) state().undo();
      else if (kind === 6) state().redo();
      else if (kind <= 8 && node) state().moveNode(node.id, ...at);
      else if (kind === 9) {
        const [from, to] = PAIRS[below(PAIRS.length)]!;
        void state().createTransition(from, to, TECHNIQUES[below(3)]!);
      } else if (kind === 10 && mix) {
        const patch = chance(0.5) ? { bars: 1 + below(64) } : { technique: TECHNIQUES[below(3)]! };
        state().updateTransition(mix.id, patch);
      } else if (kind === 11 && mix) state().removeTransition(mix.id);
      const mixesNow = state().transitions.map((tx) => tx.technique).join();
      did.push(`${kind} at ${Date.now() - start}: ${onScreen().join(" ")} | ${mixesNow}`);

      if (chance(others) && placed.length > 0) {
        const theirs = placed[below(placed.length)]!;
        inAnotherWindow(theirs.trackId, below(20) * 10, 1_000);
        did.push(`${theirs.trackId} moved in another window`);
      }
      if (chance(0.4)) await flush();
      if (chance(0.4)) await pause();
      while (open.length > 0 && chance(0.6)) {
        const call = open[below(open.length)]!;
        if (chance(losses)) {
          // One that gets there when it has been given up on, and of which not
          // even a late answer comes, is one that nobody here can know about.
          const isGivenUpOn = Date.now() - call.at >= WRITE_LIMIT_MS;
          if (!isGivenUpOn && chance(0.5)) call.arrive();
          call.lose();
          did.push(`${call.name} lost`);
        } else if (!hasArrived.has(call) && chance(refusals)) {
          await call.refuse();
          did.push(`${call.name} refused`);
        } else if (Date.now() - call.at < WRITE_LIMIT_MS && chance(0.3)) {
          call.arrive();
          hasArrived.add(call);
          did.push(`${call.name} arrived`);
        } else {
          await call.answer();
          did.push(`${call.name} answered`);
        }
      }
      if (losses > 0 && chance(0.1)) await wait(WRITE_LIMIT_MS);
    }
    // What was lost is given up on, and all that follows from that is answered.
    isAnswering = true;
    while (open.length > 0) await open[0]!.answer();
    for (let minute = 0; minute < 6; minute += 1) await wait(WRITE_LIMIT_MS);
    // What another window has moved is seen when something is moved here.
    const [last] = state().nodes;
    if (others > 0 && last !== undefined) state().moveNode(last.id, last.x + 5, last.y);
    await wait(WRITE_LIMIT_MS);
    isAnswering = false;
    did.push(`said: ${said().join(" / ")}`);
  }

  it.each([
    ["when requests overtake each other", {}],
    ["when some are refused", { refusals: 0.3 }],
    ["when answers are lost", { losses: 0.25 }],
    ["when another window is at the same graph", { others: 0.25 }],
    ["when all of that happens", { losses: 0.15, others: 0.15, refusals: 0.15 }],
  ])("ends with the screen and the server saying the same %s", async (_when, how) => {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      await work(seed, how);
      const run = `seed ${seed}\n${did.join("\n")}`;
      expectAgreement(run);
      expect(state().nodes.filter(({ id }) => id.startsWith("pending-")), run).toEqual([]);
      if (Object.keys(how).length === 0) {
        expect(said().join(), run).not.toMatch(/another window|read again/);
      }

      // Every step that is still offered can be taken, and leaves the same on both sides.
      isAnswering = true;
      for (let steps = state().past.length; steps > 0; steps -= 1) {
        const label = labels().at(-1);
        state().undo();
        await wait(1_000);
        did.push(`undid ${label}: ${said().join(" / ")}`);
        expectAgreement(`seed ${seed}\n${did.join("\n")}`);
      }
      isAnswering = false;
      expect(lies, run).toEqual([]);
      useWorkspace.setState({ source: "demo", setId: null, graphId: null });
    }
  });
});
