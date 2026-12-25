import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../lib/api.js";
import * as setApi from "../lib/set-api.js";
import * as effectsApi from "../lib/set-effects-api.js";
import type { SetEffect } from "../lib/set-effects-api.js";
import { DEFAULT_PARAMS } from "../lib/set-effects.js";
import { TRACKS, type WorkspaceSet, type WorkspaceTrack } from "../lib/workspace-data.js";
import { contentsOf, editSetRow, type SongRow } from "./fake-set-edits.js";
import { usePlayback } from "./playback.js";
import { useSetEffects, type NewEffect } from "./set-effects.js";
import { historySettled, setWritesSettled, useWorkspace } from "./workspace.js";

vi.mock("../lib/set-effects-api.js", () => ({
  listSetEffects: vi.fn(),
  createSetEffect: vi.fn(),
  updateSetEffect: vi.fn(),
  deleteSetEffect: vi.fn(),
}));
vi.mock("../lib/set-api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof setApi>()),
  addSetItem: vi.fn(),
  applySetEdits: vi.fn(),
  getSet: vi.fn(),
  reorderSetItem: vi.fn(),
}));

/**
 * The effects store against a server that keeps rows, refuses when told to,
 * and can be held open.
 *
 * What is worth holding here is what a renderer cannot show: that a clip and
 * its row agree after any run of edits, however the answers are interleaved,
 * and that one undo steps over an effect as it does over anything else.
 */

const api = vi.mocked(effectsApi);
const sets = vi.mocked(setApi);

/* -------------------------------------------------------------- server -- */

let rows: SetEffect[] = [];
let songs: readonly SongRow[] = [];
let version = 1;
let nextRow = 0;
let nextItem = 0;
/** Errors to answer the next requests with, whichever they are. */
let refusals: Error[] = [];
/** Requests wait for this while it is set. */
let gate: Promise<void> | null = null;

const gone = () => new ApiError("Effect not found", 404);
const refused = () => new ApiError("The server said no.", 403);

async function answer(): Promise<void> {
  if (gate !== null) await gate;
  const refusal = refusals.shift();
  if (refusal) throw refusal;
}

/** Holds every request until the returned function is called. */
function holdRequests(): () => void {
  let open!: () => void;
  gate = new Promise((resolve) => (open = resolve));
  return () => {
    gate = null;
    open();
  };
}

function rowOf(over: Partial<SetEffect> = {}): SetEffect {
  nextRow += 1;
  return {
    id: `row-${nextRow}`,
    setId: "s1",
    setItemId: "item-a",
    kind: "echo",
    params: DEFAULT_PARAMS.echo,
    startSeconds: 10,
    durationSeconds: 8,
    createdAt: new Date(1_700_000_000_000 + nextRow * 1000).toISOString(),
    updatedAt: "2026-12-24T00:00:00.000Z",
    ...over,
  } as SetEffect;
}

/* ----------------------------------------------------------- workspace -- */

const track = (id: string): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  title: `Song ${id.toUpperCase()}`,
  bpm: 120,
  durationSeconds: 300,
  source: "local",
  isDemo: false,
});

const setOf = (id: string, ...trackIds: string[]): WorkspaceSet => ({
  id,
  name: "Friday",
  targetBpm: null,
  targetKey: null,
  items: trackIds.map((trackId) => ({ id: `item-${trackId}`, trackId, notes: null })),
});

const echo = (over: Partial<NewEffect> = {}): NewEffect =>
  ({
    kind: "echo",
    params: DEFAULT_PARAMS.echo,
    setItemId: "item-a",
    startSeconds: 60,
    durationSeconds: 16,
    ...over,
  }) as NewEffect;

const effects = () => useSetEffects.getState().effects;
const only = () => {
  expect(effects()).toHaveLength(1);
  return effects()[0]!;
};
const workspace = () => useWorkspace.getState();
const settled = async () => {
  await setWritesSettled();
  await historySettled();
};
const undo = async () => {
  workspace().undo();
  await settled();
};
const redo = async () => {
  workspace().redo();
  await settled();
};
const failures = () =>
  workspace()
    .messages.filter((message) => message.tone === "failure")
    .map((message) => message.message);
