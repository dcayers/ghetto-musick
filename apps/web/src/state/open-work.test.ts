import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../lib/api.js";
import * as api from "../lib/api.js";
import * as graphApi from "../lib/graph-api.js";
import { GraphConflictError } from "../lib/graph-api.js";
import * as setApi from "../lib/set-api.js";
import * as effectsApi from "../lib/set-effects-api.js";
import { DEFAULT_PARAMS } from "../lib/set-effects.js";
import { TRACKS, type WorkspaceTrack } from "../lib/workspace-data.js";
import { useSetEffects, type NewEffect } from "./set-effects.js";
import {
  WRITE_LIMIT_MS,
  everythingSaved,
  hasOpenWork,
  useWorkspace,
  warnBeforeLeaving,
} from "./workspace.js";

vi.mock("../lib/api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof api>()),
  updateTrackEnergy: vi.fn(),
  api: { GET: vi.fn() },
}));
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
  addSetItem: vi.fn(),
  removeSetItem: vi.fn(),
  reorderSetItem: vi.fn(),
  trimSetItem: vi.fn(),
  noteSetItem: vi.fn(),
  getSet: vi.fn(),
  listSets: vi.fn(),
  createSet: vi.fn(),
  deleteSet: vi.fn(),
}));
vi.mock("../lib/set-effects-api.js", () => ({
  listSetEffects: vi.fn(),
  createSetEffect: vi.fn(),
  updateSetEffect: vi.fn(),
  deleteSetEffect: vi.fn(),
}));

/**
 * What the app says about work that the server has not agreed to yet.
 *
 * "Saved" has to mean that nothing is on its way and nothing is waiting to be
 * sent, whatever kind of edit it is: Publish goes by it, and a published
 * version cannot be changed. The server here answers nothing by itself. Each
 * request stays open until the test answers it, or never is.
 */

/* -------------------------------------------------------------- server -- */

interface Item {
  id: string;
  trackId: string;
  notes: string | null;
  inSeconds: number | null;
  outSeconds: number | null;
}
interface Mix {
  id: string;
  fromTrackId: string;
  toTrackId: string;
  technique: string;
  bars: number | null;
  notes: string | null;
}

let songs: Item[] = [];
let clips: effectsApi.SetEffect[] = [];
let nodes: { id: string; trackId: string; x: number; y: number }[] = [];
let mixes: Mix[] = [];
/** The energy ratings that are not 2, which is what every song has to begin with. */
let ratings = new Map<string, number | null>();
/** Of the graph, which only a layout that is saved moves on. */
let graphVersion = 1;
let made = 0;

interface Call {
  readonly name: string;
  /** What it is about: the set, or the row, by id. */
  readonly of: unknown;
  /** Does what was asked for and answers. */
  readonly answer: () => Promise<void>;
  readonly refuse: (error?: Error) => Promise<void>;
  /** Does what was asked for, and what comes back does not say so. */
  readonly garble: (instead?: Error) => Promise<void>;
  /** Does what was asked for. The answer never comes. */
  readonly doSilently: () => void;
}

/** What comes back in place of an answer. Whether anything was done is not said. */
const GATEWAY = new ApiError("Bad gateway.", 502);
const DROPPED = new TypeError("Failed to fetch");

/** The requests that are still open, oldest first. */
let open: Call[] = [];
/** Every request there has been. */
let sent: string[] = [];
/** Answers each request as it comes in. */
let isAnswering = false;

function serve<Args extends unknown[], Answer>(
  mock: { mockImplementation: (implementation: (...args: Args) => Promise<Answer>) => unknown },
  name: string,
  work: (...args: Args) => unknown,
): void {
  mock.mockImplementation((...args) => {
    sent.push(name);
    const attempt = async () => work(...args) as Answer;
    if (isAnswering) return attempt();
    return new Promise<Answer>((resolve, reject) => {
      let done: { answer: Promise<Answer> } | null = null;
      const finish = async (end: () => void) => {
        open = open.filter((other) => other !== call);
        end();
        await flush();
      };
      const doIt = () => (done ??= { answer: attempt() }).answer;
      const call: Call = {
        name,
        of: args[0],
        answer: () => finish(() => void doIt().then(resolve, reject)),
        refuse: (error = new ApiError("The server said no.", 422)) => finish(() => reject(error)),
        garble: (instead = GATEWAY) =>
          finish(() => {
            void doIt().catch(() => {});
            reject(instead);
          }),
        doSilently: () => void doIt().catch(() => {}),
      };
      open.push(call);
    });
  });
}

/** The oldest open request of a kind, or the oldest about one set. */
function request(name: string, of?: string): Call {
  const call = open.find(
    (candidate) => candidate.name === name && (of === undefined || candidate.of === of),
  );
  if (call === undefined) {
    throw new Error(`No ${name} is open, only: ${open.map((other) => other.name).join()}`);
  }
  return call;
}

/** Answers what is open and all that follows from it. */
async function answerAll(): Promise<void> {
  isAnswering = true;
  while (open.length > 0) await open[0]!.answer();
  await vi.advanceTimersByTimeAsync(5_000);
  isAnswering = false;
}

/** The row a request is about. As the real server, it says so when there is none. */
function rowOf<Row extends { id: string }>(rows: readonly Row[], id: unknown): Row {
  const row = rows.find((candidate) => candidate.id === id);
  if (row === undefined) throw new ApiError("Not found", 404);
  return row;
}

const mixDto = (mix: Mix) => ({ ...mix, tags: [], score: 0.5 });
const setDto = () => ({
  set: { id: "s1", name: "Friday", targetBpm: null, targetKey: null },
  items: songs.map((song) => ({ ...song, track: trackDto(song.trackId) })),
});
/** A set the DJ can go on to, with a song of its own. Nothing here edits it. */
const otherSetDto = () => ({
  set: { id: "s2", name: "Saturday", targetBpm: null, targetKey: null },
  items: [
    { id: "item-e", trackId: "e", notes: null, inSeconds: null, outSeconds: null, track: trackDto("e") },
  ],
});
const graphDto = () => ({
  graph: { id: "g1", version: graphVersion },
  nodes: nodes.map((node) => ({ ...node, track: trackDto(node.trackId) })),
  transitions: mixes.map(mixDto),
});
const trackDto = (id: string) => ({ id, title: `Song ${id.toUpperCase()}`, artists: [], tags: [] });

