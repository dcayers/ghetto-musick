import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { adaptTransition } from "../lib/adapt.js";
import { ApiError } from "../lib/api.js";
import * as graphApi from "../lib/graph-api.js";
import { TRACKS, type WorkspaceTrack } from "../lib/workspace-data.js";
import {
  WRITE_LIMIT_MS,
  hasOpenWork,
  historySettled,
  timedRead,
  useWorkspace,
} from "./workspace.js";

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
 * Changing a mix faster than the server answers, and when it says no.
 *
 * The server is the one of `graph-edits.test.ts`, which also keeps to one mix
 * per pair and technique when a mix is changed. The question is the same as
 * there, asked of the technique, the length and the notes: do the screen, the
 * server and the undo stack still tell one story once everything has been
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
let held: {
  request: Request;
  /** Nothing is done, and this is the answer. */
  refusal: Error | null;
  /** It is done, and this comes back in place of an answer. */
  instead?: Error;
  reply: Promise<void>;
}[] = [];
/** Lets every reply go, so that a test that failed halfway cannot hang the next. */
let releases: (() => void)[] = [];
/** Every request that arrived, in order. */
let arrived: string[] = [];

/** What a random run does to each request: see "any run of changes". */
let fate: ((request: Request) => void) | null = null;
/** Changes to a mix that have been sent and not answered, by mix. */
const open = new Map<string, number>();
let mostOpen = 0;

const REFUSED = new ApiError("The server said no.", 422);
/** What comes back in place of an answer. Whether anything was done is not said. */
const GATEWAY = new ApiError("Bad gateway.", 502);
const DROPPED = new TypeError("Failed to fetch");
const TAKEN = new graphApi.TransitionConflictError();
const missing = (what: string) => new ApiError(`${what} not found`, 404);

/**
 * Keeps the reply to the next request of this kind back until the returned
 * function is called. A refused one changes nothing on the server; any other
 * has done its work by the time the reply is held.
 */
function hold(
  request: Request,
  refusal: Error | null = null,
  instead?: Error,
): () => Promise<void> {
  let release!: () => void;
  const reply = new Promise<void>((resolve) => (release = resolve));
  held.push({ request, refusal, ...(instead ? { instead } : {}), reply });
  releases.push(release);
  return async () => {
    release();
    await flush();
  };
}

const refuse = (request: Request, refusal: Error = REFUSED) => void hold(request, refusal)();

async function serve<T>(request: Request, about: string, work: () => T): Promise<T> {
  arrived.push(`${request} ${about}`.trim());
  fate?.(request);
  const index = held.findIndex((next) => next.request === request);
  const [next] = index === -1 ? [] : held.splice(index, 1);
  if (next?.refusal) {
    await next.reply;
    throw next.refusal;
  }
  const answer = work();
  await next?.reply;
  if (next?.instead) throw next.instead;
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

/** A copy, as an answer is: what happens to the row later is not in it. */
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
  api.saveLayout.mockImplementation(async (_graph, version, positions) => {
    for (const { id, x, y } of positions) {
      const node = placed.find((held) => held.id === id);
      if (node !== undefined) Object.assign(node, { x, y });
    }
    return version + 1;
  });
  api.getGraph.mockImplementation(async () => graphDto());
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
  // As `GraphRepository.updateTransition` has it: a live mix keeps its
  // technique to itself, and one that was deleted makes way.
  api.updateTransition.mockImplementation(async (id, patch) => {
    open.set(id, (open.get(id) ?? 0) + 1);
    mostOpen = Math.max(mostOpen, open.get(id)!);
    try {
      return await serve("updateTransition", `${id} ${JSON.stringify(patch)}`, () => {
        const row = mixRow(id);
        const { technique = row.technique } = patch;
        const other = mixes.find(
          (mix) =>
            mix !== row &&
            mix.fromTrackId === row.fromTrackId &&
            mix.toTrackId === row.toTrackId &&
            mix.technique === technique,
        );
        if (other?.isDeleted === false) throw TAKEN;
        mixes = mixes.filter((mix) => mix !== other);
        return mixDto(Object.assign(row, patch));
      });
    } finally {
      open.set(id, open.get(id)! - 1);
    }
  });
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

/** The mix from a to b that a test is about, 16 bars long to begin with. */
const mix = () => state().transitions.find((tx) => tx.id === "mix-ab")!;
const change = (patch: Parameters<ReturnType<typeof state>["updateTransition"]>[1]) =>
  state().updateTransition("mix-ab", patch);
/** What the server was told about mixes, in order: `{"bars":32}`. */
const changesSent = () =>
  arrived.flatMap((line) => (line.startsWith("updateTransition") ? [line.split(" ")[2]] : []));
/** Longer than the pause before a change is sent, and than what makes two edits one step. */
const pause = async () => {
  await vi.advanceTimersByTimeAsync(600);
  await flush();
};

/** Opens a graph with a mix from a to b, and any others named as "bc cut". */
function openMix(...others: string[]): void {
  openGraph(["a", "b", "c"]);
  mixes = [["mix-ab", "ab blend"], ...others.map((name) => [`mix-${name}`, name])].map(
    ([id, name]) => {
      const [pair, technique] = name!.split(" ");
      return {
        id: id!,
        fromTrackId: pair![0]!,
        toTrackId: pair![1]!,
        technique: technique!,
        bars: 16,
        notes: null,
        isDeleted: false,
      };
    },
  );
  useWorkspace.setState({ transitions: readMixes() });
}

/** The mixes as a read of the graph has them. */
const readMixes = () =>
  mixes.filter((row) => !row.isDeleted).map((row) => adaptTransition(mixDto(row)));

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

const trackDto = (id: string) => ({ id, title: `Song ${id.toUpperCase()}`, artists: [], tags: [] });
const graphDto = () =>
  ({
    graph: { id: "g1", version: 1 },
    nodes: placed.map((node) => ({ ...node, track: trackDto(node.trackId) })),
    transitions: mixes.filter((row) => !row.isDeleted).map(mixDto),
  }) as never;

/** What a return to the tab does: reads the graph, and shows it if nothing is open. */
async function readAgain(): Promise<void> {
  const { data, startedAt } = await timedRead(async () => ({
    graphId: "g1",
    graphVersion: 1,
    nodes: state().nodes,
    transitions: readMixes(),
    nodeTracks: [],
  }));
  state().refreshGraph(data, startedAt);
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
  fate = null;
  open.clear();
  mostOpen = 0;
  serveEverything();
});

