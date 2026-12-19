import { describe, expect, it, beforeEach } from "vitest";
import { rankBetween } from "@flowgraph/domain";
import { newId } from "@flowgraph/contracts";

import { useDatabase, seedTrack, seedWorkspace } from "../testing/harness.js";
import { SetRepository } from "./set.repository.js";
import { SetVersionRepository } from "./set-version.repository.js";
import { SetVersionService, SetUnchangedSincePublishError } from "./set-version.service.js";
import { SetNotFoundError } from "./set.service.js";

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

  beforeEach(async () => {
    workspaceId = (await seedWorkspace(db())).workspaceId;
    sets = new SetRepository(db());
    service = new SetVersionService(new SetVersionRepository(db()));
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
    const published = await service.publish(workspaceId, setId);

    // Everything a DJ might do the week after the gig.
    const [first] = await sets.listItems(workspaceId, setId);
    await sets.removeItem(workspaceId, setId, first!.id);
    await append(await seedTrack(db(), workspaceId, { title: "D" }));
    await sets.updateSet(workspaceId, setId, { name: "Friday (reworked)", targetBpm: 128 });
    await db().track.update({ where: { id: b }, data: { title: "B (edit)", bpm: 130 } });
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

  describe("immutability, in the database", () => {
    beforeEach(async () => {
      await seedSet();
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
    });

    it("refuses an update in raw SQL", async () => {
      await expect(
        db().$executeRawUnsafe(`UPDATE "set_version_items" SET "bpm" = 200`),
      ).rejects.toThrow(/immutable/);
    });

    it("refuses deleting a snapshot, or part of one, directly", async () => {
      await expect(db().setVersion.deleteMany({ where: { setId } })).rejects.toThrow(/immutable/);
      await expect(db().setVersionItem.deleteMany({})).rejects.toThrow(/immutable/);
      await expect(db().setVersionTransition.deleteMany({})).rejects.toThrow(/immutable/);

      expect(await db().setVersionItem.count()).toBe(3);
    });

    it("lets a set's deletion cascade through its history", async () => {
      await sets.deleteSet(workspaceId, setId);

      expect(await db().setVersion.count()).toBe(0);
      expect(await db().setVersionItem.count()).toBe(0);
      expect(await db().setVersionTransition.count()).toBe(0);
    });

    it("lets a workspace's deletion cascade through its history", async () => {
      await db().workspace.delete({ where: { id: workspaceId } });

      expect(await db().setVersion.count()).toBe(0);
      expect(await db().setVersionItem.count()).toBe(0);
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
