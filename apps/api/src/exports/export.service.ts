import { createHash } from "node:crypto";
import type {
  CrateExportEntry,
  CrateExportPreview,
  CrateExportPreviewRequest,
  CrateExportRequest,
  CrateExportResult,
} from "@flowgraph/contracts";
import { crateFileName, sanitizeCrateName } from "@flowgraph/serato";

import type { ExportRepository, ExportSetItem } from "./export.repository.js";
import {
  CrateNameTakenError,
  CrateTargetUnavailableError,
  type CrateTarget,
} from "./crate-target.js";
import { SetNotFoundError } from "../sets/set.service.js";
import { SetVersionNotFoundError } from "../sets/set-version.service.js";

/**
 * Serato crate export — plan §12.3 S2, ADR-0010.
 *
 * Writes a set — the live one, or a published version of it — out as a
 * **new** `.crate` file and nothing else: never an existing crate, never
 * `database V2`, never an audio file. The constraint is enforced below this
 * layer, in `@flowgraph/serato/crate-writer`; this layer decides *what* goes in
 * the crate and makes the write two-phase.
 *
 * Preview and export share one planning function, so they cannot disagree
 * about the crate. The preview hashes the plan into a token; the export
 * recomputes the plan and refuses to write unless it hashes the same — the
 * "current preview" §26 asks for, without storing anything between the calls.
 *
 * Plain class, plain interfaces, no framework types — ADR-0002 rule 3.
 */

export class CrateRootNotFoundError extends Error {
  constructor() {
    // No path in the message (§12.2) — the caller already knows what it sent.
    super("No Serato library this machine knows about matches that location");
    this.name = "CrateRootNotFoundError";
  }
}

export class InvalidCrateNameError extends Error {
  constructor() {
    super("That name has nothing left that can be used as a crate filename");
    this.name = "InvalidCrateNameError";
  }
}

export class NothingToExportError extends Error {
  constructor() {
    super(
      "None of this set's tracks has a local file, so there is nothing to put in a crate. " +
        "Streaming tracks are not exported.",
    );
    this.name = "NothingToExportError";
  }
}

export class StalePreviewError extends Error {
  constructor() {
    super(
      "The set, its files, or the crate name changed since the preview. Review the export again.",
    );
    this.name = "StalePreviewError";
  }
}

interface CratePlan {
  readonly setId: string;
  readonly versionNumber: number | null;
  readonly root: string;
  readonly crateName: string;
  readonly fileName: string;
  readonly nameAdjusted: boolean;
  readonly entries: CrateExportEntry[];
  /** Exactly what the crate will contain, in order. */
  readonly trackPaths: string[];
  readonly previewToken: string;
}