const labels = () => workspace().past.map((entry) => entry.label);
/** What the server holds, without what it decides for itself. */
const stored = () =>
  rows.map(({ setItemId, kind, startSeconds, durationSeconds, params }) => ({
    setItemId,
    kind,
    startSeconds,
    durationSeconds,
    params,
  }));

async function openLive(held: SetEffect[] = []): Promise<void> {
  rows = held;
  songs = ["a", "b"].map((id) => ({
    id: `item-${id}`,
    trackId: id,
    notes: null,
    inSeconds: null,
    outSeconds: null,
  }));
  useWorkspace.setState({
    source: "live",
    setId: "s1",
    set: setOf("s1", "a", "b"),
    tracks: [track("a"), track("b"), track("c")],
    transitions: [],
    nodes: [],
    selectedTrackId: null,
    selectedTransitionId: null,
    saveState: "saved",
    messages: [],
    past: [],
    future: [],
  });
  await vi.waitFor(() => expect(useSetEffects.getState().status).not.toBe("loading"));
}

beforeEach(() => {
  vi.clearAllMocks();
  refusals = [];
  gate = null;
  api.listSetEffects.mockImplementation(async () => {
    await answer();
    return [...rows];
  });
  api.createSetEffect.mockImplementation(async (_setId, effect) => {
    await answer();
    const row = rowOf({ ...effect, id: `row-${nextRow + 1}` } as SetEffect);
    rows = [...rows, row];
    return row;
  });
  api.updateSetEffect.mockImplementation(async (_setId, id, patch) => {
    await answer();
    const row = rows.find((held) => held.id === id);
    if (!row) throw gone();
    const next = { ...row, ...patch } as SetEffect;
    rows = rows.map((held) => (held === row ? next : held));
    return next;
  });
  api.deleteSetEffect.mockImplementation(async (_setId, id) => {
    await answer();
    if (!rows.some((held) => held.id === id)) throw gone();
    rows = rows.filter((held) => held.id !== id);
  });
  const set = () => ({ name: "Friday", version, songs, clips: rows });
  sets.getSet.mockImplementation(async (id) => contentsOf(id, set()));
  sets.applySetEdits.mockImplementation(async (id, edits, expected) => {
    await answer();
    const done = editSetRow(id, set(), edits, expected);
    ({ version, songs } = done.set);
    rows = [...done.set.clips];
    return { ...contentsOf(id, done.set), ids: done.ids };
  });
  sets.addSetItem.mockImplementation(async (_setId, { trackId, position }) => {
    await answer();
    nextItem += 1;
    const song = { id: `again-${nextItem}`, trackId, notes: null, inSeconds: null, outSeconds: null };
    songs = songs.toSpliced(position!, 0, song);
    return song as never;
  });
  sets.reorderSetItem.mockResolvedValue({} as never);
});

afterEach(async () => {
  await settled();
  // Closes the set, so the next test loads its own.
  useWorkspace.setState({ source: "demo", setId: null });
});

/* --------------------------------------------------------------- tests -- */