afterEach(async () => {
  fate = null;
  for (const release of releases) release();
  await settled();
  vi.useRealTimers();
  useWorkspace.setState({ source: "demo", graphId: null, setId: null });
});

/* --------------------------------------------------------------- tests -- */

describe("a mix changed again while the server is still answering", () => {
  it("is as it was after Cmd-Z, on both sides", async () => {
    openMix();
    const answer = hold("updateTransition");
    change({ bars: 32 });
    await pause();
    expect(changesSent()).toEqual(['{"bars":32}']);

    state().undo();
    await flush();
    expect(mix().bars).toBe(16);
    await answer();
    await settled();

    expect(mixesOnScreen()).toEqual(["ab blend 16"]);
    expectAgreement();
    expect([labels(), failures()]).toEqual([[], []]);
    expect(state().saveState).toBe("saved");

    await redo();
    expect(mixesOnScreen()).toEqual(["ab blend 32"]);
    expectAgreement();
  });

  it("keeps the newer length when the answer to the older one comes", async () => {
    openMix();
    const answer = hold("updateTransition");
    change({ bars: 32 });
    await pause();
    change({ bars: 24 });
    await answer();
    expect(mix().bars).toBe(24);
    await settled();

    expect(changesSent()).toEqual(['{"bars":32}', '{"bars":24}']);
    expectAgreement();
  });

  it("is told to the server one change at a time", async () => {
    openMix();
    const answer = hold("updateTransition");
    change({ bars: 32 });
    await pause();
    state().undo();
    change({ notes: "drop on the one" });
    await pause();
    expect(changesSent()).toEqual(['{"bars":32}']);

    await answer();
    await settled();
    expect(mostOpen).toBe(1);
    expect(mix()).toMatchObject({ bars: 16, notes: "drop on the one" });
    expectAgreement();
  });

  it("keeps what was typed after Cmd-Z", async () => {
    openMix();
    change({ bars: 32 });
    await settled();
    const answer = hold("updateTransition");
    state().undo();
    await flush();
    change({ bars: 8 });
    await answer();
    await settled();

    expect(mix().bars).toBe(8);
    expectAgreement();
    await undo();
    expect(mix().bars).toBe(16);
    expectAgreement();
  });
});

