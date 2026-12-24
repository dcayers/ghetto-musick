import { describe, expect, it, beforeEach } from "vitest";
import { rankBetween } from "@flowgraph/domain";
import { newId, type CreateSetEffectInput } from "@flowgraph/contracts";

import { useDatabase, seedTrack, seedWorkspace } from "../testing/harness.js";
import { SetEffectRepository } from "./set-effect.repository.js";
import { SetEffectService } from "./set-effect.service.js";
import { SetRepository } from "./set.repository.js";
import { SetVersionRepository } from "./set-version.repository.js";
import { SetVersionService, SetUnchangedSincePublishError } from "./set-version.service.js";
import { SetNotFoundError, SetService } from "./set.service.js";

/**
 * Published snapshots against the database that has to keep them — plan
 * §10.4, §26: "publishing creates an immutable snapshot".
 *
 * Three claims, each of which only Postgres can settle:
 *
 *  - A snapshot does not move when the live set or its tracks do. The copy is
 *    by value, and no foreign key reaches back from it into live rows.
 *  - A snapshot cannot be changed even by code that tries: the trigger the
 *    migration installs refuses UPDATE and direct DELETE, while still letting
 *    a set's deletion cascade through its history.
 *  - Another workspace can neither publish, list, nor read a set's versions.
 */
