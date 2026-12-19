import { describe, expect, it, vi } from "vitest";

import {
  CrateRootNotFoundError,
  ExportService,
  InvalidCrateNameError,
  NothingToExportError,
  StalePreviewError,
} from "./export.service.js";
import type { ExportRepository, ExportSet, ExportSetItem } from "./export.repository.js";
import {
  CrateNameTakenError,
  CrateTargetUnavailableError,
  type CrateTarget,
} from "./crate-target.js";
import { SetNotFoundError } from "../sets/set.service.js";
import { SetVersionNotFoundError } from "../sets/set-version.service.js";

/**
 * Crate export planning and the two-phase write.
 *
 * The repository and the filesystem are faked: what is under test is which
 * tracks go in, in what order, and that nothing is written without a current
 * preview. The real write — and its never-overwrite guarantee — is covered in
 * `@flowgraph/serato`'s writer tests and in `export.integration.test.ts`.
 */

const WS = "00000000-0000-7000-8000-000000000001";
const SET = "00000000-0000-7000-8000-0000000000aa";
const ROOT = "/Users/dj/Music/_Serato_";

const local = (n: number, over: Partial<ExportSetItem> = {}): ExportSetItem => ({
  trackId: `00000000-0000-7000-8000-00000000000${n}`,
  title: `Track ${n}`,
  artist: "Artist",
  sourceProvider: null,
  localFile: { seratoPath: `Users/dj/Music/${n}.mp3`, canonicalPath: `/Users/dj/Music/${n}.mp3` },
  ...over,
});

function setup(
  items: ExportSetItem[],
  opts: {
    taken?: string[];
    absent?: string[];
    roots?: string[];
    subcrates?: boolean;
    /** Published versions by number, as the repository would read them. */
    versions?: Record<number, ExportSetItem[]>;
  } = {},
) {
  let set: ExportSet | null = { id: SET, name: "Friday Peak", items };
  const repository = {
    findSetForExport: vi.fn(async (workspaceId: string, setId: string) =>
      workspaceId === WS && setId === SET ? set : null,
    ),
    findVersionForExport: vi.fn(async (workspaceId: string, setId: string, number: number) => {
      const versionItems = opts.versions?.[number];
      return workspaceId === WS && setId === SET && versionItems
        ? { id: SET, name: "Friday Peak", items: versionItems }
        : null;
    }),
  } as unknown as ExportRepository;

  const written: Array<{ root: string; name: string; paths: readonly string[] }> = [];
  const taken = new Set((opts.taken ?? []).map((name) => name.toLowerCase()));

  const target: CrateTarget = {
    writableRoots: () => opts.roots ?? [ROOT],
    crateNameTaken: (_root, name) => (opts.subcrates === false ? null : taken.has(name.toLowerCase())),
    fileExists: (path) => !(opts.absent ?? []).includes(path),
    write: vi.fn((root: string, name: string, paths: readonly string[]) => {
      written.push({ root, name, paths });
      taken.add(name.toLowerCase());
      return { fileName: `${name}.crate`, bytesWritten: 100, trackCount: paths.length };
    }),
  };

  const service = new ExportService(repository, target, () => new Date("2026-12-19T12:00:00Z"));
  return {
    service,
    target,
    written,
    replaceSet: (next: ExportSet | null) => {
      set = next;
    },
  };
}