describe("undoing one thing about a mix", () => {
  it("leaves another that is still waiting to be sent", async () => {
    openMix();
    const answer = hold("updateTransition");
    change({ bars: 32 });
    await pause();
    change({ bars: 48 });
    await pause();
    change({ notes: "late" });
    expect(labels()).toHaveLength(3);
    state().undo();
    await answer();
    await settled();

    expect(mix()).toMatchObject({ bars: 48, notes: "" });
    expectAgreement();
  });

  it("leaves another made just before it, with an edit of something else between", async () => {
    openMix("bc blend");
    change({ bars: 32 });
    state().updateTransition("mix-bc blend", { bars: 8 });
    change({ notes: "late" });
    await undo();

    expect(mixesOnScreen()).toEqual(["ab blend 32", "bc blend 8"]);
    expect(mix().notes).toBe("");
    expectAgreement();
  });
});

describe("a change to a mix that the server refuses", () => {
  it("is taken back, and is no step of undo", async () => {
    openMix();
    change({ bars: 32 });
    await settled();
    refuse("updateTransition");
    change({ technique: "cut" });
    await settled();

    expect(mixesOnScreen()).toEqual(["ab blend 32"]);
    expect(failures()).toEqual(["The server said no."]);
    expect(labels()).toHaveLength(1);
    expect(state().saveState).toBe("saved");
    // The one before it is what is on top now.
    await undo();
    expect(mixesOnScreen()).toEqual(["ab blend 16"]);
    expectAgreement();
    expect(failures()).toHaveLength(1);
  });

  it("does not get in the way of undo when the technique was taken in another window", async () => {
    openMix();
    state().moveNode(nodeOf("c")!.id, 900, 900);
    await settled();
    mixes.push({ ...mixes[0]!, id: "theirs", technique: "cut" });
    change({ technique: "cut" });
    await settled();

    expect(mix().technique).toBe("blend");
    expect(failures()).toEqual(["Those tracks are already connected with that technique."]);
    await undo();
    expect(nodeOf("c")).toMatchObject({ x: 640, y: 0 });
    expect(failures()).toHaveLength(1);
  });

  it("takes only itself back when something else was sent with it", async () => {
    openMix();
    mixes.push({ ...mixes[0]!, id: "theirs", technique: "cut" });
    change({ bars: 32 });
    change({ technique: "cut" });
    change({ notes: "mine" });
    await settled();

    expect(mix()).toMatchObject({ technique: "blend", bars: 32, notes: "mine" });
    expect(mixes[0]).toMatchObject({ technique: "blend", bars: 32, notes: "mine" });
    expect(failures()).toHaveLength(1);
    await undo();
    expect(mix()).toMatchObject({ technique: "blend", bars: 16, notes: "" });
    expect(mixes[0]).toMatchObject({ technique: "blend", bars: 16, notes: "" });
    expect(failures()).toHaveLength(1);
    await redo();
    expect(mix()).toMatchObject({ technique: "blend", bars: 32, notes: "mine" });
    expect(failures()).toHaveLength(1);
  });

  it("is taken back whole when nobody can say what became of it", async () => {
    openMix();
    hold("updateTransition", GATEWAY);
    change({ bars: 32 });
    change({ technique: "cut" });
    releases.at(-1)!();
    await pause();
    await flush();

    // It was not one of them that was wrong with it, so they are not tried apart.
    expect(vi.mocked(graphApi.updateTransition)).toHaveBeenCalledTimes(1);
    expect(mix()).toMatchObject({ technique: "blend", bars: 16 });
    expect(failures()).toHaveLength(1);
    await settled();
    expectAgreement();
  });

  it("does not take back what has replaced it", async () => {
    openMix();
    const answer = hold("updateTransition", REFUSED);
    change({ bars: 32 });
    await pause();
    change({ bars: 24 });
    await answer();
    await settled();

    expect(mix().bars).toBe(24);
    expectAgreement();
    expect(failures()).toEqual([]);
    await undo();
    await undo();
    expect(mix().bars).toBe(16);
    expectAgreement();
  });

  it("leaves one step from before both when two led up to it", async () => {
    openMix();
    const answer = hold("updateTransition");
    change({ bars: 32 });
    await pause();
    change({ bars: 24 });
    await pause();
    refuse("updateTransition");
    await answer();
    await settled();

    // The first of them was taken, and is the one that can be undone.
    expect(mix().bars).toBe(32);
    expectAgreement();
    expect(labels()).toHaveLength(1);
    await undo();
    expect(mix().bars).toBe(16);
    expectAgreement();
  });

  it("does not come back with the mix, when that has been taken out and is undone", async () => {
    openMix();
    const answer = hold("updateTransition", REFUSED);
    change({ bars: 32 });
    await pause();
    state().removeTransition("mix-ab");
    await answer();
    await settled();
    await undo();

    expect(mixesOnScreen()).toEqual(["ab blend 16"]);
    expectAgreement();
    await undo();
    expect(mixesOnScreen()).toEqual(["ab blend 16"]);
    expectAgreement();
  });

  it("keeps the step when it is an undo that is refused", async () => {
    openMix();
    change({ bars: 32 });
    await settled();
    refuse("updateTransition");
    await undo();

    expect(mix().bars).toBe(32);
    expectAgreement();
    expect(failures()).toEqual([
      "Could not undo Refine Blend into Song B. The server said no. Nothing changed; Undo will try it again.",
    ]);
    await undo();
    expect(mix().bars).toBe(16);
    expectAgreement();
  });
});

