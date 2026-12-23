import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SeratoFileRead, SeratoTrackManifest } from "@flowgraph/serato";

import type { AudioAnalysisSource } from "./audio-analysis-source.js";
import type { AnalysisUpsert, ImportRepository } from "./import.repository.js";
import { ImportService, toAnalysisUpsert } from "./import.service.js";

/**
 * The import's look inside each local file — ADR-0010 §2.
 *
 * Two questions, both about the service and neither about the database:
 * which files it asks about, and what it makes of the answer. The repository
 * is a fake that remembers what it was told to store; the rows themselves are
 * `import-analysis.integration.test.ts`.
 */

const analysed: SeratoFileRead = {
  status: "analysed",
  container: "mp3",
  analysis: {
    analysisVersion: "2.1",
    // 120 BPM from one second in: a beat every 500 ms, a bar every two seconds.
    beatGrid: [{ positionMs: 1000, bpm: 120, beatsUntilNext: null }],
    cues: [
      { index: 0, positionMs: 1000, color: "#cc0000", name: "Intro" },
      { index: 2, positionMs: 65_250, color: "#0000cc", name: null },
    ],
    loops: [{ index: 0, startMs: 9000, endMs: 11_000, color: "#27aae1", locked: false, name: null }],
    trackColor: "#ffffff",
    bpmLocked: false,
    unparsed: ["Serato Markers2/FLIP"],
  },
};

describe("toAnalysisUpsert", () => {
  it("carries the grid, and places each cue on it", () => {
    expect(toAnalysisUpsert(analysed)).toEqual({
      source: "serato",
      status: "ANALYSED",
      container: "mp3",
      sourceVersion: "2.1",
      unparsed: ["Serato Markers2/FLIP"],
      beatGrid: [{ positionMs: 1000, bpm: 120, beatsUntilNext: null }],
      cues: [
        // On the grid's first marker: bar 1, beat 1.
        { slot: 0, positionMs: 1000, bar: 1, beat: 1, beatFraction: 0, label: "Intro", color: "#cc0000" },
        // 64.25 s later is 128.5 beats: bar 33, half-way through beat 1.
        { slot: 2, positionMs: 65_250, bar: 33, beat: 1, beatFraction: 0.5, label: null, color: "#0000cc" },
      ],
    });
  });

  it("leaves a cue's bar and beat empty when the file has no grid", () => {
    const noGrid: SeratoFileRead = {
      ...analysed,
      analysis: { ...analysed.analysis, beatGrid: [] },
    };

    expect(toAnalysisUpsert(noGrid).cues).toEqual([
      expect.objectContaining({ slot: 0, positionMs: 1000, bar: null, beat: null, beatFraction: null }),
      expect.objectContaining({ slot: 2, positionMs: 65_250, bar: null, beat: null, beatFraction: null }),
    ]);
  });

  it("records a file Serato has not analysed as that, with nothing in it", () => {
    expect(toAnalysisUpsert({ status: "not_analysed", container: "mp3" })).toEqual({
      source: "serato",
      status: "NOT_ANALYSED",
      container: "mp3",
      sourceVersion: null,
      unparsed: [],
      beatGrid: [],
      cues: [],
    });
  });

  it.each([
    ["unsupported", "UNSUPPORTED"],
    ["unreadable", "UNREADABLE"],
  ] as const)("records %s as a status, not as an error", (status, stored) => {
    expect(toAnalysisUpsert({ status })).toMatchObject({ status: stored, container: null, cues: [] });
  });
});