describe("loading", () => {
  it("reads the open set's effects, oldest first, and hands them to Play", async () => {
    const newer = rowOf({ createdAt: "2026-12-02T00:00:00.000Z", startSeconds: 0 });
    const older = rowOf({ createdAt: "2026-12-01T00:00:00.000Z", startSeconds: 50 });
    await openLive([newer, older]);

    expect(effects().map((effect) => effect.id)).toEqual([older.id, newer.id]);
    expect(usePlayback.getState().plan.entries[0]!.effects.map((effect) => effect.id)).toEqual([
      older.id,
      newer.id,
    ]);
  });

  it("starts over for another set, and drops an answer that comes too late", async () => {
    await openLive([rowOf()]);
    const release = holdRequests();
    useWorkspace.setState({ setId: "s2", set: setOf("s2", "b") });
    expect(effects()).toEqual([]);

    // Moved on again before the second set's effects arrived.
    useWorkspace.setState({ source: "demo", setId: null });
    release();
    await Promise.resolve();
    expect(effects()).toEqual([]);
    expect(useSetEffects.getState().setId).toBeNull();
  });

  it("says when they cannot be read, adds nothing meanwhile, and tries again", async () => {
    refusals = [new ApiError("Database is down", 500)];
    await openLive([rowOf()]);
    expect(failures()).toEqual(["Could not load this set's effects. Database is down"]);

    expect(useSetEffects.getState().create(echo())).toBeNull();
    await vi.waitFor(() => expect(useSetEffects.getState().status).toBe("ready"));
    expect(effects()).toHaveLength(1);
  });

  it("is empty for the demo workspace, where an edit stays in memory", () => {
    useWorkspace.setState({ source: "demo", setId: null, set: setOf("demo", "a"), past: [], future: [] });
    expect(effects()).toEqual([]);

    const id = useSetEffects.getState().create(echo())!;
    useSetEffects.getState().update(id, { startSeconds: 70 });
    expect(only().startSeconds).toBe(70);
    workspace().undo();
    workspace().undo();
    expect(effects()).toEqual([]);
    expect(api.createSetEffect).not.toHaveBeenCalled();
  });
});

describe("editing", () => {
  it("adds a clip at once, and keeps its id when the server answers", async () => {
    await openLive();
    const release = holdRequests();
    const id = useSetEffects.getState().create(echo());

    expect(only()).toMatchObject({ id, startSeconds: 60 });
    expect(workspace().saveState).toBe("saving");
    release();
    await settled();
    expect(only().id).toBe(id);
    expect(stored()).toMatchObject([{ setItemId: "item-a", kind: "echo", startSeconds: 60 }]);
    expect(workspace().saveState).toBe("saved");
  });

  it("hands every change to Play straight away", async () => {
    await openLive();
    const release = holdRequests();
    const heard = () => usePlayback.getState().plan.entries[0]!.effects;

    const id = useSetEffects.getState().create(echo())!;
    expect(heard()).toMatchObject([{ id, startSeconds: 60 }]);
    useSetEffects.getState().update(id, { startSeconds: 62 });
    expect(heard()).toMatchObject([{ startSeconds: 62 }]);
    useSetEffects.getState().remove(id);
    expect(heard()).toEqual([]);
    release();
  });

  it("plays a clip that is being tried out in place of the saved one, and saves nothing", async () => {
    await openLive([rowOf()]);
    const effect = only();
    const trial = { ...effect, startSeconds: 99 };

    useSetEffects.getState().tryOut(trial);
    expect(usePlayback.getState().plan.entries[0]!.effects).toEqual([trial]);
    expect(only()).toBe(effect);

    useSetEffects.getState().tryOut({ ...trial, id: "a copy" });
    expect(usePlayback.getState().plan.entries[0]!.effects).toHaveLength(2);

    useSetEffects.getState().tryOut(null);
    expect(usePlayback.getState().plan.entries[0]!.effects).toEqual([effect]);
    expect(api.updateSetEffect).not.toHaveBeenCalled();
  });

  it("sends only what changed", async () => {
    await openLive([rowOf()]);
    useSetEffects.getState().update(only().id, { startSeconds: 12, durationSeconds: 8 });
    await settled();
    expect(api.updateSetEffect.mock.lastCall?.[2]).toEqual({ startSeconds: 12 });
  });

  it("does nothing at all for an edit that changes nothing", async () => {
    await openLive([rowOf()]);
    const { id, startSeconds } = only();
    const isChanged = useSetEffects
      .getState()
      .update(id, { startSeconds, params: { ...DEFAULT_PARAMS.echo } });
    expect(isChanged).toBe(false);
    expect(workspace().past).toEqual([]);
    expect(api.updateSetEffect).not.toHaveBeenCalled();
  });

  it("sends one more request for any number of edits made while one is open", async () => {
    await openLive([rowOf()]);
    const release = holdRequests();
    const { id } = only();
    for (const startSeconds of [11, 12, 13, 14]) {
      useSetEffects.getState().update(id, { startSeconds });
    }
    release();
    await settled();
    expect(api.updateSetEffect).toHaveBeenCalledTimes(2);
    expect(stored()).toMatchObject([{ startSeconds: 14 }]);
    expect(only().startSeconds).toBe(14);
  });

  it("changes and removes a clip whose add has not been answered yet", async () => {
    await openLive();
    const release = holdRequests();
    const kept = useSetEffects.getState().create(echo())!;
    const dropped = useSetEffects.getState().create(echo({ startSeconds: 100 }))!;
    useSetEffects.getState().update(kept, { startSeconds: 64 });
    useSetEffects.getState().remove(dropped);
    release();
    await settled();
    expect(stored()).toMatchObject([{ startSeconds: 64 }]);
    expect(failures()).toEqual([]);
  });

  it("lays one on a song the server has not added yet, and sends it once it has", async () => {
    await openLive();
    const release = holdRequests();
    workspace().addTrackToSet("c");
    const { id } = workspace().set.items.at(-1)!;
    expect(useSetEffects.getState().create(echo({ setItemId: id }))).not.toBeNull();
    expect(effects()).toHaveLength(1);
    expect(api.createSetEffect).not.toHaveBeenCalled();

    release();
    await settled();
    const added = workspace().set.items.at(-1)!;
    expect(added.id).not.toBe(id);
    expect(stored()).toMatchObject([{ setItemId: added.id, startSeconds: 60 }]);
    expect(only().setItemId).toBe(added.id);
    expect(failures()).toEqual([]);
  });
});