describe("a technique the pair already has", () => {
  it("is not taken, and nothing is sent", async () => {
    openMix("ab cut");
    change({ technique: "cut" });
    await settled();

    expect(mix().technique).toBe("blend");
    expect(arrived).toEqual([]);
    expect(labels()).toEqual([]);
    expect(state().messages.at(-1)?.message).toBe(
      "Those tracks are already connected with that technique.",
    );
  });

  it("can be taken by a mix the other way round, or of other songs", async () => {
    openMix("ba cut", "bc cut");
    change({ technique: "cut" });
    await settled();
    expect(mixesOnScreen()).toEqual(["ab cut 16", "ba cut 16", "bc cut 16"]);
    expectAgreement();
  });

  it("goes back to the mix that had it, not to the one that has it now", async () => {
    openMix();
    change({ technique: "cut" });
    await settled();
    state().createTransition("a", "b", "blend");
    await settled();
    await undo();
    await undo();
    expect(state().transitions.map((tx) => [tx.id, tx.technique])).toEqual([["mix-ab", "blend"]]);
    expectAgreement();
  });
});

describe("two mixes of the same songs that trade techniques", () => {
  const other = () => state().transitions.find((tx) => tx.id !== "mix-ab")!;
  const give = (id: string, technique: string) =>
    state().updateTransition(id, { technique } as Parameters<typeof change>[0]);

  /** Neither may be refused: on screen there was never more than one of each. */
  const expectTraded = () => {
    expect(failures()).toEqual([]);
    expect([mix().technique, other().technique]).toEqual(["echo-out", "blend"]);
    expectAgreement();
    expect(state().saveState).toBe("saved");
  };

  it("both get theirs when the first of the changes is slow", async () => {
    openMix("ab echo-out");
    const answer = hold("updateTransition");
    give("mix-ab", "cut");
    await pause();
    give(other().id, "blend");
    await pause();
    give("mix-ab", "echo-out");
    await pause();
    await answer();
    await settled();
    expectTraded();
  });

  it("both get theirs when all three are made while something else is slow", async () => {
    openMix("ab echo-out");
    const answer = hold("updateTransition");
    change({ bars: 32 });
    await pause();
    give("mix-ab", "cut");
    give(other().id, "blend");
    give("mix-ab", "echo-out");
    await pause();
    await answer();
    await settled();
    expectTraded();
    expect(mix().bars).toBe(32);
  });

  it("both get theirs when it is done before anything is sent", async () => {
    openMix("ab echo-out");
    give("mix-ab", "cut");
    give(other().id, "blend");
    give("mix-ab", "echo-out");
    await settled();
    expectTraded();

    // And back again, step by step.
    for (let steps = labels().length; steps > 0; steps -= 1) await undo();
    expect(failures()).toEqual([]);
    expect([mix().technique, other().technique]).toEqual(["blend", "echo-out"]);
    expectAgreement();
  });

  it("all three get theirs when they go round", async () => {
    openMix("ab echo-out", "ab cut");
    const [echo, cut] = state().transitions.slice(1).map((tx) => tx.id);
    const answer = hold("updateTransition");
    change({ bars: 32 });
    await pause();
    give("mix-ab", "backspin");
    give(echo!, "blend");
    give(cut!, "echo-out");
    give("mix-ab", "cut");
    await pause();
    await answer();
    await settled();
    expect(failures()).toEqual([]);
    expect(mixesOnScreen()).toEqual(["ab blend 16", "ab cut 32", "ab echo-out 16"]);
    expectAgreement();
  });

  it("are left as the server has them when it refuses one of them", async () => {
    for (const nth of [0, 1, 2, 3]) {
      openMix("ab echo-out");
      give("mix-ab", "cut");
      give(other().id, "blend");
      give("mix-ab", "echo-out");
      let count = 0;
      fate = () => {
        if (count === nth) refuse("updateTransition");
        count += 1;
      };
      await settled();
      fate = null;
      await settled();
      expectAgreement();
      expect(new Set(state().transitions.map((tx) => tx.technique)).size).toBe(2);
      expect(state().saveState).toBe("saved");
      useWorkspace.setState({ source: "demo", graphId: null, setId: null });
    }
  });
});

