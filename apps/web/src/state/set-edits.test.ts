import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../lib/api.js";
import { soundingAt } from "../lib/playback/plan.js";
import * as setApi from "../lib/set-api.js";
import * as effectsApi from "../lib/set-effects-api.js";
import type { SetEffect } from "../lib/set-effects-api.js";
import { DEFAULT_PARAMS } from "../lib/set-effects.js";
import { TRACKS, type WorkspaceTrack } from "../lib/workspace-data.js";
import { usePlayback } from "./playback.js";
import { useSetEffects, type NewEffect } from "./set-effects.js";
import {
  WRITE_LIMIT_MS,
  historySettled,
  idNow,
  setWritesSettled,
  useWorkspace,
} from "./workspace.js";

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
  noteSetItem: vi.fn(),
  getSet: vi.fn(),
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
  | "noteSetItem"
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
let held: Waiting[] = [];
interface Waiting {
  readonly request: Request;
  readonly refusal: Error | null;
  readonly reply: Promise<void>;
  /** Whether it is the request that is slow, and not the reply to it. */
  readonly isOnItsWay?: boolean;
  /** What is said in place of an answer when it has been done. */
  readonly instead?: Error;
}
/** Lets every reply go, so that a test that failed halfway cannot hang the next. */
let releases: (() => void)[] = [];
/** What the next reads of the set wait for, when they have been done. */
let slowReads: Promise<void>[] = [];
/** Decides what becomes of a request nothing was arranged for. */
let fate: ((request: Request) => void) | null = null;
/** What every request and every read goes through while it is set, in place of all that. */
let carry: (<T>(request: Request | "getSet", work: () => T) => Promise<T>) | null = null;
/** Every request that arrived, in order. */
let arrived: string[] = [];
/** Edits that have arrived and not been answered. */
let unanswered = 0;

/** An answer: nothing was done. A 5xx says no such thing, see `NOBODY_KNOWS`. */
const REFUSED = new ApiError("The server said no.", 422);
/** From a gateway that lost the server, which may have done what was asked. */
const NOBODY_KNOWS = new ApiError("Bad gateway.", 502);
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

/** Keeps what the next read of the set has found back until the function is called. */
function holdRead(): () => Promise<void> {
  let release!: () => void;
  slowReads.push(new Promise((resolve) => (release = resolve)));
  releases.push(release);
  return async () => {
    release();
    await flush();
  };
}

const refuse = (request: Request, refusal: Error = REFUSED) => void hold(request, refusal)();

/**
 * Has the server away from the request with this number on, whatever it is of,
 * and until the returned function is called. A read counts as one too.
 */
function goAway(from = 0, error: Error = NOBODY_KNOWS): () => void {
  let count = 0;
  carry = async (_request, work) => {
    count += 1;
    if (count > from) throw error;
    return work();
  };
  return () => (carry = null);
}

/** Lets the next request of this kind through, for when it is a later one that matters. */
const pass = (request: Request) => void hold(request)();

/** Has the next request of this kind done, and answered as if it might not have been. */
const garble = (request: Request, instead: Error = NOBODY_KNOWS) =>
  void held.push({ request, refusal: null, reply: Promise.resolve(), instead });

/** Keeps the next request of this kind from getting there until the function is called. */
function delay(request: Request): () => Promise<void> {
  const release = hold(request);
  held.push({ ...held.pop()!, isOnItsWay: true });
  return release;
}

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
  if (carry !== null) return carry(request, work);
  if (request !== "listSetEffects") fate?.(request);
  const index = held.findIndex((next) => next.request === request);
  const [next] = index === -1 ? [] : held.splice(index, 1);
  if (next?.refusal) {
    await next.reply;
    throw next.refusal;
  }
  if (next?.isOnItsWay) await next.reply;
  const answer = work();
  await next?.reply;
  if (next?.instead) throw next.instead;
  return answer;
}

function rowOf(id: string): Row {
  const row = songs.find((song) => song.id === id);
  if (row === undefined) throw missing("Set item");
  return row;
}

/** Times are stored to the thousandth of a second. */
const stored = (seconds: number | null | undefined): number | null =>
  seconds == null ? null : Math.round(seconds * 1000) / 1000;

