import { describe, it, expect } from "vitest";
import {
  buildCrateRecords,
  crateFileName,
  encodeCrate,
  sanitizeCrateName,
  CRATE_COLUMNS,
  CRATE_VERSION,
  MAX_CRATE_NAME_BYTES,
} from "./crate.js";
import { parseCrate } from "./library.js";
import { encodeUtf16Be, parseRecords, serializeRecords } from "./tlv.js";

/**
 * Crate encoding — ADR-0010 phase S2.
 *
 * The fixture below is built byte by byte from the documented envelope —
 * `[tag][BE u32 length][payload]`, UTF-16BE text — and *not* with the encoder
 * under test. An encoder checked only against its own decoder can agree with
 * itself about a wrong format forever; a hand-assembled fixture is an
 * independent statement of what the bytes should be.
 */

function rec(tag: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  for (let i = 0; i < 4; i += 1) out[i] = tag.charCodeAt(i);
  new DataView(out.buffer).setUint32(4, payload.length, false);
  out.set(payload, 8);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const utf16 = encodeUtf16Be;

/** A two-track crate, assembled by hand from the format description. */
const HAND_BUILT_CRATE = concat(
  rec("vrsn", utf16("1.0/Serato ScratchLive Crate")),
  ...["song", "artist", "bpm", "key", "length"].map((column) =>
    rec("ovct", concat(rec("tvcn", utf16(column)), rec("tvcw", utf16("0")))),
  ),
  rec("otrk", rec("ptrk", utf16("Users/dj/Music/Strobe.mp3"))),
  rec("otrk", rec("ptrk", utf16("Volumes/DJ/Música/Ópus — Extended.aiff"))),
);

const PATHS = ["Users/dj/Music/Strobe.mp3", "Volumes/DJ/Música/Ópus — Extended.aiff"];

describe("encodeCrate", () => {
  it("produces exactly the documented bytes", () => {
    expect(encodeCrate(PATHS)).toEqual(HAND_BUILT_CRATE);
  });

  it("round-trips through the package's own reader", () => {
    const crate = parseCrate(encodeCrate(PATHS));
    expect(crate.version).toBe(CRATE_VERSION);
    expect(crate.trackPaths).toEqual(PATHS);
    expect(crate.trailingBytes).toBe(0);
  });

  it("survives parse → serialize unchanged, byte for byte", () => {
    // The column records are not interpreted by parseCrate; this proves they
    // still decode as well-formed containers rather than as a tail of junk.
    const bytes = encodeCrate(PATHS);
    const { records, trailingBytes } = parseRecords(bytes);
    expect(trailingBytes).toBe(0);
    expect(serializeRecords(records)).toEqual(bytes);
  });

  it("keeps the order it is given", () => {
    // A crate exported from a set is a running order.
    const reversed = [...PATHS].reverse();
    expect(parseCrate(encodeCrate(reversed)).trackPaths).toEqual(reversed);
  });

  it("writes no sort record, so Serato keeps that order", () => {
    const tags = buildCrateRecords(PATHS).map((record) => record.tag);
    expect(tags).not.toContain("osrt");
    expect(tags.filter((tag) => tag === "ovct")).toHaveLength(CRATE_COLUMNS.length);
  });

  it("writes an empty crate as a header and columns only", () => {
    const crate = parseCrate(encodeCrate([]));
    expect(crate.trackPaths).toEqual([]);
    expect(crate.trailingBytes).toBe(0);
  });

  it("refuses an empty path rather than writing an entry Serato cannot place", () => {
    expect(() => encodeCrate(["Users/dj/a.mp3", ""])).toThrow();
  });

  it("matches the fixture the existing reader tests use", () => {
    // library.test.ts's crate fixture omits columns; the paths it holds must
    // still come back the same way from a crate this encoder wrote.
    const paths = ["Users/dj/Music/Strobe.mp3", "Users/dj/Music/Opus.mp3"];
    expect(parseCrate(encodeCrate(paths), "Peak Time")).toMatchObject({
      name: "Peak Time",
      trackPaths: paths,
    });
  });
});

describe("sanitizeCrateName", () => {
  it("leaves an ordinary name alone", () => {
    expect(sanitizeCrateName("Friday — Warehouse (peak)")).toBe("Friday — Warehouse (peak)");
  });

  it("replaces path separators so the file stays in Subcrates", () => {
    expect(sanitizeCrateName("A/B\\C:D")).toBe("A-B-C-D");
    expect(sanitizeCrateName("../../etc/passwd")).toBe("-..-etc-passwd");
  });

  it("removes Serato's nesting separator", () => {
    // `Parent%%Child.crate` is how Serato encodes a subcrate.
    expect(sanitizeCrateName("Peak%%Time")).toBe("Peak%Time");
    expect(sanitizeCrateName("A%%%%B")).toBe("A%B");
  });

  it("does not produce a hidden file", () => {
    expect(sanitizeCrateName("...secret")).toBe("secret");
  });

  it("collapses control characters and whitespace", () => {
    expect(sanitizeCrateName("  Late\tNight\n\nSet  ")).toBe("Late Night Set");
  });

  it("returns null when nothing usable is left", () => {
    expect(sanitizeCrateName("   ")).toBeNull();
    expect(sanitizeCrateName("...")).toBeNull();
  });

  it("caps the length in bytes without splitting a character", () => {
    const long = "é".repeat(150); // 300 bytes in UTF-8
    const clean = sanitizeCrateName(long);
    expect(clean).not.toBeNull();
    expect(new TextEncoder().encode(clean!).length).toBeLessThanOrEqual(MAX_CRATE_NAME_BYTES);
    expect(clean).toBe("é".repeat(100));
  });

  it("is idempotent, so a clean name is recognisable as clean", () => {
    for (const raw of ["A/B", "Peak%%Time", " .x ", "Normal"]) {
      const once = sanitizeCrateName(raw);
      expect(once === null ? null : sanitizeCrateName(once)).toBe(once);
    }
  });
});

describe("crateFileName", () => {
  it("is the name plus the extension, and nothing else", () => {
    expect(crateFileName("Peak Time")).toBe("Peak Time.crate");
  });
});
