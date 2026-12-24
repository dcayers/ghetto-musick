import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../lib/api.js";
import * as setApi from "../lib/set-api.js";
import * as effectsApi from "../lib/set-effects-api.js";
import type { SetEffect } from "../lib/set-effects-api.js";
import { DEFAULT_PARAMS } from "../lib/set-effects.js";
import { TRACKS, type WorkspaceTrack } from "../lib/workspace-data.js";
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
  removeSetItem: vi.fn(),
  reorderSetItem: vi.fn(),
  trimSetItem: vi.fn(),
}));

/**
 * Editing a set faster than the server answers, and when it says no.
 *
 * Against a server that keeps the running order and the effects itself, and
 * whose reply to any one request can be held back or turned into a refusal.
 * The question each time is the same: do the DJ's screen, the server and the
 * undo stack still tell one story once everything has been answered?
 */

/* -------------------------------------------------------------- server -- */

type Request =
  | "addSetItem"
  | "removeSetItem"
  | "reorderSetItem"
  | "trimSetItem"
  | "listSetEffects"
  | "createSetEffect"
  | "updateSetEffect"
  | "deleteSetEffect";

interface Row {
  id: string;
  trackId: string;
  notes: string | null;
  inSeconds: number | null;
  outSeconds: number | null;
}

let songs: Row[] = [];
let clips: SetEffect[] = [];
let made = 0;

/** What waits for the next request of each kind, oldest first. */
let held: { request: Request; refusal: Error | null; reply: Promise<void> }[] = [];
/** Lets every reply go, so that a test that failed halfway cannot hang the next. */
let releases: (() => void)[] = [];
/** Decides what becomes of a request nothing was arranged for. */
let fate: ((request: Request) => void) | null = null;
/** Every request that arrived, in order. */
let arrived: string[] = [];
/** Edits that have arrived and not been answered. */
let unanswered = 0;

const REFUSED = new ApiError("The server said no.", 500);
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
  if (request === "listSetEffects") return reply(request, work);
  unanswered += 1;
  try {
    return await reply(request, work);
  } finally {
    unanswered -= 1;
  }
}