function serveEverything(): void {
  const sets = vi.mocked(setApi);
  const effects = vi.mocked(effectsApi);

  sets.addSetItem.mockImplementation((_set, input) =>
    serve("addSetItem", input.trackId, () => {
      made += 1;
      const { trackId, notes = null } = input;
      const [inSeconds, outSeconds] = [stored(input.inSeconds), stored(input.outSeconds)];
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
    serve("trimSetItem", id, () => {
      const [inSeconds, outSeconds] = [stored(points.inSeconds), stored(points.outSeconds)];
      return { ...Object.assign(rowOf(id), { inSeconds, outSeconds }) } as never;
    }),
  );
  sets.noteSetItem.mockImplementation((_set, id, notes) =>
    serve("noteSetItem", id, () => ({ ...Object.assign(rowOf(id), { notes }) }) as never),
  );

  // What has been given up on is read again. The test's own fate is for edits.
  sets.getSet.mockImplementation(async (id) => {
    const read = () => ({
      set: { id, name: id === "s1" ? "Friday" : "Saturday", targetBpm: null, targetKey: null },
      // The other set is empty, and nothing here edits it.
      items: (id === "s1" ? songs : []).map((song) => ({
        ...song,
        track: {
          id: song.trackId,
          title: `Song ${song.trackId.toUpperCase()}`,
          artists: [],
          tags: [],
        },
      })),
    });
    if (carry !== null) return carry("getSet", read) as never;
    const answer = read();
    await slowReads.shift();
    return answer as never;
  });

  effects.listSetEffects.mockImplementation((id) =>
    serve("listSetEffects", "", () => (id === "s1" ? [...clips] : [])),
  );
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
      rowOf(next.setItemId);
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

/**
 * The same, and what is left over is tried again until the server has taken it.
 * For a test whose timers are its own.
 */
async function allSaved(): Promise<void> {
  await settled();
  for (let turn = 0; turn < 20 && state().saveState !== "saved"; turn += 1) {
    await vi.advanceTimersByTimeAsync(30_000);
    await settled();
  }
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

/** Each effect in full, on the row it is on: a song can be in the set twice. */
const inFull = (effects: readonly SetEffect[]) =>
  effects
    .map(({ setItemId, kind, startSeconds, durationSeconds, params }) =>
      JSON.stringify([setItemId, startSeconds, durationSeconds, kind, params]),
    )
    .sort();

const labels = () => state().past.map((entry) => entry.label);
const failures = () =>
  state()
    .messages.filter((message) => message.tone === "failure")
    .map((message) => message.message);

/** Screen, server and their ids agree, with nothing left half-made. */
function expectAgreement(): void {
  expect(onScreen()).toBe(onServer());
  expect(state().set.items.map((item) => item.id)).toEqual(songs.map((song) => song.id));
  expect(state().set.items.map((item) => item.notes)).toEqual(songs.map((song) => song.notes));
  expect(clipsOnScreen()).toEqual(clipsOnServer());
  expect(inFull(effectsState().effects)).toEqual(inFull(clips));
}

/** A whole song, as a set is opened with it. */
const wholeRow = (trackId: string): Row => ({
  id: `item-${trackId}`,
  trackId,
  notes: null,
  inSeconds: null,
  outSeconds: null,
});

const openSet = (trackIds: readonly string[], effects: SetEffect[] = []): Promise<void> =>
  openRows(trackIds.map(wholeRow), effects);

async function openRows(rows: readonly Row[], effects: SetEffect[] = []): Promise<void> {
  songs = rows.map((row) => ({ ...row }));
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

/** The songs that go on in the next one from where they go out, with that one. */
const partsThatMeet = () => {
  const { items } = state().set;
  return items.flatMap((first, index) => {
    const second = items[index + 1];
    const doMeet = first.trackId === second?.trackId && first.outSeconds === second.inSeconds;
    return doMeet && first.outSeconds != null ? [{ first, second: second! }] : [];
  });
};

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

/** Waits for longer than the server may take, and for what comes of that. */
async function outlast(): Promise<void> {
  await vi.advanceTimersByTimeAsync(WRITE_LIMIT_MS + 1000);
  await flush();
}

/** Each effect as "song, which copy of it, start and length". */
const clipsInHalves = () => {
  const { items } = state().set;
  const count = (trackId: string) => items.filter((item) => item.trackId === trackId).length;
  return effectsState()
    .effects.map(({ setItemId, startSeconds, durationSeconds }) => {
      const at = items.findIndex((item) => item.id === setItemId);
      const { trackId } = items[at]!;
      const copy = items.slice(0, at + 1).filter((item) => item.trackId === trackId).length;
      const isTwice = items.some((item) => count(item.trackId) > 1);
      return `${trackId}${isTwice ? copy : ""}@${startSeconds}+${durationSeconds}`;
    })
    .sort();
};

beforeEach(() => {
  vi.resetAllMocks();
  held = [];
  releases = [];
  slowReads = [];
  fate = null;
  carry = null;
  arrived = [];
  unanswered = 0;
  serveEverything();
});

afterEach(async () => {
  fate = null;
  carry = null;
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

  it("says that nothing changed only when that is known", async () => {
    for (const [answer, said] of [
      [REFUSED, "The server said no. Nothing changed; Undo will try it again."],
      [NOBODY_KNOWS, "Bad gateway. Undo will try it again."],
    ] as const) {
      await openSet(["a", "b", "c"]);
      state().reorderSet(0, 2);
      await settled();
      refuse("reorderSetItem", answer);
      await undo();
      expect(failures()[0]).toBe(`Could not undo Move Song A in the set. ${said}`);
      useWorkspace.setState({ source: "demo", setId: null, graphId: null, messages: [] });
    }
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

describe("an undo that is refused when nobody said that the edit was done", () => {
  /** An echo that is made without a word, undone at once, and will not go. */
  const addUnseenAndUndo = async () => {
    garble("createSetEffect");
    refuse("deleteSetEffect");
    effectsState().create(echo("item-a", 100));
    state().undo();
    await settled();
    expect(clipsOnScreen()).toContain("a@100");
    expectAgreement();
  };

  it("has a step for the effect that is there, and says so", async () => {
    await openSet(["a", "b", "c"]);
    state().reorderSet(2, 1);
    await settled();
    await addUnseenAndUndo();
    expect(labels()).toEqual(["Move Song C in the set", "Add Echo to Song A"]);
    expect(failures().at(-1)).toBe(
      "Could not undo Add Echo to Song A. The server said no. Nothing changed; Undo will try it again.",
    );
    await undo();
    expect(clipsOnScreen()).toEqual([]);
    expect(onScreen()).toBe("a c b");
    await undo();
    expect(onScreen()).toBe("a b c");
    expectAgreement();
  });

  it("does not leave a split under it that can never be undone", async () => {
    await openSet(["a", "b"]);
    state().splitSetItem("item-a", 60);
    await settled();
    garble("createSetEffect");
    refuse("deleteSetEffect");
    effectsState().create(echo(state().set.items[1]!.id, 100));
    state().undo();
    await settled();
    expect(labels()).toEqual(["Split Song A", "Add Echo to Song A"]);
    await undo();
    await undo();
    expect(onScreen()).toBe("a b");
    expect(clipsOnServer()).toEqual([]);
    expect(failures().join()).not.toContain("nother window");
    expectAgreement();
  });
});

describe("the effects of a set that is read again", () => {
  /** Something about another song is lost, and what another window did there is found with it. */
  const readAgain = async () => {
    songs.find((song) => song.trackId === "b")!.notes = "from another window";
    garble("trimSetItem");
    trim("b", 5);
    await settled();
    expect(state().set.items.find(({ trackId }) => trackId === "b")!.notes).toBe(
      "from another window",
    );
  };

  it("are the ones they were, and stay selected", async () => {
    await openSet(["a", "b"], [clipOf()]);
    const made = effectsState().create(echo("item-a", 100))!;
    await settled();
    effectsState().selectEffect(made);
    const seen: (readonly string[])[] = [];
    const stop = useSetEffects.subscribe(({ effects }) => seen.push(effects.map(({ id }) => id)));
    await readAgain();
    stop();
    expect(effectsState().selectedEffectIds).toEqual([made]);
    // Playback goes by the id, and would cut one that rings and start another.
    expect(seen.every((ids) => ids.includes(made))).toBe(true);
    expectAgreement();
    // And they are the same rows on the server.
    effectsState().update(made, { startSeconds: 120 });
    await settled();
    expect(clipsOnServer()).toEqual(["a@10", "a@120"]);
    effectsState().remove(made);
    await settled();
    expect(clipsOnServer()).toEqual(["a@10"]);
    expectAgreement();
  });
});

describe("a song that an undo puts back in the set", () => {
  const openAndRemove = async () => {
    await openSet(["a", "b"], [clipOf(), clipOf({ startSeconds: 80 }), clipOf({ setItemId: "item-b" })]);
    state().removeSetItem("item-a");
    await settled();
    expect(clipsOnServer()).toEqual(["b@10"]);
  };
  const [first] = [() => effectsState().effects.find(({ startSeconds }) => startSeconds === 80)!];

  it("is never on screen without its effects", async () => {
    await openAndRemove();
    const seen: string[] = [];
    const look = () => seen.push(`${onScreen()} ${clipsOnScreen().join()}`);
    const stops = [useWorkspace.subscribe(look), useSetEffects.subscribe(look)];
    state().undo();
    await settled();
    for (const stop of stops) stop();
    const withSong = seen.filter((shown) => shown.startsWith("a b"));
    expect(withSong.length).toBeGreaterThan(0);
    expect(new Set(withSong)).toEqual(new Set(["a b a@10,a@80,b@10"]));
    expectAgreement();
  });

  it.each<[string, () => void, string[]]>([
    ["moved", () => void effectsState().update(first().id, { startSeconds: 90 }), ["a@10", "a@90", "b@10"]],
    ["put on another song", () => void effectsState().update(first().id, { setItemId: "item-b" }), ["a@10", "b@10", "b@80"]],
    ["removed", () => effectsState().remove(first().id), ["a@10", "b@10"]],
  ])("comes with an effect that is %s before the server has it", async (_what, change, there) => {
    await openAndRemove();
    const answer = hold("addSetItem");
    state().undo();
    await flush();
    change();
    expect(clipsOnScreen()).toEqual(there);
    await answer();
    await settled();
    expect(clipsOnServer()).toEqual(there);
    expectAgreement();
    expect(state().saveState).toBe("saved");
    await undo();
    expect(clipsOnServer()).toEqual(["a@10", "a@80", "b@10"]);
    expectAgreement();
  });

  it.each<[string, () => void]>([
    ["refuses it", () => refuse("addSetItem")],
    ["says nothing of it", () => refuse("addSetItem", NOBODY_KNOWS)],
  ])("goes with its effects when the server %s", async (_what, arrange) => {
    await openAndRemove();
    arrange();
    await undo();
    await settled();
    expect(onScreen()).toBe("b");
    expect(clipsOnScreen()).toEqual(["b@10"]);
    expectAgreement();
    if (state().past.length === 0) return;
    await undo();
    expect(clipsOnServer()).toEqual(["a@10", "a@80", "b@10"]);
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

describe("an effect whose move off a song is refused when that has been taken out", () => {
  it("is on that song again, so undoing the removal brings back both", async () => {
    await openSet(["a", "b"], [clipOf()]);
    const answer = hold("updateSetEffect", REFUSED);
    effectsState().update(effectsState().effects[0]!.id, { setItemId: "item-b" });
    state().removeSetItem("item-a");
    await flush();
    await answer();
    await settled();
    expect(onServer()).toBe("b");
    expectAgreement();
    expect(failures()).toEqual([expect.stringMatching(/^Could not move the echo.* said no\.$/)]);

    await undo();
    expect(onServer()).toBe("a b");
    expect(clipsOnServer()).toEqual(["a@10"]);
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

  it.each<[string, () => string]>([
    ["over that song", () => itemOf("c").id],
    ["on to another", () => "item-b"],
  ])("is kept when a group it was moved with is refused later: %s", async (_what, onto) => {
    await openSet(["a", "b"], [clipOf()]);
    const [{ id }] = effectsState().effects as [SetEffect];
    const added = hold("addSetItem", REFUSED);
    const slow = hold("createSetEffect", REFUSED);
    refuse("createSetEffect");
    state().addTrackToSet("c");
    effectsState().update(id, { setItemId: itemOf("c").id });
    const other = effectsState().create(echo("item-b", 40))!;
    effectsState().updateAll([
      { effectId: id, patch: { setItemId: onto(), startSeconds: 12 } },
      { effectId: other, patch: { startSeconds: 41 } },
    ]);
    await flush();
    await added();
    await slow();
    await settled();
    expect(clipsOnServer()).toEqual(["a@10"]);
    expectAgreement();
    expect(labels()).toEqual([]);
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

describe("an effect moved to a song that another window has taken out", () => {
  it("stays where it was, and is not made a second time", async () => {
    await openSet(["a", "b"], [clipOf()]);
    const [{ id }] = effectsState().effects as [SetEffect];
    songs = songs.filter((song) => song.id !== "item-b");
    effectsState().update(id, { setItemId: "item-b" });
    await settled();
    expect(clipsOnServer()).toEqual(["a@10"]);
    expect(clipsOnScreen()).toEqual(["a@10"]);
    expect(failures()[0]).toBe(
      "Could not move the echo on Song B. That song is no longer in the set — it may have been removed in another window.",
    );
    effectsState().update(id, { startSeconds: 20 });
    await settled();
    expect(clipsOnServer()).toEqual(["a@20"]);
    expect(arrived.filter((request) => request.startsWith("createSetEffect"))).toEqual([]);
  });
});

describe("an edit that a gateway answers for", () => {
  /** The server did what was asked, and lost the connection to the gateway. */
  it.each<[string, Request, () => unknown]>([
    ["an add", "addSetItem", () => state().addTrackToSet("c")],
    ["a removal", "removeSetItem", () => state().removeSetItem("item-a")],
    ["a move", "reorderSetItem", () => state().reorderSet(0, 1)],
    ["a trim", "trimSetItem", () => trim("a", 8)],
    ["a new effect", "createSetEffect", () => effectsState().create(echo("item-a", 40))],
    [
      "a change to an effect",
      "updateSetEffect",
      () => effectsState().update(effectsState().effects[0]!.id, { startSeconds: 40 }),
    ],
    ["taking an effect out", "deleteSetEffect", () => effectsState().remove(effectsState().effects[0]!.id)],
  ])("is not said to be saved until the set has been read: %s", async (_what, request, edit) => {
    await openSet(["a", "b"], [clipOf()]);
    garble(request);
    edit();
    expect(state().saveState).toBe("saving");
    await settled();
    expect(state().saveState).toBe("saved");
    expectAgreement();
    expect(failures()[0]).toContain("Bad gateway.");
    expect(failures()[1]).toContain("so it was read again.");
  });
});

describe("an edit that is taken back before a gateway has answered for it", () => {
  it("is taken back on the server too: a trim", async () => {
    await openSet(["a", "b"]);
    const answer = hold("trimSetItem");
    held.push({ ...held.pop()!, instead: NOBODY_KNOWS });
    trim("a", 8);
    await flush();
    trim("a", null);
    await answer();
    await settled();
    expect(onServer()).toBe("a b");
    expectAgreement();
    expect(failures()).toEqual([]);
  });

  it("is taken back on the server too when a newer one is refused on the way: a trim", async () => {
    await openSet(["a", "b"]);
    const answer = hold("trimSetItem");
    held.push({ ...held.pop()!, instead: NOBODY_KNOWS });
    const newer = hold("trimSetItem", REFUSED);
    trim("a", 8);
    await flush();
    trim("a", 9);
    await answer();
    trim("a", null);
    await newer();
    await settled();
    expect(onServer()).toBe("a b");
    expectAgreement();
    expect(failures()).toEqual([]);
  });

  it("is taken back on the server too: a move of an effect", async () => {
    await openSet(["a", "b"], [clipOf()]);
    const [{ id }] = effectsState().effects as [SetEffect];
    const answer = hold("updateSetEffect");
    held.push({ ...held.pop()!, instead: NOBODY_KNOWS });
    effectsState().update(id, { startSeconds: 40 });
    await flush();
    effectsState().update(id, { startSeconds: 10 });
    await answer();
    await settled();
    expect(clipsOnServer()).toEqual(["a@10"]);
    expectAgreement();
    expect(failures()).toEqual([]);
  });
});

describe("an effect still being added when it moves to another song", () => {
  it("is asked for again when both songs it was to be on fall through", async () => {
    await openSet(["a", "b"]);
    const made = hold("createSetEffect", REFUSED);
    const id = effectsState().create(echo("item-b", 13))!;
    await flush();
    const added = hold("addSetItem", REFUSED);
    state().addTrackToSet("c");
    effectsState().update(id, { setItemId: itemOf("c").id });
    state().removeSetItem(itemOf("c").id);
    await flush();
    await made();
    await added();
    await settled();
    expectAgreement();
  });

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

describe("several effects changed as one", () => {
  /** Two on the first song and one on the second, with their ids. */
  const openThree = async () => {
    await openSet(
      ["a", "b", "c"],
      [clipOf(), clipOf({ startSeconds: 30 }), clipOf({ setItemId: "item-b", startSeconds: 50 })],
    );
    return effectsState().effects.map((effect) => effect.id) as [string, string, string];
  };
  const START = ["a@10", "a@30", "b@50"];
  const moveBy = (ids: readonly string[], seconds: number) =>
    effectsState().updateAll(
      ids.map((effectId) => ({
        effectId,
        patch: {
          startSeconds:
            effectsState().effects.find((effect) => effect.id === effectId)!.startSeconds + seconds,
        },
      })),
    );

  it("is one step, there and back: a move", async () => {
    const ids = await openThree();
    expect(moveBy(ids, 5)).toBe(true);
    await settled();
    expect(clipsOnServer()).toEqual(["a@15", "a@35", "b@55"]);
    expectAgreement();
    expect(labels()).toEqual(["Move 3 effects"]);

    await undo();
    expect(clipsOnServer()).toEqual(START);
    expectAgreement();
    await redo();
    expect(clipsOnServer()).toEqual(["a@15", "a@35", "b@55"]);
    expectAgreement();
  });

  it("is one step, there and back: a removal, in the order they were in", async () => {
    const ids = await openThree();
    effectsState().removeAll(ids);
    await settled();
    expect(clips).toEqual([]);
    expect(labels()).toEqual(["Remove 3 effects"]);

    await undo();
    expectAgreement();
    expect(effectsState().effects.map((effect) => effect.id)).toEqual(ids);
    expect(clips.map((clip) => clip.startSeconds)).toEqual([10, 30, 50]);
  });

  it("is one step, there and back: an add, made in the order they are in", async () => {
    await openThree();
    // The first is slow, and the others are not to be made before it.
    const answer = hold("createSetEffect");
    const added = effectsState().createAll(
      [60, 70, 80].map((start) => echo("item-c", start)),
      "Paste",
    );
    expect(added).toHaveLength(3);
    await flush();
    expect(clipsOnServer()).toEqual([...START, "c@60"]);
    expect(state().saveState).toBe("saving");
    await answer();
    await settled();
    expect(clips.map((clip) => clip.startSeconds)).toEqual([10, 30, 50, 60, 70, 80]);
    expect(labels()).toEqual(["Paste 3 effects on Song C"]);
    expect(state().saveState).toBe("saved");

    await undo();
    expect(clipsOnServer()).toEqual(START);
    expectAgreement();
  });

  describe("while they wait for each other to be made", () => {
    /** Two new ones on the third song, the first of them moved past the second since. */
    const pasteTwo = () => {
      const [first, second] = effectsState().createAll([echo("item-c", 60), echo("item-c", 68)], "Paste");
      effectsState().update(first!, { startSeconds: 80 });
      return [first!, second!] as const;
    };
    /** They are given in the order they are in on the timeline, as the arrow keys give them. */
    const nudge = ([first, second]: readonly [string, string]) => moveBy([second, first], 1);
    const expectBoth = async () => {
      await flush();
      expect(state().saveState).toBe("saved");
      await settled();
      expectAgreement();
      expect(clipsOnServer()).toEqual([...START, "c@69", "c@81"]);
    };

    it("are all made on a song the server is slow to add", async () => {
      await openThree();
      const added = hold("addSetItem");
      state().addTrackToSet("d");
      const song = itemOf("d").id;
      const [first, second] = effectsState().createAll([echo(song, 60), echo(song, 68)], "Paste");
      effectsState().update(first!, { startSeconds: 80 });
      moveBy([second!, first!], 1);
      await added();
      expect(state().saveState).toBe("saved");
      await settled();
      expectAgreement();
      expect(clipsOnServer()).toEqual([...START, "d@69", "d@81"]);
      // The one that was there first is still the lower one after a reload.
      expect(clips.slice(3).map((clip) => clip.startSeconds)).toEqual([81, 69]);
    });

    it("are all made when the first try at one of them is refused", async () => {
      await openThree();
      const answer = hold("createSetEffect", REFUSED);
      const both = pasteTwo();
      await flush();
      nudge(both);
      await answer();
      await expectBoth();
    });

    it("are all made when they were added one by one, and come back in another order", async () => {
      await openThree();
      const song = "item-c";
      const answers = [hold("createSetEffect", REFUSED), hold("createSetEffect", REFUSED)];
      const second = effectsState().create(echo(song, 80))!;
      const first = effectsState().create(echo(song, 68))!;
      moveBy([first, second], 1);
      effectsState().removeAll([first, second]);
      state().undo();
      for (const answer of answers) await answer();
      await expectBoth();
    });
  });

  it("is one step for a held arrow key, and only while the same ones are selected", async () => {
    const [first, second, third] = await openThree();
    moveBy([first, second], 1);
    moveBy([first, second], 1);
    moveBy([first, second, third], 1);
    moveBy([first], 1);
    await settled();
    expect(labels()).toEqual(["Move 2 effects on Song A", "Move 3 effects", "Move Echo on Song A"]);
    await undo();
    await undo();
    expect(clipsOnServer()).toEqual(["a@12", "a@32", "b@50"]);
    await undo();
    expect(clipsOnServer()).toEqual(START);
    expectAgreement();
  });

  it("goes back whole when one of them is refused: a move", async () => {
    const ids = await openThree();
    const late = hold("updateSetEffect");
    refuse("updateSetEffect");
    moveBy(ids, 5);
    await flush();
    // One was agreed to, one refused, and one is still to be answered.
    expect(clipsOnScreen()).toEqual(START);
    await late();
    await settled();

    expect(clipsOnServer()).toEqual(START);
    expectAgreement();
    expect(labels()).toEqual([]);
    expect(failures()).toEqual([
      "Could not move 3 effects, so all of them are back where they were. The server said no.",
    ]);
    expect(state().saveState).toBe("saved");
  });

  it("goes back whole when one of them is refused: a removal", async () => {
    const ids = await openThree();
    const refusal = hold("deleteSetEffect", REFUSED);
    effectsState().removeAll(ids, "Cut");
    await flush();
    expect(clipsOnServer()).toEqual(["a@10"]);
    await refusal();
    await settled();

    expect(clipsOnScreen()).toEqual(START);
    expectAgreement();
    expect(labels()).toEqual([]);
    expect(failures()).toEqual([
      "Could not cut 3 effects, so all of them are back. The server said no.",
    ]);
  });

  it("goes back whole when one of them is refused: a paste", async () => {
    await openThree();
    const first = hold("createSetEffect");
    effectsState().createAll([echo("item-c", 60), echo("item-c", 70), echo("item-c", 80)], "Paste");
    refuse("createSetEffect");
    await flush();
    await first();
    await settled();

    expect(clipsOnServer()).toEqual(START);
    expectAgreement();
    expect(labels()).toEqual([]);
    expect(arrived.filter((request) => request.startsWith("createSetEffect"))).toHaveLength(2);
    expect(failures()).toEqual([
      "Could not paste 3 effects on Song C, so none of them was added. The server said no.",
    ]);
  });

  it("says it once when all of them are refused", async () => {
    const ids = await openThree();
    for (const _ of ids) refuse("updateSetEffect");
    moveBy(ids, 5);
    await settled();
    expect(clipsOnScreen()).toEqual(START);
    expectAgreement();
    expect(failures()).toHaveLength(1);
  });

  it("says which was not found when another window has removed one", async () => {
    const ids = await openThree();
    clips = clips.slice(1);
    moveBy(ids, 5);
    await settled();
    expect(clipsOnScreen()).toEqual(["a@30", "b@50"]);
    expectAgreement();
    expect(failures()).toEqual([
      "Could not move 3 effects, so all of them are back where they were. One of them is no longer in the set — it may have been removed in another window.",
    ]);
  });

  it("takes back only itself: an edit made to one of them since stands", async () => {
    const [first, second, third] = await openThree();
    const refusal = hold("updateSetEffect", REFUSED);
    moveBy([first, second, third], 5);
    await flush();
    // The same thing about one of them, and another thing about the other.
    moveBy([second], 20);
    effectsState().update(third, { params: { ...DEFAULT_PARAMS.echo, mix: 0.9 } });
    await flush();
    await refusal();
    await settled();

    expect(clipsOnScreen()).toEqual(["a@10", "a@55", "b@50"]);
    expectAgreement();
    expect(clips.at(-1)?.params).toMatchObject({ mix: 0.9 });
    expect(labels()).toEqual(["Move Echo on Song A", "Change Echo on Song B"]);

    // Undoing those does not bring the refused move back.
    await undo();
    await undo();
    expect(clipsOnServer()).toEqual(START);
    expect(clips.at(-1)?.params).toEqual(DEFAULT_PARAMS.echo);
    expectAgreement();
  });

  it("does not leave one where the refused move had it when a newer edit is refused too", async () => {
    const [first, second, third] = await openThree();
    const refusal = hold("updateSetEffect", REFUSED);
    moveBy([first, second, third], 5);
    await flush();
    const newer = hold("updateSetEffect", REFUSED);
    moveBy([second], 20);
    await flush();
    await refusal();
    await newer();
    await settled();

    expect(clipsOnScreen()).toEqual(START);
    expectAgreement();
    expect(labels()).toEqual([]);
    expect(failures()).toHaveLength(2);
  });

  it("goes back to where the first of a held key's moves left it", async () => {
    const [first, second] = await openThree();
    moveBy([first, second], 1);
    await settled();
    refuse("updateSetEffect");
    moveBy([first, second], 1);
    await settled();

    expect(clipsOnServer()).toEqual(["a@11", "a@31", "b@50"]);
    expectAgreement();
    expect(labels()).toEqual(["Move 2 effects on Song A"]);
    await undo();
    expect(clipsOnServer()).toEqual(START);
    await redo();
    expect(clipsOnServer()).toEqual(["a@11", "a@31", "b@50"]);
    expectAgreement();
  });

  it("says so when one cannot be put back, and shows it as the server has it", async () => {
    const [first, second] = await openThree();
    const refusal = hold("updateSetEffect", REFUSED);
    moveBy([first, second], 5);
    await flush();
    expect(clipsOnServer()).toEqual(["a@10", "a@35", "b@50"]);
    refuse("updateSetEffect");
    await refusal();
    await settled();

    expect(clipsOnScreen()).toEqual(["a@10", "a@35", "b@50"]);
    expectAgreement();
    expect(failures()).toHaveLength(2);
    expect(failures()[1]).toBe(
      "Could not put the echo on Song A back as it was. The server said no. Undo will try it again.",
    );
    expect(labels()).toEqual(["Move Echo on Song A"]);
    await undo();
    expect(clipsOnServer()).toEqual(["a@10", "a@30", "b@50"]);
    expectAgreement();
  });

  it("puts all of them back when an undo is refused half-way, and keeps the step", async () => {
    const ids = await openThree();
    moveBy(ids, 5);
    await settled();
    const answer = hold("updateSetEffect");
    refuse("updateSetEffect");
    state().undo();
    expect(clipsOnScreen()).toEqual(START);
    await answer();
    await settled();

    expect(clipsOnServer()).toEqual(["a@15", "a@35", "b@55"]);
    expectAgreement();
    expect(failures()).toEqual([
      "Could not undo Move 3 effects. The server said no. Undo will try it again.",
    ]);
    await undo();
    expect(clipsOnServer()).toEqual(START);
    expectAgreement();
  });

  it("puts none of them back when the redo of a paste is refused half-way", async () => {
    await openThree();
    effectsState().createAll([echo("item-c", 60), echo("item-c", 70)], "Paste");
    await settled();
    await undo();
    const answer = hold("createSetEffect");
    refuse("createSetEffect");
    state().redo();
    await flush();
    await answer();
    await settled();
    expect(clipsOnServer()).toEqual(START);
    expectAgreement();
    await redo();
    expect(clipsOnServer()).toEqual([...START, "c@60", "c@70"]);
    expectAgreement();
  });

  it("leaves out only those on a song the server never added", async () => {
    const [first] = await openThree();
    const answer = hold("addSetItem", REFUSED);
    state().addTrackToSet("d");
    effectsState().updateAll([
      { effectId: first, patch: { startSeconds: 12 } },
      { effectId: effectsState().effects[2]!.id, patch: { setItemId: itemOf("d").id } },
    ]);
    await flush();
    await answer();
    await settled();

    expect(clipsOnServer()).toEqual(["a@12", "a@30", "b@50"]);
    expectAgreement();
    expect(labels()).toEqual(["Move 2 effects"]);
    await undo();
    expect(clipsOnServer()).toEqual(START);
    expectAgreement();
  });

  it("goes with a song that is taken out, and comes back with it", async () => {
    const ids = await openThree();
    moveBy(ids, 5);
    state().removeSetItem("item-a");
    await settled();
    expect(clipsOnServer()).toEqual(["b@55"]);
    await undo();
    await undo();
    expect(clipsOnServer()).toEqual(START);
    expectAgreement();
  });
});

describe("a song split in two", () => {
  /** On the first song: one before the cut at 60, one across it and one after it. */
  const openOne = () =>
    openSet(
      ["a", "b"],
      [
        clipOf(),
        clipOf({ startSeconds: 55, durationSeconds: 15 }),
        clipOf({ startSeconds: 80 }),
        clipOf({ setItemId: "item-b" }),
      ],
    );
  const split = (trackId = "a", at = 60) => state().splitSetItem(itemOf(trackId).id, at);
  const WHOLE = ["a@10+8", "a@55+15", "a@80+8", "b@10+8"];
  const HALVES = ["a1@10+8", "a1@55+5", "a2@60+10", "a2@80+8", "b1@10+8"];

  const expectWhole = () => {
    expect(onScreen()).toBe("a b");
    expect(clipsInHalves()).toEqual(WHOLE);
    expectAgreement();
    expect(state().saveState).toBe("saved");
  };
  const expectSplit = () => {
    expect(onScreen()).toBe("a[-60] a[60] b");
    expect(clipsInHalves()).toEqual(HALVES);
    expectAgreement();
    expect(state().saveState).toBe("saved");
  };

  it("is two set items, with each effect on the music it was over", async () => {
    await openOne();
    const secondId = split();
    expect(secondId).not.toBeNull();
    // At once, and long before there is a row for the second half.
    expect(onScreen()).toBe("a[-60] a[60] b");
    expect(state().set.items[1]!.id).toBe(secondId);
    expect(clipsInHalves()).toEqual(HALVES);
    expect(state().saveState).toBe("saving");
    await settled();

    expectSplit();
    expect(state().set.items[1]!.id).toBe(idNow(secondId!));
    expect(labels()).toEqual(["Split Song A"]);
    expect(failures()).toEqual([]);
  });

  it("is one step, there and back", async () => {
    await openOne();
    split();
    await settled();
    await undo();
    expectWhole();
    expect(labels()).toEqual([]);
    await redo();
    expectSplit();
    await undo();
    expectWhole();
    expect(failures()).toEqual([]);
  });

  it("keeps the points the song had: the second half goes out where the song did", async () => {
    await openOne();
    state().trimSetItem("item-a", { inSeconds: 5, outSeconds: 200 });
    await settled();
    split();
    await settled();
    expect(onScreen()).toBe("a[5-60] a[60-200] b");
    expectAgreement();
    await undo();
    expect(onScreen()).toBe("a[5-200] b");
    expectAgreement();
  });

  it("can be split again, and each split is a step", async () => {
    await openOne();
    split();
    await settled();
    state().splitSetItem(state().set.items[1]!.id, 85);
    await settled();
    expect(onScreen()).toBe("a[-60] a[60-85] a[85] b");
    expect(clipsInHalves()).toContain("a3@85+3");
    expectAgreement();
    expect(labels()).toEqual(["Split Song A", "Split Song A"]);
    await undo();
    expectSplit();
    await undo();
    expectWhole();
  });

  it("has nothing written against the second half before it has a row", async () => {
    await openOne();
    const answer = hold("addSetItem");
    split();
    await flush();
    expect(arrived.filter((request) => request.includes("Effect "))).toEqual([]);
    expect(state().saveState).toBe("saving");
    await answer();
    await settled();
    expectSplit();
  });

  it("waits for a song that is still being added", async () => {
    await openSet(["b"]);
    const answer = hold("addSetItem");
    state().addTrackToSet("a", 0);
    effectsState().create(echo(itemOf("a").id, 50));
    split();
    expect(clipsInHalves()).toEqual(["a1@50+10", "a2@60+6"]);
    await flush();
    await answer();
    await settled();
    expect(onScreen()).toBe("a[-60] a[60] b");
    expect(clipsInHalves()).toEqual(["a1@50+10", "a2@60+6"]);
    expectAgreement();
  });

  it("goes with a song that the server would not add, both halves of it", async () => {
    await openSet(["b"], [clipOf({ setItemId: "item-b" })]);
    const answer = hold("addSetItem", REFUSED);
    state().addTrackToSet("a", 0);
    // One made on it, and one that was brought from another song.
    effectsState().create(echo(itemOf("a").id, 50));
    effectsState().update(effectsState().effects[0]!.id, { setItemId: itemOf("a").id });
    split();
    state().trimSetItem(state().set.items[1]!.id, { inSeconds: 60, outSeconds: 100 });
    await flush();
    await answer();
    await settled();

    expect(onScreen()).toBe("b");
    expect(clipsOnScreen()).toEqual(["b@10"]);
    expectAgreement();
    expect(labels()).toEqual([]);
    expect(failures()).toEqual(["The server said no."]);
    expect(state().saveState).toBe("saved");
  });

  it("leaves a song whole that was added with the cut already in it", async () => {
    await openSet(["b"]);
    // The first request waits its turn behind another, so it is sent late.
    const removal = hold("removeSetItem");
    const [added, half] = [hold("addSetItem"), hold("addSetItem", REFUSED)];
    state().removeSetItem("item-b");
    state().addTrackToSet("a", 0);
    split();
    await flush();
    await removal();
    await added();
    expect(songs[0]).toMatchObject({ outSeconds: 60 });
    await half();
    await settled();
    expect(onScreen()).toBe("a");
    expectAgreement();
    expect(labels()).toEqual(["Remove Song B from the set", "Add Song A to the set"]);
  });

  const parts: [string, Request][] = [
    ["the second half", "addSetItem"],
    ["the cut in the first", "trimSetItem"],
    ["an effect that goes to the second half", "updateSetEffect"],
    ["the second part of an effect that was cut", "createSetEffect"],
  ];

  it.each(parts)("is one clip again when the server refuses %s", async (_what, request) => {
    await openOne();
    refuse(request);
    split();
    await settled();

    expectWhole();
    expect(labels()).toEqual([]);
    expect(state().future).toEqual([]);
    expect(failures()).toEqual([
      "Could not split Song A, so it is one clip again. The server said no. Press S again to split.",
    ]);
  });

  it.each<[string, Request]>([
    ["the first half", "trimSetItem"],
    ["taking out the second", "removeSetItem"],
    ["an effect that goes back", "updateSetEffect"],
    ["taking off the part of an effect that was cut", "deleteSetEffect"],
  ])("stays two when an undo is refused %s, and can be undone after that", async (_what, request) => {
    await openOne();
    split();
    await settled();
    refuse(request);
    await undo();

    expectSplit();
    expect(labels()).toEqual(["Split Song A"]);
    expect(failures()).toEqual([
      "Could not undo Split Song A. The server said no. Undo will try it again.",
    ]);
    await undo();
    expectWhole();
  });

  it.each(parts)("stays one when a redo is refused %s, and can be redone after that", async (_what, request) => {
    await openOne();
    split();
    await settled();
    await undo();
    refuse(request);
    await redo();
    expectWhole();
    expect(labels()).toEqual([]);
    await redo();
    expectSplit();
  });

  it("keeps what was done to either half while a refusal was on its way", async () => {
    await openOne();
    const answer = hold("updateSetEffect", REFUSED);
    split();
    await flush();
    state().trimSetItem("item-a", { inSeconds: 5, outSeconds: 60 });
    effectsState().create(echo("item-a", 20));
    // This is about the half that there will not be.
    state().trimSetItem(state().set.items[1]!.id, { inSeconds: 70, outSeconds: null });
    effectsState().create(echo(state().set.items[1]!.id, 90));
    state().reorderSet(1, 2);
    await flush();
    await answer();
    await settled();

    expect(onScreen()).toBe("a[5] b");
    expect(clipsInHalves()).toEqual(["a@10+8", "a@20+16", "a@55+15", "a@80+8", "b@10+8"]);
    expectAgreement();
    expect(labels()).toEqual(["Trim Song A", "Add Echo to Song A"]);
    await undo();
    await undo();
    expectWhole();
  });

  it("gives back an effect that was moved to the half there will not be", async () => {
    await openOne();
    const answer = hold("trimSetItem", REFUSED);
    split();
    await flush();
    const onB = effectsState().effects.find((effect) => effect.setItemId === "item-b")!;
    effectsState().update(onB.id, { setItemId: state().set.items[1]!.id });
    await flush();
    expect(clips.find((clip) => clip.id === onB.id)?.setItemId).toBe(songs[1]!.id);
    await answer();
    await settled();
    expectWhole();
    expect(labels()).toEqual([]);
  });

  it("keeps an effect of the second half when an edit it was in is refused after the split", async () => {
    await openOne();
    const cut = hold("trimSetItem", REFUSED);
    const [slow, refused] = [hold("createSetEffect"), hold("createSetEffect", REFUSED)];
    // The one that is refused is tried once more, as it has been moved by then.
    refuse("createSetEffect");
    split();
    const [one, other] = [30, 40].map((start) => effectsState().create(echo("item-b", start))!);
    const after = effectsState().effects.find((effect) => effect.startSeconds === 80)!;
    const moveTo = (starts: Record<string, number>) =>
      effectsState().updateAll(
        Object.entries(starts).map(([effectId, startSeconds]) => ({ effectId, patch: { startSeconds } })),
      );
    moveTo({ [after.id]: 81, [one!]: 31 });
    moveTo({ [after.id]: 82, [other!]: 41 });
    await flush();
    await cut();
    await refused();
    await slow();
    await settled();
    expect(onScreen()).toBe("a b");
    // The first of the two moves was made, and is one step still.
    expect(clipsInHalves()).toEqual(["a@10+8", "a@55+15", "a@81+8", "b@10+8", "b@31+16"]);
    expectAgreement();
    await undo();
    expect(clipsInHalves()).toEqual([...WHOLE, "b@30+16"]);
    expectAgreement();
  });

  it("keeps an effect that was on its second half for a while, and left it in an edit that is refused", async () => {
    await openOne();
    const cut = hold("trimSetItem", REFUSED);
    split();
    await flush();
    const onB = effectsState().effects.find((effect) => effect.setItemId === "item-b")!;
    effectsState().update(onB.id, { setItemId: state().set.items[1]!.id });
    await flush();
    expect(clips.find((clip) => clip.id === onB.id)?.setItemId).toBe(songs[1]!.id);

    const refused = hold("createSetEffect", REFUSED);
    refuse("createSetEffect");
    const other = effectsState().create(echo("item-b", 40))!;
    effectsState().updateAll([
      { effectId: onB.id, patch: { setItemId: "item-a" } },
      { effectId: other, patch: { startSeconds: 41 } },
    ]);
    await flush();
    await cut();
    await refused();
    await settled();
    expectWhole();
  });

  it("goes back to the points the server has when an older trim is refused with it", async () => {
    await openOne();
    state().trimSetItem("item-a", { inSeconds: null, outSeconds: 200 });
    await settled();
    refuse("trimSetItem");
    // Sent as one: where it comes in, and the cut.
    state().trimSetItem("item-a", { inSeconds: 5, outSeconds: null });
    split();
    await settled();
    expect(onScreen()).toBe("a[-200] b");
    expectAgreement();
    expect(labels()).toEqual(["Trim Song A"]);
    await undo();
    expectWhole();
  });

  it("goes back to them as well when it is cut where the song had stopped before", async () => {
    await openOne();
    state().trimSetItem("item-a", { inSeconds: null, outSeconds: 60 });
    await settled();
    const trimmed = hold("trimSetItem", REFUSED);
    refuse("trimSetItem");
    state().trimSetItem("item-a", { inSeconds: 5, outSeconds: null });
    await flush();
    split();
    await flush();
    await trimmed();
    await settled();
    expect(onScreen()).toBe("a[-60] b");
    expectAgreement();
  });

  it("does not bring its second half back when taking that out is refused later", async () => {
    await openOne();
    const cut = hold("trimSetItem", REFUSED);
    const removal = hold("removeSetItem", REFUSED);
    const secondId = split()!;
    await flush();
    state().removeSetItem(secondId);
    await flush();
    await cut();
    await removal();
    await settled();
    expectWhole();
  });

  it("puts an effect where it belongs when an edit to it is refused before it was sent", async () => {
    await openOne();
    const added = hold("addSetItem");
    split();
    await flush();
    const after = effectsState().effects.find((effect) => effect.startSeconds === 80)!;
    refuse("deleteSetEffect");
    effectsState().remove(after.id);
    await flush();
    await added();
    await settled();
    expectSplit();
  });

  it("makes an effect once that was put on its second half before that was taken out", async () => {
    await openOne();
    const [cut, made] = [hold("trimSetItem"), hold("createSetEffect")];
    const removal = hold("removeSetItem", REFUSED);
    const secondId = split()!;
    await flush();
    effectsState().create(echo(idNow(secondId), 90));
    await flush();
    state().removeSetItem(secondId);
    await flush();
    await cut();
    await removal();
    await made();
    await settled();
    expect(clipsInHalves()).toEqual([...HALVES.slice(0, 4), "a2@90+16", "b1@10+8"]);
    expectAgreement();
  });

  it("keeps the end the DJ gave the song while a refusal was on its way", async () => {
    await openOne();
    const cut = hold("trimSetItem", REFUSED);
    const added = hold("addSetItem", REFUSED);
    split();
    await flush();
    await cut();
    state().trimSetItem("item-a", { inSeconds: 6, outSeconds: null });
    await flush();
    await added();
    await settled();
    expect(onScreen()).toBe("a[6] b");
    expectAgreement();
  });

  it("can have its second half taken out before the server has answered", async () => {
    await openOne();
    const answer = hold("addSetItem");
    const secondId = split()!;
    state().removeSetItem(secondId);
    await flush();
    await answer();
    await settled();
    expect(onScreen()).toBe("a[-60] b");
    expect(clipsInHalves()).toEqual(["a@10+8", "a@55+5", "b@10+8"]);
    expectAgreement();
    expect(failures()).toEqual([]);
    await undo();
    expectSplit();
    await undo();
    expectWhole();
  });

  it("can have its first half taken out before the server has answered", async () => {
    await openOne();
    const answer = hold("addSetItem");
    split();
    state().removeSetItem("item-a");
    await flush();
    await answer();
    await settled();
    expect(onScreen()).toBe("a[60] b");
    expectAgreement();
    await undo();
    await undo();
    expectWhole();
  });

  it("puts a song in the right place while an undo of it is on its way", async () => {
    await openOne();
    split();
    await settled();
    const answer = hold("updateSetEffect");
    state().undo();
    await flush();
    state().addTrackToSet("c");
    state().addTrackToSet("d", 1);
    await flush();
    await answer();
    await settled();
    expect(onScreen()).toBe("a d b c");
    expectAgreement();
  });

  it("is undone once the split has been saved, when that is pressed at once", async () => {
    await openOne();
    const answer = hold("addSetItem");
    split();
    state().undo();
    expect(onScreen()).toBe("a[-60] a[60] b");
    await answer();
    await settled();
    expectWhole();
    expect(failures()).toEqual([]);
  });

  it("is not begun while the last step is on its way", async () => {
    await openOne();
    const answer = hold("addSetItem");
    split();
    expect(state().splitSetItem(state().set.items[0]!.id, 30)).toBeNull();
    expect(failures()).toEqual([
      "The last step is still being saved — try again in a moment.",
    ]);
    await answer();
    await settled();
    expectSplit();
  });

  it("is not begun before the effects are known", async () => {
    const loaded = hold("listSetEffects");
    await openOne();
    expect(split()).toBeNull();
    expect(onScreen()).toBe("a b");
    expect(failures()).toEqual([
      "This set's effects are still loading — try again in a moment.",
    ]);
    await loaded();
    expect(split()).not.toBeNull();
    await settled();
    expectSplit();
  });

  it("is put back on the server when nobody can tell whether the cut was made", async () => {
    await openOne();
    // It was made, and the answer never came.
    const lost = hold("trimSetItem");
    vi.useFakeTimers();
    try {
      split();
      await flush();
      expect(songs[0]!.outSeconds).toBe(60);
      await vi.advanceTimersByTimeAsync(WRITE_LIMIT_MS + 1000);
    } finally {
      vi.useRealTimers();
    }
    await flush();
    expect(onServer()).toBe("a b");
    expect(onScreen()).toBe("a b");
    expect(failures()[0]).toBe(
      "Could not split Song A, so it is one clip again. The server did not answer within a minute. Press S again to split.",
    );
    await lost();
  });

  describe("when the server does a part of it and does not say so", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    /** By no answer at all within the minute, or by one that says nothing. */
    const ways: [string, (request: Request) => void, string][] = [
      ["never answers", (request) => void hold(request), "The server did not answer within a minute."],
      ["answers with a gateway's error", (request) => garble(request), "Bad gateway."],
    ];

    describe.each(ways)("it %s", (_way, lose, reason) => {
      const expectTakenBack = () => {
        expectWhole();
        expect(failures()).toEqual([
          `Could not split Song A, so it is one clip again. ${reason} Press S again to split.`,
        ]);
      };

      it.each<[string, Request, number]>([
        ["moving an effect to the second half", "updateSetEffect", 1],
        ["cutting an effect short", "updateSetEffect", 0],
        ["making the second part of an effect", "createSetEffect", 0],
        ["cutting the song short", "trimSetItem", 0],
        ["adding the second half", "addSetItem", 0],
      ])("is one clip again, with every effect on it: %s", async (_what, request, before) => {
        await openOne();
        trim("b", 4);
        await settled();
        for (let index = 0; index < before; index += 1) pass(request);
        lose(request);
        split();
        await flush();
        await outlast();
        expect(onScreen()).toBe("a b[4]");
        // What was done before it can still be undone.
        expect(labels()).toEqual(["Trim Song B"]);
        await undo();
        expectTakenBack();
      });

      it("is one clip again when an undo of it took out the second half", async () => {
        await openOne();
        split();
        await settled();
        lose("removeSetItem");
        state().undo();
        await flush();
        await outlast();
        expectWhole();
        expect(failures()).toEqual([]);
        expect(labels()).toEqual([]);
        await redo();
        expectSplit();
      });
    });

    it("has the second half taken out again when an undo of it had not done that after all", async () => {
      await openOne();
      split();
      await settled();
      refuse("removeSetItem", NOBODY_KNOWS);
      state().undo();
      await flush();
      await outlast();
      expectWhole();
      expect(arrived.filter((request) => request.startsWith("removeSetItem"))).toHaveLength(2);
      expect(failures()).toEqual([]);
      await redo();
      expectSplit();
    });

    it("has its second half taken out as soon as the server will do it", async () => {
      await openOne();
      split();
      await settled();
      refuse("removeSetItem", NOBODY_KNOWS);
      for (let times = 0; times < 3; times += 1) refuse("removeSetItem");
      state().undo();
      await flush();
      await vi.advanceTimersByTimeAsync(10_000);
      // Until then nobody says that it is saved: the song is in the set twice there.
      expect(onScreen()).toBe("a b");
      expect(onServer()).toBe("a a[60] b");
      expect(state().saveState).toBe("unsaved");
      await outlast();
      expectWhole();
      expect(failures()).toEqual([]);
    });

    it("is one clip again when another window had taken out the second half", async () => {
      await openOne();
      split();
      await settled();
      songs = songs.filter((song) => song.inSeconds !== 60);
      clips = clips.filter((clip) => songs.some((song) => song.id === clip.setItemId));
      state().undo();
      await flush();
      await outlast();
      expect(onScreen()).toBe("a b");
      expectAgreement();
    });

    it("is not cut short again while nobody can say whether the second half is there", async () => {
      await openOne();
      split();
      await settled();
      garble("removeSetItem");
      // Read before that, and not to be read after it.
      const read = vi.mocked(setApi.getSet).getMockImplementation()!;
      vi.mocked(setApi.getSet).mockImplementationOnce(read).mockRejectedValueOnce(NOBODY_KNOWS);
      state().undo();
      await flush();
      await outlast();
      expectWhole();
    });

    it("keeps the second half when an effect on it cannot be put back", async () => {
      await openOne();
      pass("updateSetEffect");
      garble("updateSetEffect");
      split();
      // Putting back the one that was cut short, and the one that was moved.
      refuse("updateSetEffect", NOBODY_KNOWS);
      refuse("updateSetEffect", NOBODY_KNOWS);
      await flush();
      await outlast();
      // Not as it was, but nothing is lost, and it is shown as it is.
      expect(clips).toHaveLength(4);
      expect(clips.filter((clip) => clip.startSeconds === 80)).toHaveLength(1);
      expectAgreement();
      expect(state().saveState).toBe("saved");
    });

    it("is one clip again when an effect that may be on its second half is refused its way back at first", async () => {
      await openOne();
      pass("updateSetEffect");
      garble("updateSetEffect");
      split();
      // The one that was cut short goes back. The other does not, and where the
      // server has it has still not been said.
      pass("updateSetEffect");
      refuse("updateSetEffect");
      await flush();
      await outlast();
      expectWhole();
    });

    it("is one clip again when what is on the second half can only be put back later", async () => {
      await openOne();
      refuse("createSetEffect");
      pass("updateSetEffect");
      pass("updateSetEffect");
      split();
      for (let times = 0; times < 4; times += 1) refuse("updateSetEffect", NOBODY_KNOWS);
      await flush();
      await outlast();
      expectWhole();
      expect(failures()[0]).toBe(
        "Could not split Song A, so it is one clip again. The server said no. Press S again to split.",
      );
      expect(failures().slice(1)).toEqual([
        "2 effects on Song A are not saved yet as they are shown here. Bad gateway. That is tried again until it is saved, so there is nothing to press.",
      ]);
    });

    it("leaves an effect where another window has put it by then", async () => {
      await openOne();
      // The half, and both of the effects on it, are the last that gets there.
      const comeBack = goAway(4);
      split();
      await flush();
      expect(onScreen()).toBe("a b");
      const theirs = clips.findIndex(({ startSeconds }) => startSeconds === 80);
      expect(clips[theirs]!.setItemId).not.toBe("item-a");
      clips[theirs] = { ...clips[theirs]!, setItemId: "item-b", startSeconds: 33 };
      comeBack();
      await outlast();
      expect(onScreen()).toBe("a b");
      expect(clipsInHalves()).toEqual(["a@10+8", "a@55+15", "b@10+8", "b@33+8"]);
      expectAgreement();
      expect(state().saveState).toBe("saved");
    });

    it("says once that its effects are not back yet, whatever else is read meanwhile", async () => {
      await openOne();
      pass("updateSetEffect");
      pass("updateSetEffect");
      refuse("createSetEffect");
      split();
      for (let times = 0; times < 6; times += 1) refuse("updateSetEffect", NOBODY_KNOWS);
      await flush();
      const isSaid = () => failures().filter((said) => said.includes("are not saved yet"));
      for (let times = 0; times < 200 && isSaid().length === 0; times += 1) {
        await vi.advanceTimersByTimeAsync(100);
      }
      songs.find(({ trackId }) => trackId === "b")!.notes = "from another window";
      await outlast();
      expect(state().set.items[1]!.notes).toBe("from another window");
      expectWhole();
      expect(isSaid()).toHaveLength(1);
    });

    it("can be cut again while an effect of the first try is still on its way back", async () => {
      await openOne();
      // The effects of the second half are there, and one of the cuts is refused.
      pass("updateSetEffect");
      pass("updateSetEffect");
      refuse("createSetEffect");
      split();
      refuse("updateSetEffect", NOBODY_KNOWS);
      refuse("updateSetEffect", NOBODY_KNOWS);
      const answers = [hold("updateSetEffect"), hold("updateSetEffect")];
      await flush();
      expect(onScreen()).toBe("a b");
      const isAskedAgain = () => arrived.filter((sent) => sent.startsWith("updateSet")).length > 4;
      for (let times = 0; times < 200 && !isAskedAgain(); times += 1) {
        await vi.advanceTimersByTimeAsync(50);
      }
      // The second half is to be taken off when they are back, and is wanted now.
      expect(split()).not.toBeNull();
      await flush();
      for (const answer of answers) await answer();
      await outlast();
      expectSplit();
    });

    it("is one clip again when the second part of an effect can only be taken off later", async () => {
      await openOne();
      // It is there, as it turns out when the set is read.
      garble("createSetEffect");
      for (let times = 0; times < 3; times += 1) refuse("deleteSetEffect", NOBODY_KNOWS);
      refuse("removeSetItem", NOBODY_KNOWS);
      split();
      await flush();
      await outlast();
      expectWhole();
      expect(failures()).toEqual([
        "Could not split Song A, so it is one clip again. Bad gateway. Press S again to split.",
        "The echo taken off just now is still there on the server. Bad gateway. That is tried again until it is saved, so there is nothing to press.",
      ]);
    });

    it("is in two parts again when what is on the second half cannot be put back, and says so once", async () => {
      await openOne();
      refuse("createSetEffect");
      pass("updateSetEffect");
      pass("updateSetEffect");
      split();
      // Both were moved, and the server will not have either put back.
      refuse("updateSetEffect");
      refuse("updateSetEffect");
      await flush();
      await outlast();
      expect(onScreen()).toBe("a[-60] a[60] b");
      // The rest of the one that was cut short was never made.
      expect(clipsInHalves()).toEqual(["a1@10+8", "a1@55+5", "a2@80+8", "b1@10+8"]);
      expectAgreement();
      expect(state().saveState).toBe("saved");
      expect(failures().filter((message) => message.startsWith("Song A is in two parts"))).toEqual([
        "Song A is in two parts, cut at 1:00: there is an effect on the second part, so that part was not taken away. Press J to join them.",
      ]);
      // And can be joined from there.
      arrived = [];
      const [first, second] = state().set.items;
      state().joinSetItems(first!.id, second!.id);
      await settled();
      expect(onScreen()).toBe("a b");
      expectAgreement();
    });

    it("has a second half taken out that is only added after it was given up on", async () => {
      await openOne();
      const arrives = delay("addSetItem");
      split();
      await flush();
      await outlast();
      expectWhole();
      await arrives();
      await outlast();
      expectWhole();
      expect(failures()).toEqual([
        "Could not split Song A, so it is one clip again. The server did not answer within a minute. Press S again to split.",
      ]);
    });

    it("finds a second half that was trimmed while it waited to be added", async () => {
      await openOne();
      const added = hold("addSetItem");
      state().addTrackToSet("c");
      split();
      state().trimSetItem(state().set.items[1]!.id, { inSeconds: 70.00049, outSeconds: 200 });
      await flush();
      garble("addSetItem");
      await added();
      await outlast();
      expect(onServer()).toBe("a b c");
      expectAgreement();
      expect(labels()).toEqual(["Add Song C to the set"]);
    });

    it.each<[string, number, number]>([
      ["further on", 2, 60],
      ["from another point", 1, 30],
    ])("leaves the same song alone where another window has put it in: %s", async (_what, at, from) => {
      await openOne();
      refuse("addSetItem", NOBODY_KNOWS);
      split();
      songs.splice(at, 0, { id: "theirs", trackId: "a", notes: null, inSeconds: from, outSeconds: null });
      await flush();
      await outlast();
      expect(songs).toHaveLength(3);
      expectAgreement();
    });

    it("keeps a second half that another window has put an effect on", async () => {
      await openOne();
      split();
      await settled();
      const answer = hold("removeSetItem", NOBODY_KNOWS);
      state().undo();
      await flush();
      // Just after it was looked at.
      clips.push(clipOf({ setItemId: songs[1]!.id, startSeconds: 100 }));
      await answer();
      await outlast();
      expect(onScreen()).toBe("a[-60] a[60] b");
      expect(clipsInHalves().sort()).toEqual([...HALVES, "a2@100+8"].sort());
      expectAgreement();
      expect(state().saveState).toBe("saved");
    });
  });

  it("does not make an effect twice that was still being moved when it was refused", async () => {
    await openOne();
    refuse("createSetEffect");
    pass("updateSetEffect");
    const arrives = delay("updateSetEffect");
    split();
    await flush();
    await arrives();
    await settled();
    expectWhole();
    expect(arrived.filter((request) => request.startsWith("createSetEffect"))).toHaveLength(1);
  });

  it("has its second half taken out only when the effects are back where they were", async () => {
    await openOne();
    refuse("createSetEffect");
    pass("updateSetEffect");
    pass("updateSetEffect");
    const back = [delay("updateSetEffect"), delay("updateSetEffect")];
    split();
    await flush();
    // They are, on screen. On the server they are still to go.
    expect(clipsInHalves()).toEqual(WHOLE);
    for (const arrives of back) {
      expect(arrived.filter((request) => request.startsWith("removeSetItem"))).toEqual([]);
      expect(state().saveState).toBe("saving");
      await arrives();
    }
    await settled();
    expectWhole();
  });

  it("keeps its second half when the server will not have an effect back on the first", async () => {
    await openOne();
    refuse("createSetEffect");
    pass("updateSetEffect");
    pass("updateSetEffect");
    pass("updateSetEffect");
    split();
    refuse("updateSetEffect");
    await settled();
    // The effect is on it, and would be gone with it. So it is split after all.
    expectSplit();
  });

  describe("and refused, with what was done of it still to be put right", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it("has its second half taken out as soon as the server will do it", async () => {
      await openOne();
      refuse("createSetEffect");
      for (let times = 0; times < 3; times += 1) refuse("removeSetItem");
      split();
      await settled();
      expect(onScreen()).toBe("a b");
      expect(onServer()).toBe("a a[60] b");
      expect(state().saveState).toBe("unsaved");
      await allSaved();
      expectWhole();
      expect(failures()).toEqual([
        "Could not split Song A, so it is one clip again. The server said no. Press S again to split.",
      ]);
    });

    it("has its end put back as soon as the server will do it", async () => {
      await openOne();
      refuse("updateSetEffect");
      pass("trimSetItem");
      for (let times = 0; times < 3; times += 1) refuse("trimSetItem");
      split();
      await settled();
      expect(onScreen()).toBe("a b");
      expect(onServer()).toContain("a[-60]");
      expect(state().saveState).toBe("unsaved");
      await allSaved();
      expectWhole();
      // Said once, however often it is tried.
      expect(failures()).toEqual([
        "Could not split Song A, so it is one clip again. The server said no. Press S again to split.",
        "Song A is not saved yet as it is shown here: the server has not taken where it goes out. The server said no. It is tried again until it is saved, so there is nothing to press.",
      ]);
    });

    it.each<[string, () => void]>([
      ["it is cut", () => split()],
      ["that is undone", () => state().undo()],
    ])("is in one or in two parts, wherever the server goes away while %s", async (what, step) => {
      for (let from = 0; from < 12; from += 1) {
        await openOne();
        if (what !== "it is cut") {
          split();
          await settled();
        }
        const comeBack = goAway(from);
        step();
        await settled();
        await vi.advanceTimersByTimeAsync(5_000);
        await settled();
        comeBack();
        await allSaved();
        if (state().set.items.length === 2) expectWhole();
        else expectSplit();
        useWorkspace.setState({ source: "demo", setId: null, graphId: null });
      }
    });

    it("has its second half taken off once it is known that nothing is on it", async () => {
      await openOne();
      // Neither moving the effect nor putting it back is answered for.
      refuse("updateSetEffect", NOBODY_KNOWS);
      refuse("updateSetEffect", NOBODY_KNOWS);
      split();
      await settled();
      await allSaved();
      expectWhole();
      expect(failures()).toEqual([
        "Could not split Song A, so it is one clip again. Bad gateway. Press S again to split.",
      ]);
    });

    it("says what to press when the second half has to stay", async () => {
      await openOne();
      const answer = hold("updateSetEffect", NOBODY_KNOWS);
      split();
      await flush();
      const half = songs.find((song) => song.inSeconds === 60)!;
      clips.push(clipOf({ setItemId: half.id, startSeconds: 200 }));
      await answer();
      await allSaved();
      expect(onScreen()).toBe("a[-60] a[60] b");
      expectAgreement();
      expect(clipsOnScreen()).toContain("a@200");
      expect(failures().at(-1)).toBe(
        "Song A is in two parts, cut at 1:00: there is an effect on the second part, so that part was not taken away. Press J to join them.",
      );
    });
  });
});

describe("two parts of a song joined", () => {
  /** One song in two parts, with notes on both, and an effect that was cut with it at 60. */
  const openParts = (over: Partial<Row> = {}) =>
    openRows(
      [
        { ...wholeRow("a"), id: "part-1", notes: "in on the vocal", outSeconds: 60 },
        { ...wholeRow("a"), id: "part-2", notes: "out on the drums", inSeconds: 60, ...over },
        wholeRow("b"),
      ],
      [
        clipOf({ setItemId: "part-1" }),
        clipOf({ setItemId: "part-1", startSeconds: 55, durationSeconds: 5 }),
        clipOf({ setItemId: "part-2", startSeconds: 60, durationSeconds: 10 }),
        clipOf({ setItemId: "part-2", startSeconds: 80 }),
        clipOf({ setItemId: "item-b" }),
      ],
    );
  const join = () => {
    const [first, second] = state().set.items;
    return state().joinSetItems(first!.id, second!.id);
  };
  const notes = () => state().set.items.map((item) => item.notes);

  const expectParts = () => {
    expect(onScreen()).toBe("a[-60] a[60] b");
    expect(clipsInHalves()).toEqual(["a1@10+8", "a1@55+5", "a2@60+10", "a2@80+8", "b1@10+8"]);
    expect(notes()).toEqual(["in on the vocal", "out on the drums", null]);
    expectAgreement();
    expect(state().saveState).toBe("saved");
  };
  const expectShownJoined = () => {
    expect(onScreen()).toBe("a b");
    // The two that meet at the join are two still.
    expect(clipsInHalves()).toEqual(["a@10+8", "a@55+5", "a@60+10", "a@80+8", "b@10+8"]);
    expect(notes()).toEqual(["in on the vocal\nout on the drums", null]);
  };
  const expectJoined = () => {
    expectShownJoined();
    expectAgreement();
    expect(state().saveState).toBe("saved");
  };

  it("is one set item, with the effects and the notes of both", async () => {
    await openParts();
    expect(join()).toBe(true);
    // At once, and long before the server has heard of it.
    expectShownJoined();
    expect(state().set.items[0]!.id).toBe("part-1");
    expect(state().saveState).toBe("saving");
    await settled();

    expectJoined();
    expect(labels()).toEqual(["Join Song A"]);
    expect(failures()).toEqual([]);
  });

  it("is one step, there and back, and gives back the very same two parts", async () => {
    await openParts();
    join();
    await settled();
    for (let times = 0; times < 2; times += 1) {
      await undo();
      expectParts();
      expect(labels()).toEqual([]);
      await redo();
      expectJoined();
    }
    expect(state().set.items[0]!.id).toBe("part-1");
    expect(failures()).toEqual([]);
  });

  it("undoes a split, and each is a step of its own", async () => {
    await openSet(["a", "b"], [clipOf({ startSeconds: 55, durationSeconds: 15 })]);
    state().splitSetItem("item-a", 60);
    await settled();
    expect(join()).toBe(true);
    await settled();
    expect(onScreen()).toBe("a b");
    expect(clipsInHalves()).toEqual(["a@55+5", "a@60+10"]);
    expect(labels()).toEqual(["Split Song A", "Join Song A"]);
    await undo();
    expect(onScreen()).toBe("a[-60] a[60] b");
    await undo();
    expect(clipsInHalves()).toEqual(["a@55+15"]);
    await redo();
    await redo();
    expect(clipsInHalves()).toEqual(["a@55+5", "a@60+10"]);
    expectAgreement();
    // There are no notes on a half, so nothing is said about any.
    expect(arrived.filter((request) => request.startsWith("noteSetItem"))).toEqual([]);
  });

  it("goes out where the second part did, and stays in the place of the first", async () => {
    await openRows([
      wholeRow("b"),
      { ...wholeRow("a"), id: "part-1", inSeconds: 5, outSeconds: 60.123 },
      { ...wholeRow("a"), id: "part-2", inSeconds: 60.123, outSeconds: 200, notes: "loud" },
      { ...wholeRow("a"), id: "part-3", inSeconds: 200 },
    ]);
    expect(state().joinSetItems("part-1", "part-2")).toBe(true);
    await settled();
    expect(onScreen()).toBe("b a[5-200] a[200]");
    expect(notes()).toEqual([null, "loud", null]);
    expectAgreement();
    state().joinSetItems("part-1", "part-3");
    await settled();
    expect(onScreen()).toBe("b a[5]");
    expectAgreement();
    await undo();
    await undo();
    expect(onScreen()).toBe("b a[5-60.123] a[60.123-200] a[200]");
    expectAgreement();
  });

  it("has the second part taken out last, when all else has been answered", async () => {
    await openParts();
    const answers = [
      hold("updateSetEffect"),
      hold("updateSetEffect"),
      hold("trimSetItem"),
      hold("noteSetItem"),
    ];
    join();
    for (const answer of answers) {
      await flush();
      expect(arrived.filter((request) => request.startsWith("removeSetItem"))).toEqual([]);
      expect(state().saveState).toBe("saving");
      await answer();
    }
    await settled();
    expect(arrived.at(-1)).toBe("removeSetItem part-2");
    expectJoined();
  });

  it("can be undone at once", async () => {
    await openParts();
    join();
    state().undo();
    await settled();
    expectParts();
    expect(labels()).toEqual([]);
  });

  it("is not undone from under an effect put on it since", async () => {
    await openParts();
    const answer = hold("trimSetItem");
    join();
    await flush();
    state().undo();
    // On music of the second part, which would go from under it.
    effectsState().create(echo("part-1", 100));
    await answer();
    await settled();
    expect(onScreen()).toBe("a b");
    expect(clipsInHalves()).toContain("a@100+16");
    expect(failures()).toEqual(["Join Song A was not undone: a newer edit builds on it."]);
    expectAgreement();
    await undo();
    await undo();
    expectParts();
  });

  it("works in the demo, where there is no server", async () => {
    await openParts();
    useWorkspace.setState({ source: "demo" });
    expect(join()).toBe(true);
    expect(onScreen()).toBe("a b");
    state().undo();
    expect(onScreen()).toBe("a[-60] a[60] b");
    expect(arrived.filter((request) => !request.startsWith("list"))).toEqual([]);
  });

  describe("is not begun, and nothing is sent", () => {
    const expectRefused = (reason?: string) => {
      const [before, asked] = [onScreen(), arrived.length];
      expect(join()).toBe(false);
      expect(onScreen()).toBe(before);
      expect(arrived).toHaveLength(asked);
      expect(failures()).toEqual(reason === undefined ? [] : [reason]);
    };
    const SAVING = "The last step is still being saved — try again in a moment.";

    it.each<[string, Partial<Row>]>([
      ["when they do not meet", { inSeconds: 70 }],
      ["when they are not of one song", { trackId: "c" }],
      ["when the second is the whole song", { inSeconds: null }],
    ])("%s", async (_when, over) => {
      await openParts(over);
      expectRefused();
    });

    it("when another song is between them", async () => {
      await openParts();
      state().reorderSet(2, 1);
      await settled();
      expect(state().joinSetItems("part-1", "part-2")).toBe(false);
      expect(onScreen()).toBe("a[-60] b a[60]");
    });

    it("while the last step is on its way", async () => {
      await openParts();
      trim("b", 5);
      await settled();
      const answer = hold("trimSetItem");
      state().undo();
      await flush();
      expectRefused(SAVING);
      await answer();
      await settled();
      expect(join()).toBe(true);
      await settled();
      expectJoined();
    });

    it("while one of them has not been added yet", async () => {
      await openRows([{ ...wholeRow("a"), outSeconds: 60 }]);
      const answer = hold("addSetItem");
      state().addTrackToSet("a");
      state().trimSetItem(state().set.items[1]!.id, { inSeconds: 60, outSeconds: null });
      await flush();
      expectRefused(SAVING);
      await answer();
      await settled();
      expect(join()).toBe(true);
      await settled();
      expect(onScreen()).toBe("a");
      expectAgreement();
    });

    // Refused, it is back on the second part, and that would not be there.
    it.each<[string, Request, (id: string, other: string) => void]>([
      ["deleted", "deleteSetEffect", (id) => effectsState().remove(id)],
      [
        "moved to another song",
        "updateSetEffect",
        (id) => effectsState().update(id, { setItemId: "item-b" }),
      ],
      [
        "deleted with another that is not answered for",
        "deleteSetEffect",
        (id, other) => effectsState().removeAll([other, id], "Remove"),
      ],
      // Or it would be put back there by what is refused after the join.
      ["changed", "updateSetEffect", (id) => effectsState().update(id, { startSeconds: 90 })],
      [
        "changed with another that is not answered for",
        "updateSetEffect",
        (id, other) =>
          effectsState().updateAll([
            { effectId: other, patch: { startSeconds: 12 } },
            { effectId: id, patch: { startSeconds: 90 } },
          ]),
      ],
    ])("while an effect on the second part is being %s", async (_how, request, change) => {
      await openParts();
      const id = effectsState().effects.find((effect) => effect.startSeconds === 80)!.id;
      const answer = hold(request, REFUSED);
      change(id, effectsState().effects.find((effect) => effect.setItemId === "part-1")!.id);
      await flush();
      expectRefused(SAVING);
      await answer();
      await settled();
      expectParts();
      expect(join()).toBe(true);
      await settled();
      expectJoined();
    });

    it("only for as long as that is about the second part", async () => {
      await openParts();
      const answer = hold("updateSetEffect");
      const onOthers = effectsState().effects.filter((effect) => effect.setItemId !== "part-2");
      effectsState().updateAll(
        onOthers.map(({ id }) => ({ effectId: id, patch: { startSeconds: 20 } })),
      );
      await flush();
      expect(join()).toBe(true);
      await answer();
      await settled();
      expect(onScreen()).toBe("a b");
      expectAgreement();
      expect(failures()).toEqual([]);
    });

    it("before the effects are known", async () => {
      const answer = hold("listSetEffects");
      await openParts();
      expectRefused("This set's effects are still loading — try again in a moment.");
      await answer();
      expect(join()).toBe(true);
      await settled();
      expectJoined();
    });
  });

  const parts: [string, Request][] = [
    ["an effect of the second part", "updateSetEffect"],
    ["where the first goes out", "trimSetItem"],
    ["the notes of both", "noteSetItem"],
    ["taking the second out", "removeSetItem"],
  ];
  const partsBack: [string, Request][] = [
    ["the second part", "addSetItem"],
    ["where the first goes out", "trimSetItem"],
    ["the notes of the first", "noteSetItem"],
    ["an effect that goes back", "updateSetEffect"],
  ];

  it.each(parts)("is in two parts still when the server refuses %s", async (_what, request) => {
    await openParts();
    refuse(request);
    join();
    await settled();

    expectParts();
    expect(labels()).toEqual([]);
    expect(state().future).toEqual([]);
    expect(failures()).toEqual([
      "Could not join Song A, so it is still in two parts. The server said no. Press J again to join.",
    ]);
    // And can be joined after that.
    join();
    await settled();
    expectJoined();
  });

  it.each(partsBack)("stays one when an undo is refused %s, and can be undone after that", async (_what, request) => {
    await openParts();
    join();
    await settled();
    refuse(request);
    await undo();

    expectJoined();
    expect(labels()).toEqual(["Join Song A"]);
    expect(failures()).toEqual([
      "Could not undo Join Song A. The server said no. Undo will try it again.",
    ]);
    await undo();
    expectParts();
  });

  it.each(parts)("stays two when a redo is refused %s, and can be redone after that", async (_what, request) => {
    await openParts();
    join();
    await settled();
    await undo();
    refuse(request);
    await redo();
    expectParts();
    await redo();
    expectJoined();
  });

  it("keeps what was done to the clip while a refusal was on its way", async () => {
    await openParts();
    const answer = hold("updateSetEffect", REFUSED);
    join();
    await flush();
    state().trimSetItem("part-1", { inSeconds: 5, outSeconds: null });
    effectsState().create(echo("part-1", 20));
    await flush();
    await answer();
    await settled();
    expect(onScreen()).toBe("a[5-60] a[60] b");
    expect(clipsInHalves()).toContain("a1@20+16");
    expectAgreement();
    await undo();
    await undo();
    expectParts();
  });

  it("goes with the notes of both when it is taken out before it has been saved", async () => {
    await openParts();
    const answers = [hold("noteSetItem"), hold("trimSetItem"), hold("updateSetEffect")];
    join();
    await flush();
    state().removeSetItem("part-1");
    await flush();
    for (const answer of answers) await answer();
    await settled();
    expect(onScreen()).toBe("b");
    expectAgreement();
    await undo();
    expectJoined();
    await undo();
    expectParts();
  });

  it("does not bring back a trim of the second part that was refused after the join", async () => {
    await openParts({ inSeconds: 70 });
    const answer = hold("trimSetItem", REFUSED);
    state().trimSetItem("part-2", { inSeconds: 60, outSeconds: null });
    await flush();
    join();
    await flush();
    await answer();
    await settled();
    expect(onScreen()).toBe("a b");
    expectAgreement();
    await undo();
    // As the server had it all along.
    expect(onScreen()).toBe("a[-60] a[70] b");
    expectAgreement();
  });

  it("goes back to the points the server has when an older trim is refused with it", async () => {
    await openParts();
    state().trimSetItem("part-1", { inSeconds: null, outSeconds: 50 });
    await settled();
    refuse("trimSetItem");
    refuse("trimSetItem");
    state().trimSetItem("part-1", { inSeconds: null, outSeconds: 60 });
    await flush();
    join();
    await settled();
    expect(onScreen()).toBe("a[-50] a[60] b");
    expect(notes()).toEqual(["in on the vocal", "out on the drums", null]);
    expectAgreement();
    expect(state().saveState).toBe("saved");
  });

  it("goes back to the second part as the server has it when a trim of that is refused with it", async () => {
    await openParts();
    const answer = hold("trimSetItem", REFUSED);
    state().trimSetItem("part-2", { inSeconds: 70, outSeconds: null });
    await flush();
    refuse("updateSetEffect");
    join();
    await flush();
    await answer();
    await settled();
    expectParts();
  });

  it("keeps the second part when a redo is refused, and nobody said it had stayed the first time", async () => {
    await openParts();
    const answer = hold("removeSetItem", NOBODY_KNOWS);
    join();
    await flush();
    state().undo();
    state().redo();
    // That of the undo, and that of the redo.
    pass("trimSetItem");
    refuse("trimSetItem");
    await answer();
    await settled();
    expectParts();
  });

  it("has its notes put back as soon as the server will do it", async () => {
    vi.useFakeTimers();
    try {
      await openParts();
      refuse("updateSetEffect");
      pass("noteSetItem");
      for (let times = 0; times < 3; times += 1) refuse("noteSetItem");
      join();
      await settled();
      expect(notes()).toEqual(["in on the vocal", "out on the drums", null]);
      expect(songs[0]!.notes).toBe("in on the vocal\nout on the drums");
      expect(state().saveState).toBe("unsaved");
      expect(failures().at(-1)).toBe(
        "Song A is not saved yet as it is shown here: the server has not taken its notes. The server said no. It is tried again until it is saved, so there is nothing to press.",
      );
      await allSaved();
      expectParts();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps an effect that will not go back on the second part, and shows it where it is", async () => {
    await openParts();
    refuse("trimSetItem");
    pass("updateSetEffect");
    pass("updateSetEffect");
    refuse("updateSetEffect");
    join();
    await settled();
    expect(clips).toHaveLength(5);
    expect(onScreen()).toBe("a[-60] a[60] b");
    expectAgreement();
  });

  describe("when the server does a part of it and does not say so", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    /** By no answer at all within the minute, or by one that says nothing. */
    const ways: [string, (request: Request) => void, string][] = [
      ["never answers", (request) => void hold(request), "The server did not answer within a minute."],
      ["answers with a gateway's error", (request) => garble(request), "Bad gateway."],
      [
        "answers with a gateway's error and has done nothing",
        (request) => refuse(request, NOBODY_KNOWS),
        "Bad gateway.",
      ],
    ];

    describe.each(ways)("it %s", (_way, lose, reason) => {
      it.each<[string, Request, number]>([
        ["moving the first effect", "updateSetEffect", 0],
        ["moving the second", "updateSetEffect", 1],
        ["where the first part goes out", "trimSetItem", 0],
        ["the notes of both", "noteSetItem", 0],
      ])("is in two parts still, with nothing lost: %s", async (_what, request, before) => {
        await openParts();
        for (let index = 0; index < before; index += 1) pass(request);
        lose(request);
        join();
        await flush();
        await outlast();
        expectParts();
        expect(failures()).toEqual([
          `Could not join Song A, so it is still in two parts. ${reason} Press J again to join.`,
        ]);
        expect(arrived.filter((sent) => sent.startsWith("removeSetItem"))).toEqual([]);
        join();
        await flush();
        expectJoined();
      });

      it("is joined, whether or not the second part was taken out", async () => {
        await openParts();
        lose("removeSetItem");
        join();
        await flush();
        await outlast();
        expectJoined();
        expect(failures()).toEqual([]);
        await undo();
        expectParts();
        await redo();
        expectJoined();
      });

      it("gives back the same two parts when that is asked for before it is known", async () => {
        await openParts();
        lose("removeSetItem");
        join();
        await flush();
        state().undo();
        await flush();
        await outlast();
        expectParts();
        expect(failures()).toEqual([]);
        expect(songs).toHaveLength(3);
      });

      it.each(partsBack)("stays one when an undo is not answered for %s", async (_what, request) => {
        await openParts();
        join();
        await flush();
        lose(request);
        state().undo();
        await flush();
        await outlast();
        await outlast();
        expectJoined();
        expect(labels()).toEqual(["Join Song A"]);
        state().undo();
        await flush();
        await outlast();
        expectParts();
      });
    });

    it("waits until it is known that no effect is on the second part unseen", async () => {
      await openParts();
      const id = effectsState().effects.find((effect) => effect.setItemId === "part-1")!.id;
      // It was moved there, and as that was not said it is shown where it was.
      garble("updateSetEffect");
      const read = holdRead();
      effectsState().update(id, { setItemId: "part-2" });
      await flush();
      expect(onScreen()).toBe("a[-60] a[60] b");
      expect(clips.find((clip) => clip.id === id)!.setItemId).toBe("part-2");
      expect(join()).toBe(false);
      expect(failures().at(-1)).toBe("The last step is still being saved — try again in a moment.");

      await read();
      await outlast();
      expect(join()).toBe(true);
      await flush();
      expect(onScreen()).toBe("a b");
      expect(clips).toHaveLength(5);
      expectAgreement();
    });

    it("does not wait for anything else that nobody can say was done", async () => {
      await openParts();
      garble("trimSetItem");
      const read = holdRead();
      trim("b", 5);
      await flush();
      expect(join()).toBe(true);
      await read();
      await outlast();
      // The trim was done, as it turns out.
      expect(onScreen()).toBe("a b[5]");
      expectAgreement();
    });

    it("has its second part taken out as soon as the server will do it", async () => {
      await openParts();
      refuse("removeSetItem", NOBODY_KNOWS);
      for (let times = 0; times < 3; times += 1) refuse("removeSetItem");
      join();
      await flush();
      await vi.advanceTimersByTimeAsync(10_000);
      expectShownJoined();
      expect(onServer()).toBe("a a[60] b");
      expect(state().saveState).toBe("unsaved");
      await outlast();
      expectJoined();
      expect(failures()).toEqual([]);
    });

    it("is one clip when another window has taken the second part out", async () => {
      await openParts();
      songs = songs.filter((song) => song.id !== "part-2");
      clips = clips.filter((clip) => clip.setItemId !== "part-2");
      join();
      await flush();
      await outlast();
      // With its effects, which went with it there and are still known here.
      expectJoined();
    });

    it("keeps a second part that another window has put an effect on", async () => {
      await openParts();
      const answer = hold("removeSetItem", NOBODY_KNOWS);
      join();
      await flush();
      // Just after it was looked at.
      clips.push(clipOf({ setItemId: "part-2", startSeconds: 100 }));
      await answer();
      await outlast();
      // In two parts again, each with its own notes.
      expect(onScreen()).toBe("a[-60] a[60] b");
      expect(notes()).toEqual(["in on the vocal", "out on the drums", null]);
      expect(clipsInHalves().sort()).toEqual(
        ["a1@10+8", "a1@55+5", "a2@60+10", "a2@80+8", "a2@100+8", "b1@10+8"].sort(),
      );
      expectAgreement();
      expect(state().saveState).toBe("saved");
      expect(failures().at(-1)).toBe(
        "Song A is in two parts, cut at 1:00: there is an effect on the second part, so that part was not taken away. Press J to join them.",
      );
    });

    it("keeps a second part that another window has given other notes", async () => {
      await openParts();
      const answer = hold("removeSetItem", NOBODY_KNOWS);
      join();
      await flush();
      songs[1]!.notes = "out on the last break";
      await answer();
      await outlast();
      expect(onScreen()).toBe("a[-60] a[60] b");
      expect(notes()).toEqual(["in on the vocal", "out on the last break", null]);
      expectAgreement();
      expect(state().saveState).toBe("saved");
      expect(failures().at(-1)).toBe(
        "Song A is in two parts, cut at 1:00: the second part has been changed since, so that part was not taken away. Press J to join them.",
      );
    });
  });

  describe("after another window has changed the second part", () => {
    const part = () => songs.find((song) => song.trackId === "a" && song.inSeconds !== null)!;
    const changes: [string, string, () => void][] = [
      [
        "an effect put on it",
        "put an effect on",
        () => void clips.push(clipOf({ setItemId: part().id, startSeconds: 100 })),
      ],
      ["another end", "trimmed", () => void (part().outSeconds = 200)],
      ["other notes", "changed the notes on", () => void (part().notes = "out on the last break")],
    ];
    const asServerHas = () => {
      expectAgreement();
      expect(state().set.items.map((item) => item.notes ?? null)).toEqual(
        songs.map((song) => song.notes),
      );
      expect(state().saveState).toBe("saved");
    };

    it.each(changes)("does not take it off with %s, and can be joined after that", async (_what, did, change) => {
      await openParts();
      change();
      const there = { ...part() };
      const clipsThere = clipsOnServer();
      join();
      await settled();

      expect(arrived.some((request) => request.startsWith("removeSetItem"))).toBe(false);
      expect(part()).toEqual(there);
      expect(clipsOnServer()).toEqual(clipsThere);
      asServerHas();
      expect(failures()[0]).toBe(
        `Could not join Song A, so it is still in two parts. Another window has ${did} the second part of Song A, and that would have been lost. Press J again to join.`,
      );

      expect(join()).toBe(true);
      await settled();
      expect(songs).toHaveLength(2);
      expect(songs[0]).toMatchObject({
        outSeconds: there.outSeconds,
        notes: `in on the vocal\n${there.notes}`,
      });
      expect(clipsOnServer()).toEqual(clipsThere);
      asServerHas();
    });

    it.each(changes)("does not take it off with %s for the undo of a split", async (_what, did, change) => {
      await openSet(["a", "b"], [clipOf(), clipOf({ startSeconds: 80 })]);
      state().splitSetItem("item-a", 60);
      await settled();
      change();
      const there = { ...part() };
      const clipsThere = clipsOnServer();
      await undo();
      await settled();

      expect(part()).toEqual(there);
      expect(clipsOnServer()).toEqual(clipsThere);
      asServerHas();
      expect(failures()[0]).toBe(
        `Could not undo Split Song A. Another window has ${did} the second part of Song A, and that would have been lost. Press J to join them.`,
      );

      expect(join()).toBe(true);
      await settled();
      expect(songs[0]).toMatchObject({ outSeconds: there.outSeconds, notes: there.notes });
      expect(clipsOnServer()).toEqual(clipsThere);
      asServerHas();
    });

    it.each(changes)("does not take it off with %s for the redo of a join", async (_what, did, change) => {
      await openParts();
      join();
      await settled();
      await undo();
      change();
      const there = { ...part() };
      const clipsThere = clipsOnServer();
      state().redo();
      await settled();

      expect(part()).toEqual(there);
      expect(clipsOnServer()).toEqual(clipsThere);
      asServerHas();
      expect(failures()[0]).toBe(
        `Could not redo Join Song A. Another window has ${did} the second part of Song A, and that would have been lost. Press J again to join.`,
      );
    });

    it("says all of what was done to it", async () => {
      await openParts();
      for (const [, , change] of changes) change();
      join();
      await settled();
      expect(failures()[0]).toContain(
        "Another window has trimmed and changed the notes on the second part of Song A",
      );
      // The effect is there to be seen.
      expect(clipsOnScreen()).toContain("a@100");
      asServerHas();
    });

    it("takes it off when nothing is lost with it", async () => {
      await openParts();
      part().notes = null;
      join();
      await settled();
      expectJoined();
    });

    it("is one when that has been taken out there", async () => {
      await openParts();
      songs = songs.filter((song) => song.id !== "part-2");
      clips = clips.filter((clip) => clip.setItemId !== "part-2");
      join();
      await settled();
      expect(onServer()).toBe("a b");
      expectAgreement();
      expect(state().saveState).toBe("saved");
    });

    it.each(["getSet", "listSetEffects"] as const)("leaves it there when %s cannot say", async (read) => {
      await openParts();
      if (read === "getSet") vi.mocked(setApi.getSet).mockRejectedValueOnce(REFUSED);
      else refuse("listSetEffects");
      join();
      await settled();
      expectParts();
      const what =
        read === "getSet"
          ? "What another window may have done to Song A could not be read, so nothing was changed."
          : "What is on the second part of Song A by now could not be read, so it was not taken away: something from another window could have been lost.";
      expect(failures()).toEqual([
        `Could not join Song A, so it is still in two parts. ${what} The server said no. Press J again to join.`,
      ]);
      join();
      await settled();
      expectJoined();
    });
  });

  describe("and the notes of the second part", () => {
    const JOINED = "in on the vocal\nout on the drums";
    it("stay on the first until the second is there again", async () => {
      await openParts();
      join();
      await settled();
      const answer = hold("addSetItem", REFUSED);
      arrived = [];
      state().undo();
      await flush();
      expect(arrived.filter((request) => request.startsWith("noteSetItem"))).toEqual([]);
      await answer();
      await settled();
      expect(arrived.filter((request) => request.startsWith("noteSetItem"))).toEqual([]);
      expect(songs[0]!.notes).toBe(JOINED);
      expectJoined();
    });

    it("are not lost when the server will not have the second part, nor any notes", async () => {
      await openParts();
      join();
      await settled();
      refuse("addSetItem");
      refuse("noteSetItem");
      refuse("noteSetItem");
      state().undo();
      await settled();
      expect(songs[0]!.notes).toBe(JOINED);
      expect(notes()).toEqual([JOINED, null]);
      expectAgreement();
    });

    it("stay on the second part until the first has them again", async () => {
      vi.useFakeTimers();
      try {
        await openParts();
        join();
        await settled();
        refuse("updateSetEffect");
        pass("noteSetItem");
        for (let times = 0; times < 3; times += 1) refuse("noteSetItem");
        state().undo();
        await settled();
        expectShownJoined();
        // Nowhere else, so this is not taken off yet.
        expect(songs.map((song) => song.notes)).toEqual([
          ...["in on the vocal", "out on the drums"],
          null,
        ]);
        expect(state().saveState).toBe("unsaved");
        await allSaved();
        expectJoined();
      } finally {
        vi.useRealTimers();
      }
    });

    it("are taken off the first again after a join is refused, as soon as the server will do it", async () => {
      vi.useFakeTimers();
      try {
        await openParts();
        refuse("removeSetItem");
        pass("noteSetItem");
        for (let times = 0; times < 3; times += 1) refuse("noteSetItem");
        join();
        await settled();
        expect(notes()).toEqual(["in on the vocal", "out on the drums", null]);
        expect(songs[0]!.notes).toBe(JOINED);
        expect(state().saveState).toBe("unsaved");
        await allSaved();
        expectParts();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("while the server is away for a while", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    /** Whichever of the two it is in, the song is all there once, and that is saved. */
    const expectOneOfTwo = () => {
      if (state().set.items.length === 2) expectJoined();
      else expectParts();
    };
    const steps: [string, () => Promise<unknown>, () => void][] = [
      ["a join", async () => {}, () => void join()],
      [
        "the undo of one",
        async () => {
          join();
          await settled();
        },
        () => state().undo(),
      ],
      [
        "the redo of one",
        async () => {
          join();
          await settled();
          await undo();
        },
        () => state().redo(),
      ],
    ];
    it.each(steps)("is in one or in two parts, wherever that cuts %s short", async (_what, before, step) => {
      for (let from = 0; from < 12; from += 1) {
        await openParts();
        await before();
        const comeBack = goAway(from);
        step();
        await settled();
        await vi.advanceTimersByTimeAsync(5_000);
        await settled();
        // Not said before it is so.
        if (state().saveState === "saved") expectOneOfTwo();
        else expect(["a b", "a[-60] a[60] b"], `from ${from}`).toContain(onScreen());
        comeBack();
        await allSaved();
        expectOneOfTwo();
        // And it can be gone on with from there.
        if (state().set.items.length === 3) {
          expect(join(), `from ${from}`).toBe(true);
          await allSaved();
          expectJoined();
        }
        useWorkspace.setState({ source: "demo", setId: null, graphId: null });
      }
    });

    it("stays one when the second part cannot be looked at, and is saved when it could be", async () => {
      await openParts();
      // The first look, two effects, the notes and where the first part goes out.
      const comeBack = goAway(5);
      join();
      await settled();
      expectShownJoined();
      expect(onServer()).toBe("a a[60] b");
      expect(state().saveState).toBe("unsaved");
      comeBack();
      await allSaved();
      expectJoined();
      expect(labels()).toEqual(["Join Song A"]);
      expect(failures()).toEqual([]);
    });

    it("is in two parts again when another window has put an effect on the second by then", async () => {
      await openParts();
      const comeBack = goAway(5);
      join();
      await settled();
      clips.push(clipOf({ setItemId: "part-2", startSeconds: 100 }));
      comeBack();
      await allSaved();
      expect(onScreen()).toBe("a[-60] a[60] b");
      expect(clipsInHalves()).toContain("a2@100+8");
      expect(notes()).toEqual(["in on the vocal", "out on the drums", null]);
      expectAgreement();
      expect(failures().at(-1)).toBe(
        "Song A is in two parts, cut at 1:00: there is an effect on the second part, so that part was not taken away. Press J to join them.",
      );
    });

    it("comes back in turn when a third part was joined and taken apart meanwhile", async () => {
      await openRows([
        { ...wholeRow("a"), id: "part-1", outSeconds: 60 },
        { ...wholeRow("a"), id: "part-2", inSeconds: 60, outSeconds: 120 },
        { ...wholeRow("a"), id: "part-3", inSeconds: 120 },
        wholeRow("b"),
      ]);
      // The second part is still there when all of this is done.
      const comeBack = goAway(2);
      expect(join()).toBe(true);
      await settled();
      expect([onScreen(), onServer()]).toEqual(["a[-120] a[120] b", "a[-120] a[60-120] a[120] b"]);
      comeBack();
      expect(join()).toBe(true);
      state().undo();
      state().undo();
      await allSaved();
      expect(onScreen()).toBe("a[-60] a[60-120] a[120] b");
      expectAgreement();
    });

    it("is in three parts, in turn, when it has been cut elsewhere by then", async () => {
      await openParts();
      const comeBack = goAway(5);
      join();
      await settled();
      expectShownJoined();
      clips.push(clipOf({ setItemId: "part-2", startSeconds: 100 }));
      state().splitSetItem("part-1", 90);
      comeBack();
      await allSaved();
      expect(onScreen()).toBe("a[-60] a[60-90] a[90] b");
      expect(clips.at(-1)!.setItemId).toBe("part-2");
      expect(failures().at(-1)).toBe(
        "Song A is in two parts, cut at 1:00: there is an effect on the second part, so that part was not taken away. Press J to join them.",
      );
      expectAgreement();
      expect(join()).toBe(true);
      await settled();
      expect(onScreen()).toBe("a[-90] a[90] b");
      expectAgreement();
    });

    it("says which part has to stay when it has been cut there again by then", async () => {
      await openParts();
      const comeBack = goAway(5);
      join();
      await settled();
      clips.push(clipOf({ setItemId: "part-2", startSeconds: 100 }));
      state().splitSetItem("part-1", 60);
      comeBack();
      await allSaved();
      expect(onScreen()).toBe("a[-60] a[60] a[60] b");
      expect(state().set.items[1]!.id).toBe("part-2");
      expect(failures().at(-1)).toBe(
        "The part of Song A from 1:00 was to be taken away, but there is an effect on it, so it is still in the set. Some of the song plays twice now. Remove that part if you do not want it.",
      );
      expectAgreement();
      state().removeSetItem("part-2");
      await settled();
      expect(onScreen()).toBe("a[-60] a[60] b");
      expectAgreement();
    });

    it("says that nothing was changed when it cannot be looked at first", async () => {
      await openParts();
      const comeBack = goAway();
      join();
      await settled();
      expect(onScreen()).toBe("a[-60] a[60] b");
      expect(failures()).toEqual([
        "Could not join Song A, so it is still in two parts. What another window may have done to Song A could not be read, so nothing was changed. Bad gateway. Press J again to join.",
      ]);
      comeBack();
      await allSaved();
      expectParts();
      expect(arrived.some((request) => /^(trim|note|update|remove)/.test(request))).toBe(false);
    });

    it("has its end put back once the server is there, when it was refused half-way", async () => {
      await openParts();
      const answer = hold("updateSetEffect", NOBODY_KNOWS);
      join();
      await flush();
      const comeBack = goAway();
      await answer();
      await settled();
      expect(onScreen()).toBe("a[-60] a[60] b");
      // The song would play twice from the cut.
      expect(onServer()).toBe("a a[60] b");
      expect(state().saveState).toBe("unsaved");
      expect(failures()).toEqual([
        "Could not join Song A, so it is still in two parts. Bad gateway. Press J again to join.",
        "Song A is not saved yet as it is shown here: the server has not taken where it goes out and its notes. Bad gateway. It is tried again until it is saved, so there is nothing to press.",
      ]);
      comeBack();
      await allSaved();
      expectParts();
      expect(failures()).toHaveLength(2);
    });

    it("has its end put back also when it was trimmed after the join, and that was saved", async () => {
      await openParts();
      const answer = hold("updateSetEffect", NOBODY_KNOWS);
      join();
      await flush();
      state().trimSetItem("part-1", { inSeconds: null, outSeconds: 200 });
      await flush();
      expect(onServer()).toBe("a[-200] a[60] b");
      const comeBack = goAway();
      state().trimSetItem("part-1", { inSeconds: null, outSeconds: 100 });
      await flush();
      await answer();
      await settled();
      comeBack();
      await allSaved();
      // 200 seconds was sent from here, and is not another window's.
      expectParts();
    });

    it("is put right while another set is open as well", async () => {
      await openParts();
      const answer = hold("updateSetEffect", NOBODY_KNOWS);
      join();
      await flush();
      const comeBack = goAway();
      await answer();
      await settled();
      comeBack();
      void state().switchSet("s2");
      await settled();
      await vi.advanceTimersByTimeAsync(30_000);
      await settled();
      expect(state().setId).toBe("s2");
      void state().switchSet("s1");
      await settled();
      await allSaved();
      expectParts();
    });
  });

  describe("with a trim that has not been saved yet", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    /** The first part goes on over the second. It is trimmed back to the cut, and joined meanwhile. */
    const trimAndJoin = async () => {
      await openRows([
        { ...wholeRow("a"), id: "part-1" },
        { ...wholeRow("a"), id: "part-2", inSeconds: 60 },
        wholeRow("b"),
      ]);
      const answer = hold("trimSetItem", REFUSED);
      state().trimSetItem("part-1", { inSeconds: null, outSeconds: 60 });
      await flush();
      expect(join()).toBe(true);
      return answer;
    };

    it("shows what is there when the server refuses both", async () => {
      const answer = await trimAndJoin();
      const comeBack = goAway(0, REFUSED);
      await answer();
      await settled();
      comeBack();
      await allSaved();
      expect(onScreen()).toBe("a a[60] b");
      expectAgreement();
      // The server never took it, so there is nothing to undo.
      expect(labels()).toEqual([]);
      expect(failures().some((said) => said.startsWith("Could not trim Song A"))).toBe(true);
    });

    it("is joined when the server is away just after that", async () => {
      const answer = await trimAndJoin();
      const comeBack = goAway();
      await answer();
      await settled();
      expect(state().saveState).toBe("unsaved");
      comeBack();
      await allSaved();
      expect(onScreen()).toBe("a b");
      expectAgreement();
      // The join came after the trim, and that is asked for again on the way back.
      await undo();
      await allSaved();
      expect(onScreen()).toBe("a[-60] a[60] b");
      expectAgreement();
      await undo();
      await allSaved();
      expect(onScreen()).toBe("a a[60] b");
      expectAgreement();
    });

    it("is joined all the same when only the trim is refused", async () => {
      const answer = await trimAndJoin();
      await answer();
      await allSaved();
      expect(onScreen()).toBe("a b");
      expectAgreement();
      await undo();
      await allSaved();
      expectAgreement();
      expect(labels()).not.toContain("Join Song A");
    });
  });

  describe("after another window has changed the first part", () => {
    const first = () => songs.find((song) => song.trackId === "a")!;
    const changes: [string, string, () => void][] = [
      ["a later start", "trimmed", () => void (first().inSeconds = 12)],
      ["other notes", "changed the notes on", () => void (first().notes = "in on the drop")],
      ["no notes", "changed the notes on", () => void (first().notes = null)],
    ];
    const nothingSent = () =>
      arrived.filter((request) => /^(add|trim|note|update|remove)/.test(request));

    it.each(changes)("does not write over %s, and can be joined after that", async (_what, did, change) => {
      await openParts();
      change();
      const there = { ...first() };
      join();
      await settled();
      expect(nothingSent()).toEqual([]);
      expect(first()).toEqual(there);
      expectAgreement();
      expect(state().saveState).toBe("saved");
      expect(failures()[0]).toBe(
        `Could not join Song A, so it is still in two parts. Another window has ${did} the first part of Song A, and that would have been lost. Press J again to join.`,
      );
      expect(join()).toBe(true);
      await settled();
      expect(onServer()).toBe(there.inSeconds === null ? "a b" : "a[12] b");
      expect(first().notes).toBe([there.notes, "out on the drums"].filter(Boolean).join("\n"));
      expectAgreement();
    });

    it.each(changes)("does not write over %s for the undo of a join", async (_what, did, change) => {
      await openParts();
      join();
      await settled();
      change();
      const there = { ...first() };
      arrived = [];
      await undo();
      expect(nothingSent()).toEqual([]);
      expect(first()).toEqual(there);
      expect(onScreen()).toBe(onServer());
      expectAgreement();
      expect(state().saveState).toBe("saved");
      expect(failures()[0]).toBe(
        `Could not undo Join Song A. Another window has ${did} Song A, and that would have been lost. Press S to split it again.`,
      );
    });

    it.each(changes.slice(0, 2))("does not write over %s for the undo of a split", async (_what, did, change) => {
      await openRows([{ ...wholeRow("a"), notes: "in on the vocal" }, wholeRow("b")]);
      state().splitSetItem("item-a", 60);
      await settled();
      change();
      const there = { ...first() };
      arrived = [];
      await undo();
      expect(nothingSent()).toEqual([]);
      expect(first()).toEqual(there);
      expectAgreement();
      expect(failures()[0]).toBe(
        `Could not undo Split Song A. Another window has ${did} the first part of Song A, and that would have been lost. Press J to join them.`,
      );
    });

    it("does not name another window while it is not known what was done here", async () => {
      vi.useFakeTimers();
      try {
        await openParts();
        garble("trimSetItem");
        const read = holdRead();
        trim("b", 5);
        await flush();
        songs[1]!.outSeconds = 180;
        expect(join()).toBe(true);
        await read();
        await allSaved();
        expect(failures()).toContain(
          "Could not join Song A, so it is still in two parts. The server has the second part of Song A differently from how it was shown here, and that would have been lost. Press J again to join.",
        );
        expect(failures().join()).not.toContain("nother window has");
        expectAgreement();
      } finally {
        vi.useRealTimers();
      }
    });

    it("is not refused for a trim of its own that nobody said was done", async () => {
      vi.useFakeTimers();
      try {
        await openParts();
        const read = holdRead();
        garble("trimSetItem");
        state().trimSetItem("part-2", { inSeconds: 60, outSeconds: 200 });
        await flush();
        refuse("trimSetItem", NOBODY_KNOWS);
        state().trimSetItem("part-2", { inSeconds: 60, outSeconds: 100 });
        await flush();
        expect([onScreen(), onServer()]).toEqual(["a[-60] a[60] b", "a[-60] a[60-200] b"]);
        // Asked for before the set has been read again.
        expect(join()).toBe(true);
        await read();
        await allSaved();
        expect(onScreen()).toBe("a b");
        expect(failures().join()).not.toContain("Could not join");
        expectAgreement();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("takes an effect along that was not there when it was joined first", async () => {
    await openRows(
      [
        { ...wholeRow("a"), id: "part-1", outSeconds: 60 },
        { ...wholeRow("a"), id: "part-2", inSeconds: 60 },
        wholeRow("b"),
      ],
      [clipOf({ setItemId: "part-2", startSeconds: 70 })],
    );
    effectsState().update(effectsState().effects[0]!.id, { startSeconds: 80 });
    await settled();
    state().removeSetItem("part-2");
    await settled();
    // The song is back, and its effect is not. So the join knows of none.
    refuse("createSetEffect");
    await undo();
    expect(clipsOnServer()).toEqual([]);
    expect(join()).toBe(true);
    await settled();
    await undo();
    // The move is undone, and that is what brings the effect back.
    await undo();
    expect(clipsInHalves()).toEqual(["a2@70+8"]);
    await redo();
    await redo();
    expect(onScreen()).toBe("a b");
    expect(clipsInHalves()).toEqual(["a@80+8"]);
    expect(failures().join()).not.toContain("nother window");
    expectAgreement();
    await undo();
    expect(onScreen()).toBe("a[-60] a[60] b");
    expect(clipsInHalves()).toEqual(["a2@80+8"]);
    expectAgreement();
  });

  it("looks at the part that an undo has made before it is taken off again", async () => {
    await openParts();
    join();
    await settled();
    // Another window is quick to put an effect on it.
    const answer = hold("updateSetEffect", REFUSED);
    state().undo();
    await flush();
    const part = songs.find((song) => song.trackId === "a" && song.inSeconds === 60)!;
    clips.push(clipOf({ setItemId: part.id, startSeconds: 100 }));
    vi.useFakeTimers();
    try {
      await answer();
      await allSaved();
      expect(clipsOnServer()).toContain("a@100");
      expect(clipsOnScreen()).toContain("a@100");
      expect(onScreen()).toBe("a[-60] a[60] b");
      expect(notes()).toEqual(["in on the vocal", "out on the drums", null]);
      expectAgreement();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says which effects added since are not heard, when it cannot be looked at", async () => {
    await openParts();
    vi.mocked(setApi.getSet).mockImplementationOnce(async () => {
      await flush();
      throw REFUSED;
    });
    join();
    effectsState().create(echo("part-1", 200));
    await settled();
    expect(onScreen()).toBe("a[-60] a[60] b");
    expect(failures()).toEqual([
      "Could not join Song A, so it is still in two parts. What another window may have done to Song A could not be read, so nothing was changed. The server said no. An effect you have changed since is outside the part that it is on, and is not heard. Press J again to join.",
    ]);
    // It is on the song, and heard again as soon as that is one.
    expect(join()).toBe(true);
    await settled();
    expect(clipsInHalves()).toContain("a@200+16");
    expectAgreement();
  });

  describe("while an effect on the second part is heard", () => {
    /** The effects of every plan that Play is given, at a minute and a half. */
    const heard = async (edit: () => void): Promise<string[]> => {
      const plans: string[] = [];
      let last = usePlayback.getState().plan;
      const stop = usePlayback.subscribe(({ plan }) => {
        if (plan === last) return;
        last = plan;
        const [now] = soundingAt(plan, 90);
        plans.push(now?.entry.effects.map((effect) => effect.id).join() ?? "nothing");
      });
      edit();
      await settled();
      stop();
      return plans;
    };
    const openHeard = () =>
      openRows(
        [
          { ...wholeRow("a"), id: "part-1", outSeconds: 60 },
          { ...wholeRow("a"), id: "part-2", inSeconds: 60 },
          wholeRow("b"),
        ],
        [clipOf({ id: "ringing", setItemId: "part-2", startSeconds: 80, durationSeconds: 20 })],
      );
    const always = (plans: string[]) => {
      expect(plans.length).toBeGreaterThan(0);
      expect(new Set(plans)).toEqual(new Set(["ringing"]));
    };

    it("is in every plan of a join, its undo and its redo", async () => {
      await openHeard();
      always(await heard(join));
      always(await heard(() => state().undo()));
      always(await heard(() => state().redo()));
    });

    it("is in every plan of a split, its undo and its redo", async () => {
      await openRows(
        [wholeRow("a"), wholeRow("b")],
        [clipOf({ id: "ringing", startSeconds: 80, durationSeconds: 20 })],
      );
      always(await heard(() => state().splitSetItem("item-a", 60)));
      always(await heard(() => state().undo()));
      always(await heard(() => state().redo()));
    });

    it("is in every plan of a join that is refused at the end", async () => {
      await openHeard();
      refuse("removeSetItem");
      always(await heard(join));
      expect(onScreen()).toBe("a[-60] a[60] b");
      expectAgreement();
    });

    it("stays selected", async () => {
      await openHeard();
      effectsState().selectEffect("ringing");
      const selected: string[] = [];
      const stop = useSetEffects.subscribe((now) => selected.push(now.selectedEffectIds.join()));
      join();
      await settled();
      await undo();
      await settled();
      stop();
      expect(selected.length).toBeGreaterThan(0);
      expect(new Set(selected)).toEqual(new Set(["ringing"]));
    });
  });
});

describe("an effect when more than one thing goes wrong at once", () => {
  /** Moves an effect to a song, and has that done without anybody saying so. It is shown where it was. */
  const moveUnseen = async (effectId: string, setItemId: string) => {
    garble("updateSetEffect");
    effectsState().update(effectId, { setItemId });
    await flush();
    expect(clips.find((clip) => clip.id === effectId)!.setItemId).toBe(setItemId);
    expect(effectsState().effects.find(({ id }) => id === effectId)!.setItemId).not.toBe(setItemId);
  };

  describe("that may be on a song unseen", () => {
    it("is brought off it before that is taken out", async () => {
      const clip = clipOf();
      await openSet(["a", "b", "c"], [clip]);
      const read = holdRead();
      await moveUnseen(clip.id, "item-b");
      state().removeSetItem("item-b");
      await flush();
      await read();
      await settled();
      expect(onScreen()).toBe("a c");
      expect(clipsOnServer()).toEqual(["a@10"]);
      expectAgreement();
      expect(state().saveState).toBe("saved");
    });

    it("is brought off it before an undo takes that out", async () => {
      const clip = clipOf();
      await openSet(["a", "b"], [clip]);
      state().addTrackToSet("c", 2);
      await settled();
      const read = holdRead();
      await moveUnseen(clip.id, itemOf("c").id);
      state().undo();
      await flush();
      await read();
      await settled();
      expect(onScreen()).toBe("a b");
      expect(clipsOnServer()).toEqual(["a@10"]);
      expectAgreement();
    });

    it("keeps that song in the set when it cannot be brought off", async () => {
      const clip = clipOf();
      await openSet(["a", "b", "c"], [clip]);
      const read = holdRead();
      await moveUnseen(clip.id, "item-b");
      refuse("updateSetEffect", NOBODY_KNOWS);
      state().removeSetItem("item-b");
      await flush();
      expect(arrived.filter((request) => request.startsWith("removeSetItem"))).toEqual([]);
      expect(onScreen()).toBe("a b c");
      expect(failures()).toEqual([
        "Could not move the echo on Song B. Bad gateway.",
        "An effect may be on Song B that is not shown there, so it was not removed: the effect would have been lost for good. Try again in a moment.",
      ]);
      await read();
      await settled();
      // It was there, as it turns out, and has been put back since.
      expect(clipsOnServer()).toEqual(["a@10"]);
      expectAgreement();
      state().removeSetItem("item-b");
      await settled();
      expect(onScreen()).toBe("a c");
      expect(clipsOnServer()).toEqual(["a@10"]);
      expectAgreement();
    });

    it("is there once when it had left the song before that was taken out and put back", async () => {
      const clip = clipOf({ setItemId: "item-b" });
      await openSet(["a", "b"], [clip]);
      const read = holdRead();
      const move = hold("updateSetEffect");
      held.push({ ...held.pop()!, instead: NOBODY_KNOWS });
      effectsState().update(clip.id, { setItemId: "item-a" });
      await flush();
      state().removeSetItem("item-b");
      await flush();
      // Given up on with its song out of the set, so it is on that as far as is known.
      await move();
      expect(clipsOnServer()).toEqual(["a@10"]);
      state().undo();
      await flush();
      await read();
      await settled();
      expect(onScreen()).toBe("a b");
      expect(clipsOnServer()).toEqual(["b@10"]);
      expectAgreement();
    });

    it("is not waited for when it is itself waiting for a song", async () => {
      const clip = clipOf();
      await openSet(["a", "b"], [clip]);
      const read = holdRead();
      await moveUnseen(clip.id, "item-b");
      // On its way to a song that is only added when the other has been taken out.
      state().removeSetItem("item-b");
      state().addTrackToSet("c", 1);
      effectsState().update(clip.id, { setItemId: itemOf("c").id });
      await flush();
      await read();
      await settled();
      expect(onScreen()).toBe("a c");
      expect(clipsOnServer()).toEqual(["c@10"]);
      expectAgreement();
    });
  });

  it("does not go to a song that was never added when an undo is refused after that", async () => {
    const [one, two] = [clipOf(), clipOf({ setItemId: "item-b" })];
    await openSet(["a", "b"], [one, two]);
    const add = hold("addSetItem", REFUSED);
    state().addTrackToSet("c", 2);
    const added = itemOf("c").id;
    effectsState().update(one.id, { setItemId: added });
    effectsState().updateAll([
      { effectId: one.id, patch: { startSeconds: 20 } },
      { effectId: two.id, patch: { startSeconds: 20 } },
    ]);
    await flush();
    const answer = hold("updateSetEffect", REFUSED);
    state().undo();
    await flush();
    // Anything new leaves nothing to redo, so the undo is on neither stack now.
    trim("b", 4);
    await add();
    await answer();
    await settled();
    expect(onScreen()).toBe("a b[4]");
    expect(clipsOnServer()).toEqual(["a@10", "b@20"]);
    expectAgreement();
    await undo();
    await undo();
    expect(clipsOnServer()).toEqual(["a@10", "b@10"]);
    expectAgreement();
  });

  it("goes back to its own song when a move on from one that was never added is being undone", async () => {
    const clip = clipOf();
    await openSet(["a", "b"], [clip]);
    const add = hold("addSetItem", REFUSED);
    state().addTrackToSet("c", 2);
    effectsState().update(clip.id, { setItemId: itemOf("c").id });
    effectsState().selectEffect(null);
    trim("b", 4);
    effectsState().update(clip.id, { setItemId: "item-b" });
    await flush();
    state().undo();
    trim("a", 4);
    await flush();
    await add();
    await settled();
    expect(onScreen()).toBe("a[4] b[4]");
    expect(clipsOnServer()).toEqual(["a@10"]);
    expectAgreement();
  });

  describe("on the second half of a split that is still being saved", () => {
    const openWhole = () =>
      openSet(["a"], [clipOf({ startSeconds: 10 }), clipOf({ startSeconds: 80 })]);

    it("is shown on it still when a change made to it meanwhile is refused", async () => {
      await openWhole();
      const second = effectsState().effects[1]!.id;
      const cut = hold("trimSetItem");
      refuse("updateSetEffect");
      state().splitSetItem("item-a", 60);
      effectsState().update(second, { startSeconds: 90 });
      await flush();
      expect(clipsInHalves()).toEqual(["a1@10+8", "a2@80+8"]);
      // So what is done to it next starts from there, and goes back to there.
      refuse("deleteSetEffect");
      effectsState().remove(second);
      await cut();
      await settled();
      expect(clipsInHalves()).toEqual(["a1@10+8", "a2@80+8"]);
      expectAgreement();
      await undo();
      expect(clipsInHalves()).toEqual(["a@10+8", "a@80+8"]);
      expectAgreement();
    });

    it("is not made again when it was found to be gone before that is sent", async () => {
      await openWhole();
      const second = effectsState().effects[1]!.id;
      const cut = hold("trimSetItem");
      state().splitSetItem("item-a", 60);
      // In another window.
      clips = clips.filter(({ id }) => id !== second);
      effectsState().update(second, { startSeconds: 90 });
      await flush();
      await cut();
      await settled();
      expect(arrived.filter((request) => request.startsWith("createSetEffect"))).toEqual([]);
      expect(clipsInHalves()).toEqual(["a1@10+8"]);
      expectAgreement();
    });

    it("is on the song again when the split is refused, and then its own removal", async () => {
      await openWhole();
      const second = effectsState().effects[1]!.id;
      const cut = hold("trimSetItem", REFUSED);
      state().splitSetItem("item-a", 60);
      effectsState().update(second, { startSeconds: 90 });
      await flush();
      const removal = hold("deleteSetEffect", REFUSED);
      effectsState().remove(second);
      await flush();
      await cut();
      await removal();
      await settled();
      expect(onScreen()).toBe("a");
      expect(clipsInHalves()).toEqual(["a@10+8", "a@80+8"]);
      expectAgreement();
    });

    it("keeps that half when the song comes back, and it is refused its way back to it", async () => {
      await openSet(["a", "b"], [clipOf({ startSeconds: 80 })]);
      const cut = hold("trimSetItem", REFUSED);
      state().splitSetItem("item-a", 60);
      effectsState().update(effectsState().effects[0]!.id, { startSeconds: 90 });
      await flush();
      const removal = hold("removeSetItem", REFUSED);
      state().removeSetItem("item-a");
      await flush();
      await cut();
      refuse("updateSetEffect");
      await removal();
      await settled();
      expect(clipsOnServer()).toEqual(["a@90"]);
      expectAgreement();
    });

    it("can be made with Undo when the server would not, and the half stays after all", async () => {
      await openSet(["a"], [clipOf({ startSeconds: 55 })]);
      const cut = hold("trimSetItem");
      const second = state().splitSetItem("item-a", 60)!;
      refuse("removeSetItem");
      refuse("createSetEffect");
      state().removeSetItem(second);
      await cut();
      await settled();
      expect(onScreen()).toBe("a[-60] a[60]");
      expect(clipsOnServer()).toEqual(["a@55"]);
      expectAgreement();
      expect(failures().at(-1)).toBe(
        "Could not put the echo on Song A back as it was. The server said no. Undo will try it again.",
      );
      expect(labels()).toEqual(["Split Song A", "Remove Echo from Song A"]);
      await undo();
      expect(clipsInHalves()).toEqual(["a1@55+5", "a2@60+3"]);
      expectAgreement();
      await undo();
      expect(clipsInHalves()).toEqual(["a@55+8"]);
      expectAgreement();
    });
  });

  it("goes back on its song when that was taken out and put back, and a move of it is refused", async () => {
    const clip = clipOf({ setItemId: "item-b" });
    await openSet(["a", "b"], [clip]);
    // Its row goes with the song before the move of it gets there.
    const move = delay("updateSetEffect");
    effectsState().update(clip.id, { setItemId: "item-a", startSeconds: 30 });
    state().removeSetItem("item-b");
    await flush();
    state().undo();
    await flush();
    refuse("createSetEffect");
    await move();
    await settled();
    expect(onScreen()).toBe("a b");
    expect(clipsOnScreen()).toEqual(["b@10"]);
    expectAgreement();
    expect(failures()).toEqual(["Could not move the echo on Song A. The server said no."]);
  });

  it("goes back on its song when that was taken out and put back, and the move of it never gets there", async () => {
    const clip = clipOf({ setItemId: "item-b" });
    await openSet(["a", "b"], [clip]);
    const move = hold("updateSetEffect", REFUSED);
    effectsState().update(clip.id, { setItemId: "item-a", startSeconds: 30 });
    state().removeSetItem("item-b");
    await flush();
    state().undo();
    await flush();
    await move();
    await settled();
    expect(onScreen()).toBe("a b");
    expect(clipsOnScreen()).toEqual(["b@10"]);
    expectAgreement();
    expect(failures()).toEqual(["Could not move the echo on Song A. The server said no."]);
  });

  it("is put back once the song it is on has been taken out, when it is refused its way off that", async () => {
    const [one, two] = [clipOf(), clipOf({ setItemId: "item-b" })];
    await openSet(["a", "b", "c"], [one, two]);
    pass("updateSetEffect");
    refuse("updateSetEffect");
    const back = hold("updateSetEffect", REFUSED);
    effectsState().updateAll([
      { effectId: one.id, patch: { setItemId: "item-c" } },
      { effectId: two.id, patch: { setItemId: "item-c" } },
    ]);
    await flush();
    expect(clipsOnServer()).toEqual(["b@10", "c@10"]);
    const removal = hold("removeSetItem");
    state().removeSetItem("item-c");
    await flush();
    await back();
    await removal();
    await settled();
    expect(onScreen()).toBe("a b");
    expect(clipsOnScreen()).toEqual(["a@10", "b@10"]);
    expectAgreement();
  });

  it("has a step on the song that was put back meanwhile, when it is not made on that again", async () => {
    const [one, two] = [clipOf(), clipOf({ setItemId: "item-b" })];
    await openSet(["a", "b"], [one, two]);
    const cut = hold("deleteSetEffect", REFUSED);
    effectsState().removeAll([one.id, two.id]);
    state().removeSetItem("item-b");
    await flush();
    const add = hold("addSetItem");
    state().undo();
    await flush();
    refuse("createSetEffect");
    // Taken back while the song is on its way, and refused when it is there.
    await cut();
    await add();
    await settled();
    expect(onScreen()).toBe("a b");
    expect(clipsOnScreen()).toEqual(["a@10"]);
    expectAgreement();
    expect(failures().at(-1)).toBe(
      "Could not put the echo on Song B back as it was. The server said no. Undo will try it again.",
    );
    expect(labels()).toEqual(["Remove Echo from Song B"]);
    await undo();
    expect(clipsOnScreen()).toEqual(["a@10", "b@10"]);
    expectAgreement();
  });

  it("goes back to before the first of them, past a move that has been undone", async () => {
    const [one, two] = [clipOf(), clipOf({ setItemId: "item-b" })];
    await openSet(["a", "b"], [one, two]);
    pass("updateSetEffect");
    const group = hold("updateSetEffect", REFUSED);
    effectsState().updateAll([
      { effectId: one.id, patch: { startSeconds: 20 } },
      { effectId: two.id, patch: { startSeconds: 20 } },
    ]);
    await flush();
    const move = hold("updateSetEffect", REFUSED);
    trim("b", 4);
    effectsState().update(one.id, { startSeconds: 30 });
    await flush();
    state().undo();
    await flush();
    effectsState().remove(one.id);
    refuse("deleteSetEffect");
    await group();
    await move();
    await settled();
    expect(clipsOnScreen()).toEqual(["a@10", "b@10"]);
    expectAgreement();
  });

  it("goes back to before the first of them, when one was undone and it has been moved again", async () => {
    const [one, two] = [clipOf(), clipOf({ setItemId: "item-b" })];
    await openSet(["a", "b"], [one, two]);
    pass("updateSetEffect");
    const group = hold("updateSetEffect", REFUSED);
    effectsState().updateAll([
      { effectId: one.id, patch: { startSeconds: 20 } },
      { effectId: two.id, patch: { startSeconds: 20 } },
    ]);
    await flush();
    const move = hold("updateSetEffect", REFUSED);
    trim("b", 4);
    effectsState().update(one.id, { startSeconds: 30 });
    await flush();
    state().undo();
    await flush();
    trim("a", 4);
    effectsState().update(one.id, { startSeconds: 40 });
    await group();
    refuse("updateSetEffect");
    await move();
    await settled();
    expect(clipsOnScreen()).toEqual(["a@10", "b@10"]);
    expectAgreement();
  });

  it("has a step for where it was left, apart from an edit made to it just before", async () => {
    const [one, two] = [clipOf(), clipOf({ setItemId: "item-b" })];
    await openSet(["a", "b"], [one, two]);
    effectsState().update(one.id, { startSeconds: 15 });
    await settled();
    pass("updateSetEffect");
    refuse("updateSetEffect");
    refuse("updateSetEffect");
    effectsState().updateAll([
      { effectId: one.id, patch: { startSeconds: 20 } },
      { effectId: two.id, patch: { startSeconds: 20 } },
    ]);
    await settled();
    expect(clipsOnScreen()).toEqual(["a@20", "b@10"]);
    expect(labels()).toEqual(["Move Echo on Song A", "Move Echo on Song A"]);
    await undo();
    expect(clipsOnScreen()).toEqual(["a@15", "b@10"]);
    expectAgreement();
  });

  it("has its step under the one that has taken the song out since", async () => {
    const [one, two] = [clipOf(), clipOf({ setItemId: "item-b" })];
    await openSet(["a", "b", "c"], [one, two]);
    pass("updateSetEffect");
    refuse("updateSetEffect");
    const back = hold("updateSetEffect", REFUSED);
    effectsState().updateAll([
      { effectId: one.id, patch: { setItemId: "item-c" } },
      { effectId: two.id, patch: { setItemId: "item-c" } },
    ]);
    await flush();
    state().removeSetItem("item-a");
    await flush();
    refuse("deleteSetEffect");
    await back();
    await settled();
    expect(clipsOnScreen()).toEqual(["b@10", "c@10"]);
    expect(labels()).toEqual(["Move Echo to Song C", "Remove Song A from the set"]);
    // That is not what is undone next.
    expect(failures().at(-1)).toBe(
      "Could not put the echo on Song A back as it was. The server said no.",
    );
    expectAgreement();

    await undo();
    expect([onScreen(), clipsOnScreen()]).toEqual(["a b c", ["b@10", "c@10"]]);
    await undo();
    expect(clipsOnScreen()).toEqual(["a@10", "b@10"]);
    expect(labels()).toEqual([]);
    expectAgreement();
    await redo();
    await redo();
    expect([onScreen(), clipsOnScreen()]).toEqual(["b c", ["b@10", "c@10"]]);
    expectAgreement();
  });

  it("keeps the step of a held key when only the end of it is refused", async () => {
    const one = clipOf();
    await openSet(["a"], [one]);
    const answer = hold("updateSetEffect");
    const nudge = (startSeconds: number) => effectsState().update(one.id, { startSeconds });
    nudge(15);
    await flush();
    // Back to where it was, and on.
    nudge(10);
    nudge(90);
    expect(labels()).toEqual(["Move Echo on Song A"]);
    refuse("updateSetEffect");
    await answer();
    await settled();
    expect(clipsOnScreen()).toEqual(["a@15"]);
    expect(labels()).toEqual(["Move Echo on Song A"]);
    await undo();
    expect(clipsOnScreen()).toEqual(["a@10"]);
    expectAgreement();
  });

  it.each([1, 2, 3, 50])("is not asked for without end, when it is refused %i times", async (times) => {
    const [one, two] = [clipOf(), clipOf({ setItemId: "item-b" })];
    await openSet(["a", "b", "c"], [one, two]);
    pass("updateSetEffect");
    refuse("updateSetEffect");
    const back = hold("updateSetEffect", REFUSED);
    effectsState().updateAll([
      { effectId: one.id, patch: { setItemId: "item-c" } },
      { effectId: two.id, patch: { setItemId: "item-c" } },
    ]);
    await flush();
    state().removeSetItem("item-a");
    await flush();
    for (let time = 0; time < times; time += 1) refuse("deleteSetEffect");
    arrived = [];
    await back();
    await settled();
    expect(arrived.filter((request) => request.startsWith("deleteSetEffect")).length).toBeLessThan(4);
    expectAgreement();
    expect(state().saveState).toBe("saved");
  });

  it("is where the server moved it, when its song was taken out and put back before that", async () => {
    const [one, two] = [clipOf(), clipOf({ setItemId: "item-b" })];
    await openSet(["a", "b", "c"], [one, two]);
    const move = hold("updateSetEffect");
    refuse("updateSetEffect");
    effectsState().updateAll([
      { effectId: one.id, patch: { setItemId: "item-c" } },
      { effectId: two.id, patch: { setItemId: "item-c" } },
    ]);
    await flush();
    state().removeSetItem("item-a");
    await flush();
    state().undo();
    await flush();
    await move();
    await settled();
    expect(clipsOnScreen()).toEqual(["a@10", "b@10"]);
    expectAgreement();
  });

  it("is looked for as it was first asked for, when it was changed and nobody answered", async () => {
    await openSet(["a"]);
    const read = holdRead();
    const make = hold("createSetEffect");
    held.push({ ...held.pop()!, instead: NOBODY_KNOWS });
    const id = effectsState().create(echo("item-a", 10))!;
    await flush();
    effectsState().update(id, { startSeconds: 30 });
    await make();
    refuse("listSetEffects", NOBODY_KNOWS);
    effectsState().remove(id);
    await read();
    await settled();
    expect(clipsOnServer()).toEqual(clipsOnScreen());
    expectAgreement();
  });

  it("is there once when the server keeps it, and the song that was being put back too", async () => {
    await openSet(["a", "b"], [clipOf()]);
    const removal = hold("removeSetItem", REFUSED);
    const erase = hold("deleteSetEffect", REFUSED);
    effectsState().remove(effectsState().effects[0]!.id);
    await flush();
    state().removeSetItem("item-a");
    await flush();
    state().undo();
    await flush();
    // Whether it has gone with its song is not known yet.
    await erase();
    await removal();
    await settled();
    expect(onScreen()).toBe("a b");
    expect(clipsOnScreen()).toEqual(["a@10"]);
    expectAgreement();
  });

  it("is on the song that was being put back when it would not go from there", async () => {
    await openSet(["a", "b"], [clipOf(), clipOf({ setItemId: "item-b" })]);
    const [one, two] = effectsState().effects.map(({ id }) => id) as [string, string];
    const removal = hold("removeSetItem");
    refuse("deleteSetEffect");
    const erase = hold("deleteSetEffect", REFUSED);
    effectsState().removeAll([two, one]);
    await flush();
    state().removeSetItem("item-a");
    await flush();
    state().undo();
    await flush();
    await erase();
    await removal();
    await settled();
    expect(clipsOnScreen()).toEqual(["a@10", "b@10"]);
    expectAgreement();
  });

  it.each<[string, number, string, string[]]>([
    // Asked for once more when it is known where it is.
    ["once", 1, "b@10", []],
    ["for good", 5, "a@10", ["Move Echo to Song A"]],
  ])("is not taken for gone with its song, when it may have left that before, and is refused %s", async (_what, times, there, left) => {
    const clip = clipOf({ setItemId: "item-b" });
    await openSet(["a", "b"], [clip]);
    const read = holdRead();
    const move = hold("updateSetEffect");
    held.push({ ...held.pop()!, instead: NOBODY_KNOWS });
    effectsState().update(clip.id, { setItemId: "item-a" });
    await flush();
    state().removeSetItem("item-b");
    await flush();
    await move();
    // It is on the first song by now. Asked for on the second again, and refused.
    for (let time = 0; time < times; time += 1) refuse("updateSetEffect");
    state().undo();
    await flush();
    await read();
    await settled();
    expect(onScreen()).toBe("a b");
    expect(clipsOnServer()).toEqual([there]);
    expect(labels()).toEqual(left);
    expectAgreement();
    held = [];
    while (state().past.length > 0) await undo();
    expect(clipsOnServer()).toEqual(["b@10"]);
    expectAgreement();
  });

  it("can all be undone when a move back to where they had been is refused", async () => {
    const [one, two] = [clipOf(), clipOf({ setItemId: "item-b" })];
    await openSet(["a", "b"], [one, two]);
    const moveTo = (startSeconds: number) =>
      effectsState().updateAll(
        [one, two].map(({ id }) => ({ effectId: id, patch: { startSeconds } })),
      );
    moveTo(20);
    await settled();
    // One step with the first, which comes to nothing.
    refuse("updateSetEffect");
    moveTo(10);
    await settled();
    expect(clipsOnScreen()).toEqual(["a@20", "b@20"]);
    expect(labels()).toEqual(["Move 2 effects"]);
    expectAgreement();
    await undo();
    expect(clipsOnScreen()).toEqual(["a@10", "b@10"]);
    expectAgreement();
  });

  it("has a step when an undo of it is refused once its song is back", async () => {
    const clip = clipOf();
    await openSet(["a", "b"], [clip]);
    effectsState().update(clip.id, { startSeconds: 20 });
    await settled();
    const back = hold("updateSetEffect", REFUSED);
    const removal = hold("removeSetItem", REFUSED);
    state().undo();
    await flush();
    state().removeSetItem("item-a");
    await flush();
    await back();
    refuse("updateSetEffect");
    await removal();
    await settled();
    expect(clipsOnScreen()).toEqual(["a@20"]);
    expectAgreement();
    expect(failures().at(-1)).toBe(
      "Could not put the echo on Song A back as it was. The server said no. Undo will try it again.",
    );
    await undo();
    expect(clipsOnScreen()).toEqual(["a@10"]);
    expectAgreement();
  });

  it("does not come back unsaved later, when nobody said whether it was made on its song again", async () => {
    const clip = clipOf({ setItemId: "item-b" });
    await openSet(["a", "b"], [clip]);
    const read = holdRead();
    refuse("updateSetEffect", NOBODY_KNOWS);
    effectsState().update(clip.id, { startSeconds: 20 });
    await flush();
    state().removeSetItem("item-b");
    await flush();
    for (let tries = 0; tries < 3; tries += 1) refuse("updateSetEffect", NOBODY_KNOWS);
    state().undo();
    await flush();
    await read();
    await settled();
    held = [];
    expectAgreement();
    state().removeSetItem("item-a");
    await settled();
    await undo();
    expect(onScreen()).toBe("a b");
    expectAgreement();
  });

  it("has a step back of its own when it could not be put back, so no undo takes it out with a song", async () => {
    const [one, two] = [clipOf(), clipOf({ setItemId: "item-b" })];
    await openSet(["a", "b", "c"], [one, two]);
    const half = state().splitSetItem("item-c", 60)!;
    await settled();
    const onto = idNow(half);
    // The first goes there, the second is refused, and the first is not put back.
    pass("updateSetEffect");
    refuse("updateSetEffect");
    refuse("updateSetEffect");
    effectsState().updateAll([
      { effectId: one.id, patch: { setItemId: onto, startSeconds: 70 } },
      { effectId: two.id, patch: { setItemId: onto, startSeconds: 80 } },
    ]);
    await settled();
    expect(clipsOnScreen()).toEqual(["b@10", "c@70"]);
    expect(labels()).toEqual(["Split Song C", "Move Echo to Song C"]);
    expect(failures().at(-1)).toBe(
      "Could not put the echo on Song A back as it was. The server said no. Undo will try it again.",
    );
    expectAgreement();

    await undo();
    expect(clipsOnScreen()).toEqual(["a@10", "b@10"]);
    await undo();
    expect(onScreen()).toBe("a b c");
    expect(clipsOnScreen()).toEqual(["a@10", "b@10"]);
    expectAgreement();
    await redo();
    await redo();
    expect(onScreen()).toBe("a b c[-60] c[60]");
    expect(clipsOnScreen()).toEqual(["b@10", "c@70"]);
    expectAgreement();
  });
});

describe("a song that nobody said was added", () => {
  it.each<[string, () => void]>([
    ["undone", () => state().undo()],
    ["taken out", () => state().removeSetItem(itemOf("c").id)],
  ])("is not shown again when it is %s, and nobody answers for that either", async (_how, end) => {
    await openSet(["a", "b"]);
    const add = hold("addSetItem");
    held.push({ ...held.pop()!, instead: NOBODY_KNOWS });
    const read = holdRead();
    state().addTrackToSet("c", 2);
    await flush();
    end();
    // Something done since, so that there is nothing left to redo.
    trim("a", 4);
    garble("removeSetItem");
    await add();
    await flush();
    expect(onScreen()).toBe("a[4] b");
    expect(failures()).toEqual(["Could not add Song C to the set. Bad gateway."]);
    await read();
    await settled();
    expectAgreement();
    await undo();
    expect(onScreen()).toBe("a b");
    expect(labels()).toEqual([]);
    expectAgreement();
  });
});

/**
 * Between an edit that was done without anybody saying so and the set being read
 * again, the page does not know what the server has. A DJ does not wait for that.
 */
describe("an edit made before the set has been read again", () => {
  const DROPPED = new TypeError("Failed to fetch");
  const lost: [string, Error][] = [
    ["a gateway's error", NOBODY_KNOWS],
    ["a dropped connection", DROPPED],
  ];
  /** Puts a song after another, both by the track they are of. */
  const moveAfter = (trackId: string, after: string) => {
    const order = state().set.items.map((item) => item.trackId);
    const from = order.indexOf(trackId);
    state().reorderSet(from, order.toSpliced(from, 1).indexOf(after) + 1);
  };

  describe.each(lost)("after %s", (_what, instead) => {
    it.each<[string, () => void]>([
      ["when it is made after that is said", () => {}],
      ["when it was waiting for the first", () => moveAfter("e", "b")],
    ])("puts a moved song after the one it was put after: %s", async (_when, meanwhile) => {
      await openSet(["a", "b", "c", "d", "e"]);
      const [read, answer] = [holdRead(), hold("removeSetItem")];
      held.push({ ...held.pop()!, instead });
      state().removeSetItem("item-a");
      await flush();
      meanwhile();
      await answer();
      expect(failures()).toHaveLength(1);
      if (!arrived.some((request) => request.startsWith("reorderSetItem"))) moveAfter("e", "b");
      await flush();
      await read();
      await settled();

      expect(onServer()).toBe("b e c d");
      expectAgreement();
      expect(state().saveState).toBe("saved");
    });

    it("puts an added song after the one it was dropped on", async () => {
      await openSet(["a", "b", "c"]);
      const read = holdRead();
      garble("removeSetItem", instead);
      state().removeSetItem("item-a");
      await flush();
      expect(onScreen()).toBe("a b c");
      state().addTrackToSet("d", 2);
      await flush();
      await read();
      await settled();

      expect(onServer()).toBe("b d c");
      expectAgreement();
    });

    it("puts a song in its place when one was added that is not on screen", async () => {
      await openSet(["a", "b", "c"]);
      const read = holdRead();
      garble("addSetItem", instead);
      state().addTrackToSet("d", 1);
      await flush();
      expect(onScreen()).toBe("a b c");
      moveAfter("b", "c");
      await flush();
      await read();
      await settled();

      expect(onServer()).toBe("a d c b");
      expectAgreement();
    });

    it("puts a song in its place when another was moved without that being known", async () => {
      await openSet(["a", "b", "c", "d"]);
      const read = holdRead();
      garble("reorderSetItem", instead);
      moveAfter("a", "d");
      await flush();
      expect(onScreen()).toBe("a b c d");
      moveAfter("d", "b");
      await flush();
      await read();
      await settled();

      expect(onServer()).toBe("b d c a");
      expectAgreement();
    });

    it("is not refused when the song it takes out has gone already", async () => {
      await openSet(["a", "b", "c"], [clipOf()]);
      const read = holdRead();
      garble("removeSetItem", instead);
      state().removeSetItem("item-a");
      await flush();
      expect(onScreen()).toBe("a b c");
      state().removeSetItem("item-a");
      await flush();
      await read();
      await settled();

      expect(onServer()).toBe("b c");
      expectAgreement();
      expect(failures()).toHaveLength(1);
      expect(labels()).toEqual(["Remove Song A from the set"]);
      await undo();
      expect(onServer()).toBe("a b c");
      expect(clipsOnServer()).toEqual(["a@10"]);
      expectAgreement();
    });

    it("puts a removed song back once, however often that is asked for", async () => {
      await openSet(["a", "b", "c"], [clipOf({ setItemId: "item-b" })]);
      state().removeSetItem("item-b");
      await settled();
      const read = holdRead();
      garble("addSetItem", instead);
      await undo();
      expect(onScreen()).toBe("a c");
      expect(failures()).toHaveLength(1);
      expect(labels()).toEqual(["Remove Song B from the set"]);
      await undo();
      await read();
      await settled();

      expect(onServer()).toBe("a b c");
      // The row it was given the first time, and not another in place of that.
      expect(arrived.filter((request) => /^(add|remove)SetItem/.test(request))).toEqual([
        "removeSetItem item-b",
        "addSetItem b",
      ]);
      expect(clipsOnServer()).toEqual(["b@10"]);
      expectAgreement();
      expect(state().saveState).toBe("saved");
      expect(failures()).toHaveLength(1);
      await redo();
      expect(onServer()).toBe("a c");
      expectAgreement();
      await undo();
      expect(onServer()).toBe("a b c");
      expectAgreement();
    });

    it("puts a removed song back where it belongs, though others have been moved", async () => {
      await openSet(["a", "b", "c", "d"]);
      state().removeSetItem("item-b");
      await settled();
      const read = holdRead();
      garble("addSetItem", instead);
      await undo();
      moveAfter("a", "d");
      await settled();
      await undo();
      await undo();
      await read();
      await settled();

      expect(onServer()).toBe("a b c d");
      expectAgreement();
    });

    it("adds a song once when it is added again", async () => {
      await openSet(["a", "b"]);
      const read = holdRead();
      garble("addSetItem", instead);
      state().addTrackToSet("c");
      await flush();
      expect(onScreen()).toBe("a b");
      // Somewhere else this time.
      state().addTrackToSet("c", 0);
      await flush();
      await read();
      await settled();

      expect(onServer()).toBe("c a b");
      expectAgreement();
      expect(labels()).toEqual(["Add Song C to the set"]);
      await undo();
      expect(onServer()).toBe("a b");
      expectAgreement();
    });

    it.each([60, 100])("splits a song in two, and not in three: at %i", async (at) => {
      await openSet(["a", "b"], [clipOf({ startSeconds: 110 })]);
      const read = holdRead();
      garble("addSetItem", instead);
      state().splitSetItem("item-a", 60);
      await flush();
      await settled();
      expect(onScreen()).toBe("a b");
      state().splitSetItem("item-a", at);
      await flush();
      await read();
      await settled();
      await settled();

      expect(onServer()).toBe(`a[-${at}] a[${at}] b`);
      expect(clips.map((clip) => clip.setItemId)).toEqual([songs[1]!.id]);
      expectAgreement();
      expect(state().saveState).toBe("saved");
      expect(labels()).toEqual(["Split Song A"]);
      await undo();
      expect(onServer()).toBe("a b");
      expectAgreement();
    });

    it.each<[string, () => void, string]>([
      ["the first half", () => moveAfter("a", "c"), "b c a"],
      ["another to where it is", () => moveAfter("c", "a"), "a c b"],
      ["it out of the set", () => state().removeSetItem("item-a"), "b c"],
    ])("leaves no second half behind when it takes %s", async (_what, edit, after) => {
      for (const isWaiting of [false, true]) {
        await openSet(["a", "b", "c"]);
        const [read, answer] = [holdRead(), hold("addSetItem")];
        held.push({ ...held.pop()!, instead });
        state().splitSetItem("item-a", 60);
        await flush();
        if (!isWaiting) {
          await answer();
          await settled();
        }
        edit();
        await answer();
        await flush();
        await read();
        await settled();
        await settled();

        expect(onServer()).toBe(after);
        expectAgreement();
        expect(state().saveState).toBe("saved");
        useWorkspace.setState({ source: "demo", setId: null, graphId: null });
        slowReads = [];
      }
    });

    it("does not leave a second half behind in a set that is left for another", async () => {
      await openSet(["a", "b"]);
      const read = holdRead();
      garble("addSetItem", instead);
      state().splitSetItem("item-a", 60);
      await flush();
      expect(onServer()).toBe("a a[60] b");
      const left = state().switchSet("s2");
      await flush();
      await read();
      expect(await left).toBe(true);
      await settled();

      expect(state().set.name).toBe("Saturday");
      expect(onServer()).toBe("a b");
      expect(state().saveState).toBe("saved");
    });
  });

  describe("of a song that is asked for more than once", () => {
    const add = async () => {
      state().addTrackToSet("c", 1);
      await flush();
    };
    const hasEachOnce = () => {
      const ids = state().set.items.map(({ id }) => id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toEqual(songs.map(({ id }) => id));
    };

    it.each([
      ["was done", garble],
      ["was not done", refuse],
    ])("adds it as often as that is, when the first %s", async (_what, arrange) => {
      await openSet(["a"]);
      const read = holdRead();
      arrange("addSetItem", NOBODY_KNOWS);
      await add();
      expect(onScreen()).toBe("a");
      await add();
      await add();
      await read();
      await settled();
      expect(onServer()).toBe("a c c");
      hasEachOnce();
      expect(state().saveState).toBe("saved");
    });

    it("does not take one that was there before for it", async () => {
      await openSet(["a", "c"]);
      const read = holdRead();
      refuse("addSetItem", NOBODY_KNOWS);
      await add();
      await add();
      await read();
      await settled();
      expect(onServer()).toBe("a c c");
      hasEachOnce();
    });

    it("does not take one for it that was seen when the set was opened again", async () => {
      await openSet(["a", "b"]);
      garble("addSetItem");
      const read = holdRead();
      await add();
      // This has the server asked for its order, and the song is found in that.
      state().reorderSet(1, 0);
      const left = state().switchSet("s2");
      await flush();
      await read();
      expect(await left).toBe(true);
      expect(await state().switchSet("s1")).toBe(true);
      expect(onScreen()).toBe("b a c");
      await add();
      await settled();
      expect(onServer()).toBe("b c a c");
      hasEachOnce();
    });

    it("shows it when it is there after all, and only the second time did that", async () => {
      await openSet(["a"]);
      const read = holdRead();
      refuse("addSetItem", NOBODY_KNOWS);
      await add();
      garble("addSetItem");
      await add();
      expect(onScreen()).toBe("a");
      await read();
      await settled();
      expect(onServer()).toBe("a c");
      hasEachOnce();
    });
  });

  /** Has the set read again, by a move that is done without anybody saying so. */
  const readOnceMore = async () => {
    garble("reorderSetItem");
    moveAfter("d", "b");
    await settled();
    await settled();
    expect(state().saveState).toBe("saved");
  };

  it("takes a second half off that is only made when the set has been read", async () => {
    await openSet(["a", "b", "c", "d"]);
    refuse("addSetItem", NOBODY_KNOWS);
    state().splitSetItem("item-a", 60);
    await settled();
    await settled();
    expect(state().saveState).toBe("saved");
    songs.splice(1, 0, { id: "late", trackId: "a", notes: null, inSeconds: 60, outSeconds: null });
    await readOnceMore();
    await settled();
    expect(songs.map(({ id }) => id).sort()).toEqual(["item-a", "item-b", "item-c", "item-d"]);
    expectAgreement();
  });

  it("leaves a whole song alone that is there only after the set has been read", async () => {
    await openSet(["a", "b", "c", "d"]);
    state().removeSetItem("item-a");
    await settled();
    refuse("addSetItem", NOBODY_KNOWS);
    await undo();
    await settled();
    expect(state().saveState).toBe("saved");
    songs.unshift({ id: "theirs", trackId: "a", notes: null, inSeconds: null, outSeconds: null });
    await readOnceMore();
    await settled();
    expect(songs.map(({ id }) => id).sort()).toEqual(["item-b", "item-c", "item-d", "theirs"]);
    expectAgreement();
  });

  it("leaves another window's half alone that gets to where a lost one was to be", async () => {
    await openSet(["a", "b"]);
    const read = holdRead();
    refuse("addSetItem", NOBODY_KNOWS);
    state().splitSetItem("item-a", 60);
    songs.push({ id: "theirs", trackId: "a", notes: null, inSeconds: 60, outSeconds: null });
    await flush();
    await settled();
    state().removeSetItem("item-b");
    await settled();
    await read();
    await settled();
    await settled();
    expect(onServer()).toBe("a a[60]");
    expect(songs[1]!.id).toBe("theirs");
    expectAgreement();
  });

  describe("and the set is left", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    /** Keeps the set from being read until the function is called. */
    function away(): () => void {
      let isAway = true;
      const serving = vi.mocked(setApi.getSet).getMockImplementation()!;
      vi.mocked(setApi.getSet).mockImplementation((id) =>
        isAway && id === "s1" ? Promise.reject(NOBODY_KNOWS) : serving(id),
      );
      return () => void (isAway = false);
    }

    /** Splits a song without anybody saying so, with the server away after that. */
    async function splitUnheard(): Promise<() => void> {
      const back = away();
      garble("addSetItem");
      state().splitSetItem("item-a", 60);
      await flush();
      expect(onScreen()).toBe("a b");
      expect(onServer()).toBe("a a[60] b");
      return back;
    }

    it("waits a few seconds and no longer for the second half to be taken off", async () => {
      await openSet(["a", "b"]);
      await splitUnheard();
      const left = state().switchSet("s2");
      await vi.advanceTimersByTimeAsync(4_900);
      expect(state().setId).toBe("s1");
      await vi.advanceTimersByTimeAsync(200);
      expect(await left).toBe(true);
      expect(state().setId).toBe("s2");
      expect(state().saveState).toBe("saved");
    });

    it("takes the second half off when the set is opened again", async () => {
      await openSet(["a", "b"]);
      const back = await splitUnheard();
      const left = state().switchSet("s2");
      await vi.advanceTimersByTimeAsync(5_100);
      expect(await left).toBe(true);
      expect(onServer()).toBe("a a[60] b");

      back();
      const read = holdRead();
      const opened = state().switchSet("s1");
      await flush();
      await read();
      expect(await opened).toBe(true);
      // It is never shown, and until it is off this is not what the server has.
      expect(onScreen()).toBe("a b");
      expect(state().saveState).not.toBe("saved");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(onServer()).toBe("a b");
      expectAgreement();
      expect(state().saveState).toBe("saved");
    });

    it("shows the second half after all when another window has put an effect on it", async () => {
      await openSet(["a", "b"]);
      const back = await splitUnheard();
      const left = state().switchSet("s2");
      await vi.advanceTimersByTimeAsync(5_100);
      await left;
      clips.push(clipOf({ setItemId: songs[1]!.id, startSeconds: 90 }));

      back();
      await state().switchSet("s1");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(onServer()).toBe("a[-60] a[60] b");
      expect(clipsOnServer()).toEqual(["a@90"]);
      expectAgreement();
      expect(state().saveState).toBe("saved");
    });

    it("leaves a song alone that another window has added by the next time", async () => {
      await openSet(["a", "b"]);
      state().removeSetItem("item-b");
      await settled();
      const back = away();
      // It was not done, and nobody says so.
      refuse("addSetItem", NOBODY_KNOWS);
      await undo();
      expect(failures()).toHaveLength(1);
      const left = state().switchSet("s2");
      await vi.advanceTimersByTimeAsync(5_100);
      expect(await left).toBe(true);
      songs.push({ id: "theirs", trackId: "b", notes: null, inSeconds: null, outSeconds: null });

      back();
      await state().switchSet("s1");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(onServer()).toBe("a b");
      expect(onScreen()).toBe("a b");
      expect(state().saveState).toBe("saved");
    });

    it("reads it again when an answer came too late for how it was opened", async () => {
      await openSet(["a", "b"]);
      const arrive = delay("addSetItem");
      state().addTrackToSet("c");
      await vi.advanceTimersByTimeAsync(WRITE_LIMIT_MS);
      await settled();
      expect(await state().switchSet("s2")).toBe(true);
      const read = holdRead();
      const opened = state().switchSet("s1");
      await flush();
      await arrive();
      expect(onServer()).toBe("a b c");
      await read();
      expect(await opened).toBe(true);
      await vi.advanceTimersByTimeAsync(5_000);

      expect(onScreen()).toBe("a b c");
      expectAgreement();
      expect(state().saveState).toBe("saved");
    });
  });

  describe("and its answer comes after it was given up on", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it("does not take a song that has gone since for one that was added", async () => {
      await openSet(["a", "b"]);
      const answer = hold("addSetItem");
      state().addTrackToSet("c");
      await vi.advanceTimersByTimeAsync(WRITE_LIMIT_MS);
      await settled();
      // It was read again, and the song was there.
      expect(onScreen()).toBe("a b c");
      state().removeSetItem(itemOf("c").id);
      await settled();
      expect(onServer()).toBe("a b");
      const read = holdRead();
      await answer();
      await undo();
      await read();
      await vi.advanceTimersByTimeAsync(5_000);

      expect(onServer()).toBe("a b c");
      expectAgreement();
      expect(state().saveState).toBe("saved");
    });

    it("does not give the row that is on screen to a second one", async () => {
      await openSet(["a"]);
      const answer = hold("addSetItem");
      state().addTrackToSet("c");
      await vi.advanceTimersByTimeAsync(WRITE_LIMIT_MS);
      await settled();
      expect(onScreen()).toBe("a c");
      const read = holdRead();
      await answer();
      state().addTrackToSet("c");
      await flush();
      await read();
      await vi.advanceTimersByTimeAsync(5_000);

      expect(onServer()).toBe("a c c");
      expect(state().set.items.map(({ id }) => id)).toEqual(songs.map(({ id }) => id));
      expect(state().saveState).toBe("saved");
    });

    it("takes off a song that was asked for again before that", async () => {
      await openSet(["a", "b"]);
      const arrive = delay("addSetItem");
      state().addTrackToSet("c");
      await vi.advanceTimersByTimeAsync(WRITE_LIMIT_MS);
      await settled();
      expect(onScreen()).toBe("a b");
      state().addTrackToSet("c", 0);
      await settled();
      expect(onServer()).toBe("c a b");
      await arrive();
      await vi.advanceTimersByTimeAsync(5_000);

      expect(onServer()).toBe("c a b");
      expectAgreement();
      expect(state().saveState).toBe("saved");
    });

    it("takes off a song whose adding was undone while it was open", async () => {
      await openSet(["a", "b"]);
      const arrive = delay("addSetItem");
      state().addTrackToSet("c");
      await flush();
      state().undo();
      await vi.advanceTimersByTimeAsync(WRITE_LIMIT_MS);
      await settled();
      expect(onScreen()).toBe("a b");
      await arrive();
      await vi.advanceTimersByTimeAsync(5_000);

      expect(onServer()).toBe("a b");
      expectAgreement();
      expect(state().saveState).toBe("saved");
    });
  });

  it("is not made when the server cannot be asked where to", async () => {
    await openSet(["a", "b", "c"]);
    garble("removeSetItem");
    state().removeSetItem("item-a");
    vi.mocked(setApi.getSet).mockRejectedValueOnce(NOBODY_KNOWS);
    vi.mocked(setApi.getSet).mockRejectedValueOnce(NOBODY_KNOWS);
    await flush();
    moveAfter("c", "a");
    await flush();
    expect(arrived.filter((request) => request.startsWith("reorderSetItem"))).toEqual([]);
    expect(onScreen()).toBe("a b c");
    expect(labels()).toEqual([]);
    expect(failures().at(-1)).toBe("Could not move Song C in the set. Bad gateway.");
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
  /**
   * The first of them, and those further on that have found something. An effect
   * was lost or left in the wrong place in about one run of 25,000, where several
   * edits were refused or not answered close together. A seed is only the same
   * run for as long as `work` draws the same things in the same order.
   */
  const seedsWith = (found: readonly number[]): readonly number[] => [
    ...Array.from({ length: SEEDS }, (_, index) => index + 1),
    ...found,
  ];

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
  let kept = { songs: new Set<string>(), clips: new Set<string>(), marks: new Set<number>() };
  /**
   * What the clips that the set opened with are known by when their ids change,
   * as they do when the set is read again: a setting no edit here changes.
   */
  const MARKS = [0.31, 0.32, 0.33] as const;
  const marked = (feedback: number) => ({ ...DEFAULT_PARAMS.echo, feedback });
  const markOf = ({ params }: SetEffect) => (params as { feedback: number }).feedback;

  /** Takes a song or a clip for one the DJ has asked to be rid of. */
  function letGo({ itemId, effectId }: { itemId?: string; effectId?: string }): void {
    if (effectId !== undefined) {
      kept.clips.delete(effectId);
      const effect = effectsState().effects.find(({ id }) => id === effectId);
      if (effect !== undefined) kept.marks.delete(markOf(effect));
    }
    const song = state().set.items.find((item) => item.id === itemId);
    if (song === undefined) return;
    kept.songs.delete(song.trackId);
    // What is on it goes with it. So does a clip that is on its way to another
    // song, for as long as the server has not agreed to that: refused, it is
    // still on this one, and an undo brings back both.
    for (const effect of [...effectsState().effects, ...clips]) {
      if (effect.setItemId !== song.id) continue;
      kept.clips.delete(effect.id);
      kept.marks.delete(markOf(effect));
    }
    // Nor is one safe that a step took off it: refused with its group, it is
    // back on this song, and gone with it for good if the set is read again.
    for (const { reapply } of state().past) {
      for (const op of reapply) {
        if (op.op !== "changeEffect" || op.from === null) continue;
        if (idNow(op.from.setItemId) === song.id) kept.marks.delete(markOf(op.from));
      }
    }
  }

  /** Everything that was said while the edits were made, the messages that made room for others too. */
  let said: readonly string[] = [];

  /** What is gone from the server that nobody asked to be rid of. */
  const lost = () => [
    ...[...kept.songs].filter((trackId) => !songs.some((song) => song.trackId === trackId)),
    // A clip is known here by the row it was read from, whatever row it has now.
    ...[...kept.clips].filter((id) => !effectsState().effects.some((effect) => effect.id === id)),
  ];

  /** The same of the clips alone, whatever has been read again since. */
  const lostClips = () => [...kept.marks].filter((mark) => !clips.some((clip) => markOf(clip) === mark));

  /** Long enough for what is not answered to be given up on, and for the next thing to be. */
  async function minutes(count: number): Promise<void> {
    for (let minute = 0; minute < count; minute += 1) {
      await vi.advanceTimersByTimeAsync(WRITE_LIMIT_MS);
      await flush();
    }
  }

  /**
   * A few of the effects in the set, each once. In the order they are stacked in,
   * or the one they come in on the timeline, or whichever they were picked in.
   */
  function someOf({ chance, below }: ReturnType<typeof dice>): readonly SetEffect[] {
    const group = effectsState().effects.filter(() => chance(0.6));
    const order = below(3);
    if (order === 0) return group;
    if (order === 1) return group.sort((a, b) => a.startSeconds - b.startSeconds);
    return group.map((effect) => ({ effect, at: below(1000) }))
      .sort((a, b) => a.at - b.at)
      .map(({ effect }) => effect);
  }

  const nudge = (group: readonly SetEffect[], by: number, onto: { setItemId?: string } = {}) =>
    effectsState().updateAll(
      group.map(({ id, startSeconds }) => ({
        effectId: id,
        patch: { startSeconds: Math.max(0, startSeconds + by), ...onto },
      })),
    );

  /**
   * Fourteen edits, one after another. `kinds` is how many of the kinds below
   * they are drawn from: the first nine are to one thing at a time, the next
   * four are to several effects as one, three more split a song, and the last
   * four join two parts of one.
   *
   * To have something to join, the set has the second song in two parts for
   * those, each with an effect and notes of its own.
   */
  async function work(
    seed: number,
    refusals: number,
    kinds = 9,
    losses = 0,
  ): Promise<string[]> {
    const luck = dice(seed);
    const { chance, below } = luck;
    const isInParts = kinds > 16;
    const [a, b, c] = ["a", "b", "c"].map(wholeRow) as [Row, Row, Row];
    await openRows(
      isInParts
        ? [
            { ...a, notes: "one" },
            { ...b, notes: "two", outSeconds: 60 },
            { ...b, id: "item-b2", notes: "three", inSeconds: 60 },
            c,
          ]
        : [a, b, c],
      [
        clipOf({ params: marked(MARKS[0]) }),
        clipOf({ params: marked(MARKS[1]), setItemId: "item-b", startSeconds: 50 }),
        ...(isInParts
          ? [clipOf({ params: marked(MARKS[2]), setItemId: "item-b2", startSeconds: 70 })]
          : []),
      ],
    );
    kept = {
      marks: new Set(isInParts ? MARKS : MARKS.slice(0, 2)),
      songs: new Set(["a", "b", "c"]),
      clips: new Set(effectsState().effects.map((effect) => effect.id)),
    };
    const open: (() => Promise<void>)[] = [];
    /** Those that are answered after all, when they have been given up on. */
    const late: (() => Promise<void>)[] = [];
    fate = (request) => {
      if (losses > 0 && chance(losses)) {
        // Half of them have been done all the same.
        const isDone = chance(0.5);
        if (chance(0.4)) {
          if (isDone) garble(request);
          else refuse(request, NOBODY_KNOWS);
          did.push(`  ${arrived.at(-1)} is answered by a gateway, ${isDone ? "" : "not "}done`);
          return;
        }
        const answer = hold(request, isDone ? null : REFUSED);
        if (chance(0.3)) late.push(answer);
        did.push(`  ${arrived.at(-1)} is not answered`);
        return;
      }
      const isRefused = chance(refusals);
      // The requests that are open at once can get there in any order.
      if (losses === 0 && !isRefused && chance(0.15)) open.push(delay(request));
      else if (isRefused || chance(0.5)) open.push(hold(request, isRefused ? REFUSED : null));
    };

    // "Saved" is what Publish goes by, so it must never be said too soon.
    const did: string[] = [];
    const checkSaved = (isTrue: boolean) => {
      // One that has been given up on is not answered here and need not be.
      if (losses > 0) return;
      if (state().saveState === "saved" && !isTrue) did.push("SAID TO BE SAVED TOO SOON");
    };
    said = [];
    const stopWatching = useWorkspace.subscribe((now, before) => {
      checkSaved(unanswered === 0);
      if (now.messages !== before.messages) said = [...new Set([...said, ...failures()])];
    });
    for (let turn = 0; turn < 14; turn += 1) {
      const { items } = state().set;
      const clip = effectsState().effects[below(effectsState().effects.length)];
      const item = items[below(items.length)];
      const kind = below(kinds);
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
      else if (kind === 9) {
        const onto = chance(0.3) && item ? { setItemId: item.id } : {};
        const by = below(9) - 4;
        nudge(someOf(luck), by, onto);
      } else if (kind === 10) {
        const group = someOf(luck);
        for (const { id } of group) letGo({ effectId: id });
        effectsState().removeAll(group.map(({ id }) => id), chance(0.5) ? "Cut" : "Remove");
      } else if (kind === 11) {
        effectsState().createAll(
          someOf(luck).map((effect) => ({ ...effect, startSeconds: effect.startSeconds + 8 })),
          "Duplicate",
        );
      } else if (kind === 12 && item) {
        const at = below(100);
        effectsState().createAll(
          [0, 3, 10].slice(below(3)).map((offset) => echo(item.id, at + offset)),
          "Paste",
        );
        // What is pasted is selected, so an arrow key is often the next thing.
        if (chance(0.5)) nudge(someOf(luck), 1);
      } else if (kind >= 16) {
        const pairs = partsThatMeet();
        const pair = pairs[below(pairs.length)];
        if (pair) state().joinSetItems(pair.first.id, pair.second.id);
      } else if (kind >= 13 && item) {
        const from = item.inSeconds ?? 0;
        state().splitSetItem(item.id, from + 1 + below((item.outSeconds ?? 120) - from));
      }
      did.push(`${kind}: ${onScreen()}`);
      checkSaved(unanswered === 0 && onScreen() === onServer());

      if (chance(0.4)) await flush();
      if (open.length > 0 && chance(0.5)) {
        const [answer] = open.splice(below(open.length), 1);
        await answer!();
      }
      if (losses > 0 && chance(0.15)) await minutes(1);
    }

    fate = null;
    for (const answer of open.splice(0)) await answer();
    if (losses > 0) {
      await minutes(8);
      for (const answer of late) await answer();
      await minutes(2);
    }
    // What is still to be put right is tried again after a while.
    if (vi.isFakeTimers()) await allSaved();
    else await settled();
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
        !message.startsWith("The last step is still being saved") &&
        !message.endsWith("was not undone: a newer edit builds on it."),
    );

  /** Where the newest step about each effect says it put it. */
  const newestSteps = () => {
    const newest = new Map<string, SetEffect | null>();
    for (const { reapply } of state().past) {
      for (const op of reapply) if (op.op === "changeEffect") newest.set(op.effectId, op.to);
    }
    return newest;
  };
  const isInSet = (id: string) => state().set.items.some((song) => song.id === idNow(id));
  /**
   * The effects that are not where the newest step about them says it put them.
   * One left where a refused group had it would be among them.
   */
  const astray = () => {
    return [...newestSteps()].flatMap(([id, to]) => {
      if (to !== null && !isInSet(to.setItemId)) return [];
      const here = effectsState().effects.find((effect) => effect.id === id);
      const say = (effect: SetEffect | null | undefined) =>
        effect ? `${idNow(effect.setItemId)}@${effect.startSeconds}` : "nowhere";
      return say(here) === say(to) ? [] : [`${id} is ${say(here)} and not ${say(to)}`];
    });
  };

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

  it("does so when several effects are changed as one", async () => {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const did = await work(seed, 0, 13);
      const run = `seed ${seed}\n${did.join("\n")}`;
      expect(problems(), run).toEqual([]);
      expect([onScreen(), clipsOnScreen()], run).toEqual([onServer(), clipsOnServer()]);
      expectAgreement();
      expect(astray(), run).toEqual([]);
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

  it.each<[string, number, string, string[]]>([
    ["split in two", 16, "a b c", ["a@10", "b@50"]],
    ["split in two and joined", 20, "a b[-60] b[60] c", ["a@10", "b@50", "b@70"]],
  ])("does so when songs are %s", async (_what, kinds, opened, openedClips) => {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const did = await work(seed, 0, kinds);
      const run = `seed ${seed}\n${did.join("\n")}`;
      expect(problems(), run).toEqual([]);
      expect([onScreen(), clipsOnScreen()], run).toEqual([onServer(), clipsOnServer()]);
      expectAgreement();
      expect(astray(), run).toEqual([]);
      const end = [onScreen(), clipsOnScreen()];
      const steps = state().past.length;

      await stepBack();
      expectAgreement();
      expect([onScreen(), clipsOnScreen()], run).toEqual([opened, openedClips]);
      for (let step = 0; step < steps; step += 1) await redo();
      expectAgreement();
      expect([onScreen(), clipsOnScreen()], run).toEqual(end);
      useWorkspace.setState({ source: "demo", setId: null, graphId: null });
    }
  });

  it.each<[string, number, number[]]>([
    ["some of a group", 13, [7665, 10699, 12359, 30990, 34650, 34955, 36008, 71505, 73523, 84169, 88846, 182338, 188642, 25, 5843, 106435, 261875, 267626]],
    ["some of a split", 16, [2007, 5932, 8080, 12651, 17593, 28646, 30622, 30789, 35164, 42471, 53890, 55353, 62410, 73679, 92921, 124715, 32, 903, 1417, 1730, 2933, 217351, 235880, 261343, 264928]],
    ["some of a join", 20, [13611, 15895, 16498, 24390, 24897, 33226, 47570, 53922, 54756, 60403, 80015, 183790, 54, 6304, 7105, 235348, 236946, 246991, 258914, 264371, 266237]],
  ])("does so when the server refuses %s", async (_what, kinds, found) => {
    // What cannot be put right at once is tried again after a while.
    vi.useFakeTimers();
    try {
      for (const seed of seedsWith(found)) {
        const did = await work(seed, 0.3, kinds);
        const run = `seed ${seed}\n${did.join("\n")}\n${failures().join("\n")}`;
        expect([onScreen(), clipsOnScreen()], run).toEqual([onServer(), clipsOnServer()]);
        expectAgreement();
        const isLeftAsItIs = said.some((message) => /could not restore|read again/.test(message));
        if (!isLeftAsItIs) expect(astray(), run).toEqual([]);

        useWorkspace.setState({ messages: [] });
        await stepBack();
        expect(problems(), run).toEqual([]);
        expectAgreement();
        // A group that was to come off a song can be put back on it when that is
        // refused, and the song be out by then. Here every song is back. One that
        // the server would not make again is gone, which has been said.
        if (!isLeftAsItIs) expect(lost(), run).toEqual([]);
        await stepForward();
        expect(problems(), run).toEqual([]);
        expectAgreement();
        useWorkspace.setState({ source: "demo", setId: null, graphId: null });
      }
    } finally {
      vi.useRealTimers();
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

  it.each<[string, number, number[]]>([
    ["songs and effects", 9, [4393, 25887, 34163, 41684, 44358, 54117]],
    ["groups of effects", 13, [6934, 16952, 23055, 33669, 56456]],
    ["songs split in two", 16, [5510, 7691, 45694]],
    ["songs split in two and joined", 20, [20637, 30033]],
  ])("does so when some are never answered, or a minute too late: %s", async (_what, kinds, found) => {
    vi.useFakeTimers();
    try {
      for (const seed of seedsWith(found)) {
        const did = await work(seed, 0.1, kinds, 0.2);
        const agree = () => {
          try {
            expectAgreement();
            expect(state().set.items.filter((item) => item.id.startsWith("pending-"))).toEqual([]);
            expect(state().saveState).toBe("saved");
            expect(lostClips()).toEqual([]);
          } catch (error) {
            const run = `seed ${seed}\n${did.join("\n")}\n${said.join("\n")}`;
            throw new Error(`${run}\n${String((error as Error).message)}`, { cause: error });
          }
        };
        agree();
        for (let steps = state().past.length; steps > 0; steps -= 1) {
          did.push(`undo ${labels().at(-1)}`);
          await undo();
          await minutes(1);
          agree();
        }
        useWorkspace.setState({ source: "demo", setId: null, graphId: null });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  describe("to a song in parts", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    interface Trouble {
      /** How many of all requests and reads fail: refused, or with nothing said of what was done. */
      readonly faults?: number;
      /** How many of those are never answered at all. */
      readonly silent?: number;
      /** Whether the server is away for a while, somewhere along the way. */
      readonly isAway?: boolean;
      /** Whether another window has the set open, and changes it too. */
      readonly isShared?: boolean;
    }

    const wait = (milliseconds: number) =>
      new Promise((resolve) => void setTimeout(resolve, milliseconds));

    /** What is in the set of the song that is in parts, each from where to where. */
    const stretches = () =>
      songs
        .filter(({ trackId }) => trackId === "a")
        .map(({ inSeconds, outSeconds }) => [inSeconds ?? 0, outSeconds ?? 300] as const)
        .sort((one, other) => one[0] - other[0]);

    /**
     * Up to eleven edits to a song in three parts, each with an effect, while the
     * network does its worst. Then waits until everything is saved, and gives
     * what is wrong with the set that is on the server by then.
     */
    async function wrongAfter(seed: number, trouble: Trouble): Promise<string[]> {
      const { faults = 0, silent = 0, isAway = false, isShared = false } = trouble;
      const [hand, net] = [dice(seed * 7919 + 13), dice(seed * 104_729 + 7)];
      const mark = (feedback: number, over: Partial<SetEffect>) =>
        clipOf({ ...over, params: marked(feedback) } as Partial<SetEffect>);
      carry = null;
      await openRows(
        [
          { ...wholeRow("a"), id: "part-1", notes: "one", outSeconds: 60 },
          { ...wholeRow("a"), id: "part-2", notes: "two", inSeconds: 60, outSeconds: 120 },
          { ...wholeRow("a"), id: "part-3", inSeconds: 120 },
          wholeRow("b"),
        ],
        [
          mark(MARKS[0], { setItemId: "part-1", startSeconds: 55, durationSeconds: 5 }),
          mark(MARKS[1], { setItemId: "part-2", startSeconds: 60 }),
          mark(MARKS[2], { setItemId: "part-3", startSeconds: 150 }),
        ],
      );
      useWorkspace.setState({ messages: [] });
      said = [];
      const stopWatching = useWorkspace.subscribe((now, before) => {
        if (now.messages !== before.messages) said = [...new Set([...said, ...failures()])];
      });

      const awayFrom = Date.now() + net.below(3000);
      const awayUntil = awayFrom + 500 + net.below(20_000);
      const slowness = () => wait(net.chance(0.1) ? net.below(3000) : net.below(120));
      /** The last look at what the set holds, and the last that led to all it was for. */
      let [looks, looksDone] = [0, 0];
      carry = async (request, work) => {
        const isRead = request === "getSet" || request === "listSetEffects";
        const looksBefore = looks;
        await slowness();
        if (isRead) looks += 1;
        if (isAway && Date.now() >= awayFrom && Date.now() < awayUntil) throw NOBODY_KNOWS;
        if (net.chance(faults)) {
          if (isRead) throw NOBODY_KNOWS;
          if (net.chance(silent)) {
            if (net.chance(0.5)) work();
            return new Promise(() => {});
          }
          if (net.chance(0.5)) throw REFUSED;
          if (net.chance(0.5)) work();
          throw NOBODY_KNOWS;
        }
        // Refused, what had been done for it is put back without another look.
        if (request === "removeSetItem") looksDone = looksBefore;
        const answer = work();
        await slowness();
        return answer;
      };

      const did: string[] = [];
      const [theirMarks, theirNotes]: [number[], string[]] = [[], []];
      /** Whether anybody has trimmed the song, so that some of it is to be left out. */
      let isTrimmed = false;
      /** Whether anybody has moved a song, so that its parts need not be in turn. */
      let isReordered = false;
      /** Whether anybody has put an effect somewhere else, so that it need not be heard. */
      let isMoved = false;
      /** What another window does, between two reads of the set for something here. */
      const changeElsewhere = () => {
        const song = songs[hand.below(songs.length)]!;
        const kind = hand.below(3);
        // Between the last look at a part and its removal nobody but the server could tell.
        if (looks > looksDone && state().saveState !== "saved") return;
        if (kind === 0) {
          theirMarks.push(0.4 + theirMarks.length / 1000);
          clips.push(mark(theirMarks.at(-1)!, { setItemId: song.id, startSeconds: hand.below(280) }));
        } else if (kind === 1) {
          theirNotes.push(`theirs ${theirNotes.length}`);
          song.notes = [song.notes, theirNotes.at(-1)].filter(Boolean).join("\n");
        } else {
          isTrimmed = true;
          song.outSeconds = (song.outSeconds ?? 300) - 0.5;
        }
        did.push(`  another window: ${["an effect on", "notes on", "trims"][kind]} ${song.id}`);
      };

      for (let turns = 3 + hand.below(9); turns > 0; turns -= 1) {
        if (isShared && hand.chance(0.2)) changeElsewhere();
        const { items } = state().set;
        const [item, onto] = [items[hand.below(items.length)]!, items[hand.below(items.length)]!];
        const { effects } = effectsState();
        const kind = hand.below(82);
        const [from, to] = [item.inSeconds ?? 0, item.outSeconds ?? 300];
        if (kind < 24) {
          const pairs = partsThatMeet();
          const pair = pairs[hand.below(pairs.length)];
          if (pair) state().joinSetItems(pair.first.id, pair.second.id);
        } else if (kind < 34) {
          state().splitSetItem(item.id, Math.round(from + (to - from) * (0.2 + hand.below(60) / 100)));
        } else if (kind < 52) state().undo();
        else if (kind < 59) state().redo();
        else if (kind < 68 && effects.length > 0) {
          const { id } = effects[hand.below(effects.length)]!;
          isMoved = true;
          effectsState().update(id, { setItemId: onto.id, startSeconds: hand.below(280) });
        } else if (kind < 77) {
          isTrimmed = true;
          const outSeconds = Math.round(from + (to - from) * (0.5 + hand.below(50) / 100));
          state().trimSetItem(item.id, { inSeconds: item.inSeconds ?? null, outSeconds });
        } else {
          isReordered = true;
          state().reorderSet(items.indexOf(item), items.indexOf(onto));
        }
        did.push(`${kind}: ${onScreen()} | ${clipsOnScreen().join(" ")}`);

        const pause = hand.below(10);
        if (pause < 4) await vi.advanceTimersByTimeAsync(hand.below(400));
        else if (pause < 6) await vi.advanceTimersByTimeAsync(20_000);
        await flush();
        if (state().saveState === "saved" && !isShared) expectAgreement();
      }
      for (let turn = 0; turn < 200 && state().saveState !== "saved"; turn += 1) {
        await vi.advanceTimersByTimeAsync(30_000);
      }

      const wrong: string[] = [];
      if (state().saveState !== "saved") wrong.push("it is never saved");
      const parts = stretches();
      // A part that another window has put something on has to stay, and that is said.
      const isKept = isShared && said.some((message) => message.includes("plays twice now"));
      for (const [index, [start]] of parts.entries()) {
        const end = parts[index - 1]?.[1] ?? 0;
        if (start < end - 0.6 && !isKept) wrong.push(`the song plays from ${start} to ${end} twice`);
        if (start > end + 0.6 && !isTrimmed) wrong.push(`nothing plays from ${end} to ${start}`);
      }
      for (const feedback of [...MARKS, ...theirMarks]) {
        if (!clips.some((clip) => markOf(clip) === feedback)) wrong.push(`effect ${feedback} is lost`);
      }
      // One that the server would not put back is left where it is, and that is said.
      const isLeft = said.some((message) => /back as it was|off Song \w again/.test(message));
      for (const clip of clips) {
        if (isMoved || isTrimmed || isLeft || !MARKS.some((feedback) => feedback === markOf(clip))) continue;
        const { inSeconds, outSeconds } = rowOf(clip.setItemId);
        const isHeard =
          clip.startSeconds >= (inSeconds ?? 0) && clip.startSeconds < (outSeconds ?? 300);
        if (!isHeard) wrong.push(`the effect at ${clip.startSeconds} is on a part that ends before it`);
      }
      const starts = songs.filter(({ trackId }) => trackId === "a").map((song) => song.inSeconds ?? 0);
      if (!isReordered && starts.some((start, index) => start < (starts[index - 1] ?? 0))) {
        wrong.push(`the parts are not in turn: ${starts}`);
      }
      const notes = songs.flatMap((song) => song.notes?.split("\n") ?? []);
      for (const note of ["one", "two", ...theirNotes]) {
        if (!notes.includes(note)) wrong.push(`the notes “${note}” are lost`);
      }
      if (!isShared && said.some((message) => message.includes("nother window has"))) {
        wrong.push("another window is named, and there is none");
      }
      if (!isShared) {
        expectAgreement();
        // Nothing is left on the stack that cannot be undone.
        carry = null;
        for (let steps = state().past.length; steps > 0; steps -= 1) {
          const before = state().past.length;
          await undo();
          await allSaved();
          if (state().past.length >= before) wrong.push(`${labels().at(-1)} cannot be undone`);
        }
        expectAgreement();
      }
      stopWatching();
      carry = null;
      useWorkspace.setState({ source: "demo", setId: null, graphId: null });
      return wrong.length === 0 ? [] : [`seed ${seed}`, ...wrong, ...did, ...said];
    }

    // And the rare ones that went wrong once.
    it.each<[string, Trouble, number[]]>([
      ["when the server is away for a while", { isAway: true }, [1353, 30847, 156303]],
      ["when the server is away for a while, and another window is open", { isAway: true, isShared: true }, [80065, 175753]],
      ["when another window is open", { isShared: true }, []],
      ["when some of it fails, and another window is open", { faults: 0.12, isShared: true }, [3351, 181891]],
      ["when a lot of it fails", { faults: 0.35 }, [252, 683, 1670, 1832, 5317]],
      ["when some of it is never answered", { faults: 0.12, silent: 0.3, isAway: true }, []],
    ])("never leaves some of it in the set twice, or loses any: %s", async (_when, trouble, found) => {
      for (const seed of [...Array.from({ length: 150 }, (_, index) => index + 1), ...found]) {
        expect(await wrongAfter(seed, trouble), `seed ${seed}`).toEqual([]);
      }
    });
  });
});

/**
 * Runs of edits around one that nobody can say was done, made before the set has
 * been read again. What the DJ asked for is known, so this holds the server to
 * that: a song that is put after another is after it, none is there twice, and
 * none is gone that nobody took out.
 *
 * A seed that fails here fails every time.
 */
describe("any edits around one that nobody can say was done", () => {
  const SEEDS = 150;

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

  const DROPPED = new TypeError("Failed to fetch");
  const FIRST = ["a", "b", "c", "d"];
  /** Songs that can be added. One is only when it is not in the set. */
  const OTHERS = ["e", "f", "g"];
  const ORDER: readonly Request[] = ["addSetItem", "removeSetItem", "reorderSetItem"];

  let did: string[] = [];
  /** The songs that nobody has asked to be taken out, by an edit or by a step. */
  let kept = new Set<string>();
  /**
   * Those that somebody has, since everything was last settled. The server may
   * not do it, and one that is added meanwhile is rightly there as well.
   */
  let leaving = new Set<string>();
  /**
   * Those that a step puts back, and those of them that may be there without
   * their effect: no step leads to that any more once another set was opened.
   */
  let putBack = new Set<string>();
  let bare = new Set<string>();
  /** Whether another set was opened since then, which such a step can still overtake. */
  let hasLeft = false;
  const run = () => `${did.join("\n")}\n${failures().join("\n")}`;

  /** What has to be so whenever everything is settled. */
  function check(): void {
    expect(state().saveState, run()).toBe("saved");
    expect([onScreen(), clipsOnScreen()], run()).toEqual([onServer(), clipsOnServer()]);
    expectAgreement();
    for (const trackId of [...FIRST, ...OTHERS]) {
      const parts = songs
        .filter((song) => song.trackId === trackId)
        .map(({ inSeconds, outSeconds }) => [inSeconds ?? 0, outSeconds ?? 300] as const)
        .sort(([one], [other]) => one - other);
      // Parts of a song that was split, and never any of it twice.
      parts.slice(1).forEach(([from], index) => {
        expect(from, `${trackId} is there twice\n${run()}`).toBeGreaterThanOrEqual(parts[index]![1]);
      });
      if (kept.has(trackId)) expect(parts.length, `${trackId} is gone\n${run()}`).toBeGreaterThan(0);
    }
    // Each of the first songs came with one effect, from 10 to 18 seconds, and
    // what is there of that has it, or its share of it. Cut in two with its song
    // it is two that meet, and stays that when the song is joined again.
    for (const { trackId, id, inSeconds, outSeconds } of songs) {
      if (!FIRST.includes(trackId)) continue;
      const share = Math.max(0, Math.min(18, outSeconds ?? 300) - Math.max(10, inSeconds ?? 0));
      const on = clips.filter((clip) => clip.setItemId === id);
      if (bare.has(trackId) && on.length === 0) continue;
      const covered = on.reduce((sum, { durationSeconds }) => sum + durationSeconds, 0);
      expect(covered, `the effect on ${trackId}\n${run()}`).toBeCloseTo(share, 3);
    }
  }

  const settledAll = async () => {
    for (let turn = 0; turn < 4; turn += 1) {
      await vi.advanceTimersByTimeAsync(10_000);
      await flush();
    }
  };

  /** Makes one edit. Resolves to a check of what was asked for, for when it is done. */
  function edit({ chance, below }: ReturnType<typeof dice>, canLeave: boolean): () => void {
    /** Holds for an edit only as long as it has not been said to have failed. */
    const unless = (failure: string, wanted: () => void) => () => {
      if (!failures().some((message) => message.startsWith(failure))) wanted();
    };
    const title = (trackId: string) => `Song ${trackId.toUpperCase()}`;
    // The other set is on screen just now, and this is about the first.
    if (state().setId !== "s1") return () => {};
    const { items } = state().set;
    const [item, other] = [items[below(items.length)], items[below(items.length)]];
    const isThere = (id: string) => songs.some((song) => song.id === idNow(id));
    /** One song is right after the other, if both are there to be. */
    const isAfter = (id: () => string, after: string | null) => () => {
      if (!isThere(id()) || (after !== null && !isThere(after))) return;
      const at = songs.findIndex((song) => song.id === idNow(id()));
      const before = songs[at - 1]?.id ?? null;
      expect(before, `${id()} is after another\n${run()}`).toBe(after && idNow(after));
    };
    const letGo = (trackId: string) => {
      kept.delete(trackId);
      leaving.add(trackId);
    };
    const kind = below(canLeave ? 11 : 10);
    if (kind <= 1 && item !== undefined && item !== other) {
      const left = items.filter((held) => held !== item);
      const to = other === undefined || chance(0.2) ? 0 : left.indexOf(other) + 1;
      if (items.indexOf(item) === to) return () => {};
      did.push(`${spell([item])} after ${to === 0 ? "nothing" : spell([other!])}`);
      state().reorderSet(items.indexOf(item), to);
      const wanted = isAfter(() => item.id, to === 0 ? null : other!.id);
      return unless(`Could not move ${title(item.trackId)}`, wanted);
    }
    if (kind === 2) {
      const trackId = OTHERS.find(
        (id) => !leaving.has(id) && !items.some((held) => held.trackId === id),
      );
      if (trackId === undefined) return () => {};
      const to = below(items.length + 1);
      did.push(`add ${trackId} at ${to}`);
      state().addTrackToSet(trackId, to);
      const { id } = state().set.items[to]!;
      const wanted = isAfter(() => id, items[to - 1]?.id ?? null);
      return unless(`Could not add ${title(trackId)}`, wanted);
    }
    if (kind === 3 && item !== undefined) {
      did.push(`remove ${spell([item])}`);
      letGo(item.trackId);
      state().removeSetItem(item.id);
      const wanted = () => expect(isThere(item.id), run()).toBe(false);
      return unless(`Could not remove ${title(item.trackId)}`, wanted);
    }
    if (kind <= 5 && item !== undefined) {
      const [from, to] = [item.inSeconds ?? 0, item.outSeconds ?? 300];
      const at = Math.round(from + (to - from) * (chance(0.5) ? 0.5 : 0.25));
      did.push(`split ${spell([item])} at ${at}`);
      state().splitSetItem(item.id, at);
      return () => {};
    }
    if (kind === 6 || kind === 7) {
      const step = kind === 6 ? "undo" : "redo";
      const { past, future } = state();
      const entry = (kind === 6 ? past : future).at(-1);
      did.push(`${step} ${entry?.label}`);
      for (const { id } of entry?.change.items ?? []) {
        const row = entry!.change.items.find((change) => change.id === id)!;
        const trackId = (row.from ?? row.to)?.trackId;
        const isTakenOut = (kind === 6 ? row.from : row.to) === null;
        if (trackId === undefined) continue;
        if (isTakenOut) letGo(trackId);
        else (hasLeft ? bare : putBack).add(trackId);
      }
      state()[step]();
      return () => {};
    }
    if (kind <= 9) {
      const pairs = partsThatMeet();
      const pair = pairs[below(pairs.length)];
      if (pair === undefined) return () => {};
      const { first, second } = pair;
      did.push(`join ${spell([first, second])}`);
      // Refused at once, as another step was on its way.
      if (!state().joinSetItems(first.id, second.id)) return () => {};
      return unless(`Could not join ${title(first.trackId)}`, () => {
        expect(isThere(second.id), run()).toBe(false);
        expect(songs.find(({ id }) => id === idNow(first.id)), run()).toMatchObject({
          outSeconds: second.outSeconds ?? null,
        });
      });
    }
    did.push("leave and come back");
    hasLeft = true;
    for (const trackId of putBack) bare.add(trackId);
    void state()
      .switchSet("s2")
      .then(() => state().switchSet("s1"));
    return () => {};
  }

  it.each([
    ["done, and answered by a gateway", true, NOBODY_KNOWS],
    ["done, and the connection dropped", true, DROPPED],
    ["not done, and answered by a gateway", false, NOBODY_KNOWS],
    ["never answered", null, null],
  ])("leads to what was asked for: %s", async (_what, isDone, instead) => {
    vi.useFakeTimers();
    try {
      for (let seed = 1; seed <= SEEDS; seed += 1) {
        const luck = dice(seed);
        did = [`seed ${seed}`];
        kept = new Set(FIRST);
        bare = new Set();
        slowReads = [];
        await openSet(
          FIRST,
          FIRST.map((trackId) => clipOf({ setItemId: `item-${trackId}` })),
        );
        useWorkspace.setState({ tracks: [...FIRST, ...OTHERS].map(track) });
        for (let round = 0; round < 3; round += 1) {
          for (let before = luck.below(3); before > 0; before -= 1) edit(luck, false);
          await settledAll();
          check();
          leaving = new Set();
          putBack = new Set();
          hasLeft = false;
          useWorkspace.setState({ messages: [] });

          // One request about the order is lost, and the read after it is slow.
          let answer = async () => {};
          let isLost = false;
          fate = (request) => {
            if (isLost || !ORDER.includes(request)) return;
            isLost = true;
            did.push(`  ${arrived.at(-1)} is lost`);
            const isReached = isDone ?? luck.chance(0.5);
            const late = isDone === null && luck.chance(0.3);
            answer = hold(request, isReached ? null : (instead ?? REFUSED));
            if (isReached && instead !== null) held.push({ ...held.pop()!, instead });
            if (isDone !== null) return;
            // Given up on, and answered after that or not at all.
            const release = answer;
            answer = async () => {
              await vi.advanceTimersByTimeAsync(WRITE_LIMIT_MS);
              if (late) void vi.advanceTimersByTimeAsync(3_000).then(release);
              await flush();
            };
          };
          const read = luck.chance(0.8) ? holdRead() : async () => {};
          let wanted = edit(luck, false);
          await flush();
          const isWaitedFor = luck.chance(0.5);
          if (isWaitedFor) await answer();
          for (let more = luck.below(3); more > 0; more -= 1) {
            wanted = edit(luck, true);
            if (luck.chance(0.5)) await flush();
          }
          await answer();
          await flush();
          // One that was only sent when that had been said, if it was to be lost.
          fate = null;
          await answer();
          did.push("  the read arrives");
          await read();
          await settledAll();
          check();
          if (isLost) wanted();
        }

        // And every step that is left does what it says.
        const { past } = state();
        for (const { label } of [...past].reverse()) {
          did.push(`undo ${label}`);
          for (const trackId of [...FIRST, ...OTHERS]) {
            if (label === `Add Song ${trackId.toUpperCase()} to the set`) kept.delete(trackId);
          }
          state().undo();
          await settledAll();
          check();
          const [, removed] = /^Remove Song (\w) from the set$/.exec(label) ?? [];
          if (removed === undefined) continue;
          expect(songs.map((song) => song.trackId), run()).toContain(removed.toLowerCase());
        }
        for (const { label } of past) {
          did.push(`redo ${label}`);
          const [, removed] = /^Remove Song (\w) from the set$/.exec(label) ?? [];
          kept.delete(removed?.toLowerCase() ?? "");
          state().redo();
          await settledAll();
          check();
        }
        useWorkspace.setState({ source: "demo", setId: null, graphId: null, messages: [] });
        held = [];
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
