import { join } from "node:path";
import {
  CrateExistsError,
  CrateVerificationError,
  InvalidCrateTargetError,
  crateExists,
  writeNewCrate,
} from "@flowgraph/serato/crate-writer";
import { statFile, type SeratoSource } from "../imports/serato-source.js";

/**
 * Where an exported crate is written.
 *
 * The write-side twin of `SeratoSource`, and the same seam: today the API runs
 * on the DJ's own machine (decision 18) and writes `Subcrates/` directly; with
 * a desktop bridge (ADR-0006) this becomes a signed command the bridge runs,
 * and the export service does not change.
 *
 * Everything that touches the disk goes through `@flowgraph/serato/crate-writer`,
 * which can only create new `.crate` files. This class adds root selection and
 * error translation, and nothing that writes.
 */
export interface CrateWrite {
  readonly fileName: string;
  readonly bytesWritten: number;
  /** Tracks the reader found in the file after it was written. */
  readonly trackCount: number;
}

export interface CrateTarget {
  /**
   * Libraries a crate may be written into.
   *
   * Only ones this machine already knows about (§12.2: "restricted to
   * registered roots") — never an arbitrary path from a request body.
   */
  writableRoots(): readonly string[];
  /** Null when the library has no `Subcrates` folder to write into. */
  crateNameTaken(root: string, crateName: string): boolean | null;
  /** Whether an audio file is present at this absolute path right now. */
  fileExists(absolutePath: string): boolean;
  write(root: string, crateName: string, trackPaths: readonly string[]): CrateWrite;
}

/** The crate exists. Never overwritten — the user renames instead. */
export class CrateNameTakenError extends Error {
  constructor(readonly crateName: string) {
    super(`A crate named "${crateName}" already exists in this Serato library. Choose another name.`);
    this.name = "CrateNameTakenError";
  }
}

/** The library cannot take a crate as it stands, e.g. no `Subcrates` folder. */
export class CrateTargetUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CrateTargetUnavailableError";
  }
}

/**
 * The write failed or did not verify. Nothing was left behind.
 *
 * The message is safe to show and to store: no absolute paths (§12.2), only
 * what went wrong.
 */
export class CrateWriteFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CrateWriteFailedError";
  }
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

export class LocalCrateTarget implements CrateTarget {
  constructor(private readonly serato: SeratoSource) {}

  writableRoots(): readonly string[] {
    return this.serato
      .discoverRoots()
      .filter((root) => root.readable)
      .map((root) => root.root);
  }

  crateNameTaken(root: string, crateName: string): boolean | null {
    try {
      return crateExists(join(root, "Subcrates"), crateName);
    } catch {
      return null;
    }
  }

  fileExists(absolutePath: string): boolean {
    return statFile(absolutePath) !== null;
  }

  write(root: string, crateName: string, trackPaths: readonly string[]): CrateWrite {
    try {
      const result = writeNewCrate(join(root, "Subcrates"), crateName, trackPaths);
      return {
        fileName: result.fileName,
        bytesWritten: result.bytesWritten,
        trackCount: result.readBack.trackPaths.length,
      };
    } catch (error) {
      if (error instanceof CrateExistsError) throw new CrateNameTakenError(crateName);
      if (error instanceof InvalidCrateTargetError) {
        throw new CrateTargetUnavailableError(error.message);
      }
      if (error instanceof CrateVerificationError) throw new CrateWriteFailedError(error.message);
      // A raw fs error names the absolute path; say what happened instead.
      const code = errorCode(error);
      throw new CrateWriteFailedError(
        code === "EACCES" || code === "EPERM"
          ? "FlowGraph is not allowed to write to this Serato library's Subcrates folder."
          : code === "ENOSPC"
            ? "The drive holding this Serato library is full."
            : code === "EROFS"
              ? "The drive holding this Serato library is read-only."
              : `The crate could not be written${code ? ` (${code})` : ""}.`,
      );
    }
  }
}