describe("a mix changed before the server has answered for it", () => {
  const draft = () => state().transitions[0]!.id;

  it("does not stop the graph from being read again when it is refused", async () => {
    openGraph(["a", "b"]);
    const answer = hold("createTransition", REFUSED);
    state().createTransition("a", "b", "blend");
    state().updateTransition(draft(), { bars: 32 });
    await answer();
    await settled();
    expect(mixesOnScreen()).toEqual([]);
    expect(labels()).toEqual([]);

    // What another window has done since shows on the next return to the tab.
    mixes.push({ ...theirs, isDeleted: false });
    await readAgain();
    expect(mixesOnScreen()).toEqual(["bc blend 4"]);
    expect(hasOpenWork()).toBe(false);
  });

  it("leaves nothing open when it is an undo that made it, and that is refused", async () => {
    openMix();
    state().removeTransition("mix-ab");
    await settled();
    const answer = hold("createTransition", REFUSED);
    state().undo();
    await flush();
    state().updateTransition(draft(), { bars: 32 });
    await answer();
    await settled();
    expect(mixesOnScreen()).toEqual([]);
    expect(hasOpenWork()).toBe(false);
  });

  it("has the last length once it has a row, and Cmd-Z has the one before", async () => {
    openGraph(["a", "b"]);
    const answer = hold("createTransition");
    state().createTransition("a", "b", "blend");
    state().updateTransition(draft(), { bars: 32 });
    await pause();
    state().updateTransition(draft(), { bars: 24 });
    await answer();
    await settled();

    expect(mixesOnScreen()).toEqual(["ab blend 24"]);
    expectAgreement();
    await undo();
    expect(mixesOnScreen()).toEqual(["ab blend 32"]);
    expectAgreement();
  });

  it("goes back to what it was made with when only the change is refused", async () => {
    openGraph(["a", "b"]);
    const answer = hold("createTransition");
    state().createTransition("a", "b", "blend");
    state().updateTransition(draft(), { bars: 32 });
    refuse("updateTransition");
    await answer();
    await settled();

    expect(mixesOnScreen()).toEqual(["ab blend null"]);
    expectAgreement();
    expect(labels()).toEqual(["Draw Blend into Song B"]);
  });

  const theirs: MixRow = {
    id: "theirs",
    fromTrackId: "b",
    toTrackId: "c",
    technique: "blend",
    bars: 4,
    notes: null,
    isDeleted: false,
  };
});

describe("a mix taken out with a change that was not sent yet", () => {
  it("comes back with the change on Cmd-Z", async () => {
    openMix();
    change({ bars: 32 });
    state().removeTransition("mix-ab");
    await settled();
    expect(changesSent()).toEqual([]);
    await undo();
    expect(mixesOnScreen()).toEqual(["ab blend 32"]);
    expectAgreement();
    await undo();
    expect(mixesOnScreen()).toEqual(["ab blend 16"]);
    expectAgreement();
  });

  it("still has it saved when the server refuses to take the mix out", async () => {
    openMix();
    change({ bars: 32 });
    refuse("deleteTransition");
    state().removeTransition("mix-ab");
    await settled();
    expect(mixesOnScreen()).toEqual(["ab blend 32"]);
    expectAgreement();
    expect(state().saveState).toBe("saved");
  });
});

describe("a graph that has to be read again", () => {
  it("keeps a change to a mix that was not sent yet, and sends it", async () => {
    openMix();
    vi.mocked(graphApi).saveLayout.mockRejectedValueOnce(new graphApi.GraphConflictError());
    state().moveNode(nodeOf("c")!.id, 900, 900);
    await vi.advanceTimersByTimeAsync(300);
    change({ bars: 32 });
    await settled();

    expect(vi.mocked(graphApi).getGraph).toHaveBeenCalled();
    expect(mixesOnScreen()).toEqual(["ab blend 32"]);
    expectAgreement();
  });
});