describe("previewCrate", () => {
  it("lists every item in running order with the path the crate will hold", async () => {
    const { service } = setup([local(1), local(2), local(3)]);
    const preview = await service.previewCrate(WS, { setId: SET });

    expect(preview.entries.map((e) => [e.position, e.status, e.seratoPath])).toEqual([
      [1, "included", "Users/dj/Music/1.mp3"],
      [2, "included", "Users/dj/Music/2.mp3"],
      [3, "included", "Users/dj/Music/3.mp3"],
    ]);
    expect(preview).toMatchObject({
      root: ROOT,
      crateName: "Friday Peak",
      fileName: "Friday Peak.crate",
      versionNumber: null,
      nameTaken: false,
      nameAdjusted: false,
      includedCount: 3,
      skippedCount: 0,
    });
  });

  it("writes nothing", async () => {
    const { service, target } = setup([local(1)]);
    await service.previewCrate(WS, { setId: SET });
    expect(target.write).not.toHaveBeenCalled();
  });

  it("keeps a missing file in the crate but says so", async () => {
    // Leaving it out would silently shorten the set; Serato shows it as
    // missing until the drive is back.
    const { service } = setup([local(1), local(2)], { absent: ["/Users/dj/Music/2.mp3"] });
    const preview = await service.previewCrate(WS, { setId: SET });

    expect(preview.entries[1]?.status).toBe("missing");
    expect(preview.includedCount).toBe(2);
    expect(preview.missingCount).toBe(1);
  });

  it("leaves out streaming and file-less tracks, with the reason", async () => {
    const { service } = setup([
      local(1),
      local(2, { localFile: null, sourceProvider: "spotify" }),
      local(3, { localFile: null }),
    ]);
    const preview = await service.previewCrate(WS, { setId: SET });

    expect(preview.entries.map((e) => e.status)).toEqual(["included", "streaming", "no-file"]);
    expect(preview.entries[1]?.seratoPath).toBeNull();
    expect(preview.includedCount).toBe(1);
    expect(preview.skippedCount).toBe(2);
  });

  it("lists a repeated track once, at its first position", async () => {
    const { service } = setup([local(1), local(2), local(1)]);
    const preview = await service.previewCrate(WS, { setId: SET });

    expect(preview.entries.map((e) => e.status)).toEqual(["included", "included", "repeat"]);
    expect(preview.includedCount).toBe(2);
  });

  it("cleans the name and says it did", async () => {
    const { service } = setup([local(1)]);
    const preview = await service.previewCrate(WS, { setId: SET, name: "Peak%%Time / B2B" });

    expect(preview.crateName).toBe("Peak%Time - B2B");
    expect(preview.nameAdjusted).toBe(true);
  });

  it("reports a taken name, ignoring case", async () => {
    const { service } = setup([local(1)], { taken: ["friday peak"] });
    expect((await service.previewCrate(WS, { setId: SET })).nameTaken).toBe(true);
  });

  it("refuses a name with nothing usable in it", async () => {
    const { service } = setup([local(1)]);
    await expect(service.previewCrate(WS, { setId: SET, name: "..." })).rejects.toThrow(
      InvalidCrateNameError,
    );
  });

  it("does not find another workspace's set", async () => {
    const { service } = setup([local(1)]);
    await expect(
      service.previewCrate("00000000-0000-7000-8000-0000000000ff", { setId: SET }),
    ).rejects.toThrow(SetNotFoundError);
  });

  it("only writes into a library the machine already knows", async () => {
    // §12.2: restricted to registered roots, never a path from a request.
    const { service } = setup([local(1)]);
    await expect(service.previewCrate(WS, { setId: SET, root: "/tmp/elsewhere" })).rejects.toThrow(
      CrateRootNotFoundError,
    );
  });

  it("fails clearly when no library is known at all", async () => {
    const { service } = setup([local(1)], { roots: [] });
    await expect(service.previewCrate(WS, { setId: SET })).rejects.toThrow(CrateRootNotFoundError);
  });

  it("fails clearly when the library has no Subcrates folder", async () => {
    const { service } = setup([local(1)], { subcrates: false });
    await expect(service.previewCrate(WS, { setId: SET })).rejects.toThrow(
      CrateTargetUnavailableError,
    );
  });

  it("gives the same token for the same plan", async () => {
    const { service } = setup([local(1), local(2)]);
    const a = await service.previewCrate(WS, { setId: SET });
    const b = await service.previewCrate(WS, { setId: SET });
    expect(a.previewToken).toBe(b.previewToken);
  });
});

describe("exportCrate", () => {
  it("writes exactly the previewed paths, in order, under the previewed name", async () => {
    const { service, written } = setup([local(2), local(1), local(3, { localFile: null })]);
    const preview = await service.previewCrate(WS, { setId: SET });

    const result = await service.exportCrate(WS, {
      setId: SET,
      name: preview.crateName,
      previewToken: preview.previewToken,
    });

    expect(written).toEqual([
      { root: ROOT, name: "Friday Peak", paths: ["Users/dj/Music/2.mp3", "Users/dj/Music/1.mp3"] },
    ]);
    expect(result).toEqual({
      versionNumber: null,
      root: ROOT,
      crateName: "Friday Peak",
      fileName: "Friday Peak.crate",
      trackCount: 2,
      bytesWritten: 100,
      verified: true,
      writtenAt: "2026-12-19T12:00:00.000Z",
    });
  });

  it("refuses without a current preview", async () => {
    const { service, target } = setup([local(1)]);
    await expect(
      service.exportCrate(WS, { setId: SET, name: "Friday Peak", previewToken: "nope" }),
    ).rejects.toThrow(StalePreviewError);
    expect(target.write).not.toHaveBeenCalled();
  });

  it("refuses when the set changed after the preview", async () => {
    const { service, target, replaceSet } = setup([local(1), local(2)]);
    const preview = await service.previewCrate(WS, { setId: SET });

    replaceSet({ id: SET, name: "Friday Peak", items: [local(2), local(1)] });

    await expect(
      service.exportCrate(WS, {
        setId: SET,
        name: preview.crateName,
        previewToken: preview.previewToken,
      }),
    ).rejects.toThrow(StalePreviewError);
    expect(target.write).not.toHaveBeenCalled();
  });

  it("refuses a different name than the one previewed", async () => {
    const { service } = setup([local(1)]);
    const preview = await service.previewCrate(WS, { setId: SET });
    await expect(
      service.exportCrate(WS, { setId: SET, name: "Other", previewToken: preview.previewToken }),
    ).rejects.toThrow(StalePreviewError);
  });

  it("is not thrown off by a drive mounting between preview and export", async () => {
    // Presence changes a label in the preview, not a byte of the crate.
    const absent: string[] = ["/Users/dj/Music/1.mp3"];
    const { service, target } = setup([local(1)], { absent });
    const preview = await service.previewCrate(WS, { setId: SET });
    absent.length = 0;

    await service.exportCrate(WS, {
      setId: SET,
      name: preview.crateName,
      previewToken: preview.previewToken,
    });
    expect(target.write).toHaveBeenCalledOnce();
  });

  it("never overwrites: a second export under the same name is refused", async () => {
    const { service, target } = setup([local(1)]);
    const preview = await service.previewCrate(WS, { setId: SET });
    const request = { setId: SET, name: preview.crateName, previewToken: preview.previewToken };

    await service.exportCrate(WS, request);
    await expect(service.exportCrate(WS, request)).rejects.toThrow(CrateNameTakenError);
    expect(target.write).toHaveBeenCalledOnce();
  });

  it("refuses a set with nothing exportable", async () => {
    const { service, target } = setup([local(1, { localFile: null, sourceProvider: "spotify" })]);
    const preview = await service.previewCrate(WS, { setId: SET });

    await expect(
      service.exportCrate(WS, {
        setId: SET,
        name: preview.crateName,
        previewToken: preview.previewToken,
      }),
    ).rejects.toThrow(NothingToExportError);
    expect(target.write).not.toHaveBeenCalled();
  });
});

