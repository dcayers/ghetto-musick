import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../lib/api.js";
import * as setApi from "../lib/set-api.js";
import { ACTIVE_SET, NODES, TRACKS, TRANSITIONS } from "../lib/workspace-data.js";
import { contentsOf, type SongRow } from "./fake-set-edits.js";
import { historySettled, selectedSetItem, useWorkspace } from "./workspace.js";

/*
 * Only the requests are replaced. `ApiError` stays real: what is said after a
 * refusal is worked out from what the request threw.
 */
vi.mock("../lib/set-api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof setApi>()),
  addSetItem: vi.fn(),
  applySetEdits: vi.fn(),
  reorderSetItem: vi.fn(),
  trimSetItem: vi.fn(),
}));

/**
 * Trimming an item of the set, asserted at the store.
 *
 * A trim is shown at once and can be made faster than the server answers: a
 * held key moves a point many times a second. So what matters is what no
 * surface shows, which points the server is left holding after a burst, and
 * what is on screen after a refusal.
 */

const api = vi.mocked(setApi);

type ItemDto = Awaited<ReturnType<typeof setApi.trimSetItem>>;
type Points = setApi.TrimPoints;

const NONE: Points = { inSeconds: null, outSeconds: null };
const points = (inSeconds: number | null, outSeconds: number | null = null): Points => ({
  inSeconds,
  outSeconds,
});

const [FIRST, SECOND] = ACTIVE_SET.items as [
  (typeof ACTIVE_SET.items)[number],
  (typeof ACTIVE_SET.items)[number],
];

const titleOf = (trackId: string) => TRACKS.find((track) => track.id === trackId)!.title;
const TITLE = titleOf(FIRST.trackId);

function saved(id: string, trackId: string, trim: Points): ItemDto {
  return { id, trackId, position: 0, notes: null, ...trim } as unknown as ItemDto;
}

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

/** Lets every settled promise run its continuations. */
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
};

const itemAt = (index: number) => useWorkspace.getState().set.items[index]!;
const trimAt = (index: number): Points => ({
  inSeconds: itemAt(index).inSeconds ?? null,
  outSeconds: itemAt(index).outSeconds ?? null,
});
const trim = (itemId: string, to: Points) => useWorkspace.getState().trimSetItem(itemId, to);
const failures = () =>
  useWorkspace
    .getState()
    .messages.filter((message) => message.tone === "failure")
    .map((message) => message.message);
const sent = () => api.trimSetItem.mock.calls.map(([, itemId, to]) => [itemId, to]);

function reset(source: "demo" | "live"): void {
  vi.resetAllMocks();
  // Closes the set, and what the last test left to be read again with it.
  useWorkspace.setState({ source: "demo", graphId: null, setId: null });
  useWorkspace.setState({
    source,
    graphId: source === "live" ? "g1" : null,
    setId: source === "live" ? "s1" : null,
    tracks: TRACKS,
    nodes: NODES,
    transitions: TRANSITIONS,
    set: ACTIVE_SET,
    selectedTrackId: null,
    selectedTransitionId: null,
    selectedItemId: null,
    multiSelectedTrackIds: [],
    saveState: "saved",
    messages: [],
    undoOffer: null,
    past: [],
    future: [],
  });
  const items = () => useWorkspace.getState().set.items;
  api.trimSetItem.mockImplementation(async (_setId, itemId, to) =>
    saved(itemId, items().find((item) => item.id === itemId)!.trackId, to),
  );
  // Every list is done, so the set is as it is on screen.
  api.applySetEdits.mockImplementation(async (id) => {
    const songs = items().map(
      (item) => ({ ...NONE, ...item, notes: item.notes ?? null }) as SongRow,
    );
    return { ...contentsOf(id, { name: ACTIVE_SET.name, version: 1, songs, clips: [] }), ids: {} };
  });
}