function serveEverything(): void {
  const graph = vi.mocked(graphApi);
  const sets = vi.mocked(setApi);
  const effects = vi.mocked(effectsApi);
  const node = (input: { trackId: string; x: number; y: number }) => {
    // One for each song: placing it again answers with the one there is.
    const here = nodes.find((row) => row.trackId === input.trackId);
    if (here !== undefined) return { ...here };
    made += 1;
    const row = { id: `node-${made}`, ...input };
    nodes.push(row);
    return { ...row };
  };
  serve(graph.addNode as never, "addNode", (_id, input) => node(input as never));
  serve(graph.addNodes as never, "addNodes", (_id, inputs) => (inputs as never[]).map(node));
  serve(graph.removeNode as never, "removeNode", (_id, id) => {
    nodes = nodes.filter((row) => row !== rowOf(nodes, id));
  });
  serve(graph.removeNodes as never, "removeNodes", (_id, ids) => {
    nodes = nodes.filter((row) => !(ids as string[]).includes(row.id));
  });
  serve(graph.saveLayout as never, "saveLayout", (_id, version, positions) => {
    if (version !== graphVersion) throw new GraphConflictError("The graph has changed.");
    for (const { id, x, y } of positions as { id: string; x: number; y: number }[]) {
      const here = nodes.find((row) => row.id === id);
      if (here !== undefined) Object.assign(here, { x, y });
    }
    graphVersion += 1;
    return graphVersion;
  });
  serve(graph.getGraph as never, "getGraph", graphDto);
  serve(graph.createTransition as never, "createTransition", (input) => {
    made += 1;
    const { notes = null, ...rest } = input as Omit<Mix, "id" | "bars">;
    // One for each pair and technique, too.
    const here = mixes.find(
      (mix) =>
        mix.fromTrackId === rest.fromTrackId &&
        mix.toTrackId === rest.toTrackId &&
        mix.technique === rest.technique,
    );
    if (here !== undefined) return mixDto(here);
    const row: Mix = { id: `mix-${made}`, bars: null, notes, ...rest };
    mixes.push(row);
    return mixDto(row);
  });
  serve(graph.updateTransition as never, "updateTransition", (id, patch) =>
    mixDto(Object.assign(rowOf(mixes, id), patch)),
  );
  serve(graph.deleteTransition as never, "deleteTransition", (id) => {
    mixes = mixes.filter((mix) => mix !== rowOf(mixes, id));
  });

  serve(sets.getSet as never, "getSet", (id) => (id === "s1" ? setDto() : otherSetDto()));
  serve(sets.listSets as never, "listSets", () => []);
  serve(sets.createSet as never, "createSet", () => ({ ...otherSetDto().set, id: "s3" }));
  serve(sets.deleteSet as never, "deleteSet", () => undefined);
  serve(sets.addSetItem as never, "addSetItem", (_id, input) => {
    made += 1;
    const { position, ...rest } = input as { position: number; trackId: string };
    const row = { id: `row-${made}`, notes: null, inSeconds: null, outSeconds: null, ...rest };
    songs.splice(position, 0, row);
    return { ...row };
  });
  serve(sets.removeSetItem as never, "removeSetItem", (_id, id) => {
    songs = songs.filter((song) => song !== rowOf(songs, id));
    clips = clips.filter((clip) => clip.setItemId !== id);
  });
  serve(sets.reorderSetItem as never, "reorderSetItem", (_id, id, to) => {
    const row = rowOf(songs, id);
    songs = songs.filter((song) => song !== row).toSpliced(to as number, 0, row);
    return { ...row };
  });
  serve(sets.trimSetItem as never, "trimSetItem", (_id, id, points) => ({
    ...Object.assign(rowOf(songs, id), points),
  }));

  serve(sets.noteSetItem as never, "noteSetItem", (_id, id, notes) => ({
    ...Object.assign(rowOf(songs, id), { notes }),
  }));

  serve(effects.listSetEffects as never, "listSetEffects", (id) => (id === "s1" ? [...clips] : []));
  serve(effects.createSetEffect as never, "createSetEffect", (_id, effect) => {
    made += 1;
    const clip = { ...(effect as effectsApi.SetEffect), id: `clip-${made}` };
    clips.push(clip);
    return { ...clip };
  });
  serve(effects.updateSetEffect as never, "updateSetEffect", (_id, id, patch) => ({
    ...Object.assign(rowOf(clips, id), patch),
  }));
  serve(effects.deleteSetEffect as never, "deleteSetEffect", (_id, id) => {
    clips = clips.filter((clip) => clip !== rowOf(clips, id));
  });
  serve(vi.mocked(api).updateTrackEnergy as never, "updateTrackEnergy", (id, energy) => {
    ratings.set(id as string, energy as number | null);
    return { ...trackDto(id as string), energy };
  });
  serve(vi.mocked(api).api.GET as never, "readTrack", (_path, { params }) => {
    const { trackId } = (params as { path: { trackId: string } }).path;
    return { data: { ...trackDto(trackId), energy: ratings.has(trackId) ? ratings.get(trackId) : 2 } };
  });
}

/* ----------------------------------------------------------- workspace -- */

const state = () => useWorkspace.getState();
const effectsState = () => useSetEffects.getState();

async function flush(): Promise<void> {
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
}
const wait = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};

const track = (id: string): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  title: `Song ${id.toUpperCase()}`,
  energy: 2,
  bpm: 120,
  durationSeconds: 300,
  source: "local",
  isDemo: false,
});

const order = () => state().set.items.map((item) => item.trackId).join(" ");
const orderOnServer = () => songs.map((song) => song.trackId).join(" ");
const failures = () =>
  state()
    .messages.filter((message) => message.tone === "failure")
    .map((message) => message.message);
const echoOn = (setItemId: string): NewEffect =>
  ({
    kind: "echo",
    params: DEFAULT_PARAMS.echo,
    setItemId,
    startSeconds: 10,
    durationSeconds: 8,
  }) as NewEffect;

/** Songs a, b and c in the set, a and b on the canvas, and a mix between them. */
async function openWorkspace(): Promise<void> {
  songs = ["a", "b", "c"].map((id) => ({
    id: `item-${id}`,
    trackId: id,
    notes: null,
    inSeconds: null,
    outSeconds: null,
  }));
  nodes = ["a", "b"].map((id, index) => ({ id: `node-${id}`, trackId: id, x: index * 300, y: 0 }));
  mixes = [
    { id: "mix-ab", fromTrackId: "a", toTrackId: "b", technique: "blend", bars: 16, notes: null },
  ];
  clips = [];
  ratings = new Map();
  graphVersion = 1;
  isAnswering = true;
  state().hydrateLive({
    graph: {
      graphId: "g1",
      graphVersion: 1,
      nodes: nodes.map((node) => ({ ...node })),
      transitions: [
        {
          id: "mix-ab",
          sourceTrackId: "a",
          targetTrackId: "b",
          technique: "blend",
          tags: [],
          notes: "",
          confidence: 0.5,
          bars: 16,
          mixOutCueId: null,
          mixInCueId: null,
          fx: [],
          warnings: [],
          origin: "manual",
          provenance: "manual",
        },
      ],
      nodeTracks: [],
    },
    tracks: ["a", "b", "c", "d", "e"].map(track),
    set: {
      set: {
        id: "s1",
        name: "Friday",
        targetBpm: null,
        targetKey: null,
        items: songs.map((song) => ({ ...song })),
      },
      itemTracks: [],
    },
    libraryTruncated: false,
  });
  await flush();
  isAnswering = false;
}