describe("mixes of the same two songs", () => {
  /** What was asked about mixes, in order. */
  const asked = () => arrived.filter((line) => line.includes("Transition"));

  it("can have a technique the moment another has let go of it", async () => {
    openMix();
    change({ technique: "cut" });
    state().createTransition("a", "b", "blend");
    await settled();
    // The other way round, the server answers for the new one with the old.
    expect(asked()).toEqual([
      'updateTransition mix-ab {"technique":"cut"}',
      "createTransition ab",
    ]);
    expect(mixesOnScreen()).toEqual(["ab blend null", "ab cut 16"]);
    expectAgreement();
    await undo();
    await undo();
    expect(mixesOnScreen()).toEqual(["ab blend 16"]);
    expectAgreement();
  });

  it("are asked about one after the other", async () => {
    openMix();
    const answer = hold("deleteTransition");
    state().removeTransition("mix-ab");
    state().createTransition("a", "b", "blend");
    await flush();
    expect(asked()).toEqual(["deleteTransition mix-ab"]);
    await answer();
    await settled();
    expect(asked()).toEqual(["deleteTransition mix-ab", "createTransition ab"]);
    expect(mixesOnScreen()).toEqual(["ab blend null"]);
    expectAgreement();
  });

  it("are not mistaken for each other by undo when one gets the row of another", async () => {
    openMix();
    // Taken out before its new technique was sent, so the server has a deleted
    // Blend. The mix comes back as another row, and the Blend gets this one.
    change({ technique: "cut" });
    state().removeTransition("mix-ab");
    await settled();
    await undo();
    state().createTransition("a", "b", "blend");
    await settled();
    expect(mixesOnScreen()).toEqual(["ab blend null", "ab cut 16"]);
    expectAgreement();

    await undo();
    expect(mixesOnScreen()).toEqual(["ab cut 16"]);
    await undo();
    expect(mixesOnScreen()).toEqual(["ab blend 16"]);
    expectAgreement();
    expect([labels(), failures()]).toEqual([[], []]);
  });
});

describe("a step of undo that can never be taken", () => {
  it("makes way for the one before it", async () => {
    openMix();
    change({ bars: 32 });
    await settled();
    change({ technique: "cut" });
    await settled();
    // Drawn in another window, where nothing here can know of it.
    mixes.push({ ...mixes[0]!, id: "mix-9", technique: "blend" });

    await undo();
    expect(failures()).toEqual([
      "Could not undo Refine Cut into Song B. Those tracks are already connected with that technique. Undo will skip it.",
    ]);
    expect(mix().technique).toBe("cut");
    await undo();
    expect(mix().bars).toBe(16);
    expect(labels()).toEqual([]);
    expect(changesSent().at(-1)).toBe('{"bars":16}');
  });
});

describe("a redo the server is still answering", () => {
  it("does not take an edit made since with it when it is refused", async () => {
    openMix();
    change({ bars: 32 });
    await settled();
    await undo();
    const answer = hold("updateTransition", REFUSED);
    state().redo();
    await flush();
    change({ notes: "Fade the bass" });
    await answer();
    await settled();
    expect([mix().bars, mix().notes]).toEqual([16, "Fade the bass"]);
    expectAgreement();
    await undo();
    expect([mix().bars, mix().notes]).toEqual([16, ""]);
    expectAgreement();
  });
});