describe("trimming in the demo", () => {
  beforeEach(() => reset("demo"));

  it("changes the item in this tab and sends nothing", () => {
    expect(trim(FIRST.id, points(32, 200))).toBe(true);

    expect(trimAt(0)).toEqual(points(32, 200));
    expect(trimAt(1)).toEqual(NONE);
    expect(api.trimSetItem).not.toHaveBeenCalled();
    expect(useWorkspace.getState().saveState).toBe("unsaved");
  });

  it("is one step of undo, which redo makes again", async () => {
    trim(FIRST.id, points(32));
    expect(useWorkspace.getState().past).toMatchObject([
      { kind: "trim-item", label: `Trim ${TITLE}` },
    ]);

    useWorkspace.getState().undo();
    await historySettled();
    expect(trimAt(0)).toEqual(NONE);

    useWorkspace.getState().redo();
    await historySettled();
    expect(trimAt(0)).toEqual(points(32));
  });

  it("is nothing at all when it changes nothing", () => {
    expect(trim(FIRST.id, NONE)).toBe(false);
    expect(trim("no-such-item", points(3))).toBe(false);
    expect(useWorkspace.getState().past).toHaveLength(0);
    expect(useWorkspace.getState().saveState).toBe("saved");
  });

  it("puts a song that was removed back with its trim", async () => {
    trim(FIRST.id, points(32, 200));
    useWorkspace.getState().removeSetItem(FIRST.id);
    expect(itemAt(0).id).toBe(SECOND.id);

    useWorkspace.getState().undo();
    await historySettled();
    expect(trimAt(0)).toEqual(points(32, 200));
  });
});

describe("a held key", () => {
  beforeEach(() => reset("demo"));

  it("is one step, however many beats it went", async () => {
    for (const at of [0.5, 1, 1.5, 2]) trim(FIRST.id, points(at));
    expect(useWorkspace.getState().past).toHaveLength(1);

    useWorkspace.getState().undo();
    await historySettled();
    expect(trimAt(0)).toEqual(NONE);
    useWorkspace.getState().redo();
    await historySettled();
    expect(trimAt(0)).toEqual(points(2));
  });

  it("does not swallow a trim of the other end, or of another clip", () => {
    trim(FIRST.id, points(4));
    trim(FIRST.id, points(4, 200));
    trim(SECOND.id, points(4));
    expect(useWorkspace.getState().past).toHaveLength(3);
  });
});

