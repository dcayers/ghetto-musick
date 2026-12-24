import { describe, expect, it, beforeEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serializeRecords, type SeratoRecord, type SeratoTrackManifest } from "@flowgraph/serato";

import { useDatabase, seedWorkspace } from "../testing/harness.js";
import { ImportRepository } from "./import.repository.js";
import { ImportService } from "./import.service.js";
import { LocalSeratoSource } from "./serato-source.js";

/**
 * Import idempotency against the constraints that actually enforce it.
 *
 * `import.service.test.ts` proves the matching logic with an in-memory
 * repository, which is the right place for the branching. What it cannot see
 * is the database: whether the unique indexes exist in the *migration*,
 * whether Postgres treats their nulls the way the schema comment claims, and
 * whether a second run collides instead of updating.
 *
 * §12.4 makes this an acceptance gate — "re-import is idempotent" — and the
 * failure mode is a DJ's library silently doubling.
 */

const stubSource = { discoverRoots: () => [], scan: () => ({ root: "/x", tracks: [] }) };

const local = (over: Partial<SeratoTrackManifest> = {}): SeratoTrackManifest => ({
  filePath: "Users/dj/Music/Awake.mp3",
  location: "file",
  fileType: "mp3",
  title: "Awake",
  artist: "Solomun",
  album: null,
  genre: "Melodic House",
  bpm: 124,
  key: "6A",
  durationSeconds: 508,
  streamingProvider: null,
  streamingId: null,
  ...over,
});

const streaming = (over: Partial<SeratoTrackManifest> = {}): SeratoTrackManifest =>
  local({
    filePath: null,
    location: "streaming",
    fileType: "streaming",
    streamingProvider: "spotify",
    streamingId: "56GaYWGPrKJt6e6SGKKiUD",
    ...over,
  });

