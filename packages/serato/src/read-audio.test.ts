import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSeratoFileAnalysis } from "./read-audio.js";
import { buildSeratoAiff, buildSeratoMp3, buildUntaggedMp3, cueEntry } from "./audio-fixtures.js";

/**
 * Reading Serato's analysis off the disk — ADR-0010 §2, plan §12.4.
 *
 * The parsing is covered where it is pure. This is about the part that opens
 * a file: that it finds the tag in a real file on a real filesystem, that it
 * answers instead of throwing when the file is not there, and — the claim the
 * whole integration rests on — that the file is byte-for-byte and
 * timestamp-for-timestamp what it was before.
 *
 * The fixtures are written to a temporary directory by this test. The package
 * itself has no way to write one.
 */

const GRID = [
  { positionSeconds: 0.5, beatsUntilNext: 64 },
  { positionSeconds: 32.5, bpm: 126 },
];
const CUES = [
  cueEntry({ index: 0, positionMs: 500, name: "Intro" }),
  cueEntry({ index: 3, positionMs: 64_000, color: "#00cc00" }),
];

describe("readSeratoFileAnalysis", () => {
  let dir: string;
  const at = (name: string) => join(dir, name);

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "flowgraph-serato-audio-"));
    writeFileSync(at("analysed.mp3"), buildSeratoMp3({ beatGrid: GRID, markers2: CUES, analysisVersion: [2, 1] }));
    writeFileSync(at("analysed.aiff"), buildSeratoAiff({ beatGrid: GRID, markers2: CUES }));
    writeFileSync(at("untouched.mp3"), buildUntaggedMp3());
    writeFileSync(at("renamed.aif"), buildSeratoMp3({ beatGrid: GRID }));
    writeFileSync(at("lossless.flac"), buildSeratoMp3({ beatGrid: GRID }));
    mkdirSync(at("folder.mp3"));
    // A megabyte of filler after the tag: what a real file is mostly made of.
    writeFileSync(
      at("long.mp3"),
      Buffer.concat([buildSeratoMp3({ beatGrid: GRID, markers2: CUES }), Buffer.alloc(1024 * 1024)]),
    );
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads the beat grid and cues from an MP3 on disk", async () => {
    expect(await readSeratoFileAnalysis(at("analysed.mp3"))).toEqual({
      status: "analysed",
      container: "mp3",
      analysis: {
        analysisVersion: "2.1",
        beatGrid: [
          { positionMs: 500, bpm: 120, beatsUntilNext: 64 },
          { positionMs: 32_500, bpm: 126, beatsUntilNext: null },
        ],
        cues: [
          { index: 0, positionMs: 500, color: "#cc0000", name: "Intro" },
          { index: 3, positionMs: 64_000, color: "#00cc00", name: null },
        ],
        loops: [],
        trackColor: null,
        bpmLocked: null,
        unparsed: [],
      },
    });
  });

  it("reads them from an AIFF on disk", async () => {
    expect(await readSeratoFileAnalysis(at("analysed.aiff"))).toMatchObject({
      status: "analysed",
      container: "aiff",
      analysis: { beatGrid: [{ positionMs: 500 }, { positionMs: 32_500 }], cues: [{}, {}] },
    });
  });

  it("reads a file that is mostly sound", async () => {
    expect(await readSeratoFileAnalysis(at("long.mp3"))).toMatchObject({
      status: "analysed",
      analysis: { cues: [{ index: 0 }, { index: 3 }] },
    });
  });

  it("answers not analysed for a file Serato has not written to", async () => {
    expect(await readSeratoFileAnalysis(at("untouched.mp3"))).toEqual({
      status: "not_analysed",
      container: "mp3",
    });
  });

  it("answers unsupported for a container it does not read, without opening it", async () => {
    expect(await readSeratoFileAnalysis(at("lossless.flac"))).toEqual({ status: "unsupported" });
    // By name alone: the file need not exist to get this answer.
    expect(await readSeratoFileAnalysis(at("absent.m4a"))).toEqual({ status: "unsupported" });
  });

  it("answers unreadable, and does not throw, for what it cannot read", async () => {
    // Not there — a drive that was unplugged.
    expect(await readSeratoFileAnalysis(at("absent.mp3"))).toEqual({ status: "unreadable" });
    // A directory where a file should be.
    expect(await readSeratoFileAnalysis(at("folder.mp3"))).toEqual({ status: "unreadable" });
    // Not the container its name says.
    expect(await readSeratoFileAnalysis(at("renamed.aif"))).toEqual({ status: "unreadable" });
  });

  it("leaves the file exactly as it found it", async () => {
    // Content, size and both timestamps. The modified time is set to a known
    // past instant first, so "unchanged" cannot be an accident of the clock.
    const path = at("analysed.mp3");
    const past = new Date("2020-01-02T03:04:05Z");
    utimesSync(path, past, past);

    const digest = () => createHash("sha256").update(readFileSync(path)).digest("hex");
    const before = { sha256: digest(), stats: statSync(path) };

    await readSeratoFileAnalysis(path);
    await readSeratoFileAnalysis(path);

    const after = { sha256: digest(), stats: statSync(path) };
    expect(after.sha256).toBe(before.sha256);
    expect(after.stats.size).toBe(before.stats.size);
    expect(after.stats.mtimeMs).toBe(before.stats.mtimeMs);
    expect(after.stats.mtimeMs).toBe(past.getTime());
  });

  it("gives the same answer every time", async () => {
    const first = await readSeratoFileAnalysis(at("analysed.mp3"));
    const second = await readSeratoFileAnalysis(at("analysed.mp3"));
    expect(second).toEqual(first);
  });
});
