import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../lib/api.js";
import { soundingAt } from "../lib/playback/plan.js";
import * as setApi from "../lib/set-api.js";
import { MAX_EFFECTS_PER_SET, SetEditsError, type SetEdit } from "../lib/set-api.js";
import * as effectsApi from "../lib/set-effects-api.js";
import type { SetEffect } from "../lib/set-effects-api.js";
import { DEFAULT_PARAMS } from "../lib/set-effects.js";
import { TRACKS, type WorkspaceTrack } from "../lib/workspace-data.js";
import {
  contentsOf,
  editSetRow,
  nextMoment,
  onlyEdit,
  type SetRow,
  type SongRow,
} from "./fake-set-edits.js";
import { usePlayback } from "./playback.js";
import { useSetEffects, type NewEffect } from "./set-effects.js";
import {
  HISTORY_LIMIT,
  WRITE_LIMIT_MS,
  afterLastStep,
  hasOpenWork,
  historySettled,
  idNow,
  isStepOpen,
  onHistoryStep,
  setWritesSettled,
  useWorkspace,
  warnBeforeLeaving,
} from "./workspace.js";

// The random runs are long ones where the machine is busy.
vi.setConfig({ testTimeout: 60_000 });

vi.mock("../lib/set-effects-api.js", () => ({ listSetEffects: vi.fn() }));
vi.mock("../lib/set-api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof setApi>()),
  applySetEdits: vi.fn(),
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

/** A list by its one edit, or as `applySetEdits` when it has more or takes a song out. */
type Request =
  | Exclude<SetEdit["op"], "removeItem">
  | "applySetEdits"
  | "renameSet"
  | "listSetEffects";

let songs: SongRow[] = [];
let clips: SetEffect[] = [];
let version = 1;
let setName = "Friday";

let lacking: string[] = [];
let answered: NonNullable<SetRow["answered"]> = new Map();

const onIt = (): SetRow => ({ name: setName, version, songs, clips, lacking, answered });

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
/** Decides what becomes of a request nothing was arranged for. */
let fate: ((request: Request) => void) | null = null;
/** What every request and every read goes through while it is set, in place of all that. */
let carry: (<T>(request: Request | "getSet", work: () => T) => Promise<T>) | null = null;
/** Every request that arrived, in order. */
let arrived: string[] = [];

/** An answer: nothing was done. A 5xx says no such thing, see `NOBODY_KNOWS`. */
const REFUSED = new ApiError("The server said no.", 403); /** One that would be the same at any other time. */ const WRONG = new ApiError("The out point must be later", 422);
/** From a gateway that lost the server, which may have done what was asked. */
const NOBODY_KNOWS = new ApiError("Bad gateway.", 502);
/** Another window has deleted the set. */
const GONE = new SetEditsError("Set not found", 404, "not-found", null, null, null);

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

/** Has the next request of this kind done, and answered as if it might not have been. */
const garble = (request: Request, instead: Error = NOBODY_KNOWS) =>
  void held.push({ request, refusal: null, reply: Promise.resolve(), instead });

async function serve<T>(request: Request, about: string, work: () => T): Promise<T> {
  arrived.push(`${request} ${about}`.trim());
  return reply(request, work);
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

/** What a list of one edit is about. */
const aboutOf = (edit: SetEdit): string => {
  if (edit.op === "addItem") return edit.item.trackId;
  if (edit.op === "addEffect") return edit.effect.setItemId as string;
  return ("itemId" in edit ? edit.itemId : edit.effectId) as string;
};

function serveEverything(): void {
  const sets = vi.mocked(setApi);
  const effects = vi.mocked(effectsApi);
  sets.applySetEdits.mockImplementation((id, key, edits) => {
    const one = onlyEdit(edits);
    const kind = (one?.op ?? "applySetEdits") as Request;
    const about = one === null ? edits.map(({ op }) => op).join() : aboutOf(one);
    return serve(kind, about, () => {
      const { set, answer } = editSetRow(id, onIt(), key, edits);
      ({ version } = set);
      answered = set.answered!;
      songs = [...set.songs];
      clips = [...set.clips];
      return answer;
    });
  });
  sets.renameSet.mockImplementation((id, name) =>
    serve("renameSet", name, () => {
        setName = name;
        version += 1;
        return { id, name } as never;
    }),
  );

  // What has been given up on is read again. The test's own fate is for edits.
  sets.getSet.mockImplementation(async (id) => {
    // The other set is empty, and nothing here edits it.
    const read = () =>
      contentsOf(id, id === "s1" ? onIt() : { name: "Saturday", version: 1, songs: [], clips: [] });
    if (carry !== null) return carry("getSet", read) as never;
    return read() as never;
  });

  effects.listSetEffects.mockImplementation((id) =>
    serve("listSetEffects", "", () => (id === "s1" ? [...clips] : [])),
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
  clips.map((clip) => `${songs.find(({ id }) => id === clip.setItemId)!.trackId}@${clip.startSeconds}`).sort();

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
  fate = null;
  carry = null;
  arrived = [];
  setName = "Friday";
  lacking = [];
  answered = new Map();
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
        const answer = hold("addItem");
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
        const answer = hold("addItem");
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
    const answer = hold("addItem", REFUSED);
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
      "Could not add Song C to the set. The server said no. The 3 things you have done to it since are taken back as well: trim Song C, add the echo to Song C and move Song C in the set.",
    ]);
    expect(labels()).toEqual(["Trim Song B"]);
  });

  it("waits to undo an add until there is a row to delete", async () => {
    await openSet(["a", "b"]);
    const answer = hold("addItem");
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
    const answer = hold("updateItem", REFUSED);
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
    const answer = hold("addItem", REFUSED);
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
    const answer = hold("moveItem", REFUSED);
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
    const answer = hold("moveItem", REFUSED);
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
    const answer = hold("moveItem", REFUSED);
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
    const answer = hold("moveItem", REFUSED);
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
    const answer = hold("updateEffect", REFUSED);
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
    const answer = hold("moveItem", REFUSED);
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

  it("keeps the way back of an effect moved twice at once, when the first move and a removal are refused", async () => {
    await openSet(["a", "b", "c"], [clipOf()]);
    const [{ id }] = effectsState().effects as [SetEffect];
    const move = hold("updateEffect", REFUSED);
    const removal = hold("applySetEdits", REFUSED);
    effectsState().update(id, { setItemId: "item-b", startSeconds: 61 });
    effectsState().update(id, { setItemId: "item-c", startSeconds: 19 });
    state().removeSetItem("item-c");
    await flush();
    await move();
    await removal();
    await settled();
    expect(onScreen()).toBe("a b c");
    expect(clipsOnServer()).toEqual(["c@19"]);
    expectAgreement();
    expect(labels()).toEqual(["Move Echo to Song C"]);

    await undo();
    expect(clipsOnServer()).toEqual(["a@10"]);
    expectAgreement();
  });

  it("puts every song where it was, one step at a time, past a move that was made while one was gone", async () => {
    await openSet(["d", "a", "b"]);
    const answer = hold("applySetEdits", REFUSED);
    state().removeSetItem("item-b");
    state().reorderSet(1, 0);
    state().removeSetItem("item-d");
    expect(onScreen()).toBe("a");
    await answer();
    await settled();
    expect(onScreen()).toBe("a b");
    expectAgreement();

    await undo();
    expect(onScreen()).toBe("a d b");
    await undo();
    expect(onScreen()).toBe("d a b");
    expectAgreement();
    expect(labels()).toEqual([]);
  });

  it("leaves no ghost when it was putting a song back", async () => {
    await openSet(["a", "b", "c"]);
    state().removeSetItem("item-b");
    await settled();
    const answer = hold("addItem", REFUSED);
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
  /** What another window did to another song is read with the answer to an edit of it here. */
  const readAgain = async () => {
    elsewhere(() => changeSong("item-b", { notes: "from another window" }));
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

  it.each<[string, () => void]>([
    ["could not be read", () => refuse("listSetEffects")],
    ["are still being read", () => void hold("listSetEffects")],
  ])("is not kept waiting when they %s, and an undo brings them all back", async (_why, arrange) => {
    arrange();
    await openSet(["a", "b"], onA());
    state().removeSetItem("item-a");
    await settled();
    expect(onScreen()).toBe("b");
    expect(onServer()).toBe("b");

    await undo();
    expect(onScreen()).toBe("a b");
    expect(clipsOnServer()).toEqual(["a@10", "a@50", "b@10"]);
  });

  it.each<[string, boolean]>([
    ["the answer to another edit", false],
    ["their own read", true],
  ])("takes them along when it waits, and they are heard of by %s", async (_what, isReadFirst) => {
    const read = hold("listSetEffects");
    await openSet(["a", "b", "c"], onA());
    const answer = hold("updateItem");
    trim("c", 5);
    state().removeSetItem("item-a");
    await flush();
    if (isReadFirst) await read();
    await answer();
    await settled();
    expect(effectsState().status).toBe("ready");
    expect(onScreen()).toBe("b c[5]");
    expectAgreement();
    // What is read by now is older than that.
    await read();
    expectAgreement();
    expect(state().messages.some(({ message }) => /nother window/.test(message))).toBe(false);
    await undo();
    expect(onScreen()).toBe("a b c[5]");
    expect(clipsOnServer()).toEqual(["a@10", "a@50", "b@10"]);
    expectAgreement();
  });

  it("does not take along what another window has put on a song that was added here", async () => {
    refuse("listSetEffects");
    await openSet(["a"], []);
    state().addTrackToSet("b");
    await settled();
    elsewhere(() => void (clips = [clipOf({ setItemId: songs[1]!.id })]));
    await undo();
    expect(onScreen()).toBe("a b");
    expect(clipsOnServer()).toEqual(["b@10"]);
    expectAgreement();
    expect(failures()).toEqual([
      "Could not undo Add Song B to the set: another window has put an effect on Song B since. The set is shown as it is there now. It can no longer be undone.",
    ]);
  });

  it("keeps them for an undo that is pressed before the answer is there", async () => {
    refuse("listSetEffects");
    await openSet(["a", "b"], onA());
    const answer = hold("applySetEdits");
    state().removeSetItem("item-a");
    await flush();
    state().undo();
    await flush();
    expect(onScreen()).toBe("b");
    await answer();
    await settled();
    expect(onScreen()).toBe("a b");
    expect(clipsOnServer()).toEqual(["a@10", "a@50", "b@10"]);
  });

  it("does the same for a removal that a redo makes", async () => {
    await openSet(["a", "b"], onA());
    state().removeSetItem("item-a");
    await settled();
    await undo();
    useSetEffects.setState({ status: "failed" });
    await redo();
    expect(onServer()).toBe("b");
    await undo();
    expect(clipsOnServer()).toEqual(["a@10", "a@50", "b@10"]);
  });
});

describe("an effect still being saved when its song is taken out and put back", () => {
  it("is on the new row, whatever the late answer says", async () => {
    await openSet(["a", "b"], [clipOf()]);
    const answer = hold("updateEffect");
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
    const answer = hold("addEffect");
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
    const answer = hold("updateEffect", REFUSED);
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
    const answer = hold("addEffect", REFUSED);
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
    const answer = hold("updateEffect", REFUSED);
    effectsState().update(effectsState().effects[0]!.id, { setItemId: "item-b" });
    state().removeSetItem("item-a");
    await flush();
    await answer();
    await settled();
    expect(onServer()).toBe("a b");
    expect(clipsOnServer()).toEqual(["a@10"]);
    expectAgreement();
    expect(failures()).toEqual([
      "Could not move the echo on Song B. The server said no. What you have done to it since is taken back as well: remove Song A from the set.",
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
    const answer = hold("addItem", REFUSED);
    state().addTrackToSet("c");
    const id = moveToC();
    await flush();
    effectsState().update(id, { startSeconds: 12 });
    await answer();
    await settled();

    expect(clipsOnServer()).toEqual(["a@10"]);
    expectAgreement();
    expect(arrived.filter((request) => request.startsWith("removeEffect"))).toEqual([]);
  });

  it("does so when the refused song was one an undo was putting back", async () => {
    await openSet(["a", "b", "c"], [clipOf()]);
    state().removeSetItem("item-c");
    await settled();
    const answer = hold("addItem", REFUSED);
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
    const answer = hold("addItem", REFUSED);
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
    const added = hold("addItem", REFUSED);
    const slow = hold("addEffect", REFUSED);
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
    const move = hold("updateEffect", REFUSED);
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
      "Could not move the echo on Song B: another window has taken Song B out of the set. The set is shown as it is there now.",
    );
    effectsState().update(id, { startSeconds: 20 });
    await settled();
    expect(clipsOnServer()).toEqual(["a@20"]);
    expect(arrived.filter((request) => request.startsWith("addEffect"))).toEqual([]);
  });
});

/** Every edit, and the request that it goes out as. */
const EDITS: [string, Request, () => unknown][] = [
  ["an add", "addItem", () => state().addTrackToSet("c")],
  ["a removal", "applySetEdits", () => state().removeSetItem("item-a")],
  ["a move", "moveItem", () => state().reorderSet(0, 1)],
  ["a trim", "updateItem", () => trim("a", 8)],
  ["a split", "applySetEdits", () => state().splitSetItem("item-a", 60)],
  ["a new effect", "addEffect", () => effectsState().create(echo("item-a", 40))],
  [
    "a change to an effect",
    "updateEffect",
    () => effectsState().update(effectsState().effects[0]!.id, { startSeconds: 40 }),
  ],
  [
    "taking an effect out",
    "removeEffect",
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

describe("a request that gets there after it was sent again", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** The next request of this kind is on its way until the returned function is called. */
  const delay = (request: Request) => {
    const arrive = hold(request);
    held.push({ ...held.pop()!, isOnItsWay: true });
    return arrive;
  };
  const both = () => [...songs, ...clips];

  it.each(EDITS)("does nothing any more: %s", async (_what, request, edit) => {
    await openSet(["a", "b"], [clipOf()]);
    const arrive = delay(request);
    edit();
    await outlast();
    await vi.advanceTimersByTimeAsync(5_000);
    await settled();
    expect(state().saveState).toBe("saved");
    // Not even when what it did has been undone since.
    await undo();
    const [were, count] = [both(), version];
    await arrive();
    await settled();
    expect(both()).toEqual(were);
    expect(version).toBe(count);
    expectAgreement();
    expect(failures()).toEqual([]);
  });

  it.each(EDITS)("is the one that counts when the others got lost: %s", async (_what, request, edit) => {
    await openSet(["a", "b"], [clipOf()]);
    const before = clipsInHalves();
    const arrive = delay(request);
    refuse(request, NOBODY_KNOWS);
    edit();
    const shown = [onScreen(), clipsInHalves()];
    await outlast();
    await arrive();
    const count = version;
    await allSaved();
    expect(version).toBe(count);
    expect([onScreen(), clipsInHalves()]).toEqual(shown);
    expectAgreement();
    // By the ids that the first one has given.
    await undo();
    expect(onScreen()).toBe("a b");
    expect(clipsInHalves()).toEqual(before);
    expectAgreement();
    expect(failures()).toEqual([]);
  });

  it("is not heard of in another set that is open by then", async () => {
    await openSet(["a", "b"], [clipOf()]);
    const answer = hold("updateItem");
    trim("a", 5);
    await outlast();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await state().switchSet("s2")).toBe(true);
    const { set, messages } = state();
    await answer();
    await settled();
    expect(state()).toMatchObject({ setId: "s2", set, messages, saveState: "saved" });
    expect(await state().switchSet("s1")).toBe(true);
    expect(onScreen()).toBe("a[5] b");
    await settled();
    expectAgreement();
  });

  it("is looked into when it was a new name for a set that is not open any more", async () => {
    await openSet(["a", "b"]);
    const arrive = delay("renameSet");
    void state().renameSet("Late set");
    await outlast();
    await settled();
    expect(state().set.name).toBe("Friday");
    expect(await state().switchSet("s2")).toBe(true);
    await arrive();
    expect(state().set.name).toBe("Saturday");
    expect(await state().switchSet("s1")).toBe(true);
    await settled();
    expect(state().set.name).toBe("Late set");
    expect(state().saveState).toBe("saved");
  });
});

describe("an edit that is taken back before a gateway has answered for it", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("is taken back on the server too: a trim", async () => {
    await openSet(["a", "b"]);
    const answer = hold("updateItem");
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
    const answer = hold("updateEffect");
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
    const made = hold("addEffect", REFUSED);
    const id = effectsState().create(echo("item-b", 13))!;
    await flush();
    const added = hold("addItem", REFUSED);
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
    const added = hold("addEffect");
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
      const added = hold("addItem");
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
      const answers = [hold("addEffect", REFUSED), hold("addEffect", REFUSED)];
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
    const newer = hold("updateEffect", REFUSED);
    moveBy([second], 20);
    await flush();
    await refusal();
    await newer();
    await settled();

    expect(clipsOnScreen()).toEqual(START);
    expectAgreement();
    expect(labels()).toEqual([]);
    expect(failures()).toEqual([
      "Could not make 2 of your changes: move 3 effects and move the echo on Song A. The server said no.",
    ]);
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
    const answer = hold("addItem", REFUSED);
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
      "Could not add Song D to the set. The server said no. What you have done to it since is taken back as well: move 2 effects.",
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

/** What the server was asked for, but for reading. */
const requests = () => arrived.filter((one) => one !== "listSetEffects" && one !== "getSet");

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

  it("takes what is in hand along when the second half gets its row", async () => {
    await openOne();
    const answer = hold("applySetEdits");
    split();
    await flush();
    const [, , after, elsewhere] = effectsState().effects;
    effectsState().tryOut({ ...after!, durationSeconds: 20 }, [elsewhere!]);
    expect(after!.setItemId).toBe(state().set.items[1]!.id);
    await answer();
    await settled();
    const { trial, trialOthers } = effectsState();
    expect(trial).toMatchObject({ id: after!.id, durationSeconds: 20 });
    expect(trial!.setItemId).toBe(songs[1]!.id);
    expect(trialOthers).toEqual([elsewhere]);
    effectsState().tryOut(null);
    expectSplit();
  });

  it("is one step and one request, there and back", async () => {
    await openOne();
    split();
    await settled();
    expect(requests()).toHaveLength(1);
    await undo();
    expectWhole();
    expect(labels()).toEqual([]);
    expect(requests()).toHaveLength(2);
    await redo();
    expectSplit();
    expect(requests()).toHaveLength(3);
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

  it("goes with a song that the server would not add, both halves of it", async () => {
    await openSet(["b"], [clipOf({ setItemId: "item-b" })]);
    const answer = hold("addItem", REFUSED);
    state().addTrackToSet("a", 0);
    // One made on it, and one that was brought from another song.
    effectsState().create(echo(itemOf("a").id, 50));
    effectsState().update(effectsState().effects[0]!.id, { setItemId: itemOf("a").id });
    split();
    state().trimSetItem(state().set.items[1]!.id, { inSeconds: 60, outSeconds: 100 });
    await answer();
    await settled();

    expect(onScreen()).toBe("b");
    expect(clipsOnScreen()).toEqual(["b@10"]);
    expectAgreement();
    expect(labels()).toEqual([]);
    expect(failures()).toEqual([
      "Could not add Song A to the set. The server said no. The 4 things you have done to it since are taken back as well: add the echo to Song A, move the echo on Song A, split Song A and trim Song A.",
    ]);
    expect(state().saveState).toBe("saved");
  });

  it("is one clip again when the server refuses it, and says how to try again", async () => {
    await openOne();
    refuse("applySetEdits");
    split();
    await settled();

    expectWhole();
    expect(labels()).toEqual([]);
    expect(state().future).toEqual([]);
    expect(requests()).toHaveLength(1);
    expect(failures()).toEqual([
      "Could not split Song A, so it is one clip again. The server said no. Press S again to split.",
    ]);
    split();
    await settled();
    expectSplit();
    // It has worked by now, so what was said of the first try is taken down.
    expect(failures()).toEqual([]);
  });

  it("stays as it was when a step over it is refused, and can be stepped over after that", async () => {
    await openOne();
    split();
    await settled();
    refuse("applySetEdits");
    await undo();
    expectSplit();
    expect(labels()).toEqual(["Split Song A"]);
    expect(failures()).toEqual([
      "Could not undo Split Song A. The server said no. Nothing changed; Undo will try it again.",
    ]);
    await undo();
    expectWhole();
    expect(failures()).toEqual([]);

    refuse("applySetEdits");
    await redo();
    expectWhole();
    expect(labels()).toEqual([]);
    await redo();
    expectSplit();
  });

  it("takes along what was done to its halves when it is refused, and nothing else", async () => {
    await openOne();
    const answer = hold("applySetEdits", REFUSED);
    split();
    state().trimSetItem(state().set.items[1]!.id, { inSeconds: 70, outSeconds: null });
    effectsState().create(echo(state().set.items[1]!.id, 90));
    trim("b", 5);
    await flush();
    await answer();
    await settled();

    expect(onScreen()).toBe("a b[5]");
    expect(clipsInHalves()).toEqual(WHOLE);
    expectAgreement();
    expect(labels()).toEqual(["Trim Song B"]);
    expect(failures()).toEqual([
      "Could not split Song A, so it is one clip again. The server said no. The 2 things you have done to it since are taken back as well: trim Song A and add the echo to Song A. Press S again to split.",
    ]);
  });

  it("is not begun before the effects are known", async () => {
    const answer = hold("listSetEffects");
    await openOne();
    expect(split()).toBeNull();
    expect(failures()).toEqual([
      "This set's effects are still loading — try again in a moment.",
    ]);
    await answer();
    split();
    await settled();
    expectSplit();
  });

  it("works in the demo, where there is no server", async () => {
    await openOne();
    useWorkspace.setState({ source: "demo" });
    split();
    expect(onScreen()).toBe("a[-60] a[60] b");
    // And so does joining the two again, and every step over it.
    join();
    expect(onScreen()).toBe("a b");
    state().undo();
    expect(onScreen()).toBe("a[-60] a[60] b");
    state().redo();
    expect(onScreen()).toBe("a b");
    state().undo();
    state().undo();
    expect(onScreen()).toBe("a b");
    expect(requests()).toEqual([]);
  });
});

/** One song in two parts, with notes on both, and an effect that was cut with it at 60. */
const openParts = (over: Partial<SongRow> = {}) =>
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

describe("two parts of a song joined", () => {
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

  it("is one step and one request, there and back, and gives back the very same two parts", async () => {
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
    expect(requests()).toHaveLength(5);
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

  it("is not undone from under an effect put on it since", async () => {
    await openParts();
    const answer = hold("applySetEdits");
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

  it.each<[string, Partial<SongRow>]>([
    ["when they do not meet", { inSeconds: 70 }],
    ["when they are not of one song", { trackId: "c" }],
    ["when the second is the whole song", { inSeconds: null }],
  ])("is not begun, and nothing is sent, %s", async (_when, over) => {
    await openParts(over);
    const before = onScreen();
    expect(join()).toBe(false);
    expect(onScreen()).toBe(before);
    expect(requests()).toEqual([]);
    expect(failures()).toEqual([]);
  });

  it("is not begun with another song between them, nor before the effects are known", async () => {
    await openParts();
    state().reorderSet(2, 1);
    await settled();
    expect(state().joinSetItems("part-1", "part-2")).toBe(false);
    await undo();
    useSetEffects.setState({ status: "failed" });
    expect(join()).toBe(false);
    expect(failures()).toEqual(["This set's effects are still loading — try again in a moment."]);
    expect(onScreen()).toBe("a[-60] a[60] b");
  });

  it("is in two parts still when the server refuses it, or a step over it", async () => {
    await openParts();
    refuse("applySetEdits");
    join();
    await settled();
    expectParts();
    expect(labels()).toEqual([]);
    expect(failures()).toEqual([
      "Could not join Song A, so it is still in two parts. The server said no. Press J again to join.",
    ]);
    join();
    await settled();
    expectJoined();
    expect(failures()).toEqual([]);

    refuse("applySetEdits");
    await undo();
    expectJoined();
    await undo();
    expectParts();
    refuse("applySetEdits");
    await redo();
    expectParts();
    await redo();
    expectJoined();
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
    const RINGING = { id: "ringing", startSeconds: 80, durationSeconds: 20 };
    const openHeard = () =>
      openRows(
        [
          { ...wholeRow("a"), id: "part-1", outSeconds: 60 },
          { ...wholeRow("a"), id: "part-2", inSeconds: 60 },
          wholeRow("b"),
        ],
        [clipOf({ ...RINGING, setItemId: "part-2" })],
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
      await openRows([wholeRow("a"), wholeRow("b")], [clipOf(RINGING)]);
      always(await heard(() => state().splitSetItem("item-a", 60)));
      always(await heard(() => state().undo()));
      always(await heard(() => state().redo()));
    });

    it("is in every plan of a join that is refused, and stays selected", async () => {
      await openHeard();
      effectsState().selectEffect("ringing");
      const selected: string[] = [];
      const stop = useSetEffects.subscribe((now) => selected.push(now.selectedEffectIds.join()));
      refuse("applySetEdits");
      always(await heard(join));
      expect(onScreen()).toBe("a[-60] a[60] b");
      always(await heard(join));
      always(await heard(() => state().undo()));
      stop();
      expect(new Set(selected)).toEqual(new Set(["ringing"]));
      expectAgreement();
    });
  });
});

describe("a split, a join or an undo when another window has changed the set", () => {
  type There = "part-1" | "part-2";
  const changes: [string, There, string, (id: There) => void][] = [
    ["an effect on the second part", "part-2", "put an effect on the second part of Song A since", (id) => void (clips = [...clips, clipOf({ setItemId: id, startSeconds: 100 })])],
    ["an effect gone from it", "part-2", "removed an effect on the second part of Song A", (id) => void (clips = clips.filter((clip) => clip.setItemId !== id || clip.startSeconds !== 80))],
    ["another end of it", "part-2", "trimmed the second part of Song A since", (id) => changeSong(id, { outSeconds: 200 })],
    ["other notes on it", "part-2", "changed the notes on the second part of Song A since", (id) => changeSong(id, { notes: "out on the last break" })],
    ["no second part", "part-2", "taken the second part of Song A out of the set", dropSong],
    ["another start of the first part", "part-1", "trimmed the first part of Song A since", (id) => changeSong(id, { inSeconds: 12 })],
    ["other notes on the first", "part-1", "changed the notes on the first part of Song A since", (id) => changeSong(id, { notes: "in late" })],
    ["no first part", "part-1", "taken the first part of Song A out of the set", dropSong],
    ["a song between them", "part-1", "changed what comes after the first part of Song A since", () => void (songs = songs.toSpliced(1, 0, { ...wholeRow("c"), id: "theirs" }))],
  ];

  it.each(changes)("joins nothing with %s, shows it, and says whose it is", async (_what, id, did, change) => {
    await openParts();
    elsewhere(() => change(id));
    const [theirs, theirClips] = [onServer(), [...clips]];
    join();
    await settled();
    expect(onServer()).toBe(theirs);
    expect(clips).toEqual(theirClips);
    expectAgreement();
    expect(state().saveState).toBe("saved");
    expect(labels()).toEqual([]);
    const canStill = partsThatMeet().length > 0;
    expect(failures()).toEqual([
      `Could not join Song A: another window has ${did}. The set is shown as it is there now.${canStill ? " Press J again to join." : ""}`,
    ]);
    if (!canStill) return;
    expect(join()).toBe(true);
    await settled();
    expect(partsThatMeet()).toEqual([]);
    expectAgreement();
    expect(failures()).toEqual([]);
  });

  it.each(changes.slice(0, 4))("does not redo a join over %s, nor offers it again", async (_what, id, did, change) => {
    await openParts();
    join();
    await settled();
    await undo();
    const second = state().set.items[1]!.id as There;
    elsewhere(() => change(id === "part-2" ? second : id));
    const theirs = [...songs];
    await redo();
    expect(songs).toEqual(theirs);
    expectAgreement();
    expect(state().future).toEqual([]);
    expect(failures()).toEqual([
      expect.stringMatching(new RegExp(`^Could not redo Join Song A: another window has ${did}\\..*can no longer be redone\\.$`)),
    ]);
  });

  it.each<[string, () => void]>([
    ["an effect", () => void (clips = [...clips, clipOf({ setItemId: "part-1", startSeconds: 100 })])],
    ["notes", () => changeSong("part-1", { notes: "all of it" })],
    ["a trim", () => changeSong("part-1", { outSeconds: 100 })],
  ])("does not undo a join over %s of another window", async (_what, change) => {
    await openParts();
    join();
    await settled();
    elsewhere(change);
    const theirs = [...songs];
    await undo();
    expect(songs).toEqual(theirs);
    expectAgreement();
    expect(failures()).toHaveLength(1);
    expect(failures()[0]).toMatch(/^Could not undo Join Song A: another window has /);
  });

  it("does not undo a join over the move of an effect that was past the end of the first part", async () => {
    await openParts();
    effectsState().create(echo("part-1", 90));
    await settled();
    const past = clips.at(-1)!.id;
    join();
    await settled();
    elsewhere(() => changeClip(past, { startSeconds: 200 }));
    const theirs = [...clips];
    await undo();
    expect(onScreen()).toBe("a b");
    expect(clips).toEqual(theirs);
    expectAgreement();
    expect(failures()).toEqual([
      "Could not undo Join Song A: another window has changed an effect on Song A since. The set is shown as it is there now. It can no longer be undone. Undo cannot take back your earlier changes to that part.",
    ]);
  });

  it("does not undo a split over the move of the second half of an effect", async () => {
    await openSet(["a", "b"], [clipOf({ startSeconds: 55, durationSeconds: 10 })]);
    state().splitSetItem("item-a", 60);
    await settled();
    elsewhere(() => changeClip(clips.at(-1)!.id, { startSeconds: 100 }));
    const theirs = [...clips];
    await undo();
    expect(onScreen()).toBe("a[-60] a[60] b");
    expect(clips).toEqual(theirs);
    expectAgreement();
    expect(failures()).toEqual([
      "Could not undo Split Song A: another window has changed an effect on the second part of Song A since. The set is shown as it is there now. It can no longer be undone.",
    ]);
  });

  it("does not take away what another window has put on a second half, by an undo", async () => {
    await openSet(["a", "b"]);
    state().splitSetItem("item-a", 60);
    await settled();
    const half = songs[1]!.id;
    elsewhere(() => void (clips = [...clips, clipOf({ setItemId: half, startSeconds: 100 })]));
    await undo();
    expect(onScreen()).toBe("a[-60] a[60] b");
    expect(clipsOnScreen()).toEqual(["a@100"]);
    expectAgreement();
    expect(labels()).toEqual([]);
    expect(failures()).toEqual([
      "Could not undo Split Song A: another window has put an effect on the second part of Song A since. The set is shown as it is there now. It can no longer be undone.",
    ]);
  });

  it("puts a removed song back beside what another window has done", async () => {
    await openSet(["a", "b", "c"], [clipOf({ setItemId: "item-b" })]);
    state().removeSetItem("item-b");
    await settled();
    elsewhere(() => {
      changeSong("item-a", { inSeconds: 9 });
      songs = [...songs, { ...wholeRow("d"), id: "theirs" }];
    });
    await undo();
    expect(onScreen()).toBe("a[9] b c d");
    expect(clipsOnServer()).toEqual(["b@10"]);
    expectAgreement();
    expect(failures()).toEqual([]);
  });

  it("closes a set that another window has deleted", async () => {
    await openParts();
    refuse("applySetEdits", GONE);
    join();
    await settled();
    expect(state().setId).toBeNull();
    expect(failures()).toEqual([
      "Friday is no longer there: it has been deleted, so it was closed. Open another set, or create one.",
    ]);
  });
});

describe("one edit when another window has changed the set", () => {
  const insert = (at: number) => () => void (songs = songs.toSpliced(at, 0, { ...wholeRow("d"), id: "theirs" }));
  const toTheEnd = (id: string) => () => {
    const row = songs.find((song) => song.id === id)!;
    songs = [...songs.filter((song) => song !== row), row];
  };
  const wetter = { ...DEFAULT_PARAMS.echo, feedback: 0.7 };
  const clip = () => effectsState().effects[0]!.id;
  const change = (patch: Partial<SetEffect>) => () => void effectsState().update(clip(), patch);
  const open = () =>
    openSet(["a", "b", "c"], [clipOf({ id: "clip-1" }), clipOf({ setItemId: "item-c", startSeconds: 30 })]);

  const refused: [string, () => unknown, () => void, string, string][] = [
    ["a trim of a song it has trimmed", () => trim("a", 5), () => changeSong("item-a", { outSeconds: 200 }), "trim Song A", "trimmed Song A since"],
    ["a move to where it has put a song", () => state().reorderSet(0, 1), insert(2), "move Song A in the set", "changed the order of the songs there since"],
    ["a move to behind a song it has taken out", () => state().reorderSet(0, 1), () => dropSong("item-b"), "move Song A in the set", "taken Song B out of the set"],
    ["a move to before a song it has taken out", () => state().reorderSet(0, 1), () => dropSong("item-c"), "move Song A in the set", "taken Song C out of the set"],
    ["a move of a song it has moved", () => state().reorderSet(0, 1), toTheEnd("item-a"), "move Song A in the set", "changed what comes after Song A since"],
    ["a song added where it has put one", () => state().addTrackToSet("e", 1), insert(1), "add Song E to the set", "changed the order of the songs there since"],
    ["a song added to an end that is another", () => state().addTrackToSet("e"), insert(3), "add Song E to the set", "changed the order of the songs there since"],
    ["a move of an effect it has moved", change({ startSeconds: 40 }), () => changeClip("clip-1", { startSeconds: 90 }), "move the echo on Song A", "changed an effect on Song A since"],
    ["a setting of an effect it has set", change({ params: wetter }), () => changeClip("clip-1", { params: { ...wetter, feedback: 0.2 } }), "change the echo on Song A", "changed an effect on Song A since"],
    ["the removal of an effect it has moved", () => effectsState().remove(clip()), () => changeClip("clip-1", { startSeconds: 90 }), "remove the echo from Song A", "changed an effect on Song A since"],
    ["an effect added to a song it has trimmed", () => effectsState().create(echo("item-b", 20)), () => changeSong("item-b", { inSeconds: 100 }), "add the echo to Song B", "trimmed Song B since"],
    ["an effect moved to a song it has trimmed", change({ setItemId: "item-b", startSeconds: 20 }), () => changeSong("item-b", { inSeconds: 100 }), "move the echo on Song B", "trimmed Song B since"],
    ["a split before an effect it has moved", () => state().splitSetItem("item-a", 60), () => changeClip("clip-1", { startSeconds: 90 }), "split Song A", "changed an effect on Song A since"],
  ];
  it.each(refused)("writes over nothing: %s", async (_what, edit, theirs, attempt, did) => {
    await open();
    elsewhere(theirs);
    const were = [...songs, ...clips];
    edit();
    await settled();
    expect(requests()).toHaveLength(1);
    expect([...songs, ...clips]).toEqual(were);
    expectAgreement();
    expect(labels()).toEqual([]);
    expect(failures()).toHaveLength(1);
    expect(failures()[0]).toContain(
      `Could not ${attempt}: another window has ${did}. The set is shown as it is there now.`,
    );
  });

  const kept: [string, () => unknown, () => void, string][] = [
    ["a trim", () => trim("a", 5), () => changeSong("item-a", { inSeconds: 9 }), "trimmed Song A since"],
    ["a move, of the song", () => state().reorderSet(0, 1), toTheEnd("item-a"), "changed what comes after Song A since"],
    ["a move, of the songs at its old place", () => state().reorderSet(0, 1), insert(0), "changed the order of the songs there since"],
    ["a song that was added", () => state().addTrackToSet("e"), () => void (clips = [...clips, clipOf({ setItemId: songs.at(-1)!.id })]), "put an effect on Song E since"],
    ["a move of an effect", change({ startSeconds: 40 }), () => changeClip("clip-1", { startSeconds: 90 }), "changed an effect on Song A since"],
    ["an effect that was added", () => effectsState().create(echo("item-b", 20)), () => changeClip(clips.at(-1)!.id, { startSeconds: 90 }), "changed an effect on Song B since"],
    ["an effect that was removed", () => effectsState().remove(clip()), () => dropSong("item-a"), "taken Song A out of the set"],
  ];
  it.each(kept)("writes over nothing with an undo of %s", async (_what, edit, theirs, did) => {
    await open();
    edit();
    await settled();
    elsewhere(theirs);
    const were = [...songs, ...clips];
    await undo();
    expect([...songs, ...clips]).toEqual(were);
    expectAgreement();
    expect(failures()).toHaveLength(1);
    expect(failures()[0]).toMatch(new RegExp(`^Could not undo .*: another window has ${did}\\. The set is shown as it is there now\\.`));
    // And it is not in the way of anything.
    await undo();
    expect(labels()).toEqual([]);
  });

  const together: [string, () => unknown, () => void, string, string[]][] = [
    ["a trim, and notes and another trim", () => trim("a", 5), () => (changeSong("item-a", { notes: "theirs" }), changeSong("item-b", { inSeconds: 9 })), "a[5] b[9] c", ["a@10", "c@30"]],
    ["a move, and a song at the end", () => state().reorderSet(0, 1), insert(3), "b a c d", ["a@10", "c@30"]],
    ["a song added, and one taken out", () => state().addTrackToSet("e", 1), () => dropSong("item-c"), "a e b", ["a@10"]],
    ["an effect moved, and set", change({ startSeconds: 40 }), () => changeClip("clip-1", { params: wetter }), "a b c", ["a@40", "c@30"]],
    ["an effect set, and moved", change({ params: wetter }), () => changeClip("clip-1", { startSeconds: 90 }), "a b c", ["a@90", "c@30"]],
  ];
  it.each(together)("goes with what that has done elsewhere: %s", async (_what, edit, theirs, order, effects) => {
    await open();
    elsewhere(theirs);
    edit();
    await settled();
    expect(onServer()).toBe(order);
    expect(clipsOnServer()).toEqual(effects);
    expectAgreement();
    expect(labels()).toHaveLength(1);
    expect(failures()).toEqual([]);
    expect(state().messages.map(({ message }) => message)).toContain(
      "Another window has changed the set too, so it is shown as it is there now.",
    );
  });

  it("puts a song back with its effects as they were when it was taken out", async () => {
    await open();
    elsewhere(() => {
      changeClip("clip-1", { startSeconds: 90, params: wetter });
      changeSong("item-b", { inSeconds: 9 });
    });
    state().removeSetItem("item-a");
    await settled();
    expect(onScreen()).toBe("b[9] c");
    await undo();
    expect(onScreen()).toBe("a b[9] c");
    expect(clipsOnServer()).toEqual(["a@90", "c@30"]);
    expect(clips.some(({ params }) => JSON.stringify(params) === JSON.stringify(wetter))).toBe(true);
    expectAgreement();
    await redo();
    expect(onScreen()).toBe("b[9] c");
    expectAgreement();
  });
});

describe("a set that another window deletes while something waits for the last step", () => {
  it.each<[string, () => unknown]>([
    ["an undo", () => state().undo()],
    ["two undos", () => (state().undo(), state().undo())],
    ["a join", () => afterLastStep("join", vi.fn())],
    ["a new name", () => state().renameSet("Late set")],
  ])("is closed with nothing left of %s, and another one opens", async (_what, press) => {
    await openParts();
    trim("b", 5);
    await settled();
    const answer = hold("applySetEdits", GONE);
    state().removeSetItem("part-1");
    await flush();
    const pressed = press();
    await answer();

    expect(state().setId).toBeNull();
    expect(failures()).toHaveLength(1);
    expect(isStepOpen()).toBe(false);
    expect(hasOpenWork()).toBe(false);
    expect(state().saveState).toBe("saved");
    // It is told, and does not wait for an answer that never comes.
    if (pressed instanceof Promise) expect(await pressed).toBe(false);
    expect(await state().switchSet("s2")).toBe(true);
    expect(onScreen()).toBe("");
    expect(vi.mocked(setApi.renameSet)).not.toHaveBeenCalled();
  });
});

describe("a step that the server will never take", () => {
  /** Two steps: a trim, and then a song taken out with what is on it. */
  const trimAndRemove = async (effects: SetEffect[]) => {
    await openSet(["a", "b", "c"], effects);
    trim("a", 5);
    trim("b", 6);
    state().removeSetItem("item-b");
    await settled();
    expect(labels()).toEqual(["Trim Song A", "Trim Song B", "Remove Song B from the set"]);
  };

  it("is dropped when the song has left the library, and Undo goes on with the one before", async () => {
    await trimAndRemove([clipOf({ setItemId: "item-b" })]);
    lacking = ["b"];
    await undo();
    expect(onScreen()).toBe("a[5] c");
    expectAgreement();
    expect(failures()).toEqual([
      "Could not undo Remove Song B from the set: Song B is no longer in your library. It can no longer be undone. Undo cannot take back your earlier changes to that part.",
    ]);
    // What was done to the song before that has gone with it.
    expect(labels()).toEqual(["Trim Song A"]);
    await undo();
    expect(onScreen()).toBe("a c");
    expectAgreement();
    expect(state().past).toEqual([]);
    expect(state().saveState).toBe("saved");
  });

  it("is dropped when the server finds it wrong, and Redo goes on with the next", async () => {
    await openSet(["a", "b"]);
    trim("a", 5);
    state().splitSetItem("item-b", 60);
    await settled();
    await undo();
    await undo();
    refuse("updateItem", WRONG);
    await redo();
    expect(failures()).toEqual([
      "Could not redo Trim Song A. The out point must be later. It can no longer be redone.",
    ]);
    await redo();
    expect(onScreen()).toBe("a b[-60] b[60]");
    expectAgreement();
  });

  it("is not that when there is only no room for it now", async () => {
    await openSet(["a", "b"], [clipOf({ setItemId: "item-a" })]);
    state().removeSetItem("item-a");
    await settled();
    const theirs = Array.from({ length: MAX_EFFECTS_PER_SET }, () => clipOf({ setItemId: "item-b" }));
    elsewhere(() => void (clips = theirs));
    await undo();
    expect(failures()).toEqual([
      "Could not undo Remove Song A from the set: there is no room for another effect on Song A, because a set can hold at most 500. The set is shown as it is there now. Take an effect off another song to make room, and Undo will try it again.",
    ]);
    elsewhere(() => void (clips = clips.slice(1)));
    await undo();
    expect(onScreen()).toBe("a b");
    expect(clips).toHaveLength(MAX_EFFECTS_PER_SET);
    expectAgreement();
    expect(failures()).toEqual([]);
  });

  it("says no more than the reason of a song that cannot be added", async () => {
    await openSet(["a"]);
    lacking = ["d"];
    state().addTrackToSet("d");
    await settled();
    expect(onScreen()).toBe("a");
    expectAgreement();
    expect(labels()).toEqual([]);
  });
});

describe("a set that is full of effects", () => {
  /** Song B with as many effects as there is room for beside these, all of another window. */
  const fill = (others: readonly SetEffect[] = clips, short = 0) =>
    elsewhere(() => {
      const count = MAX_EFFECTS_PER_SET - others.length - short;
      clips = [...others, ...Array.from({ length: count }, () => clipOf({ setItemId: "item-b" }))];
    });
  const onB = (count: number) =>
    effectsState().effects.filter(({ setItemId }) => setItemId === "item-b").slice(0, count);

  it("has room made for what is to be undone, and Undo goes on with that and with the rest", async () => {
    await openSet(["a", "b", "c"], [clipOf(), clipOf({ startSeconds: 50 })]);
    trim("c", 7);
    await settled();
    state().removeSetItem("item-a");
    await settled();
    fill();
    await undo();
    expect(failures()).toEqual([
      "Could not undo Remove Song A from the set: there is no room for 2 more effects on Song A, because a set can hold at most 500. The set is shown as it is there now. Take 2 effects off other songs to make room, and Undo will try it again.",
    ]);
    expect(labels()).toEqual(["Trim Song C", "Remove Song A from the set"]);

    // One by one, and it is what Undo offers all the while.
    for (const { id } of onB(2)) effectsState().remove(id);
    await settled();
    expect(labels()).toEqual([
      "Trim Song C",
      "Remove Echo from Song B",
      "Remove Echo from Song B",
      "Remove Song A from the set",
    ]);
    await undo();
    expect(onScreen()).toBe("a b c[7]");
    expectAgreement();
    expect(failures()).toEqual([]);

    // The set is full again now, and the same goes for the next one.
    await undo();
    expect(failures()).toEqual([
      "Could not undo Remove Echo from Song B: there is no room for another effect on Song B, because a set can hold at most 500. Take an effect off another song to make room, and Undo will try it again.",
    ]);
    effectsState().remove(onB(1)[0]!.id);
    await settled();
    await undo();
    expect(failures()).toEqual([]);
    expect(clips).toHaveLength(MAX_EFFECTS_PER_SET);
    expectAgreement();
  });

  it("is told of an undo pressed while the room for it is still being made", async () => {
    await openSet(["a", "b"], [clipOf()]);
    state().removeSetItem("item-a");
    await settled();
    fill();
    await undo();
    const made = hold("removeEffect");
    effectsState().remove(onB(1)[0]!.id);
    await flush();
    state().undo();
    await made();
    await settled();
    expect(onScreen()).toBe("a b");
    expectAgreement();
    expect(failures()).toEqual([]);
    expect(labels()).toEqual(["Remove Echo from Song B"]);
  });

  it("takes the steps in the order they were made in when something else is done first", async () => {
    await openSet(["a", "b"], [clipOf()]);
    state().removeSetItem("item-a");
    await settled();
    fill();
    await undo();
    trim("b", 3);
    effectsState().remove(onB(1)[0]!.id);
    await settled();
    expect(labels()).toEqual([
      "Remove Song A from the set",
      "Trim Song B",
      "Remove Echo from Song B",
    ]);
  });

  it("says that there is to be room before a song can be split", async () => {
    await openSet(["a", "b"], [clipOf({ startSeconds: 58, durationSeconds: 8 })]);
    fill();
    trim("b", 1);
    await settled();
    state().splitSetItem("item-a", 60);
    await settled();
    expect(onScreen()).toBe("a b[1]");
    expect(failures()).toEqual([
      "Could not split Song A: there is no room for another effect on Song A, because a set can hold at most 500. Take an effect off to make room, then press S again to split.",
    ]);
    effectsState().remove(onB(1)[0]!.id);
    await settled();
    state().splitSetItem("item-a", 60);
    await settled();
    expect(onScreen()).toBe("a[-60] a[60] b[1]");
    expectAgreement();
    expect(failures()).toEqual([]);
  });

  it("says so of effects that are added, and of a step forward, which taking one off leaves nothing of", async () => {
    await openSet(["a", "b"]);
    effectsState().createAll([echo("item-a", 1), echo("item-a", 30), echo("item-b", 60)], "Paste");
    await settled();
    await undo();
    fill([], 1);
    await redo();
    expect(failures()).toEqual([
      "Could not redo Paste 3 effects: there is no room for 3 more effects on Song A and Song B, because a set can hold at most 500. The set is shown as it is there now. Take 2 effects off to make room, then do it again by hand: a new edit leaves nothing to redo.",
    ]);
    effectsState().createAll([echo("item-a", 1), echo("item-a", 30)], "Paste");
    await settled();
    expect(failures()).toContain(
      "Could not paste 2 effects on Song A: there is no room for 2 more effects on Song A, because a set can hold at most 500. Take an effect off to make room, then do it again.",
    );
  });
});

describe("the cards of the edits that are taken back", () => {
  const news = () => state().messages.map(({ message }) => message);
  const fillWithFailures = () => {
    for (const what of ["One", "Two", "Three"]) state().announceFailure(`${what} failed.`);
  };
  const SIGNED_OUT = new ApiError("Authentication required", 401);
  const TRIM_B =
    "Could not trim Song B: another window has changed the set too, so it no longer fits. The set is shown as it is there now. Do it again if you still want that.";

  it("name an edit that waited, and no longer fits the answer to the one before it", async () => {
    await openSet(["a", "b"]);
    fillWithFailures();
    elsewhere(() => changeSong("item-b", { inSeconds: 9 }));
    trim("a", 5);
    trim("b", 7);
    state().announce("Song B starts at 0:07.");
    await settled();
    expect(onScreen()).toBe("a[5] b[9]");
    expectAgreement();
    expect(arrived).toEqual(["listSetEffects", "updateItem item-a"]);
    expect(news()).toEqual(["Two failed.", "Three failed.", TRIM_B]);
    // It stays, whatever else there is to say.
    fillWithFailures();
    expect(news()).toEqual([TRIM_B, "Two failed.", "Three failed."]);
  });

  it("name all of those that an answer leaves no place for", async () => {
    await openSet(["a", "b", "c"], [clipOf({ setItemId: "item-b" })]);
    elsewhere(() => dropSong("item-b"));
    trim("a", 5);
    trim("b", 7);
    state().splitSetItem("item-b", 60);
    trim("c", 9);
    trim("b", 8);
    await settled();
    expect(onScreen()).toBe("a[5] c[9]");
    expectAgreement();
    expect(labels()).toEqual(["Trim Song A", "Trim Song C"]);
    expect(news()).toEqual([
      "Could not make 3 of your changes: trim Song B twice and split Song B. Another window has changed the set too, so they no longer fit. The set is shown as it is there now.",
    ]);
  });

  it("name them when the set was only read again", async () => {
    vi.useFakeTimers();
    await openSet(["a", "b"]);
    const isBack = goAway();
    trim("a", 5);
    trim("b", 7);
    await flush();
    elsewhere(() => dropSong("item-b"));
    isBack();
    await allSaved();
    expect(onScreen()).toBe("a[5]");
    expect(news()).toEqual([
      "Could not trim Song B: another window has changed the set too, so it no longer fits. The set is shown as it is there now.",
    ]);
  });

  it("are one for all that waited when the DJ was signed out, and none of the rest is sent", async () => {
    await openSet(["a", "b", "c"]);
    fillWithFailures();
    refuse("updateItem", SIGNED_OUT);
    trim("a", 5);
    trim("b", 7);
    state().addTrackToSet("d");
    state().removeSetItem("item-c");
    trim("a", 6);
    trim("d", 8);
    await settled();
    expect(onScreen()).toBe("a b c");
    expectAgreement();
    expect(labels()).toEqual([]);
    expect(arrived).toEqual(["listSetEffects", "updateItem item-a"]);
    expect(news()).toEqual([
      "Two failed.",
      "Three failed.",
      "Could not make 6 of your changes: trim Song A twice, trim Song B, add Song D to the set, trim Song D and remove Song C from the set. You are signed out. Sign in again to go on.",
    ]);
  });

  it("are one for all that is refused for the same reason", async () => {
    await openSet(["a", "b", "c"]);
    fate = (request) => {
      if (request === "updateItem") throw REFUSED;
    };
    for (const id of ["a", "b", "c"]) {
      trim(id, 5);
      await settled();
    }
    expect(news()).toEqual([
      "Could not make 3 of your changes: trim Song A, trim Song B and trim Song C. The server said no.",
    ]);
    // The same again is no other edit.
    trim("b", 5);
    await settled();
    expect(news()).toEqual([
      "Could not make 3 of your changes: trim Song A, trim Song C and trim Song B. The server said no.",
    ]);
    const [{ id }] = state().messages as unknown as [{ id: number }];

    // What works after all is left out, and that is not read aloud as a failure.
    fate = null;
    trim("a", 5);
    await settled();
    expect(state().messages).toEqual([
      expect.objectContaining({
        id,
        message: "Could not make 2 of your changes: trim Song C and trim Song B. The server said no.",
      }),
    ]);
    trim("c", 5);
    await settled();
    expect(news()).toEqual(["Could not trim Song B. The server said no."]);
    trim("b", 5);
    await settled();
    expect(news()).toEqual([]);
  });

  it("say each why while there are two, and are one card as soon as there is a third", async () => {
    await openSet(["a", "b", "c", "d"]);
    elsewhere(() => {
      changeSong("item-a", { outSeconds: 90 });
      changeSong("item-b", { outSeconds: 90 });
    });
    refuse("updateItem", new SetEditsError("Changed", 409, "changed", 0, "outSeconds", null));
    trim("a", 5);
    await settled();
    refuse("updateItem", new SetEditsError("Changed", 409, "changed", 0, "notes", null));
    trim("b", 5);
    await settled();
    const two = [
      "Could not trim Song A: another window has trimmed Song A since. Do it again if you still want that.",
      "Could not trim Song B: another window has changed the notes on Song B since. Do it again if you still want that.",
    ];
    expect(news()).toEqual(two);
    state().announceFailure("Something else failed.");
    expect(news()).toEqual([...two, "Something else failed."]);

    refuse("updateItem");
    trim("c", 5);
    await settled();
    expect(news()).toEqual([
      "Something else failed.",
      "Could not make 3 of your changes: trim Song A, trim Song B and trim Song C. The set is shown as it is there now.",
    ]);
  });

  it("stay when another edit of the same name is saved", async () => {
    await openRows([wholeRow("a"), wholeRow("b"), { ...wholeRow("a"), id: "item-a2" }]);
    // Two songs added at once, and the first of them refused.
    refuse("addItem");
    state().addTrackToSet("d");
    state().addTrackToSet("d");
    await settled();
    expect(onScreen()).toBe("a b a d");
    expectAgreement();
    expect(news()).toEqual(["Could not add Song D to the set. The server said no."]);
    state().dismissMessage(state().messages[0]!.id);

    // And one song that is in the set twice.
    refuse("updateItem");
    state().trimSetItem("item-a", { inSeconds: 5, outSeconds: null });
    await settled();
    state().trimSetItem("item-a2", { inSeconds: 5, outSeconds: null });
    await settled();
    expect(onScreen()).toBe("a b a[5] d");
    expect(news()).toEqual([
      "Could not trim Song A, so it plays as it did before. The server said no.",
    ]);
    // The one that waited says the same thing of the same song again.
    refuse("updateItem");
    state().trimSetItem("item-a", { inSeconds: 6, outSeconds: null });
    state().trimSetItem("item-a", { inSeconds: 7, outSeconds: null });
    await settled();
    expect(onScreen()).toBe("a[7] b a[5] d");
    expect(news()).toEqual([]);
  });

  it("start afresh once they have been dismissed", async () => {
    await openSet(["a", "b"]);
    refuse("updateItem");
    trim("a", 5);
    await settled();
    state().dismissMessage(state().messages[0]!.id);
    refuse("updateItem");
    trim("b", 5);
    await settled();
    expect(news()).toEqual([
      "Could not trim Song B, so it plays as it did before. The server said no.",
    ]);
  });
});

describe("a split, a join or an undo pressed while the last step is still being saved", () => {
  const wait = (name: "split" | "join") => {
    const done = vi.fn();
    afterLastStep(name, () => {
      const [first, second] = state().set.items;
      if (name === "split") state().splitSetItem(first!.id, 60);
      else state().joinSetItems(first!.id, second!.id);
      done();
    });
    return done;
  };
  const announced = () => state().messages.map(({ message }) => message);

  it("is done at once when there is nothing to wait for", async () => {
    await openParts();
    expect(wait("join")).toHaveBeenCalledOnce();
    expectShownJoined();
    await settled();
    expectJoined();
  });

  it("waits for the answer, and is made then", async () => {
    await openParts();
    trim("b", 5);
    await settled();
    const answer = hold("updateItem");
    state().undo();
    const joined = wait("join");
    await flush();
    expect(joined).not.toHaveBeenCalled();
    expect(onScreen()).toBe("a[-60] a[60] b");
    expect(failures()).toEqual([]);
    await answer();
    await settled();
    expect(joined).toHaveBeenCalledOnce();
    expectJoined();
    // The redo that the undo left goes with it, as with any edit.
    expect(state().future).toEqual([]);
  });

  it("is refused with the reason that holds by then", async () => {
    await openParts();
    const answer = hold("updateItem");
    state().trimSetItem("part-1", { inSeconds: null, outSeconds: 50 });
    const reasons: (string | null)[] = [];
    afterLastStep("join", () => reasons.push(partsThatMeet().length === 0 ? "They do not meet." : null));
    await answer();
    await settled();
    expect(reasons).toEqual(["They do not meet."]);
  });

  it("goes in the order that they were pressed in", async () => {
    await openSet(["a", "b"]);
    const answer = hold("updateItem");
    trim("b", 5);
    wait("split");
    wait("join");
    wait("split");
    await flush();
    expect(onScreen()).toBe("a b[5]");
    await answer();
    await settled();
    expect(onScreen()).toBe("a[-60] a[60] b[5]");
    expect(labels()).toEqual(["Trim Song B", "Split Song A", "Join Song A", "Split Song A"]);
    expectAgreement();
  });

  it("waits with an undo, however often that is pressed", async () => {
    await openSet(["a", "b", "c"]);
    state().splitSetItem("item-a", 60);
    trim("b", 5);
    state().reorderSet(3, 0);
    for (let times = 0; times < 3; times += 1) state().undo();
    await settled();
    expect(onScreen()).toBe("a b c");
    expectAgreement();
    expect(state().past).toEqual([]);
    expect(state().future).toHaveLength(3);
    for (let times = 0; times < 3; times += 1) state().redo();
    await settled();
    expect(onScreen()).toBe("c a[-60] a[60] b[5]");
    expectAgreement();
  });

  it("is called off by an undo as long as it waits", async () => {
    await openParts();
    const answer = hold("updateItem");
    trim("b", 5);
    const joined = wait("join");
    state().undo();
    expect(announced()).toContain("Called off the join: it had not been made yet.");
    await answer();
    await settled();
    expect(joined).not.toHaveBeenCalled();
    expect(onScreen()).toBe("a[-60] a[60] b[5]");
    expect(labels()).toEqual(["Trim Song B"]);
  });

  it("drops an undo with the step before it that was refused, and says that once", async () => {
    await openSet(["a", "b", "c"]);
    trim("a", 5);
    trim("b", 6);
    await settled();
    const answer = hold("updateItem", REFUSED);
    state().undo();
    state().undo();
    await answer();
    await settled();
    expect(onScreen()).toBe("a[5] b[6] c");
    expectAgreement();
    expect(failures()).toEqual([
      "Could not undo Trim Song B. The server said no. Nothing changed; Undo will try it again.",
    ]);
  });

  it("says that it follows when that takes a while, and is made when the server is back", async () => {
    vi.useFakeTimers();
    try {
      await openParts();
      const comeBack = goAway();
      trim("b", 5);
      wait("join");
      await vi.advanceTimersByTimeAsync(900);
      expect(announced()).toEqual([]);
      await vi.advanceTimersByTimeAsync(200);
      expect(announced()).toEqual(["That is done as soon as your last change is saved."]);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(onScreen()).toBe("a[-60] a[60] b[5]");
      expect(state().saveState).toBe("unsaved");
      comeBack();
      await allSaved();
      expect(onScreen()).toBe("a b[5]");
      expectAgreement();
      expect(failures()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

/** What is in the set of the first song, each part from where to where, by when it starts. */
const stretches = () =>
  songs
    .filter(({ trackId }) => trackId === "a")
    .map(({ inSeconds, outSeconds }) => [inSeconds ?? 0, outSeconds ?? 300] as const)
    .sort((one, other) => one[0] - other[0]);

/**
 * What a check of the last way of saving a join found, played again: another
 * window is open, and this one loses the server on the way. A song was cut
 * short, or left in the set twice, by what was to put a half-done step right.
 */
describe("a step that the server is lost in the middle of", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** The set as it has to be left: no stretch of the song twice, and none gone but by `cut`. */
  const expectOnce = (from = 0, to = 300) => {
    const parts = stretches();
    expect(parts[0]?.[0]).toBe(from);
    expect(parts.at(-1)?.[1]).toBe(to);
    for (const [index, [start]] of parts.entries()) {
      if (index > 0) expect(start).toBe(parts[index - 1]![1]);
    }
    expectAgreement();
    expect(state().saveState).toBe("saved");
  };

  /** Presses `J` as the server goes away: the join has been done by then, or not. */
  const joinAndLose = async (isDone: boolean) => {
    await openParts();
    let isFirst = true;
    carry = async (_request, work) => {
      if (isDone && isFirst) work();
      isFirst = false;
      throw NOBODY_KNOWS;
    };
    expect(join()).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onScreen()).toBe("a b");
    expect(state().saveState).toBe("unsaved");
    // Whichever it is, there is no half of it for another window to see.
    expect(onServer()).toBe(isDone ? "a b" : "a[-60] a[60] b");
  };
  const comeBack = async () => {
    carry = null;
    await allSaved();
  };
  const both = [
    ["done", true],
    ["not done", false],
  ] as const;

  it.each<[string, Error]>([
    ["is cut short", new SyntaxError("Unexpected end of JSON input")],
    ["is empty", new ApiError("Failed to change the set", 200)],
    ["is a no without a reason", new ApiError("Failed to change the set", 0)],
    ["breaks off", new TypeError("Failed to fetch")],
  ])("is sent again when the answer %s, and is not taken back", async (_what, instead) => {
    await openParts();
    garble("applySetEdits", instead);
    join();
    await vi.advanceTimersByTimeAsync(500);
    expect(onScreen()).toBe("a b");
    expect(state().saveState).toBe("unsaved");
    await allSaved();
    expectJoined();
    expect(labels()).toEqual(["Join Song A"]);
    expect(failures()).toEqual([]);
  });

  it("is sent again when the server is busy, after a pause that grows", async () => {
    await openParts();
    const busy = new SetEditsError("Another write was made at the same moment.", 409, "busy", null, null, null);
    for (let times = 0; times < 3; times += 1) refuse("applySetEdits", busy);
    const at: number[] = [];
    const started = Date.now();
    fate = () => void at.push(Date.now() - started);
    join();
    await allSaved();
    expect(at).toEqual([0, 1_000, 3_000, 7_000]);
    expectJoined();
    expect(failures()).toEqual([]);
  });

  it.each(both)("1. cuts nothing off after another window has taken the second part out: %s", async (_what, isDone) => {
    await joinAndLose(isDone);
    const second = songs.find(({ id }) => id === "part-2");
    if (second) elsewhere(() => dropSong(second.id));
    const theirs = [...songs];
    await comeBack();
    expect(songs).toEqual(theirs);
    expectOnce(0, isDone ? 300 : 60);
    expect(failures()).toEqual(
      isDone
        ? []
        : [
            "Could not join Song A: another window has taken the second part of Song A out of the set. The set is shown as it is there now.",
          ],
    );
  });

  it.each(both)("2. takes no part away after another window has cut the first one: %s", async (_what, isDone) => {
    await joinAndLose(isDone);
    elsewhere(() => changeSong("part-1", { outSeconds: 60, inSeconds: 1 }));
    const theirs = [...songs];
    await comeBack();
    expect(songs).toEqual(theirs);
    expectOnce(1, isDone ? 60 : 300);
    expect(failures()).toEqual([
      isDone
        ? `Another window has changed the set too, so it is shown as it is there now. Undo cannot take back your earlier changes to that part.`
        : "Could not join Song A: another window has trimmed the first part of Song A since. The set is shown as it is there now. Press J again to join.",
    ]);
  });

  it.each(both)("3. stays open when another set is asked for, and is saved: %s", async (_what, isDone) => {
    await joinAndLose(isDone);
    const leave = { preventDefault: vi.fn() };
    const isSwitched = state().switchSet("s2");
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await isSwitched).toBe(false);
    expect(state().setId).toBe("s1");
    expect(failures()).toEqual([
      "Your last changes to Friday are not saved yet: the server does not answer. Friday stays open until they are, so that they are not lost.",
    ]);
    warnBeforeLeaving(leave);
    expect(leave.preventDefault).toHaveBeenCalledOnce();

    await comeBack();
    expectOnce();
    expectJoined();
    expect(await state().switchSet("s2")).toBe(true);
    expect(state().setId).toBe("s2");
    expect(onServer()).toBe("a b");
    warnBeforeLeaving(leave);
    expect(leave.preventDefault).toHaveBeenCalledOnce();
  });

  it("3. and a switch that is asked for just before the server is back goes through", async () => {
    await joinAndLose(false);
    const isSwitched = state().switchSet("s2");
    await vi.advanceTimersByTimeAsync(1_000);
    carry = null;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await isSwitched).toBe(true);
    expect(onServer()).toBe("a b");
    expect(state().saveState).toBe("saved");
  });

  it("4. leaves what another window puts on the song while a split is refused", async () => {
    await openSet(["a", "b"]);
    const refusal = hold("applySetEdits", REFUSED);
    state().splitSetItem("item-a", 60);
    await flush();
    elsewhere(() => {
      changeSong("item-a", { notes: "theirs" });
      clips = [...clips, clipOf({ setItemId: "item-a", startSeconds: 100 })];
    });
    await refusal();
    await allSaved();
    expect(requests()).toHaveLength(1);
    expect(songs[0]).toMatchObject({ notes: "theirs", inSeconds: null, outSeconds: null });
    expect(clips).toHaveLength(1);
    // The next step finds that out, and writes over none of it.
    state().splitSetItem("item-a", 60);
    await allSaved();
    expect(songs[0]).toMatchObject({ notes: "theirs", outSeconds: null });
    expect(clipsOnScreen()).toEqual(["a@100"]);
    expectOnce();
  });

  it.each([
    [401, "Authentication required", "You are signed out. Sign in again to go on."],
    [403, "This set is not yours to change.", "This set is not yours to change."],
    [409, "The set is locked.", "The set is locked."],
    [422, "The server said no.", "The server said no."],
  ])("5. asks once and says why when it is refused with %i", async (status, answer, reason) => {
    await openParts();
    vi.mocked(setApi.applySetEdits).mockRejectedValue(new ApiError(answer, status));
    join();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(vi.mocked(setApi.applySetEdits)).toHaveBeenCalledOnce();
    expect(failures()).toEqual([
      `Could not join Song A, so it is still in two parts. ${reason} Press J again to join.`,
    ]);
    expectOnce();
    expectParts();
  });

  it("6. is asked for less and less often, whatever it is", async () => {
    await openParts();
    const { id } = effectsState().effects[0]!;
    effectsState().update(id, { startSeconds: 20 });
    await settled();
    let count = 0;
    carry = async () => {
      count += 1;
      throw NOBODY_KNOWS;
    };
    state().undo();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(count).toBeLessThan(18);
    await comeBack();
    expectParts();
    expect(failures()).toEqual([]);
  });

  it.each(both)("7. plays nothing twice after another window has moved the start: %s", async (_what, isDone) => {
    await joinAndLose(isDone);
    elsewhere(() => changeSong("part-1", { inSeconds: 12 }));
    await comeBack();
    expectOnce(12);
    expect(onScreen()).toBe(isDone ? "a[12] b" : "a[12-60] a[60] b");
  });

  it.each(both)("8. says nothing of a trim that nobody made when J is pressed again: %s", async (_what, isDone) => {
    await joinAndLose(isDone);
    const again = vi.fn();
    afterLastStep("join", again);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(again).not.toHaveBeenCalled();
    expect(failures()).toEqual([]);
    await comeBack();
    // By then the two are one, and the key says so itself.
    expect(again).toHaveBeenCalledOnce();
    expect(partsThatMeet()).toEqual([]);
    expectJoined();
    expect(failures()).toEqual([]);
  });

  it("9. leaves all of a song that was taken out while its join was on the way, or none", async () => {
    for (const isRefused of [false, true]) {
      await openParts();
      useWorkspace.setState({ messages: [] });
      const answer = hold("applySetEdits");
      held.push({ ...held.pop()!, isOnItsWay: true });
      join();
      state().removeSetItem("part-1");
      expect(onScreen()).toBe("b");
      await flush();
      if (isRefused) elsewhere(() => changeSong("part-2", { notes: "theirs" }));
      await answer();
      await allSaved();
      expect(onScreen()).toBe(isRefused ? "a[-60] a[60] b" : "b");
      expectAgreement();
      expect(failures()).toEqual(
        isRefused
          ? [
              "Could not join Song A: another window has changed the notes on the second part of Song A since. The set is shown as it is there now. What you have done to it since is taken back as well: remove Song A from the set. Press J again to join.",
            ]
          : [],
      );
      useWorkspace.setState({ source: "demo", setId: null, graphId: null });
    }
  });
});

describe("the name of the set", () => {
  it("is changed in its turn, and no list is refused for that", async () => {
    await openSet(["a", "b"], [clipOf()]);
    const answer = hold("updateItem");
    trim("a", 5);
    const isRenamed = state().renameSet("Saturday night");
    state().removeSetItem("item-b");
    state().undo();
    await flush();
    expect(requests()).toHaveLength(1);
    await answer();
    await settled();
    expect(await isRenamed).toBe(true);
    // A paste goes by the count of the writes, which a new name is one of.
    effectsState().createAll([echo("item-a", 60), echo("item-a", 70)], "Paste");
    await settled();
    expect(state().set.name).toBe("Saturday night");
    expect(clipsOnServer()).toEqual(["a@10", "a@60", "a@70"]);
    expectAgreement();
    expect(failures()).toEqual([]);
  });
});

describe("how many requests a step is", () => {
  it("is one, whatever is on the songs that it is about", async () => {
    await openParts();
    const steps: [string, () => unknown][] = [
      ["a join", join],
      ["its undo", () => state().undo()],
      ["its redo", () => state().redo()],
      ["a split", () => state().splitSetItem("part-1", 57)],
      ["its undo", () => state().undo()],
      ["a removal with four effects", () => state().removeSetItem("part-1")],
      ["its undo", () => state().undo()],
      ["a paste", () => effectsState().createAll([echo("item-b", 5), echo("item-b", 9)], "Paste")],
      ["its undo", () => state().undo()],
      ["a group moved", () => effectsState().updateAll(effectsState().effects.map(({ id, startSeconds }) => ({ effectId: id, patch: { startSeconds: startSeconds + 1 } })))],
      ["its undo", () => state().undo()],
      ["a group removed", () => effectsState().removeAll(effectsState().effects.map(({ id }) => id))],
      ["its undo", () => state().undo()],
      ["a trim", () => trim("b", 4)],
      ["a move", () => state().reorderSet(0, 1)],
    ];
    for (const [what, step] of steps) {
      arrived = [];
      step();
      await settled();
      // A read would be one too.
      expect([what, arrived.length, vi.mocked(setApi.getSet).mock.calls.length]).toEqual([what, 1, 0]);
      expectAgreement();
    }
    expect(failures()).toEqual([]);
  });

  it("is one for as many effects as a set can hold", async () => {
    const all = Array.from({ length: MAX_EFFECTS_PER_SET }, (_, index) => clipOf({ startSeconds: index / 2, durationSeconds: 0.5 }),
    );
    await openSet(["a", "b"], all);
    const everyOne = (patch: Partial<SetEffect>) => () =>
      effectsState().updateAll(effectsState().effects.map(({ id }) => ({ effectId: id, patch })));
    for (const step of [
      () => state().splitSetItem("item-a", 100),
      () => state().undo(),
      everyOne({ setItemId: "item-b" }),
      () => state().removeSetItem("item-b"),
      () => state().undo(),
      () => state().undo(),
    ]) {
      arrived = [];
      step();
      await settled();
      expect(arrived).toHaveLength(1);
      expectAgreement();
    }
    expect(onScreen()).toBe("a b");
    expect(inFull(clips)).toEqual(inFull(all));
    expect(failures()).toEqual([]);
  });
});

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

/** What goes wrong in a run, and who else is there. */
interface Trouble {
  /** How many of all requests and reads fail: refused, or with nothing said of what was done. */
  readonly faults?: number;
  /** Whether what is refused would be at any other time, too. */
  readonly isForGood?: boolean;
  /** How many of those are never answered, or get there when they have been given up on. */
  readonly silent?: number;
  /** Whether the server is away for a while, from any request on. */
  readonly isAway?: boolean;
  /** Whether another window has the set open, and changes it too. */
  readonly isShared?: boolean;
  /** Whether another set is opened now and then, or the page loaded again. */
  readonly isLeft?: boolean;
}

/**
 * Runs of up to sixteen edits of every kind, a second or a minute apart, while the
 * network does its worst. The set has one song in three parts, each with an
 * effect, and two others.
 *
 * Each write is judged where it is made, on the server, against what was there
 * just before. So nothing that is wrong for a moment only goes unseen, and what
 * is wrong is known by the request that did it.
 *
 * A seed that fails here fails every time.
 */
describe("any run of edits", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const pause = (milliseconds: number) =>
    new Promise((resolve) => void setTimeout(resolve, milliseconds));

  /** Effects are told apart by a setting that no edit here changes. */
  const marked = (mark: number) => ({ ...DEFAULT_PARAMS.echo, feedback: mark });
  const markOf = ({ params }: SetEffect) => (params as { feedback: number }).feedback;
  const clipWith = (mark: number, over: Partial<SetEffect>) =>
    clipOf({ ...over, params: marked(mark) } as Partial<SetEffect>);

  /** All that the set says, for one string to compare with another. */
  const everything = ({ songs, clips }: Pick<SetRow, "songs" | "clips">): string =>
    JSON.stringify([
      songs.map(({ trackId, notes, inSeconds, outSeconds }) => [trackId, notes, inSeconds, outSeconds]),
      clips
        .map((clip) => [
          markOf(clip),
          songs.findIndex(({ id }) => id === clip.setItemId),
          clip.startSeconds,
          clip.durationSeconds,
        ])
        .sort((a, b) => a[0]! - b[0]! || a[2]! - b[2]! || a[1]! - b[1]! || a[3]! - b[3]!),
    ]);

  /** How often each second of a song is in the set. */
  const plays = ({ songs }: Pick<SetRow, "songs">, trackId: string): string => {
    const count = Array.from({ length: 300 }, () => 0);
    for (const song of songs) {
      if (song.trackId !== trackId) continue;
      const [from, to] = [song.inSeconds ?? 0, song.outSeconds ?? 300];
      for (let at = Math.round(from); at < Math.round(to); at += 1) count[at]! += 1;
    }
    return count.join("");
  };
  const allNotes = ({ songs }: Pick<SetRow, "songs">): string =>
    songs.flatMap(({ notes }) => notes?.split("\n") ?? []).sort().join();
  /** Each second of an effect, and whether it is on the part of its song that plays it. */
  const seconds = ({ songs, clips }: Pick<SetRow, "songs" | "clips">): Map<string, boolean> => {
    const all = new Map<string, boolean>();
    for (const clip of clips) {
      const { inSeconds, outSeconds } = songs.find(({ id }) => id === clip.setItemId)!;
      for (let index = 0; index < Math.round(clip.durationSeconds); index += 1) {
        const at = Math.round(clip.startSeconds) + index;
        const one = `${markOf(clip)}@${at}`;
        // Two pieces of one effect can be over the same second, and one is enough.
        const isHeard = at >= (inSeconds ?? 0) && at < (outSeconds ?? 300);
        all.set(one, isHeard || all.get(one) === true);
      }
    }
    return all;
  };

  /** Runs one, and gives what is wrong, with all that was done and said. */
  async function wrongAfter(seed: number, trouble: Trouble): Promise<string[]> {
    const { faults = 0, silent = 0 } = trouble;
    const { isForGood = false, isAway = false, isShared = false, isLeft = false } = trouble;
    const [hand, net] = [dice(seed * 7919 + 13), dice(seed * 104_729 + 7)];
    const [wrong, did, said]: [Set<string>, string[], string[]] = [new Set(), [], []];

    carry = null;
    answered = new Map();
    version = 1 + hand.below(50);
    await openRows(
      [
        { ...wholeRow("a"), id: "part-1", notes: "one", outSeconds: 60 },
        { ...wholeRow("a"), id: "part-2", notes: "two", inSeconds: 60, outSeconds: 120 },
        { ...wholeRow("a"), id: "part-3", inSeconds: 120 },
        { ...wholeRow("b"), notes: "three" },
        wholeRow("c"),
      ],
      [
        clipWith(0.31, { setItemId: "part-1", startSeconds: 55, durationSeconds: 5 }),
        clipWith(0.32, { setItemId: "part-2", startSeconds: 60 }),
        clipWith(0.33, { setItemId: "part-3", startSeconds: 150 }),
        clipWith(0.34, { setItemId: "item-b", startSeconds: 20 }),
      ],
    );
    useWorkspace.setState({ messages: [] });
    /** What the steps back lead to. */
    let opened = everything(onIt());
    let newMark = 0.4;

    /** The writes that are out, by when they are given up on. */
    let out: number[] = [];
    /** What the set was on screen when it was last looked at. */
    let shown: string | null = opened;
    const look = () => {
      if (state().setId !== "s1") return;
      // Without its effects, which nobody can say anything of.
      if (effectsState().status !== "ready") return void (shown = null);
      shown = everything({ songs: state().set.items as SongRow[], clips: effectsState().effects });
    };

    const stops = [
      useSetEffects.subscribe(look),
      useWorkspace.subscribe((now, before) => {
        if (before.setId === "s1" && now.setId === "s2" && !isShared) {
          if (shown !== null && shown !== everything(onIt())) wrong.add("something of the set that was left is lost");
        }
        look();
        if (now.messages !== before.messages) {
          const news = now.messages.filter(({ id }) => !before.messages.some((one) => one.id === id));
          const isOfSet = /^(Could|This|Your|There|Another|The server)|not undone/;
          said.push(...news.map(({ message }) => message).filter((text) => isOfSet.test(text)));
          const cards = failures().filter((message) => message.startsWith("Could not"));
          if (new Set(cards).size < cards.length) wrong.add("a message stands there twice");
          if (now.messages.filter(({ isKept }) => isKept).length > 2) {
            wrong.add("there is no place for another failure");
          }
        }
        if (now.saveState !== "saved" || before.saveState === "saved" || now.setId !== "s1") return;
        if (effectsState().status !== "ready") return;
        if (out.some((until) => until > Date.now())) {
          wrong.add("it is said to be saved while something is on its way");
        }
        if (!isShared && shown !== everything(onIt())) {
          wrong.add("it is said to be saved, and is not what the server has");
        }
      }),
    ];

    /** The edits there are to undo, and those that were undone. */
    let kept = new Map<number, string>();
    const undone = new Set<number>();
    stops.push(
      onHistoryStep((direction, { id }) => {
        if (direction === "undo") undone.add(id);
        else undone.delete(id);
      }),
    );
    /** "Move Echo to Song A" and "move the echo on Song A" are one. */
    const plain = (text: string) => text.toLowerCase().replaceAll("the ", "").replaceAll(" to ", " on ");
    const isTold = (label: string) => {
      const name = plain(label).replace(/ effects .*/, " effects");
      const isDropped = /cannot take back|no longer (reach|be undone)/;
      return said.some((text) => plain(text).includes(name) || isDropped.test(text));
    };
    const checkKept = () => {
      const { past } = state();
      const isLeft = state().setId !== "s1" || past.length === HISTORY_LIMIT;
      for (const [id, label] of kept) {
        if (isLeft || undone.has(id) || past.some((entry) => entry.id === id)) continue;
        if (!isTold(label)) wrong.add(`${label} is gone, and nothing has been said of it`);
      }
      kept = new Map(past.map(({ id, label }) => [id, label]));
      for (const { id } of past) undone.delete(id);
    };

    /* ------------------------------------------------ what the server sees -- */

    /** The effects that the DJ has put where their part does not play. */
    const misplaced = new Set<string>();
    /** What another window has done that has not been read here yet. */
    let theirs: {
      readonly at: number;
      readonly what: string;
      readonly isThere: (all?: readonly SetEffect[]) => boolean;
      /** Whether a read of nothing but the effects tells of it. */
      readonly isOfEffect?: boolean;
    }[] = [];
    /** The songs as they were last read here, which is what a move goes by. */
    let read: readonly { readonly id: string }[] = songs;
    const nextOf = (all: readonly { readonly id: string }[], id: string) =>
      all[all.findIndex((song) => song.id === id) + 1]?.id;
    const judge = (request: string, before: SetRow) => {
      const now = onIt();
      const were = seconds(before);
      for (const [one, isHeard] of were) if (!isHeard) misplaced.add(one);
      const [ops] = [request.split(" ")[1] ?? ""];
      const move = theirs.find(({ what }) => request === `moveItem ${what.split("the move of ")[1]}`);
      if (move !== undefined && nextOf(before.songs, ops) !== nextOf(read, ops)) {
        wrong.add(`${request} undoes ${move.what}, which was not known here`);
      }
      const isCut =
        request.startsWith("applySetEdits") &&
        ops.includes("updateItem") &&
        /addItem|removeItem/.test(ops);
      if (isCut) {
        if (plays(now, "a") !== plays(before, "a")) wrong.add(`${request} plays some of the song twice, or not at all`);
        if (allNotes(now) !== allNotes(before)) wrong.add(`${request} loses notes`);
        const are = seconds(now);
        for (const clip of before.clips) {
          const one = `${markOf(clip)}@${Math.round(clip.startSeconds)}`;
          if (!are.get(one) && !misplaced.has(one)) wrong.add(`${request} leaves the effect ${one} where it is not heard`);
        }
      }
      // What is on a song goes with it, also when it could not be read here what that
      // is. The step back brings all of it.
      const isBlind = request === "applySetEdits removeItem" && effectsState().status !== "ready";
      theirs = theirs.filter(({ what, isThere, isOfEffect }) => {
        if (!isThere() && !(isBlind && isOfEffect)) wrong.add(`${request} undoes ${what}, which was not known here`);
        return isThere();
      });
    };
    /** Something with all of the set in it has been read here. */
    const seen = (answer: unknown) => {
      // Or all of its effects, which say nothing of how old they are.
      if (Array.isArray(answer)) {
        theirs = theirs.filter(({ isOfEffect = false, isThere }) => !isOfEffect || !isThere(answer));
        return;
      }
      const { set, items } = (answer ?? {}) as {
        set?: { id: string; version?: number };
        items?: { id: string }[];
      };
      if (set?.id === "s1") read = items!;
      if (set?.version !== undefined) theirs = theirs.filter(({ at }) => at > set.version!);
    };

    const awayFrom = Date.now() + net.below(30_000);
    const awayUntil = awayFrom + 500 + net.below(60_000);
    let page = 0;
    const network = async (request: Request | "getSet", work: () => unknown) => {
      const until = Date.now() + WRITE_LIMIT_MS;
      const isRead = request === "getSet" || request === "listSetEffects";
      if (!isRead) out.push(until);
      try {
        return await travel(request, work);
      } finally {
        if (out.includes(until)) out = out.toSpliced(out.indexOf(until), 1);
      }
    };
    const travel = async (request: string, work: () => unknown): Promise<unknown> => {
      const [here, about] = [page, arrived.at(-1)!];
      const isRead = request === "getSet" || request === "listSetEffects";
      const run = () => {
        if (isRead) return work();
        const before = onIt();
        const answer = work();
        did.push(`    > ${about}`);
        // A repeat does nothing.
        if (version !== before.version) judge(about, before);
        return answer;
      };
      /** Does it, or not, and nobody hears of either. */
      const lose = () => {
        try {
          run();
        } catch (error) {
          did.push(`    > ${about}, unheard: ${(error as Error).message}`);
        }
      };
      const never = () => new Promise<never>(() => {});
      await pause(net.chance(0.1) ? net.below(3000) : net.below(120));
      // The page was closed before it got there.
      if (here !== page) return never();
      if (isAway && Date.now() >= awayFrom && Date.now() < awayUntil) {
        if (!isRead && net.chance(0.3)) lose();
        throw NOBODY_KNOWS;
      }
      if (net.chance(faults)) {
        if (isRead) throw NOBODY_KNOWS;
        if (net.chance(silent)) {
          const isDone = net.chance(0.3);
          if (isDone) lose();
          else if (net.chance(0.3)) {
            // It gets there when it has been sent again, once or more.
            await pause(WRITE_LIMIT_MS + net.below(60_000));
            if (here === page) return run();
          }
          return never();
        }
        if (net.chance(0.4)) throw isForGood ? WRONG : REFUSED;
        if (net.chance(0.5)) lose();
        throw NOBODY_KNOWS;
      }
      try {
        const answer = run();
        await pause(net.below(120));
        seen(answer);
        return answer;
      } catch (error) {
        did.push(`    > ${about}: ${(error as Error).message}`);
        await pause(net.below(120));
        seen({ set: (error as { current?: { set: object } }).current?.set });
        throw error;
      }
    };

    /* ------------------------------------------------------ what is done -- */

    const changeElsewhere = () => {
      const song = songs[hand.below(songs.length)];
      if (song === undefined) return;
      const { id } = song;
      const has = (change: Partial<SongRow>) => () => {
        const row = songs.find((one) => one.id === id);
        return row !== undefined && Object.entries(change).every(([key, value]) => row[key as keyof SongRow] === value);
      };
      const [kind, at] = [hand.below(8), version + 1];
      if (kind === 0) {
        const mark = (newMark += 0.001);
        elsewhere(() => (clips = [...clips, clipWith(mark, { setItemId: id, startSeconds: hand.below(280) })]));
        theirs.push({ at, what: `an effect on ${id}`, isOfEffect: true, isThere: (all = clips) => all.some((clip) => markOf(clip) === mark) });
      } else if (kind === 1) {
        const change = { notes: [song.notes, `theirs ${at}`].filter(Boolean).join("\n") };
        elsewhere(() => changeSong(id, change));
        theirs.push({ at, what: `the notes on ${id}`, isThere: () => songs.some(({ notes }) => notes?.includes(`theirs ${at}`)) });
      } else if (kind === 2) {
        const change = { outSeconds: (song.outSeconds ?? 300) - 1 };
        if (change.outSeconds < (song.inSeconds ?? 0) + 2) return;
        elsewhere(() => changeSong(id, change));
        theirs.push({ at, what: `the trim of ${id}`, isThere: has(change) });
      } else if (kind === 3) {
        elsewhere(() => dropSong(id));
        theirs.push({ at, what: `the removal of ${id}`, isThere: () => !songs.some((one) => one.id === id) });
      } else if (kind === 4 && clips.length > 0) {
        const clip = clips[hand.below(clips.length)]!;
        elsewhere(() => (clips = clips.filter((one) => one !== clip)));
        theirs.push({ at, what: `the removal of ${clip.id}`, isOfEffect: true, isThere: (all = clips) => !all.some((one) => one.id === clip.id) });
      } else if (kind === 5) {
        const others = songs.filter((one) => one !== song);
        elsewhere(() => (songs = others.toSpliced(hand.below(others.length + 1), 0, song)));
        theirs = theirs.filter(({ what }) => what !== `the move of ${id}`);
        theirs.push({ at, what: `the move of ${id}`, isThere: () => true });
      } else if (kind === 6 && clips.length > 0) {
        const clip = clips[hand.below(clips.length)]!;
        const startSeconds = hand.below(280);
        if (startSeconds === clip.startSeconds) return;
        elsewhere(() => changeClip(clip.id, { startSeconds }));
        const isThere = (all: readonly SetEffect[] = clips) => {
          const row = all.find((one) => one.id === clip.id);
          // It goes with its song, and comes back with it as it was.
          if (row === undefined) return !songs.some((one) => one.id === clip.setItemId);
          return row.startSeconds === startSeconds;
        };
        theirs = theirs.filter(({ what }) => what !== `the change of ${clip.id}`);
        theirs.push({ at, what: `the change of ${clip.id}`, isOfEffect: true, isThere });
      } else {
        const row = { ...wholeRow("e"), id: `theirs-${at}` };
        elsewhere(() => (songs = songs.toSpliced(hand.below(songs.length + 1), 0, row)));
        theirs.push({ at, what: `the song ${row.id}`, isThere: () => songs.some((one) => one.id === row.id) });
      }
      // It may have been its own that it took away.
      theirs = theirs.filter(({ isThere }) => isThere());
      did.push(`  another window: ${["effect", "notes", "trim", "removes", "removes effect", "moves", "moves effect", "adds"][kind]} ${id}`);
    };

    const someOf = () => effectsState().effects.filter(() => hand.chance(0.6));
    const fresh = (setItemId: string, startSeconds: number): NewEffect =>
      ({ ...echo(setItemId, startSeconds), params: marked((newMark += 0.001)) }) as NewEffect;

    const doOne = (): string => {
      const { items } = state().set;
      const { effects } = effectsState();
      const item = items[hand.below(items.length)];
      const onto = items[hand.below(items.length)];
      const effect = effects[hand.below(effects.length)];
      const kind = hand.below(100);
      if (item === undefined || onto === undefined || kind < 5) {
        state().addTrackToSet("de"[hand.below(2)]!, hand.below(items.length + 1));
        return "add";
      }
      const [from, to] = [item.inSeconds ?? 0, item.outSeconds ?? 300];
      if (kind < 21) {
        const pairs = partsThatMeet();
        const pair = pairs[hand.below(pairs.length)];
        if (pair) {
          afterLastStep("join", () => state().joinSetItems(idNow(pair.first.id), idNow(pair.second.id)));
        }
        return "join";
      }
      if (kind < 32) {
        const at = Math.round(from + (to - from) * (0.2 + hand.below(60) / 100));
        afterLastStep("split", () => state().splitSetItem(idNow(item.id), at));
        return "split";
      }
      if (kind < 50) return void state().undo(), "undo";
      if (kind < 58) return void state().redo(), "redo";
      if (kind < 63) return state().removeSetItem(item.id), "remove";
      if (kind < 68) return state().reorderSet(items.indexOf(item), items.indexOf(onto)), "move";
      if (kind < 74) {
        const outSeconds = Math.round(from + (to - from) * (0.5 + hand.below(50) / 100));
        if (outSeconds - from < 2) return "nothing";
        state().trimSetItem(item.id, { inSeconds: item.inSeconds ?? null, outSeconds });
        return "trim";
      }
      if (kind < 78) return effectsState().createAll([fresh(item.id, hand.below(280))], "Add"), "effect";
      if (kind < 82) {
        effectsState().createAll([0, 3, 9].map((by) => fresh(item.id, hand.below(200) + by)), "Paste");
        return "paste";
      }
      if (kind < 88 && effect) {
        const place = hand.chance(0.4) ? { setItemId: onto.id } : {};
        effectsState().update(effect.id, { startSeconds: hand.below(280), ...place });
        return "move an effect";
      }
      if (kind < 91 && effect) return effectsState().remove(effect.id), "remove an effect";
      if (kind < 97) {
        const place = hand.chance(0.3) ? { setItemId: onto.id } : {};
        effectsState().updateAll(
          someOf().map(({ id, startSeconds }) => ({ effectId: id, patch: { startSeconds: startSeconds + 1, ...place } })),
        );
        return "move a group";
      }
      effectsState().removeAll(someOf().map(({ id }) => id), "Cut");
      return "cut a group";
    };

    const saveAll = async () => {
      for (let turn = 0; turn < 400 && (hasOpenWork() || state().switchingSetId !== null); turn += 1) {
        await vi.advanceTimersByTimeAsync(5_000);
      }
      await flush();
    };
    carry = network as never;
    const openAgain = async () => {
      carry = null;
      page += 1;
      out = [];
      useWorkspace.setState({ source: "demo", setId: null });
      theirs = [];
      // Until what was out is given up on: a new page has never heard of it.
      await vi.advanceTimersByTimeAsync(2 * WRITE_LIMIT_MS);
      await openRows(songs, clips);
      opened = everything(onIt());
      kept.clear();
      carry = network as never;
    };

    for (let turns = 4 + hand.below(13); turns > 0; turns -= 1) {
      if (isShared && hand.chance(0.2)) changeElsewhere();
      if (isLeft && hand.chance(0.12)) {
        if (hand.chance(0.5)) {
          did.push("the page is loaded again");
          const leave = { preventDefault: vi.fn() };
          warnBeforeLeaving(leave);
          const isAsked = leave.preventDefault.mock.calls.length > 0;
          if (!isShared && !isAsked && shown !== null && shown !== everything(onIt())) {
            wrong.add("the page is left without a question, and something is lost");
          }
          await openAgain();
        } else {
          did.push("another set is opened");
          void state().switchSet("s2");
          await saveAll();
          did.push(`  and that is ${state().setId}`);
          if (state().setId === "s2") {
            for (let tries = 0; tries < 50 && state().setId !== "s1"; tries += 1) {
              void state().switchSet("s1");
              await saveAll();
            }
            theirs = [];
            opened = everything(onIt());
            kept.clear();
          }
        }
      }
      const what = doOne();
      // Two moves of one effect in a row are one step, by the name of the last.
      for (const { id, label } of state().past) if (kept.has(id)) kept.set(id, label);
      did.push(`${what}: ${onScreen()} | ${clipsOnScreen().join(" ")}`);
      // A pile of these would leave no room for what is only told.
      useWorkspace.setState(({ messages }) => ({
        messages: messages.filter(({ message }) => !message.startsWith("There is nothing to")),
      }));
      const long = hand.below(10);
      if (long < 5) await vi.advanceTimersByTimeAsync(hand.below(400));
      else if (long < 7) await vi.advanceTimersByTimeAsync(20_000);
      await flush();
      checkKept();
    }
    await saveAll();
    checkKept();
    // Whatever is still to get there has by then.
    await vi.advanceTimersByTimeAsync(200_000);
    await saveAll();

    /* ------------------------------------------------- how that has ended -- */

    const agree = (when: string) => {
      if (state().saveState !== "saved") wrong.add(`it is not saved ${when}`);
      // Nobody has told this window what another did since it was last heard from.
      if (!isShared && shown !== null && shown !== everything(onIt())) {
        wrong.add(`the screen is not what the server has ${when}`);
      }
      if (state().set.items.some(({ id }) => id.startsWith("pending-"))) {
        wrong.add(`a song has no row ${when}`);
      }
    };
    agree("at the end");
    const blamed = said.find((message) => /nother window|read again/.test(message));
    if (!isShared && blamed !== undefined) wrong.add(`another window is blamed: ${blamed}`);

    // Every step that is offered is taken, or said why not, and none is in the way.
    carry = isShared ? async (_request, work) => work() : null;
    const isOfOthers = /cannot take back|nother window|read again|no longer be/;
    const isKnown = !said.some((message) => isOfOthers.test(message));
    for (let steps = 2 * state().past.length; steps > 0 && state().past.length > 0; steps -= 1) {
      const [count, cards] = [state().past.length, failures().length];
      const label = labels().at(-1);
      useWorkspace.setState({ messages: [] });
      state().undo();
      await saveAll();
      did.push(`undo ${label}: ${onScreen()} | ${failures().join()}`);
      if (state().past.length >= count && failures().length === 0) {
        wrong.add(`${label} is not undone, and nothing is said (${cards})`);
      }
      if (!isShared && failures().length > 0) wrong.add(`${label} cannot be undone`);
    }
    if (state().past.length > 0) wrong.add(`${labels().at(-1)} is in the way of the others`);
    agree("when all is undone");
    if (!isShared && isKnown && everything(onIt()) !== opened) {
      wrong.add(`undoing everything leads to ${everything(onIt())} and not ${opened}`);
    }
    for (const stop of stops) stop();
    carry = null;
    useWorkspace.setState({ source: "demo", setId: null, graphId: null });
    return wrong.size === 0 ? [] : [`seed ${seed}`, ...wrong, "", ...did, "", ...said];
  }

  // And the rare ones that went wrong once.
  it.each<[string, Trouble, number[]]>([
    ["when all goes well", {}, [102367]],
    ["when another window is open", { isShared: true }, [1472, 1473, 13202, 14057]],
    ["when sets are switched and the page is loaded again", { isLeft: true }, []],
    ["when the server is away for a while", { isAway: true, isLeft: true }, [14655, 15168]],
    ["when it is away, and another window is open", { isAway: true, isShared: true, isLeft: true }, [1155, 1356, 10163]],
    ["when a lot of it fails", { faults: 0.35 }, [11501, 11619, 12192, 12712, 14686, 205458]],
    ["when a lot of it is refused for good", { faults: 0.35, isForGood: true }, [205458]],
    ["when some of it fails, and another window is open", { faults: 0.15, isShared: true, isLeft: true }, [2837, 18233, 19974, 42064, 60578, 67542, 73190, 101887]],
    ["when some of it is never answered", { faults: 0.15, silent: 0.4, isAway: true }, [455, 857, 2423, 19482, 78089]],
    ["when that is so, and another window is open", { faults: 0.15, silent: 0.4, isShared: true }, [1648, 2702, 406087]],
  ])("ends as it was meant to: %s", async (_when, trouble, found) => {
    for (const seed of [...Array.from({ length: 150 }, (_, index) => index + 1), ...found]) {
      expect(await wrongAfter(seed, trouble), `seed ${seed}`).toEqual([]);
    }
  });
});
