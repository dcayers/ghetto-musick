import "reflect-metadata";
import { describe, expect, it } from "vitest";

import { NoWorkspaceError, UnauthenticatedError } from "../auth/workspace-context.js";
import { SetController } from "./set.controller.js";
import { SetItemNotFoundError, SetItemTrimError, SetNotFoundError } from "./set.service.js";

/**
 * The HTTP binding of the two routes that trim an item: who may call, and what
 * each failure becomes. The controller is called as a class, as in
 * `set-effect.controller.test.ts`.
 */

type Request = Parameters<SetController["listSets"]>[0];

const SET = "0190a0a0-0000-7000-8000-000000000001";
const ITEM = "0190a0a0-0000-7000-8000-000000000002";
const TRACK = "0190a0a0-0000-7000-8000-000000000003";

function setup(session: "signed-in" | "signed-out" | "no-workspace" = "signed-in") {
  const calls: unknown[][] = [];
  let failure: Error | null = null;

  const answer =
    (name: string) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args]);
      if (failure) throw failure;
      return { id: ITEM };
    };
  const sets = { addItem: answer("add"), updateItem: answer("update") };

  const workspaces = {
    resolve: async () => {
      if (session === "signed-out") throw new UnauthenticatedError();
      if (session === "no-workspace") throw new NoWorkspaceError("user-1");
      return { userId: "user-1", workspaceId: "ws-1", role: "OWNER" };
    },
  };

  const controller = new SetController();
  Object.assign(controller, { sets, workspaces });

  const request = { headers: {} } as unknown as Request;
  const every = [
    () => controller.addItem({ setId: SET }, { trackId: TRACK, inSeconds: 8 }, request),
    () => controller.updateItem({ setId: SET, itemId: ITEM }, { outSeconds: 200 }, request),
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

describe("trimming routes", () => {
  it.each([
    ["signed-out", 401],
    ["no-workspace", 403],
  ] as const)("answer a %s caller %i, and do nothing", async (session, status) => {
    const { every, calls } = setup(session);

    for (const call of every) {
      expect(statusOf(await call().catch((error: unknown) => error))).toBe(status);
    }
    expect(calls).toEqual([]);
  });

  it("act in the session's workspace, on the set and item in the path", async () => {
    const { every, calls } = setup();
    for (const call of every) expect(await call()).toEqual({ id: ITEM });

    expect(calls).toEqual([
      ["add", "ws-1", SET, { trackId: TRACK, inSeconds: 8 }],
      ["update", "ws-1", SET, ITEM, { outSeconds: 200 }],
    ]);
  });

  it.each<[string, Error, number]>([
    ["a set that is not in the workspace", new SetNotFoundError(SET), 404],
    ["an item that is not in the set", new SetItemNotFoundError(ITEM), 404],
    ["points that leave nothing to play", new SetItemTrimError(), 400],
  ])("answer %s with the agreed status", async (_name, error, status) => {
    const { every, failWith } = setup();
    failWith(error);

    for (const call of every) {
      expect(statusOf(await call().catch((thrown: unknown) => thrown))).toBe(status);
    }
  });
});
