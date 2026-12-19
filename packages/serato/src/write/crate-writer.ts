import {
  constants,
  copyFileSync,
  linkSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { crateFileName, encodeCrate, sanitizeCrateName, CRATE_VERSION } from "../crate.js";
import { parseCrate } from "../library.js";

/**
 * The only code in this package that writes — ADR-0010 phase S2.
 *
 * It does exactly one thing: create a **new** `.crate` file in a `Subcrates/`
 * directory. Everything else the rest of the package promises still holds:
 *
 *  - It never modifies an existing file. Creation is exclusive at the
 *    filesystem level (`link`, or `copyFile` with `COPYFILE_EXCL`), so a crate
 *    that appears between the check and the write is refused, not replaced.
 *  - It never writes outside the `Subcrates/` directory it is given, and
 *    never writes anything but a `.crate` file and its own staging file.
 *  - It never touches `database V2` or an audio file. Cue writing stays
 *    deferred indefinitely.
 *
 * Deliberately **not** exported from the package entry point. Importing
 * `@flowgraph/serato` cannot write; a caller has to ask for
 * `@flowgraph/serato/crate-writer` by name. `read-only.test.ts` asserts that
 * boundary and the exact set of fs calls this module may import.
 *
 * Sequence, after plan §12.1's "explicit staging" and §26's read-back:
 *
 *  1. Encode the crate and write it to a staging file beside the target,
 *     with a name Serato ignores (it lists `*.crate` only).
 *  2. Read the staging file back and parse it with this package's own reader.
 *     It must decode to exactly the paths that were asked for.
 *  3. Hard-link it to the final name — atomic, and fails if the name exists.
 *     Volumes without hard links (exFAT, common on DJ drives) fall back to an
 *     exclusive copy.
 *  4. Remove the staging file, read the final file back, and verify again.
 *
 * Any failure removes only what this call created.
 */

export class CrateExistsError extends Error {
  constructor(readonly fileName: string) {
    super(`A crate named "${fileName.replace(/\.crate$/, "")}" already exists`);
    this.name = "CrateExistsError";
  }
}

export class InvalidCrateTargetError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "InvalidCrateTargetError";
  }
}

export class CrateVerificationError extends Error {
  constructor(reason: string) {
    super(`The crate did not read back as written: ${reason}`);
    this.name = "CrateVerificationError";
  }
}

export interface CrateWriteResult {
  /** Absolute path of the crate that now exists. */
  readonly path: string;
  readonly fileName: string;
  readonly bytesWritten: number;
  /** What the reader parsed back out of the final file. */
  readonly readBack: { readonly version: string | undefined; readonly trackPaths: readonly string[] };
}

/** True when a crate of this name is already in the directory, ignoring case. */
export function crateExists(subcratesDir: string, name: string): boolean {
  // Case-insensitive because APFS is by default: `My Set.crate` and
  // `my set.crate` are the same file there, and two crates Serato shows as
  // near-duplicates are a mistake on a case-sensitive volume anyway.
  const wanted = crateFileName(name).toLowerCase();
  return readdirSync(subcratesDir).some((entry) => entry.toLowerCase() === wanted);
}

/**
 * Checks that bytes on disk are the crate that was meant.
 *
 * Byte equality first, then a parse: equal bytes prove the write, and the
 * parse proves that what was written means what was intended — a crate the
 * reader cannot get the same paths back out of is not a crate to hand Serato.
 */
export function verifyCrateBytes(
  expected: Uint8Array,
  actual: Uint8Array,
  trackPaths: readonly string[],
): { version: string | undefined; trackPaths: readonly string[] } {
  if (actual.length !== expected.length || actual.some((byte, i) => byte !== expected[i])) {
    throw new CrateVerificationError("the bytes on disk differ from the bytes written");
  }

  const parsed = parseCrate(actual);
  if (parsed.trailingBytes !== 0) {
    throw new CrateVerificationError(`${parsed.trailingBytes} bytes could not be parsed`);
  }
  if (parsed.version !== CRATE_VERSION) {
    throw new CrateVerificationError("the version header is wrong");
  }
  if (
    parsed.trackPaths.length !== trackPaths.length ||
    parsed.trackPaths.some((path, i) => path !== trackPaths[i])
  ) {
    throw new CrateVerificationError("the track list differs from the one requested");
  }

  return { version: parsed.version, trackPaths: parsed.trackPaths };
}

