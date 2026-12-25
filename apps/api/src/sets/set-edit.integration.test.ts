import "reflect-metadata";
import { beforeEach, describe, expect, inject, it, vi } from "vitest";
import { createPrismaClient } from "@flowgraph/db";
import {
  MAX_EFFECTS_PER_SET,
  MAX_SET_EDITS,
  addSetItemSchema,
  createSetEffectSchema,
  defaultSetEffectParams,
  newId,
  reorderSetItemSchema,
  setEditsRefusalSchema,
  setEditsResultSchema,
  unreadSetEditsSchema,
  updateSetEffectSchema,
  updateSetItemSchema,
  type SetContents,
  type SetEdit,
  type SetEditsRefusal,
  type SetEditsResult,
  type SetEffectDto,
  type SetItemDto,
} from "@flowgraph/contracts";

import { seedTrack, seedWorkspace, useDatabase } from "../testing/harness.js";
import { SetEditController } from "./set-edit.controller.js";
import { SetEditRepository, type RowWrite } from "./set-edit.repository.js";
import { SetEditService } from "./set-edit.service.js";
import { SetEffectRepository } from "./set-effect.repository.js";
import { SetEffectService } from "./set-effect.service.js";
import { SetRepository } from "./set.repository.js";
import { SetService } from "./set.service.js";

/**
 * A list of edits against real Postgres — ADR-0020.
 *
 * What it promises: all of it or none, the same rows as the single routes make
 * of it, and an answer that a client can go on from in either case. The steps
 * are the Timeline's own, as `apps/web/src/state/workspace.ts` makes them.
 */
