import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, basename, extname } from "node:path";
import { parseLibrary, parseCrate, type SeratoLibrary, type SeratoCrate } from "./library.js";
import {
  STREAMING_METADATA_DIRS,
  parseStreamingMetadata,
  type SeratoStreamingCacheEntry,
  type SeratoStreamingMetadata,
} from "./streaming-metadata.js";

/**
 * Read-only filesystem access — ADR-0010.
 *
 * **This is the only module in the package that touches the filesystem, and
 * it imports read primitives exclusively.** `writeFileSync`, `open`,
 * `appendFile`, `rm`, and `rename` are deliberately absent, so no code path
 * here can mutate a user's library even by mistake. That is asserted by a
 * test rather than trusted, because a future edit adding one write import
 * would otherwise pass review unnoticed.
 *
 * ADR-0010 phase S2 will write *new* `.crate` files. When that lands it
 * belongs in a separate, explicitly-named module — not by relaxing this one.
 */

export interface SeratoLibraryLocation {
  readonly root: string;
  readonly databasePath: string | undefined;
  readonly subcratesDir: string | undefined;
  readonly cratePaths: readonly string[];
}

/** Standard `_Serato_` locations on macOS (ADR-0006: macOS only for now). */
export function defaultSeratoRoots(home: string): readonly string[] {
  return [join(home, "Music", "_Serato_"), join("/Users", "Shared", "_Serato_")];
}

export function locateLibrary(root: string): SeratoLibraryLocation {
  const databasePath = join(root, "database V2");
  const subcratesDir = join(root, "Subcrates");

  const hasDatabase = existsAsFile(databasePath);
  const hasSubcrates = existsAsDirectory(subcratesDir);

  const cratePaths = hasSubcrates
    ? readdirSync(subcratesDir)
        .filter((entry) => extname(entry).toLowerCase() === ".crate")
        .map((entry) => join(subcratesDir, entry))
        .sort()
    : [];

  return {
    root,
    databasePath: hasDatabase ? databasePath : undefined,
    subcratesDir: hasSubcrates ? subcratesDir : undefined,
    cratePaths,
  };
}

export function readLibrary(databasePath: string): SeratoLibrary {
  return parseLibrary(toBytes(readFileSync(databasePath)));
}

export function readCrate(cratePath: string): SeratoCrate {
  // The crate's name lives only in the filename — nothing inside the file
  // records it.
  const name = basename(cratePath, extname(cratePath));
  return parseCrate(toBytes(readFileSync(cratePath)), name);
}

/**
 * The metadata files observed are about 6 KB. Anything past this is not one,
 * and reading an arbitrarily large file into memory because of where it sits
 * is not a risk worth taking for a secondary source.
 */
const MAX_STREAMING_METADATA_BYTES = 1024 * 1024;

/**
 * A provider track id as a filename: Spotify's are base-62.
 *
 * Also what keeps macOS's `._<name>.xml` companion files out, which appear
 * beside every file on a drive that is not APFS or HFS+.
 */
const STREAMING_TRACK_ID = /^[A-Za-z0-9]+$/;

/**
 * Reads Serato's per-track streaming metadata — `Metadata/Spotify/<id>.xml`.
 *
 * Returns an empty list when the folder is absent, which it is for a library
 * that has never streamed. A file that cannot be read or is not a metadata
 * document is skipped: this is a second source beside `database V2`, and one
 * bad file in it must not fail an import the database could have completed.
 */
export function readStreamingCache(root: string): SeratoStreamingCacheEntry[] {
  const entries: SeratoStreamingCacheEntry[] = [];

  for (const [directory, provider] of Object.entries(STREAMING_METADATA_DIRS)) {
    const dir = join(root, "Metadata", directory);

    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      continue; // absent or unreadable — nothing cached for this provider
    }

    for (const name of names) {
      if (extname(name).toLowerCase() !== ".xml") continue;
      const id = basename(name, extname(name));
      if (!STREAMING_TRACK_ID.test(id)) continue;

      const metadata = readStreamingMetadataFile(join(dir, name));
      if (metadata !== null) entries.push({ provider, id, metadata });
    }
  }

  return entries;
}

function readStreamingMetadataFile(path: string): SeratoStreamingMetadata | null {
  try {
    const stats = statSync(path);
    if (!stats.isFile() || stats.size > MAX_STREAMING_METADATA_BYTES) return null;
    return parseStreamingMetadata(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function toBytes(buffer: Buffer): Uint8Array {
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

function existsAsFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function existsAsDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
