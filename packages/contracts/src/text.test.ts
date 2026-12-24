import { describe, expect, it } from "vitest";

import { addSetItemSchema, createSetSchema, updateSetItemSchema, updateSetSchema } from "./set.js";
import { NUL_MESSAGE, storedTextSchema } from "./text.js";

const ID = "019437a0-0000-7000-8000-000000000001";

describe("text that is kept", () => {
  it("is trimmed, and otherwise left as it was typed", () => {
    expect(storedTextSchema.parse("  Long\tblend\n\nthen cut 🎛 \n")).toBe("Long\tblend\n\nthen cut 🎛");
  });

  it.each(["\u0000", "a\u0000b", "end\u0000"])("cannot hold a null character: %j", (text) => {
    expect(storedTextSchema.safeParse(text).success).toBe(false);
  });

  it("keeps a field's own limits beside it", () => {
    const name = storedTextSchema.min(1).max(3);
    expect(name.safeParse("abc").success).toBe(true);
    expect(name.safeParse("  ").success).toBe(false);
    expect(name.safeParse("abcd").success).toBe(false);
    expect(name.safeParse("a\u0000").success).toBe(false);
  });
});

describe("every field of a set that somebody types into", () => {
  it.each([
    ["a new set's name", createSetSchema, { name: "a\u0000b" }],
    ["a set's name", updateSetSchema, { name: "a\u0000b" }],
    ["a new item's note", addSetItemSchema, { trackId: ID, notes: "a\u0000b" }],
    ["an item's note", updateSetItemSchema, { notes: "a\u0000b" }],
  ])("says what is wrong and where, in %s", (_name, schema, body) => {
    const { error } = schema.safeParse(body);
    const path = ["name" in body ? "name" : "notes"];

    expect(error?.issues).toEqual([expect.objectContaining({ message: NUL_MESSAGE, path })]);
  });
});