describe("a list of edits to a set", () => {
  const db = useDatabase();

  let workspaceId: string;
  let trackId: string;
  let setId: string;
  let sets: SetService;
  let effects: SetEffectService;

  beforeEach(async () => {
    workspaceId = (await seedWorkspace(db())).workspaceId;
    trackId = await seedTrack(db(), workspaceId, { title: "Opus" });
    sets = new SetService(new SetRepository(db()));
    effects = new SetEffectService(new SetEffectRepository(db()));
    setId = (await sets.createSet(workspaceId, { name: "Friday" })).id;
  });

  /* ------------------------------------------------------------ the route -- */

  const request = { headers: {} } as unknown as Parameters<SetEditController["applyEdits"]>[2];

  type Answer = { status: 200; body: SetEditsResult } | { status: number; body: SetEditsRefusal };

  /**
   * The route as a caller has it: what its schema refuses is a 400 and never
   * reaches it, and an error with no status of its own is a 500. Every answer
   * is held to the contract that documents it.
   */
  async function send(
    body: unknown,
    { as = workspaceId, to = setId, client = db() } = {},
  ): Promise<Answer> {
    const read = unreadSetEditsSchema.safeParse(body);
    if (!read.success) return { status: 400, body: null as never };
    const controller = new SetEditController();
    Object.assign(controller, {
      workspaces: { resolve: async () => ({ workspaceId: as }) },
      edits: new SetEditService(new SetEditRepository(client)),
    });
    try {
      const answer = JSON.parse(JSON.stringify(await controller.applyEdits({ setId: to }, read.data, request)));
      const body = setEditsResultSchema.strict().parse(answer);
      // Nor is there anything further in that the contract would have left out.
      expect(body).toEqual(answer);
      return { status: 200, body };
    } catch (error) {
      const thrown = error as { getStatus?: () => number; getResponse: () => object };
      if (thrown.getStatus === undefined) throw error;
      // The framework adds these two on the way out.
      const sent = { ...thrown.getResponse(), path: "/", requestId: "req-1" };
      return {
        status: thrown.getStatus(),
        body: setEditsRefusalSchema.strict().parse(JSON.parse(JSON.stringify(sent))),
      };
    }
  }

  async function apply(edits: SetEdit[], version?: number): Promise<SetEditsResult> {
    const answer = await send({ edits, ...(version === undefined ? {} : { version }) });
    expect(answer).toMatchObject({ status: 200 });
    return answer.body as SetEditsResult;
  }

  async function refused(body: unknown, over?: Parameters<typeof send>[1]) {
    const { status, body: refusal } = (await send(body, over)) as { status: number; body: SetEditsRefusal };
    return { status, code: refusal.code, message: refusal.message, ...refusal.details };
  }

  /* -------------------------------------------------------------- the set -- */

  /** Every row there is, as Postgres writes it out. */
  const everyRow = async () =>
    (
      await db().$queryRaw<Array<{ row: string }>>`
        SELECT s::text AS row FROM "sets" s
        UNION ALL SELECT i::text FROM "set_items" i
        UNION ALL SELECT e::text FROM "set_item_effects" e
        UNION ALL SELECT k::text FROM "set_edit_keys" k
        ORDER BY 1
      `
    ).map(({ row }) => row);

  /** As the two routes that read a set give it. */
  const contents = async (): Promise<SetContents> => ({
    ...(await sets.getSetDetail(workspaceId, setId)),
    effects: await effects.listEffects(workspaceId, setId),
  });

  const add = async (over: object = {}): Promise<SetItemDto> =>
    sets.addItem(workspaceId, setId, addSetItemSchema.parse({ trackId, ...over }));
  const lay = async (setItemId: string, over: object = {}): Promise<SetEffectDto> =>
    effects.createEffect(
      workspaceId,
      setId,
      createSetEffectSchema.parse({ setItemId, kind: "gain", startSeconds: 10, durationSeconds: 4, ...over }),
    );

  /** What there is to see of a set: its items in order, each with its effects. */
  const shapeOf = ({ items, effects: laid }: SetContents) =>
    items.map(({ id, trackId: track, inSeconds, outSeconds, notes }) => ({
      track,
      inSeconds,
      outSeconds,
      notes,
      effects: laid
        .filter(({ setItemId }) => setItemId === id)
        .map(({ kind, startSeconds, durationSeconds, params }) => ({
          kind,
          startSeconds,
          durationSeconds,
          params,
        })),
    }));

  const seenItem = ({ inSeconds, outSeconds, notes }: SetItemDto) => ({ inSeconds, outSeconds, notes });
  const seenEffect = ({ setItemId, startSeconds, durationSeconds, params }: SetEffectDto) => ({
    setItemId,
    startSeconds,
    durationSeconds,
    params,
  });

  /* ------------------------------------------------------------- the steps -- */

  describe("the editor's steps", () => {
    let song: SetItemDto;
    let next: SetItemDto;
    let early: SetEffectDto;
    let across: SetEffectDto;
    let late: SetEffectDto;
    const CUT = 60;

    beforeEach(async () => {
      await add();
      song = await add({ inSeconds: 8, outSeconds: 200, notes: "Long blend" });
      next = await add();
      early = await lay(song.id, { startSeconds: 10, durationSeconds: 5, kind: "echo" });
      across = await lay(song.id, { startSeconds: 50, durationSeconds: 20 });
      late = await lay(song.id, { startSeconds: 100, durationSeconds: 8, kind: "eq" });
    });

    /** `splitSetItem` and `splitEffect`: the fade is cut at the level it has reached. */
    const split = (): SetEdit[] => [
      {
        op: "updateItem",
        itemId: song.id,
        changes: { inSeconds: 8, outSeconds: CUT },
        expect: { ...seenItem(song), nextItemId: next.id },
      },
      { op: "addItem", ref: "second", after: song.id, item: { trackId, inSeconds: CUT, outSeconds: 200 } },
      {
        op: "updateEffect",
        effectId: across.id,
        changes: { durationSeconds: 10, params: { from: 1, to: 0.5 } },
        expect: seenEffect(across),
      },
      {
        op: "addEffect",
        ref: "rest",
        effect: {
          setItemId: { ref: "second" },
          kind: "gain",
          startSeconds: CUT,
          durationSeconds: 10,
          params: { from: 0.5, to: 0 },
        },
      },
      {
        op: "updateEffect",
        effectId: late.id,
        changes: { setItemId: { ref: "second" } },
        expect: seenEffect(late),
      },
    ];

    it("splits a song, and the undo makes one of it again", async () => {
      const before = await contents();
      const inTwo = await apply(split(), before.set.version);

      const nothing = { items: [], effects: [] };
      expect(inTwo).toEqual({ ...(await contents()), ids: inTwo.ids, removed: nothing, repeated: false });
      expect(inTwo.set.version).toBe(before.set.version + 1);
      expect(inTwo.items.map(({ id }) => id)).toEqual([before.items[0]!.id, song.id, inTwo.ids.second, next.id]);
      expect(shapeOf(inTwo).slice(1, 3)).toMatchObject([
        {
          inSeconds: 8,
          outSeconds: CUT,
          notes: "Long blend",
          effects: [
            { kind: "echo", startSeconds: 10 },
            { startSeconds: 50, durationSeconds: 10, params: { from: 1, to: 0.5 } },
          ],
        },
        {
          inSeconds: CUT,
          outSeconds: 200,
          notes: null,
          effects: [
            { startSeconds: CUT, durationSeconds: 10, params: { from: 0.5, to: 0 } },
            { kind: "eq", startSeconds: 100 },
          ],
        },
      ]);
      // The same rows, moved, and not new ones like them.
      expect(inTwo.effects.map(({ id }) => id)).toEqual([early.id, across.id, inTwo.ids.rest, late.id]);

      const second = inTwo.items[2]!;
      const undone = await apply([
        {
          op: "updateItem",
          itemId: song.id,
          changes: { inSeconds: 8, outSeconds: 200 },
          expect: { inSeconds: 8, outSeconds: CUT, nextItemId: second.id },
        },
        { op: "updateEffect", effectId: across.id, changes: { durationSeconds: 20, params: across.params } },
        { op: "removeEffect", effectId: inTwo.ids.rest! },
        { op: "updateEffect", effectId: late.id, changes: { setItemId: song.id } },
        {
          op: "removeItem",
          itemId: second.id,
          expect: { ...seenItem(second), effectIds: [inTwo.ids.rest!, late.id] },
        },
      ]);

      expect(shapeOf(undone)).toEqual(shapeOf(before));
      expect(undone.items).toEqual(before.items);
      expect(undone.effects.map(({ id }) => id)).toEqual([early.id, across.id, late.id]);
      expect(undone.ids).toEqual({});
    });

    it("joins two parts, and the undo gives back the same two", async () => {
      const inTwo = await apply(split());
      const second = await sets.updateItem(workspaceId, setId, inTwo.ids.second!, { notes: "Then this" });
      const before = await contents();
      const moved = before.effects.filter(({ setItemId }) => setItemId === second.id);

      const inOne = await apply([
        {
          op: "updateItem",
          itemId: song.id,
          // `joinedItem`: out where the second goes out, with the notes of both.
          changes: { inSeconds: 8, outSeconds: 200, notes: "Long blend\nThen this" },
          expect: { inSeconds: 8, outSeconds: CUT, notes: "Long blend", nextItemId: second.id },
        },
        ...moved.map((effect): SetEdit => ({
          op: "updateEffect",
          effectId: effect.id,
          changes: { setItemId: song.id },
          expect: seenEffect(effect),
        })),
        {
          op: "removeItem",
          itemId: second.id,
          expect: { ...seenItem(second), effectIds: moved.map(({ id }) => id) },
        },
      ]);
      expect(inOne.items.map(({ id }) => id)).toEqual([before.items[0]!.id, song.id, next.id]);
      expect(shapeOf(inOne)[1]).toMatchObject({
        inSeconds: 8,
        outSeconds: 200,
        notes: "Long blend\nThen this",
        // Two that meet at the join stay two.
        effects: [{ startSeconds: 10 }, { startSeconds: 50 }, { startSeconds: 60 }, { startSeconds: 100 }],
      });
      expect(inOne.effects.every(({ setItemId }) => setItemId === song.id)).toBe(true);

      const undone = await apply([
        {
          op: "updateItem",
          itemId: song.id,
          changes: { inSeconds: 8, outSeconds: CUT, notes: "Long blend" },
          expect: { outSeconds: 200, notes: "Long blend\nThen this" },
        },
        {
          op: "addItem",
          ref: "second",
          after: song.id,
          item: { trackId, inSeconds: CUT, outSeconds: 200, notes: "Then this" },
        },
        ...moved.map((effect): SetEdit => ({
          op: "updateEffect",
          effectId: effect.id,
          changes: { setItemId: { ref: "second" } },
        })),
      ]);
      expect(shapeOf(undone)).toEqual(shapeOf(before));
      expect(undone.effects.map(({ id }) => id)).toEqual(before.effects.map(({ id }) => id));
    });

    it("puts a removed song back in its place, with its effects", async () => {
      const before = await contents();
      await apply([
        {
          op: "removeItem",
          itemId: song.id,
          expect: { ...seenItem(song), effectIds: [early.id, across.id, late.id] },
        },
      ]);
      expect(await db().setItemEffect.count()).toBe(0);

      const undone = await apply([
        {
          op: "addItem",
          ref: song.id,
          after: before.items[0]!.id,
          item: { trackId, inSeconds: 8, outSeconds: 200, notes: "Long blend" },
        },
        ...before.effects.map(({ id, kind, startSeconds, durationSeconds, params }) => ({
          op: "addEffect" as const,
          ref: id,
          effect: { setItemId: { ref: song.id }, kind, startSeconds, durationSeconds, params },
        })) as SetEdit[],
      ]);
      expect(shapeOf(undone)).toEqual(shapeOf(before));
      expect(undone.effects.map(({ id }) => id)).toEqual(before.effects.map(({ id }) => undone.ids[id]));
    });

    it("gives what a removal took as it was on the server, for the undo to put back", async () => {
      // Another window has been here since this one last read the set.
      await sets.updateItem(workspaceId, setId, song.id, { notes: "Theirs", outSeconds: 180 });
      await effects.updateEffect(workspaceId, setId, late.id, { startSeconds: 120, params: { lowDb: -3, midDb: 0, highDb: 2 } });
      await effects.updateEffect(workspaceId, setId, early.id, { setItemId: next.id });
      const before = await contents();
      const { track: _track, ...row } = before.items[1]!;

      const { removed, ...after } = await apply([
        // What an edit makes of a row on the way out is not what was there.
        { op: "updateItem", itemId: song.id, changes: { notes: "On the way out" } },
        { op: "updateEffect", effectId: across.id, changes: { startSeconds: 1 } },
        { op: "addEffect", effect: { setItemId: song.id, kind: "gain", startSeconds: 0, durationSeconds: 1 } },
        { op: "removeItem", itemId: song.id },
      ]);
      expect(removed).toEqual({
        items: [row],
        effects: before.effects.filter(({ setItemId }) => setItemId === song.id),
      });
      expect(removed.effects.map(({ id }) => id)).toEqual([across.id, late.id]);

      const [taken] = removed.items;
      const { trackId: track, notes, inSeconds, outSeconds, rank } = taken!;
      const undone = await apply([
        {
          op: "addItem",
          ref: "back",
          after: after.items.findLast((item) => item.rank < rank)!.id,
          item: { trackId: track, notes: notes!, inSeconds, outSeconds },
        },
        ...(removed.effects.map(({ kind, startSeconds, durationSeconds, params }) => ({
          op: "addEffect" as const,
          effect: { setItemId: { ref: "back" }, kind, startSeconds, durationSeconds, params },
        })) as SetEdit[]),
      ]);
      expect(shapeOf(undone)).toEqual(shapeOf(before));
      expect(undone.removed).toEqual({ items: [], effects: [] });
    });

    it("keeps a song out of a split that another window has made, and an effect off its first part", async () => {
      const dropped = { op: "addItem", item: { trackId }, after: song.id, before: next.id };
      const moved = { op: "moveItem", itemId: (await contents()).items[0]!.id, after: song.id, before: next.id };
      const echo = {
        op: "addEffect",
        effect: { setItemId: song.id, kind: "echo", startSeconds: 100, durationSeconds: 2 },
        expect: { inSeconds: 8, outSeconds: 200 },
      };
      const { ids } = await apply(split());
      const before = await everyRow();
      for (const [edit, field] of [[dropped, "before"], [moved, "before"], [echo, "outSeconds"]] as const) {
        expect(await refused({ key: newId(), edits: [edit] })).toMatchObject({
          status: 409,
          code: "changed",
          index: 0,
          field,
          current: await contents(),
        });
      }
      expect(await everyRow()).toEqual(before);

      // Where they are as they were seen, all three are done.
      const second = ids.second!;
      const done = await send({
        edits: [
          { ...dropped, after: second },
          { ...moved, after: second },
          { ...echo, effect: { ...echo.effect, setItemId: second }, expect: { inSeconds: CUT, outSeconds: 200 } },
        ],
      });
      expect(done.status).toBe(200);
      expect((done.body as SetEditsResult).items.map(({ id }) => id).slice(0, 3)).toEqual([song.id, second, moved.itemId]);
    });

    it("counts an effect as taken only where the set has it no more", async () => {
      const { removed } = await apply([
        { op: "updateEffect", effectId: early.id, changes: { setItemId: next.id } },
        { op: "updateEffect", effectId: late.id, changes: { setItemId: next.id } },
        { op: "removeEffect", effectId: late.id },
        { op: "removeItem", itemId: song.id },
      ]);
      expect(removed.items.map(({ id }) => id)).toEqual([song.id]);
      expect(removed.effects).toEqual([across, late]);
    });

    it("pastes thirty effects, and says which is which", async () => {
      const copies = Array.from({ length: 30 }, (_, n) => ({
        op: "addEffect" as const,
        ref: `copy-${n}`,
        effect: { setItemId: next.id, kind: "filter" as const, startSeconds: 90 - n, durationSeconds: 0.5 },
      }));
      const { ids, effects: laid, set } = await apply(copies);

      expect(set.version).toBe((await contents()).set.version);
      expect(laid).toHaveLength(33);
      for (const [n, { effect }] of copies.entries()) {
        expect(laid.find(({ id }) => id === ids[`copy-${n}`])).toMatchObject({
          ...effect,
          params: defaultSetEffectParams.filter,
        });
      }
    });

    it("does nothing the second time a step is sent without a key, if it says what it saw", async () => {
      const undoOfRemoval = [{ op: "addItem", item: { trackId } }];
      const { version } = (await contents()).set;
      for (const step of [{ edits: split() }, { edits: undoOfRemoval, version: version + 1 }]) {
        expect((await send(step)).status).toBe(200);
        const after = await everyRow();
        expect(await refused(step)).toMatchObject({ status: 409, code: "changed", current: await contents() });
        expect(await everyRow()).toEqual(after);
      }
    });

    /* ----------------------------------------------------- the same again -- */

    describe("that is sent again under its key", () => {
      const keys = () => db().setEditKey.count();
      const trim = (outSeconds: number): SetEdit => ({
        op: "updateItem",
        itemId: song.id,
        changes: { outSeconds },
      });

      it.each<[string, () => SetEdit[]]>([
        ["a split, which says what it saw", split],
        ["an add, which has nothing to say it by", () => [{ op: "addItem", ref: "more", item: { trackId } }]],
        ["a removal, of what is not there any more", () => [{ op: "removeItem", itemId: song.id }]],
      ])("does %s once, however often it comes", async (_name, step) => {
        const { version } = (await contents()).set;
        const body = { key: newId(), version, edits: step() };
        const first = await send(body);
        expect(first).toMatchObject({ status: 200, body: { repeated: false, set: { version: version + 1 } } });

        const rows = await everyRow();
        for (let again = 0; again < 3; again += 1) {
          // All the first one said, and not that the set has changed since.
          expect(await send(body)).toEqual({ status: 200, body: { ...first.body, repeated: true } });
          expect(await everyRow()).toEqual(rows);
        }
      });

      it("leaves what came after it alone, and answers with that", async () => {
        const splitting = { key: newId(), edits: split() };
        const { ids } = (await send(splitting)).body as SetEditsResult;
        const undo: SetEdit[] = [
          { op: "updateItem", itemId: song.id, changes: { inSeconds: 8, outSeconds: 200 } },
          { op: "updateEffect", effectId: across.id, changes: { durationSeconds: 20, params: across.params } },
          { op: "updateEffect", effectId: late.id, changes: { setItemId: song.id } },
          { op: "removeItem", itemId: ids.second! },
        ];
        const undone = (await send({ key: newId(), edits: undo })).body as SetEditsResult;
        expect(undone.removed).toMatchObject({ items: [{ id: ids.second }], effects: [{ id: ids.rest }] });

        // The set is as the split found it, so each `expect` in it holds again.
        const late1 = await send(splitting);
        expect(late1).toEqual({
          status: 200,
          body: { ...(await contents()), ids, removed: { items: [], effects: [] }, repeated: true },
        });
        expect((late1.body as SetEditsResult).items).toEqual(undone.items);

        const older = { key: newId(), edits: [trim(150)] };
        await send(older);
        await send({ key: newId(), edits: [trim(100)] });
        expect(await send(older)).toMatchObject({ body: { repeated: true, set: { version: undone.set.version + 2 } } });
        expect((await contents()).items[1]).toMatchObject({ id: song.id, outSeconds: 100 });
      });

      it("knows it by the key alone, in either case, and not by what is in it", async () => {
        const key = "0198c1f0-abcd-7000-8000-00000000ef01";
        await send({ key, edits: [trim(150)] });
        const other = { key: key.toUpperCase(), version: 1, edits: [{ op: "removeItem", itemId: newId() }] };
        expect(await send(other)).toMatchObject({ status: 200, body: { repeated: true, ids: {} } });
        expect(await keys()).toBe(1);
      });

      it("looks at one that was refused as if it had never come", async () => {
        const key = newId();
        const before = await everyRow();
        const wrong: Array<[object, number]> = [
          [{ edits: [trim(150)], version: 1 }, 409],
          [{ edits: [trim(150), { ...trim(100), expect: { notes: "Not this" } }] }, 409],
          [{ edits: [trim(150), { op: "removeEffect", effectId: newId() }] }, 404],
          [{ edits: [trim(150), trim(2)] }, 422],
          [{ edits: [trim(150), { op: "dance" }] }, 422],
          [{ edits: [] }, 400],
        ];
        for (const [body, status] of wrong) {
          expect((await send({ ...body, key })).status).toBe(status);
          expect(await everyRow()).toEqual(before);
        }
        expect(await send({ key, edits: [trim(150)] })).toMatchObject({ status: 200, body: { repeated: false } });
      });

      it("tells the same key in another set apart, and says nothing of it to another workspace", async () => {
        const body = { key: newId(), edits: [{ op: "addItem", ref: "more", item: { trackId } }] };
        const elsewhere = (await sets.createSet(workspaceId, { name: "Saturday" })).id;
        for (const to of [setId, elsewhere]) {
          expect(await send(body, { to })).toMatchObject({ status: 200, body: { repeated: false } });
        }
        const other = (await seedWorkspace(db(), "Theirs")).workspaceId;
        expect(await refused(body, { as: other })).toMatchObject({ status: 404, index: null, current: null });

        // Its keys go with a set.
        await sets.deleteSet(workspaceId, elsewhere);
        expect(await keys()).toBe(1);
      });

      it("gives back every ref, whatever text it is", async () => {
        const refs = ["a\u0000b", "\ud83d", "🎛", "constructor"];
        const edits = refs.map((ref) => ({ op: "addItem", ref, item: { trackId } }));
        const body = { key: newId(), edits };
        const service = new SetEditService(new SetEditRepository(db()));
        const [first, again] = [
          await service.applyEdits(workspaceId, setId, body),
          await service.applyEdits(workspaceId, setId, body),
        ];
        expect(Object.keys(first.ids)).toEqual(refs);
        expect(Object.entries(again.ids)).toEqual(Object.entries(first.ids));
      });

      it.each(["UTC", "Pacific/Auckland", "America/Los_Angeles"])(
        "is known for a day and then forgotten, with the database on %s time",
        async (zone) => {
          const url = new URL(inject("databaseUrl"));
          url.searchParams.set("options", `-c TimeZone=${zone}`);
          const client = createPrismaClient({ databaseUrl: url.href });
          try {
            const [shown] = await client.$queryRaw<Array<{ TimeZone: string }>>`SHOW TimeZone`;
            expect(shown).toEqual({ TimeZone: zone });

            const elsewhere = (await sets.createSet(workspaceId, { name: "Saturday" })).id;
            const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);
            const answer = { ids: {}, removed: { items: [], effects: [] } };
            const [kept, old, elsewhereOld] = [newId(), newId(), newId()];
            await db().setEditKey.createMany({
              data: [
                { setId, key: kept, answer, createdAt: hoursAgo(23.9) },
                { setId, key: old, answer, createdAt: hoursAgo(24.1) },
                { setId: elsewhere, key: elsewhereOld, answer, createdAt: hoursAgo(1_000) },
              ],
            });

            // Neither a list without a key nor a repeat has anything to keep.
            await send({ edits: [trim(150)] }, { client });
            expect(await send({ key: kept, edits: [trim(100)] }, { client })).toMatchObject({
              body: { repeated: true },
            });
            expect(await keys()).toBe(3);

            const key = newId();
            await send({ key, edits: [trim(120)] }, { client });
            const left = await db().setEditKey.findMany({ orderBy: { createdAt: "asc" } });
            expect(left.map((row) => row.key)).toEqual([kept, key]);
            expect(Math.abs(Date.now() - left[1]!.createdAt.getTime())).toBeLessThan(60_000);
          } finally {
            await client.$disconnect();
          }
        },
      );
    });

    /* ------------------------------------------------------ all or nothing -- */

    describe("is taken whole or not at all", () => {
      const inTheWay: Array<[string, () => SetEdit, object]> = [
        [
          "a value no route takes",
          () => ({ op: "updateItem", itemId: next.id, changes: { inSeconds: -1 } }),
          { status: 422, code: "invalid-edit", current: null },
        ],
        [
          "a point that crosses the stored one",
          () => ({ op: "updateItem", itemId: song.id, changes: { inSeconds: 86_400 } }),
          { status: 422, code: "invalid-edit", message: "The out point must come after the in point" },
        ],
        [
          "a row that is not there",
          () => ({ op: "removeEffect", effectId: newId() }),
          { status: 404, code: "not-found" },
        ],
        [
          "something else than expected",
          () => ({ op: "removeItem", itemId: next.id, expect: { notes: "Not this" } }),
          { status: 409, code: "changed", field: "notes" },
        ],
      ];

      it.each(inTheWay)("with %s at any place in the list", async (_name, wrong, answer) => {
        const before = await everyRow();
        for (let index = 0; index <= split().length; index += 1) {
          expect(await refused({ edits: split().toSpliced(index, 0, wrong()) })).toMatchObject({
            ...answer,
            index,
          });
          expect(await everyRow()).toEqual(before);
        }
        await apply(split());
      });

      it("when the database is what stops it, after any number of rows", async () => {
        const before = await everyRow();
        const writes: RowWrite[] = [
          { kind: "update-item", id: song.id, fields: { outSeconds: CUT } },
          { kind: "insert-item", item: { id: newId(), trackId, rank: "zzz" } },
          { kind: "update-effect", id: late.id, patch: { setItemId: next.id } },
          { kind: "delete-effect", id: early.id },
          { kind: "delete-item", id: song.id },
        ];
        const record = { ids: {}, removed: { items: [], effects: [] } };
        const edit = (rows: RowWrite[]) =>
          new SetEditRepository(db()).edit(workspaceId, setId, { key: newId(), trackIds: [] }, () => ({
            writes: rows,
            record,
          }));
        for (let index = 0; index <= writes.length; index += 1) {
          const broken = writes.toSpliced(index, 0, { kind: "delete-item", id: newId() });
          await expect(edit(broken)).rejects.toThrow();
          expect(await everyRow()).toEqual(before);
        }
        await edit(writes);
        expect(await everyRow()).not.toEqual(before);
      });

      it("says what another window has done, with the set as it is now", async () => {
        await lay(song.id, { startSeconds: 12 });
        const now = await contents();

        expect(await refused({ edits: split(), version: now.set.version - 1 })).toEqual({
          status: 409,
          code: "changed",
          message: "The set has changed since it was last read. Nothing was saved.",
          index: null,
          field: "version",
          current: now,
        });
        // The same request goes by the rows it names when it brings no version.
        await apply(split());
      });
    });
  });

  /* ---------------------------------------------------- the single routes -- */

  /**
   * The promise that each edit does what its own route does, tried with edits
   * nobody chose: the same ones as a list and one by one, on two sets that
   * started the same. A list with an edit that its route refuses has to be
   * refused for that one and in the same words.
   */
  it("comes to the same as the single routes, whatever is in it", async () => {
    let seed = 20;
    const under = (bound: number) => {
      // mulberry32, so that a run that fails can be run again.
      seed = (seed + 0x6d2b79f5) | 0;
      let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
      return ((mixed ^ (mixed >>> 14)) >>> 0) % bound;
    };
    const chance = (percent: number) => under(100) < percent;
    let taken = 0;
    const wrong = new Set<string>();

    for (let round = 0; round < 40; round += 1) {
      const other = (await sets.createSet(workspaceId, { name: "One by one" })).id;
      const mine = (await sets.createSet(workspaceId, { name: "As a list" })).id;
      // What a row is called, and its id in each of the two sets.
      const itemIds = new Map<string, [one: string, list: string]>();
      const effectIds = new Map<string, [one: string, list: string]>();
      for (const name of ["i0", "i1", "i2"]) {
        const input = { trackId, outSeconds: 100 };
        itemIds.set(name, [
          (await sets.addItem(workspaceId, other, input)).id,
          (await sets.addItem(workspaceId, mine, input)).id,
        ]);
      }
      for (const name of ["e0", "e1", "e2", "e3"]) {
        const on = itemIds.get(`i${under(3)}`)!;
        const input = { kind: "echo" as const, startSeconds: under(90), durationSeconds: 2 };
        effectIds.set(name, [
          (await effects.createEffect(workspaceId, other, { ...input, setItemId: on[0] })).id,
          (await effects.createEffect(workspaceId, mine, { ...input, setItemId: on[1] })).id,
        ]);
      }

      const called = new Map([...itemIds, ...effectIds].flatMap(([name, ids]) => ids.map((id) => [id, name])));
      const missing = newId();
      called.set(missing, "missing");
      const known = new Set([...itemIds.keys(), ...effectIds.keys()]);
      const removed = new Set<string>();
      // Now and then one that was never there, or is not any more.
      const pick = (from: Map<string, unknown>) => {
        const there = [...from.keys()].filter((name) => !removed.has(name) || chance(4));
        return there.length === 0 || chance(2) ? "missing" : there[under(there.length)]!;
      };
      const idIn = (which: 0 | 1, name: string) =>
        itemIds.get(name)?.[which] ?? effectIds.get(name)?.[which] ?? missing;
      /** A row in the list: by id if it was there, and by its ref if the list adds it. */
      const inList = (name: string) =>
        known.has(name) || name === "missing" ? idIn(1, name) : { ref: name };

      const edits: unknown[] = [];
      let failed: { index: number; status: number; message: string } | null = null;
      for (let index = 0; index < 14 && failed === null; index += 1) {
        const [item, on, effect] = [pick(itemIds), pick(itemIds), pick(effectIds)];
        const trim = {
          ...(chance(50) ? { inSeconds: chance(30) ? null : under(60) + 0.1234 } : {}),
          ...(chance(50) ? { outSeconds: chance(30) ? null : under(80) + 40 } : {}),
        };
        const name = `new${index}`;
        const single = async (): Promise<unknown> => {
          switch (under(7)) {
            case 0: {
              const input = { trackId, ...trim, ...(chance(70) ? { position: under(6) } : {}) };
              edits.push({ op: "addItem", ref: name, item: input });
              const made = await sets.addItem(workspaceId, other, addSetItemSchema.parse(input));
              itemIds.set(name, [made.id, name]);
              called.set(made.id, name);
              return;
            }
            case 1: {
              const input = { ...trim, notes: `Note ${index}` };
              edits.push({ op: "updateItem", itemId: inList(item), changes: input });
              return sets.updateItem(workspaceId, other, idIn(0, item), updateSetItemSchema.parse(input));
            }
            case 2: {
              if (chance(60)) return;
              edits.push({ op: "removeItem", itemId: inList(item) });
              removed.add(item);
              return sets.removeItem(workspaceId, other, idIn(0, item));
            }
            case 3: {
              const toIndex = under(6);
              edits.push({ op: "moveItem", itemId: inList(item), toIndex });
              return sets.reorderItem(
                workspaceId,
                other,
                reorderSetItemSchema.parse({ itemId: idIn(0, item), toIndex }),
              );
            }
            case 4: {
              const input = { kind: "gain", startSeconds: under(90) + 0.98765, durationSeconds: 3 };
              edits.push({ op: "addEffect", ref: name, effect: { ...input, setItemId: inList(on) } });
              const made = await effects.createEffect(
                workspaceId,
                other,
                createSetEffectSchema.parse({ ...input, setItemId: idIn(0, on) }),
              );
              effectIds.set(name, [made.id, name]);
              called.set(made.id, name);
              return;
            }
            case 5: {
              const input = {
                startSeconds: under(90),
                ...(chance(40) ? { params: defaultSetEffectParams[chance(70) ? "echo" : "gain"] } : {}),
              };
              const isMoved = chance(50);
              edits.push({
                op: "updateEffect",
                effectId: inList(effect),
                changes: { ...input, ...(isMoved ? { setItemId: inList(on) } : {}) },
              });
              return effects.updateEffect(
                workspaceId,
                other,
                idIn(0, effect),
                updateSetEffectSchema.parse({ ...input, ...(isMoved ? { setItemId: idIn(0, on) } : {}) }),
              );
            }
            default: {
              if (chance(50)) return;
              edits.push({ op: "removeEffect", effectId: inList(effect) });
              removed.add(effect);
              return effects.deleteEffect(workspaceId, other, idIn(0, effect));
            }
          }
        };
        await single().catch((error: Error & { issues?: Array<{ message: string }> }) => {
          // Refused by the schema of its route, or by the route.
          const message = error.issues?.[0]?.message ?? error.message;
          const status = / not found$/.test(message) ? 404 : 422;
          failed = { index: edits.length - 1, status, message };
        });
      }

      const read = async (id: string): Promise<SetContents> => ({
        ...(await sets.getSetDetail(workspaceId, id)),
        effects: await effects.listEffects(workspaceId, id),
      });
      const before = await read(mine);
      const answer = await send({ edits }, { to: mine });

      if (failed !== null) {
        const { index, status, message } = failed as { index: number; status: number; message: string };
        const { status: got, body } = answer as { status: number; body: SetEditsRefusal };
        const named = (text: string) => text.replace(/[0-9a-f-]{36}/, (id) => called.get(id) ?? "one the list added");
        const isAdded = named(body.message).includes("one the list added");
        expect({ status: got, index: body.details.index }).toEqual({ status, index });
        if (!isAdded) expect(named(body.message)).toBe(named(message));
        expect(await read(mine)).toEqual(before);
        wrong.add(message.replace(/[0-9a-f-]{36}/, "…"));
        continue;
      }

      expect(answer.status).toBe(200);
      taken += 1;
      for (const [ref, id] of Object.entries((answer.body as SetEditsResult).ids)) called.set(id, ref);
      const [one, list] = [await read(other), await read(mine)];
      const told = ({ items, effects: laid }: SetContents) => ({
        items: items.map(({ id, rank, inSeconds, outSeconds, notes }) => [
          called.get(id),
          rank,
          inSeconds,
          outSeconds,
          notes,
        ]),
        // Two that start together are in the order they were made, in both.
        effects: laid.map(({ id, setItemId, kind, startSeconds, durationSeconds, params }) => [
          called.get(id),
          called.get(setItemId),
          kind,
          startSeconds,
          durationSeconds,
          params,
        ]),
      });
      expect(told(list)).toEqual(told(one));
    }

    // The rounds came to both ends, and to each thing that can be wrong.
    expect(taken).toBeGreaterThan(10);
    expect([...wrong].sort()).toEqual([
      "Set effect … not found",
      "Set item … not found",
      "The out point must come after the in point",
      "These are not the parameters of a echo effect",
      "These are not the parameters of a gain effect",
    ]);
  });

  /* ---------------------------------------------------- what is not yours -- */

  describe("in another workspace", () => {
    let theirs: { workspaceId: string; trackId: string; setId: string; itemId: string; effectId: string };
    let item: SetItemDto;
    let clip: SetEffectDto;

    beforeEach(async () => {
      item = await add();
      clip = await lay(item.id);
      const other = (await seedWorkspace(db(), "Theirs")).workspaceId;
      const theirTrack = await seedTrack(db(), other, { title: "Private" });
      const theirSet = (await sets.createSet(other, { name: "Theirs" })).id;
      const theirItem = (await sets.addItem(other, theirSet, { trackId: theirTrack })).id;
      const theirEffect = await effects.createEffect(other, theirSet, {
        setItemId: theirItem,
        kind: "gain",
        startSeconds: 0,
        durationSeconds: 1,
      });
      theirs = {
        workspaceId: other,
        trackId: theirTrack,
        setId: theirSet,
        itemId: theirItem,
        effectId: theirEffect.id,
      };
    });

    it("a set is not found, and nothing of it is said", async () => {
      const before = await everyRow();
      const edits = [{ op: "updateItem", itemId: item.id, changes: { inSeconds: 4 }, expect: { inSeconds: 9 } }];
      const answer = { status: 404, code: "not-found", index: null, field: null, current: null };

      expect(await refused({ edits, version: 99 }, { as: theirs.workspaceId })).toEqual({
        ...answer,
        message: `Set ${setId} not found`,
      });
      const none = newId();
      expect(await refused({ edits }, { to: none })).toEqual({ ...answer, message: `Set ${none} not found` });
      expect(await everyRow()).toEqual(before);
    });

    it.each<[string, (id: string) => object, "itemId" | "effectId" | "trackId"]>([
      ["a track", (id) => ({ op: "addItem", item: { trackId: id } }), "trackId"],
      ["an item to change", (id) => ({ op: "updateItem", itemId: id, changes: { notes: "Hi" } }), "itemId"],
      ["an item to remove", (id) => ({ op: "removeItem", itemId: id }), "itemId"],
      ["an item to move", (id) => ({ op: "moveItem", itemId: id, toIndex: 0 }), "itemId"],
      ["an item to come after", (id) => ({ op: "moveItem", itemId: item.id, after: id }), "itemId"],
      [
        "an item to lay an effect on",
        (id) => ({
          op: "addEffect",
          effect: { setItemId: id, kind: "gain", startSeconds: 0, durationSeconds: 1 },
        }),
        "itemId",
      ],
      [
        "an item to move an effect to",
        (id) => ({ op: "updateEffect", effectId: clip.id, changes: { setItemId: id } }),
        "itemId",
      ],
      [
        "an effect to change",
        (id) => ({ op: "updateEffect", effectId: id, changes: { startSeconds: 3 } }),
        "effectId",
      ],
      ["an effect to remove", (id) => ({ op: "removeEffect", effectId: id }), "effectId"],
      ["an item that something is expected of", (id) => ({ op: "removeItem", itemId: id, expect: {} }), "itemId"],
    ])("%s is answered as one that does not exist", async (_name, edit, what) => {
      const before = await everyRow();
      const first = { op: "updateItem", itemId: item.id, changes: { notes: "First" } };
      const answers = [];
      for (const id of [theirs[what], newId()]) {
        const { message, ...answer } = await refused({ edits: [first, edit(id)] });
        answers.push({ ...answer, message: message.replace(id, "…") });
      }

      expect(answers[0]).toEqual(answers[1]);
      expect(answers[0]).toMatchObject({ index: 1, current: await contents() });
      expect(await everyRow()).toEqual(before);
    });

    it("a track that has been taken out of the library is not found either", async () => {
      const gone = await seedTrack(db(), workspaceId, { title: "Gone" });
      await db().track.update({ where: { id: gone }, data: { deletedAt: new Date() } });
      expect(await refused({ edits: [{ op: "addItem", item: { trackId: gone } }] })).toMatchObject({
        status: 404,
        index: 0,
        message: "Track does not exist in this workspace",
      });
    });

    it("another set of the same workspace is out of reach as well", async () => {
      const elsewhere = (await sets.createSet(workspaceId, { name: "Saturday" })).id;
      const before = await everyRow();
      for (const edit of [
        { op: "removeItem", itemId: item.id },
        { op: "removeEffect", effectId: clip.id },
      ]) {
        expect(await refused({ edits: [edit] }, { to: elsewhere })).toMatchObject({ status: 404, index: 0 });
      }
      expect(await everyRow()).toEqual(before);
    });
  });

  /* ------------------------------------------------------------ the limits -- */

  describe("the limits", () => {
    const fill = (setItemId: string, count: number) =>
      db().setItemEffect.createMany({
        data: Array.from({ length: count }, (_, index) => ({
          id: newId(),
          workspaceId,
          setId,
          setItemId,
          kind: "gain",
          startSeconds: index,
          durationSeconds: 1,
          params: { from: 1, to: 1 },
        })),
      });

    it("holds a set to the effects it can have, by what the list leaves", async () => {
      const item = await add();
      await fill(item.id, MAX_EFFECTS_PER_SET - 10);
      const paste = (count: number) =>
        Array.from({ length: count }, () => ({
          op: "addEffect",
          effect: { setItemId: item.id, kind: "gain", startSeconds: 0, durationSeconds: 1 },
        }));

      expect(await refused({ edits: paste(30) })).toMatchObject({
        status: 409,
        code: "effect-limit",
        index: 10,
        message: `A set can hold at most ${MAX_EFFECTS_PER_SET} effects. Remove one to add another.`,
        current: await contents(),
      });
      expect(await db().setItemEffect.count()).toBe(MAX_EFFECTS_PER_SET - 10);

      expect((await send({ edits: paste(10) })).status).toBe(200);
      const [some] = await effects.listEffects(workspaceId, setId);
      const swap = [...paste(1), { op: "removeEffect", effectId: some!.id }];
      expect((await send({ edits: swap })).status).toBe(200);
      expect(await db().setItemEffect.count()).toBe(MAX_EFFECTS_PER_SET);
    });

    it("has room in one list for a full set's effects, off and on", async () => {
      const item = await add();
      await fill(item.id, MAX_EFFECTS_PER_SET);
      const before = await contents();
      const again = before.effects.map(({ kind, startSeconds, durationSeconds, params }) => ({
        op: "addEffect" as const,
        effect: { setItemId: { ref: "back" }, kind, startSeconds, durationSeconds, params },
      })) as SetEdit[];

      const { removed } = await apply([{ op: "removeItem", itemId: item.id }]);
      expect(removed.effects).toEqual(before.effects);
      const undone = await apply([{ op: "addItem", ref: "back", item: { trackId } }, ...again]);
      expect(shapeOf(undone)).toEqual(shapeOf(before));

      const swapped = await apply([
        ...undone.effects.map(({ id }): SetEdit => ({ op: "removeEffect", effectId: id })),
        ...again.map((edit) => ({ ...edit, effect: { ...(edit as { effect: object }).effect, setItemId: undone.ids.back } }) as SetEdit),
      ]);
      expect(swapped.effects).toHaveLength(MAX_EFFECTS_PER_SET);
      expect(swapped.removed.effects).toEqual(undone.effects);
    });

    it("refuses what Postgres could not hold, and takes the rest", async () => {
      const item = await add();
      const noted = (notes: string) => [
        { op: "addItem", item: { trackId, notes } },
        { op: "updateItem", itemId: item.id, changes: { notes } },
      ];
      for (const [at, edit] of noted("a\u0000b").entries()) {
        expect(await refused({ edits: [edit] })).toMatchObject({
          status: 422,
          index: 0,
          message: "Remove the null character (U+0000), which cannot be stored",
          errors: [{ path: [at === 0 ? "item" : "changes", "notes"] }],
        });
      }
      const controls = Array.from({ length: 31 }, (_, index) => String.fromCharCode(index + 1));
      const answer = await send({ edits: noted(`a${controls.join("")}\u007f\ud83d 🎛 b`) });
      expect(answer.status).toBe(200);
    });

    it("takes no list that is empty, too long or not a list", async () => {
      const edit = { op: "addItem", item: { trackId } };
      for (const body of [{ edits: [] }, { edits: Array(MAX_SET_EDITS + 1).fill(edit) }, { edits: edit }, [edit]]) {
        expect((await send(body)).status).toBe(400);
      }
    });
  });

  /* --------------------------------------------------------------- the cost -- */

  it("writes one row for each edit and reads the set twice, however long the list", async () => {
    const counting = createPrismaClient({ databaseUrl: inject("databaseUrl"), logQueries: true });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const statementsFor = async (count: number) => {
      const items = (await contents()).items;
      const edits = Array.from({ length: count }, (_, n): SetEdit => {
        const { id } = items[n % items.length]!;
        const kinds: SetEdit[] = [
          { op: "addItem", ref: `song-${n}`, after: id, item: { trackId } },
          { op: "updateItem", itemId: id, changes: { inSeconds: n / 100 }, expect: {} },
          { op: "moveItem", itemId: id, toIndex: (n * 7) % items.length },
          {
            op: "addEffect",
            effect: { setItemId: { ref: `song-${n - 3}` }, kind: "echo", startSeconds: n, durationSeconds: 1 },
          },
        ];
        return kinds[n % 4]!;
      });
      log.mockClear();
      const started = performance.now();
      const answer = await send({ edits }, { client: counting });
      const took = performance.now() - started;
      expect(answer.status).toBe(200);
      return { statements: log.mock.calls.filter(([line]) => String(line).includes("prisma:query")).length, took };
    };

    try {
      for (let n = 0; n < 40; n += 1) await add();
      await statementsFor(4);
      const [few, many] = [await statementsFor(20), await statementsFor(MAX_SET_EDITS)];

      expect(many.statements - few.statements).toBe(MAX_SET_EDITS - 20);
      expect(few.statements - 20).toBeLessThan(20);
      // It takes about a third of a second. The rest is for a machine that is
      // busy, up to near the five seconds after which Prisma gives it up.
      expect(many.took).toBeLessThan(4_000);
    } finally {
      log.mockRestore();
      await counting.$disconnect();
    }
  });
});