describe("a refusal", () => {
  it("takes back an add, and the undo that went with it", async () => {
    await openLive();
    refusals = [new ApiError("A set can hold at most 500 effects. Remove one to add another.", 409)];
    useSetEffects.getState().create(echo());
    await settled();
    expect(effects()).toEqual([]);
    expect(workspace().past).toEqual([]);
    expect(failures()).toEqual([
      "Could not add the echo to Song A. A set can hold at most 500 effects. Remove one to add another.",
    ]);
  });

  it("puts a changed clip back to what the server has", async () => {
    await openLive([rowOf()]);
    const { id } = only();
    useSetEffects.getState().update(id, { startSeconds: 20 });
    await settled();
    refusals = [refused()];
    useSetEffects.getState().update(id, { durationSeconds: 30 });
    await settled();
    expect(only()).toMatchObject({ id, startSeconds: 20, durationSeconds: 8 });
    // The move before it was accepted, and can still be undone.
    expect(labels()).toEqual(["Move Echo on Song A"]);
    expect(failures()).toEqual(["Could not stretch the echo on Song A. The server said no."]);
    expect(workspace().saveState).toBe("saved");
  });

  it("puts a removed clip back", async () => {
    await openLive([rowOf()]);
    const { id } = only();
    refusals = [refused()];
    useSetEffects.getState().remove(id);
    expect(effects()).toEqual([]);
    await settled();
    expect(only().id).toBe(id);
    expect(workspace().past).toEqual([]);
  });

  it("lets a newer edit have its own try, and reports nothing when that is taken", async () => {
    await openLive([rowOf()]);
    const { id } = only();
    const release = holdRequests();
    refusals = [refused()];
    useSetEffects.getState().update(id, { startSeconds: 20 });
    useSetEffects.getState().update(id, { startSeconds: 21 });
    release();
    await settled();
    expect(only().startSeconds).toBe(21);
    expect(stored()).toMatchObject([{ startSeconds: 21 }]);
    expect(failures()).toEqual([]);
  });

  it("drops a clip another window has removed, and says so", async () => {
    await openLive([rowOf()]);
    rows = [];
    useSetEffects.getState().update(only().id, { startSeconds: 20 });
    await settled();
    expect(effects()).toEqual([]);
    expect(failures()).toEqual([
      "Could not move the echo on Song A: another window has removed an effect on Song A. The set is shown as it is there now.",
    ]);
  });

  it("counts removing one that is already gone as done", async () => {
    await openLive([rowOf()]);
    rows = [];
    useSetEffects.getState().remove(only().id);
    await settled();
    expect(effects()).toEqual([]);
    expect(failures()).toEqual([]);
  });
});

