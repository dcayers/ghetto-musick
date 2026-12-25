import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../lib/api.js";
import * as setApi from "../lib/set-api.js";
import { ACTIVE_SET, NODES, TRACKS, TRANSITIONS } from "../lib/workspace-data.js";
import { editsRoute, rowOfSet } from "./fake-set-edits.js";
import { onHistoryKey, stepPlan, stepText } from "./history-shortcuts.js";
import { historySettled, useWorkspace } from "./workspace.js";

vi.mock("../lib/set-api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof setApi>()),
  applySetEdits: vi.fn(),
}));

/**
 * What is said of an undo and a redo.
 *
 * The store takes the step. What matters here is that each step that happened
 * is named, once, and that one that did not is left to the store to explain.
 */

const api = vi.mocked(setApi);

const [FIRST, SECOND, THIRD] = ACTIVE_SET.items as [
  (typeof ACTIVE_SET.items)[number],
  (typeof ACTIVE_SET.items)[number],
  (typeof ACTIVE_SET.items)[number],
];
const titleOf = (trackId: string) => TRACKS.find((track) => track.id === trackId)!.title;

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
};

/** Everything said since the start of the test, oldest first. */
let said: string[] = [];
let failed: string[] = [];

/** The set as the server has it, and the route that changes it. */
let server = { row: rowOfSet(ACTIVE_SET) };
const route: typeof setApi.applySetEdits = (...sent) => editsRoute(server)(...sent);

beforeEach(() => {
  vi.clearAllMocks();
  useWorkspace.getState().closeWorkspace();
  server = { row: rowOfSet(ACTIVE_SET) };
  api.applySetEdits.mockImplementation(route);
  said = [];
  failed = [];
  useWorkspace.setState({
    source: "live",
    setId: "set-1",
    graphId: "graph-1",
    tracks: TRACKS,
    nodes: NODES,
    transitions: TRANSITIONS,
    set: ACTIVE_SET,
    past: [],
    future: [],
    announce: (message) => {
      if (message !== null) said.push(message);
    },
    announceFailure: (message) => {
      failed.push(message);
    },
  });
});

const trimBoth = async () => {
  const { trimSetItem } = useWorkspace.getState();
  trimSetItem(FIRST.id, { inSeconds: 10, outSeconds: null });
  trimSetItem(SECOND.id, { inSeconds: 20, outSeconds: null });
  await settle();
};

describe("naming a step", () => {
  it("reads on from what the button says", () => {
    expect(stepText("undo", "Trim Super Shy")).toBe("Undid: trim Super Shy");
    expect(stepText("redo", "Add OMG to the set")).toBe("Redid: add OMG to the set");
  });
});

describe("saying what was undone", () => {
  it("names the edit, both ways", async () => {
    await trimBoth();
    stepPlan("undo");
    expect(said).toEqual([`Undid: trim ${titleOf(SECOND.trackId)}`]);
    await historySettled();
    stepPlan("redo");
    await historySettled();
    expect(said).toEqual([
      `Undid: trim ${titleOf(SECOND.trackId)}`,
      `Redid: trim ${titleOf(SECOND.trackId)}`,
    ]);
  });

  it("names each of two pressed at once, the second when it happens", async () => {
    await trimBoth();
    stepPlan("undo");
    stepPlan("undo");
    expect(said).toHaveLength(1);
    await historySettled();
    await settle();
    expect(said).toEqual([
      `Undid: trim ${titleOf(SECOND.trackId)}`,
      `Undid: trim ${titleOf(FIRST.trackId)}`,
    ]);
    expect(useWorkspace.getState().past).toHaveLength(0);
  });

  it("adds nothing to a refusal, which the store has explained", () => {
    stepPlan("undo");
    expect(said).toEqual([]);
    expect(failed).toHaveLength(1);
  });

  it("does not take a step put back after a failure for one that was made", async () => {
    await trimBoth();
    api.applySetEdits.mockRejectedValueOnce(new ApiError("No.", 403));
    stepPlan("undo");
    // Behind it, and dropped with it.
    stepPlan("redo");
    await historySettled();
    await settle();
    expect(said).toEqual([`Undid: trim ${titleOf(SECOND.trackId)}`]);
    expect(useWorkspace.getState().messages.map(({ message }) => message)).toEqual([
      `Could not undo Trim ${titleOf(SECOND.trackId)}. No. Nothing changed; Undo will try it again.`,
    ]);

    // And what was waiting is forgotten: the next step is named as itself.
    stepPlan("undo");
    await historySettled();
    await settle();
    expect(said.at(-1)).toBe(`Undid: trim ${titleOf(SECOND.trackId)}`);
    expect(said).toHaveLength(2);
  });
});