describe("trimming against the server", () => {
  beforeEach(() => reset("live"));

  it("is on screen before the server has answered, and is sent whole", async () => {
    const answer = deferred<ItemDto>();
    api.trimSetItem.mockReturnValueOnce(answer.promise);

    trim(FIRST.id, points(32.25));
    expect(trimAt(0)).toEqual(points(32.25));
    expect(useWorkspace.getState().saveState).toBe("saving");
    await settle();
    // Both points, always: one left out is a point left as it was.
    expect(api.trimSetItem).toHaveBeenCalledExactlyOnceWith("s1", FIRST.id, points(32.25));

    answer.resolve(saved(FIRST.id, FIRST.trackId, points(32.25)));
    await settle();
    expect(useWorkspace.getState().saveState).toBe("saved");
    expect(failures()).toEqual([]);
  });

  it("leaves the server with the last of a burst, one request at a time", async () => {
    const answer = deferred<ItemDto>();
    api.trimSetItem.mockReturnValueOnce(answer.promise);

    trim(FIRST.id, points(1));
    await settle();
    trim(FIRST.id, points(2));
    trim(FIRST.id, points(3));
    await settle();
    expect(sent()).toEqual([[FIRST.id, points(1)]]);

    // The answer to the first is out of date by the time it comes.
    answer.resolve(saved(FIRST.id, FIRST.trackId, points(1)));
    await settle();
    expect(sent()).toEqual([
      [FIRST.id, points(1)],
      [FIRST.id, points(3)],
    ]);
    expect(trimAt(0)).toEqual(points(3));
  });

  it("goes back and says so plainly when the server refuses", async () => {
    api.trimSetItem.mockRejectedValueOnce(new ApiError("The out point must be later", 400));

    trim(FIRST.id, points(32));
    await settle();

    expect(trimAt(0)).toEqual(NONE);
    expect(failures()).toEqual([
      `Could not trim ${TITLE}, so it plays as it did before. The out point must be later.`,
    ]);
    // Nothing happened, so there is nothing to undo.
    expect(useWorkspace.getState().past).toHaveLength(0);
    expect(useWorkspace.getState().saveState).toBe("saved");
  });

  it("goes back to what the server last took, not to the start", async () => {
    trim(FIRST.id, points(8));
    await settle();
    api.trimSetItem.mockRejectedValueOnce(new ApiError("The out point must be later", 422));
    trim(FIRST.id, points(8, 100));
    await settle();

    expect(trimAt(0)).toEqual(points(8));
    // The first is still a step that can be taken back.
    expect(useWorkspace.getState().past).toHaveLength(1);
  });

  it("does not say how a song plays that has left the set since", async () => {
    const answer = deferred<ItemDto>();
    api.trimSetItem.mockReturnValueOnce(answer.promise);

    trim(FIRST.id, points(32));
    await settle();
    useWorkspace.getState().removeSetItem(FIRST.id);
    answer.reject(new ApiError("The out point must be later", 422));
    await settle();

    expect(failures()).toEqual([`Could not trim ${TITLE}. The out point must be later.`]);
    expect(itemAt(0).id).toBe(SECOND.id);
  });

  it("undoes and redoes with a request each", async () => {
    trim(FIRST.id, points(32, 200));
    await settle();
    useWorkspace.getState().undo();
    await historySettled();
    expect(trimAt(0)).toEqual(NONE);
    useWorkspace.getState().redo();
    await historySettled();
    expect(trimAt(0)).toEqual(points(32, 200));
    expect(sent()).toEqual([
      [FIRST.id, points(32, 200)],
      [FIRST.id, NONE],
      [FIRST.id, points(32, 200)],
    ]);
  });

  it("keeps the trim and the step when the server refuses the undo", async () => {
    trim(FIRST.id, points(32));
    await settle();
    api.trimSetItem.mockRejectedValueOnce(new ApiError("The server said no", 403));
    useWorkspace.getState().undo();
    await historySettled();
    await settle();

    expect(trimAt(0)).toEqual(points(32));
    expect(useWorkspace.getState().past).toHaveLength(1);
    expect(failures()).toHaveLength(1);
  });

  it("puts a removed song back trimmed, and still selected under its new id", async () => {
    trim(FIRST.id, points(32, 200));
    await settle();
    useWorkspace.getState().selectSetItem(FIRST.id);
    api.addSetItem.mockResolvedValue(saved("item-new", FIRST.trackId, points(32, 200)) as never);

    useWorkspace.getState().removeSetItem(FIRST.id);
    await settle();
    expect(selectedSetItem(useWorkspace.getState())).toBeNull();
    useWorkspace.getState().undo();
    await historySettled();

    expect(api.addSetItem).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({ trackId: FIRST.trackId, inSeconds: 32, outSeconds: 200 }),
    );
    expect(trimAt(0)).toEqual(points(32, 200));
    expect(selectedSetItem(useWorkspace.getState())?.id).toBe("item-new");
  });

  it("waits for a song that is still being added, and is sent once it has a row", async () => {
    const answer = deferred<ItemDto>();
    api.addSetItem.mockReturnValue(answer.promise as never);
    useWorkspace.getState().addTrackToSet(FIRST.trackId);
    const last = ACTIVE_SET.items.length;

    expect(trim(itemAt(last).id, points(4))).toBe(true);
    expect(trimAt(last)).toEqual(points(4));
    await settle();
    expect(api.trimSetItem).not.toHaveBeenCalled();

    answer.resolve(saved("item-new", FIRST.trackId, NONE));
    await vi.waitFor(() => expect(sent()).toEqual([["item-new", points(4)]]));
    expect(itemAt(last).id).toBe("item-new");
    expect(trimAt(last)).toEqual(points(4));
    expect(failures()).toEqual([]);
  });
});

