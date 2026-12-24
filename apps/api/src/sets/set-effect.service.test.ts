import { describe, expect, it } from "vitest";
import type { SetItemEffect } from "@flowgraph/db";
import {
  MAX_EFFECTS_PER_SET,
  defaultSetEffectParams,
  setEffectKinds,
  type CreateSetEffectInput,
} from "@flowgraph/contracts";

import type {
  CreateEffectResult,
  SetEffectPatch,
  SetEffectRepository,
  UpdateEffectResult,
} from "./set-effect.repository.js";
import {
  SetEffectLimitError,
  SetEffectNotFoundError,
  SetEffectParamsMismatchError,
  SetEffectService,
} from "./set-effect.service.js";
import { SetItemNotFoundError, SetNotFoundError } from "./set.service.js";

/**
 * The service's decisions, against an in-memory repository.
 *
 * Scoping, locking and the cap's count are the integration suite's job. This
 * covers what the service decides around them: which parameters a clip is given
 * and allowed, and how each outcome reaches the caller.
 */

const NOW = new Date("2026-12-24T12:00:00.000Z");
const SET = "019437a0-0000-7000-8000-000000000001";
const ITEM = "019437a0-0000-7000-8000-000000000002";
const EFFECT = "019437a0-0000-7000-8000-000000000003";

function row(over: Partial<Record<keyof SetItemEffect, unknown>> = {}): SetItemEffect {
  return {
    id: EFFECT,
    workspaceId: "ws-1",
    setId: SET,
    setItemId: ITEM,
    kind: "gain",
    startSeconds: 30,
    durationSeconds: 8,
    params: { from: 1, to: 0 },
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  } as unknown as SetItemEffect;
}

/** Holds one effect, or none, and can be told to answer a write otherwise. */
function setup(
  options: {
    stored?: SetItemEffect | null;
    create?: CreateEffectResult;
    update?: UpdateEffectResult;
  } = {},
) {
  let stored = options.stored === undefined ? row() : options.stored;
  const patches: SetEffectPatch[] = [];
  const limits: number[] = [];

  const repository: Pick<
    SetEffectRepository,
    "listEffects" | "findEffect" | "createEffect" | "updateEffect" | "deleteEffect"
  > = {
    async listEffects() {
      return stored ? [stored] : null;
    },
    async findEffect() {
      return stored;
    },
    async createEffect(_workspaceId, _setId, input, limit) {
      limits.push(limit);
      return options.create ?? { kind: "created", effect: row({ ...input }) };
    },
    async updateEffect(_workspaceId, _setId, _effectId, patch) {
      patches.push(patch);
      if (options.update) return options.update;
      if (!stored) return { kind: "effect-not-found" };
      stored = row({ ...stored, ...patch });
      return { kind: "updated", effect: stored };
    },
    async deleteEffect() {
      return stored !== null;
    },
  };

  return { service: new SetEffectService(repository as SetEffectRepository), patches, limits };
}

const at = { setItemId: ITEM, startSeconds: 30, durationSeconds: 8 };
const gain: CreateSetEffectInput = { ...at, kind: "gain" };

describe("SetEffectService", () => {
  it("returns numbers and ISO timestamps, not what the database hands back", async () => {
    const { service } = setup({
      // Prisma's Decimal, which JSON would send as a string.
      stored: row({ startSeconds: { valueOf: () => "30.250" }, durationSeconds: "8.000" }),
    });

    expect(await service.listEffects("ws-1", SET)).toEqual([
      {
        id: EFFECT,
        setId: SET,
        setItemId: ITEM,
        kind: "gain",
        startSeconds: 30.25,
        durationSeconds: 8,
        params: { from: 1, to: 0 },
        createdAt: NOW.toISOString(),
        updatedAt: NOW.toISOString(),
      },
    ]);
  });

  it.each(setEffectKinds)("gives a %s created without parameters its defaults", async (kind) => {
    const { service } = setup();
    const created = await service.createEffect("ws-1", SET, { ...at, kind });

    expect(created.kind).toBe(kind);
    expect(created.params).toEqual(defaultSetEffectParams[kind]);
  });

  it("keeps the parameters it was given", async () => {
    const { service, limits } = setup();
    const created = await service.createEffect("ws-1", SET, {
      ...at,
      kind: "gain",
      params: { from: 0.2, to: 1.1 },
    });

    expect(created.params).toEqual({ from: 0.2, to: 1.1 });
    expect(limits).toEqual([MAX_EFFECTS_PER_SET]);
  });

  it.each<[CreateEffectResult, new (...args: never[]) => Error]>([
    [{ kind: "set-not-found" }, SetNotFoundError],
    [{ kind: "item-not-found", itemId: ITEM }, SetItemNotFoundError],
    [{ kind: "limit-reached" }, SetEffectLimitError],
  ])("turns a create that found $kind into its error", async (create, error) => {
    const { service } = setup({ create });
    await expect(service.createEffect("ws-1", SET, gain)).rejects.toBeInstanceOf(error);
  });

  it("changes only the fields it was sent", async () => {
    const { service, patches } = setup();
    const updated = await service.updateEffect("ws-1", SET, EFFECT, { startSeconds: 45 });

    expect(patches).toEqual([{ startSeconds: 45 }]);
    expect(updated).toMatchObject({ startSeconds: 45, durationSeconds: 8, kind: "gain" });
  });

  it("refuses another kind's parameters before writing anything", async () => {
    const { service, patches } = setup();

    const refused = service.updateEffect("ws-1", SET, EFFECT, {
      params: defaultSetEffectParams.filter,
    });
    await expect(refused).rejects.toBeInstanceOf(SetEffectParamsMismatchError);
    await expect(refused).rejects.toThrow("These are not the parameters of a gain effect");
    expect(patches).toEqual([]);
  });

  it("reports an effect that is not there, on update and on delete", async () => {
    const { service, patches } = setup({ stored: null });

    await expect(
      service.updateEffect("ws-1", SET, EFFECT, { startSeconds: 1 }),
    ).rejects.toBeInstanceOf(SetEffectNotFoundError);
    await expect(service.deleteEffect("ws-1", SET, EFFECT)).rejects.toBeInstanceOf(
      SetEffectNotFoundError,
    );
    expect(patches).toEqual([]);
  });

  it("reports an effect that went away between the read and the write", async () => {
    const { service } = setup({ update: { kind: "effect-not-found" } });

    await expect(
      service.updateEffect("ws-1", SET, EFFECT, { startSeconds: 1 }),
    ).rejects.toBeInstanceOf(SetEffectNotFoundError);
  });

  it("names the item an effect could not be moved to", async () => {
    const other = "019437a0-0000-7000-8000-000000000009";
    const { service } = setup({ update: { kind: "item-not-found", itemId: other } });

    await expect(
      service.updateEffect("ws-1", SET, EFFECT, { setItemId: other }),
    ).rejects.toThrow(new SetItemNotFoundError(other).message);
  });

  it("reports a set it cannot see as not found, rather than as having no effects", async () => {
    const { service } = setup({ stored: null });
    await expect(service.listEffects("ws-1", SET)).rejects.toBeInstanceOf(SetNotFoundError);
  });

  it.each([
    ["a kind the contract does not have", { kind: "flanger" }],
    ["parameters of another kind", { params: { lowDb: 0, midDb: 0, highDb: 0 } }],
  ])("fails loudly on a stored row with %s", async (_name, over) => {
    const { service } = setup({ stored: row(over) });
    await expect(service.listEffects("ws-1", SET)).rejects.toThrow();
  });
});
