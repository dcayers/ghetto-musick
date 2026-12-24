import { describe, expect, it } from "vitest";
import {
  MAX_EFFECT_SECONDS,
  createSetEffectSchema,
  defaultSetEffectParams,
  setEffectKinds,
  setEffectParamsSchema,
  setEffectParamsSchemas,
  setEffectSchema,
  updateSetEffectSchema,
  type SetEffectKind,
} from "./set-effect.js";

const ITEM = "019437a0-0000-7000-8000-000000000001";
const SET = "019437a0-0000-7000-8000-000000000002";
const EFFECT = "019437a0-0000-7000-8000-000000000003";

const clip = (over: Record<string, unknown> = {}) => ({
  setItemId: ITEM,
  kind: "gain",
  startSeconds: 12.5,
  durationSeconds: 8,
  ...over,
});

const pairs = setEffectKinds.flatMap((kind) =>
  setEffectKinds.filter((other) => other !== kind).map((other) => [kind, other] as const),
);

describe("effect parameters", () => {
  it.each(setEffectKinds)("%s accepts its own defaults", (kind) => {
    expect(setEffectParamsSchemas[kind].parse(defaultSetEffectParams[kind])).toEqual(
      defaultSetEffectParams[kind],
    );
  });

  // The pair that matters is filter and gain: without strict objects a gain
  // would take a filter's parameters and drop the mode.
  it.each(pairs)("%s refuses the parameters of %s", (kind, other) => {
    expect(setEffectParamsSchemas[kind].safeParse(defaultSetEffectParams[other]).success).toBe(
      false,
    );
    expect(
      createSetEffectSchema.safeParse(clip({ kind, params: defaultSetEffectParams[other] })).success,
    ).toBe(false);
  });

  it.each(setEffectKinds)("%s survives the any-kind union unchanged", (kind) => {
    expect(setEffectParamsSchema.parse(defaultSetEffectParams[kind])).toEqual(
      defaultSetEffectParams[kind],
    );
  });

  const limits: ReadonlyArray<[SetEffectKind, object, object]> = [
    [
      "filter",
      { mode: "lowpass", from: 0, to: 1 },
      { mode: "lowpass", from: 0, to: 1.01 },
    ],
    ["filter", { mode: "highpass", from: 1, to: 0 }, { mode: "bandpass", from: 1, to: 0 }],
    ["echo", { beats: 0.75, feedback: 0.9, mix: 1 }, { beats: 0.75, feedback: 0.91, mix: 1 }],
    ["echo", { beats: 1, feedback: 0, mix: 0 }, { beats: 2, feedback: 0, mix: 0 }],
    ["reverb", { mix: 0, decaySeconds: 0.2 }, { mix: 0, decaySeconds: 0.1 }],
    ["reverb", { mix: 1, decaySeconds: 10 }, { mix: 1, decaySeconds: 10.1 }],
    ["eq", { lowDb: -26, midDb: 0, highDb: 6 }, { lowDb: -26.1, midDb: 0, highDb: 6 }],
    ["eq", { lowDb: 6, midDb: 6, highDb: 6 }, { lowDb: 6, midDb: 6, highDb: 6.1 }],
    ["gain", { from: 0, to: 1.5 }, { from: 0, to: 1.6 }],
    ["gain", { from: 1.5, to: 0 }, { from: 1.5, to: -0.1 }],
  ];

  it.each(limits)("%s accepts %j and refuses %j", (kind, inside, outside) => {
    expect(setEffectParamsSchemas[kind].safeParse(inside).success).toBe(true);
    expect(setEffectParamsSchemas[kind].safeParse(outside).success).toBe(false);
  });

  it("needs every parameter of the kind", () => {
    expect(setEffectParamsSchemas.eq.safeParse({ lowDb: -26 }).success).toBe(false);
  });
});

describe("creating an effect", () => {
  it.each(setEffectKinds)("takes a %s with no parameters", (kind) => {
    const parsed = createSetEffectSchema.parse(clip({ kind }));
    expect(parsed.kind).toBe(kind);
    expect(parsed.params).toBeUndefined();
  });

  it("refuses a kind that is not in the list", () => {
    expect(createSetEffectSchema.safeParse(clip({ kind: "flanger" })).success).toBe(false);
  });

  it.each([
    ["the start of the track", { startSeconds: 0 }, true],
    ["before the track", { startSeconds: -0.001 }, false],
    ["a day in", { startSeconds: MAX_EFFECT_SECONDS }, true],
    ["past a day in", { startSeconds: MAX_EFFECT_SECONDS + 1 }, false],
    ["one millisecond long", { durationSeconds: 0.001 }, true],
    ["no length", { durationSeconds: 0 }, false],
    ["shorter than can be stored", { durationSeconds: 0.0004 }, false],
    ["a day long", { durationSeconds: MAX_EFFECT_SECONDS }, true],
    ["longer than a day", { durationSeconds: MAX_EFFECT_SECONDS + 1 }, false],
  ])("on a clip at %s", (_name, over, accepted) => {
    expect(createSetEffectSchema.safeParse(clip(over)).success).toBe(accepted);
  });
});

describe("updating an effect", () => {
  it("accepts any one field alone", () => {
    for (const patch of [
      { setItemId: ITEM },
      { startSeconds: 4 },
      { durationSeconds: 2 },
      { params: defaultSetEffectParams.echo },
    ]) {
      expect(updateSetEffectSchema.parse(patch)).toEqual(patch);
    }
  });

  it("refuses a patch that changes nothing, a lone kind included", () => {
    expect(updateSetEffectSchema.safeParse({}).success).toBe(false);
    expect(updateSetEffectSchema.safeParse({ kind: "echo" }).success).toBe(false);
  });

  it("refuses parameters that belong to no kind", () => {
    expect(updateSetEffectSchema.safeParse({ params: { from: 0 } }).success).toBe(false);
  });
});

describe("an effect as returned", () => {
  it("refuses a kind carrying another kind's parameters", () => {
    const effect = {
      id: EFFECT,
      setId: SET,
      setItemId: ITEM,
      kind: "gain",
      startSeconds: 0,
      durationSeconds: 1,
      params: defaultSetEffectParams.gain,
      createdAt: "2026-12-24T12:00:00.000Z",
      updatedAt: "2026-12-24T12:00:00.000Z",
    };

    expect(setEffectSchema.parse(effect)).toEqual(effect);
    expect(
      setEffectSchema.safeParse({ ...effect, params: defaultSetEffectParams.filter }).success,
    ).toBe(false);
  });
});