describe("undo and redo", () => {
  it("steps over an add, a move, a stretch, a setting and a removal, one at a time", async () => {
    await openLive();
    const store = useSetEffects.getState();
    const id = store.create(echo())!;
    store.update(id, { startSeconds: 70 });
    store.update(id, { startSeconds: 70, durationSeconds: 20 });
    store.update(id, { params: { ...DEFAULT_PARAMS.echo, mix: 0.9 } });
    store.remove(id);
    await settled();
    expect(labels()).toEqual([
      "Add Echo to Song A",
      "Move Echo on Song A",
      "Stretch Echo on Song A",
      "Change Echo on Song A",
      "Remove Echo from Song A",
    ]);
    expect(stored()).toEqual([]);

    await undo();
    expect(only()).toMatchObject({ id, durationSeconds: 20, params: { mix: 0.9 } });
    expect(stored()).toMatchObject([{ durationSeconds: 20, params: { mix: 0.9 } }]);
    await undo();
    expect(stored()).toMatchObject([{ durationSeconds: 20, params: { mix: 0.5 } }]);
    await undo();
    expect(stored()).toMatchObject([{ startSeconds: 70, durationSeconds: 16 }]);
    await undo();
    expect(stored()).toMatchObject([{ startSeconds: 60 }]);
    await undo();
    expect(effects()).toEqual([]);
    expect(stored()).toEqual([]);

    for (let step = 0; step < 4; step += 1) await redo();
    expect(only()).toMatchObject({ id, startSeconds: 70, durationSeconds: 20 });
    expect(stored()).toMatchObject([{ startSeconds: 70, params: { mix: 0.9 } }]);
    await redo();
    expect(stored()).toEqual([]);
    expect(failures()).toEqual([]);
  });

  it("walks back several when they are pressed faster than the server answers", async () => {
    await openLive();
    const id = useSetEffects.getState().create(echo())!;
    useSetEffects.getState().update(id, { durationSeconds: 20 });
    const release = holdRequests();
    workspace().undo();
    workspace().undo();
    release();
    await settled();
    expect(effects()).toEqual([]);
    expect(stored()).toEqual([]);
  });

  it("takes back an edit the server has not answered yet, as soon as it has", async () => {
    await openLive([rowOf()]);
    const release = holdRequests();
    useSetEffects.getState().update(only().id, { startSeconds: 40 });
    workspace().undo();
    expect(only().startSeconds).toBe(40);
    release();
    await settled();
    expect(only().startSeconds).toBe(10);
    expect(stored()).toMatchObject([{ startSeconds: 10 }]);
  });

  it("makes one step of one setting changed twice, and two of two settings", async () => {
    await openLive([rowOf()]);
    const { id } = only();
    const { update } = useSetEffects.getState();
    const at = (over: object) => ({ params: { ...DEFAULT_PARAMS.echo, ...over } });
    update(id, at({ mix: 0.5 }));
    update(id, at({ mix: 0.6 }));
    update(id, at({ mix: 0.6, feedback: 0.2 }));
    await settled();

    await undo();
    expect(only().params).toEqual({ ...DEFAULT_PARAMS.echo, mix: 0.6 });
    await undo();
    expect(only().params).toEqual(DEFAULT_PARAMS.echo);
    expect(rows[0]!.params).toEqual(DEFAULT_PARAMS.echo);
  });

  it("lets go of the selection with the workspace's own", async () => {
    await openLive([rowOf()]);
    useSetEffects.getState().selectEffect(only().id);
    expect(useSetEffects.getState().selectedEffectId).toBe(only().id);
    workspace().clearSelection();
    expect(useSetEffects.getState().selectedEffectId).toBeNull();
  });

  it("makes one step of a held arrow key, and separate ones of separate edits", async () => {
    await openLive([rowOf()]);
    const { id } = only();
    for (const startSeconds of [10.5, 11, 11.5]) {
      useSetEffects.getState().update(id, { startSeconds });
    }
    useSetEffects.getState().update(id, { durationSeconds: 9 });
    await settled();
    expect(labels()).toEqual(["Move Echo on Song A", "Stretch Echo on Song A"]);
    await undo();
    await undo();
    expect(only()).toMatchObject({ startSeconds: 10, durationSeconds: 8 });
    await redo();
    expect(only().startSeconds).toBe(11.5);
  });

  it("puts the clip back as it was when the server refuses the undo, and keeps the step", async () => {
    await openLive([rowOf()]);
    useSetEffects.getState().update(only().id, { startSeconds: 40 });
    await settled();
    refusals = [refused()];
    await undo();
    expect(only().startSeconds).toBe(40);
    expect(labels()).toEqual(["Move Echo on Song A"]);
    expect(failures()[0]).toContain("Could not undo Move Echo on Song A. The server said no.");
    await undo();
    expect(only().startSeconds).toBe(10);
  });

  it("names the song a clip was moved to, and moves it back", async () => {
    await openLive([rowOf()]);
    useSetEffects.getState().update(only().id, { setItemId: "item-b", startSeconds: 5, durationSeconds: 4 });
    await settled();
    expect(labels()).toEqual(["Move Echo to Song B"]);
    await undo();
    expect(stored()).toMatchObject([{ setItemId: "item-a", startSeconds: 10, durationSeconds: 8 }]);
  });

  it("is cut off by opening another set", async () => {
    await openLive([rowOf()]);
    useSetEffects.getState().update(only().id, { startSeconds: 40 });
    await settled();
    const getSet = vi.spyOn(setApi, "getSet").mockResolvedValue({
      set: { id: "s2", name: "Other", targetBpm: null, targetKey: null },
      items: [],
    } as never);
    rows = [];
    await workspace().switchSet("s2");
    expect(workspace().past).toEqual([]);
    getSet.mockRestore();
  });
});

