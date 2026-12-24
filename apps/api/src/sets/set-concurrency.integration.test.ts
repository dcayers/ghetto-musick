import "reflect-metadata";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { rankBetween } from "@flowgraph/domain";
import { newId } from "@flowgraph/contracts";

import { seedTrack, seedWorkspace, useDatabase } from "../testing/harness.js";
import { SetController } from "./set.controller.js";
import { SetEffectController } from "./set-effect.controller.js";
import { SetEffectRepository } from "./set-effect.repository.js";
import { SetEffectService } from "./set-effect.service.js";
import { SetRepository } from "./set.repository.js";
import { SetService } from "./set.service.js";
import { SetVersionController } from "./set-version.controller.js";
import { SetVersionRepository } from "./set-version.repository.js";
import { SetVersionService } from "./set-version.service.js";

/**
 * Two requests changing one set at once, against real Postgres.
 *
 * The timeline sends every edit as it is made, so these overlap in ordinary
 * use. Each must end as one of the answers its route documents. What must not
 * happen is an error from the database reaching the caller as a 500: a
 * constraint broken by two adds that chose one place, or a deadlock between a
 * save and the deletion of the set it was for.
 *
 * Most hold a transaction open until the requests under test have run into it.
 * That forces the one interleaving that matters, which chance rarely finds.
 */