/** Every moment the bar said "Saved" with something still open, by what it was. */
let lies: string[] = [];
let stopWatching = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  open = [];
  sent = [];
  isAnswering = false;
  serveEverything();
  lies = [];
  stopWatching = useWorkspace.subscribe(({ source, saveState }) => {
    if (source !== "live" || saveState !== "saved") return;
    if (open.length > 0) lies.push(open.map(({ name }) => name).join());
  });
});

afterEach(async () => {
  await answerAll();
  stopWatching();
  state().closeWorkspace();
  useWorkspace.setState({ messages: [] });
  vi.useRealTimers();
});

/* --------------------------------------------------------------- tests -- */

describe("Saved", () => {
  it("waits for an effect on a song that has just been added", async () => {
    await openWorkspace();
    state().addTrackToSet("d");
    effectsState().create(echoOn(state().set.items.at(-1)!.id));
    await flush();
    await request("addSetItem").answer();

    // The effect has only now been sent.
    expect(request("createSetEffect")).toBeDefined();
    expect(state().saveState).toBe("saving");
    await request("createSetEffect").answer();
    expect(state().saveState).toBe("saved");
    expect(lies).toEqual([]);
  });

  const others: [string, () => void, string][] = [
    ["a song placed on the canvas", () => state().addTrackToGraph("c", 600, 0), "addNode"],
    [
      "several songs placed on the canvas",
      () => void state().addTracksToGraph([{ trackId: "c", x: 600, y: 0 }]),
      "addNodes",
    ],
    ["a song taken off the canvas", () => state().removeNode("node-b"), "removeNode"],
    ["a mix drawn", () => void state().createTransition("b", "a", "cut"), "createTransition"],
    ["a mix removed", () => state().removeTransition("mix-ab"), "deleteTransition"],
    ["an effect", () => void effectsState().create(echoOn("item-a")), "createSetEffect"],
    ["an energy rating", () => state().setTrackEnergy("a", 5), "updateTrackEnergy"],
  ];
  it.each(others)("waits for edits to the set queued behind %s", async (_what, edit, name) => {
    await openWorkspace();
    state().reorderSet(0, 2);
    state().reorderSet(0, 1);
    edit();
    await flush();
    await request(name).answer();

    expect(state().saveState).not.toBe("saved");
    await request("reorderSetItem").answer();
    expect(state().saveState).not.toBe("saved");
    await request("reorderSetItem").answer();
    expect(state().saveState).toBe("saved");
    expect(order()).toBe(orderOnServer());
    expect(lies).toEqual([]);
  });

  it.each(others)("waits for them when the server refuses %s", async (_what, edit, name) => {
    await openWorkspace();
    state().reorderSet(0, 2);
    edit();
    await flush();
    await request(name).refuse();

    expect(state().saveState).not.toBe("saved");
    await request("reorderSetItem").answer();
    expect(state().saveState).toBe("saved");
    expect(lies).toEqual([]);
  });

  it("waits for every effect of a group that is changed as one", async () => {
    await openWorkspace();
    isAnswering = true;
    const ids = effectsState().createAll([
      echoOn("item-a"),
      { ...echoOn("item-a"), startSeconds: 30 },
      echoOn("item-b"),
    ]);
    await flush();
    isAnswering = false;
    expect(state().saveState).toBe("saved");

    effectsState().updateAll(
      ids.map((effectId) => ({ effectId, patch: { durationSeconds: 4 } })),
    );
    await flush();
    expect(open.map(({ name }) => name)).toEqual(Array(3).fill("updateSetEffect"));
    for (const left of [2, 1, 0]) {
      expect(state().saveState).toBe("saving");
      expect(hasOpenWork()).toBe(true);
      await request("updateSetEffect").answer();
      expect(open).toHaveLength(left);
    }
    expect(state().saveState).toBe("saved");

    // Pasted ones are made one after another, and it waits for the last.
    effectsState().createAll([echoOn("item-c"), echoOn("item-c")], "Paste");
    await flush();
    await request("createSetEffect").answer();
    expect(state().saveState).toBe("saving");
    await request("createSetEffect").answer();
    expect(state().saveState).toBe("saved");
    expect(hasOpenWork()).toBe(false);
    expect(lies).toEqual([]);
  });

  it("waits for a group to be put back where one of it was refused", async () => {
    await openWorkspace();
    isAnswering = true;
    const ids = effectsState().createAll([echoOn("item-a"), echoOn("item-b")]);
    await flush();
    isAnswering = false;

    effectsState().removeAll(ids);
    await flush();
    await request("deleteSetEffect").answer();
    await request("deleteSetEffect").refuse();
    expect(failures()).toHaveLength(1);
    expect(effectsState().effects).toHaveLength(2);
    // The one that had gone is made again, which is work like any other.
    expect(state().saveState).not.toBe("saved");
    await request("createSetEffect").answer();
    expect(hasOpenWork()).toBe(false);
    expect(clips).toHaveLength(2);
    expect(lies).toEqual([]);
  });

  it("waits for all of a split: the song, the cut and the effects", async () => {
    await openWorkspace();
    effectsState().create(echoOn("item-a"));
    effectsState().create({ ...echoOn("item-a"), startSeconds: 60 } as NewEffect);
    await answerAll();
    expect(state().saveState).toBe("saved");

    state().splitSetItem("item-a", 14);
    expect(order()).toBe("a a b c");
    expect(hasOpenWork()).toBe(true);
    const names: string[] = [];
    for (let turn = 0; turn < 20; turn += 1) {
      await flush();
      const [next] = open;
      if (next === undefined) break;
      // Not said while any of it is unanswered.
      expect(state().saveState).toBe("saving");
      expect(hasOpenWork()).toBe(true);
      names.push(next.name);
      await next.answer();
    }
    // One that is moved, one cut in two there, and the song itself.
    expect([...names].sort()).toEqual([
      "addSetItem",
      "createSetEffect",
      "trimSetItem",
      "updateSetEffect",
      "updateSetEffect",
    ]);
    expect(state().saveState).toBe("saved");
    expect(hasOpenWork()).toBe(false);
    expect(orderOnServer()).toBe("a a b c");
  });

  it("waits for what a refused split leaves to be put right", async () => {
    await openWorkspace();
    state().splitSetItem("item-a", 14);
    await flush();
    await request("addSetItem").answer();
    await request("trimSetItem").refuse();
    await flush();
    expect(order()).toBe("a b c");
    // The second half was made, and has to be taken out again.
    expect(hasOpenWork()).toBe(true);
    await answerAll();
    expect(orderOnServer()).toBe("a b c");
    expect(hasOpenWork()).toBe(false);
    expect(failures()).toEqual([
      expect.stringMatching(/^Could not split Song A, so it is one clip again\./),
    ]);
  });

  it("waits for all of a join: the effects, the song, its notes and the second part", async () => {
    await openWorkspace();
    effectsState().create(echoOn("item-a"));
    state().splitSetItem("item-a", 14);
    await answerAll();
    // Notes come from outside: nothing here writes any.
    for (const song of songs.slice(0, 2)) song.notes = song.id;
    isAnswering = true;
    await state().switchSet("s2");
    await state().switchSet("s1");
    await flush();
    isAnswering = false;

    const [first, second] = state().set.items;
    expect(state().joinSetItems(first!.id, second!.id)).toBe(true);
    expect(order()).toBe("a b c");
    const names: string[] = [];
    for (let turn = 0; turn < 20; turn += 1) {
      await flush();
      const [next] = open;
      if (next === undefined) break;
      expect(state().saveState).toBe("saving");
      expect(hasOpenWork()).toBe(true);
      // The part goes when all that was on it has gone from it.
      if (next.name === "removeSetItem") expect(names).toHaveLength(6);
      names.push(next.name);
      await next.answer();
    }
    expect(names).toHaveLength(7);
    // Nothing is sent before both parts have been looked at, for what another window did.
    expect(names[0]).toBe("getSet");
    expect(names.slice(1, 4).sort()).toEqual(["noteSetItem", "trimSetItem", "updateSetEffect"]);
    // And the second once more before it goes.
    expect(names.slice(4, 6).sort()).toEqual(["getSet", "listSetEffects"]);
    expect(state().saveState).toBe("saved");
    expect(hasOpenWork()).toBe(false);
    expect(songs[0]).toMatchObject({ outSeconds: null, notes: `${first!.id}\n${second!.id}` });
    expect(lies).toEqual([]);
  });

  it("waits for what a refused join leaves to be put right", async () => {
    await openWorkspace();
    effectsState().create(echoOn("item-a"));
    state().splitSetItem("item-a", 14);
    await answerAll();
    const [first, second] = state().set.items;
    state().joinSetItems(first!.id, second!.id);
    await flush();
    await request("getSet").answer();
    await request("trimSetItem").answer();
    await request("updateSetEffect").refuse();
    await flush();
    expect(order()).toBe("a a b c");
    // The first part was made longer, and has to be cut short again.
    expect(songs[0]!.outSeconds).toBeNull();
    expect(hasOpenWork()).toBe(true);
    await answerAll();
    expect(songs[0]!.outSeconds).toBe(14);
    expect(orderOnServer()).toBe("a a b c");
    expect(hasOpenWork()).toBe(false);
    expect(failures()).toEqual([
      expect.stringMatching(/^Could not join Song A, so it is still in two parts\./),
    ]);
  });

  it("waits for a change to a mix that has not been sent yet", async () => {
    await openWorkspace();
    state().addTrackToSet("d");
    state().updateTransition("mix-ab", { bars: 32 });
    await flush();
    await request("addSetItem").answer();

    // Still in the pause before it is sent.
    expect(sent).not.toContain("updateTransition");
    expect(state().saveState).not.toBe("saved");
    await wait(500);
    await request("updateTransition").answer();
    expect(state().saveState).toBe("saved");
    expect(lies).toEqual([]);
  });

  it("waits for a song that has been dragged while a mix is saved", async () => {
    await openWorkspace();
    state().updateTransition("mix-ab", { bars: 32 });
    await wait(500);
    state().moveNode("node-a", 40, 40);
    await request("updateTransition").answer();

    expect(state().saveState).not.toBe("saved");
    await wait(600);
    await request("saveLayout").answer();
    expect(state().saveState).toBe("saved");
    expect(lies).toEqual([]);
  });

  it("waits for a step back that is still open", async () => {
    await openWorkspace();
    state().removeTransition("mix-ab");
    await flush();
    await request("deleteTransition").answer();
    state().undo();
    await flush();
    state().trimSetItem("item-a", { inSeconds: 5, outSeconds: null });
    await flush();
    await request("trimSetItem").answer();

    expect(state().saveState).not.toBe("saved");
    await request("createTransition").answer();
    await answerAll();
    expect(state().saveState).toBe("saved");
    expect(lies).toEqual([]);
  });

  it("is said at once of a change there is nothing to send for", async () => {
    await openWorkspace();
    state().updateTransition("mix-ab", { fx: ["Echo"] } as never);
    await flush();
    expect(open).toEqual([]);
    expect(state().saveState).toBe("saved");
  });

  it("comes back when the toast's Undo has put a song back", async () => {
    await openWorkspace();
    state().addTrackToGraph("c", 600, 0);
    state().removeNode(state().nodes.find((node) => node.trackId === "c")!.id);
    state().takeUndo();
    await flush();
    expect(state().saveState).not.toBe("saved");
    await answerAll();
    expect(state().saveState).toBe("saved");
    expect(lies).toEqual([]);
  });
});