describe("Serato import", () => {
  const db = useDatabase();

  let workspaceId: string;
  let service: ImportService;

  beforeEach(async () => {
    workspaceId = (await seedWorkspace(db())).workspaceId;
    // A volume root nothing resolves under, so the file facts are consistent
    // wherever this runs.
    service = new ImportService(new ImportRepository(db()), stubSource, ["/nonexistent"]);
  });

  const titles = async (): Promise<string[]> =>
    (await db().track.findMany({ where: { workspaceId }, orderBy: { title: "asc" } })).map(
      (track) => track.title,
    );

  it("creates tracks and file rows on a first run", async () => {
    const counts = await service.applyManifests(workspaceId, [local(), streaming()]);

    expect(counts).toMatchObject({ tracksSeen: 2, tracksCreated: 2, streamingSeen: 1 });
    expect(await db().track.count({ where: { workspaceId } })).toBe(2);
    // Only the local entry gets a file row; streaming is a state, not a
    // broken local file.
    expect(await db().localFile.count({ where: { workspaceId } })).toBe(1);
  });

  it("updates instead of duplicating on a re-run", async () => {
    const manifests = [local(), streaming()];
    await service.applyManifests(workspaceId, manifests);
    const second = await service.applyManifests(workspaceId, manifests);

    expect(second).toMatchObject({ tracksCreated: 0, tracksUpdated: 2 });
    expect(await db().track.count({ where: { workspaceId } })).toBe(2);
  });

  it("survives many re-runs without growing", async () => {
    const manifests = [local(), streaming()];
    for (let run = 0; run < 5; run += 1) {
      await service.applyManifests(workspaceId, manifests);
    }

    expect(await db().track.count({ where: { workspaceId } })).toBe(2);
    expect(await db().localFile.count({ where: { workspaceId } })).toBe(1);
  });

  it("refreshes metadata Serato re-analysed", async () => {
    await service.applyManifests(workspaceId, [local({ bpm: 124, genre: "House" })]);
    await service.applyManifests(workspaceId, [local({ bpm: 126, genre: "Techno" })]);

    const track = await db().track.findFirstOrThrow({ where: { workspaceId } });
    expect(Number(track.importedBpm)).toBe(126);
    expect(track.genre).toBe("Techno");
  });

  it("stores a key as its Camelot code, however Serato wrote it", async () => {
    // The column holds Camelot codes; the library sorts, filters and labels
    // it as one. Serato hands over whatever is in the tag.
    await service.applyManifests(workspaceId, [
      local({ title: "Musical", key: "Em" }),
      streaming({ title: "Streaming", key: "F#m" }),
    ]);

    const stored = await db().track.findMany({ where: { workspaceId }, orderBy: { title: "asc" } });
    expect(stored.map((track) => [track.title, track.importedKeySignature])).toEqual([
      ["Musical", "9A"],
      ["Streaming", "11A"],
    ]);
  });

  it("repairs a row that still holds the key as Serato wrote it", async () => {
    // What an import before this conversion left behind.
    await service.applyManifests(workspaceId, [local({ key: "Em" })]);
    await db().track.updateMany({ where: { workspaceId }, data: { importedKeySignature: "Em" } });

    await service.applyManifests(workspaceId, [local({ key: "Em" })]);

    const track = await db().track.findFirstOrThrow({ where: { workspaceId } });
    expect(track.importedKeySignature).toBe("9A");
  });

  it("leaves the user's own work alone across a re-import", async () => {
    // The reason anyone would press the button twice. An import that reset
    // tags is one you learn not to run.
    await service.applyManifests(workspaceId, [local()]);
    const before = await db().track.findFirstOrThrow({ where: { workspaceId } });
    await db().track.update({
      where: { id: before.id },
      data: { tags: ["opener", "peak"], energy: 4 },
    });

    await service.applyManifests(workspaceId, [local({ bpm: 130 })]);

    const after = await db().track.findFirstOrThrow({ where: { workspaceId } });
    expect(after.tags).toEqual(["opener", "peak"]);
    // The energy rating is the user's, and Serato has no opinion on it.
    expect(after.energy).toBe(4);
    expect(Number(after.importedBpm)).toBe(130);
  });

  describe("a field Serato has no value for", () => {
    // A null in a manifest is Serato saying nothing. The Spotify import
    // (ADR-0013) fills a streaming track's album and length, and a re-import
    // that wrote the manifest's nulls back would empty them every time.
    // Against the database because the rule is which columns the UPDATE
    // names, and only Postgres can say what a statement left alone.
    const kinds = [
      ["streaming", streaming],
      ["local-file", local],
    ] as const;

    const onlyTrack = () => db().track.findFirstOrThrow({ where: { workspaceId } });

    it.each(kinds)(
      "keeps a %s track's album and length when the manifest has neither",
      async (_kind, entry) => {
        const bare = entry({ album: null, durationSeconds: null });
        await service.applyManifests(workspaceId, [bare]);
        const created = await onlyTrack();
        // What another source leaves behind on the row.
        await db().track.update({
          where: { id: created.id },
          data: { album: "Nobody Is Not Loved", durationSeconds: 508 },
        });

        const counts = await service.applyManifests(workspaceId, [bare]);

        expect(counts).toMatchObject({ tracksCreated: 0, tracksUpdated: 1 });
        expect(await onlyTrack()).toMatchObject({
          id: created.id,
          album: "Nobody Is Not Loved",
          durationSeconds: 508,
        });
      },
    );

    it.each(kinds)(
      "still replaces a %s track's album and length when the manifest has them",
      async (_kind, entry) => {
        await service.applyManifests(workspaceId, [entry({ album: null, durationSeconds: null })]);
        const created = await onlyTrack();
        await db().track.update({
          where: { id: created.id },
          data: { album: "Nobody Is Not Loved", durationSeconds: 508 },
        });

        // Serato outranks whoever filled these (§4.1), so its value lands.
        await service.applyManifests(workspaceId, [
          entry({ album: "Nobody Is Not Loved (Remixes)", durationSeconds: 431 }),
        ]);

        expect(await onlyTrack()).toMatchObject({
          id: created.id,
          album: "Nobody Is Not Loved (Remixes)",
          durationSeconds: 431,
        });
      },
    );

    it.each(kinds)(
      "keeps a %s track's tempo, key and genre when Serato stops reporting them",
      async (_kind, entry) => {
        // A manifest with no tempo is not a measurement of no tempo.
        await service.applyManifests(workspaceId, [
          entry({ bpm: 124, key: "6A", genre: "Melodic House", album: "Nobody", durationSeconds: 508 }),
        ]);

        await service.applyManifests(workspaceId, [
          entry({ bpm: null, key: null, genre: null, album: null, durationSeconds: null }),
        ]);

        const track = await onlyTrack();
        expect(track).toMatchObject({
          importedKeySignature: "6A",
          genre: "Melodic House",
          album: "Nobody",
          durationSeconds: 508,
        });
        expect(Number(track.importedBpm)).toBe(124);
      },
    );

    it("decides each field on its own", async () => {
      await service.applyManifests(workspaceId, [
        local({ bpm: 124, key: "6A", genre: "Melodic House", album: "Nobody", durationSeconds: 508 }),
      ]);

      await service.applyManifests(workspaceId, [
        local({ bpm: 126, key: null, genre: "Techno", album: null, durationSeconds: 510 }),
      ]);

      const track = await onlyTrack();
      expect(track).toMatchObject({
        // Reported this time, so replaced.
        genre: "Techno",
        durationSeconds: 510,
        // Not reported this time, so kept.
        importedKeySignature: "6A",
        album: "Nobody",
      });
      expect(Number(track.importedBpm)).toBe(126);
    });

    it("keeps the provider id of a streaming track matched on title and artist", async () => {
      // An entry whose id could not be read still finds its row, by title
      // and artist. Writing its missing id back would cut the row loose from
      // Spotify, and the next Spotify import would add the track a second time.
      await service.applyManifests(workspaceId, [streaming()]);

      const counts = await service.applyManifests(workspaceId, [
        streaming({ streamingProvider: null, streamingId: null }),
      ]);

      expect(counts).toMatchObject({ tracksCreated: 0, tracksUpdated: 1 });
      expect(await onlyTrack()).toMatchObject({
        sourceProvider: "spotify",
        sourceExternalId: "56GaYWGPrKJt6e6SGKKiUD",
      });
    });

    it("keeps what was known about a file that has gone missing", async () => {
      // An unplugged drive. The file is recorded as missing; its type, size
      // and modified time are what was last seen, not nothing.
      const volume = mkdtempSync(join(tmpdir(), "flowgraph-volume-"));
      try {
        const onVolume = new ImportService(new ImportRepository(db()), stubSource, [volume]);
        const path = join(volume, "Music", "Awake.mp3");
        mkdirSync(join(volume, "Music"));
        // Not audio: the import only stats it, and nothing here reads inside.
        writeFileSync(path, "twelve bytes");

        await onVolume.applyManifests(workspaceId, [local({ filePath: "Music/Awake.mp3" })]);
        const seen = await db().localFile.findFirstOrThrow({ where: { workspaceId } });
        expect(seen).toMatchObject({ missing: false, fileType: "mp3", sizeBytes: 12n });
        expect(seen.fileModifiedAt).not.toBeNull();

        rmSync(path);
        const counts = await onVolume.applyManifests(workspaceId, [
          local({ filePath: "Music/Awake.mp3", fileType: null }),
        ]);

        expect(counts).toMatchObject({ tracksUpdated: 1, filesMissing: 1 });
        const gone = await db().localFile.findFirstOrThrow({ where: { workspaceId } });
        expect(gone).toMatchObject({
          id: seen.id,
          missing: true,
          fileType: "mp3",
          sizeBytes: 12n,
        });
        expect(gone.fileModifiedAt).toEqual(seen.fileModifiedAt);

        // And when the drive is back with a different file, that is what
        // the row says.
        writeFileSync(path, "twenty-two bytes, now.");
        await onVolume.applyManifests(workspaceId, [local({ filePath: "Music/Awake.mp3" })]);

        expect(await db().localFile.findFirstOrThrow({ where: { workspaceId } })).toMatchObject({
          id: seen.id,
          missing: false,
          sizeBytes: 22n,
        });
      } finally {
        rmSync(volume, { recursive: true, force: true });
      }
    });
  });

  it("matches a streaming entry on its provider id after a retitle", async () => {
    await service.applyManifests(workspaceId, [streaming({ title: "Locket" })]);
    await service.applyManifests(workspaceId, [streaming({ title: "Locket [E]" })]);

    expect(await titles()).toEqual(["Locket [E]"]);
  });

  it("keeps two recordings apart when only their titles agree", async () => {
    await service.applyManifests(workspaceId, [
      streaming({ streamingId: "aaa", title: "Hummingbird" }),
      streaming({ streamingId: "bbb", title: "Hummingbird" }),
    ]);

    expect(await db().track.count({ where: { workspaceId } })).toBe(2);
  });

  describe("recordings that share a title and artist", () => {
    // The test above has both recordings arrive in a first run, where there
    // is no stored row for either to be mistaken for. These start from a
    // library that already holds one. Against the database because what
    // matters is which row each statement wrote, and because the unique
    // index on the provider id is what a wrong answer here runs into.
    const hummingbird = (
      streamingId: string | null,
      over: Partial<SeratoTrackManifest> = {},
    ): SeratoTrackManifest =>
      streaming({
        title: "Hummingbird",
        streamingProvider: streamingId === null ? null : "spotify",
        streamingId,
        ...over,
      });

    /** Each stored track as its row, provider id and length, oldest first. */
    const stored = async () =>
      (
        await db().track.findMany({
          where: { workspaceId },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        })
      ).map((track) => ({
        id: track.id,
        sourceExternalId: track.sourceExternalId,
        durationSeconds: track.durationSeconds,
      }));

    it("adds a recording in a later run instead of writing it over the one stored", async () => {
      // `aaa` is stored. `bbb` then turns up with the same title and artist:
      // no row holds its id, and the one row with its title is `aaa`.
      const edit = hummingbird("aaa", { durationSeconds: 215 });
      const extended = hummingbird("bbb", { durationSeconds: 402 });

      await service.applyManifests(workspaceId, [edit]);
      const [first] = await stored();

      const counts = await service.applyManifests(workspaceId, [edit, extended]);

      expect(counts).toMatchObject({ tracksCreated: 1, tracksUpdated: 1 });
      expect(await stored()).toEqual([
        { id: first?.id, sourceExternalId: "aaa", durationSeconds: 215 },
        { id: expect.any(String), sourceExternalId: "bbb", durationSeconds: 402 },
      ]);
    });

    it("attaches an id learned later to the row first imported without one", async () => {
      await service.applyManifests(workspaceId, [hummingbird(null)]);
      const [first] = await stored();

      const counts = await service.applyManifests(workspaceId, [hummingbird("aaa")]);

      expect(counts).toMatchObject({ tracksCreated: 0, tracksUpdated: 1 });
      expect(await stored()).toEqual([
        { id: first?.id, sourceExternalId: "aaa", durationSeconds: 508 },
      ]);
      expect(await db().track.findFirstOrThrow({ where: { workspaceId } })).toMatchObject({
        sourceProvider: "spotify",
      });
    });

    it("gives a row with no id to one recording, not to both", async () => {
      // Either id could be the one this row never had, and the row can only
      // hold one. The first listed takes it and the second is added.
      const both = [
        hummingbird("aaa", { durationSeconds: 215 }),
        hummingbird("bbb", { durationSeconds: 402 }),
      ];
      await service.applyManifests(workspaceId, [hummingbird(null)]);
      const [first] = await stored();

      const counts = await service.applyManifests(workspaceId, both);

      expect(counts).toMatchObject({ tracksCreated: 1, tracksUpdated: 1 });
      const after = [
        { id: first?.id, sourceExternalId: "aaa", durationSeconds: 215 },
        { id: expect.any(String), sourceExternalId: "bbb", durationSeconds: 402 },
      ];
      expect(await stored()).toEqual(after);

      // Settled: the same library again finds each by its id.
      const again = await service.applyManifests(workspaceId, both);
      expect(again).toMatchObject({ tracksCreated: 0, tracksUpdated: 2 });
      expect(await stored()).toEqual(after);
    });

    it("leaves a row to the entry that names its id when another could take it first", async () => {
      // The entry with no id is listed first and would match this row on
      // title and artist. The entry with the row's own id is in the same
      // library, so the row is its, and the first entry is a track of its
      // own. Had the row gone to the first, the second would have had to be
      // inserted beside a row already holding its id.
      const library = [
        hummingbird(null, { durationSeconds: 402 }),
        hummingbird("aaa", { durationSeconds: 215 }),
      ];
      await service.applyManifests(workspaceId, [hummingbird("aaa", { durationSeconds: 214 })]);
      const [first] = await stored();

      const counts = await service.applyManifests(workspaceId, library);

      expect(counts).toMatchObject({ tracksCreated: 1, tracksUpdated: 1 });
      const after = [
        { id: first?.id, sourceExternalId: "aaa", durationSeconds: 215 },
        { id: expect.any(String), sourceExternalId: null, durationSeconds: 402 },
      ];
      expect(await stored()).toEqual(after);

      // Settled: the entry with no id finds the row it made, not the other.
      const again = await service.applyManifests(workspaceId, library);
      expect(again).toMatchObject({ tracksCreated: 0, tracksUpdated: 2 });
      expect(await stored()).toEqual(after);
    });
  });

  it("treats null provider identities as distinct, as the unique index assumes", async () => {
    // The migration comment claims Postgres lets many rows share
    // (workspaceId, NULL, NULL) because nulls compare distinct. If that were
    // wrong, importing a second local track would violate the index.
    await service.applyManifests(workspaceId, [
      local({ filePath: "Users/dj/A.mp3", title: "A" }),
      local({ filePath: "Users/dj/B.mp3", title: "B" }),
      local({ filePath: "Users/dj/C.mp3", title: "C" }),
    ]);

    const tracks = await db().track.findMany({ where: { workspaceId } });
    expect(tracks).toHaveLength(3);
    expect(tracks.every((track) => track.sourceExternalId === null)).toBe(true);
  });

  it("stops one workspace's import from colliding with another's identical library", async () => {
    // The unique indexes are per workspace. Two DJs importing the same
    // Spotify track must not fight over one row.
    const other = (await seedWorkspace(db(), "Other")).workspaceId;

    await service.applyManifests(workspaceId, [local(), streaming()]);
    await service.applyManifests(other, [local(), streaming()]);

    expect(await db().track.count({ where: { workspaceId } })).toBe(2);
    expect(await db().track.count({ where: { workspaceId: other } })).toBe(2);
  });

  it("records a run with counts that match what landed", async () => {
    const repository = new ImportRepository(db());
    const service = new ImportService(
      repository,
      {
        discoverRoots: () => [],
        scan: () => ({ root: "/Users/dj/Music/_Serato_", tracks: [local(), streaming()] }),
      },
      ["/nonexistent"],
    );

    const run = await service.importSerato(workspaceId, undefined);

    expect(run).toMatchObject({
      status: "SUCCEEDED",
      tracksSeen: 2,
      tracksCreated: 2,
      streamingSeen: 1,
    });
    expect(run.finishedAt).not.toBeNull();
    expect(await db().track.count({ where: { workspaceId } })).toBe(2);
  });

  it("keeps one row for a streaming track that moves from Serato's metadata into its database", async () => {
    // Serato lists a streaming track in `database V2` only some of the time;
    // its metadata file stays. An import between the two states must update
    // the row the first one made, not add a second (ADR-0010, "S1 addendum").
    const dir = mkdtempSync(join(tmpdir(), "flowgraph-import-"));
    try {
      const root = join(dir, "_Serato_");
      const spotify = join(root, "Metadata", "Spotify");
      mkdirSync(spotify, { recursive: true });

      const text = (tag: string, value: string): SeratoRecord => ({
        tag,
        value: { type: tag.startsWith("p") ? "path" : "text", value },
      });
      const entry = (children: SeratoRecord[]): SeratoRecord => ({
        tag: "otrk",
        value: { type: "container", children },
      });
      const writeDatabase = (entries: SeratoRecord[]): void => {
        writeFileSync(
          join(root, "database V2"),
          serializeRecords([text("vrsn", "2.0/Serato Scratch LIVE Database"), ...entries]),
        );
      };

      const localEntry = entry([
        text("ttyp", "mp3"),
        text("pfil", "Users/dj/Music/Awake.mp3"),
        text("tsng", "Awake"),
        text("tart", "Solomun"),
      ]);

      writeDatabase([localEntry]);
      writeFileSync(
        join(spotify, "56GaYWGPrKJt6e6SGKKiUD.xml"),
        "<SSLMetadata><Name>Locket</Name><Artist>AUDREY NUNA</Artist>" +
          "<Length>01:45.00</Length><BPM>144.00</BPM><Key>9B</Key></SSLMetadata>",
      );

      const service = new ImportService(
        new ImportRepository(db()),
        new LocalSeratoSource(join(dir, "home"), [root]),
        ["/nonexistent"],
      );

      const first = await service.importSerato(workspaceId, undefined);
      expect(first).toMatchObject({
        status: "SUCCEEDED",
        tracksSeen: 2,
        tracksCreated: 2,
        streamingSeen: 1,
      });

      const cached = await db().track.findFirstOrThrow({
        where: { workspaceId, sourceExternalId: "56GaYWGPrKJt6e6SGKKiUD" },
      });
      expect(cached).toMatchObject({ title: "Locket", sourceProvider: "spotify", importedKeySignature: "9B" });
      expect(Number(cached.importedBpm)).toBe(144);
      expect(cached.durationSeconds).toBe(105);

      // Serato now lists the track itself, retitled and a second longer.
      writeDatabase([
        localEntry,
        entry([
          text("ttyp", "streaming"),
          text("pfil", "56GaYWGPrKJt6e6SGKKiUD.spotify"),
          text("tsng", "Locket [E]"),
          text("tart", "AUDREY NUNA"),
          text("tbpm", "144.00"),
          text("tkey", "9B"),
          text("tlen", "1:45.74"),
        ]),
      ]);

      const second = await service.importSerato(workspaceId, undefined);
      expect(second).toMatchObject({ tracksSeen: 2, tracksCreated: 0, tracksUpdated: 2 });

      expect(await titles()).toEqual(["Awake", "Locket [E]"]);
      const listed = await db().track.findFirstOrThrow({
        where: { workspaceId, sourceExternalId: "56GaYWGPrKJt6e6SGKKiUD" },
      });
      expect(listed.id).toBe(cached.id);
      expect(listed.durationSeconds).toBe(106);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("marks a run failed and keeps no path in the stored message", async () => {
    // §12.2 keeps absolute paths out of anything read back later, and a failed
    // run's message is shown in the UI.
    const repository = new ImportRepository(db());
    const exploding = {
      discoverRoots: () => [],
      scan: () => ({ root: "/Users/dj/Music/_Serato_", tracks: [] }),
    };
    const service = new ImportService(repository, exploding, ["/nonexistent"]);

    // Force a failure after the run row exists.
    const original = service.applyManifests.bind(service);
    service.applyManifests = async () => {
      throw new Error("boom reading /Users/dewaun/Music/_Serato_/database V2");
    };

    await expect(service.importSerato(workspaceId, undefined)).rejects.toThrow();
    service.applyManifests = original;

    const [run] = await repository.listRuns(workspaceId, 10);
    expect(run?.status).toBe("FAILED");
    expect(run?.error).not.toContain("/Users/");
    expect(run?.error).toContain("[path]");
  });
});
