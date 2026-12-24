import { beforeEach, describe, expect, it, vi } from "vitest";
import { rankBetween, rankForMove } from "@flowgraph/domain";
import {
  MAX_EFFECTS_PER_SET,
  defaultSetEffectParams,
  newId,
  type CreateSetEffectInput,
} from "@flowgraph/contracts";

import { seedTrack, seedWorkspace, useDatabase } from "../testing/harness.js";
import { SetEffectRepository } from "./set-effect.repository.js";
import {
  SetEffectLimitError,
  SetEffectNotFoundError,
  SetEffectParamsMismatchError,
  SetEffectService,
} from "./set-effect.service.js";
import { SetRepository } from "./set.repository.js";
import { SetItemNotFoundError, SetNotFoundError } from "./set.service.js";
import { SetVersionRepository } from "./set-version.repository.js";
import { SetUnchangedSincePublishError, SetVersionService } from "./set-version.service.js";

/**
 * Effect clips against real Postgres — ADR-0015.
 *
 * What only the database can settle: that a clip goes with its item and stays
 * when the item moves, that neither another workspace nor another set can be
 * reached through an id, and that the cap and the locks hold when requests
 * arrive together, as they do from an editor that saves while it is dragged.
 */
describe("set effects", () => {
  const db = useDatabase();

  let workspaceId: string;
  let setId: string;
  let first: string;
  let second: string;
  let sets: SetRepository;
  let service: SetEffectService;

  beforeEach(async () => {
    workspaceId = (await seedWorkspace(db())).workspaceId;
    sets = new SetRepository(db());
    service = new SetEffectService(new SetEffectRepository(db()));
    setId = (await sets.createSet(workspaceId, { name: "Friday" })).id;
    first = await append(workspaceId, setId, "First");
    second = await append(workspaceId, setId, "Second");
  });

  async function append(workspace: string, set: string, title: string): Promise<string> {
    const trackId = await seedTrack(db(), workspace, { title });
    const item = await sets.addItem(workspace, set, { trackId }, (ranks) =>
      rankBetween(ranks.at(-1) ?? null, null),
    );
    return item!.id;
  }

  const filter = (over: Partial<CreateSetEffectInput> = {}) =>
    ({
      setItemId: first,
      kind: "filter",
      startSeconds: 60,
      durationSeconds: 15,
      ...over,
    }) as CreateSetEffectInput;

  const revision = async () => (await sets.findSet(workspaceId, setId))!.version;

  /** Rows written straight to the table, for the cases that need hundreds. */
  const fill = (count: number) =>
    db().setItemEffect.createMany({
      data: Array.from({ length: count }, (_, index) => ({
        id: newId(),
        workspaceId,
        setId,
        setItemId: first,
        kind: "gain",
        startSeconds: index,
        durationSeconds: 1,
        params: { from: 1, to: 1 },
      })),
    });

  // Inside the five seconds Prisma gives the transaction that calls it.
  const someoneIsWaitingForALock = () =>
    vi.waitFor(
      async () => {
        const blocked = await db().$queryRaw<unknown[]>`
          SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
        `;
        expect(blocked).toHaveLength(1);
      },
      { timeout: 4_000 },
    );

  it("creates an effect and reads the same one back", async () => {
    const created = await service.createEffect(
      workspaceId,
      setId,
      filter({ params: { mode: "lowpass", from: 0.9, to: 0.1 } }),
    );

    expect(created).toMatchObject({
      setId,
      setItemId: first,
      kind: "filter",
      startSeconds: 60,
      durationSeconds: 15,
      params: { mode: "lowpass", from: 0.9, to: 0.1 },
    });
    expect(await service.listEffects(workspaceId, setId)).toEqual([created]);
  });

  it("stores the defaults when no parameters are given", async () => {
    // Stored, not filled in on read: a later change of default must not alter
    // clips that already exist.
    const { id } = await service.createEffect(workspaceId, setId, filter());
    const stored = await db().setItemEffect.findUniqueOrThrow({ where: { id } });

    expect(stored.params).toEqual(defaultSetEffectParams.filter);
  });

  it("keeps times to the millisecond, and says what it kept", async () => {
    const created = await service.createEffect(
      workspaceId,
      setId,
      filter({ startSeconds: 61.23456, durationSeconds: 0.001 }),
    );

    expect(created).toMatchObject({ startSeconds: 61.235, durationSeconds: 0.001 });
  });

  it("lists in running order, then by where a clip starts in its track", async () => {
    const add = async (setItemId: string, startSeconds: number) =>
      (await service.createEffect(workspaceId, setId, filter({ setItemId, startSeconds }))).id;
    const secondLate = await add(second, 100);
    const firstLate = await add(first, 200);
    const secondEarly = await add(second, 9.5);
    const firstEarly = await add(first, 10);

    const ids = async () =>
      (await service.listEffects(workspaceId, setId)).map((effect) => effect.id);
    expect(await ids()).toEqual([firstEarly, firstLate, secondEarly, secondLate]);

    await sets.moveItem(workspaceId, setId, second, (ranks, from) => rankForMove(ranks, from, 0));
    expect(await ids()).toEqual([secondEarly, secondLate, firstEarly, firstLate]);
  });

  it("stays as it is when its item moves in the set", async () => {
    // The point of positioning a clip in the track's time.
    const created = await service.createEffect(workspaceId, setId, filter());
    await sets.moveItem(workspaceId, setId, first, (ranks, from) => rankForMove(ranks, from, 1));

    expect(await service.listEffects(workspaceId, setId)).toEqual([created]);
  });

  it("updates the fields it is sent and leaves the rest", async () => {
    const created = await service.createEffect(workspaceId, setId, filter());

    const moved = await service.updateEffect(workspaceId, setId, created.id, { startSeconds: 0 });
    expect(moved).toEqual({ ...created, startSeconds: 0, updatedAt: moved.updatedAt });

    const adjusted = await service.updateEffect(workspaceId, setId, created.id, {
      durationSeconds: 4,
      params: { mode: "highpass", from: 1, to: 0 },
    });
    expect(adjusted).toMatchObject({
      startSeconds: 0,
      durationSeconds: 4,
      params: { mode: "highpass", from: 1, to: 0 },
    });
    expect(await service.listEffects(workspaceId, setId)).toEqual([adjusted]);
  });

  it("refuses another kind's parameters and keeps its own", async () => {
    const created = await service.createEffect(workspaceId, setId, filter());

    await expect(
      service.updateEffect(workspaceId, setId, created.id, {
        startSeconds: 1,
        params: defaultSetEffectParams.gain,
      }),
    ).rejects.toBeInstanceOf(SetEffectParamsMismatchError);
    expect(await service.listEffects(workspaceId, setId)).toEqual([created]);
  });

  it("moves onto another item of the same set", async () => {
    const created = await service.createEffect(workspaceId, setId, filter());
    const moved = await service.updateEffect(workspaceId, setId, created.id, {
      setItemId: second,
      startSeconds: 5,
    });

    expect(moved).toMatchObject({ id: created.id, setItemId: second, startSeconds: 5 });
    // It belongs to the new item now, so the old one can go without it.
    await sets.removeItem(workspaceId, setId, first);
    expect(await service.listEffects(workspaceId, setId)).toEqual([moved]);
  });

  it("deletes one effect, once", async () => {
    const created = await service.createEffect(workspaceId, setId, filter());
    const kept = await service.createEffect(workspaceId, setId, filter());

    await service.deleteEffect(workspaceId, setId, created.id);
    expect(await service.listEffects(workspaceId, setId)).toEqual([kept]);
    await expect(service.deleteEffect(workspaceId, setId, created.id)).rejects.toBeInstanceOf(
      SetEffectNotFoundError,
    );
  });

  it("goes with its item, and with its set", async () => {
    await service.createEffect(workspaceId, setId, filter());
    const kept = await service.createEffect(workspaceId, setId, filter({ setItemId: second }));

    await sets.removeItem(workspaceId, setId, first);
    expect(await service.listEffects(workspaceId, setId)).toEqual([kept]);

    await sets.deleteSet(workspaceId, setId);
    expect(await db().setItemEffect.count()).toBe(0);
  });

  it("bumps the set's revision on every change, and on nothing else", async () => {
    const before = await revision();
    const { id } = await service.createEffect(workspaceId, setId, filter());
    expect(await revision()).toBe(before + 1);
    await service.updateEffect(workspaceId, setId, id, { startSeconds: 1 });
    expect(await revision()).toBe(before + 2);

    await service.listEffects(workspaceId, setId);
    await service
      .updateEffect(workspaceId, setId, id, { params: defaultSetEffectParams.eq })
      .catch(() => null);
    await service.updateEffect(workspaceId, setId, id, { setItemId: newId() }).catch(() => null);
    await service.createEffect(workspaceId, setId, filter({ setItemId: newId() })).catch(() => null);
    expect(await revision()).toBe(before + 2);

    await service.deleteEffect(workspaceId, setId, id);
    expect(await revision()).toBe(before + 3);
  });

  it("refuses an item from another set, to create on or to move to", async () => {
    const other = await sets.createSet(workspaceId, { name: "Saturday" });
    const elsewhere = await append(workspaceId, other.id, "Elsewhere");
    const created = await service.createEffect(workspaceId, setId, filter());

    await expect(
      service.createEffect(workspaceId, setId, filter({ setItemId: elsewhere })),
    ).rejects.toBeInstanceOf(SetItemNotFoundError);
    await expect(
      service.updateEffect(workspaceId, setId, created.id, {
        setItemId: elsewhere,
        startSeconds: 1,
      }),
    ).rejects.toBeInstanceOf(SetItemNotFoundError);
    // Nor can the effect be reached through a set it is not in.
    await expect(
      service.updateEffect(workspaceId, other.id, created.id, { startSeconds: 1 }),
    ).rejects.toBeInstanceOf(SetEffectNotFoundError);
    await expect(service.deleteEffect(workspaceId, other.id, created.id)).rejects.toBeInstanceOf(
      SetEffectNotFoundError,
    );

    expect(await service.listEffects(workspaceId, setId)).toEqual([created]);
    expect(await service.listEffects(workspaceId, other.id)).toEqual([]);
  });

  it("gives another workspace nothing, and changes nothing for it", async () => {
    const theirs = (await seedWorkspace(db(), "Theirs")).workspaceId;
    const created = await service.createEffect(workspaceId, setId, filter());
    const before = await revision();

    await expect(service.listEffects(theirs, setId)).rejects.toBeInstanceOf(SetNotFoundError);
    await expect(service.createEffect(theirs, setId, filter())).rejects.toBeInstanceOf(
      SetNotFoundError,
    );
    await expect(
      service.updateEffect(theirs, setId, created.id, { startSeconds: 1 }),
    ).rejects.toBeInstanceOf(SetEffectNotFoundError);
    await expect(service.deleteEffect(theirs, setId, created.id)).rejects.toBeInstanceOf(
      SetEffectNotFoundError,
    );

    // Their own set does not make my item reachable either.
    const theirSet = await sets.createSet(theirs, { name: "Theirs" });
    const theirItem = await append(theirs, theirSet.id, "Theirs");
    await expect(service.createEffect(theirs, theirSet.id, filter())).rejects.toBeInstanceOf(
      SetItemNotFoundError,
    );
    await expect(
      service.updateEffect(workspaceId, setId, created.id, { setItemId: theirItem }),
    ).rejects.toBeInstanceOf(SetItemNotFoundError);

    expect(await service.listEffects(workspaceId, setId)).toEqual([created]);
    expect(await revision()).toBe(before);
    expect(await db().setItemEffect.count()).toBe(1);
  });

  it("scopes the write itself, not only the read before it", async () => {
    // The service looks an effect up before changing it, which would hide a
    // repository that took the workspace id and ignored it.
    const theirs = (await seedWorkspace(db(), "Theirs")).workspaceId;
    const repository = new SetEffectRepository(db());
    const created = await service.createEffect(workspaceId, setId, filter());

    expect(await repository.updateEffect(theirs, setId, created.id, { startSeconds: 1 })).toEqual({
      kind: "effect-not-found",
    });
    expect(await repository.deleteEffect(theirs, setId, created.id)).toBe(false);
    expect(await service.listEffects(workspaceId, setId)).toEqual([created]);
  });

  it("stops at the cap, and counts only this set", async () => {
    await fill(MAX_EFFECTS_PER_SET);
    const before = await revision();

    await expect(service.createEffect(workspaceId, setId, filter())).rejects.toBeInstanceOf(
      SetEffectLimitError,
    );
    expect(await db().setItemEffect.count()).toBe(MAX_EFFECTS_PER_SET);
    expect(await revision()).toBe(before);

    // A full set is still editable, and has room again once one is removed.
    const [some] = await service.listEffects(workspaceId, setId);
    await service.updateEffect(workspaceId, setId, some!.id, { startSeconds: 3 });
    await service.deleteEffect(workspaceId, setId, some!.id);
    await service.createEffect(workspaceId, setId, filter());

    const other = await sets.createSet(workspaceId, { name: "Saturday" });
    const elsewhere = await append(workspaceId, other.id, "Elsewhere");
    await service.createEffect(workspaceId, other.id, filter({ setItemId: elsewhere }));
  });

  it("counts again when another request takes the last place first", async () => {
    await fill(MAX_EFFECTS_PER_SET - 1);

    // Another write to the set, held open until the request under test has run
    // into it. Counting before waiting, it would see one place left.
    const outcome = await db().$transaction(async (tx) => {
      await tx.set.update({ where: { id: setId }, data: { version: { increment: 1 } } });
      const waiting = service.createEffect(workspaceId, setId, filter()).then(
        () => "created",
        (error: unknown) => error,
      );
      await someoneIsWaitingForALock();
      await tx.setItemEffect.create({
        data: {
          id: newId(),
          workspaceId,
          setId,
          setItemId: first,
          kind: "gain",
          startSeconds: 0,
          durationSeconds: 1,
          params: { from: 1, to: 1 },
        },
      });
      return { waiting };
    });

    expect(await outcome.waiting).toBeInstanceOf(SetEffectLimitError);
    expect(await db().setItemEffect.count()).toBe(MAX_EFFECTS_PER_SET);
  });

  it("survives its item being removed while it is being edited", async () => {
    // The lock order the repository describes. Taken the other way round, some
    // of these end as a deadlock error instead of done or not found.
    for (let round = 0; round < 15; round += 1) {
      const item = await append(workspaceId, setId, `Round ${round}`);
      const onItem = filter({ setItemId: item });
      const effect = await service.createEffect(workspaceId, setId, onItem);
      const waiting = await service.createEffect(workspaceId, setId, filter());

      const [removed, ...edits] = await Promise.allSettled([
        sets.removeItem(workspaceId, setId, item),
        service.createEffect(workspaceId, setId, onItem),
        service.updateEffect(workspaceId, setId, effect.id, { startSeconds: round }),
        service.updateEffect(workspaceId, setId, waiting.id, { setItemId: item }),
        service.deleteEffect(workspaceId, setId, effect.id),
      ]);

      expect(removed).toEqual({ status: "fulfilled", value: true });
      for (const edit of edits) {
        if (edit.status === "fulfilled") continue;
        expect(["SetItemNotFoundError", "SetEffectNotFoundError"]).toContain(
          (edit.reason as Error).name,
        );
      }
    }
  });

  it.each([
    ["a start before the audio", { startSeconds: -1 }],
    ["no length", { durationSeconds: 0 }],
  ])("is refused by the database with %s", async (_name, over) => {
    await expect(
      db().setItemEffect.create({
        data: {
          id: newId(),
          workspaceId,
          setId,
          setItemId: first,
          kind: "gain",
          startSeconds: 0,
          durationSeconds: 1,
          params: { from: 1, to: 1 },
          ...over,
        },
      }),
    ).rejects.toThrow();
  });

  it("leaves publishing as it was", async () => {
    const versions = new SetVersionService(new SetVersionRepository(db()));
    const plain = await versions.publish(workspaceId, setId);
    await service.createEffect(workspaceId, setId, filter());

    // Snapshots do not hold effects yet, so one more effect is not a change to
    // what would be published — ADR-0015 records it as deferred.
    await expect(versions.publish(workspaceId, setId)).rejects.toBeInstanceOf(
      SetUnchangedSincePublishError,
    );

    await append(workspaceId, setId, "Third");
    const next = await versions.publish(workspaceId, setId, {
      expectedRevision: await revision(),
    });
    expect(next.version).toMatchObject({ number: 2, itemCount: 3 });
    expect(next.version.setRevision).toBeGreaterThan(plain.version.setRevision);
  });
});