describe("waiting until everything is saved", () => {
  it("is over at once when nothing is open", async () => {
    await openWorkspace();
    expect(hasOpenWork()).toBe(false);
    await everythingSaved();
  });

  it("is over when the last of it has been answered", async () => {
    await openWorkspace();
    let isOver = false;
    state().addTrackToSet("d");
    state().updateTransition("mix-ab", { bars: 32 });
    void everythingSaved().then(() => (isOver = true));
    await flush();
    await request("addSetItem").answer();
    expect(isOver).toBe(false);
    await wait(500);
    expect(isOver).toBe(false);
    await request("updateTransition").answer();
    expect(isOver).toBe(true);
    expect(orderOnServer()).toBe("a b c d");
    expect(mixes[0]!.bars).toBe(32);
  });
});

describe("leaving the page", () => {
  const leave = () => {
    const event = { preventDefault: vi.fn() };
    warnBeforeLeaving(event);
    return event.preventDefault.mock.calls.length > 0;
  };

  it("asks only while something is unsent or unanswered", async () => {
    await openWorkspace();
    expect(leave()).toBe(false);

    state().updateTransition("mix-ab", { bars: 32 });
    expect(leave()).toBe(true);
    await wait(500);
    expect(leave()).toBe(true);
    await request("updateTransition").answer();
    expect(leave()).toBe(false);

    state().moveNode("node-a", 40, 40);
    expect(leave()).toBe(true);
    await wait(600);
    await request("saveLayout").answer();
    expect(leave()).toBe(false);
  });

  it("never asks in the demo, where nothing is saved", () => {
    state().reorderSet(0, 1);
    expect(state().saveState).toBe("unsaved");
    expect(leave()).toBe(false);
  });
});