async function reply<T>(request: Request, work: () => T): Promise<T> {
  fate?.(request);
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

function rowOf(id: string): Row {
  const row = songs.find((song) => song.id === id);
  if (row === undefined) throw missing("Set item");
  return row;
}

function serveEverything(): void {
  const sets = vi.mocked(setApi);
  const effects = vi.mocked(effectsApi);

  sets.addSetItem.mockImplementation((_set, input) =>
    serve("addSetItem", input.trackId, () => {
      made += 1;
      const { trackId, notes = null, inSeconds = null, outSeconds = null } = input;
      const row: Row = { id: `row-${made}`, trackId, notes, inSeconds, outSeconds };
      songs.splice(input.position ?? songs.length, 0, row);
      return { ...row } as never;
    }),
  );
  sets.removeSetItem.mockImplementation((_set, id) =>
    serve("removeSetItem", id, () => {
      songs = songs.filter((song) => song !== rowOf(id));
      // The database drops a set item's effects along with it.
      clips = clips.filter((clip) => clip.setItemId !== id);
    }),
  );
  sets.reorderSetItem.mockImplementation((_set, id, toIndex) =>
    serve("reorderSetItem", id, () => {
      const row = rowOf(id);
      songs = songs.filter((song) => song !== row);
      songs.splice(toIndex, 0, row);
      return { ...row } as never;
    }),
  );
  sets.trimSetItem.mockImplementation((_set, id, points) =>
    serve("trimSetItem", id, () => ({ ...Object.assign(rowOf(id), points) }) as never),
  );

  effects.listSetEffects.mockImplementation(() => serve("listSetEffects", "", () => [...clips]));
  effects.createSetEffect.mockImplementation((_set, effect) =>
    serve("createSetEffect", effect.setItemId, () => {
      rowOf(effect.setItemId);
      const clip = clipOf({ ...effect, id: `clip-${made + 1}` });
      clips.push(clip);
      return clip;
    }),
  );
  effects.updateSetEffect.mockImplementation((_set, id, patch) =>
    serve("updateSetEffect", id, () => {
      const clip = clips.find((row) => row.id === id);
      if (clip === undefined) throw missing("Effect");
      const next = { ...clip, ...patch } as SetEffect;
      clips = clips.map((row) => (row === clip ? next : row));
      return next;
    }),
  );
  effects.deleteSetEffect.mockImplementation((_set, id) =>
    serve("deleteSetEffect", id, () => {
      if (!clips.some((row) => row.id === id)) throw missing("Effect");
      clips = clips.filter((row) => row.id !== id);
    }),
  );
}

function clipOf(over: Partial<SetEffect> = {}): SetEffect {
  made += 1;
  return {
    kind: "echo",
    params: DEFAULT_PARAMS.echo,
    setItemId: "item-a",
    startSeconds: 10,
    durationSeconds: 8,
    ...over,
    id: over.id ?? `clip-${made}`,
    setId: "s1",
    createdAt: new Date(1_700_000_000_000 + made * 1000).toISOString(),
    updatedAt: "2026-12-24T00:00:00.000Z",
  } as SetEffect;
}

/* ----------------------------------------------------------- workspace -- */

const state = () => useWorkspace.getState();
const effectsState = () => useSetEffects.getState();

/** Lets every reply that is not being held run its course. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
}

async function settled(): Promise<void> {
  await setWritesSettled();
  await historySettled();
  await flush();
}

const track = (id: string): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  title: `Song ${id.toUpperCase()}`,
  bpm: 120,
  durationSeconds: 300,
  source: "local",
  isDemo: false,
});

const itemOf = (trackId: string) => state().set.items.find((item) => item.trackId === trackId)!;

/** The running order as letters, with any trim after its song: "a b[12] c". */
const spell = (
  items: readonly { trackId: string; inSeconds?: number | null; outSeconds?: number | null }[],
) =>
  items
    .map(({ trackId, inSeconds, outSeconds }) => {
      const points = [inSeconds ?? null, outSeconds ?? null];
      return points.every((point) => point === null)
        ? trackId
        : `${trackId}[${points.map((point) => point ?? "").join("-").replace(/-$/, "")}]`;
    })
    .join(" ");
const onScreen = () => spell(state().set.items);
const onServer = () => spell(songs);

/** Each effect as "song@start", in a settled order. */
const clipsOnScreen = () =>
  effectsState()
    .effects.map((effect) => {
      const song = state().set.items.find((item) => item.id === effect.setItemId);
      return `${song?.trackId ?? "nothing"}@${effect.startSeconds}`;
    })
    .sort();
const clipsOnServer = () =>
  clips.map((clip) => `${rowOf(clip.setItemId).trackId}@${clip.startSeconds}`).sort();

const labels = () => state().past.map((entry) => entry.label);
const failures = () =>
  state()
    .messages.filter((message) => message.tone === "failure")
    .map((message) => message.message);

/** Screen, server and their ids agree, with nothing left half-made. */
function expectAgreement(): void {
  expect(onScreen()).toBe(onServer());
  expect(state().set.items.map((item) => item.id)).toEqual(songs.map((song) => song.id));
  expect(clipsOnScreen()).toEqual(clipsOnServer());
}

async function openSet(trackIds: readonly string[], effects: SetEffect[] = []): Promise<void> {
  songs = trackIds.map((trackId) => ({
    id: `item-${trackId}`,
    trackId,
    notes: null,
    inSeconds: null,
    outSeconds: null,
  }));
  clips = effects;
  useWorkspace.setState({
    source: "live",
    graphId: "g1",
    setId: "s1",
    set: {
      id: "s1",
      name: "Friday",
      targetBpm: null,
      targetKey: null,
      items: songs.map((song) => ({ ...song })),
    },
    tracks: ["a", "b", "c", "d", "e"].map(track),
    nodes: [],
    transitions: [],
    selectedTrackId: null,
    selectedTransitionId: null,
    selectedItemId: null,
    saveState: "saved",
    messages: [],
    undoOffer: null,
    past: [],
    future: [],
  });
  await flush();
}

const echo = (setItemId: string, startSeconds: number): NewEffect =>
  ({
    kind: "echo",
    params: DEFAULT_PARAMS.echo,
    setItemId,
    startSeconds,
    durationSeconds: 16,
  }) as NewEffect;

const trim = (trackId: string, inSeconds: number | null) =>
  state().trimSetItem(itemOf(trackId).id, { inSeconds, outSeconds: null });
const undo = async () => {
  state().undo();
  await settled();
};
const redo = async () => {
  state().redo();
  await settled();
};

beforeEach(() => {
  vi.resetAllMocks();
  held = [];
  releases = [];
  fate = null;
  arrived = [];
  unanswered = 0;
  serveEverything();
});

afterEach(async () => {
  fate = null;
  for (const release of releases) release();
  await settled();
  // Closes the set, so the next test loads its own.
  useWorkspace.setState({ source: "demo", setId: null, graphId: null });
});

/* --------------------------------------------------------------- tests -- */

describe("a song the server has not answered for yet", () => {
  /** Both ways a song can be on screen before it has a row. */
  const ways: [string, () => Promise<() => Promise<void>>][] = [
    [
      "just added",
      async () => {
        await openSet(["a", "b"]);
        const answer = hold("addSetItem");
        state().addTrackToSet("c");
        return answer;
      },
    ],
    [
      "being put back by an undo",
      async () => {
        await openSet(["a", "b", "c"]);
        state().removeSetItem("item-c");
        await settled();
        const answer = hold("addSetItem");
        state().undo();
        await flush();
        return answer;
      },
    ],
  ];

  describe.each(ways)("%s", (_way, begin) => {
    it("can be taken out again", async () => {
      const answer = await begin();
      state().removeSetItem(itemOf("c").id);
      expect(onScreen()).toBe("a b");
      await flush();
      await answer();
      await settled();

      expect(onServer()).toBe("a b");
      expectAgreement();
      expect(failures()).toEqual([]);
      // And the removal is a step like any other.
      await undo();
      expect(onServer()).toBe("a b c");
      expectAgreement();
    });

    it("can be moved", async () => {
      const answer = await begin();
      state().reorderSet(2, 0);
      expect(onScreen()).toBe("c a b");
      await flush();
      await answer();
      await settled();

      expect(onServer()).toBe("c a b");
      expectAgreement();
      expect(failures()).toEqual([]);
    });

    it("can be trimmed", async () => {
      const answer = await begin();
      expect(trim("c", 12)).toBe(true);
      expect(onScreen()).toBe("a b c[12]");
      await flush();
      await answer();
      await settled();

      expect(onServer()).toBe("a b c[12]");
      expectAgreement();
      expect(failures()).toEqual([]);
      expect(state().saveState).toBe("saved");
    });

    it("can be edited by what still knows it under its first id", async () => {
      const answer = await begin();
      // A trim handle that was taken hold of before the answer, let go after.
      const { id } = itemOf("c");
      await answer();
      await settled();
      expect(itemOf("c").id).not.toBe(id);

      expect(state().trimSetItem(id, { inSeconds: 12, outSeconds: null })).toBe(true);
      const effectId = effectsState().create(echo(id, 30));
      expect(effectId).not.toBeNull();
      effectsState().update(effectId!, { setItemId: "item-a" });
      effectsState().update(effectId!, { setItemId: id });
      await settled();
      expect(onServer()).toBe("a b c[12]");
      expect(clipsOnServer()).toEqual(["c@30"]);
      expectAgreement();

      state().removeSetItem(id);
      await settled();
      expect(onServer()).toBe("a b");
      expectAgreement();
    });

    it("can be given an effect", async () => {
      const answer = await begin();
      expect(effectsState().create(echo(itemOf("c").id, 30))).not.toBeNull();
      expect(clipsOnScreen()).toEqual(["c@30"]);
      await flush();
      await answer();
      await settled();

      expect(clipsOnServer()).toEqual(["c@30"]);
      expectAgreement();
      expect(failures()).toEqual([]);
    });

    it("can have all four done to it at once", async () => {
      const answer = await begin();
      effectsState().create(echo(itemOf("c").id, 30));
      trim("c", 12);
      state().reorderSet(2, 1);
      state().removeSetItem(itemOf("a").id);
      await answer();
      await settled();

      expect(onServer()).toBe("c[12] b");
      expectAgreement();
      expect(failures()).toEqual([]);
    });
  });

  it("takes every edit made to it along when the add is refused", async () => {
    await openSet(["a", "b"]);
    const answer = hold("addSetItem", REFUSED);
    state().addTrackToSet("c");
    trim("c", 12);
    effectsState().create(echo(itemOf("c").id, 30));
    state().reorderSet(2, 0);
    trim("b", 5);
    await answer();
    await settled();

    expect(onServer()).toBe("a b[5]");
    expectAgreement();
    // One thing went wrong, so one thing is said.
    expect(failures()).toEqual(["The server said no."]);
    expect(labels()).toEqual(["Trim Song B"]);
  });

  it("waits to undo an add until there is a row to delete", async () => {
    await openSet(["a", "b"]);
    const answer = hold("addSetItem");
    state().addTrackToSet("c");
    state().undo();
    await flush();
    await answer();
    await settled();

    expect(onServer()).toBe("a b");
    expectAgreement();
    await redo();
    expect(onServer()).toBe("a b c");
    expectAgreement();
  });
});

describe("a change the server refused", () => {
  it("is not brought back by undoing a newer one: a trim", async () => {
    await openSet(["a", "b"], [clipOf({ setItemId: "item-b" })]);
    const answer = hold("trimSetItem", REFUSED);
    trim("a", 12);
    effectsState().update(effectsState().effects[0]!.id, { startSeconds: 40 });
    await answer();
    await settled();
    expect(onScreen()).toBe("a b");

    await undo();
    expect(clipsOnScreen()).toEqual(["b@10"]);
    expect(onScreen()).toBe("a b");
    expectAgreement();
    await redo();
    expect(onScreen()).toBe("a b");
    expectAgreement();
  });

  it("is not brought back by undoing a newer one: an add", async () => {
    await openSet(["a", "b"]);
    const answer = hold("addSetItem", REFUSED);
    state().addTrackToSet("c", 1);
    trim("b", 12);
    await answer();
    await settled();

    await undo();
    expect(onScreen()).toBe("a b");
    expectAgreement();
  });

  it("is not brought back by undoing a newer one: a removal", async () => {
    await openSet(["a", "b", "c"]);
    const answer = hold("removeSetItem", REFUSED);
    state().removeSetItem("item-a");
    trim("b", 12);
    await answer();
    await settled();
    expect(onScreen()).toBe("a b[12] c");

    await undo();
    expect(onScreen()).toBe("a b c");
    expectAgreement();
  });

  it("is not brought back by undoing a newer one: a move of the same song", async () => {
    await openSet(["a", "b", "c", "d"]);
    const answer = hold("reorderSetItem", REFUSED);
    state().reorderSet(0, 3);
    state().reorderSet(3, 1);
    expect(onScreen()).toBe("b a c d");
    await answer();
    await settled();
    expect(onScreen()).toBe("b a c d");
    expectAgreement();

    await undo();
    expect(onScreen()).toBe("a b c d");
    expectAgreement();
  });

  it("takes only itself off the screen: a move, and a trim made since", async () => {
    await openSet(["a", "b", "c"]);
    const answer = hold("reorderSetItem", REFUSED);
    state().reorderSet(0, 2);
    trim("b", 12);
    await flush();
    expect(onServer()).toBe("a b[12] c");
    await answer();
    await settled();

    expect(onScreen()).toBe("a b[12] c");
    expectAgreement();
    expect(labels()).toEqual(["Trim Song B"]);
  });

  it("takes only itself off the screen: a move, and a song added and one removed since", async () => {
    await openSet(["a", "b", "c", "d"]);
    const answer = hold("reorderSetItem", REFUSED);
    state().reorderSet(0, 3);
    state().addTrackToSet("e", 1);
    state().removeSetItem("item-d");
    await answer();
    await settled();

    expect(onScreen()).toBe("a b e c");
    expectAgreement();
  });

  it("is not a step any more, for an undo pressed before the answer came", async () => {
    await openSet(["a", "b", "c"]);
    trim("b", 12);
    await settled();
    const answer = hold("reorderSetItem", REFUSED);
    state().reorderSet(0, 2);
    state().undo();
    await answer();
    await settled();

    // The move is gone, which is what was asked for. The trim stays.
    expect(onScreen()).toBe("a b[12] c");
    expectAgreement();
    expect(labels()).toEqual(["Trim Song B"]);
    expect(state().future).toEqual([]);
  });
});

describe("an undo the server refused", () => {
  it("leaves a trim made meanwhile alone, and goes back under it", async () => {
    await openSet(["a", "b"], [clipOf({ setItemId: "item-b" })]);
    effectsState().update(effectsState().effects[0]!.id, { startSeconds: 40 });
    await settled();
    const answer = hold("updateSetEffect", REFUSED);
    state().undo();
    trim("a", 12);
    await answer();
    await settled();

    expect(onScreen()).toBe("a[12] b");
    expect(clipsOnScreen()).toEqual(["b@40"]);
    expectAgreement();
    expect(labels()).toEqual(["Move Echo on Song B", "Trim Song A"]);

    // So the next undo is of the newest edit.
    await undo();
    expect(onScreen()).toBe("a b");
    expect(clipsOnScreen()).toEqual(["b@40"]);
    await undo();
    expect(clipsOnScreen()).toEqual(["b@10"]);
    expectAgreement();
  });

  it("does not promise that Undo will try it again when something newer is in the way", async () => {
    await openSet(["a", "b", "c"]);
    state().reorderSet(0, 2);
    await settled();
    const answer = hold("reorderSetItem", REFUSED);
    state().undo();
    trim("a", 12);
    await answer();
    await settled();

    expect(onScreen()).toBe("b c a[12]");
    expectAgreement();
    expect(failures()).toHaveLength(1);
    expect(failures()[0]).toContain("Could not undo Move Song A in the set. The server said no.");
    expect(failures()[0]).not.toContain("Undo will try it again");
  });

  it("leaves no ghost when it was putting a song back", async () => {
    await openSet(["a", "b", "c"]);
    state().removeSetItem("item-b");
    await settled();
    const answer = hold("addSetItem", REFUSED);
    state().undo();
    trim("c", 12);
    trim("b", 5);
    await answer();
    await settled();

    expect(onScreen()).toBe("a c[12]");
    expectAgreement();
    expect(labels()).toEqual(["Remove Song B from the set", "Trim Song C"]);
    await undo();
    await undo();
    expect(onScreen()).toBe("a b c");
    expectAgreement();
  });

  it("is still there to redo when it was a redo", async () => {
    await openSet(["a", "b"]);
    state().removeSetItem("item-a");
    await settled();
    await undo();
    refuse("removeSetItem");
    await redo();

    expect(onScreen()).toBe("a b");
    expectAgreement();
    expect(state().past).toEqual([]);
    await redo();
    expect(onScreen()).toBe("b");
    expectAgreement();
  });
});

describe("removing a song whose effects are not loaded", () => {
  const onA = () => [clipOf(), clipOf({ startSeconds: 50 }), clipOf({ setItemId: "item-b" })];

  it("waits for them, so that an undo brings them all back", async () => {
    refuse("listSetEffects");
    await openSet(["a", "b"], onA());
    expect(effectsState().status).toBe("failed");

    const loaded = hold("listSetEffects");
    state().removeSetItem("item-a");
    await flush();
    // Off the screen at once; still on the server until its effects are known.
    expect(onScreen()).toBe("b");
    expect(onServer()).toBe("a b");
    await loaded();
    await settled();
    expect(onServer()).toBe("b");
    expect(clipsOnScreen()).toEqual(["b@10"]);

    await undo();
    expect(clipsOnServer()).toEqual(["a@10", "a@50", "b@10"]);
    expectAgreement();
  });

  it("waits for a read that is already on its way, and asks for no second one", async () => {
    const loaded = hold("listSetEffects");
    await openSet(["a", "b"], onA());
    state().removeSetItem("item-a");
    await flush();
    expect(onServer()).toBe("a b");
    await loaded();
    await settled();
    await undo();

    expect(clipsOnServer()).toEqual(["a@10", "a@50", "b@10"]);
    expectAgreement();
    expect(arrived.filter((request) => request === "listSetEffects")).toHaveLength(1);
  });

  it("puts the song back and says why when they cannot be read", async () => {
    refuse("listSetEffects");
    await openSet(["a", "b"], onA());
    useWorkspace.setState({ messages: [] });
    refuse("listSetEffects");
    state().removeSetItem("item-a");
    await settled();

    expect(onScreen()).toBe("a b");
    expect(onServer()).toBe("a b");
    expect(clips).toHaveLength(3);
    expect(state().past).toEqual([]);
    expect(failures()).toHaveLength(1);
    expect(failures()[0]).toContain("Song A");
    expect(failures()[0]).toContain("effects");
  });

  it("holds a removal that a redo makes just the same", async () => {
    await openSet(["a", "b"], onA());
    state().removeSetItem("item-a");
    await settled();
    await undo();
    useSetEffects.setState({ status: "failed" });
    refuse("listSetEffects");
    await redo();

    expect(onServer()).toBe("a b");
    expect(clips).toHaveLength(3);
    expect(onScreen()).toBe("a b");
    expect(failures().at(-1)).toContain("effects");
  });
});

describe("an effect still being saved when its song is taken out and put back", () => {
  it("is on the new row, whatever the late answer says", async () => {
    await openSet(["a", "b"], [clipOf()]);
    const answer = hold("updateSetEffect");
    effectsState().update(effectsState().effects[0]!.id, { startSeconds: 40 });
    await flush();
    state().removeSetItem("item-a");
    await flush();
    state().undo();
    await flush();
    expect(clipsOnServer()).toEqual(["a@40"]);
    await answer();
    await settled();

    expect(clipsOnScreen()).toEqual(["a@40"]);
    expectAgreement();
    expect(failures()).toEqual([]);

    // The clip that is saved from here on is the new one.
    effectsState().update(effectsState().effects[0]!.id, { startSeconds: 60 });
    await settled();
    expect(clipsOnServer()).toEqual(["a@60"]);
    expectAgreement();
  });

  it("is not lost to a late refusal either", async () => {
    await openSet(["a", "b"], [clipOf()]);
    const answer = hold("updateSetEffect", missing("Effect"));
    effectsState().update(effectsState().effects[0]!.id, { startSeconds: 40 });
    await flush();
    state().removeSetItem("item-a");
    await flush();
    state().undo();
    await flush();
    await answer();
    await settled();

    expect(clipsOnServer()).toEqual(["a@40"]);
    expectAgreement();
    expect(failures()).toEqual([]);
  });

  it("is not made twice when its own add was the slow one", async () => {
    await openSet(["a", "b"]);
    const answer = hold("createSetEffect");
    effectsState().create(echo("item-a", 30));
    await flush();
    state().removeSetItem("item-a");
    await flush();
    state().undo();
    await flush();
    await answer();
    await settled();

    expect(clipsOnServer()).toEqual(["a@30"]);
    expectAgreement();
  });

  it("stays deleted when the server was slow to refuse deleting it", async () => {
    await openSet(["a", "b"], [clipOf()]);
    const { id } = effectsState().effects[0]!;
    effectsState().update(id, { startSeconds: 40 });
    await settled();
    const answer = hold("deleteSetEffect", REFUSED);
    effectsState().remove(id);
    await flush();
    state().removeSetItem("item-a");
    await flush();
    state().undo();
    await flush();
    await answer();
    await settled();
    expect(clipsOnScreen()).toEqual([]);
    expectAgreement();

    // The row it had went with the song, so putting it back makes another.
    await undo();
    expect(clipsOnScreen()).toEqual(["a@40"]);
    await undo();
    expect(clipsOnScreen()).toEqual(["a@10"]);
    expectAgreement();
    expect(failures()).toEqual([]);
  });

  it("is kept when it was on its way to another song", async () => {
    await openSet(["a", "b"], [clipOf()]);
    // The song goes first, and its effects with it, before the move gets there.
    const answer = hold("updateSetEffect", missing("Effect"));
    effectsState().update(effectsState().effects[0]!.id, { setItemId: "item-b" });
    await flush();
    state().removeSetItem("item-a");
    await flush();
    await answer();
    await settled();

    expect(clipsOnScreen()).toEqual(["b@10"]);
    expectAgreement();
    expect(failures()).toEqual([]);
  });

  it("does not stay behind on the song it was moved from", async () => {
    await openSet(["a", "b"], [clipOf()]);
    const answer = hold("updateSetEffect", REFUSED);
    effectsState().update(effectsState().effects[0]!.id, { setItemId: "item-b" });
    await flush();
    state().removeSetItem("item-b");
    await flush();
    await answer();
    await settled();
    expect(clipsOnScreen()).toEqual([]);
    expectAgreement();

    await undo();
    expect(clipsOnScreen()).toEqual(["b@10"]);
    expectAgreement();
    await undo();
    expect(clipsOnScreen()).toEqual(["a@10"]);
    expectAgreement();
    expect(failures()).toEqual([]);
  });

  it("can be moved to a song that is still being added while it is put back", async () => {
    await openSet(["a", "b"], [clipOf()]);
    state().removeSetItem("item-a");
    await settled();
    const answer = hold("createSetEffect", REFUSED);
    state().undo();
    await flush();
    state().addTrackToSet("c");
    const { id } = effectsState().effects[0]!;
    effectsState().update(id, { setItemId: itemOf("c").id });
    await answer();
    // Each would wait for the other if putting it back held the running order.
    await Promise.race([settled(), new Promise((resolve) => setTimeout(resolve, 200))]);

    expect(onServer()).toBe("a b c");
    expect(clipsOnServer()).toEqual(["c@10"]);
    expectAgreement();
  });
});

describe("an effect moved to a song the server refuses", () => {
  const moveToC = () => {
    const { id } = effectsState().effects[0]!;
    effectsState().update(id, { setItemId: itemOf("c").id });
    return id;
  };

  it("goes back to where it was when it has been changed again on the way", async () => {
    await openSet(["a", "b"], [clipOf()]);
    const answer = hold("addSetItem", REFUSED);
    state().addTrackToSet("c");
    const id = moveToC();
    await flush();
    effectsState().update(id, { startSeconds: 12 });
    await answer();
    await settled();

    expect(clipsOnServer()).toEqual(["a@10"]);
    expectAgreement();
    expect(arrived.filter((request) => request.startsWith("deleteSetEffect"))).toEqual([]);
  });

  it("does so when the refused song was one an undo was putting back", async () => {
    await openSet(["a", "b", "c"], [clipOf()]);
    state().removeSetItem("item-c");
    await settled();
    const answer = hold("addSetItem", REFUSED);
    state().undo();
    await flush();
    const id = moveToC();
    await flush();
    effectsState().update(id, { startSeconds: 12 });
    await answer();
    await settled();

    expect(clipsOnServer()).toEqual(["a@10"]);
    expectAgreement();
  });

  it("is kept when it has gone on to a third song by then", async () => {
    await openSet(["a", "b"], [clipOf()]);
    const answer = hold("addSetItem", REFUSED);
    state().addTrackToSet("c");
    const id = moveToC();
    await flush();
    effectsState().update(id, { setItemId: "item-b", startSeconds: 12 });
    await answer();
    await settled();

    expect(clipsOnServer()).toEqual(["b@12"]);
    expectAgreement();
  });

  it("is not lost when removing the song it was moved to is refused as well", async () => {
    await openSet(["a", "b"], [clipOf()]);
    const move = hold("updateSetEffect", REFUSED);
    const removal = hold("removeSetItem", REFUSED);
    refuse("createSetEffect");
    effectsState().update(effectsState().effects[0]!.id, { setItemId: "item-b" });
    await flush();
    state().removeSetItem("item-b");
    await flush();
    await move();
    await removal();
    await settled();

    expect(onScreen()).toBe("a b");
    expect(clips).toHaveLength(1);
    expectAgreement();
  });
});

describe("an effect still being added when it moves to another song", () => {
  it("is on the server once when that song is taken out and put back", async () => {
    await openSet(["a", "b", "c"]);
    const added = hold("createSetEffect");
    const id = effectsState().create(echo("item-b", 97))!;
    await flush();
    effectsState().update(id, { setItemId: "item-c", startSeconds: 3 });
    state().removeSetItem("item-c");
    state().undo();
    await flush();
    await added();
    await settled();

    expect(clipsOnServer()).toEqual(["c@3"]);
    expectAgreement();
  });
});

/**
 * The same question of runs of edits nobody thought to write down.
 *
 * Each seed is a DJ working faster than the server, whose replies come late
 * and out of order. A seed that fails here fails every time.
 */
describe("any run of edits", () => {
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

  /** The songs and the clips the set opened with, and has not been told to drop. */
  let kept = { songs: new Set<string>(), clips: new Set<string>() };

  /** Takes a song or a clip for one the DJ has asked to be rid of. */
  function letGo({ itemId, effectId }: { itemId?: string; effectId?: string }): void {
    if (effectId !== undefined) kept.clips.delete(effectId);
    const song = state().set.items.find((item) => item.id === itemId);
    if (song === undefined) return;
    kept.songs.delete(song.trackId);
    // What is on it goes with it. So does a clip that is on its way to another
    // song, for as long as the server has not agreed to that: refused, it is
    // still on this one, and an undo brings back both.
    for (const effect of [...effectsState().effects, ...clips]) {
      if (effect.setItemId === song.id) kept.clips.delete(effect.id);
    }
  }

  /** What is gone from the server that nobody asked to be rid of. */
  const lost = () => [
    ...[...kept.songs].filter((trackId) => !songs.some((song) => song.trackId === trackId)),
    // A clip is known here by the row it was read from, whatever row it has now.
    ...[...kept.clips].filter((id) => !effectsState().effects.some((effect) => effect.id === id)),
  ];

  async function work(seed: number, refusals: number): Promise<string[]> {
    const { chance, below } = dice(seed);
    await openSet(["a", "b", "c"], [clipOf(), clipOf({ setItemId: "item-b", startSeconds: 50 })]);
    kept = {
      songs: new Set(["a", "b", "c"]),
      clips: new Set(effectsState().effects.map((effect) => effect.id)),
    };
    const open: (() => Promise<void>)[] = [];
    fate = (request) => {
      const isRefused = chance(refusals);
      if (isRefused || chance(0.5)) open.push(hold(request, isRefused ? REFUSED : null));
    };

    // "Saved" is what Publish goes by, so it must never be said too soon.
    const did: string[] = [];
    const checkSaved = (isTrue: boolean) => {
      if (state().saveState === "saved" && !isTrue) did.push("SAID TO BE SAVED TOO SOON");
    };
    const stopWatching = useWorkspace.subscribe(() => checkSaved(unanswered === 0));
    for (let turn = 0; turn < 14; turn += 1) {
      const { items } = state().set;
      const clip = effectsState().effects[below(effectsState().effects.length)];
      const item = items[below(items.length)];
      const kind = below(9);
      if (kind === 0) state().addTrackToSet("de"[below(2)]!, below(items.length + 1));
      else if (kind === 1 && item) {
        letGo({ itemId: item.id });
        state().removeSetItem(item.id);
      }
      else if (kind === 2 && item) state().reorderSet(below(items.length), below(items.length));
      else if (kind === 3 && item) {
        state().trimSetItem(item.id, { inSeconds: below(20), outSeconds: null });
      } else if (kind === 4 && item) effectsState().create(echo(item.id, below(100)));
      else if (kind === 5 && clip) {
        const onto = chance(0.3) && item ? { setItemId: item.id } : {};
        effectsState().update(clip.id, { startSeconds: below(100), ...onto });
      }
      else if (kind === 6 && clip) {
        letGo({ effectId: clip.id });
        effectsState().remove(clip.id);
      }
      else if (kind === 7) state().undo();
      else if (kind === 8) state().redo();
      did.push(`${kind}: ${onScreen()}`);
      checkSaved(unanswered === 0 && onScreen() === onServer());

      if (chance(0.4)) await flush();
      if (open.length > 0 && chance(0.5)) {
        const [answer] = open.splice(below(open.length), 1);
        await answer!();
      }
    }

    fate = null;
    for (const answer of open.splice(0)) await answer();
    await settled();
    stopWatching();
    expect(did, `seed ${seed}`).not.toContain("SAID TO BE SAVED TOO SOON");
    expect(state().saveState).toBe("saved");
    return did;
  }

  /**
   * What went wrong, leaving out an undo pressed with nothing to undo, and one
   * that had to wait while the DJ went on to change the same thing again.
   */
  const problems = () =>
    failures().filter(
      (message) =>
        !message.startsWith("There is nothing to") &&
        !message.endsWith("was not undone: a newer edit builds on it."),
    );

  const stepBack = async () => {
    for (let steps = state().past.length; steps > 0; steps -= 1) await undo();
  };
  const stepForward = async () => {
    for (let steps = state().future.length; steps > 0; steps -= 1) await redo();
  };

  it("ends with the screen and the server saying the same, and can be walked back", async () => {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const did = await work(seed, 0);
      const run = `seed ${seed}\n${did.join("\n")}`;
      expect(problems(), run).toEqual([]);
      expect([onScreen(), clipsOnScreen()], run).toEqual([onServer(), clipsOnServer()]);
      expectAgreement();
      const end = [onScreen(), clipsOnScreen()];
      const steps = state().past.length;

      await stepBack();
      expectAgreement();
      expect([onScreen(), clipsOnScreen()], run).toEqual(["a b c", ["a@10", "b@50"]]);
      for (let step = 0; step < steps; step += 1) await redo();
      expectAgreement();
      expect([onScreen(), clipsOnScreen()], run).toEqual(end);
      useWorkspace.setState({ source: "demo", setId: null, graphId: null });
    }
  });

  it("does so when the server refuses some of them as well", async () => {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const did = await work(seed, 0.3);
      const run = `seed ${seed}\n${did.join("\n")}\n${failures().join("\n")}`;
      expect([onScreen(), clipsOnScreen()], run).toEqual([onServer(), clipsOnServer()]);
      expect(state().set.items.filter((item) => item.id.startsWith("pending-")), run).toEqual([]);
      expectAgreement();
      expect(lost(), run).toEqual([]);

      // Every step that is still offered can be taken, and says the same thing
      // on both sides when it has been.
      useWorkspace.setState({ messages: [] });
      await stepBack();
      expect(problems(), run).toEqual([]);
      expectAgreement();
      // What was refused never happened and what was not is undone, so these are
      // the songs the set was opened with. In that order as a rule, but "after
      // the same song" can be two places once a move has been refused.
      const left = state().set.items.map((item) => item.trackId);
      expect(left.sort(), run).toEqual(["a", "b", "c"]);
      expect(lost(), run).toEqual([]);
      await stepForward();
      expect(problems(), run).toEqual([]);
      expectAgreement();
      useWorkspace.setState({ source: "demo", setId: null, graphId: null });
    }
  });
});
