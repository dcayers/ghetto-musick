import { describe, expect, it, vi } from "vitest";
import type { SeratoTrackManifest } from "@flowgraph/serato";

import { ImportService } from "./import.service.js";
import {
  externalKey,
  streamingKey,
  withoutNulls,
  type ImportRepository,
} from "./import.repository.js";

/**
 * These tests are about one guarantee: **re-import is idempotent** (§12.4).
 *
 * That guarantee is invisible in a single run and expensive to discover
 * manually — you find out you got it wrong when a DJ's library has doubled.
 * The repository is faked in memory rather than mocked call-by-call, so the
 * assertions are about the resulting library rather than about which methods
 * were called in which order.
 */

interface FakeTrack {
  id: string;
  title: string;
  artist: string;
  importedBpm: number | null;
  importedKeySignature: string | null;
  genre: string | null;
  durationSeconds: number | null;
  sourceProvider: string | null;
  sourceExternalId: string | null;
  hasFile: boolean;
}

function fakeRepository() {
  const tracks = new Map<string, FakeTrack>();
  const filesByHash = new Map<string, { trackId: string; missing: boolean }>();
  let nextId = 1;

  const repository = {
    startRun: vi.fn(async (_workspaceId: string, root: string) => ({
      id: "run-1",
      root,
    })),
    finishRun: vi.fn(async () => null),
    failRun: vi.fn(async () => undefined),
    findRun: vi.fn(async () => null),
    listRuns: vi.fn(async () => []),

    localFilesByHash: vi.fn(async () => new Map(filesByHash)),

    streamingTrackIndex: vi.fn(async () => {
      const byExternalId = new Map<string, FakeTrack>();
      const byTitleArtist = new Map<string, FakeTrack[]>();
      // As the real one does: every row under its title, oldest first. A map
      // iterates in the order its rows were created. Each row is a copy, so
      // the index stays what it was when read, as a query result would.
      for (const stored of tracks.values()) {
        if (stored.hasFile) continue;
        const track = { ...stored };
        if (track.sourceProvider && track.sourceExternalId) {
          byExternalId.set(externalKey(track.sourceProvider, track.sourceExternalId), track);
        }
        const key = streamingKey(track.title, track.artist);
        byTitleArtist.set(key, [...(byTitleArtist.get(key) ?? []), track]);
      }
      return { byExternalId, byTitleArtist };
    }),

    createTrackWithFile: vi.fn(async (_workspaceId, track, file) => {
      const id = `track-${nextId++}`;
      tracks.set(id, { id, ...track, hasFile: file !== null });
      if (file) filesByHash.set(file.canonicalPathHash, { trackId: id, missing: file.missing });
      return { id };
    }),

    updateTrackWithFile: vi.fn(async (_workspaceId, trackId, track, file) => {
      const existing = tracks.get(trackId);
      // As the real one does: a field the manifest has no value for is not
      // written, so it cannot erase the one that is stored.
      if (existing) tracks.set(trackId, { ...existing, ...withoutNulls(track) });
      if (file) filesByHash.set(file.canonicalPathHash, { trackId, missing: file.missing });
    }),
  };

  return { repository: repository as unknown as ImportRepository, tracks, filesByHash };
}

/** A source whose `scan` never touches a disk. */
const stubSource = { discoverRoots: () => [], scan: () => ({ root: "/x", tracks: [] }) };