describe("set versions", () => {
  const db = useDatabase();

  let workspaceId: string;
  let setId: string;
  let sets: SetRepository;
  let service: SetVersionService;
  let effects: SetEffectService;

  beforeEach(async () => {
    workspaceId = (await seedWorkspace(db())).workspaceId;
    sets = new SetRepository(db());
    service = new SetVersionService(new SetVersionRepository(db()));
    effects = new SetEffectService(new SetEffectRepository(db()));
    setId = (await sets.createSet(workspaceId, { name: "Friday", targetBpm: 124 })).id;
  });

  async function append(trackId: string): Promise<string> {
    const item = await sets.addItem(workspaceId, setId, { trackId }, (ranks) =>
      rankBetween(ranks.at(-1) ?? null, null),
    );
    return item!.id;
  }

  async function link(fromTrackId: string, toTrackId: string, technique = "blend") {
    const id = newId();
    await db().transition.create({
      data: { id, workspaceId, fromTrackId, toTrackId, technique, bars: 16 },
    });
    return id;
  }

  /** Two linked tracks and an unlinked third: A →blend→ B, B ⇢ C (gap). */
  async function seedSet() {
    const a = await seedTrack(db(), workspaceId, { title: "A", bpm: 124, keySignature: "8A" });
    const b = await seedTrack(db(), workspaceId, { title: "B", bpm: 125, keySignature: "9A" });
    const c = await seedTrack(db(), workspaceId, { title: "C", bpm: 126, keySignature: "9A" });
    for (const track of [a, b, c]) await append(track);
    const ab = await link(a, b);
    return { a, b, c, ab };
  }

  /** A filter sweep on the item at `position`, a minute in, unless told otherwise. */
  async function sweep(position: number, over: Partial<CreateSetEffectInput> = {}) {
    const items = await sets.listItems(workspaceId, setId);
    return effects.createEffect(workspaceId, setId, {
      setItemId: items[position]!.id,
      kind: "filter",
      startSeconds: 60,
      durationSeconds: 15,
      ...over,
    } as CreateSetEffectInput);
  }

  it("publishes the order, metadata, chosen transitions and validation", async () => {
    const { a, b, c, ab } = await seedSet();

    const detail = await service.publish(workspaceId, setId);

    expect(detail.version).toMatchObject({
      number: 1,
      name: "Friday",
      targetBpm: 124,
      itemCount: 3,
      errorCount: 0,
      warningCount: 1,
    });
    expect(detail.items.map((item) => [item.position, item.trackId, item.title, item.bpm])).toEqual([
      [0, a, "A", 124],
      [1, b, "B", 125],
      [2, c, "C", 126],
    ]);
    expect(detail.transitions).toEqual([
      expect.objectContaining({ fromPosition: 0, transitionId: ab, technique: "blend", bars: 16 }),
    ]);
    expect(detail.validation.issues).toEqual([
      expect.objectContaining({ code: "missing-transition", position: 1 }),
    ]);
    // Read back from the tables, not echoed from the insert.
    expect(await service.getVersion(workspaceId, setId, 1)).toEqual(detail);
  });

  it("stays exactly as published through later edits to the set, its tracks and transitions", async () => {
    const { a, b, c, ab } = await seedSet();
    await sweep(0);
    const kept = await sweep(1);
    const dropped = await sweep(1, { startSeconds: 90 });
    const published = await service.publish(workspaceId, setId);
    expect(published.effects).toHaveLength(3);

    // Everything a DJ might do the week after the gig.
    const [first] = await sets.listItems(workspaceId, setId);
    // Takes the first effect with it.
    await sets.removeItem(workspaceId, setId, first!.id);
    await effects.updateEffect(workspaceId, setId, kept.id, { startSeconds: 5 });
    await effects.deleteEffect(workspaceId, setId, dropped.id);
    await append(await seedTrack(db(), workspaceId, { title: "D" }));
    await sets.updateSet(workspaceId, setId, { name: "Friday (reworked)", targetBpm: 128 });
    await db().track.update({ where: { id: b }, data: { title: "B (edit)", importedBpm: 130 } });
    await db().track.update({ where: { id: c }, data: { deletedAt: new Date() } });
    await db().transition.update({ where: { id: ab }, data: { technique: "cut", bars: 4 } });
    await db().transition.delete({ where: { id: ab } });
    // A hard delete too: no foreign key ties a snapshot row to a track.
    await db().track.delete({ where: { id: a } });

    expect(await service.getVersion(workspaceId, setId, 1)).toEqual(published);
  });

  it("numbers versions per set and refuses a publish that changes nothing", async () => {
    const { a } = await seedSet();
    await service.publish(workspaceId, setId);

    await expect(service.publish(workspaceId, setId)).rejects.toBeInstanceOf(
      SetUnchangedSincePublishError,
    );

    await append(a);
    const second = await service.publish(workspaceId, setId);
    expect(second.version.number).toBe(2);
    expect(second.validation.issues.map((issue) => issue.code)).toContain("duplicate-track");

    // A second set starts its own count.
    const otherSetId = (await sets.createSet(workspaceId, { name: "Saturday" })).id;
    expect((await service.publish(workspaceId, otherSetId)).version.number).toBe(1);

    expect(
      (await service.listVersions(workspaceId, setId)).map((version) => version.number),
    ).toEqual([2, 1]);
  });

  it("records the live revision it read, and honours an expected one", async () => {
    await seedSet();
    const revision = (await sets.findSet(workspaceId, setId))!.version;

    await expect(
      service.publish(workspaceId, setId, { expectedRevision: revision - 1 }),
    ).rejects.toThrow(`it is now at revision ${revision}`);

    const detail = await service.publish(workspaceId, setId, { expectedRevision: revision });
    expect(detail.version.setRevision).toBe(revision);
  });

  it("serialises concurrent publishes into distinct versions", async () => {
    const { a } = await seedSet();
    await append(a);

    const results = await Promise.allSettled([
      service.publish(workspaceId, setId),
      service.publish(workspaceId, setId),
    ]);

    // One wins; the other, run after it under the lock, finds nothing new.
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await db().setVersion.count({ where: { setId } })).toBe(1);
  });

  describe("effects", () => {
    it("publishes them with the items they sit on, and reads the same ones back", async () => {
      await seedSet();
      await sweep(2, { startSeconds: 8 });
      await sweep(0, {
        kind: "echo",
        startSeconds: 200.1255,
        durationSeconds: 0.5,
        params: { beats: 0.75, feedback: 0.4, mix: 0.5 },
      } as Partial<CreateSetEffectInput>);
      await sweep(0);

      const detail = await service.publish(workspaceId, setId);

      expect(detail.version.effectCount).toBe(3);
      expect(detail.effects).toEqual([
        {
          itemPosition: 0,
          kind: "filter",
          startSeconds: 60,
          durationSeconds: 15,
          params: { mode: "highpass", from: 0, to: 0.7 },
        },
        {
          itemPosition: 0,
          kind: "echo",
          startSeconds: 200.126,
          durationSeconds: 0.5,
          params: { beats: 0.75, feedback: 0.4, mix: 0.5 },
        },
        expect.objectContaining({ itemPosition: 2, kind: "filter", startSeconds: 8 }),
      ]);
      expect(await service.getVersion(workspaceId, setId, 1)).toEqual(detail);
      expect((await service.listVersions(workspaceId, setId))[0]).toEqual(detail.version);
    });

    it("keeps them on the right occurrence of a track played twice", async () => {
      const { a } = await seedSet();
      await append(a);
      await sweep(3, { startSeconds: 10 });
      await sweep(0, { startSeconds: 200 });

      const { items, effects: published } = await service.publish(workspaceId, setId);

      expect([items[0]!.trackId, items[3]!.trackId]).toEqual([a, a]);
      expect(published!.map((effect) => [effect.itemPosition, effect.startSeconds])).toEqual([
        [0, 200],
        [3, 10],
      ]);
    });

    it("counts each kind of effect edit as a change, and nothing else", async () => {
      await seedSet();
      const refused = () =>
        expect(service.publish(workspaceId, setId)).rejects.toBeInstanceOf(
          SetUnchangedSincePublishError,
        );
      const publishes = async (number: number) => {
        expect((await service.publish(workspaceId, setId)).version.number).toBe(number);
        await refused();
      };
      await publishes(1);

      const effect = await sweep(0);
      await publishes(2);
      await effects.updateEffect(workspaceId, setId, effect.id, { startSeconds: 61 });
      await publishes(3);
      await effects.updateEffect(workspaceId, setId, effect.id, { durationSeconds: 30 });
      await publishes(4);
      await effects.updateEffect(workspaceId, setId, effect.id, {
        params: { mode: "highpass", from: 0, to: 1 },
      });
      await publishes(5);
      const [, second] = await sets.listItems(workspaceId, setId);
      await effects.updateEffect(workspaceId, setId, effect.id, { setItemId: second!.id });
      await publishes(6);

      // Taken off and put back as it was: a new row, and the plan unchanged.
      await effects.deleteEffect(workspaceId, setId, effect.id);
      await sweep(1, {
        startSeconds: 61,
        durationSeconds: 30,
        params: { mode: "highpass", from: 0, to: 1 },
      } as Partial<CreateSetEffectInput>);
      await refused();

      await effects.deleteEffect(
        workspaceId,
        setId,
        (await effects.listEffects(workspaceId, setId))[0]!.id,
      );
      await publishes(7);
    });

    it("does not count the order two simultaneous clips were made in", async () => {
      await seedSet();
      const fade = { kind: "gain", params: { from: 1, to: 0 } } as Partial<CreateSetEffectInput>;
      const first = await sweep(0);
      await sweep(0, fade);
      const published = await service.publish(workspaceId, setId);

      // Now the sweep is the later row of the two.
      await effects.deleteEffect(workspaceId, setId, first.id);
      await sweep(0);
      await expect(service.publish(workspaceId, setId)).rejects.toBeInstanceOf(
        SetUnchangedSincePublishError,
      );

      // One order out as well, whichever came first.
      await sweep(1);
      const next = await service.publish(workspaceId, setId);
      expect(next.effects!.slice(0, 2)).toEqual(published.effects);
    });

    it("reads a version from before effects were recorded, and claims nothing for it", async () => {
      await seedSet();
      const { version, items } = await service.publish(workspaceId, setId);
      // As the migration left them: no effect rows, and no count. Written as a
      // later version, because the one just published cannot be edited into it.
      await db().setVersion.create({
        data: {
          id: newId(),
          workspaceId,
          setId,
          number: 2,
          setRevision: version.setRevision,
          name: version.name,
          validationAlgorithm: 1,
          validationIssues: [],
          contentHash: version.contentHash,
          items: {
            createMany: {
              data: items.map(({ position, trackId, title, artist }) => ({
                id: newId(),
                position,
                trackId,
                title,
                artist,
              })),
            },
          },
        },
      });

      const old = await service.getVersion(workspaceId, setId, 2);
      expect(old.effects).toBeNull();
      expect(old.version.effectCount).toBeNull();
      expect(old.items).toHaveLength(3);
      expect(
        (await service.listVersions(workspaceId, setId)).map((entry) => entry.effectCount),
      ).toEqual([null, 0]);

      // Its set has no effects, so there is still nothing new to publish …
      await expect(service.publish(workspaceId, setId)).rejects.toBeInstanceOf(
        SetUnchangedSincePublishError,
      );
      // … until there is one.
      await sweep(0);
      expect((await service.publish(workspaceId, setId)).version).toMatchObject({
        number: 3,
        effectCount: 1,
      });
    });

    it("never tears: the effects are those of the revision it records", async () => {
      await seedSet();
      const before = (await sets.findSet(workspaceId, setId))!.version;

      const [published] = await Promise.all([
        service.publish(workspaceId, setId),
        sweep(0),
        sweep(1),
      ]);

      // Each effect is one revision, so the two numbers have to agree whoever
      // got the lock first.
      expect(published.effects).toHaveLength(published.version.setRevision - before);
    });
  });

  describe("in and out points", () => {
    /** Sets the points of the item at `position`. */
    async function trim(
      position: number,
      points: { inSeconds?: number | null; outSeconds?: number | null },
    ) {
      const items = await sets.listItems(workspaceId, setId);
      await new SetService(sets).updateItem(workspaceId, setId, items[position]!.id, points);
    }

    it("publishes them with the items, and reads the same ones back", async () => {
      const { a } = await seedSet();
      await append(a);
      await trim(0, { inSeconds: 12.3456, outSeconds: 200 });
      await trim(3, { outSeconds: 90 });

      const detail = await service.publish(workspaceId, setId);

      // By occurrence: the first track is played again last, trimmed otherwise.
      expect(detail.items.map((item) => [item.inSeconds, item.outSeconds])).toEqual([
        [12.346, 200],
        [null, null],
        [null, null],
        [null, 90],
      ]);
      expect(await service.getVersion(workspaceId, setId, 1)).toEqual(detail);
    });

    it("keeps them as they were published when the item is trimmed again", async () => {
      await seedSet();
      await trim(0, { inSeconds: 12, outSeconds: 200 });
      const published = await service.publish(workspaceId, setId);

      await trim(0, { inSeconds: null, outSeconds: 100 });

      expect(await service.getVersion(workspaceId, setId, 1)).toEqual(published);
    });

    it("counts each change of a point as a change, and nothing else", async () => {
      await seedSet();
      const refused = () =>
        expect(service.publish(workspaceId, setId)).rejects.toBeInstanceOf(
          SetUnchangedSincePublishError,
        );
      const publishes = async (number: number) => {
        expect((await service.publish(workspaceId, setId)).version.number).toBe(number);
        await refused();
      };
      await publishes(1);

      await trim(0, { inSeconds: 12 });
      await publishes(2);
      await trim(0, { inSeconds: 12.001 });
      await publishes(3);
      await trim(0, { outSeconds: 200 });
      await publishes(4);

      // Set again as it was, or closer than can be stored: the plan unchanged.
      await trim(0, { inSeconds: 12.0014, outSeconds: 200 });
      await refused();
      // Moved away and put back.
      await trim(0, { outSeconds: 150 });
      await trim(0, { outSeconds: 200 });
      await refused();

      await trim(0, { inSeconds: null, outSeconds: null });
      await publishes(5);
      // Dragged out and back to the first moment, which is where it already was.
      await trim(0, { inSeconds: 0 });
      await refused();
    });

    it("reads a version from before items could be trimmed as played whole", async () => {
      await seedSet();
      const { version, items } = await service.publish(workspaceId, setId);
      // As the migration left them: rows written by code that knew no such
      // column. A later version, as the one just published cannot be edited.
      await db().setVersion.create({
        data: {
          id: newId(),
          workspaceId,
          setId,
          number: 2,
          setRevision: version.setRevision,
          name: version.name,
          validationAlgorithm: 1,
          validationIssues: [],
          contentHash: version.contentHash,
          effectCount: 0,
          items: {
            createMany: {
              data: items.map(({ position, trackId, title, artist }) => ({
                id: newId(),
                position,
                trackId,
                title,
                artist,
              })),
            },
          },
        },
      });

      const old = await service.getVersion(workspaceId, setId, 2);
      expect(old.items.map((item) => [item.inSeconds, item.outSeconds])).toEqual([
        [null, null],
        [null, null],
        [null, null],
      ]);
    });

    it("never tears: the points are those of the revision it records", async () => {
      await seedSet();
      const before = (await sets.findSet(workspaceId, setId))!.version;

      const [published] = await Promise.all([
        service.publish(workspaceId, setId),
        trim(0, { inSeconds: 5 }),
        trim(1, { inSeconds: 5 }),
      ]);

      // Each trim is one revision, so the two numbers have to agree whoever
      // got the lock first.
      expect(published.items.filter((item) => item.inSeconds === 5)).toHaveLength(
        published.version.setRevision - before,
      );
    });
  });

  describe("immutability, in the database", () => {
    beforeEach(async () => {
      await seedSet();
      await sweep(0);
      await service.publish(workspaceId, setId);
    });

    it("refuses an update through Prisma", async () => {
      await expect(
        db().setVersion.updateMany({ where: { setId }, data: { name: "Rewritten" } }),
      ).rejects.toThrow(/immutable/);
      await expect(
        db().setVersionItem.updateMany({ data: { title: "Rewritten" } }),
      ).rejects.toThrow(/immutable/);
      await expect(
        db().setVersionTransition.updateMany({ data: { technique: "cut" } }),
      ).rejects.toThrow(/immutable/);
      await expect(
        db().setVersionEffect.updateMany({ data: { startSeconds: 0 } }),
      ).rejects.toThrow(/immutable/);
    });

    it("refuses an update in raw SQL", async () => {
      await expect(
        db().$executeRawUnsafe(`UPDATE "set_version_items" SET "bpm" = 200`),
      ).rejects.toThrow(/immutable/);
      await expect(
        db().$executeRawUnsafe(`UPDATE "set_version_items" SET "inSeconds" = 1`),
      ).rejects.toThrow(/immutable/);
    });

    it("refuses deleting a snapshot, or part of one, directly", async () => {
      await expect(db().setVersion.deleteMany({ where: { setId } })).rejects.toThrow(/immutable/);
      await expect(db().setVersionItem.deleteMany({})).rejects.toThrow(/immutable/);
      await expect(db().setVersionTransition.deleteMany({})).rejects.toThrow(/immutable/);
      await expect(db().setVersionEffect.deleteMany({})).rejects.toThrow(/immutable/);

      expect(await db().setVersionItem.count()).toBe(3);
      expect(await db().setVersionEffect.count()).toBe(1);
    });

    it("lets a set's deletion cascade through its history", async () => {
      await sets.deleteSet(workspaceId, setId);

      expect(await db().setVersion.count()).toBe(0);
      expect(await db().setVersionItem.count()).toBe(0);
      expect(await db().setVersionTransition.count()).toBe(0);
      expect(await db().setVersionEffect.count()).toBe(0);
    });

    it("lets a workspace's deletion cascade through its history", async () => {
      await db().workspace.delete({ where: { id: workspaceId } });

      expect(await db().setVersion.count()).toBe(0);
      expect(await db().setVersionItem.count()).toBe(0);
      expect(await db().setVersionEffect.count()).toBe(0);
    });
  });

  describe("workspace isolation", () => {
    let theirs: string;

    beforeEach(async () => {
      await seedSet();
      await service.publish(workspaceId, setId);
      theirs = (await seedWorkspace(db(), "Theirs")).workspaceId;
    });

    it("does not publish another workspace's set", async () => {
      await db().track.updateMany({ where: { workspaceId }, data: { title: "Changed" } });

      await expect(service.publish(theirs, setId)).rejects.toBeInstanceOf(SetNotFoundError);
      // Nothing written: the owner still has exactly the one version.
      expect(await db().setVersion.count({ where: { setId } })).toBe(1);
    });

    it("does not list or read another workspace's versions", async () => {
      const repository = new SetVersionRepository(db());

      expect(await repository.listVersions(theirs, setId)).toBeNull();
      expect(await repository.findVersion(theirs, setId, 1)).toBeNull();
      // And the owner still can, so the nulls above are scoping.
      expect(await repository.listVersions(workspaceId, setId)).toHaveLength(1);
      expect(await repository.findVersion(workspaceId, setId, 1)).not.toBeNull();
    });

    it("does not count another workspace's transitions as the set's", async () => {
      // Their transition between our tracks must not be picked: transitions
      // are workspace-scoped, and the snapshot reads them in the set's scope.
      const [first, second] = await sets.listItems(workspaceId, setId);
      await db().transition.deleteMany({ where: { workspaceId } });
      await db().transition.create({
        data: {
          id: newId(),
          workspaceId: theirs,
          fromTrackId: first!.trackId,
          toTrackId: second!.trackId,
          technique: "echo_out",
        },
      });
      await append(first!.trackId);

      const detail = await service.publish(workspaceId, setId);
      expect(detail.transitions).toEqual([]);
    });
  });
});
