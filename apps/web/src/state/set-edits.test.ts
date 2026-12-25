import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../lib/api.js";
import { soundingAt } from "../lib/playback/plan.js";
import * as setApi from "../lib/set-api.js";
import * as effectsApi from "../lib/set-effects-api.js";
import type { SetEffect } from "../lib/set-effects-api.js";
import { DEFAULT_PARAMS } from "../lib/set-effects.js";
import { TRACKS, type WorkspaceTrack } from "../lib/workspace-data.js";
import {
  contentsOf,
  editSetRow,
  nextMoment,
  stored,
  type SetRow,
  type SongRow,
} from "./fake-set-edits.js";
import { usePlayback } from "./playback.js";
import { useSetEffects, type NewEffect } from "./set-effects.js";
import { knowVersion } from "./set-saving.js";
import {
  WRITE_LIMIT_MS,
  hasOpenWork,
  historySettled,
  idNow,
  setWritesSettled,
  useWorkspace,
  warnBeforeLeaving,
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
  applySetEdits: vi.fn(),
  reorderSetItem: vi.fn(),
  trimSetItem: vi.fn(),
  renameSet: vi.fn(),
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
  | "applySetEdits"
  | "reorderSetItem"
  | "trimSetItem"
  | "renameSet"
  | "listSetEffects"
  | "createSetEffect"
  | "updateSetEffect"
  | "deleteSetEffect";

let songs: SongRow[] = [];
let clips: SetEffect[] = [];
let version = 1;
let setName = "Friday";

const onIt = (): SetRow => ({ name: setName, version, songs, clips });

/** What another window does. The server counts that like any other write. */
function elsewhere(change: () => void): void {
  change();
  version += 1;
}
const changeSong = (id: string, change: Partial<SongRow>) =>
  void (songs = songs.map((song) => (song.id === id ? { ...song, ...change } : song)));
const changeClip = (id: string, change: Partial<SetEffect>) =>
  void (clips = clips.map((clip) =>
    clip.id === id ? ({ ...clip, ...change } as SetEffect) : clip,
  ));
/** The database drops a set item's effects along with it. */
const dropSong = (id: string) => {
  songs = songs.filter((song) => song.id !== id);
  clips = clips.filter((clip) => clip.setItemId !== id);
};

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

function rowOf(id: string): SongRow {
  const row = songs.find((song) => song.id === id);
  if (row === undefined) throw missing("Set item");
  return row;
}

/** Does a write, and counts it. One that throws has written nothing. */
function write<T>(work: () => T): T {
  const answer = work();
  version += 1;
  return answer;
}

function serveEverything(): void {
  const sets = vi.mocked(setApi);
  const effects = vi.mocked(effectsApi);
  const clipHere = (id: string): SetEffect => {
    const clip = clips.find((row) => row.id === id);
    if (clip === undefined) throw missing("Effect");
    return clip;
  };

  sets.applySetEdits.mockImplementation((id, edits, expected) =>
    serve("applySetEdits", edits.map(({ op }) => op).join(), () => {
      const { set, ids } = editSetRow(id, onIt(), edits, expected);
      ({ version } = set);
      songs = [...set.songs];
      clips = [...set.clips];
      return { ...contentsOf(id, set), ids };
    }),
  );
  sets.addSetItem.mockImplementation((_set, input) =>
    serve("addSetItem", input.trackId, () =>
      write(() => {
        const { trackId, notes = null } = input;
        const [inSeconds, outSeconds] = [stored(input.inSeconds), stored(input.outSeconds)];
        const row = { id: newRowId(), trackId, notes, inSeconds, outSeconds };
        songs = songs.toSpliced(input.position ?? songs.length, 0, row);
        return row as never;
      }),
    ),
  );
  sets.reorderSetItem.mockImplementation((_set, id, toIndex) =>
    serve("reorderSetItem", id, () =>
      write(() => {
        const row = rowOf(id);
        songs = songs.filter((song) => song !== row).toSpliced(toIndex, 0, row);
        return row as never;
      }),
    ),
  );
  sets.trimSetItem.mockImplementation((_set, id, points) =>
    serve("trimSetItem", id, () =>
      write(() => {
        rowOf(id);
        const [inSeconds, outSeconds] = [stored(points.inSeconds), stored(points.outSeconds)];
        changeSong(id, { inSeconds, outSeconds });
        return rowOf(id) as never;
      }),
    ),
  );
  sets.renameSet.mockImplementation((id, name) =>
    serve("renameSet", name, () =>
      write(() => {
        setName = name;
        return { id, name } as never;
      }),
    ),
  );

  // What has been given up on is read again. The test's own fate is for edits.
  sets.getSet.mockImplementation(async (id) => {
    // The other set is empty, and nothing here edits it.
    const read = () =>
      contentsOf(id, id === "s1" ? onIt() : { name: "Saturday", version: 1, songs: [], clips: [] });
    if (carry !== null) return carry("getSet", read) as never;
    const answer = read();
    await slowReads.shift();
    return answer as never;
  });

  effects.listSetEffects.mockImplementation((id) =>
    serve("listSetEffects", "", () => (id === "s1" ? [...clips] : [])),
  );
  effects.createSetEffect.mockImplementation((_set, effect) =>
    serve("createSetEffect", effect.setItemId, () =>
      write(() => {
        rowOf(effect.setItemId);
        const clip = clipOf({ ...effect, id: newRowId() });
        clips = [...clips, clip];
        return clip;
      }),
    ),
  );
  effects.updateSetEffect.mockImplementation((_set, id, patch) =>
    serve("updateSetEffect", id, () =>
      write(() => {
        rowOf(patch.setItemId ?? clipHere(id).setItemId);
        changeClip(id, patch as Partial<SetEffect>);
        return clipHere(id);
      }),
    ),
  );
  effects.deleteSetEffect.mockImplementation((_set, id) =>
    serve("deleteSetEffect", id, () =>
      write(() => {
        clipHere(id);
        clips = clips.filter((row) => row.id !== id);
      }),
    ),
  );
}

let made = 0;
const newRowId = () => `made-${(made += 1)}`;

const clipOf = (over: Partial<SetEffect> = {}): SetEffect =>
  ({
    kind: "echo",
    params: DEFAULT_PARAMS.echo,
    setItemId: "item-a",
    startSeconds: 10,
    durationSeconds: 8,
    ...over,
    id: over.id ?? newRowId(),
    setId: "s1",
    createdAt: nextMoment(),
    updatedAt: "2026-12-24T00:00:00.000Z",
  }) as SetEffect;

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
  await flush();
  for (let turn = 0; turn < 20 && hasOpenWork(); turn += 1) {
    await vi.advanceTimersByTimeAsync(30_000);
  }
  await settled();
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
const wholeRow = (trackId: string): SongRow => ({
  id: `item-${trackId}`,
  trackId,
  notes: null,
  inSeconds: null,
  outSeconds: null,
});

const openSet = (trackIds: readonly string[], effects: SetEffect[] = []): Promise<void> =>
  openRows(trackIds.map(wholeRow), effects);

async function openRows(rows: readonly SongRow[], effects: SetEffect[] = []): Promise<void> {
  songs = [...rows];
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
  knowVersion(version);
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
  setName = "Friday";
  serveEverything();
});