describe("a write the server never answers", () => {
  it("is given up on and taken back, and those behind it go on", async () => {
    await openWorkspace();
    state().addTrackToSet("d");
    state().reorderSet(0, 2);
    await flush();
    expect(sent.filter((name) => name === "reorderSetItem")).toEqual([]);

    await wait(WRITE_LIMIT_MS);
    expect(order()).toBe("b c a");
    expect(failures()[0]).toContain("Could not add Song D to the set.");
    expect(failures()[0]).toContain("did not answer");
    // The server never heard of it.
    open = open.filter(({ name }) => name !== "addSetItem");
    // Which is found out before the move is sent: it goes by the order there.
    await request("getSet").answer();
    await request("reorderSetItem").answer();
    await answerAll();

    expect(order()).toBe("b c a");
    expect(orderOnServer()).toBe("b c a");
    expect(state().saveState).toBe("saved");
  });

  it("is waited for on a slow connection", async () => {
    await openWorkspace();
    state().addTrackToSet("d");
    await wait(WRITE_LIMIT_MS - 1_000);
    await request("addSetItem").answer();
    await answerAll();

    expect(order()).toBe("a b c d");
    expect(failures()).toEqual([]);
    expect(state().saveState).toBe("saved");
  });

  const writes: [string, () => void, string, string][] = [
    ["a song taken out", () => state().removeSetItem("item-b"), "removeSetItem", "Song B"],
    ["a song moved", () => state().reorderSet(0, 1), "reorderSetItem", "Song A"],
    [
      "a trim",
      () => void state().trimSetItem("item-a", { inSeconds: 5, outSeconds: null }),
      "trimSetItem",
      "Song A",
    ],
    [
      "an effect",
      () => void effectsState().create(echoOn("item-a")),
      "createSetEffect",
      "echo to Song A",
    ],
    ["a song placed", () => state().addTrackToGraph("c", 0, 0), "addNode", "Song C"],
    ["a song taken off", () => state().removeNode("node-b", "Song B"), "removeNode", "Song B"],
    [
      "a mix drawn",
      () => void state().createTransition("b", "a", "cut"),
      "createTransition",
      "into Song A",
    ],
    ["a mix removed", () => state().removeTransition("mix-ab"), "deleteTransition", "into Song B"],
    [
      "a mix changed",
      () => state().updateTransition("mix-ab", { bars: 32 }),
      "updateTransition",
      "into Song B",
    ],
    ["a rating", () => state().setTrackEnergy("a", 5), "updateTrackEnergy", "Song A"],
  ];
  it.each(writes)("says what was not saved: %s", async (_what, edit, name, words) => {
    await openWorkspace();
    const before = JSON.stringify([state().set.items, state().nodes, state().transitions]);
    edit();
    await wait(700);
    expect(request(name)).toBeDefined();
    await wait(WRITE_LIMIT_MS);

    expect(failures()).toHaveLength(1);
    expect(failures()[0]).toContain("Could not");
    expect(failures()[0]).toContain(words);
    expect(failures()[0]).toContain("did not answer");
    expect(JSON.stringify([state().set.items, state().nodes, state().transitions])).toBe(before);
    await answerAll();
    expect(state().saveState).toBe("saved");
  });

  it("is shown after all when the server had done it", async () => {
    await openWorkspace();
    state().addTrackToSet("d");
    await flush();
    request("addSetItem").doSilently();
    await wait(WRITE_LIMIT_MS);
    expect(order()).toBe("a b c");
    expect(orderOnServer()).toBe("a b c d");

    // Until the set has been read again nobody knows which it is.
    expect(state().saveState).not.toBe("saved");
    await request("getSet").answer();
    await request("listSetEffects").answer();
    expect(order()).toBe("a b c d");
    expect(state().set.items.at(-1)!.id).toBe(songs.at(-1)!.id);
    expect(failures().at(-1)).toContain("read again");
    expect(state().past).toEqual([]);
    expect(state().saveState).toBe("saved");
  });

  it("is shown after all when the answer comes late", async () => {
    await openWorkspace();
    state().addTrackToGraph("c", 600, 0);
    await wait(WRITE_LIMIT_MS);
    await request("getGraph").answer();
    expect(state().nodes).toHaveLength(2);
    expect(state().saveState).toBe("saved");

    await request("addNode").answer();
    expect(state().saveState).not.toBe("saved");
    await request("getGraph").answer();
    expect(state().nodes.map((node) => node.id)).toEqual(nodes.map((node) => node.id));
    expect(state().saveState).toBe("saved");
  });

  it("shows an effect the server had made", async () => {
    await openWorkspace();
    effectsState().create(echoOn("item-a"));
    await flush();
    request("createSetEffect").doSilently();
    await wait(WRITE_LIMIT_MS);
    expect(effectsState().effects).toEqual([]);
    await answerAll();
    expect(effectsState().effects.map((effect) => effect.id)).toEqual(clips.map(({ id }) => id));
    expect(clips).toHaveLength(1);
    expect(state().saveState).toBe("saved");
  });

  it("does not have the set read over an edit made meanwhile", async () => {
    await openWorkspace();
    state().addTrackToSet("d");
    await flush();
    request("addSetItem").doSilently();
    await wait(WRITE_LIMIT_MS);
    const reading = request("getSet");
    state().trimSetItem("item-a", { inSeconds: 5, outSeconds: null });
    await reading.answer();
    await request("listSetEffects").answer();
    expect(state().set.items[0]!.inSeconds).toBe(5);

    await answerAll();
    expect(order()).toBe("a b c d");
    expect(state().set.items[0]!.inSeconds).toBe(5);
    expect(songs[0]!.inSeconds).toBe(5);
    expect(state().saveState).toBe("saved");
  });

  /** Leaving the set for another, and what is then on screen: its name, its songs and its effects. */
  const leaving: [string, () => Promise<unknown>, string[], unknown[]][] = [
    ["a new set", () => state().createSet("Saturday"), ["createSet"], ["s3", "Saturday", "", 0]],
    ["another set", () => state().switchSet("s2"), ["getSet"], ["s2", "Saturday", "e", 0]],
    ["none, the set being deleted", () => state().deleteSet("s1"), ["deleteSet", "listSets"], [null, "No set", "", 0]],
  ];
  it.each(leaving)("does not have the set read into %s", async (_what, leave, asks, shown) => {
    await openWorkspace();
    const onScreen = () => [state().setId, state().set.name, order(), effectsState().effects.length];
    // The server does both, and neither answer arrives.
    state().addTrackToSet("d");
    effectsState().create(echoOn("item-a"));
    await flush();
    request("addSetItem").doSilently();
    request("createSetEffect").doSilently();
    const left = leave();
    await flush();
    if (asks[0] === "createSet") await request("createSet").answer();
    await wait(WRITE_LIMIT_MS);

    // Read again, and not answered before the other set is there.
    const reads = [request("getSet", "s1"), request("listSetEffects", "s1")];
    if (asks[0] === "getSet") await request("getSet", "s2").answer();
    if (asks[0] === "deleteSet") for (const ask of asks) await request(ask).answer();
    await left;
    await flush();
    expect(onScreen()).toEqual(shown);
    for (const read of reads) await read.answer();
    expect(onScreen()).toEqual(shown);

    const said = failures().length;
    await answerAll();
    expect(onScreen()).toEqual(shown);
    expect(state().saveState).toBe("saved");
    expect(hasOpenWork()).toBe(false);
    // Nothing is said of a set that is not on screen.
    expect(failures()).toHaveLength(said);
    expect(failures().join()).not.toContain("read again");
  });

  it("does not keep the set after it from being saved", async () => {
    await openWorkspace();
    state().addTrackToSet("d");
    await flush();
    const left = state().createSet("Saturday");
    await flush();
    await request("createSet").answer();
    await wait(WRITE_LIMIT_MS);
    await left;
    await flush();
    await request("listSetEffects", "s3").answer();
    // What there was to be read again was of the set before it.
    expect(state().setId).toBe("s3");
    expect(hasOpenWork()).toBe(false);
    expect(state().saveState).toBe("saved");
  });

  it("does not keep a song from being removed when it was the effects that were not read", async () => {
    songs = [];
    await openWorkspace();
    state().closeWorkspace();
    isAnswering = false;
    // Opened again, and this time the effects never arrive.
    useWorkspace.setState({
      source: "live",
      graphId: "g1",
      setId: "s1",
      set: { ...state().set, id: "s1", items: songs.map((song) => ({ ...song })) },
      tracks: ["a", "b", "c", "d", "e"].map(track),
      nodes: [],
      transitions: [],
    });
    await flush();
    state().removeSetItem("item-a");
    state().reorderSet(0, 1);
    await wait(2 * WRITE_LIMIT_MS);
    // What was behind it is not held up for good.
    expect(sent).toContain("reorderSetItem");
    await answerAll();
    expect(order()).toBe(orderOnServer());
  });
});

