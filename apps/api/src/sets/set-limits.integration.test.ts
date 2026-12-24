import "reflect-metadata";
import { beforeEach, describe, expect, it } from "vitest";
import {
  MAX_SET_VERSION_NUMBER,
  addSetItemSchema,
  createSetSchema,
  setVersionNumberParamSchema,
  updateSetItemSchema,
  updateSetSchema,
} from "@flowgraph/contracts";

import { seedTrack, seedWorkspace, useDatabase } from "../testing/harness.js";
import { SetController } from "./set.controller.js";
import { SetRepository } from "./set.repository.js";
import { SetService } from "./set.service.js";
import { SetVersionController } from "./set-version.controller.js";
import { SetVersionRepository } from "./set-version.repository.js";
import { SetVersionService } from "./set-version.service.js";

/**
 * What a request may carry, against what Postgres can hold.
 *
 * The contract is the only thing standing between the two: a value it lets
 * through and the database refuses is a 500. So each limit is tried from both
 * sides, on the routes and with the real columns behind them.
 */
describe("the limits of a set's requests", () => {
  const db = useDatabase();

  let workspaceId: string;
  let trackId: string;
  let setId: string;
  let sets: SetController;
  let versions: SetVersionController;

  const request = { headers: {} } as unknown as Parameters<SetController["listSets"]>[0];

  beforeEach(async () => {
    workspaceId = (await seedWorkspace(db())).workspaceId;
    trackId = await seedTrack(db(), workspaceId);
    const workspaces = { resolve: async () => ({ workspaceId }) };
    sets = new SetController();
    Object.assign(sets, { workspaces, sets: new SetService(new SetRepository(db())) });
    versions = new SetVersionController();
    Object.assign(versions, {
      workspaces,
      versions: new SetVersionService(new SetVersionRepository(db())),
    });
    setId = (await sets.createSet({ name: "Friday" }, request)).id;
  });

  /**
   * The status a caller gets. As the framework does it: what the route's schema
   * refuses is a 400 and never reaches the route, and an error with no status
   * of its own is a 500.
   */
  async function answerTo<T>(
    schema: { safeParse(sent: unknown): { success: boolean; data?: T } },
    sent: unknown,
    route: (parsed: T) => Promise<unknown>,
  ): Promise<number> {
    const parsed = schema.safeParse(sent);
    if (!parsed.success) return 400;
    return route(parsed.data as T).then(
      () => 200,
      (error: { getStatus?: () => number }) => error.getStatus?.() ?? 500,
    );
  }

  /** Every field of these routes that somebody types into, sent as `text`. */
  const typing = (text: string) => ({
    "a new set's name": () =>
      answerTo(createSetSchema, { name: text }, (body) => sets.createSet(body, request)),
    "a set's name": () =>
      answerTo(updateSetSchema, { name: text }, (body) => sets.updateSet({ setId }, body, request)),
    "a new item's note": () =>
      answerTo(addSetItemSchema, { trackId, notes: text }, (body) =>
        sets.addItem({ setId }, body, request),
      ),
    "an item's note": async () => {
      const { id: itemId } = await sets.addItem({ setId }, { trackId }, request);
      return answerTo(updateSetItemSchema, { notes: text }, (body) =>
        sets.updateItem({ setId, itemId }, body, request),
      );
    },
  });
  const fields = Object.keys(typing("")) as Array<keyof ReturnType<typeof typing>>;

  it.each(fields)("refuses a null character in %s", async (field) => {
    expect(await typing("a\u0000b")[field]()).toBe(400);
  });

  it.each(fields)("takes any other character in %s", async (field) => {
    // Every control character but that one, half of a surrogate pair, and a pair.
    const controls = Array.from({ length: 31 }, (_, index) => String.fromCharCode(index + 1));
    expect(await typing(`a${controls.join("")}\u007f\ud83d 🎛 b`)[field]()).toBe(200);
  });

  it("knows no version past the last, up to the highest number there can be", async () => {
    const open = (number: string) =>
      answerTo(setVersionNumberParamSchema, { setId, number }, (params) =>
        versions.getVersion(params, request),
      );

    expect(await open("1")).toBe(404);
    expect(await open(String(MAX_SET_VERSION_NUMBER))).toBe(404);
    // Refused as version 0 is: no set can have one.
    expect(await open("0")).toBe(400);
    expect(await open(String(MAX_SET_VERSION_NUMBER + 1))).toBe(400);
    expect(await open("99999999999")).toBe(400);
  });
});