describe("a song and its effects", () => {
  const onA = () => rowOf({ setItemId: "item-a" });

  it("keeps them when the set is reordered", async () => {
    await openLive([onA()]);
    const before = effects();
    workspace().reorderSet(0, 1);
    await settled();
    expect(effects()).toBe(before);
  });

  it("takes them away with it, and brings them back under its new row on undo", async () => {
    await openLive([onA(), onA(), rowOf({ setItemId: "item-b" })]);
    const [first, second] = effects();
    workspace().removeSetItem("item-a");
    expect(effects()).toHaveLength(1);
    await settled();
    expect(stored()).toHaveLength(1);

    await undo();
    const item = workspace().set.items[0]!;
    expect(item.id).not.toBe("item-a");
    const back = effects().filter((effect) => effect.setItemId === item.id);
    expect(back.map((effect) => effect.id)).toEqual([first!.id, second!.id]);
    expect(stored().filter((row) => row.setItemId === item.id)).toHaveLength(2);
    expect(failures()).toEqual([]);

    // And again, from the row it has now.
    await redo();
    expect(effects()).toHaveLength(1);
    await undo();
    expect(effects()).toHaveLength(3);
    expect(stored()).toHaveLength(3);
  });

  it("still undoes what was done to them before the song went", async () => {
    await openLive([onA()]);
    const { id } = only();
    useSetEffects.getState().update(id, { startSeconds: 40 });
    useSetEffects.getState().remove(id);
    await settled();
    workspace().removeSetItem("item-a");
    await settled();

    await undo();
    await undo();
    expect(only()).toMatchObject({ id, startSeconds: 40 });
    expect(only().setItemId).toBe(workspace().set.items[0]!.id);
    await undo();
    expect(stored()).toMatchObject([{ startSeconds: 10, setItemId: only().setItemId }]);
    expect(failures()).toEqual([]);
  });

  it("leaves them alone when the server refuses to remove the song", async () => {
    await openLive([onA()]);
    const { id } = only();
    refusals = [refused()];
    workspace().removeSetItem("item-a");
    expect(effects()).toEqual([]);
    await settled();
    expect(only().id).toBe(id);
    expect(api.createSetEffect).not.toHaveBeenCalled();
  });

  it("puts one back as it was being saved when its song went", async () => {
    await openLive([onA()]);
    const release = holdRequests();
    useSetEffects.getState().update(only().id, { startSeconds: 44 });
    workspace().removeSetItem("item-a");
    release();
    await settled();
    expect(failures()).toEqual([]);
    await undo();
    expect(stored()).toMatchObject([{ startSeconds: 44 }]);
  });
});