describe("writes to one set at the same time", () => {
  const db = useDatabase();

  let workspaceId: string;
  let setId: string;
  let trackId: string;
  let sets: SetService;
  let effects: SetEffectService;

  beforeEach(async () => {
    workspaceId = (await seedWorkspace(db())).workspaceId;
    sets = new SetService(new SetRepository(db()));
    effects = new SetEffectService(new SetEffectRepository(db()));
    setId = (await sets.createSet(workspaceId, { name: "Friday" })).id;
    trackId = await seedTrack(db(), workspaceId);
  });

  const append = async () => (await sets.addItem(workspaceId, setId, { trackId })).id;
  const items = async () => (await sets.getSetDetail(workspaceId, setId)).items;
  const order = async () => (await items()).map((item) => item.id);

  /** The routes themselves, signed in, so that what is checked is the status. */
  function routes(over: { sets?: object; effects?: object; versions?: object } = {}) {
    const workspaces = { resolve: async () => ({ workspaceId }) };
    const request = { headers: {} } as unknown as Parameters<SetController["listSets"]>[0];
    const onSet = { setId };
    const set = new SetController();
    Object.assign(set, { workspaces, sets: over.sets ?? sets });
    const effect = new SetEffectController();
    Object.assign(effect, { workspaces, effects: over.effects ?? effects });
    const version = new SetVersionController();
    Object.assign(version, {
      workspaces,
      versions: over.versions ?? new SetVersionService(new SetVersionRepository(db())),
    });
    const clip = { kind: "gain", startSeconds: 0, durationSeconds: 1 } as const;

    return {
      rename: () => set.updateSet(onSet, { name: "Saturday" }, request),
      remove: () => set.deleteSet(onSet, request),
      addItem: () => set.addItem(onSet, { trackId }, request),
      moveItem: (itemId: string, toIndex: number) =>
        set.reorderItem(onSet, { itemId, toIndex }, request),
      trimItem: (itemId: string) => set.updateItem({ setId, itemId }, { inSeconds: 8 }, request),
      removeItem: (itemId: string) => set.removeItem({ setId, itemId }, request),
      addEffect: (setItemId: string) => effect.createEffect(onSet, { ...clip, setItemId }, request),
      moveEffect: (effectId: string) =>
        effect.updateEffect({ setId, effectId }, { startSeconds: 4 }, request),
      moveEffectTo: (effectId: string, setItemId: string) =>
        effect.updateEffect({ setId, effectId }, { setItemId }, request),
      removeEffect: (effectId: string) => effect.deleteEffect({ setId, effectId }, request),
      publish: () => version.publish(onSet, {}, request),
    };
  }

  /** What the caller sees: "ok", or the status. Anything unmapped is a 500. */
  const answerTo = async (call: Promise<unknown>): Promise<"ok" | number> =>
    call.then(
      () => "ok" as const,
      (error: { getStatus?: () => number }) => error.getStatus?.() ?? 500,
    );

  // Inside the five seconds Prisma gives the transaction that calls it.
  const waitingForALock = (count: number) =>
    vi.waitFor(
      async () => {
        const blocked = await db().$queryRaw<unknown[]>`
          SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
        `;
        expect(blocked).toHaveLength(count);
      },
      { timeout: 4_000 },
    );

  describe("choosing a place", () => {
    it("keeps every one of several adds made together", async () => {
      for (let round = 1; round <= 10; round += 1) {
        const added = await Promise.all(Array.from({ length: 6 }, () => answerTo(routes().addItem())));

        expect(added).toEqual(Array(6).fill("ok"));
        const ranks = (await items()).map((item) => item.rank);
        expect(ranks).toHaveLength(round * 6);
        expect(new Set(ranks).size).toBe(round * 6);
      }
    });

    it("puts an add after the one it waited for", async () => {
      const first = await append();
      const { rank } = (await items())[0]!;
      const second = newId();

      const { third } = await db().$transaction(async (tx) => {
        // Another add, written and not yet committed. Reading the ranks before
        // waiting for it, the request under test would choose this same one.
        await tx.setItem.create({
          data: { id: second, setId, trackId, rank: rankBetween(rank, null) },
        });
        await tx.set.update({ where: { id: setId }, data: { version: { increment: 1 } } });
        const waiting = routes().addItem();
        waiting.catch(() => null);
        await waitingForALock(1);
        return { third: waiting };
      });

      expect(await answerTo(third)).toBe("ok");
      expect(await order()).toEqual([first, second, (await third).id]);
    });

    it("moves an item past the one another move has just put there", async () => {
      const [a, b, c] = [await append(), await append(), await append()];
      const last = (await items())[2]!.rank;

      const { moving } = await db().$transaction(async (tx) => {
        await tx.setItem.update({ where: { id: a }, data: { rank: rankBetween(last, null) } });
        await tx.set.update({ where: { id: setId }, data: { version: { increment: 1 } } });
        const waiting = answerTo(routes().moveItem(b, 2));
        await waitingForALock(1);
        return { moving: waiting };
      });

      expect(await moving).toBe("ok");
      expect(await order()).toEqual([c, a, b]);
    });

    it("answers 404 to moving an item that is removed meanwhile", async () => {
      const [a, b] = [await append(), await append()];

      const { moving } = await db().$transaction(async (tx) => {
        await tx.setItem.delete({ where: { id: a } });
        await tx.set.update({ where: { id: setId }, data: { version: { increment: 1 } } });
        const waiting = answerTo(routes().moveItem(a, 1));
        await waitingForALock(1);
        return { moving: waiting };
      });

      expect(await moving).toBe(404);
      expect(await order()).toEqual([b]);
    });
  });

  describe("while the set is deleted", () => {
    type Routes = ReturnType<typeof routes>;
    type Target = { item: string; other: string; effect: string };

    it.each<[string, (route: Routes, on: Target) => Promise<unknown>]>([
      ["renaming it", (route) => route.rename()],
      ["publishing it", (route) => route.publish()],
      ["adding an item", (route) => route.addItem()],
      ["moving an item", (route, { item }) => route.moveItem(item, 1)],
      ["trimming an item", (route, { item }) => route.trimItem(item)],
      ["removing an item", (route, { item }) => route.removeItem(item)],
      ["adding an effect", (route, { item }) => route.addEffect(item)],
      ["changing an effect", (route, { effect }) => route.moveEffect(effect)],
      [
        "moving an effect to another item",
        (route, { effect, other }) => route.moveEffectTo(effect, other),
      ],
      ["removing an effect", (route, { effect }) => route.removeEffect(effect)],
    ])("%s waits for that, then answers 404", async (_name, save) => {
      const item = await append();
      const other = await append();
      const { id: effect } = await effects.createEffect(workspaceId, setId, {
        setItemId: item,
        kind: "gain",
        startSeconds: 0,
        durationSeconds: 1,
      });

      // Both are made to wait for the set, the deletion ahead of the save. Let
      // go, the deletion has the set and needs everything in it. A save that had
      // taken hold of some of that before asking for the set would now be
      // waiting for the deletion, and the deletion for it.
      const { deleting, saving } = await db().$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "sets" WHERE "id" = ${setId}::uuid FOR UPDATE`;
        const first = answerTo(routes().remove());
        await waitingForALock(1);
        const second = answerTo(save(routes(), { item, other, effect }));
        await waitingForALock(2);
        return { deleting: first, saving: second };
      });

      expect([await deleting, await saving]).toEqual(["ok", 404]);
      expect(await db().setItem.count()).toBe(0);
      expect(await db().setItemEffect.count()).toBe(0);
    });
  });

  /**
   * The lock order leaves these with no way to happen between the routes, so
   * each is provoked directly, for the error Prisma really raises.
   */
  describe("a conflict the database still refuses", () => {
    type Transaction = Parameters<Parameters<ReturnType<typeof db>["$transaction"]>[0]>[0];
    const bump = (tx: Transaction, id: string) =>
      tx.set.update({ where: { id }, data: { version: { increment: 1 } } });

    /** Two transactions that each hold what the other wants next. */
    async function deadlock(lock: (tx: Transaction, id: string) => Promise<unknown>) {
      const other = (await sets.createSet(workspaceId, { name: "Saturday" })).id;
      let holding = 0;
      const cross = (first: string, second: string) =>
        db().$transaction(async (tx) => {
          await lock(tx, first);
          holding += 1;
          await vi.waitFor(() => expect(holding).toBe(2), { timeout: 4_000 });
          await lock(tx, second);
        });
      const ended = await Promise.allSettled([cross(setId, other), cross(other, setId)]);
      for (const end of ended) if (end.status === "rejected") throw end.reason;
    }

    it.each<[string, () => Promise<unknown>]>([
      [
        "two rows with one key",
        async () => {
          const row = { setId, trackId, rank: "n" };
          await db().setItem.create({ data: { id: newId(), ...row } });
          await db().setItem.create({ data: { id: newId(), ...row } });
        },
      ],
      ["a deadlock", () => deadlock(bump)],
      [
        "a deadlock over a raw statement",
        () =>
          deadlock((tx, id) => tx.$queryRaw`SELECT 1 FROM "sets" WHERE "id" = ${id}::uuid FOR UPDATE`),
      ],
      [
        "a serialization failure",
        () =>
          db().$transaction(
            async (tx) => {
              await tx.set.findUnique({ where: { id: setId } });
              await routes().rename();
              await bump(tx, setId);
            },
            { isolationLevel: "RepeatableRead" },
          ),
      ],
    ])("is a 409 to send again, not a 500: %s", async (_name, provoke) => {
      const refused = await provoke().then(
        () => expect.unreachable("the database allowed it"),
        (error: unknown) => error,
      );
      const refuse = () => Promise.reject(refused);
      const route = routes({
        sets: { addItem: refuse },
        effects: { createEffect: refuse },
        versions: { publish: refuse },
      });

      for (const call of [route.addItem(), route.addEffect(newId()), route.publish()]) {
        expect(await answerTo(call)).toBe(409);
      }
    });
  });
});
