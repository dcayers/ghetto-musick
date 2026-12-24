import { describe, expect, it } from "vitest";

import { streamingKey, withoutNulls } from "./import.repository.js";

/**
 * The two pure helpers a re-import leans on.
 *
 * What they do to a row is proved against Postgres in
 * `import.integration.test.ts`. These pin the parts that need no database:
 * the exact key a streaming track is matched on, and exactly which fields an
 * update leaves out.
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

describe("withoutNulls", () => {
  it("leaves out every field that is null, so an update does not name its column", () => {
    const fields = withoutNulls({ title: "Awake", album: null, durationSeconds: null, bpm: 124 });

    expect(fields).toEqual({ title: "Awake", bpm: 124 });
    // Absent, not present-and-undefined: Prisma reads the two the same way,
    // but a spread over a stored row would not.
    expect(Object.keys(fields)).toEqual(["title", "bpm"]);
  });

  it("keeps values that are merely falsy", () => {
    // `missing: false` is a fact about a file, and a zero-byte file has a
    // size. Only null means there is nothing to write.
    expect(withoutNulls({ missing: false, sizeBytes: 0n, title: "", count: 0 })).toEqual({
      missing: false,
      sizeBytes: 0n,
      title: "",
      count: 0,
    });
  });

  it("returns nothing to write when the source knew nothing", () => {
    expect(withoutNulls({ album: null, genre: null })).toEqual({});
  });
});