describe("the import's analysis pass", () => {
  let volume: string;

  beforeAll(() => {
    volume = mkdtempSync(join(tmpdir(), "flowgraph-import-analysis-"));
    // Present on disk. What is in it does not matter: the reader is a fake.
    const present = join(volume, "Music", "Present.mp3");
    mkdirSync(dirname(present), { recursive: true });
    writeFileSync(present, "not audio");
  });

  afterAll(() => {
    rmSync(volume, { recursive: true, force: true });
  });

  const manifest = (over: Partial<SeratoTrackManifest> = {}): SeratoTrackManifest => ({
    filePath: "Music/Present.mp3",
    location: "file",
    fileType: "mp3",
    title: "Present",
    artist: "Somebody",
    album: null,
    genre: null,
    bpm: 120,
    key: null,
    durationSeconds: 300,
    streamingProvider: null,
    streamingId: null,
    ...over,
  });

  function harness(read: SeratoFileRead = analysed) {
    const saved: Array<{ workspaceId: string; trackId: string; analysis: AnalysisUpsert }> = [];
    const filesByHash = new Map<string, { trackId: string }>();
    let nextId = 1;

    const repository = {
      localFilesByHash: vi.fn(async () => new Map(filesByHash)),
      streamingTrackIndex: vi.fn(async () => ({ byExternalId: new Map(), byTitleArtist: new Map() })),
      createTrackWithFile: vi.fn(async (_workspaceId, _track, file) => {
        const id = `track-${nextId++}`;
        if (file) filesByHash.set(file.canonicalPathHash, { trackId: id });
        return { id };
      }),
      updateTrackWithFile: vi.fn(async () => undefined),
      saveAnalysis: vi.fn(async (workspaceId: string, trackId: string, analysis: AnalysisUpsert) => {
        saved.push({ workspaceId, trackId, analysis });
        return true;
      }),
    };

    const source: AudioAnalysisSource = { read: vi.fn(async () => read) };
    const stubSerato = { discoverRoots: () => [], scan: () => ({ root: "/x", tracks: [] }) };
    const service = new ImportService(
      repository as unknown as ImportRepository,
      stubSerato,
      [volume],
      source,
    );

    return { service, source, saved, repository };
  }

  it("reads a local file that is on the disk and stores what it found against its track", async () => {
    const { service, source, saved } = harness();

    await service.applyManifests("w1", [manifest()]);

    expect(source.read).toHaveBeenCalledExactlyOnceWith(join(volume, "Music", "Present.mp3"));
    expect(saved).toEqual([
      { workspaceId: "w1", trackId: "track-1", analysis: toAnalysisUpsert(analysed) },
    ]);
  });

  it("stores against the same track on a re-import", async () => {
    const { service, saved } = harness();

    await service.applyManifests("w1", [manifest()]);
    await service.applyManifests("w1", [manifest()]);

    expect(saved.map((entry) => entry.trackId)).toEqual(["track-1", "track-1"]);
  });

  it("does not ask about a file that is not there, and stores nothing for it", async () => {
    // An unplugged drive. Whatever an earlier import read stays as it was.
    const { service, source, repository } = harness();

    await service.applyManifests("w1", [manifest({ filePath: "Music/Absent.mp3" })]);

    expect(source.read).not.toHaveBeenCalled();
    expect(repository.saveAnalysis).not.toHaveBeenCalled();
  });

  it("does not ask about a streaming entry, which has no file", async () => {
    const { service, source, repository } = harness();

    await service.applyManifests("w1", [
      manifest({
        filePath: null,
        location: "streaming",
        fileType: "streaming",
        streamingProvider: "spotify",
        streamingId: "56GaYWGPrKJt6e6SGKKiUD",
      }),
    ]);

    expect(source.read).not.toHaveBeenCalled();
    expect(repository.saveAnalysis).not.toHaveBeenCalled();
  });

  it("records a file with no Serato analysis instead of failing the import", async () => {
    const { service, saved } = harness({ status: "not_analysed", container: "mp3" });

    const counts = await service.applyManifests("w1", [manifest()]);

    expect(counts).toMatchObject({ tracksSeen: 1, tracksCreated: 1, filesMissing: 0 });
    expect(saved[0]?.analysis).toMatchObject({ status: "NOT_ANALYSED", beatGrid: [], cues: [] });
  });

  it("reads a path listed twice once", async () => {
    const { service, source } = harness();

    await service.applyManifests("w1", [manifest(), manifest({ title: "Listed again" })]);

    expect(source.read).toHaveBeenCalledTimes(1);
  });

  it("imports as before when it has no analysis source", async () => {
    const { repository } = harness();
    const stubSerato = { discoverRoots: () => [], scan: () => ({ root: "/x", tracks: [] }) };
    const service = new ImportService(repository as unknown as ImportRepository, stubSerato, [volume]);

    const counts = await service.applyManifests("w1", [manifest()]);

    expect(counts).toMatchObject({ tracksCreated: 1 });
    expect(repository.saveAnalysis).not.toHaveBeenCalled();
  });
});
