import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { InvalidRankError } from "@flowgraph/domain";
import type { SetContents } from "@flowgraph/contracts";

import { NoWorkspaceError, UnauthenticatedError } from "../auth/workspace-context.js";
import { SetChangedError, SetEditListError, SetEditsRefusedError } from "./set-edit-plan.js";
import { SetEditController } from "./set-edit.controller.js";
import { InvalidSetEditError, SetEditService } from "./set-edit.service.js";
import {
  SetEffectLimitError,
  SetEffectNotFoundError,
  SetEffectParamsMismatchError,
} from "./set-effect.service.js";
import {
  SetItemNotFoundError,
  SetItemTrimError,
  SetNotFoundError,
  TrackNotInWorkspaceError,
} from "./set.service.js";

/** The route's HTTP binding: who may call, and what each refusal becomes. */

type Request = Parameters<SetEditController["applyEdits"]>[2];
type Refusal = { getStatus(): number; getResponse(): Record<string, unknown> };

const SET = "0190a0a0-0000-7000-8000-000000000001";
const ROW = "0190a0a0-0000-7000-8000-000000000002";
const CURRENT = { items: [], effects: [] } as unknown as SetContents;

function setup(
  service: object,
  session: "signed-in" | "signed-out" | "no-workspace" = "signed-in",
) {
  const controller = new SetEditController();
  Object.assign(controller, {
    edits: service,
    workspaces: {
      resolve: async () => {
        if (session === "signed-out") throw new UnauthenticatedError();
        if (session === "no-workspace") throw new NoWorkspaceError("user-1");
        return { userId: "user-1", workspaceId: "ws-1", role: "OWNER" };
      },
    },
  });
  return (body: Parameters<SetEditController["applyEdits"]>[1] = { edits: [{}] }) =>
    controller.applyEdits({ setId: SET }, body, { headers: {} } as unknown as Request);
}

const thrownBy = (call: Promise<unknown>) =>
  call.then(
    () => expect.unreachable("it was answered"),
    (error: unknown) => error as Refusal,
  );

describe("the edits route", () => {
  it.each([
    ["signed-out", 401],
    ["no-workspace", 403],
  ] as const)("answers a %s caller %i, and does nothing", async (session, status) => {
    const send = setup({ applyEdits: () => expect.unreachable("it was asked") }, session);
    expect((await thrownBy(send())).getStatus()).toBe(status);
  });

  it("acts in the session's workspace, on the set in the path", async () => {
    const send = setup({ applyEdits: async (...asked: unknown[]) => asked });
    const body = { version: 4, edits: [{ op: "removeItem", itemId: ROW }] };
    expect(await send(body)).toEqual(["ws-1", SET, body]);
  });

  it.each<[string, Error, number, string]>([
    ["a set that has changed", new SetChangedError("notes"), 409, "changed"],
    ["a full set", new SetEffectLimitError(500), 409, "effect-limit"],
    ["no such set", new SetNotFoundError(SET), 404, "not-found"],
    ["no such item", new SetItemNotFoundError(ROW), 404, "not-found"],
    ["no such effect", new SetEffectNotFoundError(ROW), 404, "not-found"],
    ["no such track", new TrackNotInWorkspaceError(), 404, "not-found"],
    ["crossed points", new SetItemTrimError(), 422, "invalid-edit"],
    ["another kind's parameters", new SetEffectParamsMismatchError("echo"), 422, "invalid-edit"],
    ["a ref that is not given", new SetEditListError("No earlier edit"), 422, "invalid-edit"],
    ["corrupt ranks", new InvalidRankError("Lower", "A"), 422, "invalid-edit"],
  ])("answers %s with the edit, its reason and the set as it is", async (_name, reason, status, code) => {
    const refusal = new SetEditsRefusedError(reason, 3);
    refusal.current = CURRENT;
    const thrown = await thrownBy(setup({ applyEdits: () => Promise.reject(refusal) })());

    expect(thrown.getStatus()).toBe(status);
    expect(thrown.getResponse()).toMatchObject({
      statusCode: status,
      code,
      message: reason.message,
      details: { index: 3, field: code === "changed" ? "notes" : null, current: CURRENT },
    });
  });

  it("says all that is wrong with an edit, and asks the database nothing", async () => {
    const send = setup(new SetEditService({ edit: () => expect.unreachable("it was asked") } as never));
    const edits = [
      { op: "removeItem", itemId: ROW },
      { op: "updateItem", itemId: "Opus", changes: { inSeconds: 9, outSeconds: 8 } },
      { op: "dance" },
    ];
    const thrown = await thrownBy(send({ edits }));

    expect(thrown.getStatus()).toBe(422);
    expect(thrown.getResponse()).toMatchObject({
      code: "invalid-edit",
      message: "Invalid UUID",
      details: {
        index: 1,
        field: null,
        current: null,
        errors: [
          { path: ["itemId"], message: "Invalid UUID" },
          { path: ["changes", "outSeconds"], message: "The out point must come after the in point" },
        ],
      },
    });
  });

  it("does not dress up a failure it has no status for", async () => {
    const bug = new TypeError("undefined is not a function");
    for (const thrown of [bug, new SetEditsRefusedError(bug, 0)]) {
      await expect(setup({ applyEdits: () => Promise.reject(thrown) })()).rejects.toBe(bug);
    }
    expect(new InvalidSetEditError([]).message).toBe("Invalid edit");
  });
});
