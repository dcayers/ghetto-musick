import "reflect-metadata";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { rankForMove } from "@flowgraph/domain";
import {
  addSetItemSchema,
  newId,
  updateSetItemSchema,
  type AddSetItemInput,
} from "@flowgraph/contracts";

import { seedTrack, seedWorkspace, useDatabase } from "../testing/harness.js";
import { SetController } from "./set.controller.js";
import { SetEffectRepository } from "./set-effect.repository.js";
import { SetEffectService } from "./set-effect.service.js";
import { SetRepository } from "./set.repository.js";
import { SetItemNotFoundError, SetItemTrimError, SetService } from "./set.service.js";

/**
 * In and out points against real Postgres — ADR-0018.
 *
 * What only the database can settle: that the points belong to one occurrence
 * and stay with it, that neither another workspace nor another set can be
 * reached through an id, that the constraints hold for writers other than the
 * service, and that two requests each moving one end cannot cross.
 */
describe("trimming set items", () => {
  const db = useDatabase();

  let workspaceId: string;
  let setId: string;
  let trackId: string;
  let itemId: string;
  let sets: SetRepository;
  let service: SetService;

  beforeEach(async () => {
    workspaceId = (await seedWorkspace(db())).workspaceId;
    sets = new SetRepository(db());
    service = new SetService(sets);
    setId = (await sets.createSet(workspaceId, { name: "Friday" })).id;
    trackId = await seedTrack(db(), workspaceId, { title: "Strobe" });
    itemId = (await add()).id;
  });

  const add = (over: Partial<AddSetItemInput> = {}) =>
    service.addItem(workspaceId, setId, { trackId, ...over });
  const revision = async () => (await sets.findSet(workspaceId, setId))!.version;
  const points = async () =>
    (await service.getSetDetail(workspaceId, setId)).items.map((item) => [
      item.inSeconds,
      item.outSeconds,
    ]);

  it("plays a track whole until it is trimmed", async () => {
    expect(await points()).toEqual([[null, null]]);
  });

  it("sets, moves and clears each point, and reads the same ones back", async () => {
    const trimmed = await service.updateItem(workspaceId, setId, itemId, {
      inSeconds: 12.5,
      outSeconds: 187.25,
    });
    expect(trimmed).toMatchObject({ id: itemId, trackId, inSeconds: 12.5, outSeconds: 187.25 });
    expect((await service.getSetDetail(workspaceId, setId)).items).toEqual([trimmed]);

    await service.updateItem(workspaceId, setId, itemId, { inSeconds: 20 });
    expect(await points()).toEqual([[20, 187.25]]);
    await service.updateItem(workspaceId, setId, itemId, { outSeconds: null });
    expect(await points()).toEqual([[20, null]]);
    await service.updateItem(workspaceId, setId, itemId, { inSeconds: null });
    expect(await points()).toEqual([[null, null]]);
  });

  it("keeps times to the millisecond, and says what it kept", async () => {
    const trimmed = await service.updateItem(workspaceId, setId, itemId, {
      inSeconds: 61.23456,
      outSeconds: 86_400,
    });

    expect(trimmed).toMatchObject({ inSeconds: 61.235, outSeconds: 86_400 });
    expect(await points()).toEqual([[61.235, 86_400]]);
  });

  it("changes a note alone, and clears it", async () => {
    await service.updateItem(workspaceId, setId, itemId, { inSeconds: 8, notes: "Long blend" });
    expect(await service.updateItem(workspaceId, setId, itemId, { inSeconds: 9 })).toMatchObject({
      notes: "Long blend",
      inSeconds: 9,
    });
    expect(await service.updateItem(workspaceId, setId, itemId, { notes: null })).toMatchObject({
      notes: null,
      inSeconds: 9,
    });
  });

  it("trims each occurrence of a track on its own, and keeps the trim when it moves", async () => {
    const again = await add();
    await service.updateItem(workspaceId, setId, itemId, { outSeconds: 60 });
    await service.updateItem(workspaceId, setId, again.id, { inSeconds: 120 });
    expect(await points()).toEqual([
      [null, 60],
      [120, null],
    ]);

    await sets.moveItem(workspaceId, setId, again.id, (ranks, from) => rankForMove(ranks, from, 0));
    expect(await points()).toEqual([
      [120, null],
      [null, 60],
    ]);
  });

  it("puts a removed item back as it was, in one request", async () => {
    const before = await service.updateItem(workspaceId, setId, itemId, {
      notes: "Skip the intro",
      inSeconds: 30.125,
    });
    await service.removeItem(workspaceId, setId, itemId);

    // The points sent back as they were read, the null one included.
    const { notes, inSeconds, outSeconds } = before;
    const restored = await add({ position: 0, notes: notes!, inSeconds, outSeconds });

    expect(restored).toMatchObject({ trackId, notes, inSeconds: 30.125, outSeconds: null });
    expect(await points()).toEqual([[30.125, null]]);
  });

  it("refuses points that cross the stored one, and changes nothing", async () => {
    await service.updateItem(workspaceId, setId, itemId, { inSeconds: 60, outSeconds: 120 });
    const before = await revision();

    for (const crossing of [{ inSeconds: 120 }, { inSeconds: 300 }, { outSeconds: 60 }]) {
      await expect(
        service.updateItem(workspaceId, setId, itemId, { ...crossing, notes: "Not kept" }),
      ).rejects.toBeInstanceOf(SetItemTrimError);
    }

    expect((await service.getSetDetail(workspaceId, setId)).items).toMatchObject([
      { notes: null, inSeconds: 60, outSeconds: 120 },
    ]);
    expect(await revision()).toBe(before);
  });

  it("bumps the set's revision once for each change, and for nothing else", async () => {
    const before = await revision();
    await service.updateItem(workspaceId, setId, itemId, { inSeconds: 8, outSeconds: 90 });
    expect(await revision()).toBe(before + 1);
    await add({ inSeconds: 4 });
    expect(await revision()).toBe(before + 2);

    await service.updateItem(workspaceId, setId, newId(), { inSeconds: 8 }).catch(() => null);
    await add({ inSeconds: 8, outSeconds: 8 }).catch(() => null);
    expect(await revision()).toBe(before + 2);
  });

  it("leaves the item's effects where they are, heard or not", async () => {
    const effects = new SetEffectService(new SetEffectRepository(db()));
    const clip = { setItemId: itemId, kind: "echo", durationSeconds: 8 } as const;
    await effects.createEffect(workspaceId, setId, { ...clip, startSeconds: 4 });
    await effects.createEffect(workspaceId, setId, { ...clip, startSeconds: 100 });
    const before = await effects.listEffects(workspaceId, setId);

    // The first is now before the in point, and the second runs over the out.
    await service.updateItem(workspaceId, setId, itemId, { inSeconds: 60, outSeconds: 104 });

    expect(await effects.listEffects(workspaceId, setId)).toEqual(before);
  });

  it("judges a point against the one another request has just stored", async () => {
    // The other request, held open until the one under test has run into it.
    // Reading before waiting, it would see an item with no in point, and the
    // two would leave the item going out before it comes in.
    const { waiting } = await db().$transaction(async (tx) => {
      await tx.setItem.update({ where: { id: itemId }, data: { inSeconds: 100 } });
      const second = service.updateItem(workspaceId, setId, itemId, { outSeconds: 50 }).then(
        () => "updated",
        (error: unknown) => error,
      );
      // Inside the five seconds Prisma gives the transaction it is called in.
      await vi.waitFor(
        async () => {
          const blocked = await db().$queryRaw<unknown[]>`
            SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
          `;
          expect(blocked).toHaveLength(1);
        },
        { timeout: 4_000 },
      );
      return { waiting: second };
    });

    expect(await waiting).toBeInstanceOf(SetItemTrimError);
    expect(await points()).toEqual([[100, null]]);
  });

  it("survives its item being removed, moved or given effects while it is trimmed", async () => {
    // The lock order the repository describes: the item, then the set.
    const effects = new SetEffectService(new SetEffectRepository(db()));
    for (let round = 1; round <= 15; round += 1) {
      const { id } = await add();

      const [removed, ...edits] = await Promise.allSettled([
        service.removeItem(workspaceId, setId, id),
        service.updateItem(workspaceId, setId, id, { inSeconds: round }),
        service.updateItem(workspaceId, setId, id, { outSeconds: 100 + round }),
        effects.createEffect(workspaceId, setId, {
          setItemId: id,
          kind: "gain",
          startSeconds: round,
          durationSeconds: 1,
        }),
      ]);

      expect(removed.status).toBe("fulfilled");
      for (const edit of edits) {
        if (edit.status === "rejected") expect(edit.reason).toBeInstanceOf(SetItemNotFoundError);
      }
    }
  });

  describe("through the routes", () => {
    let theirs: string;

    beforeEach(async () => {
      theirs = (await seedWorkspace(db(), "Theirs")).workspaceId;
    });

    /** Signed in to `workspace`, with bodies parsed as the framework parses them. */
    function routes(workspace: string) {
      const controller = new SetController();
      Object.assign(controller, {
        sets: service,
        workspaces: { resolve: async () => ({ workspaceId: workspace }) },
      });
      const request = { headers: {} } as unknown as Parameters<SetController["listSets"]>[0];
      return {
        post: (set: string, body: unknown) =>
          controller.addItem({ setId: set }, addSetItemSchema.parse(body), request),
        patch: (set: string, item: string, body: unknown) =>
          controller.updateItem(
            { setId: set, itemId: item },
            updateSetItemSchema.parse(body),
            request,
          ),
      };
    }

    const statusOf = async (call: Promise<unknown>) =>
      call.then(
        () => "accepted",
        (error: { getStatus(): number }) => error.getStatus(),
      );

    it("creates an item trimmed, and trims it again", async () => {
      const { post, patch } = routes(workspaceId);
      const created = await post(setId, { trackId, inSeconds: 16, outSeconds: 240 });
      expect(created).toMatchObject({ inSeconds: 16, outSeconds: 240 });

      expect(await patch(setId, created.id, { outSeconds: 200 })).toEqual({
        ...created,
        outSeconds: 200,
      });
    });

    it("answers 400 to a point that crosses the stored one", async () => {
      const { patch } = routes(workspaceId);
      await patch(setId, itemId, { inSeconds: 60 });

      expect(await statusOf(patch(setId, itemId, { outSeconds: 30 }))).toBe(400);
      expect(await points()).toEqual([[60, null]]);
    });

    it("answers 404 for a set or an item that is not there, or not together", async () => {
      const { patch } = routes(workspaceId);
      const other = await sets.createSet(workspaceId, { name: "Saturday" });
      const elsewhere = await service.addItem(workspaceId, other.id, { trackId });
      const trim = { inSeconds: 30 };

      expect(await statusOf(patch(newId(), itemId, trim))).toBe(404);
      expect(await statusOf(patch(setId, newId(), trim))).toBe(404);
      expect(await statusOf(patch(setId, elsewhere.id, trim))).toBe(404);
      expect(await statusOf(patch(other.id, itemId, trim))).toBe(404);

      expect(await points()).toEqual([[null, null]]);
      expect((await service.getSetDetail(workspaceId, other.id)).items).toEqual([elsewhere]);
    });

    it("answers another workspace 404, and changes nothing for it", async () => {
      const before = await revision();

      expect(await statusOf(routes(theirs).patch(setId, itemId, { inSeconds: 30 }))).toBe(404);
      const theirSet = await sets.createSet(theirs, { name: "Theirs" });
      expect(await statusOf(routes(theirs).patch(theirSet.id, itemId, { inSeconds: 30 }))).toBe(404);
      expect(await statusOf(routes(theirs).post(setId, { trackId, inSeconds: 30 }))).toBe(404);

      expect(await points()).toEqual([[null, null]]);
      expect(await revision()).toBe(before);
    });
  });

  it.each([
    ["coming in before the audio", { inSeconds: -1 }, "set_items_in_not_negative"],
    ["going out at its first moment", { outSeconds: 0 }, "set_items_out_positive"],
    ["going out where it comes in", { inSeconds: 9, outSeconds: 9 }, "set_items_out_after_in"],
    ["going out before it comes in", { inSeconds: 9, outSeconds: 5 }, "set_items_out_after_in"],
  ])("is refused by the database when %s", async (_name, data, constraint) => {
    await expect(db().setItem.update({ where: { id: itemId }, data })).rejects.toThrow(constraint);
  });

  it.each([
    ["either end alone", { inSeconds: 9 }],
    ["the first moment", { inSeconds: 0, outSeconds: 0.001 }],
  ])("is taken by the database with %s", async (_name, data) => {
    await expect(db().setItem.update({ where: { id: itemId }, data })).resolves.toBeDefined();
  });
});
