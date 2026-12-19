import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

/**
 * The read-only invariant — ADR-0010, plan §12.4.
 *
 * "FlowGraph never writes to an audio file" and read-only import "cannot
 * mutate fixtures". Those are the load-bearing safety claims of the whole
 * Serato integration: a DJ's library is often not re-downloadable, and the
 * cue points in it represent hours of manual work.
 *
 * A behavioural test (parse a file, check its checksum) proves the current
 * code path is clean but says nothing about a *future* edit. These tests
 * assert the structural property instead — the parsers have no way to write —
 * so adding a write import fails the suite rather than passing review.
 *
 * Phase S2 added exactly one exception: `write/crate-writer.ts`, which creates
 * new `.crate` files and nothing else. It is fenced rather than trusted: it is
 * the only module allowed a mutating fs call, its fs imports are pinned to an
 * exact list, it is unreachable from the package entry point, and no parser
 * module may import it. Relaxing any of those is a change to ADR-0010, not to
 * this file.
 */

const HERE = dirname(fileURLToPath(import.meta.url));

/** The one module permitted to write, relative to `src/`. */
const CRATE_WRITER = "write/crate-writer.ts";

/**
 * Everything the crate writer may import from `node:fs`, and nothing more.
 *
 * `writeFileSync` (exclusive-create staging), `linkSync` and `copyFileSync`
 * (exclusive publish) and `unlinkSync` (removing only what it created). Any
 * addition — `renameSync`, which replaces, or `appendFileSync`, which edits —
 * fails here first.
 */
const CRATE_WRITER_FS_IMPORTS = [
  "constants",
  "copyFileSync",
  "linkSync",
  "readFileSync",
  "readdirSync",
  "statSync",
  "unlinkSync",
  "writeFileSync",
];

/**
 * Every fs API that can create, modify, truncate, move, or delete.
 *
 * Deliberately exhaustive rather than a spot check: the point is that a
 * plausible future edit reaching for any of them is caught.
 */
const MUTATING_FS_APIS = [
  "writeFile",
  "writeFileSync",
  "appendFile",
  "appendFileSync",
  "createWriteStream",
  "open", // can carry a write flag; use readFileSync instead
  "openSync",
  "truncate",
  "truncateSync",
  "ftruncate",
  "rm",
  "rmSync",
  "unlink",
  "unlinkSync",
  "rename",
  "renameSync",
  "copyFile",
  "copyFileSync",
  "mkdir",
  "mkdirSync",
  "rmdir",
  "chmod",
  "chown",
  "utimes",
  "link",
  "symlink",
] as const;

const relative = (file: string) => file.slice(HERE.length + 1);

/** Names bound by `import { ... } from "node:fs"` in a source file. */
function fsImportNames(source: string): string[] {
  const names: string[] = [];
  for (const match of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']node:fs["']/g)) {
    for (const part of match[1]!.split(",")) {
      const name = part.trim().split(/\s+as\s+/)[0]?.replace(/^type\s+/, "");
      if (name) names.push(name);
    }
  }
  return names.sort();
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
  });
}

describe("read-only invariant", () => {
  const allFiles = sourceFiles(HERE);
  // Every module except the crate writer — the parsers, the reader, and
  // anything added later.
  const files = allFiles.filter((file) => relative(file) !== CRATE_WRITER);

  it("finds the package sources", () => {
    // Guards the guard: a broken path makes every assertion below vacuous.
    expect(files.length).toBeGreaterThanOrEqual(3);
  });

  it.each(MUTATING_FS_APIS)("never imports fs.%s", (api) => {
    const offenders = files.filter((file) => {
      const source = readFileSync(file, "utf8");
      // Match an import binding, not an incidental substring in prose.
      return new RegExp(`\\b${api}\\b\\s*(?=[,}])`).test(
        source.split("\n").filter((line) => line.includes("node:fs")).join("\n"),
      );
    });

    expect(offenders).toEqual([]);
  });

  it("confines filesystem access to read.ts and the crate writer", () => {
    // Two modules touching the disk are two modules to audit; a third fails.
    const withFsImports = allFiles
      .filter((file) => /from\s+["']node:fs["']/.test(readFileSync(file, "utf8")))
      .map(relative)
      .sort();

    expect(withFsImports).toEqual(["read.ts", CRATE_WRITER]);
  });

  it("gives read.ts read primitives only", () => {
    // The exhaustive list above catches known write calls; this catches
    // anything new, including a mutating API not yet on that list.
    expect(fsImportNames(readFileSync(join(HERE, "read.ts"), "utf8"))).toEqual([
      "readFileSync",
      "readdirSync",
      "statSync",
    ]);
  });

  it("does not import node:fs/promises anywhere", () => {
    // The promises API exposes the same write surface under a different name.
    const offenders = files.filter((file) =>
      /node:fs\/promises/.test(readFileSync(file, "utf8")),
    );

    expect(offenders).toEqual([]);
  });

  it("keeps the parsers and the encoder free of any filesystem import", () => {
    // tlv.ts and library.ts take bytes and return data. With no file handle
    // to misuse, the invariant holds by construction rather than by care.
    for (const name of ["tlv.ts", "library.ts", "manifest.ts", "crate.ts"]) {
      const source = readFileSync(join(HERE, name), "utf8");
      expect(source).not.toMatch(/node:fs/);
    }
  });
});

describe("crate writer boundary", () => {
  const writerSource = readFileSync(join(HERE, CRATE_WRITER), "utf8");

  it("imports exactly the fs calls it needs and no others", () => {
    expect(fsImportNames(writerSource)).toEqual([...CRATE_WRITER_FS_IMPORTS].sort());
  });

  it("does not import node:fs/promises", () => {
    expect(writerSource).not.toMatch(/node:fs\/promises/);
  });

  it("is not reachable from the package entry point", () => {
    // `import { ... } from "@flowgraph/serato"` must not be able to write.
    const index = readFileSync(join(HERE, "index.ts"), "utf8");
    expect(index).not.toMatch(/from\s+["'][^"']*crate-writer/);
    expect(index).not.toMatch(/export\s+\*\s+from\s+["']\.\/write/);
  });

  it("is imported by no other module in the package", () => {
    const importers = sourceFiles(HERE)
      .filter((file) => relative(file) !== CRATE_WRITER)
      .filter((file) =>
        /(?:from|import)\s*\(?\s*["'][^"']*crate-writer/.test(readFileSync(file, "utf8")),
      )
      .map(relative);

    expect(importers).toEqual([]);
  });

  it("is published only under its own explicit subpath", () => {
    const manifest = JSON.parse(readFileSync(join(HERE, "..", "package.json"), "utf8")) as {
      exports: Record<string, string>;
    };
    expect(manifest.exports).toEqual({
      ".": "./src/index.ts",
      "./crate-writer": "./src/write/crate-writer.ts",
    });
  });

  it("never names an audio container or the library database", () => {
    // Structural backstop for ADR-0010's hard invariant. The writer composes
    // its target from `crateFileName`, so none of these should ever appear.
    const code = writerSource.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const forbidden of [".mp3", ".aif", ".flac", ".m4a", ".wav", ".ogg", "database V2"]) {
      expect(code).not.toContain(forbidden);
    }
  });
});
