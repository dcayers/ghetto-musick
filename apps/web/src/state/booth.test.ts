import { beforeEach, describe, expect, it } from "vitest";

import {
  BOOTH_START,
  REFUSE_NO_BOOTH_REDO,
  REFUSE_NO_BOOTH_UNDO,
  useBooth,
  type BoothPosition,
} from "./booth.js";
import { runHistoryShortcut } from "./history-shortcuts.js";
import { HISTORY_LIMIT, useWorkspace, type HistoryEntry } from "./workspace.js";

/**
 * "Played it", and the way back from it.
 *
 * The booth's position is session-local, so a step is a pure position swap:
 * nothing is sent anywhere and there is nothing to mock. What these pin down
 * is the part a mis-tap depends on — that an undo lands exactly where the DJ
 * was, branch choice included, and that it never touches the plan.
 */

const second: BoothPosition = { index: 1, offPlanId: null, tookInstead: null };
const third: BoothPosition = { index: 2, offPlanId: null, tookInstead: null };

beforeEach(() => {
  useBooth.getState().reset();
  useWorkspace.setState({ boothOpen: false, messages: [], undoOffer: null, past: [], future: [] });
});

describe("the booth history", () => {
  it("records Played it as one step and moves to the next track", () => {
    useBooth.getState().play(second, { from: "Innerbloom", to: "Opus" });

    const { position, past, future } = useBooth.getState();
    expect(position).toEqual(second);
    expect(past).toHaveLength(1);
    expect(past[0]).toMatchObject({ from: "Innerbloom", to: "Opus", before: BOOTH_START, after: second });
    expect(future).toEqual([]);
  });

  it("puts the DJ back exactly where they were, and says where that is", () => {
    useBooth.getState().play(second, { from: "Innerbloom", to: "Opus" });

    expect(useBooth.getState().undo()).toBeNull();

    expect(useBooth.getState().position).toEqual(BOOTH_START);
    expect(useBooth.getState().past).toEqual([]);
    expect(useBooth.getState().future).toHaveLength(1);
    const said = useWorkspace.getState().messages.at(-1);
    expect(said).toMatchObject({ tone: "info", message: "Undid Played it. Back to Innerbloom." });
  });

  it("restores a chosen branch, so an undo does not silently fall back to the plan", () => {
    useBooth.getState().chooseRoute("tx-branch");
    const branched = useBooth.getState().position;
    useBooth.getState().play(
      { index: 0, offPlanId: "trk-elsewhere", tookInstead: null },
      { from: "Innerbloom", to: "Elsewhere" },
    );

    useBooth.getState().undo();

    expect(useBooth.getState().position).toEqual(branched);
    expect(useBooth.getState().position.tookInstead).toBe("tx-branch");
  });

  it("walks back several plays in order, and redoes them in order", () => {
    const { play } = useBooth.getState();
    play(second, { from: "A", to: "B" });
    play(third, { from: "B", to: "C" });

    useBooth.getState().undo();
    expect(useBooth.getState().position).toEqual(second);
    useBooth.getState().undo();
    expect(useBooth.getState().position).toEqual(BOOTH_START);

    expect(useBooth.getState().redo()).toBeNull();
    expect(useBooth.getState().position).toEqual(second);
    expect(useWorkspace.getState().messages.at(-1)?.message).toBe("Now playing B.");
    useBooth.getState().redo();
    expect(useBooth.getState().position).toEqual(third);
  });

  it("clears the redo stack when the DJ plays on after an undo", () => {
    useBooth.getState().play(second, { from: "A", to: "B" });
    useBooth.getState().undo();

    useBooth.getState().play(third, { from: "A", to: "C" });

    expect(useBooth.getState().future).toEqual([]);
    expect(useBooth.getState().redo()).toBe(REFUSE_NO_BOOTH_REDO);
  });

  it("refuses an empty stack with a sentence, said as a failure", () => {
    expect(useBooth.getState().undo()).toBe(REFUSE_NO_BOOTH_UNDO);
    expect(useBooth.getState().position).toEqual(BOOTH_START);
    expect(useWorkspace.getState().messages.at(-1)).toMatchObject({
      tone: "failure",
      message: REFUSE_NO_BOOTH_UNDO,
    });
  });

  it("caps the past at HISTORY_LIMIT, dropping the oldest", () => {
    for (let i = 1; i <= HISTORY_LIMIT + 5; i += 1) {
      useBooth.getState().play({ index: i, offPlanId: null, tookInstead: null }, { from: `${i - 1}`, to: `${i}` });
    }
    const { past } = useBooth.getState();
    expect(past).toHaveLength(HISTORY_LIMIT);
    expect(past[0]?.from).toBe("5");
  });

  it("does not record choosing a route — only playing one is a step", () => {
    useBooth.getState().chooseRoute("tx-branch");
    expect(useBooth.getState().past).toEqual([]);
    expect(useBooth.getState().position.tookInstead).toBe("tx-branch");
  });

  it("starts the next visit at the top with nothing to undo", () => {
    useBooth.getState().play(second, { from: "A", to: "B" });
    useBooth.getState().reset();
    expect(useBooth.getState()).toMatchObject({ position: BOOTH_START, past: [], future: [] });
  });

  it("never enters the plan's history", () => {
    useBooth.getState().play(second, { from: "A", to: "B" });
    useBooth.getState().undo();
    useBooth.getState().redo();
    expect(useWorkspace.getState().past).toEqual([]);
    expect(useWorkspace.getState().future).toEqual([]);
  });

  it("follows Play to where it is, with no step to take back", () => {
    const { play, chooseRoute, follow } = useBooth.getState();
    play(second, { from: "Innerbloom", to: "Opus" });
    chooseRoute("tx-branch");

    follow(2);

    expect(useBooth.getState()).toMatchObject({ position: third, past: [], future: [] });
  });
});

describe("Cmd-Z routing", () => {
  /** A plan entry, so a mis-routed chord would visibly step it. */
  const planEntry = { id: 1, label: "Move Innerbloom" } as HistoryEntry;

  it("steps the booth, and only the booth, while the booth is open", () => {
    useWorkspace.setState({ boothOpen: true, past: [planEntry] });
    useBooth.getState().play(second, { from: "A", to: "B" });

    runHistoryShortcut("undo");
    expect(useBooth.getState().position).toEqual(BOOTH_START);
    expect(useWorkspace.getState().past).toEqual([planEntry]);

    runHistoryShortcut("redo");
    expect(useBooth.getState().position).toEqual(second);
    expect(useWorkspace.getState().future).toEqual([]);
  });

  it("refuses in the booth rather than reaching past it into the plan", () => {
    useWorkspace.setState({ boothOpen: true, past: [planEntry] });

    runHistoryShortcut("undo");

    expect(useWorkspace.getState().past).toEqual([planEntry]);
    expect(useWorkspace.getState().messages.at(-1)?.message).toBe(REFUSE_NO_BOOTH_UNDO);
  });

  it("leaves the booth alone at the desk", () => {
    useBooth.getState().play(second, { from: "A", to: "B" });

    runHistoryShortcut("undo");

    expect(useBooth.getState().position).toEqual(second);
    expect(useWorkspace.getState().messages.at(-1)?.message).toBe("There is nothing to undo.");
  });
});
