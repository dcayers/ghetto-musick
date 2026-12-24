import { describe, expect, it } from "vitest";

import { streamingKey } from "./import.repository.js";

/**
 * The exact key a streaming track without a provider id is matched on.
 *
 * A re-import finds its row by this string, so a change to it, however
 * small, turns every such track into a new one.
 */

describe("streamingKey", () => {
  // The separator, built from its code so this file never holds the
  // character or an escape that could be mistyped the same way twice.
  const NUL = String.fromCharCode(0);

  it("joins the folded title and artist on U+0000", () => {
    const key = streamingKey("Awake", "Solomun");

    expect(key).toBe(`awake${NUL}solomun`);
    // One character between them, and it is code 0: not the six characters
    // of an escape that was never interpreted.
    expect(key).toHaveLength("awake".length + 1 + "solomun".length);
    expect(key.charCodeAt("awake".length)).toBe(0);
  });

  it("trims and folds case, so a retyped title is the same key", () => {
    expect(streamingKey("  AWAKE ", " solomun  ")).toBe(streamingKey("Awake", "Solomun"));
  });

  it("keeps apart two tracks whose title and artist only agree when run together", () => {
    expect(streamingKey("ab", "c")).not.toBe(streamingKey("a", "bc"));
  });
});
