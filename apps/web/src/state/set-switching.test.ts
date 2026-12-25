import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../lib/api.js";
import { ACTIVE_SET_KEY } from "../lib/active-set.js";
import * as graphApi from "../lib/graph-api.js";
import * as setApi from "../lib/set-api.js";
import { ACTIVE_SET, NODES, TRACKS, TRANSITIONS } from "../lib/workspace-data.js";
import { editsRoute, rowOfSet } from "./fake-set-edits.js";
import {
  EMPTY_SET,
  WRITE_LIMIT_MS,
  hasOpenWork,
  historySettled,
  setWritesSettled,
  useWorkspace,
} from "./workspace.js";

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
  applySetEdits: vi.fn(),
  getSet: vi.fn(),
  listSets: vi.fn(),
  createSet: vi.fn(),
  renameSet: vi.fn(),
  deleteSet: vi.fn(),
}));

/**
 * Switching sets in a live workspace.
 *
 * The switch is where a set's in-flight writes, the undo stacks and a
 * remembered id all meet, and each one can silently put the wrong set's data
 * on screen: a rollback landing on the new timeline, an undo replaying the old
 * set's order, a reload opening a set the DJ left. None of it is reachable
 * from E2E without racing a real server, so it is held open by hand here.
 */

const api = vi.mocked(graphApi);
const sets = vi.mocked(setApi);

const OLD_SET = { ...ACTIVE_SET, id: "s1" };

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

type SetDetail = Awaited<ReturnType<typeof setApi.getSet>>;
type SetRecord = Awaited<ReturnType<typeof setApi.createSet>>;

function setRecord(id: string, name: string): SetRecord {
  return {
    id,
    workspaceId: "w1",
    name,
    targetBpm: null,
    targetKey: null,
    version: 1,
    createdAt: "2026-12-19T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
  };
}

type SetSummary = Awaited<ReturnType<typeof setApi.listSets>>[number];

/** A set as the list names it. */
function summary(id: string, name: string): SetSummary {
  return { ...setRecord(id, name), itemCount: 0 };
}

/** An empty set. Items carry full track DTOs, which none of these need. */
function emptySet(id: string, name: string): SetDetail {
  return { set: setRecord(id, name), items: [] };
}

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, String(value)),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  vi.stubGlobal("localStorage", memoryStorage());
  api.saveLayout.mockImplementation(async () => useWorkspace.getState().graphVersion + 1);
  sets.applySetEdits.mockImplementation(editsRoute({ row: rowOfSet(OLD_SET) }));
  useWorkspace.getState().closeWorkspace();
  useWorkspace.setState({
    source: "live",
    graphId: "g1",
    graphVersion: 1,
    setId: "s1",
    switchingSetId: null,
    tracks: TRACKS,
    nodes: NODES,
    transitions: TRANSITIONS,
    set: OLD_SET,
    saveState: "saved",
    boothOpen: false,
    messages: [],
    undoOffer: null,
    past: [],
    future: [],
  });
});

