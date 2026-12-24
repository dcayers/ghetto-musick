import "reflect-metadata";
import { describe, expect, it } from "vitest";

import { NoWorkspaceError, UnauthenticatedError } from "../auth/workspace-context.js";
import { SetEffectController } from "./set-effect.controller.js";
import {
  SetEffectLimitError,
  SetEffectNotFoundError,
  SetEffectParamsMismatchError,
} from "./set-effect.service.js";
import { SetItemNotFoundError, SetNotFoundError } from "./set.service.js";

/**
 * The effect routes' HTTP binding: who may call, and what each failure becomes.
 * The controller is called as a class, as in `spotify-player.controller.test.ts`.
 */

type Request = Parameters<SetEffectController["listEffects"]>[1];

const SET = "0190a0a0-0000-7000-8000-000000000001";
const ITEM = "0190a0a0-0000-7000-8000-000000000002";
const EFFECT = "0190a0a0-0000-7000-8000-000000000003";

function setup(session: "signed-in" | "signed-out" | "no-workspace" = "signed-in") {
  const calls: string[] = [];
  let failure: Error | null = null;

  const answer = async <T>(call: string, value: T): Promise<T> => {
    calls.push(call);
    if (failure) throw failure;
    return value;
  };
  const effects = {
    listEffects: (workspaceId: string, setId: string) => answer(`list:${workspaceId}:${setId}`, []),
    createEffect: (workspaceId: string, setId: string) =>
      answer(`create:${workspaceId}:${setId}`, { id: EFFECT }),
    updateEffect: (workspaceId: string, setId: string, effectId: string) =>
      answer(`update:${workspaceId}:${setId}:${effectId}`, { id: EFFECT }),
    deleteEffect: (workspaceId: string, setId: string, effectId: string) =>
      answer(`delete:${workspaceId}:${setId}:${effectId}`, undefined),
  };

  const workspaces = {
    resolve: async () => {
      if (session === "signed-out") throw new UnauthenticatedError();
      if (session === "no-workspace") throw new NoWorkspaceError("user-1");
      return { userId: "user-1", workspaceId: "ws-1", role: "OWNER" };
    },
  };

  const controller = new SetEffectController();
  Object.assign(controller, { effects, workspaces });

  const request = { headers: {} } as unknown as Request;
  const one = { setId: SET, effectId: EFFECT };
  const every = [
    () => controller.listEffects({ setId: SET }, request),
    () =>
      controller.createEffect(
        { setId: SET },
        { setItemId: ITEM, kind: "echo", startSeconds: 0, durationSeconds: 4 },
        request,
      ),
    () => controller.updateEffect(one, { startSeconds: 2 }, request),
    () => controller.deleteEffect(one, request),
  ];

  return {
    every,
    calls,
    failWith: (error: Error) => {
      failure = error;
    },
  };
}

const statusOf = (error: unknown) => (error as { getStatus(): number }).getStatus();

describe("set effect routes", () => {
  it.each([
    ["signed-out", 401],
    ["no-workspace", 403],
  ] as const)("answers a %s caller %i, and does nothing", async (session, status) => {
    const { every, calls } = setup(session);

    for (const call of every) {
      expect(statusOf(await call().catch((error: unknown) => error))).toBe(status);
    }
    expect(calls).toEqual([]);
  });

  it("acts in the session's workspace, on the set and effect in the path", async () => {
    const { every, calls } = setup();
    const answers = [];
    for (const call of every) answers.push(await call());

    expect(calls).toEqual([
      `list:ws-1:${SET}`,
      `create:ws-1:${SET}`,
      `update:ws-1:${SET}:${EFFECT}`,
      `delete:ws-1:${SET}:${EFFECT}`,
    ]);
    expect(answers).toEqual([{ items: [] }, { id: EFFECT }, { id: EFFECT }, undefined]);
  });

  it.each<[string, Error, number]>([
    ["a set that is not in the workspace", new SetNotFoundError(SET), 404],
    ["an item that is not in the set", new SetItemNotFoundError(ITEM), 404],
    ["an effect that is not in the set", new SetEffectNotFoundError(EFFECT), 404],
    ["another kind's parameters", new SetEffectParamsMismatchError("echo"), 400],
    ["a full set", new SetEffectLimitError(500), 409],
  ])("answers %s with the agreed status", async (_name, error, status) => {
    const { every, failWith } = setup();
    failWith(error);

    for (const call of every) {
      expect(statusOf(await call().catch((thrown: unknown) => thrown))).toBe(status);
    }
  });

  it("does not dress up a failure it has no status for", async () => {
    const { every, failWith } = setup();
    const bug = new TypeError("undefined is not a function");
    failWith(bug);

    for (const call of every) await expect(call()).rejects.toBe(bug);
  });
});
