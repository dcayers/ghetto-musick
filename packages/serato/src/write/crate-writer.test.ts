import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CrateExistsError,
  CrateVerificationError,
  InvalidCrateTargetError,
  crateExists,
  verifyCrateBytes,
  writeNewCrate,
} from "./crate-writer.js";
import { encodeCrate } from "../crate.js";
import { readCrate } from "../read.js";

/**
 * The crate writer — ADR-0010 phase S2.
 *
 * Every test runs against a throwaway `_Serato_` in the OS temp directory.
 * The properties that matter are the ones a DJ would lose a gig over: an
 * existing crate is never touched, nothing is left half-written, and what
 * lands on disk reads back as exactly what was asked for.
 */

let root: string;
let subcrates: string;

const PATHS = ["Users/dj/Music/Strobe.mp3", "Users/dj/Music/Opus.mp3"];

const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "flowgraph-crate-"));
  subcrates = join(root, "_Serato_", "Subcrates");
  mkdirSync(subcrates, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("writeNewCrate", () => {
  it("writes a crate this package's reader parses back identically", () => {
    const result = writeNewCrate(subcrates, "Friday Peak", PATHS);

    expect(result.fileName).toBe("Friday Peak.crate");
    expect(result.path).toBe(join(subcrates, "Friday Peak.crate"));

    const crate = readCrate(result.path);
    expect(crate.name).toBe("Friday Peak");
    expect(crate.trackPaths).toEqual(PATHS);
    expect(crate.trailingBytes).toBe(0);
    expect(result.readBack.trackPaths).toEqual(PATHS);
    expect(readFileSync(result.path)).toEqual(Buffer.from(encodeCrate(PATHS)));
  });

  it("leaves no staging file behind", () => {
    writeNewCrate(subcrates, "Clean", PATHS);
    expect(readdirSync(subcrates)).toEqual(["Clean.crate"]);
  });

  it("refuses to overwrite an existing crate and leaves it byte-for-byte intact", () => {
    const existing = join(subcrates, "Friday Peak.crate");
    writeFileSync(existing, encodeCrate(["Users/dj/Music/Original.mp3"]));
    const before = sha(existing);
    const mtime = statSync(existing).mtimeMs;

    expect(() => writeNewCrate(subcrates, "Friday Peak", PATHS)).toThrow(CrateExistsError);

    expect(sha(existing)).toBe(before);
    expect(statSync(existing).mtimeMs).toBe(mtime);
    expect(readdirSync(subcrates)).toEqual(["Friday Peak.crate"]);
  });

  it("treats a name differing only in case as taken", () => {
    // APFS is case-insensitive by default; this must not depend on the volume.
    writeFileSync(join(subcrates, "friday peak.crate"), encodeCrate(PATHS));
    expect(() => writeNewCrate(subcrates, "Friday Peak", PATHS)).toThrow(CrateExistsError);
  });

  it("leaves other crates alone", () => {
    const other = join(subcrates, "Warmup.crate");
    writeFileSync(other, encodeCrate(["Users/dj/Music/Warm.mp3"]));
    const before = sha(other);

    writeNewCrate(subcrates, "Peak", PATHS);

    expect(sha(other)).toBe(before);
  });

  it("refuses a name it would have to change", () => {
    // Cleaning silently would write under a name nobody previewed.
    for (const name of ["a/b", "Peak%%Time", ".hidden", "  padded "]) {
      expect(() => writeNewCrate(subcrates, name, PATHS)).toThrow(InvalidCrateTargetError);
    }
    expect(readdirSync(subcrates)).toEqual([]);
  });

  it("only writes into a folder named Subcrates", () => {
    const elsewhere = join(root, "_Serato_");
    expect(() => writeNewCrate(elsewhere, "Peak", PATHS)).toThrow(InvalidCrateTargetError);
    expect(readdirSync(elsewhere)).toEqual(["Subcrates"]);
  });

  it("does not create a missing Subcrates folder", () => {
    const missing = join(root, "Other", "Subcrates");
    expect(() => writeNewCrate(missing, "Peak", PATHS)).toThrow(/no Subcrates folder/);
  });

  it("refuses an empty crate", () => {
    expect(() => writeNewCrate(subcrates, "Empty", [])).toThrow(InvalidCrateTargetError);
  });
});

describe("crateExists", () => {
  it("matches the .crate file, ignoring case", () => {
    writeFileSync(join(subcrates, "Peak.crate"), encodeCrate(PATHS));
    expect(crateExists(subcrates, "peak")).toBe(true);
    expect(crateExists(subcrates, "Peak Time")).toBe(false);
  });
});

describe("verifyCrateBytes", () => {
  const bytes = encodeCrate(PATHS);

  it("accepts the bytes that were written", () => {
    expect(verifyCrateBytes(bytes, bytes.slice(), PATHS).trackPaths).toEqual(PATHS);
  });

  it("rejects a truncated file", () => {
    expect(() => verifyCrateBytes(bytes, bytes.slice(0, -3), PATHS)).toThrow(
      CrateVerificationError,
    );
  });

  it("rejects a flipped byte", () => {
    const corrupt = bytes.slice();
    corrupt[corrupt.length - 1] = (corrupt[corrupt.length - 1] ?? 0) ^ 0xff;
    expect(() => verifyCrateBytes(bytes, corrupt, PATHS)).toThrow(CrateVerificationError);
  });

  it("rejects bytes that parse to a different track list", () => {
    expect(() => verifyCrateBytes(bytes, bytes, [...PATHS].reverse())).toThrow(
      CrateVerificationError,
    );
  });
});