afterEach(async () => {
  await setWritesSettled();
  await historySettled();
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("switchSet", () => {
  it("opens the set, remembers it for the next reload, and says so", async () => {
    sets.getSet.mockResolvedValueOnce(emptySet("s2", "Warehouse"));

    const opened = await useWorkspace.getState().switchSet("s2");

    const state = useWorkspace.getState();
    expect(opened).toBe(true);
    expect(sets.getSet).toHaveBeenCalledWith("s2");
    expect(state.setId).toBe("s2");
    expect(state.set).toMatchObject({ id: "s2", name: "Warehouse", items: [] });
    expect(state.switchingSetId).toBeNull();
    expect(localStorage.getItem(ACTIVE_SET_KEY)).toBe("s2");
    expect(state.messages.at(-1)?.message).toBe("Opened Warehouse.");
  });

  it("does nothing when the set asked for is already open", async () => {
    expect(await useWorkspace.getState().switchSet("s1")).toBe(true);
    expect(sets.getSet).not.toHaveBeenCalled();
  });

  it("refuses in the demo, which has one set and no API", async () => {
    useWorkspace.setState({ source: "demo", setId: null });

    expect(await useWorkspace.getState().switchSet("s2")).toBe(false);
    expect(sets.getSet).not.toHaveBeenCalled();
    expect(useWorkspace.getState().messages.at(-1)?.message).toContain("The demo has one set");
  });

  it("waits for a set write still in flight, so its rollback lands on the set it was made to", async () => {
    // A reorder of the old set, held open.
    const reorder = deferred<setApi.SetEditsResult>();
    sets.applySetEdits.mockReturnValueOnce(reorder.promise);
    useWorkspace.getState().reorderSet(0, 2);
    const reordered = useWorkspace.getState().set.items;

    sets.getSet.mockResolvedValueOnce(emptySet("s2", "Warehouse"));
    const switching = useWorkspace.getState().switchSet("s2");
    await vi.advanceTimersByTimeAsync(0);

    // Still on the old set: the switch is waiting, and says it is.
    expect(useWorkspace.getState().setId).toBe("s1");
    expect(useWorkspace.getState().set.items).toBe(reordered);
    expect(useWorkspace.getState().switchingSetId).toBe("s2");

    // The server refuses the reorder. The rollback restores the OLD set's
    // order on the old set — it must not be written into Warehouse.
    reorder.reject(new ApiError("Failed to reorder the set", 409));
    expect(await switching).toBe(true);

    const state = useWorkspace.getState();
    expect(state.setId).toBe("s2");
    expect(state.set.items).toEqual([]);
    const refused = state.messages.find(({ tone }) => tone === "failure");
    expect(refused?.message).toMatch(/^Could not move .* Failed to reorder the set\.$/);
  });

  it("drops a slow switch that a later one overtook", async () => {
    const slow = deferred<SetDetail>();
    sets.getSet.mockReturnValueOnce(slow.promise);
    sets.getSet.mockResolvedValueOnce(emptySet("s3", "Closing"));

    const first = useWorkspace.getState().switchSet("s2");
    const second = useWorkspace.getState().switchSet("s3");
    expect(await second).toBe(true);

    slow.resolve(emptySet("s2", "Warehouse"));
    expect(await first).toBe(false);
    expect(useWorkspace.getState().setId).toBe("s3");
    expect(localStorage.getItem(ACTIVE_SET_KEY)).toBe("s3");
  });

  it("is called off by choosing the open set again", async () => {
    const slow = deferred<SetDetail>();
    sets.getSet.mockReturnValueOnce(slow.promise);

    const pending = useWorkspace.getState().switchSet("s2");
    await vi.advanceTimersByTimeAsync(0);
    expect(useWorkspace.getState().switchingSetId).toBe("s2");

    expect(await useWorkspace.getState().switchSet("s1")).toBe(true);
    expect(useWorkspace.getState().switchingSetId).toBeNull();

    slow.resolve(emptySet("s2", "Warehouse"));
    expect(await pending).toBe(false);
    expect(useWorkspace.getState().setId).toBe("s1");
  });

  it("says a deleted set is gone and stays on the open one", async () => {
    sets.getSet.mockRejectedValueOnce(new ApiError("Set not found", 404));

    expect(await useWorkspace.getState().switchSet("gone")).toBe(false);

    const state = useWorkspace.getState();
    expect(state.setId).toBe("s1");
    expect(state.set).toBe(OLD_SET);
    expect(state.switchingSetId).toBeNull();
    expect(state.messages.at(-1)).toMatchObject({
      tone: "failure",
      message: "That set no longer exists — it may have been deleted in another window.",
    });
  });

  it("keeps graph edits made after the last set edit undoable, and drops the rest", async () => {
    const { moveNode, reorderSet } = useWorkspace.getState();
    moveNode("node-opus", 10, 10); // graph — below the set edit, dropped
    reorderSet(0, 1); // set — dropped
    moveNode("node-opus", 20, 20); // graph — kept
    await vi.runAllTimersAsync();
    expect(useWorkspace.getState().past).toHaveLength(3);

    sets.getSet.mockResolvedValueOnce(emptySet("s2", "Warehouse"));
    await useWorkspace.getState().switchSet("s2");

    const state = useWorkspace.getState();
    expect(state.past.map((entry) => entry.kind)).toEqual(["move-track"]);
    expect(state.messages.at(-1)?.message).toBe(
      "Opened Warehouse. Undo no longer reaches edits to the previous set.",
    );

    // Stepping over the kept move leaves the new set exactly as it is.
    useWorkspace.getState().undo();
    await historySettled();
    expect(useWorkspace.getState().set).toMatchObject({ id: "s2", items: [] });
    expect(useWorkspace.getState().nodes.find((node) => node.id === "node-opus")).toMatchObject({
      x: 10,
      y: 10,
    });
    expect(sets.applySetEdits).toHaveBeenCalledTimes(1);
  });

  it("keeps all history when no edit touched the set", async () => {
    useWorkspace.getState().moveNode("node-opus", 10, 10);
    await vi.runAllTimersAsync();

    sets.getSet.mockResolvedValueOnce(emptySet("s2", "Warehouse"));
    await useWorkspace.getState().switchSet("s2");

    expect(useWorkspace.getState().past).toHaveLength(1);
    expect(useWorkspace.getState().messages.at(-1)?.message).toBe("Opened Warehouse.");
  });

  it("closes the booth, whose position counted the old running order", async () => {
    useWorkspace.setState({ boothOpen: true });
    sets.getSet.mockResolvedValueOnce(emptySet("s2", "Warehouse"));

    await useWorkspace.getState().switchSet("s2");

    expect(useWorkspace.getState().boothOpen).toBe(false);
  });
});

describe("createSet", () => {
  it("creates an empty set and opens it without a second read", async () => {
    sets.createSet.mockResolvedValueOnce(setRecord("s2", "Saturday"));

    const id = await useWorkspace.getState().createSet("  Saturday  ");

    expect(id).toBe("s2");
    expect(sets.createSet).toHaveBeenCalledWith({ name: "Saturday" });
    expect(sets.getSet).not.toHaveBeenCalled();
    const state = useWorkspace.getState();
    expect(state.setId).toBe("s2");
    expect(state.set).toMatchObject({ id: "s2", name: "Saturday", items: [] });
    expect(localStorage.getItem(ACTIVE_SET_KEY)).toBe("s2");
    expect(state.messages.at(-1)?.message).toBe("Created Saturday.");
  });

  it("is the way out of a workspace with no set", async () => {
    useWorkspace.setState({ setId: null, set: { ...OLD_SET, id: "", name: "No set", items: [] } });
    sets.createSet.mockResolvedValueOnce(setRecord("s2", "First"));

    await useWorkspace.getState().createSet("First");

    expect(useWorkspace.getState().setId).toBe("s2");
  });

  it("reports a refused create and leaves the open set alone", async () => {
    sets.createSet.mockRejectedValueOnce(new ApiError("Failed to create set", 422));

    expect(await useWorkspace.getState().createSet("Saturday")).toBeNull();
    expect(useWorkspace.getState().setId).toBe("s1");
    expect(useWorkspace.getState().messages.at(-1)).toMatchObject({
      tone: "failure",
      message: "Failed to create set",
    });
  });

  it("refuses a blank name before asking the server", async () => {
    expect(await useWorkspace.getState().createSet("   ")).toBeNull();
    expect(sets.createSet).not.toHaveBeenCalled();
  });
});

describe("renameSet", () => {
  it("renames the open set once the server agrees", async () => {
    sets.renameSet.mockResolvedValueOnce(setRecord("s1", "Rooftop, extended"));

    expect(await useWorkspace.getState().renameSet("Rooftop, extended")).toBe(true);

    expect(sets.renameSet).toHaveBeenCalledWith("s1", "Rooftop, extended");
    expect(useWorkspace.getState().set.name).toBe("Rooftop, extended");
  });

  it("keeps the new name when an undo restores an older snapshot of the set", async () => {
    useWorkspace.getState().reorderSet(0, 1);
    await vi.runAllTimersAsync();
    sets.renameSet.mockResolvedValueOnce(setRecord("s1", "Renamed"));
    await useWorkspace.getState().renameSet("Renamed");

    useWorkspace.getState().undo();
    await historySettled();

    expect(useWorkspace.getState().set.name).toBe("Renamed");
    expect(useWorkspace.getState().set.items).toEqual(OLD_SET.items);
  });

  it("leaves the name alone when the server refuses", async () => {
    sets.renameSet.mockRejectedValueOnce(new ApiError("Failed to rename the set", 422));

    expect(await useWorkspace.getState().renameSet("Nope")).toBe(false);
    expect(useWorkspace.getState().set.name).toBe(OLD_SET.name);
    expect(useWorkspace.getState().messages.at(-1)?.tone).toBe("failure");
  });
});

/**
 * Deleting a set. The server cannot give one back, with its published
 * versions, so what matters here is what is left on screen afterwards: never
 * the set that is gone, whichever way the requests around it turn out.
 */
describe("deleteSet", () => {
  it("deletes the open set and opens the newest one left", async () => {
    sets.deleteSet.mockResolvedValueOnce(undefined);
    // The list still names the deleted set: it was read before the delete settled.
    sets.listSets.mockResolvedValueOnce([summary("s1", OLD_SET.name), summary("s3", "Rooftop"), summary("s2", "Warehouse")]);
    sets.getSet.mockResolvedValueOnce(emptySet("s3", "Rooftop"));

    expect(await useWorkspace.getState().deleteSet("s1")).toBe(true);

    const state = useWorkspace.getState();
    expect(sets.deleteSet).toHaveBeenCalledWith("s1");
    expect(sets.getSet).toHaveBeenCalledWith("s3");
    expect(state.setId).toBe("s3");
    expect(state.set).toMatchObject({ id: "s3", name: "Rooftop" });
    expect(state.switchingSetId).toBeNull();
    expect(localStorage.getItem(ACTIVE_SET_KEY)).toBe("s3");
    // One message for both halves, so "deleted" is not lost under "opened".
    expect(state.messages.at(-1)?.message).toBe(`Deleted ${OLD_SET.name}. Opened Rooftop.`);
  });

  it("leaves the workspace with no set when it was the last one", async () => {
    localStorage.setItem(ACTIVE_SET_KEY, "s1");
    sets.deleteSet.mockResolvedValueOnce(undefined);
    sets.listSets.mockResolvedValueOnce([]);

    expect(await useWorkspace.getState().deleteSet("s1")).toBe(true);

    const state = useWorkspace.getState();
    expect(state.setId).toBeNull();
    expect(state.set).toBe(EMPTY_SET);
    expect(sets.getSet).not.toHaveBeenCalled();
    // A reload must not go looking for the set that is gone.
    expect(localStorage.getItem(ACTIVE_SET_KEY)).toBeNull();
    expect(state.messages.at(-1)?.message).toBe(`Deleted ${OLD_SET.name}. This workspace has no sets now.`);
  });

  it("keeps the set on screen when the server refuses, and says so", async () => {
    sets.deleteSet.mockRejectedValueOnce(new ApiError("Failed to delete the set", 422));

    expect(await useWorkspace.getState().deleteSet("s1")).toBe(false);

    const state = useWorkspace.getState();
    expect(state.setId).toBe("s1");
    expect(state.set).toBe(OLD_SET);
    expect(sets.listSets).not.toHaveBeenCalled();
    expect(state.messages.at(-1)).toMatchObject({ tone: "failure", message: "Failed to delete the set" });
  });

  it("counts a set another window already deleted as gone", async () => {
    sets.deleteSet.mockRejectedValueOnce(new ApiError("Set not found", 404));
    sets.listSets.mockResolvedValueOnce([summary("s2", "Warehouse")]);
    sets.getSet.mockResolvedValueOnce(emptySet("s2", "Warehouse"));

    expect(await useWorkspace.getState().deleteSet("s1")).toBe(true);
    expect(useWorkspace.getState().setId).toBe("s2");
  });

  it("takes the set down even when no other set can be read", async () => {
    sets.deleteSet.mockResolvedValueOnce(undefined);
    sets.listSets.mockRejectedValueOnce(new ApiError("Failed to load sets", 500));

    expect(await useWorkspace.getState().deleteSet("s1")).toBe(true);

    // The set is gone on the server. Left on screen, every edit to it would fail.
    const state = useWorkspace.getState();
    expect(state.setId).toBeNull();
    expect(state.set).toBe(EMPTY_SET);
    expect(state.messages.at(-1)).toMatchObject({
      tone: "failure",
      message: `Deleted ${OLD_SET.name}, but could not open another set: Failed to load sets`,
    });
  });

  it("waits for a set write still in flight before deleting", async () => {
    const reorder = deferred<setApi.SetEditsResult>();
    sets.applySetEdits.mockReturnValueOnce(reorder.promise);
    useWorkspace.getState().reorderSet(0, 2);

    sets.deleteSet.mockResolvedValueOnce(undefined);
    sets.listSets.mockResolvedValueOnce([]);
    const deleting = useWorkspace.getState().deleteSet("s1");
    await vi.advanceTimersByTimeAsync(0);

    // The reorder has not come back, so the delete has not gone out: it would
    // otherwise land on a set that no longer exists and report a failure.
    expect(sets.deleteSet).not.toHaveBeenCalled();

    const [setId, key, edits] = sets.applySetEdits.mock.lastCall!;
    reorder.resolve(await editsRoute({ row: rowOfSet(OLD_SET) })(setId, key, edits));
    expect(await deleting).toBe(true);
    expect(sets.deleteSet).toHaveBeenCalledWith("s1");
  });

  it("drops undo steps that edited the deleted set", async () => {
    useWorkspace.getState().reorderSet(0, 2);
    await setWritesSettled();
    expect(useWorkspace.getState().past.length).toBeGreaterThan(0);

    sets.deleteSet.mockResolvedValueOnce(undefined);
    sets.listSets.mockResolvedValueOnce([]);
    await useWorkspace.getState().deleteSet("s1");

    expect(useWorkspace.getState().past).toEqual([]);
  });

  it("closes the booth, which was counting the deleted running order", async () => {
    useWorkspace.setState({ boothOpen: true });
    sets.deleteSet.mockResolvedValueOnce(undefined);
    sets.listSets.mockResolvedValueOnce([]);

    await useWorkspace.getState().deleteSet("s1");

    expect(useWorkspace.getState().boothOpen).toBe(false);
  });

  it("leaves the open set alone when another set is deleted", async () => {
    sets.deleteSet.mockResolvedValueOnce(undefined);

    expect(await useWorkspace.getState().deleteSet("s2")).toBe(true);

    expect(useWorkspace.getState().setId).toBe("s1");
    expect(useWorkspace.getState().set).toBe(OLD_SET);
    expect(sets.listSets).not.toHaveBeenCalled();
  });

  it("refuses in the demo, which has no server to delete from", async () => {
    useWorkspace.setState({ source: "demo", setId: null });

    expect(await useWorkspace.getState().deleteSet("s1")).toBe(false);
    expect(sets.deleteSet).not.toHaveBeenCalled();
  });
});

/**
 * A gateway's error, a dropped connection and no answer at all say nothing about
 * whether the server did what it was asked. So none of them is taken for a "no".
 */
describe.each<[string, Error | null]>([
  ["a gateway's error", new ApiError("Bad gateway", 502)],
  ["a dropped connection", new TypeError("Failed to fetch")],
  ["half an answer", new SyntaxError("Unexpected end of JSON input")],
  ["no answer", null],
])("a set that is asked for something and answers with %s", (_what, error) => {
  /** The next of these requests is answered like that. */
  const lose = (request: { mockImplementationOnce: (answer: () => Promise<never>) => unknown }) =>
    request.mockImplementationOnce(() =>
      error === null ? new Promise(() => {}) : Promise.reject(error),
    );
  /** Until that has been taken in. */
  const outlast = () => vi.advanceTimersByTimeAsync(error === null ? WRITE_LIMIT_MS : 0);
  /** The open set as the server has it, under this name. */
  const openSet = (name: string): SetDetail => ({
    set: setRecord("s1", name),
    items: OLD_SET.items.map((item) => ({ ...item, track: { ...TRACKS[0]!, artists: [], tags: [] } })) as never,
  });
  const state = () => useWorkspace.getState();
  const said = () => state().messages.map(({ message }) => message);

  it("shows the name it has got after all", async () => {
    lose(sets.renameSet);
    const read = deferred<SetDetail>();
    sets.getSet.mockReturnValueOnce(read.promise);
    const renamed = state().renameSet("Rooftop, extended");
    expect(hasOpenWork()).toBe(true);
    expect(state().saveState).toBe("saving");
    await outlast();
    expect(await renamed).toBe(false);

    // Nobody knows yet what it is called.
    expect(state().set.name).toBe(OLD_SET.name);
    expect(hasOpenWork()).toBe(true);
    expect(state().saveState).not.toBe("saved");
    read.resolve(openSet("Rooftop, extended"));
    await vi.advanceTimersByTimeAsync(0);
    expect(state().set.name).toBe("Rooftop, extended");
    expect(state().set.items).toBe(OLD_SET.items);
    expect(said().at(-1)).toContain("Rooftop, extended");
    expect(state().saveState).toBe("saved");
  });

  it("keeps the name when it was not given another", async () => {
    lose(sets.renameSet);
    sets.getSet.mockResolvedValueOnce(openSet(OLD_SET.name));
    const renamed = state().renameSet("Rooftop, extended");
    await outlast();
    expect(await renamed).toBe(false);

    expect(state().set.name).toBe(OLD_SET.name);
    expect(said()).toHaveLength(1);
    expect(state().saveState).toBe("saved");
    expect(hasOpenWork()).toBe(false);
  });

  it("can be given the name it is shown with, while the server may have another", async () => {
    lose(sets.renameSet);
    sets.getSet.mockReturnValueOnce(new Promise(() => {}));
    sets.getSet.mockResolvedValue(openSet(OLD_SET.name));
    void state().renameSet("Rooftop, extended");
    await outlast();
    sets.renameSet.mockResolvedValueOnce(setRecord("s1", OLD_SET.name));
    // Once it has been read what the server has, or that has taken too long.
    const again = state().renameSet(OLD_SET.name);
    await vi.advanceTimersByTimeAsync(2 * WRITE_LIMIT_MS);
    expect(await again).toBe(true);

    expect(sets.renameSet).toHaveBeenLastCalledWith("s1", OLD_SET.name);
    expect(state().set.name).toBe(OLD_SET.name);
    expect(hasOpenWork()).toBe(false);
  });

  it("does not say that a new one was not made", async () => {
    lose(sets.createSet);
    const made = state().createSet("Saturday");
    await outlast();
    expect(await made).toBeNull();

    expect(state().setId).toBe("s1");
    expect(said()).toHaveLength(1);
    expect(said()[0]).toContain("Look for Saturday in the list of sets");
  });

  it("is taken for gone when it is", async () => {
    lose(sets.deleteSet);
    sets.getSet.mockRejectedValueOnce(new ApiError("Set not found", 404));
    sets.listSets.mockResolvedValueOnce([summary("s2", "Warehouse")]);
    sets.getSet.mockResolvedValueOnce(emptySet("s2", "Warehouse"));
    const deleted = state().deleteSet("s1");
    await outlast();
    expect(await deleted).toBe(true);

    expect(state().set.name).toBe("Warehouse");
    expect(said()).toEqual([`Deleted ${OLD_SET.name}. Opened Warehouse.`]);
    expect(hasOpenWork()).toBe(false);
  });

  it("stays when it is still there", async () => {
    lose(sets.deleteSet);
    sets.getSet.mockImplementation(async () => openSet(OLD_SET.name));
    const deleted = state().deleteSet("s1");
    await outlast();
    expect(await deleted).toBe(false);
    await vi.advanceTimersByTimeAsync(0);

    expect(state().set).toBe(OLD_SET);
    expect(said()).toHaveLength(1);
    expect(said()[0]).toContain("Could not delete");
    expect(hasOpenWork()).toBe(false);
  });

  it("is closed as soon as it is known to be gone", async () => {
    lose(sets.deleteSet);
    // The server is away for a while.
    sets.getSet.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    sets.getSet.mockRejectedValueOnce(new ApiError("Set not found", 404));
    const deleted = state().deleteSet("s1");
    await outlast();
    expect(await deleted).toBe(false);
    expect(said()[0]).toContain("Could not delete");
    await vi.advanceTimersByTimeAsync(60_000);

    expect(state().setId).toBeNull();
    expect(said().at(-1)).toContain(`${OLD_SET.name} is no longer there`);
    expect(hasOpenWork()).toBe(false);
  });

  it("is not in the way of the open one when it was another that was to go", async () => {
    lose(sets.deleteSet);
    sets.getSet.mockResolvedValueOnce(emptySet("s2", "Warehouse"));
    const deleted = state().deleteSet("s2");
    await outlast();
    expect(await deleted).toBe(false);

    expect(hasOpenWork()).toBe(false);
    // Nothing about the open one is in doubt, so only the other was looked for.
    expect(sets.getSet.mock.calls).toEqual([["s2"]]);
    expect(state().set).toBe(OLD_SET);
    expect(said()).toHaveLength(1);
  });
});