describe("a song put on the canvas again while the server is still answering", () => {
  it("keeps its row when it was taken off before it had one", async () => {
    openGraph(["a"]);
    const first = hold("addNode");
    state().addTrackToGraph("b", 320, 0);
    state().removeNode(nodeOf("b")!.id);
    state().addTrackToGraph("b", 640, 0);
    await first();
    await settled();
    expect(onScreen()).toBe("a b");
    expectAgreement();
    expect([failures(), state().saveState]).toEqual([[], "saved"]);
  });

  it("keeps its row when an undo was about to take it off", async () => {
    openGraph(["a", "b"]);
    state().createTransition("a", "c", "blend");
    await settled();
    const answer = hold("deleteTransition");
    state().undo();
    await flush();
    // The mix first, then the song that came with it.
    state().createTransition("b", "c", "cut");
    await flush();
    await answer();
    await settled();
    expect([onScreen(), mixesOnScreen()]).toEqual(["a b c", ["bc cut null"]]);
    expectAgreement();
    expect(failures()).toEqual([]);
  });

  it.each([
    ["the message's Undo", () => state().undoOffer!.run()],
    ["Cmd-Z", () => void state().undo()],
  ])("stays where it was dragged to after %s", async (_name, takeBack) => {
    openGraph(["a", "b"]);
    state().removeNode("node-b");
    await settled();
    const answer = hold("addNode");
    takeBack();
    await flush();
    state().moveNode(nodeOf("b")!.id, 700, 90);
    await pause();
    await answer();
    await settled();
    expect(nodeOf("b")).toMatchObject({ x: 700, y: 90 });
    expect(placed.find((node) => node.trackId === "b")).toMatchObject({ x: 700, y: 90 });
    expectAgreement();
    expect([failures(), state().saveState]).toEqual([[], "saved"]);
  });

  it.each([
    ["the message's Undo", () => state().undoOffer!.run()],
    ["Cmd-Z", () => void state().undo()],
  ])("has a row after %s, when it was taken off before it had one", async (_name, takeBack) => {
    openGraph(["a"]);
    const answer = hold("addNode");
    state().addTrackToGraph("b", 320, 0);
    state().removeNode(nodeOf("b")!.id);
    takeBack();
    await flush();
    await answer();
    await settled();
    expect(onScreen()).toBe("a b");
    expectAgreement();
    expect([failures(), state().saveState]).toEqual([[], "saved"]);
  });

  it("goes by the later removal when the earlier one is refused after it", async () => {
    openGraph(["a", "b"]);
    const refusal = hold("removeNode", REFUSED);
    state().removeNode("node-b");
    // Each waits for the one before it, so there is nothing to wait for here.
    state().undo();
    state().redo();
    await flush();
    await refusal();
    await settled();
    expect(onScreen()).toBe("a");
    expect(labels()).toEqual(["Remove that track"]);
    expectAgreement();
    expect(state().saveState).toBe("saved");
  });
});

/**
 * The same question of runs of edits nobody thought to write down.
 *
 * Each seed is a DJ working faster than the server, whose replies come late
 * and out of order. A seed that fails here fails every time.
 */
