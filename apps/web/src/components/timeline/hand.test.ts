import { describe, expect, it } from "vitest";

import { createHand, cursorWaitsFor, editWaitsFor } from "./hand.js";

describe("the hand", () => {
  const [first, second] = [{}, {}];

  it("holds one thing at a time, whichever handle it is by", () => {
    const hand = createHand();
    expect(hand.holding()).toBeNull();
    expect(hand.take(first, "edge")).toBe(true);
    expect(hand.take(second, "effect")).toBe(false);
    expect(hand.take(first, "edge")).toBe(false);
    expect(hand.holding()).toBe("edge");
  });

  it("is let go of by what has it, and by nothing else", () => {
    const hand = createHand();
    hand.take(first, "effect");
    hand.letGo(second);
    expect(hand.holding()).toBe("effect");
    hand.letGo(first);
    hand.letGo(first);
    expect(hand.holding()).toBeNull();
    expect(hand.take(second, "cursor")).toBe(true);
  });
});

describe("Delete", () => {
  it("waits for whatever is in hand, and says what that is", () => {
    expect(editWaitsFor("edge", "remove the song")).toBe(
      "Let go of the edge first, then remove the song.",
    );
    expect(editWaitsFor("box", "remove the effects")).toBe(
      "Let go of the selection box first, then remove the effects.",
    );
    expect(editWaitsFor("effect", "remove the effect")).toMatch(/^Let go of the effect first/);
    expect(editWaitsFor("cursor", "remove the effect")).toMatch(/^Let go of the cursor first/);
    expect(editWaitsFor(null, "remove the song")).toBeNull();
  });
});

describe("the cursor's keys", () => {
  it("wait for an edge, which moves the clock, and for the cursor itself", () => {
    expect(cursorWaitsFor("edge")).toBe("Let go of the edge first, then move the cursor.");
    expect(cursorWaitsFor("cursor")).toBe(
      "Let go of the cursor first, then move it with the keys.",
    );
  });

  it("work with an effect or a box in hand, and with nothing", () => {
    expect([cursorWaitsFor("effect"), cursorWaitsFor("box"), cursorWaitsFor(null)]).toEqual([
      null,
      null,
      null,
    ]);
  });
});