/** Holds the next trim's answer back until the returned function is called. */
function holdTrim(): () => Promise<void> {
  let release!: () => void;
  const answered = new Promise<void>((resolve) => (release = resolve));
  api.applySetEdits.mockImplementationOnce(async (...sent) => {
    await answered;
    return route(...sent);
  });
  return async () => {
    release();
    await historySettled();
    await settle();
  };
}

const trim = (itemId: string, inSeconds: number) =>
  useWorkspace.getState().trimSetItem(itemId, { inSeconds, outSeconds: null });
const startsAt = () =>
  [FIRST, SECOND, THIRD].map(
    ({ id }) => useWorkspace.getState().set.items.find((item) => item.id === id)!.inSeconds,
  );
const labels = () => useWorkspace.getState().past.map((entry) => entry.label);

describe("a second undo that has to wait for the first", () => {
  const AS_OPENED = [FIRST, SECOND, THIRD].map((item) => item.inSeconds);

  it("takes back what was next when it was pressed, not an edit made since", async () => {
    await trimBoth();
    const answer = holdTrim();
    stepPlan("undo");
    stepPlan("undo");
    trim(THIRD.id, 30);
    await answer();

    expect(startsAt()).toEqual([AS_OPENED[0], AS_OPENED[1], 30]);
    expect(labels()).toEqual([`Trim ${titleOf(THIRD.trackId)}`]);
    expect(said).toEqual([
      `Undid: trim ${titleOf(SECOND.trackId)}`,
      `Undid: trim ${titleOf(FIRST.trackId)}`,
    ]);
    // A new edit leaves nothing to redo, whichever of them came first.
    expect(useWorkspace.getState().future).toEqual([]);
    expect(failed).toEqual([]);
  });

  it("leaves an edit that has been built on since, and says so", async () => {
    await trimBoth();
    const answer = holdTrim();
    stepPlan("undo");
    stepPlan("undo");
    trim(FIRST.id, 30);
    await answer();

    expect(startsAt()).toEqual([30, AS_OPENED[1], AS_OPENED[2]]);
    expect(failed).toEqual([
      `Trim ${titleOf(FIRST.trackId)} was not undone: a newer edit builds on it.`,
    ]);
    // Both are still there to be taken back, the newest first.
    expect(labels()).toHaveLength(2);
    stepPlan("undo");
    await historySettled();
    expect(startsAt()[0]).toBe(10);
    stepPlan("undo");
    await historySettled();
    expect(startsAt()).toEqual(AS_OPENED);
  });

  it("counts a third one from the edit made since", async () => {
    await trimBoth();
    const answer = holdTrim();
    stepPlan("undo");
    stepPlan("undo");
    trim(THIRD.id, 30);
    stepPlan("undo");
    await answer();
    expect(startsAt()).toEqual(AS_OPENED);
    expect(labels()).toEqual([]);
  });

  it("does not redo past an edit made since", async () => {
    await trimBoth();
    stepPlan("undo");
    await historySettled();
    stepPlan("undo");
    await historySettled();
    const answer = holdTrim();
    stepPlan("redo");
    stepPlan("redo");
    trim(THIRD.id, 30);
    await answer();

    expect(startsAt()).toEqual([10, AS_OPENED[1], 30]);
    expect(failed).toEqual(["There is nothing to redo."]);
  });
});

describe("holding the key", () => {
  const press = (repeat: boolean) =>
    onHistoryKey(
      {
        key: "z",
        metaKey: true,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        repeat,
        target: null,
        defaultPrevented: false,
        preventDefault: () => {},
      },
      null,
    );

  it("undoes nothing more once it has been let go", async () => {
    await trimBoth();
    const answer = holdTrim();
    press(false);
    for (let repeat = 0; repeat < 20; repeat += 1) press(true);
    await answer();
    expect(labels()).toEqual([`Trim ${titleOf(FIRST.trackId)}`]);
    expect(startsAt()[0]).toBe(10);
  });

  it("goes on to the next edit when the server has answered for the last", async () => {
    await trimBoth();
    press(false);
    await historySettled();
    press(true);
    await historySettled();
    expect(labels()).toEqual([]);
  });

  it("says nothing about having come to the end", async () => {
    await trimBoth();
    for (let repeat = 0; repeat < 6; repeat += 1) {
      press(repeat > 0);
      await historySettled();
    }
    expect(labels()).toEqual([]);
    expect(failed).toEqual([]);
    // A press of its own is answered.
    press(false);
    expect(failed).toEqual(["There is nothing to undo."]);
  });

  it("does not drop separate presses", async () => {
    await trimBoth();
    const answer = holdTrim();
    press(false);
    press(false);
    await answer();
    expect(labels()).toEqual([]);
  });
});
