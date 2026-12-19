import { serializeRecords, type SeratoRecord } from "./tlv.js";

/**
 * Crate encoding — ADR-0010 phase S2.
 *
 * Builds the bytes of a `.crate` file from a list of track paths. **Bytes
 * only**: nothing here opens a file. The one module allowed to put these bytes
 * on disk is `write/crate-writer.ts`, which is deliberately not exported from
 * the package entry point.
 *
 * The shape follows the community format write-ups ADR-0010 relies on:
 *
 *     vrsn  "1.0/Serato ScratchLive Crate"
 *     ovct  { tvcn: <column>, tvcw: "0" }   one per visible column
 *     otrk  { ptrk: <volume-relative path> } one per track, in order
 *
 * There is no `osrt` (sort) record on purpose. A crate exported from a set is
 * a running order, and a sort column would make Serato present it re-sorted by
 * tempo or title instead.
 *
 * Validated only against this package's own reader: ADR-0010 recorded that the
 * library it was tested against had no crates at all, so nothing here has yet
 * been checked against a crate Serato itself wrote.
 */

/** The version header every crate carries, as the community docs record it. */
export const CRATE_VERSION = "1.0/Serato ScratchLive Crate";

/**
 * Columns the exported crate opens with.
 *
 * What a DJ checks when a set is loaded — the same five the set timeline
 * shows. Serato stores the user's own column choices per crate, so this is a
 * starting layout, not a constraint.
 */
export const CRATE_COLUMNS = ["song", "artist", "bpm", "key", "length"] as const;

const text = (tag: string, value: string): SeratoRecord => ({
  tag,
  value: { type: "text", value },
});

const container = (tag: string, children: SeratoRecord[]): SeratoRecord => ({
  tag,
  value: { type: "container", children },
});

/** The records of a crate, before encoding. Exposed for tests and previews. */
export function buildCrateRecords(trackPaths: readonly string[]): SeratoRecord[] {
  return [
    text("vrsn", CRATE_VERSION),
    ...CRATE_COLUMNS.map((column) =>
      container("ovct", [text("tvcn", column), text("tvcw", "0")]),
    ),
    ...trackPaths.map((path) =>
      container("otrk", [{ tag: "ptrk", value: { type: "path", value: path } }]),
    ),
  ];
}

/**
 * Encodes a crate.
 *
 * Paths are written exactly as given: volume-relative with no leading
 * separator, which is how Serato stores them in `database V2` and therefore
 * how `LocalFile.seratoPath` already holds them. Converting here would be the
 * place a path quietly gained a `/` and stopped matching the library entry.
 */
export function encodeCrate(trackPaths: readonly string[]): Uint8Array {
  for (const path of trackPaths) {
    if (path === "") throw new Error("A crate entry needs a path");
  }
  return serializeRecords(buildCrateRecords(trackPaths));
}

/**
 * The longest crate name accepted, in UTF-8 bytes.
 *
 * macOS caps a filename at 255 bytes; `.crate` takes six, and the rest is left
 * as headroom rather than measured to the byte.
 */
export const MAX_CRATE_NAME_BYTES = 200;

/**
 * Turns a free-text name into one that is safe as a crate filename.
 *
 * A crate's name lives *only* in its filename (ADR-0010), so this is the whole
 * naming surface. It removes what would change the file's meaning rather than
 * its spelling:
 *
 *  - `/` and `:` are path separators on macOS (`:` in Finder), and a
 *    separator would put the file somewhere other than `Subcrates/`.
 *  - `%%` is how Serato encodes crate nesting in a filename
 *    (`Parent%%Child.crate`), so a name containing it would export as a
 *    subcrate of something that does not exist.
 *  - A leading `.` makes the file hidden, and Serato would never list it.
 *  - Control characters have no business in a filename.
 *
 * Returns null when nothing usable is left.
 */
export function sanitizeCrateName(raw: string): string | null {
  let name = raw.normalize("NFC");
  // eslint-disable-next-line no-control-regex
  name = name.replace(/[\u0000-\u001f\u007f]/g, " ");
  name = name.replace(/[/\\:]/g, "-");
  while (name.includes("%%")) name = name.replace(/%%/g, "%");
  name = name.replace(/\s+/g, " ").trim().replace(/^\.+/, "").trim();

  const encoder = new TextEncoder();
  if (encoder.encode(name).length > MAX_CRATE_NAME_BYTES) {
    // Trim by code point, so a multi-byte character is never cut in half.
    const chars = [...name];
    while (chars.length > 0 && encoder.encode(chars.join("")).length > MAX_CRATE_NAME_BYTES) {
      chars.pop();
    }
    name = chars.join("").trim();
  }

  return name === "" ? null : name;
}

/** The filename a crate with this (already sanitised) name is stored under. */
export function crateFileName(name: string): string {
  return `${name}.crate`;
}
