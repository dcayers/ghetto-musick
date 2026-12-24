import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readStreamingCache } from "./read.js";

/**
 * Reading Serato's streaming metadata folder — ADR-0010, "S1 addendum".
 *
 * The parsing is covered in `streaming-metadata.test.ts`. What is covered
 * here is which files in a real folder count as a track: the folder sits in a
 * directory Serato and macOS both write to, and not everything in it is one.
 */

const metadata = (name: string): string =>
  `<SSLMetadata>\n    <Name>${name}</Name>\n    <Artist>deadmau5</Artist>\n    <BPM>128.00</BPM>\n</SSLMetadata>\n`;

describe("readStreamingCache", () => {
  let root: string;
  let spotify: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "flowgraph-serato-read-"));
    spotify = join(root, "Metadata", "Spotify");
    mkdirSync(spotify, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("reads one entry per metadata file, named by the track id", () => {
    writeFileSync(join(spotify, "4uLU6hMCjMI75M1A2tKUQC.xml"), metadata("Strobe"));
    writeFileSync(join(spotify, "0VjIjW4GlUZAMYd2vXMi3b.xml"), metadata("Ghosts"));

    const entries = readStreamingCache(root);

    expect(entries.map((entry) => [entry.provider, entry.id, entry.metadata.title])).toEqual([
      ["spotify", "0VjIjW4GlUZAMYd2vXMi3b", "Ghosts"],
      ["spotify", "4uLU6hMCjMI75M1A2tKUQC", "Strobe"],
    ]);
  });

  it("ignores the artwork and overview files Serato keeps beside each one", () => {
    writeFileSync(join(spotify, "4uLU6hMCjMI75M1A2tKUQC.xml"), metadata("Strobe"));
    writeFileSync(join(spotify, "4uLU6hMCjMI75M1A2tKUQC.jpg"), "not really a jpeg");
    writeFileSync(join(spotify, "4uLU6hMCjMI75M1A2tKUQC.ovb"), "not really an overview");

    expect(readStreamingCache(root)).toHaveLength(1);
  });

  it("ignores files whose name is not a track id", () => {
    // `._<name>` is what macOS leaves beside every file on a drive that is
    // not APFS or HFS+, which is where an external library lives.
    writeFileSync(join(spotify, "._4uLU6hMCjMI75M1A2tKUQC.xml"), metadata("Shadow"));
    writeFileSync(join(spotify, "notes about my set.xml"), metadata("Notes"));
    writeFileSync(join(spotify, ".xml"), metadata("Nameless"));

    expect(readStreamingCache(root)).toEqual([]);
  });

  it("skips a file that is not Serato metadata without failing the rest", () => {
    writeFileSync(join(spotify, "4uLU6hMCjMI75M1A2tKUQC.xml"), metadata("Strobe"));
    writeFileSync(join(spotify, "0VjIjW4GlUZAMYd2vXMi3b.xml"), "<html>captive portal</html>");
    // A directory with a track's name is not a track either.
    mkdirSync(join(spotify, "6habFhsOp2NvshLv26DqMb.xml"));

    expect(readStreamingCache(root).map((entry) => entry.id)).toEqual(["4uLU6hMCjMI75M1A2tKUQC"]);
  });

  it("skips a file far larger than any metadata file", () => {
    writeFileSync(
      join(spotify, "4uLU6hMCjMI75M1A2tKUQC.xml"),
      metadata("Strobe") + " ".repeat(1024 * 1024 + 1),
    );

    expect(readStreamingCache(root)).toEqual([]);
  });

  it("returns nothing for a library that has never streamed", () => {
    rmSync(join(root, "Metadata"), { recursive: true });

    expect(readStreamingCache(root)).toEqual([]);
  });

  it("does not read folders for providers it has not seen", () => {
    // A closed list: guessing that an unknown folder holds track ids would
    // import whatever happens to be in it.
    const other = join(root, "Metadata", "SomeOtherService");
    mkdirSync(other);
    writeFileSync(join(other, "4uLU6hMCjMI75M1A2tKUQC.xml"), metadata("Strobe"));

    expect(readStreamingCache(root)).toEqual([]);
  });
});
