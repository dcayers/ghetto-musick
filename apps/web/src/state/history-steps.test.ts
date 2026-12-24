import { beforeEach, describe, expect, it, vi } from "vitest";

import * as setApi from "../lib/set-api.js";
import { ACTIVE_SET, NODES, TRACKS, TRANSITIONS } from "../lib/workspace-data.js";
import { stepPlan, stepText } from "./history-shortcuts.js";
import { historySettled, useWorkspace } from "./workspace.js";

vi.mock("../lib/set-api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof setApi>()),
  trimSetItem: vi.fn(),
}));

/**
 * What is said of an undo and a redo.
 *
 * The store takes the step. What matters here is that each step that happened
 * is named, once, and that one that did not is left to the store to explain.
 */

const api = vi.mocked(setApi);
type ItemDto = Awaited<ReturnType<typeof setApi.trimSetItem>>;

const [FIRST, SECOND] = ACTIVE_SET.items as [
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

function answerTrims(): void {
  api.trimSetItem.mockImplementation(async (_setId, itemId, points) =>
    ({ id: itemId, trackId: "", position: 0, notes: null, ...points }) as unknown as ItemDto,
  );
}

beforeEach(async () => {
  vi.clearAllMocks();
  await historySettled();
  answerTrims();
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
    api.trimSetItem.mockRejectedValueOnce(new Error("The server is away"));
    stepPlan("undo");
    // Behind it, and dropped with it.
    stepPlan("redo");
    await historySettled();
    await settle();
    expect(said).toEqual([`Undid: trim ${titleOf(SECOND.trackId)}`]);
    expect(failed).toHaveLength(1);

    // And what was waiting is forgotten: the next step is named as itself.
    stepPlan("undo");
    await historySettled();
    await settle();
    expect(said.at(-1)).toBe(`Undid: trim ${titleOf(SECOND.trackId)}`);
    expect(said).toHaveLength(2);
  });
});