describe("any run of changes", () => {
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
  const everyMix = () =>
    state()
      .transitions.map((tx) => {
        const pair = `${tx.sourceTrackId}${tx.targetTrackId}`;
        return `${pair} ${tx.technique} ${tx.bars} "${tx.notes}"`;
      })
      .sort()
      .join(", ");

  async function work(
    seed: number,
    refusals: number,
    losses = 0,
    unsaid = 0,
  ): Promise<string[]> {
    const { chance, below } = dice(seed);
    openMix("bc cut");
    const held: (() => Promise<void>)[] = [];
    /** Those that are answered after all, when they have been given up on. */
    const late: (() => Promise<void>)[] = [];
    fate = (request) => {
      if (losses > 0 && chance(losses)) {
        // Half of them have been done all the same.
        const answer = hold(request, chance(0.5) ? REFUSED : null);
        if (chance(0.3)) late.push(answer);
        did.push(`${arrived.at(-1)} is not answered`);
        return;
      }
      if (unsaid > 0 && chance(unsaid)) {
        const what = chance(0.5) ? GATEWAY : DROPPED;
        const isDone = chance(0.6);
        const answer = isDone ? hold(request, null, what) : hold(request, what);
        did.push(`${arrived.at(-1)} is ${isDone ? "" : "not "}done: ${what.message}`);
        if (chance(0.5)) held.push(answer);
        else void answer();
        return;
      }
      const isRefused = chance(refusals);
      if (isRefused || chance(0.5)) held.push(hold(request, isRefused ? REFUSED : null));
    };

    const did: string[] = [];
    for (let turn = 0; turn < 14; turn += 1) {
      const { transitions } = state();
      const tx = transitions[below(transitions.length)];
      const kind = below(9);
      if (kind === 0) {
        const [from, to] = [["a", "b"], ["b", "c"], ["c", "a"], ["a", "d"]][below(4)]!;
        state().createTransition(from!, to!, TECHNIQUES[below(3)]!);
      } else if (kind === 1 && tx) state().removeTransition(tx.id);
      else if (kind <= 3 && tx) state().updateTransition(tx.id, { bars: 1 + below(64) });
      else if (kind === 4 && tx) state().updateTransition(tx.id, { notes: `note ${below(9)}` });
      else if (kind === 5 && tx) {
        state().updateTransition(tx.id, { technique: TECHNIQUES[below(3)]! });
      } else if (kind === 6 && chance(0.5)) {
        const node = state().nodes[below(state().nodes.length)];
        if (node !== undefined) state().removeNode(node.id, node.trackId);
      } else if (kind === 7) state().undo();
      else if (kind === 8) state().redo();
      did.push(`${kind}: ${onScreen()} | ${everyMix()}`);

      if (chance(0.4)) await flush();
      if (chance(0.3)) await pause();
      if (held.length > 0 && chance(0.5)) {
        const [answer] = held.splice(below(held.length), 1);
        await answer!();
        did.push("answered");
      }
      if (losses > 0 && chance(0.15)) await minutes(1);
    }

    fate = null;
    for (const answer of held.splice(0)) await answer();
    if (losses > 0) {
      await minutes(5);
      for (const answer of late) await answer();
      await minutes(2);
    }
    await settled();
    await settled();
    return did;
  }

  /** Long enough for what is not answered to be given up on, and for the next thing to be. */
  async function minutes(count: number): Promise<void> {
    for (let minute = 0; minute < count; minute += 1) {
      await vi.advanceTimersByTimeAsync(WRITE_LIMIT_MS);
      await flush();
    }
  }

  /** What went wrong, leaving out what a DJ is told about a press that could do nothing. */
  const problems = () =>
    failures().filter(
      (message) =>
        !message.startsWith("There is nothing to") &&
        !message.startsWith("That edit is still saving") &&
        !message.endsWith("was not undone: a newer edit builds on it."),
    );

  /** A step to something that can no longer be, which makes way for the one before it. */
  const isSkipped = (message: string) =>
    message.endsWith("Undo will skip it.") || message.endsWith("so this cannot be undone.");

  for (const [name, refusals] of [
    ["ends with the screen and the server saying the same, and can be walked back", 0],
    ["does so when the server refuses some of them as well", 0.3],
  ] as const) {
    it(name, async () => {
      for (let seed = 1; seed <= SEEDS; seed += 1) {
        const did = await work(seed, refusals);
        const run = () => `seed ${seed}\n${did.join("\n")}\n${failures().join("\n")}`;
        const agree = () => {
          try {
            expectAgreement();
          } catch (error) {
            throw new Error(`${run()}\n${String((error as Error).message)}`, { cause: error });
          }
        };
        if (refusals === 0) expect(problems(), run()).toEqual([]);
        agree();
        expect([hasOpenWork(), state().saveState], run()).toEqual([false, "saved"]);
        expect(mostOpen, run()).toBeLessThanOrEqual(1);

        // Every step that is still offered can be taken, or steps aside, and
        // each leaves the same on both sides.
        useWorkspace.setState({ messages: [] });
        const end = everyMix();
        const steps = state().past.length;
        for (let step = 0; step < steps; step += 1) {
          await undo();
          agree();
        }
        expect(problems().filter((message) => !isSkipped(message)), run()).toEqual([]);
        expect(labels(), run()).toEqual([]);
        // A change can be refused and then taken after all, along with a mix
        // that is put back. So it is only without refusals that the way back
        // is known to lead to the opening.
        if (refusals === 0) expect(everyMix(), run()).toBe('ab blend 16 "", bc cut 16 ""');
        for (let step = 0; step < steps; step += 1) {
          await redo();
          agree();
        }
        if (refusals === 0) {
          expect(everyMix(), run()).toBe(end);
          expect(problems(), run()).toEqual([]);
        }
        useWorkspace.setState({ source: "demo", setId: null, graphId: null });
      }
    });
  }

  it.each([
    ["some are never answered, or a minute too late", 0.1, 0.25, 0],
    ["what comes back does not say what was done", 0, 0, 0.4],
    ["all of that happens", 0.1, 0.1, 0.2],
  ])("does so when %s", async (_what, refusals, losses, unsaid) => {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const did = await work(seed, refusals, losses, unsaid);
      // What nobody could tell is read again, which can take a try or two.
      if (losses === 0) await minutes(2);
      const agree = () => {
        try {
          expectAgreement();
          expect([hasOpenWork(), state().saveState]).toEqual([false, "saved"]);
        } catch (error) {
          const run = `seed ${seed}\n${did.join("\n")}\n${failures().join("\n")}`;
          throw new Error(`${run}\n${String((error as Error).message)}`, { cause: error });
        }
      };
      agree();
      for (let steps = state().past.length; steps > 0; steps -= 1) {
        did.push(`undo ${labels().at(-1)}`);
        await undo();
        agree();
      }
      useWorkspace.setState({ source: "demo", setId: null, graphId: null });
    }
  });
});