describe("a change taken back while the server had it and had not said so", () => {
  /** What there is, on either side, without the ids: a row can have been made again. */
  const withoutIds = (
    items: readonly { id: string; trackId: string; inSeconds?: number | null }[],
    effects: readonly effectsApi.SetEffect[],
    onCanvas: readonly { trackId: string }[],
    connected: readonly { technique: string; bars: number | null; notes: string | null }[],
  ) => ({
    set: items.map(({ trackId, inSeconds }) => `${trackId} ${inSeconds ?? "-"}`),
    effects: effects
      .map(({ setItemId, startSeconds }) => {
        const song = items.find(({ id }) => id === setItemId);
        return `${song?.trackId ?? "nothing"}@${startSeconds}`;
      })
      .sort(),
    canvas: onCanvas.map(({ trackId }) => trackId).sort(),
    mixes: connected.map(({ technique, bars, notes }) => `${technique} ${bars} "${notes ?? ""}"`),
  });
  const here = () =>
    withoutIds(state().set.items, effectsState().effects, state().nodes, state().transitions);
  const there = () => withoutIds(songs, clips, nodes, mixes);

  const clipId = () => effectsState().effects[0]!.id;
  const changes: [string, () => void, string][] = [
    ["a mix made longer", () => state().updateTransition("mix-ab", { bars: 32 }), "updateTransition"],
    [
      "a mix given another technique",
      () => state().updateTransition("mix-ab", { technique: "cut" }),
      "updateTransition",
    ],
    [
      "a mix with a note",
      () => state().updateTransition("mix-ab", { notes: "late" }),
      "updateTransition",
    ],
    [
      "a trim",
      () => void state().trimSetItem("item-a", { inSeconds: 5, outSeconds: null }),
      "trimSetItem",
    ],
    ["a song moved in the set", () => state().reorderSet(0, 2), "reorderSetItem"],
    ["a song taken out of the set", () => state().removeSetItem("item-a"), "removeSetItem"],
    ["a song added to the set", () => state().addTrackToSet("d", 1), "addSetItem"],
    [
      "an effect moved",
      () => effectsState().update(clipId(), { startSeconds: 70 }),
      "updateSetEffect",
    ],
    ["an effect removed", () => effectsState().remove(clipId()), "deleteSetEffect"],
    [
      "an effect added",
      () => void effectsState().create({ ...echoOn("item-b"), startSeconds: 90 } as NewEffect),
      "createSetEffect",
    ],
    ["a song taken off the canvas", () => state().removeNode("node-b"), "removeNode"],
    ["a song placed on the canvas", () => state().addTrackToGraph("c", 600, 0), "addNode"],
    ["a mix drawn", () => void state().createTransition("b", "a", "cut"), "createTransition"],
    ["a mix removed", () => state().removeTransition("mix-ab"), "deleteTransition"],
  ];

  it.each(changes)("does not come back: %s", async (_what, change, name) => {
    await openWorkspace();
    effectsState().create(echoOn("item-a"));
    await answerAll();
    useWorkspace.setState({ past: [] });
    const before = here();
    expect(there()).toEqual(before);

    change();
    await wait(700);
    request(name).doSilently();
    expect(there()).not.toEqual(before);
    // One that has no row yet is taken back by taking it out again.
    if (["createTransition", "addNode"].includes(name)) {
      const [made] = [...state().nodes, ...state().transitions].filter(({ id }) =>
        id.startsWith("pending-"),
      );
      if (name === "addNode") state().removeNode(made!.id);
      else state().removeTransition(made!.id);
    } else state().undo();
    await flush();
    // The effects of a song come back with its row, once it has one.
    const { effects: _, ...shown } = here();
    expect(before).toMatchObject(shown);
    await wait(WRITE_LIMIT_MS);
    await answerAll();

    expect(here()).toEqual(before);
    expect(there()).toEqual(before);
    expect(failures().join()).not.toContain("read again");
    expect(state().saveState).toBe("saved");
    expect(hasOpenWork()).toBe(false);
    expect(lies).toEqual([]);
  });

  // One to the running order is said to have failed, and is no step any more.
  const again = changes.filter(([, , name]) => /updateTransition|trim|updateSetEffect/.test(name));
  it.each(again)("can be made again: %s", async (_what, change, name) => {
    await openWorkspace();
    effectsState().create(echoOn("item-a"));
    await answerAll();
    useWorkspace.setState({ past: [] });
    change();
    const after = here();
    await wait(700);
    request(name).doSilently();
    state().undo();
    await wait(WRITE_LIMIT_MS);
    await answerAll();
    expect(state().future).toHaveLength(1);

    state().redo();
    await flush();
    await answerAll();
    expect(here()).toEqual(after);
    expect(there()).toEqual(after);
    expect(state().saveState).toBe("saved");
  });

  it("is not asked for again and again when that is not answered either", async () => {
    await openWorkspace();
    state().updateTransition("mix-ab", { bars: 32 });
    await wait(700);
    request("updateTransition").doSilently();
    state().undo();
    await wait(WRITE_LIMIT_MS);
    expect(sent.filter((name) => name === "updateTransition")).toHaveLength(2);
    await wait(5 * WRITE_LIMIT_MS);
    expect(sent.filter((name) => name === "updateTransition")).toHaveLength(2);
    expect(hasOpenWork()).toBe(true);
    await answerAll();
    expect(here()).toEqual(there());
    expect(state().saveState).toBe("saved");
  });
});