describe("exporting a published version", () => {
  it("previews the version's frozen order under a name that carries its number", async () => {
    // The live set has moved on since v2 was published; the version has not.
    const { service } = setup([local(3), local(1)], { versions: { 2: [local(1), local(2)] } });
    const preview = await service.previewCrate(WS, { setId: SET, versionNumber: 2 });

    expect(preview.entries.map((e) => [e.position, e.trackId, e.status])).toEqual([
      [1, local(1).trackId, "included"],
      [2, local(2).trackId, "included"],
    ]);
    expect(preview).toMatchObject({
      versionNumber: 2,
      crateName: "Friday Peak v2",
      fileName: "Friday Peak v2.crate",
      includedCount: 2,
    });
  });

  it("writes the version, not the live set", async () => {
    const { service, written } = setup([local(3)], { versions: { 1: [local(2), local(1)] } });
    const preview = await service.previewCrate(WS, { setId: SET, versionNumber: 1 });

    const result = await service.exportCrate(WS, {
      setId: SET,
      versionNumber: 1,
      name: preview.crateName,
      previewToken: preview.previewToken,
    });

    expect(written).toEqual([
      {
        root: ROOT,
        name: "Friday Peak v1",
        paths: ["Users/dj/Music/2.mp3", "Users/dj/Music/1.mp3"],
      },
    ]);
    expect(result).toMatchObject({ versionNumber: 1, crateName: "Friday Peak v1", trackCount: 2 });
  });

  it("is not stale when only the live set changed", async () => {
    // A version cannot change, so editing the live set between preview and
    // export must not refuse a version's write.
    const { service, target, replaceSet } = setup([local(1)], { versions: { 1: [local(1)] } });
    const preview = await service.previewCrate(WS, { setId: SET, versionNumber: 1 });
    replaceSet({ id: SET, name: "Friday Peak", items: [local(2), local(3)] });

    await service.exportCrate(WS, {
      setId: SET,
      versionNumber: 1,
      name: preview.crateName,
      previewToken: preview.previewToken,
    });
    expect(target.write).toHaveBeenCalledOnce();
  });

  it("will not let a live preview authorise writing a version, or the reverse", async () => {
    // Same tracks, same name: only the token's record of the source differs.
    const { service, target } = setup([local(1)], { versions: { 1: [local(1)] } });
    const live = await service.previewCrate(WS, { setId: SET, name: "Peak" });
    const version = await service.previewCrate(WS, { setId: SET, versionNumber: 1, name: "Peak" });
    expect(live.previewToken).not.toBe(version.previewToken);

    await expect(
      service.exportCrate(WS, {
        setId: SET,
        versionNumber: 1,
        name: "Peak",
        previewToken: live.previewToken,
      }),
    ).rejects.toThrow(StalePreviewError);
    await expect(
      service.exportCrate(WS, { setId: SET, name: "Peak", previewToken: version.previewToken }),
    ).rejects.toThrow(StalePreviewError);
    expect(target.write).not.toHaveBeenCalled();
  });

  it("refuses a version that does not exist, or is another workspace's", async () => {
    const { service } = setup([local(1)], { versions: { 1: [local(1)] } });
    await expect(service.previewCrate(WS, { setId: SET, versionNumber: 2 })).rejects.toThrow(
      SetVersionNotFoundError,
    );
    await expect(
      service.previewCrate("00000000-0000-7000-8000-0000000000ff", { setId: SET, versionNumber: 1 }),
    ).rejects.toThrow(SetVersionNotFoundError);
  });

  it("keeps a requested name as given", async () => {
    const { service } = setup([local(1)], { versions: { 3: [local(1)] } });
    const preview = await service.previewCrate(WS, {
      setId: SET,
      versionNumber: 3,
      name: "Booth Saturday",
    });
    expect(preview.crateName).toBe("Booth Saturday");
    expect(preview.nameAdjusted).toBe(false);
  });
});