describe("the selected item", () => {
  beforeEach(() => reset("demo"));

  const state = () => useWorkspace.getState();

  it("is one place in the set, with its track beside it", () => {
    state().addTrackToSet(FIRST.trackId);
    const copy = state().set.items.at(-1)!;
    state().selectSetItem(copy.id);

    expect(state().selectedTrackId).toBe(FIRST.trackId);
    expect(selectedSetItem(state())?.id).toBe(copy.id);
  });

  it("is let go of by anything else that is selected", () => {
    const others: (() => void)[] = [
      () => state().selectTrack(FIRST.trackId),
      () => state().selectTransition(TRANSITIONS[0]!.id),
      () => state().setMultiSelection([FIRST.trackId]),
      () => state().clearSelection(),
      // Somewhere that sets the track itself and knows nothing of set items.
      () => useWorkspace.setState({ selectedTrackId: SECOND.trackId }),
    ];
    for (const select of others) {
      state().selectSetItem(FIRST.id);
      expect(selectedSetItem(state())?.id).toBe(FIRST.id);
      select();
      expect(selectedSetItem(state())).toBeNull();
    }
  });

  /** Adds the first song once more and picks that copy. */
  function pickCopy(): string {
    state().addTrackToSet(FIRST.trackId);
    const copy = state().set.items.at(-1)!.id;
    state().selectSetItem(copy);
    return copy;
  }

  // Everything that knows only of tracks goes by `selectedTrackId`, and would
  // take the first copy for the selected one: the track is not selected either.
  it("is no other copy of the song once it has been taken out", () => {
    const copy = pickCopy();
    state().removeSetItem(copy);
    expect([selectedSetItem(state()), state().selectedTrackId]).toEqual([null, null]);

    state().undo();
    expect(selectedSetItem(state())?.id).toBe(copy);
    expect(state().selectedTrackId).toBe(FIRST.trackId);
    state().redo();
    expect([selectedSetItem(state()), state().selectedTrackId]).toEqual([null, null]);
  });

  it("is no other copy of the song once its add has been undone", () => {
    pickCopy();
    state().undo();
    expect(state().set.items).toHaveLength(ACTIVE_SET.items.length);
    expect([selectedSetItem(state()), state().selectedTrackId]).toEqual([null, null]);
  });

  it("leaves its song in the inspector when there is no other copy to be taken for it", () => {
    state().selectSetItem(FIRST.id);
    state().removeSetItem(FIRST.id);
    expect([selectedSetItem(state()), state().selectedTrackId]).toEqual([null, FIRST.trackId]);
    state().undo();
    expect(selectedSetItem(state())?.id).toBe(FIRST.id);
  });

  it("stays when another song or another copy is taken out", () => {
    const copy = pickCopy();
    state().removeSetItem(FIRST.id);
    state().removeSetItem(SECOND.id);
    expect(selectedSetItem(state())?.id).toBe(copy);
  });

  it("does not come back with an undo when something else has been picked since", () => {
    const others: (() => void)[] = [
      () => state().selectTrack(SECOND.trackId),
      () => state().selectTransition(TRANSITIONS[0]!.id),
      () => state().clearSelection(),
      () => void state().createTransition(SECOND.trackId, FIRST.trackId, "cut"),
    ];
    for (const select of others) {
      reset("demo");
      state().selectSetItem(FIRST.id);
      state().removeSetItem(FIRST.id);
      select();
      const { selectedTrackId } = state();
      while (state().past.length > 0) state().undo();
      expect(state().set.items.map((item) => item.id)).toContain(FIRST.id);
      expect(selectedSetItem(state())).toBeNull();
      expect(state().selectedTrackId).toBe(selectedTrackId);
    }
  });

  it("lets go of a transition, and is no step of undo", () => {
    state().selectTransition(TRANSITIONS[0]!.id);
    state().selectSetItem(FIRST.id);
    expect(state().selectedTransitionId).toBeNull();
    expect(state().past).toHaveLength(0);
  });
});