describe("a rating the server did not answer for", () => {
  const energy = () => state().tracks.find((track) => track.id === "a")!.energy;
  /** What the server has. Every song has 2 to begin with. */
  const energyThere = () => ratings.get("a") ?? 2;

  it("is read again before it is said to be saved", async () => {
    await openWorkspace();
    state().setTrackEnergy("a", 5);
    await flush();
    request("updateTrackEnergy").doSilently();
    await wait(WRITE_LIMIT_MS);

    expect(energy()).toBe(2);
    expect(state().saveState).not.toBe("saved");
    expect(hasOpenWork()).toBe(true);
    await answerAll();
    expect(energyThere()).toBe(5);
    expect(energy()).toBe(5);
    expect(state().saveState).toBe("saved");
    expect(failures().at(-1)).toContain("Song A");
    expect(lies).toEqual([]);
  });

  it("is back to what it was when the server never had it", async () => {
    await openWorkspace();
    state().setTrackEnergy("a", 5);
    await flush();
    open = [];
    await wait(WRITE_LIMIT_MS);
    await answerAll();
    expect([energy(), energyThere()]).toEqual([2, 2]);
    expect(failures()).toHaveLength(1);
    expect(state().saveState).toBe("saved");
  });

  it("gives way to one that was asked for since, the old one too", async () => {
    for (const next of [3, 2]) {
      await openWorkspace();
      state().setTrackEnergy("a", 5);
      await flush();
      request("updateTrackEnergy").doSilently();
      state().setTrackEnergy("a", next);
      await wait(WRITE_LIMIT_MS);
      await answerAll();
      expect([energy(), energyThere()]).toEqual([next, next]);
      expect(failures()).toEqual([]);
      expect(state().saveState).toBe("saved");
      state().closeWorkspace();
    }
  });
});

describe.each([
  ["a gateway's error", GATEWAY],
  ["a dropped connection", DROPPED],
])("a rating whose answer is %s", (_what, instead) => {
  const energy = () => state().tracks.find((track) => track.id === "a")!.energy;
  const energyThere = () => ratings.get("a") ?? 2;

  it("is read again before it is said to be saved", async () => {
    await openWorkspace();
    state().setTrackEnergy("a", 5);
    await flush();
    await request("updateTrackEnergy").garble(instead);

    expect(energy()).toBe(2);
    expect(state().saveState).not.toBe("saved");
    expect(hasOpenWork()).toBe(true);
    await answerAll();
    expect([energy(), energyThere()]).toEqual([5, 5]);
    expect(state().saveState).toBe("saved");
    expect(failures().at(-1)).toContain("Song A");
    expect(lies).toEqual([]);
  });

  it("is back to what it was when the server never had it", async () => {
    await openWorkspace();
    state().setTrackEnergy("a", 5);
    await flush();
    await request("updateTrackEnergy").refuse(instead);
    expect(state().saveState).not.toBe("saved");
    await answerAll();

    expect([energy(), energyThere()]).toEqual([2, 2]);
    expect(failures()).toHaveLength(1);
    expect(state().saveState).toBe("saved");
  });

  it.each([3, 2])("gives way to one that was asked for since: %i", async (next) => {
    for (const isDone of [true, false]) {
      await openWorkspace();
      state().setTrackEnergy("a", 5);
      await flush();
      state().setTrackEnergy("a", next);
      if (isDone) await request("updateTrackEnergy").garble(instead);
      else await request("updateTrackEnergy").refuse(instead);
      expect(energy()).toBe(next);
      await answerAll();
      expect([energy(), energyThere()]).toEqual([next, next]);
      expect(failures()).toEqual([]);
      expect(state().saveState).toBe("saved");
      state().closeWorkspace();
    }
  });
});

describe("a set that is gone by the time it is read again", () => {
  it("is closed, though its effects cannot be read either", async () => {
    await openWorkspace();
    const gone = new ApiError("Set not found", 404);
    state().addTrackToSet("d");
    await flush();
    await request("addSetItem").refuse(GATEWAY);
    await request("listSetEffects").refuse(gone);
    await request("getSet").refuse(gone);
    await wait(60_000);

    expect(state().setId).toBeNull();
    expect(failures().at(-1)).toContain("Friday is no longer there");
    expect(state().saveState).toBe("saved");
    expect(open).toEqual([]);
  });
});

describe("a workspace that is closed with work still open", () => {
  /** What somebody who signs in again gets: the same set, as the server has it. */
  it("leaves nothing behind for the next one to wait for", async () => {
    await openWorkspace();
    state().addTrackToSet("d");
    state().reorderSet(0, 2);
    state().trimSetItem("item-b", { inSeconds: 5, outSeconds: null });
    state().updateTransition("mix-ab", { bars: 32 });
    state().moveNode("node-a", 40, 40);
    state().setTrackEnergy("a", 5);
    await flush();
    state().closeWorkspace();
    expect(hasOpenWork()).toBe(false);
    expect(failures().at(-1)).toContain("may not be saved");
    const late = [...open];
    open = [];
    sent = [];

    await openWorkspace();
    expect(state().saveState).toBe("saved");
    sent = [];
    state().reorderSet(2, 1);
    await flush();
    // Sent straight away, and to the place it was moved to.
    expect(sent).toEqual(["reorderSetItem"]);
    await request("reorderSetItem").answer();
    expect(orderOnServer()).toBe("a c b");
    expect(state().saveState).toBe("saved");

    // Whatever the old requests come to, this workspace is not theirs.
    for (const call of late) await call.refuse();
    await wait(2 * WRITE_LIMIT_MS);
    expect(order()).toBe("a c b");
    expect(state().transitions[0]!.bars).toBe(16);
    expect(sent).toEqual(["reorderSetItem"]);
    expect(state().saveState).toBe("saved");
  });

  it("says nothing when everything had been saved", async () => {
    await openWorkspace();
    state().closeWorkspace();
    expect(failures()).toEqual([]);
  });

  it("forgets the steps back that were waiting", async () => {
    await openWorkspace();
    state().reorderSet(0, 1);
    await flush();
    state().undo();
    state().undo();
    state().closeWorkspace();
    open = [];
    await openWorkspace();
    state().reorderSet(0, 2);
    await flush();
    await request("reorderSetItem").answer();
    state().undo();
    await flush();
    await request("reorderSetItem").answer();
    expect(order()).toBe("a b c");
    expect(orderOnServer()).toBe("a b c");
  });
});

/**
 * A DJ who does a bit of everything, over a line that does not always say what
 * became of it. Whatever it was, "Saved" has to mean that the server has what is
 * on screen, and undo has to go on doing what it says.
 *
 * Each seed is one DJ, and a seed that fails here fails every time.
 */