const manifest = (over: Partial<SeratoTrackManifest> = {}): SeratoTrackManifest => ({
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

/**
 * A volume root nothing resolves under, so every path is "missing".
 *
 * Deliberate: the identity and counting logic must be exercised without the
 * test depending on files existing on the machine running it.
 */
const service = (repository: ImportRepository) =>
  new ImportService(repository, stubSource, ["/nonexistent-volume"]);

describe("applyManifests", () => {
  it("creates a track and a file row for a local entry", async () => {
    const { repository, tracks, filesByHash } = fakeRepository();

    const counts = await service(repository).applyManifests("w1", [manifest()]);

    expect(counts).toMatchObject({ tracksSeen: 1, tracksCreated: 1, tracksUpdated: 0 });
    expect(tracks.size).toBe(1);
    expect(filesByHash.size).toBe(1);
  });

  it("updates rather than duplicating on a second run", async () => {
    // The guarantee. Without it a re-import doubles the library.
    const { repository, tracks } = fakeRepository();
    const manifests = [manifest(), manifest({ filePath: "Users/dj/Music/Opus.mp3", title: "Opus" })];

    await service(repository).applyManifests("w1", manifests);
    const second = await service(repository).applyManifests("w1", manifests);

    expect(second).toMatchObject({ tracksSeen: 2, tracksCreated: 0, tracksUpdated: 2 });
    expect(tracks.size).toBe(2);
  });

  it("refreshes changed metadata on re-import", async () => {
    // Serato wins for DJ metadata (§4.3), so a re-analysed tempo must land.
    const { repository, tracks } = fakeRepository();

    await service(repository).applyManifests("w1", [manifest({ bpm: 124 })]);
    await service(repository).applyManifests("w1", [manifest({ bpm: 126, genre: "Techno" })]);

    const [track] = [...tracks.values()];
    expect(track?.importedBpm).toBe(126);
    expect(track?.genre).toBe("Techno");
  });

  it("stores a key as its Camelot code, however Serato wrote it", async () => {
    // Serato hands over what is in the tag. The library sorts, filters and
    // labels the stored key as a Camelot code, so "Em" must not reach it.
    const { repository, tracks } = fakeRepository();

    await service(repository).applyManifests("w1", [
      manifest({ filePath: "Users/dj/Music/a.mp3", title: "Musical", key: "Em" }),
      manifest({ filePath: "Users/dj/Music/b.mp3", title: "Spelled out", key: "F# minor" }),
      manifest({ filePath: "Users/dj/Music/c.mp3", title: "Camelot", key: "6A" }),
      manifest({ filePath: "Users/dj/Music/d.mp3", title: "Lower case", key: "6a" }),
    ]);

    const stored = new Map([...tracks.values()].map((track) => [track.title, track.importedKeySignature]));
    expect(stored).toEqual(
      new Map([
        ["Musical", "9A"],
        ["Spelled out", "11A"],
        ["Camelot", "6A"],
        ["Lower case", "6A"],
      ]),
    );
  });

  it("stores no key for one it cannot read", async () => {
    const { repository, tracks } = fakeRepository();

    await service(repository).applyManifests("w1", [manifest({ key: "off-key" })]);

    expect([...tracks.values()][0]?.importedKeySignature).toBeNull();
  });

  it("keeps the stored key when a later import brings one it cannot read", async () => {
    const { repository, tracks } = fakeRepository();

    await service(repository).applyManifests("w1", [manifest({ key: "Em" })]);
    await service(repository).applyManifests("w1", [manifest({ key: "off-key" })]);

    expect([...tracks.values()][0]?.importedKeySignature).toBe("9A");
  });

  it("treats a streaming entry as a track with no file", async () => {
    const { repository, tracks, filesByHash } = fakeRepository();

    const counts = await service(repository).applyManifests("w1", [
      manifest({ filePath: null, location: "streaming", fileType: "streaming" }),
    ]);

    expect(counts).toMatchObject({ streamingSeen: 1, tracksCreated: 1, filesMissing: 0 });
    expect(tracks.size).toBe(1);
    // No path means no file row — "streaming" is a state, not a broken local file.
    expect(filesByHash.size).toBe(0);
  });

  it("matches a streaming entry on title and artist across runs", async () => {
    const { repository, tracks } = fakeRepository();
    const streaming = manifest({ filePath: null, location: "streaming" });

    await service(repository).applyManifests("w1", [streaming]);
    const second = await service(repository).applyManifests("w1", [streaming]);

    expect(second).toMatchObject({ tracksCreated: 0, tracksUpdated: 1 });
    expect(tracks.size).toBe(1);
  });

  it("matches a streaming entry on its provider id, not its title", async () => {
    // Serato stores `56GaYWGPrKJt6e6SGKKiUD.spotify` in the path slot. The id
    // identifies one recording, so a retitle must not create a second track.
    const { repository, tracks } = fakeRepository();
    const spotify = manifest({
      filePath: null,
      location: "streaming",
      streamingProvider: "spotify",
      streamingId: "56GaYWGPrKJt6e6SGKKiUD",
    });

    await service(repository).applyManifests("w1", [spotify]);
    await service(repository).applyManifests("w1", [
      { ...spotify, title: "Locket (Explicit)" },
    ]);

    expect(tracks.size).toBe(1);
    expect([...tracks.values()][0]?.title).toBe("Locket (Explicit)");
  });

  it("keeps two recordings apart when only their titles agree", async () => {
    // The failure the id prevents: a radio edit and an extended mix share a
    // title and artist, and title matching would merge them into one track.
    const { repository, tracks } = fakeRepository();

    await service(repository).applyManifests("w1", [
      manifest({ filePath: null, streamingProvider: "spotify", streamingId: "aaa" }),
      manifest({ filePath: null, streamingProvider: "spotify", streamingId: "bbb" }),
    ]);

    expect(tracks.size).toBe(2);
  });

  describe("recordings that share a title and artist", () => {
    // A radio edit and an extended mix, say. The provider id is what tells
    // them apart, and title and artist is only ever a guess. The guess is
    // allowed when one side has no id to contradict it: an entry whose id
    // could not be read, or a row first imported without one. It is never
    // allowed to put one id's entry on another id's row.
    const streamed = (
      streamingId: string | null,
      over: Partial<SeratoTrackManifest> = {},
    ): SeratoTrackManifest =>
      manifest({
        filePath: null,
        location: "streaming",
        fileType: "streaming",
        title: "Hummingbird",
        artist: "Solomun",
        streamingProvider: streamingId === null ? null : "spotify",
        streamingId,
        ...over,
      });

    /** Each stored row as "<row>: <provider id> @ <tempo>", oldest first. */
    const rows = (tracks: Map<string, FakeTrack>): string[] =>
      [...tracks.values()].map(
        (track) => `${track.id}: ${track.sourceExternalId ?? "no id"} @ ${track.importedBpm}`,
      );

    it("adds a recording in a later run instead of writing it over the one stored", async () => {
      // The case the single-run test above cannot see. `aaa` is stored; when
      // `bbb` arrives no row holds its id, and the only row with its title
      // is another recording's.
      const { repository, tracks } = fakeRepository();
      const edit = streamed("aaa", { bpm: 124 });
      const extended = streamed("bbb", { bpm: 126 });

      await service(repository).applyManifests("w1", [edit]);
      const second = await service(repository).applyManifests("w1", [edit, extended]);

      expect(second).toMatchObject({ tracksCreated: 1, tracksUpdated: 1 });
      expect(rows(tracks)).toEqual(["track-1: aaa @ 124", "track-2: bbb @ 126"]);
    });

    it("attaches an id learned later to the row first imported without one", async () => {
      const { repository, tracks } = fakeRepository();

      await service(repository).applyManifests("w1", [streamed(null)]);
      const second = await service(repository).applyManifests("w1", [streamed("aaa")]);

      expect(second).toMatchObject({ tracksCreated: 0, tracksUpdated: 1 });
      expect(rows(tracks)).toEqual(["track-1: aaa @ 124"]);
    });

    it("matches an entry with no id to the row that holds one", async () => {
      // The id could not be read this time. The row is still the track, and
      // it keeps the id it has.
      const { repository, tracks } = fakeRepository();

      await service(repository).applyManifests("w1", [streamed("aaa")]);
      const second = await service(repository).applyManifests("w1", [streamed(null, { bpm: 126 })]);

      expect(second).toMatchObject({ tracksCreated: 0, tracksUpdated: 1 });
      expect(rows(tracks)).toEqual(["track-1: aaa @ 126"]);
    });

    it("gives a row with no id to one recording, not to both", async () => {
      // Both ids could be the one this row never had. The first listed takes
      // it; the second is a recording of its own, not a second write to the
      // same row.
      const { repository, tracks } = fakeRepository();
      const both = [streamed("aaa", { bpm: 124 }), streamed("bbb", { bpm: 126 })];

      await service(repository).applyManifests("w1", [streamed(null, { bpm: 120 })]);
      const second = await service(repository).applyManifests("w1", both);

      expect(second).toMatchObject({ tracksCreated: 1, tracksUpdated: 1 });
      expect(rows(tracks)).toEqual(["track-1: aaa @ 124", "track-2: bbb @ 126"]);

      // And it has settled: the same library again finds both by id.
      const third = await service(repository).applyManifests("w1", both);
      expect(third).toMatchObject({ tracksCreated: 0, tracksUpdated: 2 });
      expect(tracks.size).toBe(2);
    });

    it.each(["first", "last"])(
      "leaves a row with no id to the entry with no id, listed %s",
      async (position) => {
        // The entry with no id is the one that made this row. An entry with
        // an id, in the same library, is a different entry: it does not get
        // to take the row and send the first one looking for another.
        const { repository, tracks } = fakeRepository();
        const without = streamed(null, { bpm: 120 });
        const withId = streamed("aaa", { bpm: 124 });
        const library = position === "first" ? [without, withId] : [withId, without];

        await service(repository).applyManifests("w1", [streamed(null, { bpm: 118 })]);
        const second = await service(repository).applyManifests("w1", library);

        expect(second).toMatchObject({ tracksCreated: 1, tracksUpdated: 1 });
        expect(rows(tracks)).toEqual(["track-1: no id @ 120", "track-2: aaa @ 124"]);

        const third = await service(repository).applyManifests("w1", library);
        expect(third).toMatchObject({ tracksCreated: 0, tracksUpdated: 2 });
        expect(rows(tracks)).toEqual(["track-1: no id @ 120", "track-2: aaa @ 124"]);
      },
    );

    it.each(["first", "last"])(
      "leaves a row to the entry that names its id, listed %s",
      async (position) => {
        // An exact match outranks a guess wherever the two are in the list.
        // The entry with no id becomes a track of its own, and finds that
        // track, not this one, on the next run.
        const { repository, tracks } = fakeRepository();
        const without = streamed(null, { bpm: 120 });
        const withId = streamed("aaa", { bpm: 124 });
        const library = position === "first" ? [withId, without] : [without, withId];

        await service(repository).applyManifests("w1", [streamed("aaa", { bpm: 118 })]);
        const second = await service(repository).applyManifests("w1", library);

        expect(second).toMatchObject({ tracksCreated: 1, tracksUpdated: 1 });
        expect(rows(tracks)).toEqual(["track-1: aaa @ 124", "track-2: no id @ 120"]);

        const third = await service(repository).applyManifests("w1", library);
        expect(third).toMatchObject({ tracksCreated: 0, tracksUpdated: 2 });
        expect(rows(tracks)).toEqual(["track-1: aaa @ 124", "track-2: no id @ 120"]);
      },
    );

    it("makes the same guess every run when several rows hold the title", async () => {
      // Two recordings are stored and the library now lists the title with
      // no id. Either row could be meant; what matters is that it is the
      // same one each time, so no run adds a third.
      const { repository, tracks } = fakeRepository();
      await service(repository).applyManifests("w1", [
        streamed("aaa", { bpm: 124 }),
        streamed("bbb", { bpm: 126 }),
      ]);

      for (let run = 0; run < 3; run += 1) {
        const counts = await service(repository).applyManifests("w1", [
          streamed(null, { bpm: 120 }),
        ]);
        expect(counts).toMatchObject({ tracksCreated: 0, tracksUpdated: 1 });
      }

      expect(rows(tracks)).toEqual(["track-1: aaa @ 120", "track-2: bbb @ 126"]);
    });
  });

  it("records the provider identity so the next run can match on it", async () => {
    const { repository, tracks } = fakeRepository();

    await service(repository).applyManifests("w1", [
      manifest({ filePath: null, streamingProvider: "spotify", streamingId: "xyz" }),
    ]);

    const [track] = [...tracks.values()];
    expect(track?.sourceProvider).toBe("spotify");
    expect(track?.sourceExternalId).toBe("xyz");
  });

  it("leaves a local track's provider identity null", async () => {
    // A local file's identity is its path. Claiming a provider link that is
    // recorded nowhere would make the unique index reject unrelated tracks.
    const { repository, tracks } = fakeRepository();

    await service(repository).applyManifests("w1", [manifest()]);

    const [track] = [...tracks.values()];
    expect(track?.sourceProvider).toBeNull();
    expect(track?.sourceExternalId).toBeNull();
  });

  it("folds case when matching a streaming entry", async () => {
    const { repository, tracks } = fakeRepository();

    await service(repository).applyManifests("w1", [manifest({ filePath: null })]);
    await service(repository).applyManifests("w1", [
      manifest({ filePath: null, title: "AWAKE", artist: "solomun" }),
    ]);

    expect(tracks.size).toBe(1);
  });

  it("counts an unresolvable path as missing but still imports it", async () => {
    // The drive may simply be unplugged. Dropping the entry would silently
    // shrink the library; recording it missing is the honest answer.
    const { repository, tracks } = fakeRepository();

    const counts = await service(repository).applyManifests("w1", [manifest()]);

    expect(counts.filesMissing).toBe(1);
    expect(tracks.size).toBe(1);
  });

  it("collapses a path listed twice in one library", async () => {
    // The second occurrence cannot see the row the first just wrote, so
    // without this it inserts a duplicate the unique index then rejects.
    const { repository, tracks } = fakeRepository();

    const counts = await service(repository).applyManifests("w1", [manifest(), manifest()]);

    expect(counts).toMatchObject({ tracksSeen: 2, tracksCreated: 1 });
    expect(tracks.size).toBe(1);
  });

  it("collapses a streaming entry listed twice in one library", async () => {
    const { repository, tracks } = fakeRepository();
    const streaming = manifest({ filePath: null });

    await service(repository).applyManifests("w1", [streaming, streaming]);

    expect(tracks.size).toBe(1);
  });

  it("keeps local and streaming entries with the same title apart", async () => {
    // A path is stronger evidence than a title. Merging them would attach a
    // local file to a track that never had one.
    const { repository, tracks } = fakeRepository();

    await service(repository).applyManifests("w1", [
      manifest(),
      manifest({ filePath: null, location: "streaming" }),
    ]);

    expect(tracks.size).toBe(2);
  });

  it("reports every entry it saw, including the ones it merged", async () => {
    const { repository } = fakeRepository();

    const counts = await service(repository).applyManifests("w1", [
      manifest(),
      manifest(),
      manifest({ filePath: null }),
    ]);

    expect(counts.tracksSeen).toBe(3);
    expect(counts.tracksCreated).toBe(2);
  });

  it("imports an empty library without inventing a run", async () => {
    const { repository, tracks } = fakeRepository();

    const counts = await service(repository).applyManifests("w1", []);

    expect(counts).toEqual({
      tracksSeen: 0,
      tracksCreated: 0,
      tracksUpdated: 0,
      filesMissing: 0,
      streamingSeen: 0,
    });
    expect(tracks.size).toBe(0);
  });
});
