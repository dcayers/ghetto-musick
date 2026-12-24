import { describe, expect, it } from "vitest";

import { isReferenceShells } from "./shortcut-reference.js";

describe("who answers `?`", () => {
  it("is the graph canvas over its own view, and the shell over every other", () => {
    expect(isReferenceShells({ view: "graph", boothOpen: false })).toBe(false);
    expect(isReferenceShells({ view: "timeline", boothOpen: false })).toBe(true);
    expect(isReferenceShells({ view: "list", boothOpen: false })).toBe(true);
  });

  it("is the shell over the booth, whichever view that was opened from", () => {
    for (const view of ["graph", "timeline", "list"] as const) {
      expect(isReferenceShells({ view, boothOpen: true })).toBe(true);
    }
  });
});
