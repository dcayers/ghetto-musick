import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SeratoTrackManifest } from "@flowgraph/serato";
import {
  buildSeratoMp3,
  buildUntaggedMp3,
  cueEntry,
  type SeratoFileFixture,
} from "@flowgraph/serato/fixtures";

import { useDatabase, seedWorkspace } from "../testing/harness.js";
import { TrackRepository } from "../tracks/track.repository.js";
import { TrackNotFoundError, TrackService } from "../tracks/track.service.js";
import { LocalAudioAnalysisSource } from "./audio-analysis-source.js";
import { ImportRepository } from "./import.repository.js";
import { ImportService } from "./import.service.js";

/**
 * Beat grids and cue points, from a file on disk to the API's answer.
 *
 * Everything between is real: a file in a temporary directory with Serato's
 * tags in it, the reader that opens it, the import that stores what it found,
 * Postgres with the migration's own constraints, and the service the
 * `GET /v1/tracks/{trackId}/analysis` route calls. Only the HTTP layer and
 * the Serato library scan are left out — the import is driven by manifests,
 * which is the half a desktop bridge would drive too.
 *
 * The audio files are built by the test. They hold tags and a few bytes of
 * filler; no music is committed (ADR-0010).
 */

/** 120 BPM from half a second in: a beat every 500 ms, a bar every two seconds. */
const GRID = [{ positionSeconds: 0.5, bpm: 120 }];

const ANALYSED: SeratoFileFixture = {
  analysisVersion: [2, 1],
  beatGrid: GRID,
  markers2: [
    cueEntry({ index: 0, positionMs: 500, color: "#cc0000", name: "Intro" }),
    cueEntry({ index: 1, positionMs: 32_500, color: "#cc8800" }),
    cueEntry({ index: 4, positionMs: 64_750, color: "#00cc00", name: "Drop" }),
  ],
};

const stubSource = { discoverRoots: () => [], scan: () => ({ root: "/x", tracks: [] }) };

const local = (filePath: string, over: Partial<SeratoTrackManifest> = {}): SeratoTrackManifest => ({
  filePath,
  location: "file",
  fileType: "mp3",
  title: filePath,
  artist: "Somebody",
  album: null,
  genre: null,
  bpm: 120,
  key: "8A",
  durationSeconds: 300,
  streamingProvider: null,
  streamingId: null,
  ...over,
});