export class ExportService {
  constructor(
    private readonly repository: ExportRepository,
    private readonly target: CrateTarget,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Phase one. Writes nothing. */
  async previewCrate(
    workspaceId: string,
    input: CrateExportPreviewRequest,
  ): Promise<CrateExportPreview> {
    const plan = await this.plan(workspaceId, input);
    const nameTaken = this.nameTaken(plan);

    const count = (status: CrateExportEntry["status"]) =>
      plan.entries.filter((entry) => entry.status === status).length;

    return {
      setId: plan.setId,
      versionNumber: plan.versionNumber,
      root: plan.root,
      crateName: plan.crateName,
      fileName: plan.fileName,
      nameAdjusted: plan.nameAdjusted,
      nameTaken,
      entries: plan.entries,
      includedCount: plan.trackPaths.length,
      missingCount: count("missing"),
      skippedCount: plan.entries.length - plan.trackPaths.length,
      previewToken: plan.previewToken,
    };
  }

  /** Phase two. Writes a new crate, or refuses with a reason. */
  async exportCrate(
    workspaceId: string,
    input: CrateExportRequest,
  ): Promise<CrateExportResult> {
    const plan = await this.plan(workspaceId, input);

    if (plan.previewToken !== input.previewToken) throw new StalePreviewError();
    if (plan.trackPaths.length === 0) throw new NothingToExportError();
    // Checked here for a clear message; the writer checks again atomically.
    if (this.nameTaken(plan)) throw new CrateNameTakenError(plan.crateName);

    const written = this.target.write(plan.root, plan.crateName, plan.trackPaths);

    return {
      versionNumber: plan.versionNumber,
      root: plan.root,
      crateName: plan.crateName,
      fileName: written.fileName,
      trackCount: written.trackCount,
      bytesWritten: written.bytesWritten,
      verified: true,
      writtenAt: this.now().toISOString(),
    };
  }

  private nameTaken(plan: CratePlan): boolean {
    const taken = this.target.crateNameTaken(plan.root, plan.crateName);
    if (taken === null) {
      throw new CrateTargetUnavailableError(
        "This Serato library has no Subcrates folder. Open Serato once so it creates one.",
      );
    }
    return taken;
  }

  private resolveRoot(requested: string | undefined): string {
    const roots = this.target.writableRoots();
    const root = requested === undefined ? roots[0] : roots.find((known) => known === requested);
    if (root === undefined) throw new CrateRootNotFoundError();
    return root;
  }

  private async plan(
    workspaceId: string,
    input: CrateExportPreviewRequest,
  ): Promise<CratePlan> {
    const versionNumber = input.versionNumber ?? null;
    const set =
      versionNumber === null
        ? await this.repository.findSetForExport(workspaceId, input.setId)
        : await this.repository.findVersionForExport(workspaceId, input.setId, versionNumber);
    if (!set) {
      // One answer for "no such set" and "no such version", as the versions
      // API gives: telling them apart would say whether another workspace's
      // set id exists.
      throw versionNumber === null
        ? new SetNotFoundError(input.setId)
        : new SetVersionNotFoundError(versionNumber);
    }

    const root = this.resolveRoot(input.root);

    // A version's crate carries its number, so it sits beside the live set's
    // crate in Serato rather than colliding with it, and says which plan it is.
    const raw = input.name ?? (versionNumber === null ? set.name : `${set.name} v${versionNumber}`);
    const crateName = sanitizeCrateName(raw);
    if (crateName === null) throw new InvalidCrateNameError();

    const { entries, trackPaths } = this.planEntries(set.items);
    const fileName = crateFileName(crateName);

    return {
      setId: set.id,
      versionNumber,
      root,
      crateName,
      fileName,
      nameAdjusted: crateName !== raw.trim(),
      entries,
      trackPaths,
      previewToken: previewToken(versionNumber, root, fileName, trackPaths),
    };
  }

  private planEntries(items: readonly ExportSetItem[]): {
    entries: CrateExportEntry[];
    trackPaths: string[];
  } {
    const trackPaths: string[] = [];
    const seen = new Set<string>();

    const entries = items.map((item, index): CrateExportEntry => {
      const base = {
        position: index + 1,
        trackId: item.trackId,
        title: item.title,
        artist: item.artist,
      };

      const file = item.localFile;
      if (file === null) {
        return {
          ...base,
          status: item.sourceProvider !== null ? "streaming" : "no-file",
          seratoPath: null,
        };
      }

      // A set may play a track twice (§10.4); a crate lists it once, at its
      // first position, which is where the DJ will reach for it.
      if (seen.has(file.seratoPath)) return { ...base, status: "repeat", seratoPath: null };
      seen.add(file.seratoPath);
      trackPaths.push(file.seratoPath);

      // Checked now rather than trusted from the import: drives come and go,
      // and the preview should describe the machine as it is.
      return {
        ...base,
        status: this.target.fileExists(file.canonicalPath) ? "included" : "missing",
        seratoPath: file.seratoPath,
      };
    });

    return { entries, trackPaths };
  }
}

/**
 * A digest of everything the write would put on disk, where, and which plan it
 * came from. The version is in it so a preview of the live set cannot
 * authorise writing a version (or the reverse), even when the two happen to
 * hold the same tracks today: the write must be the one that was shown.
 *
 * Deliberately excludes whether files are present right now: a drive mounting
 * between preview and export changes a status label, not a single byte of the
 * crate, and refusing over it would be noise.
 */
function previewToken(
  versionNumber: number | null,
  root: string,
  fileName: string,
  trackPaths: readonly string[],
): string {
  return createHash("sha256")
    .update(JSON.stringify({ v: 2, versionNumber, root, fileName, trackPaths }))
    .digest("hex");
}
