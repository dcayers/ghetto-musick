import { describe, expect, it } from "vitest";

import { takesHold } from "./use-hold.js";

describe("what takes hold of an edge", () => {
  const press = (button: number, ctrlKey = false) => ({ button, ctrlKey });

  it("is the first button, and no other", () => {
    expect(takesHold(press(0), "MacIntel")).toBe(true);
    expect(takesHold(press(1), "MacIntel")).toBe(false);
    expect(takesHold(press(2), "Win32")).toBe(false);
  });

  it("is not a press with Control on a Mac, which opens a menu", () => {
    expect(takesHold(press(0, true), "MacIntel")).toBe(false);
    expect(takesHold(press(0, true), "Win32")).toBe(true);
    expect(takesHold(press(0, true), "Linux x86_64")).toBe(true);
  });
});
