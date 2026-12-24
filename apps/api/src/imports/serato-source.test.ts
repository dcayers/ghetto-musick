import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serializeRecords, type SeratoRecord } from "@flowgraph/serato";

import { LocalSeratoSource, SeratoRootNotFoundError } from "./serato-source.js";

/**
 * What a scan of a library on disk yields.
 *
 * Built from a real folder layout rather than stubbed manifests, because the
 * question is which files a scan reads. The first import of a streaming-heavy
 * library found two tracks: `database V2` held two, and the nine Serato had
 * metadata for under `Metadata/Spotify` were never opened (ADR-0010, "S1
 * addendum").
 */

const text = (tag: string, value: string): SeratoRecord => ({
  tag,
  value: { type: tag.startsWith("p") ? "path" : "text", value },
});

const track = (children: SeratoRecord[]): SeratoRecord => ({
  tag: "otrk",
  value: { type: "container", children },
});

const metadata = (fields: Record<string, string>): string =>
  `<SSLMetadata>\n${Object.entries(fields)
    .map(([name, value]) => `    <${name}>${value}</${name}>`)
    .join("\n")}\n</SSLMetadata>\n`;

describe("LocalSeratoSource.scan", () => {
  let dir: string;
  let root: string;
  let source: LocalSeratoSource;

  const writeDatabase = (tracks: SeratoRecord[]): void => {
    writeFileSync(
      join(root, "database V2"),
      serializeRecords([text("vrsn", "2.0/Serato Scratch LIVE Database"), ...tracks]),
    );
  };

  const cache = (id: string, fields: Record<string, string>): void => {
    const spotify = join(root, "Metadata", "Spotify");
    mkdirSync(spotify, { recursive: true });
    writeFileSync(join(spotify, `${id}.xml`), metadata(fields));
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "flowgraph-serato-source-"));
    root = join(dir, "_Serato_");
    mkdirSync(root);
    // A home with no library of its own, so only the explicit root is found.
    source = new LocalSeratoSource(join(dir, "home"), [root]);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads the database and the streaming tracks Serato only has metadata for", () => {
    writeDatabase([
      track([
        text("ttyp", "mp3"),
        text("pfil", "Users/dj/Music/Awake.mp3"),
        text("tsng", "Awake"),
        text("tart", "Solomun"),
      ]),
      track([
        text("ttyp", "streaming"),
        text("pfil", "4uLU6hMCjMI75M1A2tKUQC.spotify"),
        text("tsng", "Strobe"),
        text("tart", "deadmau5"),
        text("tbpm", "128.00"),
      ]),
    ]);
    cache("0VjIjW4GlUZAMYd2vXMi3b", {
      Name: "Ghosts 'n' Stuff",
      Artist: "deadmau5",
      Length: "03:07.60",
      BPM: "128.00",
      Key: "8A",
    });

    const scan = source.scan(undefined);

    expect(scan.root).toBe(root);
    expect(scan.tracks.map((manifest) => manifest.title)).toEqual([
      "Awake",
      "Strobe",
      "Ghosts 'n' Stuff",
    ]);
    expect(scan.tracks[2]).toMatchObject({
      location: "streaming",
      filePath: null,
      streamingProvider: "spotify",
      streamingId: "0VjIjW4GlUZAMYd2vXMi3b",
      bpm: 128,
      key: "8A",
      durationSeconds: 188,
    });
  });

  it("does not list a track twice when the database and the metadata both have it", () => {
    writeDatabase([
      track([
        text("ttyp", "streaming"),
        text("pfil", "4uLU6hMCjMI75M1A2tKUQC.spotify"),
        text("tsng", "Strobe"),
        text("tart", "deadmau5"),
      ]),
    ]);
    cache("4uLU6hMCjMI75M1A2tKUQC", { Name: "Strobe", Artist: "deadmau5" });

    expect(source.scan(undefined).tracks).toHaveLength(1);
  });

  it("scans a library that has never streamed exactly as before", () => {
    writeDatabase([
      track([text("ttyp", "mp3"), text("pfil", "Users/dj/Music/Awake.mp3"), text("tsng", "Awake")]),
    ]);

    expect(source.scan(undefined).tracks.map((manifest) => manifest.title)).toEqual(["Awake"]);
  });

  it("still needs a database: metadata alone is not a library", () => {
    // The folder is a cache beside a library. Without `database V2` there is
    // no telling whether this is a Serato root at all.
    cache("4uLU6hMCjMI75M1A2tKUQC", { Name: "Strobe", Artist: "deadmau5" });

    expect(() => source.scan(undefined)).toThrow(SeratoRootNotFoundError);
  });
});