function assertSubcratesDir(subcratesDir: string): void {
  // The name check is what keeps this from being a general "write a file
  // here" call: whatever the caller resolved, it has to be a Subcrates folder.
  if (basename(subcratesDir) !== "Subcrates") {
    throw new InvalidCrateTargetError("Crates can only be written to a Serato Subcrates folder");
  }
  let isDirectory = false;
  try {
    isDirectory = statSync(subcratesDir).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) {
    // Not created on the user's behalf: a missing Subcrates folder usually
    // means this is not the library Serato is using.
    throw new InvalidCrateTargetError(
      "This Serato library has no Subcrates folder. Open Serato once so it creates one.",
    );
  }
}

function readBytes(path: string): Uint8Array {
  const buffer = readFileSync(path);
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

function removeQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Already gone, or never created. Either way there is nothing of ours left.
  }
}

function isCode(error: unknown, ...codes: string[]): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    codes.includes(String((error as { code: unknown }).code))
  );
}

/**
 * Places the staged file at the final name without ever replacing one.
 *
 * Returns false when the name was taken in the meantime.
 */
function publishExclusive(staged: string, target: string): boolean {
  try {
    linkSync(staged, target);
    return true;
  } catch (error) {
    if (isCode(error, "EEXIST")) return false;
    // exFAT and some network volumes have no hard links. COPYFILE_EXCL keeps
    // the same no-clobber guarantee; the read-back below covers the copy.
    if (!isCode(error, "EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "EMLINK")) throw error;
  }

  try {
    copyFileSync(staged, target, constants.COPYFILE_EXCL);
    return true;
  } catch (error) {
    if (isCode(error, "EEXIST")) return false;
    throw error;
  }
}

/**
 * Writes a new crate. Never overwrites.
 *
 * `name` must already be a clean crate name — `sanitizeCrateName(name) ===
 * name`. Cleaning it here would write a file under a name the caller never
 * showed the user, which is the opposite of a previewed write.
 */
export function writeNewCrate(
  subcratesDir: string,
  name: string,
  trackPaths: readonly string[],
): CrateWriteResult {
  if (sanitizeCrateName(name) !== name) {
    throw new InvalidCrateTargetError("That crate name cannot be used as a filename as written");
  }
  if (trackPaths.length === 0) {
    throw new InvalidCrateTargetError("A crate needs at least one track");
  }
  assertSubcratesDir(subcratesDir);

  const fileName = crateFileName(name);
  const target = join(subcratesDir, fileName);
  if (dirname(target) !== subcratesDir) {
    throw new InvalidCrateTargetError("The crate would land outside the Subcrates folder");
  }
  if (crateExists(subcratesDir, name)) throw new CrateExistsError(fileName);

  const bytes = encodeCrate(trackPaths);
  // Not `*.crate`, so Serato never lists a half-verified file; dot-prefixed so
  // Finder does not show it either.
  const staged = join(subcratesDir, `.flowgraph-${randomUUID()}.staged`);

  writeFileSync(staged, bytes, { flag: "wx" });
  try {
    verifyCrateBytes(bytes, readBytes(staged), trackPaths);
    if (!publishExclusive(staged, target)) throw new CrateExistsError(fileName);
  } finally {
    removeQuietly(staged);
  }

  // The final name is ours from here: it did not exist a moment ago and the
  // exclusive create would have failed otherwise. If it does not read back,
  // it is removed rather than left for Serato to load.
  let readBack: CrateWriteResult["readBack"];
  try {
    readBack = verifyCrateBytes(bytes, readBytes(target), trackPaths);
  } catch (error) {
    removeQuietly(target);
    throw error;
  }

  return { path: target, fileName, bytesWritten: bytes.length, readBack };
}
