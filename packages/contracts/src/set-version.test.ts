import { describe, expect, it } from "vitest";

import { defaultSetEffectParams, setEffectKinds } from "./set-effect.js";
import { setVersionDetailSchema, setVersionEffectSchema } from "./set-version.js";

const clip = (over: Record<string, unknown> = {}) => ({
  itemPosition: 0,
  kind: "gain",
  startSeconds: 60,
  durationSeconds: 15,
  params: defaultSetEffectParams.gain,
  ...over,
});

const ID = "019437a0-0000-7000-8000-000000000001";

const detail = (effectCount: number | null, effects: unknown) => ({
  version: {
    id: ID,
    setId: ID,
    number: 1,
    setRevision: 1,
    name: "Friday",
    targetBpm: null,
    targetKey: null,
    itemCount: 0,
    effectCount,
    errorCount: 0,
    warningCount: 0,
    contentHash: "0".repeat(64),
    publishedAt: "2026-12-24T12:00:00.000Z",
  },
  items: [],
  transitions: [],
  effects,
  validation: { algorithmVersion: 1, issues: [] },
});

describe("a published effect", () => {
  // The guard against a sixth kind being added to the live effects alone: such
  // a clip could be placed, and then the set could not be published.
  it.each(setEffectKinds)("can be every kind a live one can: %s", (kind) => {
    const effect = clip({ kind, params: defaultSetEffectParams[kind] });
    expect(setVersionEffectSchema.parse(effect)).toEqual(effect);
  });

  it("takes only its own kind's parameters, as a live one does", () => {
    expect(
      setVersionEffectSchema.safeParse(clip({ params: defaultSetEffectParams.filter })).success,
    ).toBe(false);
  });

  it("says which item it sits on", () => {
    expect(setVersionEffectSchema.safeParse(clip({ itemPosition: undefined })).success).toBe(false);
    expect(setVersionEffectSchema.safeParse(clip({ itemPosition: -1 })).success).toBe(false);
  });
});

describe("a published version", () => {
  it("has effects, has none, or predates recording them, and says which", () => {
    expect(setVersionDetailSchema.safeParse(detail(1, [clip()])).success).toBe(true);
    expect(setVersionDetailSchema.safeParse(detail(0, [])).success).toBe(true);
    expect(setVersionDetailSchema.safeParse(detail(null, null)).success).toBe(true);
    // Never left out: silence would be read as none.
    expect(setVersionDetailSchema.safeParse(detail(0, undefined)).success).toBe(false);
  });
});