describe("Serato beat grids and cue points", () => {
  const db = useDatabase();

  let volume: string;
  let workspaceId: string;
  let imports: ImportService;
  let tracks: TrackService;

  /** Writes a fixture file under the fake volume, at the path Serato would store. */
  const put = (seratoPath: string, bytes: Uint8Array): string => {
    const path = join(volume, seratoPath);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
    return path;
  };

  beforeAll(() => {
    volume = mkdtempSync(join(tmpdir(), "flowgraph-analysis-it-"));
  });

  afterAll(() => {
    rmSync(volume, { recursive: true, force: true });
  });

  beforeEach(async () => {
    workspaceId = (await seedWorkspace(db())).workspaceId;
    imports = new ImportService(
      new ImportRepository(db()),
      stubSource,
      [volume],
      new LocalAudioAnalysisSource(),
    );
    tracks = new TrackService(new TrackRepository(db()));
  });

  const trackIdFor = async (seratoPath: string, workspace = workspaceId): Promise<string> =>
    (await db().localFile.findFirstOrThrow({ where: { workspaceId: workspace, seratoPath } })).trackId;

  it("stores an imported local track's grid and cues, and returns them", async () => {
    put("Music/analysed.mp3", buildSeratoMp3(ANALYSED));

    await imports.applyManifests(workspaceId, [local("Music/analysed.mp3")]);
    const trackId = await trackIdFor("Music/analysed.mp3");
    const analysis = await tracks.getAnalysis(workspaceId, trackId);

    expect(analysis).toMatchObject({
      trackId,
      status: "analysed",
      source: "serato",
      sourceVersion: "2.1",
      beatGrid: [{ positionMs: 500, bpm: 120, beatsUntilNext: null }],
      unparsed: [],
    });
    expect(analysis.readAt).not.toBeNull();
    // Pad order, with where each cue falls on the grid: the first on the
    // grid's own first beat, the second sixteen bars on, the third half a beat
    // into bar 33.
    expect(analysis.cues.map(({ id: _id, ...cue }) => cue)).toEqual([
      {
        slot: 0,
        positionMs: 500,
        musicalPosition: { bar: 1, beat: 1, fraction: 0 },
        name: "Intro",
        color: "#cc0000",
        source: "serato",
      },
      {
        slot: 1,
        positionMs: 32_500,
        musicalPosition: { bar: 17, beat: 1, fraction: 0 },
        name: null,
        color: "#cc8800",
        source: "serato",
      },
      {
        slot: 4,
        positionMs: 64_750,
        musicalPosition: { bar: 33, beat: 1, fraction: 0.5 },
        name: "Drop",
        color: "#00cc00",
        source: "serato",
      },
    ]);
  });

  it("keeps a tempo to the precision Serato stored, not to two places", async () => {
    // 133.99 as a 32-bit float is 133.99000549…; a DECIMAL(6,2) column, like
    // the one `tracks.bpm` uses, would hand back 133.99 and move the last
    // beat of the track.
    put("Music/float.mp3", buildSeratoMp3({ beatGrid: [{ positionSeconds: 0.422036, bpm: 133.99 }] }));

    await imports.applyManifests(workspaceId, [local("Music/float.mp3")]);
    const analysis = await tracks.getAnalysis(workspaceId, await trackIdFor("Music/float.mp3"));

    expect(analysis.beatGrid).toEqual([
      { positionMs: 422.036, bpm: Math.fround(133.99), beatsUntilNext: null },
    ]);
  });

  it("stores a grid whose tempo changes, in order", async () => {
    put(
      "Music/changing.mp3",
      buildSeratoMp3({
        beatGrid: [
          { positionSeconds: 1, beatsUntilNext: 64 },
          { positionSeconds: 33, beatsUntilNext: 32 },
          { positionSeconds: 48, bpm: 126 },
        ],
        markers2: [cueEntry({ index: 0, positionMs: 33_000 })],
      }),
    );

    await imports.applyManifests(workspaceId, [local("Music/changing.mp3")]);
    const analysis = await tracks.getAnalysis(workspaceId, await trackIdFor("Music/changing.mp3"));

    expect(analysis.beatGrid).toEqual([
      { positionMs: 1000, bpm: 120, beatsUntilNext: 64 },
      { positionMs: 33_000, bpm: 128, beatsUntilNext: 32 },
      { positionMs: 48_000, bpm: 126, beatsUntilNext: null },
    ]);
    // 64 beats after the first marker: the first beat of bar 17.
    expect(analysis.cues[0]?.musicalPosition).toEqual({ bar: 17, beat: 1, fraction: 0 });
  });

  it("is scoped to the workspace that imported the track", async () => {
    const theirs = (await seedWorkspace(db(), "Theirs")).workspaceId;
    put("Music/analysed.mp3", buildSeratoMp3(ANALYSED));
    await imports.applyManifests(workspaceId, [local("Music/analysed.mp3")]);
    const trackId = await trackIdFor("Music/analysed.mp3");

    // Another workspace asking for this track gets what it gets for a track
    // that does not exist — not an empty analysis, which would confirm it does.
    await expect(tracks.getAnalysis(theirs, trackId)).rejects.toBeInstanceOf(TrackNotFoundError);
    expect(await new TrackRepository(db()).findAnalysis(theirs, trackId)).toBeNull();

    // And cannot write to it: nothing stored, nothing changed.
    const repository = new ImportRepository(db());
    const wrote = await repository.saveAnalysis(theirs, trackId, {
      source: "serato",
      status: "NOT_ANALYSED",
      container: "mp3",
      sourceVersion: null,
      unparsed: [],
      beatGrid: [],
      cues: [],
    });
    expect(wrote).toBe(false);
    expect((await tracks.getAnalysis(workspaceId, trackId)).cues).toHaveLength(3);
    expect(await db().marker.count({ where: { workspaceId: theirs } })).toBe(0);
  });

  it("keeps two workspaces' reads of the same file apart", async () => {
    // One machine, one file, two workspaces that each imported it.
    const theirs = (await seedWorkspace(db(), "Theirs")).workspaceId;
    put("Music/analysed.mp3", buildSeratoMp3(ANALYSED));
    await imports.applyManifests(workspaceId, [local("Music/analysed.mp3")]);
    await imports.applyManifests(theirs, [local("Music/analysed.mp3")]);

    const mine = await tracks.getAnalysis(workspaceId, await trackIdFor("Music/analysed.mp3"));
    const other = await tracks.getAnalysis(theirs, await trackIdFor("Music/analysed.mp3", theirs));

    expect(mine.cues).toHaveLength(3);
    expect(other.cues).toHaveLength(3);
    const mineIds = new Set(mine.cues.map((cue) => cue.id));
    expect(other.cues.some((cue) => mineIds.has(cue.id))).toBe(false);
  });

  it("records a file Serato has not analysed as not analysed, and the import succeeds", async () => {
    put("Music/untouched.mp3", buildUntaggedMp3());

    const counts = await imports.applyManifests(workspaceId, [local("Music/untouched.mp3")]);
    const analysis = await tracks.getAnalysis(workspaceId, await trackIdFor("Music/untouched.mp3"));

    expect(counts).toMatchObject({ tracksCreated: 1, filesMissing: 0 });
    expect(analysis).toMatchObject({
      status: "not_analysed",
      source: "serato",
      beatGrid: [],
      cues: [],
    });
  });

  it("records a container it does not read as unsupported", async () => {
    put("Music/lossless.flac", buildSeratoMp3(ANALYSED));

    await imports.applyManifests(workspaceId, [local("Music/lossless.flac", { fileType: "flac" })]);
    const analysis = await tracks.getAnalysis(workspaceId, await trackIdFor("Music/lossless.flac"));

    expect(analysis).toMatchObject({ status: "unsupported", beatGrid: [], cues: [] });
  });

  it("reports a track whose file was never looked inside as not read", async () => {
    // A file that is not on the disk, and a streaming entry with no file.
    await imports.applyManifests(workspaceId, [
      local("Music/absent.mp3"),
      local("unused", {
        filePath: null,
        location: "streaming",
        fileType: "streaming",
        title: "Streamed",
        streamingProvider: "spotify",
        streamingId: "56GaYWGPrKJt6e6SGKKiUD",
      }),
    ]);
    const streamed = await db().track.findFirstOrThrow({ where: { workspaceId, title: "Streamed" } });

    for (const trackId of [await trackIdFor("Music/absent.mp3"), streamed.id]) {
      expect(await tracks.getAnalysis(workspaceId, trackId)).toEqual({
        trackId,
        status: "not_read",
        source: null,
        sourceVersion: null,
        readAt: null,
        beatGrid: [],
        cues: [],
        unparsed: [],
      });
    }
    expect(await db().audioAnalysis.count({ where: { workspaceId } })).toBe(0);
  });

  describe("on a re-import", () => {
    it("does not duplicate anything", async () => {
      put("Music/analysed.mp3", buildSeratoMp3(ANALYSED));
      for (let run = 0; run < 3; run += 1) {
        await imports.applyManifests(workspaceId, [local("Music/analysed.mp3")]);
      }

      expect(await db().audioAnalysis.count({ where: { workspaceId } })).toBe(1);
      expect(await db().beatGridMarker.count()).toBe(1);
      expect(await db().marker.count({ where: { workspaceId } })).toBe(3);
    });

    it("keeps each cue's id, so something that points at a cue still does", async () => {
      put("Music/analysed.mp3", buildSeratoMp3(ANALYSED));
      await imports.applyManifests(workspaceId, [local("Music/analysed.mp3")]);
      const trackId = await trackIdFor("Music/analysed.mp3");
      const before = await tracks.getAnalysis(workspaceId, trackId);

      await imports.applyManifests(workspaceId, [local("Music/analysed.mp3")]);
      const after = await tracks.getAnalysis(workspaceId, trackId);

      expect(after.cues.map((cue) => [cue.slot, cue.id])).toEqual(
        before.cues.map((cue) => [cue.slot, cue.id]),
      );
    });

    it("follows what the DJ changed in Serato: moved, renamed, added and removed cues", async () => {
      put("Music/analysed.mp3", buildSeratoMp3(ANALYSED));
      await imports.applyManifests(workspaceId, [local("Music/analysed.mp3")]);
      const trackId = await trackIdFor("Music/analysed.mp3");
      const before = await tracks.getAnalysis(workspaceId, trackId);

      put(
        "Music/analysed.mp3",
        buildSeratoMp3({
          ...ANALYSED,
          // Re-gridded a beat later, at a different tempo.
          beatGrid: [{ positionSeconds: 1, bpm: 124 }],
          markers2: [
            cueEntry({ index: 0, positionMs: 1000, color: "#cc0000", name: "Start" }), // moved, renamed
            // pad 1 deleted
            cueEntry({ index: 4, positionMs: 64_750, color: "#00cc00", name: "Drop" }), // untouched
            cueEntry({ index: 7, positionMs: 120_000, color: "#8800cc" }), // new
          ],
        }),
      );
      await imports.applyManifests(workspaceId, [local("Music/analysed.mp3")]);
      const after = await tracks.getAnalysis(workspaceId, trackId);

      expect(after.beatGrid).toEqual([{ positionMs: 1000, bpm: 124, beatsUntilNext: null }]);
      expect(after.cues.map((cue) => [cue.slot, cue.positionMs, cue.name])).toEqual([
        [0, 1000, "Start"],
        [4, 64_750, "Drop"],
        [7, 120_000, null],
      ]);
      // The moved cue is the same marker, re-placed on the new grid.
      expect(after.cues[0]?.id).toBe(before.cues[0]?.id);
      expect(after.cues[0]?.musicalPosition).toEqual({ bar: 1, beat: 1, fraction: 0 });
      expect(await db().marker.count({ where: { workspaceId } })).toBe(3);
    });

    it("clears the grid and cues of a file whose Serato tags are gone", async () => {
      put("Music/analysed.mp3", buildSeratoMp3(ANALYSED));
      await imports.applyManifests(workspaceId, [local("Music/analysed.mp3")]);

      // The file was replaced with a fresh copy Serato has not seen.
      put("Music/analysed.mp3", buildUntaggedMp3());
      await imports.applyManifests(workspaceId, [local("Music/analysed.mp3")]);
      const analysis = await tracks.getAnalysis(workspaceId, await trackIdFor("Music/analysed.mp3"));

      expect(analysis).toMatchObject({ status: "not_analysed", beatGrid: [], cues: [] });
      expect(await db().marker.count({ where: { workspaceId } })).toBe(0);
      expect(await db().beatGridMarker.count()).toBe(0);
    });

    it("keeps what it read when the file has since gone missing", async () => {
      const path = put("Music/analysed.mp3", buildSeratoMp3(ANALYSED));
      await imports.applyManifests(workspaceId, [local("Music/analysed.mp3")]);
      const trackId = await trackIdFor("Music/analysed.mp3");

      // The drive was unplugged.
      rmSync(path);
      const counts = await imports.applyManifests(workspaceId, [local("Music/analysed.mp3")]);
      const analysis = await tracks.getAnalysis(workspaceId, trackId);

      expect(counts).toMatchObject({ filesMissing: 1 });
      expect(analysis).toMatchObject({ status: "analysed" });
      expect(analysis.cues).toHaveLength(3);
      expect(analysis.beatGrid).toHaveLength(1);
    });

    it("keeps what it read when the file can no longer be read", async () => {
      put("Music/analysed.mp3", buildSeratoMp3(ANALYSED));
      await imports.applyManifests(workspaceId, [local("Music/analysed.mp3")]);
      const trackId = await trackIdFor("Music/analysed.mp3");

      // A failed read is not evidence the cue points are gone.
      const wrote = await new ImportRepository(db()).saveAnalysis(workspaceId, trackId, {
        source: "serato",
        status: "UNREADABLE",
        container: null,
        sourceVersion: null,
        unparsed: [],
        beatGrid: [],
        cues: [],
      });
      const analysis = await tracks.getAnalysis(workspaceId, trackId);

      expect(wrote).toBe(true);
      expect(analysis).toMatchObject({ status: "analysed", sourceVersion: "2.1" });
      expect(analysis.cues).toHaveLength(3);
    });
  });

  it("records an unreadable file as that when nothing was read before", async () => {
    // Named .aif and not an AIFF: there, and not what it says it is.
    put("Music/broken.aif", buildSeratoMp3(ANALYSED));

    await imports.applyManifests(workspaceId, [local("Music/broken.aif", { fileType: "aif" })]);
    const analysis = await tracks.getAnalysis(workspaceId, await trackIdFor("Music/broken.aif"));

    expect(analysis).toMatchObject({ status: "unreadable", beatGrid: [], cues: [] });
  });

  it("removes a track's grid and cues with the track", async () => {
    put("Music/analysed.mp3", buildSeratoMp3(ANALYSED));
    await imports.applyManifests(workspaceId, [local("Music/analysed.mp3")]);

    await db().track.delete({ where: { id: await trackIdFor("Music/analysed.mp3") } });

    expect(await db().audioAnalysis.count()).toBe(0);
    expect(await db().beatGridMarker.count()).toBe(0);
    expect(await db().marker.count()).toBe(0);
  });

  it("enforces what the migration promises, for a writer that is not the import", async () => {
    put("Music/analysed.mp3", buildSeratoMp3(ANALYSED));
    await imports.applyManifests(workspaceId, [local("Music/analysed.mp3")]);
    const marker = await db().marker.findFirstOrThrow({ where: { workspaceId, slot: 0 } });
    const gridMarker = await db().beatGridMarker.findFirstOrThrow();

    // A position before the start of the audio, half a musical position, a
    // colour that is not one, and a tempo of zero.
    await expect(db().marker.update({ where: { id: marker.id }, data: { positionMs: -1 } })).rejects.toThrow();
    await expect(db().marker.update({ where: { id: marker.id }, data: { beat: null } })).rejects.toThrow();
    await expect(db().marker.update({ where: { id: marker.id }, data: { color: "red" } })).rejects.toThrow();
    await expect(
      db().beatGridMarker.update({ where: { id: gridMarker.id }, data: { bpm: 0 } }),
    ).rejects.toThrow();
  });

  it("leaves the audio file exactly as it was", async () => {
    // Plan §12.4: a read-only import cannot mutate what it reads. Checked here
    // through the whole import, not only through the reader.
    const path = put("Music/analysed.mp3", buildSeratoMp3(ANALYSED));
    const digest = () => createHash("sha256").update(readFileSync(path)).digest("hex");
    const before = { sha256: digest(), stats: statSync(path) };

    await imports.applyManifests(workspaceId, [local("Music/analysed.mp3")]);
    await imports.applyManifests(workspaceId, [local("Music/analysed.mp3")]);

    const after = { sha256: digest(), stats: statSync(path) };
    expect(after.sha256).toBe(before.sha256);
    expect(after.stats.size).toBe(before.stats.size);
    expect(after.stats.mtimeMs).toBe(before.stats.mtimeMs);
  });
});