describe("any run of all kinds of edits", () => {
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

  /** What was done and how it was answered, for a run that fails. */
  let did: string[] = [];

  /**
   * Cuts a song in two, or makes one of the parts of it where there are any.
   */
  function splitOrJoin({ below }: ReturnType<typeof dice>): void {
    const { items } = state().set;
    const at = items.findIndex(
      (item, index) =>
        item.outSeconds != null &&
        item.trackId === items[index + 1]?.trackId &&
        item.outSeconds === items[index + 1]!.inSeconds,
    );
    if (at !== -1) {
      state().joinSetItems(items[at]!.id, items[at + 1]!.id);
      return;
    }
    const item = items[below(items.length)];
    if (item === undefined) return;
    const [from, to] = [item.inSeconds ?? 0, item.outSeconds ?? 300];
    state().splitSetItem(item.id, Math.round((from + to) / 2));
  }

  /** Ratings, songs on the canvas, mixes, the set and its effects, in that order. */
  const onScreen = () => [
    state().tracks.map(({ id, energy }) => `${id} ${energy}`).join(),
    state().nodes.map(({ id, trackId, x, y }) => `${id} ${trackId} ${x},${y}`).sort().join(),
    state()
      .transitions.map((mix) => `${mix.id} ${mix.sourceTrackId}-${mix.targetTrackId} ${mix.technique} ${mix.bars}`)
      .sort()
      .join(),
    state()
      .set.items.map((item) => `${item.id} ${item.inSeconds ?? null}-${item.outSeconds ?? null}`)
      .join(),
    effectsState().effects.map((clip) => `${clip.setItemId} ${clip.startSeconds}`).sort().join(),
  ];
  const onServer = () => [
    state().tracks.map(({ id }) => `${id} ${ratings.has(id) ? ratings.get(id) : 2}`).join(),
    nodes.map(({ id, trackId, x, y }) => `${id} ${trackId} ${x},${y}`).sort().join(),
    mixes
      .map((mix) => `${mix.id} ${mix.fromTrackId}-${mix.toTrackId} ${mix.technique} ${mix.bars}`)
      .sort()
      .join(),
    songs.map((song) => `${song.id} ${song.inSeconds}-${song.outSeconds}`).join(),
    clips.map((clip) => `${clip.setItemId} ${clip.startSeconds}`).sort().join(),
  ];
  function expectSaved(): void {
    expect(state().saveState, did.join("\n")).toBe("saved");
    expect(hasOpenWork(), did.join("\n")).toBe(false);
    expect(onScreen(), did.join("\n")).toEqual(onServer());
    expect(lies, did.join("\n")).toEqual([]);
  }

  async function work(
    seed: number,
    { refusals = 0, unsaid = 0, losses = 0 },
    isSplitting: boolean,
  ): Promise<void> {
    const luck = dice(seed);
    const { chance, below } = luck;
    await openWorkspace();
    did = [`seed ${seed}`];
    for (let turn = 0; turn < 16; turn += 1) {
      const kind = below(isSplitting ? 15 : 11);
      const trackId = "abcde"[below(5)]!;
      const item = state().set.items[below(state().set.items.length)];
      const node = state().nodes[below(state().nodes.length)];
      const mix = state().transitions[below(state().transitions.length)];
      const clip = effectsState().effects[below(effectsState().effects.length)];
      if (kind <= 2) state().setTrackEnergy(trackId, chance(0.1) ? null : 1 + below(5));
      else if (kind === 3) state().addTrackToGraph(trackId, below(20) * 10, below(20) * 10);
      else if (kind === 4 && node) state().removeNode(node.id, node.trackId);
      else if (kind === 5 && node) state().moveNode(node.id, below(20) * 10, below(20) * 10);
      else if (kind === 6 && mix) state().updateTransition(mix.id, { bars: 1 + below(64) });
      else if (kind === 7) void state().createTransition("b", "c", chance(0.5) ? "cut" : "blend");
      else if (kind === 8 && item) {
        const [inSeconds, outSeconds] = [below(10) * 5, chance(0.5) ? null : 200 + below(10) * 5];
        state().trimSetItem(item.id, { inSeconds, outSeconds });
      } else if (kind === 9 && clip) effectsState().update(clip.id, { startSeconds: below(20) * 5 });
      else if (kind === 9 && item) effectsState().create(echoOn(item.id));
      else if (kind === 10 && chance(0.6)) state().undo();
      else if (kind === 10) state().redo();
      else if (kind > 10) splitOrJoin(luck);
      did.push(`${kind}: ${onScreen().join(" | ")}`);

      if (chance(0.4)) await flush();
      if (chance(0.4)) await wait(700);
      while (open.length > 0 && chance(0.6)) {
        const call = open[below(open.length)]!;
        const [isDone, isLost] = [chance(0.7), chance(losses)];
        const instead = chance(0.5) ? GATEWAY : DROPPED;
        did.push(`${call.name} ${String(call.of)}, ${isLost ? "lost" : ""} ${isDone} ${instead.message}`);
        if (isLost) {
          if (isDone) call.doSilently();
          open = open.filter((other) => other !== call);
        } else if (chance(refusals)) {
          did.push("refused");
          await call.refuse();
        } else if (chance(unsaid)) {
          if (isDone) await call.garble(instead);
          else await call.refuse(instead);
        } else {
          did.push("answered");
          await call.answer();
        }
      }
    }
    isAnswering = true;
    while (open.length > 0) await open[0]!.answer();
    for (let minute = 0; minute < 6; minute += 1) await wait(WRITE_LIMIT_MS);
  }

  it.each([
    ["when all of it is answered", {}],
    ["when some of it is refused", { refusals: 0.3 }],
    ["when some answers do not say what was done", { unsaid: 0.4 }],
    ["when none of them does", { unsaid: 1 }],
    ["when all of that happens and more", { refusals: 0.15, unsaid: 0.2, losses: 0.1 }],
  ])("is saved when it says so, %s", async (_when, how) => {
    // Every other one with songs that are split and joined as well.
    for (let seed = 1; seed <= 2 * SEEDS; seed += 1) {
      await work(seed, how, seed % 2 === 0);
      expectSaved();
      if (Object.keys(how).length === 0) {
        const wrong = failures().filter((said) => /^Could not|server/.test(said));
        expect(wrong, did.join("\n")).toEqual([]);
      }
      // Every step that is still offered can be taken, and is saved as well.
      for (const step of [() => state().undo(), () => state().redo()]) {
        for (let steps = 0; steps < 16; steps += 1) {
          step();
          await wait(1_000);
          did.push(`stepped: ${onScreen().join(" | ")}`);
          expectSaved();
        }
      }
      isAnswering = false;
      state().closeWorkspace();
      useWorkspace.setState({ messages: [] });
    }
  });
});
