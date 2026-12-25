import "reflect-metadata";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { newId, type SetEdit } from "@flowgraph/contracts";

import { seedTrack, seedWorkspace, useDatabase } from "../testing/harness.js";
import { SetEditController } from "./set-edit.controller.js";
import { SetEditRepository } from "./set-edit.repository.js";
import { SetEditService } from "./set-edit.service.js";
import { SetEffectRepository } from "./set-effect.repository.js";
import { SetEffectService } from "./set-effect.service.js";
import { SetRepository } from "./set.repository.js";
import { SetService } from "./set.service.js";

/**
 * A list of edits beside other writes to the same set, against real Postgres.
 *
 * Beside `set-concurrency.integration.test.ts`, which is about the single
 * routes. A list is many statements, so there are many places in it where
 * another write could get in between, and more rows that two writers could each
 * hold while they wait for the other.
 */
describe("a list of edits while the set is being changed", () => {
  const db = useDatabase();

  let workspaceId: string;
  let trackId: string;
  let setId: string;
  let sets: SetService;
  let effects: SetEffectService;

  beforeEach(async () => {
    workspaceId = (await seedWorkspace(db())).workspaceId;
    trackId = await seedTrack(db(), workspaceId);
    sets = new SetService(new SetRepository(db()));
    effects = new SetEffectService(new SetEffectRepository(db()));
    setId = (await sets.createSet(workspaceId, { name: "Friday" })).id;
  });

  const add = async (outSeconds: number | null = null) =>
    (await sets.addItem(workspaceId, setId, { trackId, outSeconds })).id;
  const lay = async (setItemId: string) =>
    (
      await effects.createEffect(workspaceId, setId, {
        setItemId,
        kind: "gain",
        startSeconds: 90,
        durationSeconds: 1,
      })
    ).id;
  const items = async () => (await sets.getSetDetail(workspaceId, setId)).items;

  function send(edits: SetEdit[], over: { edits?: object; key?: string; to?: string } = {}) {
    const controller = new SetEditController();
    Object.assign(controller, {
      workspaces: { resolve: async () => ({ workspaceId }) },
      edits: over.edits ?? new SetEditService(new SetEditRepository(db())),
    });
    const request = { headers: {} } as unknown as Parameters<SetEditController["applyEdits"]>[2];
    return controller.applyEdits({ setId: over.to ?? setId }, { edits, key: over.key }, request);
  }

  /** What the caller sees: "ok", or the status and the code. Anything unmapped is a 500. */
  const answerTo = (call: Promise<unknown>): Promise<string> =>
    call.then(
      () => "ok",
      (error: { getStatus?: () => number; getResponse?: () => { code?: string } }) =>
        `${error.getStatus?.() ?? 500} ${error.getResponse?.().code ?? String(error)}`,
    );

  const split = (itemId: string, at: number, effectId: string): SetEdit[] => [
    { op: "updateItem", itemId, changes: { outSeconds: at }, expect: { outSeconds: 120 } },
    { op: "addItem", ref: "rest", after: itemId, item: { trackId, inSeconds: at, outSeconds: 120 } },
    { op: "updateEffect", effectId, changes: { setItemId: { ref: "rest" } } },
  ];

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

  it("takes one of two that split the same song, and all of it", async () => {
    for (let round = 0; round < 10; round += 1) {
      const song = await add(120);
      const effect = await lay(song);
      const before = (await sets.getSetDetail(workspaceId, setId)).set.version;

      const answers = await Promise.all([
        answerTo(send(split(song, 40, effect))),
        answerTo(send(split(song, 80, effect))),
      ]);
      expect([...answers].sort()).toEqual(["409 changed", "ok"]);

      const { set, items: now } = await sets.getSetDetail(workspaceId, setId);
      const at = answers[0] === "ok" ? 40 : 80;
      const [first, second] = now.slice(-2);
      expect(set.version).toBe(before + 1);
      expect([first!.id, first!.outSeconds, second!.inSeconds]).toEqual([song, at, at]);
      expect(await db().setItemEffect.findUnique({ where: { id: effect } })).toMatchObject({
        setItemId: second!.id,
      });
    }
  });

  it("keeps lists that add at one place apart, each in one piece", async () => {
    const first = await add();
    const run = (length: number): SetEdit[] =>
      Array.from({ length }, (_, n) => ({
        op: "addItem",
        ref: String(n),
        after: n === 0 ? first : { ref: String(n - 1) },
        item: { trackId, notes: `${length}` },
      }));

    const lengths = [3, 5, 7, 9];
    const answers = await Promise.all(lengths.map((length) => answerTo(send(run(length)))));

    expect(answers).toEqual(["ok", "ok", "ok", "ok"]);
    const notes = (await items()).slice(1).map((item) => item.notes);
    const runs = notes.filter((note, at) => note !== notes[at - 1]);
    expect(notes).toHaveLength(3 + 5 + 7 + 9);
    expect(runs).toHaveLength(4);
  });

  it("goes before or after a write of one row, and is never mixed with it", async () => {
    for (let round = 0; round < 15; round += 1) {
      const song = await add(120);
      const effect = await lay(song);
      const single = [
        () => sets.updateItem(workspaceId, setId, song, { outSeconds: 100 }),
        () => sets.removeItem(workspaceId, setId, song),
        () => sets.reorderItem(workspaceId, setId, { itemId: song, toIndex: 0 }),
        () => sets.addItem(workspaceId, setId, { trackId, position: 0 }),
        () => effects.deleteEffect(workspaceId, setId, effect),
      ][round % 5]!;

      const [listed, alone] = await Promise.all([
        answerTo(send(split(song, 60, effect))),
        single().then(
          () => "ok",
          (error: Error) => error.name,
        ),
      ]);
      expect(alone).toBe("ok");
      // In the order they came. It is told what was done first, if that matters to it.
      expect(["ok", "409 changed", "404 not-found"]).toContain(listed);

      const now = await items();
      const at = now.findIndex(({ id }) => id === song);
      const parts = now.filter(({ inSeconds }) => inSeconds === 60);
      expect(parts).toHaveLength(listed === "ok" ? 1 : 0);
      for (const part of parts) await sets.removeItem(workspaceId, setId, part.id);
      if (at !== -1) await sets.removeItem(workspaceId, setId, song);
    }
  });

  it("goes by what it finds after waiting, not by what was there before", async () => {
    const song = await add(120);
    const effect = await lay(song);

    const { waiting } = await db().$transaction(async (tx) => {
      // Another window's trim, made and not yet committed.
      await tx.setItem.update({ where: { id: song }, data: { outSeconds: 110 } });
      await tx.set.update({ where: { id: setId }, data: { version: { increment: 1 } } });
      const sent = send(split(song, 60, effect));
      sent.catch(() => null);
      await waitingForALock(1);
      return { waiting: sent };
    });

    const refused = await waiting.catch((error: { getResponse(): unknown }) => error.getResponse());
    expect(refused).toMatchObject({
      statusCode: 409,
      code: "changed",
      details: { index: 0, field: "outSeconds", current: { items: [{ id: song, outSeconds: 110 }] } },
    });
    expect(await items()).toHaveLength(1);
  });

  it("waits for the deletion of the set, and then finds none", async () => {
    const song = await add(120);
    const effect = await lay(song);

    // Both are made to wait for the set, the deletion ahead of the list. Let go,
    // the deletion needs everything in the set. A list that had hold of any of
    // it by then would wait for the deletion, and the deletion for it.
    const { deleting, sending } = await db().$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "sets" WHERE "id" = ${setId}::uuid FOR UPDATE`;
      const first = answerTo(sets.deleteSet(workspaceId, setId));
      await waitingForALock(1);
      const second = answerTo(send(split(song, 60, effect)));
      await waitingForALock(2);
      return { deleting: first, sending: second };
    });

    expect([await deleting, await sending]).toEqual(["ok", "404 not-found"]);
    expect(await db().setItem.count()).toBe(0);
  });

  it("does not deadlock with deletions that come at any moment", async () => {
    for (let round = 0; round < 15; round += 1) {
      setId = (await sets.createSet(workspaceId, { name: `Round ${round}` })).id;
      const song = await add(120);
      const effect = await lay(song);
      const [listed, deleted] = await Promise.all([
        answerTo(send(split(song, 60, effect))),
        answerTo(sets.deleteSet(workspaceId, setId)),
      ]);
      expect(deleted).toBe("ok");
      expect(["ok", "404 not-found"]).toContain(listed);
    }
    expect(await db().setItem.count()).toBe(0);
  });

  it("holds on to the items and tracks it was planned for", async () => {
    const song = await add(120);
    const effect = await lay(song);
    const spare = await seedTrack(db(), workspaceId);

    // Stopped at its first write, with the plan made. Then both tracks are
    // deleted, which takes their items with them and never asks for the set.
    const { listed, removed } = await db().$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "set_item_effects" WHERE "id" = ${effect}::uuid FOR UPDATE`;
      const sending = answerTo(
        send([
          { op: "updateEffect", effectId: effect, changes: { startSeconds: 4 } },
          { op: "updateItem", itemId: song, changes: { outSeconds: 60 } },
          { op: "addItem", item: { trackId: spare } },
        ]),
      );
      await waitingForALock(1);
      const removing = [trackId, spare].map((id) =>
        answerTo(db().track.delete({ where: { id } })),
      );
      await waitingForALock(3);
      return { listed: sending, removed: removing };
    });

    expect(await listed).toBe("ok");
    expect(await Promise.all(removed)).toEqual(["ok", "ok"]);
    expect(await items()).toEqual([]);
  });

  it("does a list once when it and its repeats arrive together", async () => {
    const song = await add(120);
    const effect = await lay(song);
    const key = newId();
    const list: SetEdit[] = [...split(song, 60, effect), { op: "addItem", ref: "more", item: { trackId } }];

    // All three are made to wait for the set, so each has been sent before any is done.
    const { sent } = await db().$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "sets" WHERE "id" = ${setId}::uuid FOR UPDATE`;
      const sending = [1, 2, 3].map(() => send(list, { key }));
      for (const call of sending) call.catch(() => null);
      await waitingForALock(3);
      return { sent: sending };
    });
    const answers = await Promise.all(sent);

    expect(answers.map(({ repeated }) => repeated).sort()).toEqual([false, true, true]);
    for (const { repeated: _repeated, ...answer } of answers) {
      const { repeated: _first, ...first } = answers[0]!;
      expect(answer).toEqual(first);
    }
    expect(await items()).toHaveLength(3);
  });

  it("does not wait for another set to be done with a key that is a day old", async () => {
    const song = await add(120);
    const other = (await sets.createSet(workspaceId, { name: "Saturday" })).id;
    const long = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const answer = { ids: {}, removed: { items: [], effects: [] } };
    const [held, free] = [newId(), newId()];
    await db().setEditKey.createMany({
      data: [held, free].map((key) => ({ setId: other, key, answer, createdAt: long })),
    });
    const trim = (outSeconds: number) =>
      answerTo(send([{ op: "updateItem", itemId: song, changes: { outSeconds } }], { key: newId() }));
    const old = async () =>
      (await db().setEditKey.findMany({ where: { setId: other } })).map(({ key }) => key);

    await db().$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "set_edit_keys" WHERE "key" = ${held}::uuid FOR UPDATE`;
      expect(await trim(100)).toBe("ok");
      expect(await old()).toEqual([held]);
    });
    expect(await trim(90)).toBe("ok");
    expect(await old()).toEqual([]);
  });

  it("does not deadlock with other sets that drop the same old keys, or are deleted", async () => {
    const long = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const answer = { ids: {}, removed: { items: [], effects: [] } };
    for (let round = 0; round < 10; round += 1) {
      const some = await Promise.all(
        [1, 2, 3, 4].map(async (n) => (await sets.createSet(workspaceId, { name: `Set ${n}` })).id),
      );
      await db().setEditKey.createMany({
        data: Array.from({ length: 200 }, (_, n) => ({
          setId: some[n % 4]!,
          key: newId(),
          answer,
          createdAt: long,
        })),
      });
      const adding: SetEdit[] = [{ op: "addItem", item: { trackId } }];
      const answers = await Promise.all([
        ...some.slice(0, 3).map((to) => answerTo(send(adding, { to, key: newId() }))),
        answerTo(sets.deleteSet(workspaceId, some[3]!)),
      ]);
      expect(answers).toEqual(["ok", "ok", "ok", "ok"]);
    }
  });

  it("answers a conflict in the database with a 409 to send again", async () => {
    const row = { setId, trackId, rank: "n" };
    await db().setItem.create({ data: { id: newId(), ...row } });
    const conflict = await db()
      .setItem.create({ data: { id: newId(), ...row } })
      .catch((error: unknown) => error);

    const refuse = { applyEdits: () => Promise.reject(conflict) };
    const sent = send([{ op: "addItem", item: { trackId } }], { edits: refuse });
    expect(await sent.catch((error: { getResponse(): unknown }) => error.getResponse())).toMatchObject({
      statusCode: 409,
      code: "busy",
      message: "The set was being changed by another request. Nothing was saved. Try again.",
      details: { index: null, field: null, current: null },
    });
  });
});
