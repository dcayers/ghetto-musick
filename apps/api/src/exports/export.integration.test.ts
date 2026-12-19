import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newId } from "@flowgraph/contracts";
import { readCrate, encodeCrate } from "@flowgraph/serato";

import { useDatabase, seedWorkspace, seedTrack } from "../testing/harness.js";
import { LocalSeratoSource } from "../imports/serato-source.js";
import { CrateNameTakenError, LocalCrateTarget } from "./crate-target.js";
import { ExportRepository } from "./export.repository.js";
import { ExportService } from "./export.service.js";
import { SetNotFoundError } from "../sets/set.service.js";
import { SetVersionRepository } from "../sets/set-version.repository.js";
import { SetVersionNotFoundError, SetVersionService } from "../sets/set-version.service.js";

/**
 * Crate export end to end below HTTP: real Postgres, real migrations, a real
 * `_Serato_` on disk, the real writer.
 *
 * The unit tests fake both sides. What only this can show is that the set's
 * running order survives the actual query (rank ordering in Postgres), that the
 * workspace is in the `WHERE`, and that the bytes on disk read back through
 * the same reader the import uses.
 */

describe("Serato crate export", () => {
  const db = useDatabase();

  let dir: string;
  let seratoRoot: string;
  let subcrates: string;
  let workspaceId: string;
  let service: ExportService;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "flowgraph-export-"));
    seratoRoot = join(dir, "_Serato_");
    subcrates = join(seratoRoot, "Subcrates");
    mkdirSync(subcrates, { recursive: true });
    // `readable` needs a database V2; its contents do not matter here.
    writeFileSync(join(seratoRoot, "database V2"), new Uint8Array());

    workspaceId = (await seedWorkspace(db())).workspaceId;
    service = new ExportService(
      new ExportRepository(db()),
      // A home with no _Serato_, so only the fixture root is ever offered.
      new LocalCrateTarget(new LocalSeratoSource(join(dir, "home"), [seratoRoot])),
    );
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function localTrack(title: string, present = true): Promise<string> {
    const trackId = await seedTrack(db(), workspaceId, { title });
    const seratoPath = `Users/dj/Music/${title}.mp3`;
    const canonicalPath = join(dir, "volume", seratoPath);
    if (present) {
      mkdirSync(join(dir, "volume", "Users/dj/Music"), { recursive: true });
      writeFileSync(canonicalPath, "not really audio");
    }
    await db().localFile.create({
      data: {
        id: newId(),
        workspaceId,
        trackId,
        seratoPath,
        canonicalPath,
        canonicalPathHash: createHash("sha256").update(canonicalPath).digest("hex"),
        missing: !present,
      },
    });
    return trackId;
  }

  async function set(name: string, trackIds: string[], ranks?: string[]): Promise<string> {
    const id = newId();
    await db().set.create({ data: { id, workspaceId, name } });
    for (const [index, trackId] of trackIds.entries()) {
      await db().setItem.create({
        data: { id: newId(), setId: id, trackId, rank: ranks?.[index] ?? `a${index}` },
      });
    }
    return id;
  }

  it("writes a crate the reader parses back identically, in running order", async () => {
    const strobe = await localTrack("Strobe");
    const opus = await localTrack("Opus", false);
    const streaming = await seedTrack(db(), workspaceId, { title: "Innerbloom" });
    // Ranks deliberately out of insertion order: the crate must follow rank.
    const setId = await set("Friday Peak", [opus, streaming, strobe], ["b", "c", "a"]);

    const preview = await service.previewCrate(workspaceId, { setId });
    expect(preview.entries.map((e) => [e.title, e.status])).toEqual([
      ["Strobe", "included"],
      ["Opus", "missing"],
      ["Innerbloom", "no-file"],
    ]);
    expect(readdirSync(subcrates)).toEqual([]); // the preview wrote nothing

    const result = await service.exportCrate(workspaceId, {
      setId,
      name: preview.crateName,
      previewToken: preview.previewToken,
    });

    expect(result).toMatchObject({ fileName: "Friday Peak.crate", trackCount: 2, verified: true });
    const crate = readCrate(join(subcrates, "Friday Peak.crate"));
    expect(crate.trackPaths).toEqual(["Users/dj/Music/Strobe.mp3", "Users/dj/Music/Opus.mp3"]);
    expect(crate.trailingBytes).toBe(0);
    expect(readdirSync(subcrates)).toEqual(["Friday Peak.crate"]);
  });

  it("refuses to overwrite an existing crate and leaves it untouched", async () => {
    const existing = join(subcrates, "Friday Peak.crate");
    const original = encodeCrate(["Users/dj/Music/Original.mp3"]);
    writeFileSync(existing, original);

    const setId = await set("Friday Peak", [await localTrack("Strobe")]);
    const preview = await service.previewCrate(workspaceId, { setId });
    expect(preview.nameTaken).toBe(true);

    await expect(
      service.exportCrate(workspaceId, {
        setId,
        name: preview.crateName,
        previewToken: preview.previewToken,
      }),
    ).rejects.toThrow(CrateNameTakenError);
    expect(new Uint8Array(readFileSync(existing))).toEqual(original);
  });

  it("does not read another workspace's set", async () => {
    const setId = await set("Friday Peak", [await localTrack("Strobe")]);
    const other = (await seedWorkspace(db(), "Other")).workspaceId;

    await expect(service.previewCrate(other, { setId })).rejects.toThrow(SetNotFoundError);
  });

  describe("a published version", () => {
    const publish = (setId: string, ws = workspaceId) =>
      new SetVersionService(new SetVersionRepository(db())).publish(ws, setId);

    it("exports its frozen order even after the live set changes", async () => {
      const strobe = await localTrack("Strobe");
      const opus = await localTrack("Opus");
      const halcyon = await localTrack("Halcyon");
      const setId = await set("Friday Peak", [strobe, opus, halcyon]);
      const { version } = await publish(setId);

      // After publishing: Opus leaves the set and the rest is reversed.
      await db().setItem.deleteMany({ where: { setId, trackId: opus } });
      await db().setItem.updateMany({ where: { setId, trackId: strobe }, data: { rank: "z" } });

      const live = await service.previewCrate(workspaceId, { setId });
      expect(live.entries.map((e) => e.title)).toEqual(["Halcyon", "Strobe"]);

      const preview = await service.previewCrate(workspaceId, {
        setId,
        versionNumber: version.number,
      });
      expect(preview).toMatchObject({ versionNumber: 1, crateName: "Friday Peak v1" });
      expect(preview.entries.map((e) => [e.title, e.status])).toEqual([
        ["Strobe", "included"],
        ["Opus", "included"],
        ["Halcyon", "included"],
      ]);
      expect(readdirSync(subcrates)).toEqual([]);

      const result = await service.exportCrate(workspaceId, {
        setId,
        versionNumber: version.number,
        name: preview.crateName,
        previewToken: preview.previewToken,
      });

      expect(result).toMatchObject({
        versionNumber: 1,
        fileName: "Friday Peak v1.crate",
        trackCount: 3,
        verified: true,
      });
      const crate = readCrate(join(subcrates, "Friday Peak v1.crate"));
      expect(crate.trackPaths).toEqual([
        "Users/dj/Music/Strobe.mp3",
        "Users/dj/Music/Opus.mp3",
        "Users/dj/Music/Halcyon.mp3",
      ]);
      expect(crate.trailingBytes).toBe(0);
    });

    it("keeps the published titles but points at where the file is now", async () => {
      const strobe = await localTrack("Strobe");
      const setId = await set("Friday Peak", [strobe]);
      await publish(setId);

      // Renamed and re-imported to a new path since publishing.
      await db().track.update({ where: { id: strobe }, data: { title: "Strobe (Club Mix)" } });
      await db().localFile.updateMany({
        where: { trackId: strobe },
        data: { seratoPath: "Volumes/Gig/Strobe.mp3" },
      });

      const preview = await service.previewCrate(workspaceId, { setId, versionNumber: 1 });
      expect(preview.entries).toMatchObject([
        { title: "Strobe", seratoPath: "Volumes/Gig/Strobe.mp3" },
      ]);
    });

    it("refuses another workspace's version", async () => {
      const setId = await set("Friday Peak", [await localTrack("Strobe")]);
      await publish(setId);
      const other = (await seedWorkspace(db(), "Other")).workspaceId;

      await expect(
        service.previewCrate(other, { setId, versionNumber: 1 }),
      ).rejects.toThrow(SetVersionNotFoundError);

      // Even holding a valid token for it, the other workspace cannot write it.
      const preview = await service.previewCrate(workspaceId, { setId, versionNumber: 1 });
      await expect(
        service.exportCrate(other, {
          setId,
          versionNumber: 1,
          name: preview.crateName,
          previewToken: preview.previewToken,
        }),
      ).rejects.toThrow(SetVersionNotFoundError);
      expect(readdirSync(subcrates)).toEqual([]);
    });

    it("refuses a version number the set never published", async () => {
      const setId = await set("Friday Peak", [await localTrack("Strobe")]);
      await publish(setId);

      await expect(
        service.previewCrate(workspaceId, { setId, versionNumber: 2 }),
      ).rejects.toThrow(SetVersionNotFoundError);
    });
  });
});
