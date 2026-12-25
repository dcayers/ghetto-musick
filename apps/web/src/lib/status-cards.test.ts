import { describe, expect, it } from "vitest";

import type { StatusTone, WorkspaceMessage } from "../state/workspace.js";
import { NO_CARDS, nextCards, type StatusCards } from "./status-cards.js";

const CLOSED = "Spotify lists no open app.";

/**
 * The region over a store of messages, which are said, dismissed and let go of
 * as the real ones are.
 */
function region() {
  let messages: WorkspaceMessage[] = [];
  let state: StatusCards = NO_CARDS;
  let lastId = 0;
  const draw = () => {
    state = nextCards(state, messages);
    if (state.stale.length === 0) return;
    messages = messages.filter(({ id }) => !state.stale.includes(id));
    state = nextCards(state, messages);
  };
  const push = (message: string, tone: StatusTone) => {
    lastId += 1;
    messages = [...messages, { id: lastId, message, tone, transient: tone === "info" }];
  };
  return {
    say: (...said: string[]) => {
      for (const message of said) push(message, "info");
      draw();
    },
    fail: (...said: string[]) => {
      for (const message of said) push(message, "failure");
      draw();
    },
    dismiss: (message: string) => {
      messages = messages.filter((held) => held.message !== message);
      draw();
    },
    /** As a surface that takes its own old message down before saying it again. */
    failAnew: (message: string) => {
      messages = messages.filter((held) => held.message !== message);
      push(message, "failure");
      draw();
    },
    correct: (message: string, instead: string) => {
      messages = messages.map((held) =>
        held.message === message ? { ...held, message: instead } : held,
      );
      draw();
    },
    shown: () => state.cards.map(({ message, times }) => (times === 1 ? message : `${message} ×${times}`)),
    keys: () => state.cards.map(({ key }) => key),
    held: () => messages.length,
  };
}

describe("the cards of the status region", () => {
  it("shows a failure that repeats once, and counts it", () => {
    const status = region();
    for (let press = 0; press < 4; press += 1) status.fail(CLOSED);
    expect(status.shown()).toEqual([`${CLOSED} ×4`]);
    // One message is left standing, so the copies cannot push another out.
    expect(status.held()).toBe(1);
  });

  it("says a message in other words on the same card once it is corrected", () => {
    const status = region();
    status.fail("Could not make 2 of your changes: trim Opus and split Strobe.", CLOSED);
    const keys = status.keys();
    status.correct(
      "Could not make 2 of your changes: trim Opus and split Strobe.",
      "Could not split Strobe.",
    );
    expect(status.shown()).toEqual(["Could not split Strobe.", CLOSED]);
    expect(status.keys()).toEqual(keys);
  });

  it("keeps the card and its place when it is refreshed", () => {
    const status = region();
    status.fail(CLOSED);
    status.fail("Could not save the set.");
    const keys = status.keys();
    status.fail(CLOSED);
    expect(status.shown()).toEqual([`${CLOSED} ×2`, "Could not save the set."]);
    expect(status.keys()).toEqual(keys);
  });

  it("counts on when the old message was taken down as the new one was said", () => {
    const status = region();
    status.fail(CLOSED);
    status.failAnew(CLOSED);
    expect(status.shown()).toEqual([`${CLOSED} ×2`]);
  });

  it("starts counting again after it was dismissed", () => {
    const status = region();
    status.fail(CLOSED);
    status.fail(CLOSED);
    status.dismiss(CLOSED);
    expect(status.shown()).toEqual([]);
    status.fail(CLOSED);
    expect(status.shown()).toEqual([CLOSED]);
  });

  it("shows different failures side by side", () => {
    const status = region();
    status.fail(CLOSED);
    status.fail("Could not save the set.");
    expect(status.shown()).toEqual([CLOSED, "Could not save the set."]);
  });

  it("puts an ordinary message in the place of the one before it", () => {
    const status = region();
    status.say("Cursor at 0:15.");
    status.say("Loop off.");
    status.say("Loop on, 0:15 to 0:30.");
    expect(status.shown()).toEqual(["Loop on, 0:15 to 0:30."]);
    expect(status.held()).toBe(1);
  });

  it("keeps what was said in the same moment together", () => {
    const status = region();
    status.say("Cursor at 0:15.");
    status.say("Connection cancelled.", "Press a node to start a connection.");
    expect(status.shown()).toEqual([
      "Connection cancelled.",
      "Press a node to start a connection.",
    ]);
  });

  it("does not count an ordinary message, and keeps its card", () => {
    const status = region();
    status.say("Cursor at the start.");
    const keys = status.keys();
    status.say("Cursor at the start.");
    expect(status.keys()).toEqual(keys);
    expect(status.held()).toBe(1);
  });

  it("never takes a failure away for an ordinary message, nor the other way round", () => {
    const status = region();
    status.fail(CLOSED);
    status.say("Loop off.");
    expect(status.shown()).toEqual([CLOSED, "Loop off."]);
    status.fail("Could not save the set.");
    expect(status.shown()).toEqual([CLOSED, "Loop off.", "Could not save the set."]);
  });
});