afterEach(async () => {
  fate = null;
  carry = null;
  for (const release of releases) release();
  // Closes the set, so the next test loads its own.
  useWorkspace.setState({ source: "demo", setId: null, graphId: null });
  await settled();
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
    expect(failures()).toEqual([
      "Could not add Song C to the set. The server said no. The 3 things you have done to it since are taken back as well.",
    ]);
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
    const answer = hold("applySetEdits", REFUSED);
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
    refuse("applySetEdits");
    await redo();

    expect(onScreen()).toBe("a b");
    expectAgreement();
    expect(state().past).toEqual([]);
    await redo();
    expect(onScreen()).toBe("b");
    expectAgreement();
  });
});

describe("the effects of a set that is read again", () => {
  /** Something about another song is lost, and what another window did there is found with it. */
  const readAgain = async () => {
    elsewhere(() => changeSong("item-b", { notes: "from another window" }));
    trim("b", 5);
    await settled();
    refuse("trimSetItem", missing("Set item"));
    trim("b", 6);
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
    const answer = hold("applySetEdits");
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

  it("goes with its effects when the server refuses it", async () => {
    await openAndRemove();
    refuse("applySetEdits");
    await undo();
    expect(onScreen()).toBe("b");
    expect(clipsOnScreen()).toEqual(["b@10"]);
    expectAgreement();
    await undo();
    expect(clipsOnServer()).toEqual(["a@10", "a@80", "b@10"]);
    expectAgreement();
  });

  it("is not said to be saved, nor left behind, until the server has all of it", async () => {
    await openAndRemove();
    const answer = hold("applySetEdits");
    state().undo();
    await flush();
    expect(clipsOnScreen()).toEqual(["a@10", "a@80", "b@10"]);
    expect(state().saveState).toBe("saving");
    const leave = { preventDefault: vi.fn() };
    warnBeforeLeaving(leave);
    expect(leave.preventDefault).toHaveBeenCalledOnce();
    await answer();
    await settled();
    expect(state().saveState).toBe("saved");
    warnBeforeLeaving(leave);
    expect(leave.preventDefault).toHaveBeenCalledOnce();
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

    // The move was refused, so that is not undone: the effect is back where it was.
    await undo();
    expect(onScreen()).toBe("a b");
    expect(clipsOnScreen()).toEqual(["a@10"]);
    expect(labels()).toEqual([]);
    expectAgreement();
    expect(failures()).toEqual(["Could not move the echo on Song B. The server said no."]);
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
  it("is on that song again, which stays because it would take the effect along", async () => {
    await openSet(["a", "b"], [clipOf()]);
    const answer = hold("updateSetEffect", REFUSED);
    effectsState().update(effectsState().effects[0]!.id, { setItemId: "item-b" });
    state().removeSetItem("item-a");
    await flush();
    await answer();
    await settled();
    expect(onServer()).toBe("a b");
    expect(clipsOnServer()).toEqual(["a@10"]);
    expectAgreement();
    expect(failures()).toEqual([
      "Could not move the echo on Song B. The server said no. What you have done to it since is taken back as well.",
    ]);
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
    const removal = hold("applySetEdits", REFUSED);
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
    elsewhere(() => dropSong("item-b"));
    effectsState().update(id, { setItemId: "item-b" });
    await settled();
    expect(clipsOnServer()).toEqual(["a@10"]);
    expect(clipsOnScreen()).toEqual(["a@10"]);
    expect(failures()[0]).toBe(
      "Could not move the echo on Song B: another window has taken Song B out of the set. The set is shown as it is there now. Do it again if you still want that.",
    );
    effectsState().update(id, { startSeconds: 20 });
    await settled();
    expect(clipsOnServer()).toEqual(["a@20"]);
    expect(arrived.filter((request) => request.startsWith("createSetEffect"))).toEqual([]);
  });
});

/** Every edit, and the request that it goes out as. */
const EDITS: [string, Request, () => unknown][] = [
  ["an add", "addSetItem", () => state().addTrackToSet("c")],
  ["a removal", "applySetEdits", () => state().removeSetItem("item-a")],
  ["a move", "reorderSetItem", () => state().reorderSet(0, 1)],
  ["a trim", "trimSetItem", () => trim("a", 8)],
  ["a split", "applySetEdits", () => state().splitSetItem("item-a", 60)],
  ["a new effect", "createSetEffect", () => effectsState().create(echo("item-a", 40))],
  [
    "a change to an effect",
    "updateSetEffect",
    () => effectsState().update(effectsState().effects[0]!.id, { startSeconds: 40 }),
  ],
  [
    "taking an effect out",
    "deleteSetEffect",
    () => effectsState().remove(effectsState().effects[0]!.id),
  ],
];

describe("an edit that nobody answers for", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** Done and not heard of, or never arrived; by a gateway's answer, or by none at all. */
  const ways: [string, (request: Request) => void][] = [
    ["done, and a gateway answered", (request) => garble(request)],
    ["not done, and a gateway answered", (request) => refuse(request, NOBODY_KNOWS)],
    ["done, and nobody answered", (request) => void hold(request)],
    ["not done, and nobody answered", (request) => void hold(request, NOBODY_KNOWS)],
  ];

  describe.each(ways)("%s", (_way, arrange) => {
    it.each(EDITS)("stays, and is sent again until it is saved: %s", async (_what, request, edit) => {
      await openSet(["a", "b"], [clipOf()]);
      const before = [onScreen(), clipsInHalves()];
      arrange(request);
      edit();
      const shown = [onScreen(), clipsInHalves()];
      expect(state().saveState).toBe("saving");
      await outlast();
      await vi.advanceTimersByTimeAsync(5_000);
      await settled();
      expect([onScreen(), clipsInHalves()]).toEqual(shown);
      expect(state().saveState).toBe("saved");
      expect(failures()).toEqual([]);
      expectAgreement();
      // Two at the most: what is sent again finds out itself whether it was done.
      expect(arrived.filter((one) => one !== "listSetEffects")).toHaveLength(2);

      await undo();
      expect([onScreen(), clipsInHalves()]).toEqual(before);
      expectAgreement();
      await redo();
      expect([onScreen(), clipsInHalves()]).toEqual(shown);
      expectAgreement();
    });
  });

  it("waits longer each time, and says all along that it is not saved", async () => {
    await openSet(["a", "b"]);
    const comeBack = goAway();
    state().splitSetItem("item-a", 60);
    const times: number[] = [];
    let count = 0;
    const start = Date.now();
    vi.mocked(setApi).applySetEdits.mockImplementation(async () => {
      times.push(Math.round((Date.now() - start) / 1000));
      count += 1;
      throw NOBODY_KNOWS;
    });
    for (let second = 0; second < 300; second += 1) {
      await vi.advanceTimersByTimeAsync(1_000);
      expect(state().saveState).not.toBe("saved");
    }
    expect(state().saveState).toBe("unsaved");
    expect(count).toBeLessThan(18);
    expect(times.slice(0, 6)).toEqual([0, 1, 3, 7, 15, 31]);
    expect(onScreen()).toBe("a[-60] a[60] b");
    expect(failures()).toEqual([]);

    comeBack();
    serveEverything();
    await vi.advanceTimersByTimeAsync(30_000);
    await settled();
    expect(state().saveState).toBe("saved");
    expectAgreement();
  });
});

describe("an edit that is taken back before a gateway has answered for it", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("is taken back on the server too: a trim", async () => {
    await openSet(["a", "b"]);
    const answer = hold("trimSetItem");
    held.push({ ...held.pop()!, instead: NOBODY_KNOWS });
    trim("a", 8);
    await flush();
    trim("a", null);
    await answer();
    await allSaved();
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
    await allSaved();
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
    const answer = hold("applySetEdits");
    const added = effectsState().createAll(
      [60, 70, 80].map((start) => echo("item-c", start)),
      "Paste",
    );
    expect(added).toHaveLength(3);
    await flush();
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

    it("are all made when they are moved on before the answer", async () => {
      await openThree();
      const answer = hold("applySetEdits");
      const both = pasteTwo();
      await flush();
      nudge(both);
      await answer();
      await expectBoth();
    });

    it("are none of them brought back by an undo when they were refused", async () => {
      await openThree();
      const song = "item-c";
      const answers = [hold("createSetEffect", REFUSED), hold("createSetEffect", REFUSED)];
      const second = effectsState().create(echo(song, 80))!;
      const first = effectsState().create(echo(song, 68))!;
      moveBy([first, second], 1);
      effectsState().removeAll([first, second]);
      state().undo();
      for (const answer of answers) await answer();
      await settled();
      expect(clipsOnServer()).toEqual(START);
      expectAgreement();
      expect(labels()).toEqual([]);
      expect(state().future).toEqual([]);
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

  it.each<[string, (ids: readonly string[]) => unknown, string]>([
    ["a move", (ids) => moveBy(ids, 5), "Could not move 3 effects, so all of them are back where they were."],
    ["a removal", (ids) => effectsState().removeAll(ids, "Cut"), "Could not cut 3 effects, so all of them are back."],
    [
      "a paste",
      () => effectsState().createAll([60, 70, 80].map((start) => echo("item-c", start)), "Paste"),
      "Could not paste 3 effects on Song C, so none of them was added.",
    ],
  ])("goes back whole when it is refused: %s", async (_what, edit, said) => {
    const ids = await openThree();
    refuse("applySetEdits");
    edit(ids);
    await settled();
    expect(clipsOnServer()).toEqual(START);
    expectAgreement();
    expect(labels()).toEqual([]);
    expect(arrived).toHaveLength(2);
    expect(failures()).toEqual([`${said} The server said no.`]);
    expect(state().saveState).toBe("saved");
  });

  it("says so when another window has removed one", async () => {
    const ids = await openThree();
    elsewhere(() => (clips = clips.slice(1)));
    moveBy(ids, 5);
    await settled();
    expect(clipsOnScreen()).toEqual(["a@30", "b@50"]);
    expectAgreement();
    expect(failures()).toEqual([
      "Could not move 3 effects: another window has removed an effect on Song A. The set is shown as it is there now. Do it again if you still want that.",
    ]);
  });

  it("takes back only itself: an edit made to one of them since stands", async () => {
    const [first, second, third] = await openThree();
    const refusal = hold("applySetEdits", REFUSED);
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
    const refusal = hold("applySetEdits", REFUSED);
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
    refuse("applySetEdits");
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

  it("keeps the step when an undo is refused", async () => {
    const ids = await openThree();
    moveBy(ids, 5);
    await settled();
    refuse("applySetEdits");
    state().undo();
    expect(clipsOnScreen()).toEqual(START);
    await settled();

    expect(clipsOnServer()).toEqual(["a@15", "a@35", "b@55"]);
    expectAgreement();
    expect(failures()).toEqual([
      "Could not undo Move 3 effects. The server said no. Nothing changed; Undo will try it again.",
    ]);
    await undo();
    expect(clipsOnServer()).toEqual(START);
    expectAgreement();
  });

  it("goes back whole when one of them was put on a song the server never added", async () => {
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

    expect(clipsOnServer()).toEqual(START);
    expectAgreement();
    expect(labels()).toEqual([]);
    expect(failures()).toEqual([
      "Could not add Song D to the set. The server said no. What you have done to it since is taken back as well.",
    ]);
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