describe("selection", () => {
  it("is one thing at a time: an effect, or a track, or a transition", async () => {
    await openLive([rowOf()]);
    const { id } = only();
    workspace().selectTrack("a");
    useSetEffects.getState().selectEffect(id);
    expect(workspace().selectedTrackId).toBeNull();
    expect(useSetEffects.getState().selectedEffectId).toBe(id);

    workspace().selectTrack("a");
    expect(useSetEffects.getState().selectedEffectId).toBeNull();

    useSetEffects.getState().selectEffect(id);
    workspace().selectTransition("tx-1");
    expect(useSetEffects.getState().selectedEffectId).toBeNull();

    useSetEffects.getState().selectEffect(id);
    expect(workspace().selectedTransitionId).toBeNull();
  });

  it("can be of several, with the one picked last for what is about one", async () => {
    await openLive([rowOf({ id: "r1" }), rowOf({ id: "r2" }), rowOf({ id: "r3" })]);
    const [first, second, third] = useSetEffects.getState().effects.map(({ id }) => id);
    const { selectEffect, selectEffects, toggleEffect } = useSetEffects.getState();
    const selected = () => {
      const { selectedEffectIds, selectedEffectId } = useSetEffects.getState();
      return [selectedEffectIds, selectedEffectId];
    };

    workspace().selectTrack("a");
    toggleEffect(second!);
    expect(workspace().selectedTrackId).toBeNull();
    toggleEffect(first!);
    expect(selected()).toEqual([[second, first], first]);
    toggleEffect(third!);
    toggleEffect(first!);
    expect(selected()).toEqual([[second, third], third]);
    // Taking out the one picked last makes it the one before.
    toggleEffect(third!);
    expect(selected()).toEqual([[second], second]);
    toggleEffect(second!);
    expect(selected()).toEqual([[], null]);

    selectEffects([first!, second!, third!], first);
    expect(selected()).toEqual([[first, second, third], first]);
    // A plain press is one again.
    selectEffect(second!);
    expect(selected()).toEqual([[second], second]);

    selectEffects([first!, second!]);
    workspace().selectTrack("a");
    expect(selected()).toEqual([[], null]);
  });

  it("keeps the rest of a group when one of it goes", async () => {
    await openLive([rowOf({ id: "r1" }), rowOf({ id: "r2" }), rowOf({ id: "r3" })]);
    const [first, second, third] = useSetEffects.getState().effects.map(({ id }) => id);
    useSetEffects.getState().selectEffects([first!, second!, third!], second);
    useSetEffects.getState().remove(second!);
    expect(useSetEffects.getState()).toMatchObject({
      selectedEffectIds: [first, third],
      selectedEffectId: third,
    });
  });

  it("is only of effects that are there: a box can be let go after they have gone", async () => {
    await openLive([rowOf({ id: "r1" }), rowOf({ id: "r2" }), rowOf({ id: "r3" })]);
    const [first, second, third] = useSetEffects.getState().effects.map(({ id }) => id);
    const { removeAll, selectEffects } = useSetEffects.getState();
    removeAll([first!, second!]);
    selectEffects([first!, second!, third!], second);
    expect(useSetEffects.getState()).toMatchObject({
      selectedEffectIds: [third],
      selectedEffectId: third,
    });

    // With none of them left, what is selected otherwise is not let go of.
    workspace().selectTrack("a");
    selectEffects([first!, second!]);
    expect(useSetEffects.getState()).toMatchObject({
      selectedEffectIds: [],
      selectedEffectId: null,
    });
    expect(workspace().selectedTrackId).toBe("a");
  });

  it("does not outlive the clip", async () => {
    await openLive([rowOf()]);
    const { id } = only();
    useSetEffects.getState().selectEffect(id);
    useSetEffects.getState().remove(id);
    expect(useSetEffects.getState().selectedEffectId).toBeNull();
  });
});
