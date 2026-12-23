import { describe, expect, it } from "vitest";
import type { ImportRun } from "@flowgraph/db";

import type {
  NewSpotifyTrack,
  SpotifyImportCounts,
  SpotifyImportRepository,
  SpotifyTrackPatch,
  SpotifyTrackRow,
} from "./spotify-import.repository.js";
import type { SpotifyConnectionService } from "./spotify-connection.service.js";
import { SpotifyNotConnectedError } from "./spotify-connection.service.js";
import { SpotifyNotFoundError, type SpotifyEntry } from "./spotify-api.js";
import { metadataHash, planUpdate, SpotifyImportService } from "./spotify-import.service.js";
import { FakeSpotifyApi, trackEntry } from "./testing/fake-spotify-api.js";

/**
 * Two guarantees, and the tests are arranged around them.
 *
 * **Re-import is idempotent.** Importing a playlist twice, or two playlists
 * that share tracks, leaves one row per track (§13.4).
 *
 * **Spotify never overrules a better source.** A track Serato imported, or
 * one the DJ has since corrected, keeps every value it has; this import may
 * only fill what is empty (§4.1). The failure this guards against is silent:
 * a re-import that quietly renames a library.
 *
 * The repository is faked in memory, so the assertions are about the library
 * that results. `spotify.integration.test.ts` runs the same flows against
 * Postgres for the parts only a database can answer.
 */

interface FakeRow extends SpotifyTrackRow {
  bpm: number | null;
  keySignature: string | null;
  syncedAt: Date | null;
  version: number;
}

function fakeRepository() {
  const rows = new Map<string, FakeRow>();
  const runs: Array<Partial<ImportRun> & { id: string }> = [];
  let nextId = 1;
  let failWrites = false;

  const run = (over: Partial<ImportRun>): ImportRun =>
    ({
      id: "run",
      workspaceId: "w1",
      source: "spotify",
      root: "",
      status: "RUNNING",
      tracksSeen: 0,
      tracksCreated: 0,
      tracksUpdated: 0,
      filesMissing: 0,
      streamingSeen: 0,
      error: null,
      startedAt: new Date("2026-12-24T12:00:00Z"),
      finishedAt: null,
      ...over,
    }) as ImportRun;

  const repository = {
    async startRun(_workspaceId: string, reference: string) {
      const created = run({ id: `run-${runs.length + 1}`, root: reference });
      runs.push(created);
      return created;
    },
    async finishRun(_workspaceId: string, runId: string, counts: SpotifyImportCounts) {
      const index = runs.findIndex((entry) => entry.id === runId);
      const finished = run({
        ...runs[index],
        ...counts,
        status: "SUCCEEDED",
        finishedAt: new Date("2026-12-24T12:00:05Z"),
      });
      runs[index] = finished;
      return finished;
    },
    async failRun(_workspaceId: string, runId: string, error: string) {
      const index = runs.findIndex((entry) => entry.id === runId);
      runs[index] = run({ ...runs[index], status: "FAILED", error });
    },
    async findBySpotifyIds(_workspaceId: string, ids: readonly string[]) {
      return ids.flatMap((id) => rows.get(id) ?? []);
    },
    async createTracks(_workspaceId: string, tracks: readonly NewSpotifyTrack[], syncedAt: Date) {
      if (failWrites) throw new Error('duplicate key value "Secret Title" violates constraint');
      for (const track of tracks) {
        rows.set(track.externalId, {
          id: `track-${nextId++}`,
          sourceExternalId: track.externalId,
          title: track.title,
          artist: track.artist,
          album: track.album,
          durationSeconds: track.durationSeconds,
          sourceMetadataHash: track.metadataHash,
          deletedAt: null,
          bpm: null,
          keySignature: null,
          syncedAt,
          version: 1,
        });
      }
      return tracks.length;
    },
    async updateTrack(
      _workspaceId: string,
      trackId: string,
      patch: SpotifyTrackPatch,
      syncedAt: Date,
    ) {
      for (const [key, row] of rows) {
        if (row.id !== trackId) continue;
        const { metadataHash: hash, ...fields } = patch;
        rows.set(key, {
          ...row,
          ...fields,
          sourceMetadataHash: hash ?? row.sourceMetadataHash,
          syncedAt,
          version: row.version + 1,
        });
      }
    },
    async markSynced(_workspaceId: string, trackIds: readonly string[], syncedAt: Date) {
      for (const [key, row] of rows) {
        if (trackIds.includes(row.id)) rows.set(key, { ...row, syncedAt });
      }
    },
  };

  /** A row as the Serato import leaves one: provider id set, no Spotify hash. */
  const seedSeratoRow = (spotifyId: string, over: Partial<FakeRow> = {}) => {
    rows.set(spotifyId, {
      id: `track-${nextId++}`,
      sourceExternalId: spotifyId,
      title: "Serato Title",
      artist: "Serato Artist",
      album: null,
      durationSeconds: null,
      sourceMetadataHash: null,
      deletedAt: null,
      bpm: 124,
      keySignature: "8A",
      syncedAt: null,
      version: 1,
      ...over,
    });
  };

  return {
    repository: repository as unknown as SpotifyImportRepository,
    rows,
    runs,
    seedSeratoRow,
    failWrites: () => {
      failWrites = true;
    },
  };
}

/** A connection that is simply connected, with a fixed token the fake accepts. */
function connectedTo(spotify: FakeSpotifyApi): SpotifyConnectionService {
  spotify.accessTokens.add("token");
  return {
    withAccessToken: async <T>(_workspaceId: string, call: (token: string) => Promise<T>) =>
      call("token"),
  } as unknown as SpotifyConnectionService;
}

function setup() {
  const spotify = new FakeSpotifyApi();
  const fake = fakeRepository();
  const service = new SpotifyImportService(
    connectedTo(spotify),
    spotify,
    fake.repository,
    () => new Date("2026-12-24T12:00:00Z"),
  );
  return { service, spotify, ...fake };
}

describe("planUpdate", () => {
  const row = (over: Partial<SpotifyTrackRow> = {}): SpotifyTrackRow => ({
    id: "track-1",
    sourceExternalId: "sp1",
    title: "Night Drive",
    artist: "Ada Vale",
    album: "Low Sun",
    durationSeconds: 301,
    sourceMetadataHash: null,
    deletedAt: null,
    ...over,
  });
  const fromSpotify = {
    id: "sp1",
    title: "Night Drive (Remastered)",
    artist: "Ada Vale",
    album: "Low Sun (Deluxe)",
    durationSeconds: 302,
  };

  it("fills only what is empty on a row Spotify did not write", () => {
    const serato = row({ album: null, durationSeconds: null });

    expect(planUpdate(serato, fromSpotify)).toEqual({
      album: "Low Sun (Deluxe)",
      durationSeconds: 302,
    });
  });

  it("writes nothing when that row has every field", () => {
    // Different title, album and length on Spotify's side — and none of it
    // lands, because Serato's values outrank them.
    expect(planUpdate(row(), fromSpotify)).toBeNull();
  });

  it("follows Spotify on a row that still shows what Spotify supplied", () => {
    const ours = row();
    const spotifyOwned = { ...ours, sourceMetadataHash: metadataHash(ours) };

    expect(planUpdate(spotifyOwned, fromSpotify)).toEqual({
      title: "Night Drive (Remastered)",
      artist: "Ada Vale",
      album: "Low Sun (Deluxe)",
      durationSeconds: 302,
      metadataHash: metadataHash(fromSpotify),
    });
  });

  it("stops following once anything else has changed the row", () => {
    // Written by Spotify, then retitled by Serato or by hand: the stored
    // hash no longer describes the row, so it is no longer Spotify's to edit.
    const original = row();
    const edited = {
      ...original,
      title: "Night Drive (My Edit)",
      sourceMetadataHash: metadataHash(original),
    };

    expect(planUpdate(edited, fromSpotify)).toBeNull();
  });

  it("writes nothing when Spotify's copy has not changed", () => {
    const ours = row();
    const spotifyOwned = { ...ours, sourceMetadataHash: metadataHash(ours) };

    const sameAgain = {
      id: "sp1",
      title: ours.title,
      artist: ours.artist,
      album: ours.album,
      durationSeconds: ours.durationSeconds,
    };

    expect(planUpdate(spotifyOwned, sameAgain)).toBeNull();
  });

  it("does not fill a field with nothing", () => {
    const serato = row({ album: null, durationSeconds: null });

    expect(planUpdate(serato, { ...fromSpotify, album: null, durationSeconds: null })).toBeNull();
  });
});

describe("applyEntries", () => {
  it("brings new tracks in as streaming tracks", async () => {
    const { service, rows } = setup();

    const tally = await service.applyEntries("w1", [trackEntry("sp1"), trackEntry("sp2")]);

    expect(tally).toMatchObject({ created: 2, updated: 0, unchanged: 0 });
    expect([...rows.values()].map((row) => row.title)).toEqual(["Title sp1", "Title sp2"]);
    // No tempo and no key: Spotify does not supply them, and inventing either
    // would put a number on the canvas that nothing measured.
    expect([...rows.values()].every((row) => row.bpm === null && row.keySignature === null)).toBe(
      true,
    );
  });

  it("does not duplicate on a second run", async () => {
    // The guarantee. Without it every re-import doubles the playlist.
    const { service, rows } = setup();
    const entries = [trackEntry("sp1"), trackEntry("sp2")];

    await service.applyEntries("w1", entries);
    const second = await service.applyEntries("w1", entries);

    expect(second).toMatchObject({ created: 0, updated: 0, unchanged: 2 });
    expect(rows.size).toBe(2);
    // Unchanged means unchanged: nobody's open editor goes stale over it.
    expect([...rows.values()].every((row) => row.version === 1)).toBe(true);
  });

  it("does not duplicate tracks two playlists share", async () => {
    const { service, rows } = setup();

    await service.applyEntries("w1", [trackEntry("sp1"), trackEntry("sp2")]);
    const second = await service.applyEntries("w1", [trackEntry("sp2"), trackEntry("sp3")]);

    expect(second).toMatchObject({ created: 1, unchanged: 1 });
    expect(rows.size).toBe(3);
  });

  it("updates a track Serato already imported instead of adding a second", async () => {
    const { service, rows, seedSeratoRow } = setup();
    seedSeratoRow("sp1");

    const tally = await service.applyEntries("w1", [
      trackEntry("sp1", { title: "Spotify Title", album: "Spotify Album", durationSeconds: 245 }),
    ]);

    expect(tally).toMatchObject({ created: 0, updated: 1 });
    expect(rows.size).toBe(1);
    expect(rows.get("sp1")).toMatchObject({
      // Serato's, kept.
      title: "Serato Title",
      artist: "Serato Artist",
      bpm: 124,
      keySignature: "8A",
      // Empty before, filled now.
      album: "Spotify Album",
      durationSeconds: 245,
    });
  });

  it("does not take ownership of a Serato row by filling its blanks", async () => {
    // If filling the album also stamped the row as Spotify's copy, the next
    // import would feel entitled to rename it.
    const { service, rows, seedSeratoRow } = setup();
    seedSeratoRow("sp1");

    await service.applyEntries("w1", [trackEntry("sp1", { title: "Spotify Title" })]);
    await service.applyEntries("w1", [trackEntry("sp1", { title: "Spotify Retitled" })]);

    expect(rows.get("sp1")).toMatchObject({ title: "Serato Title", sourceMetadataHash: null });
  });

  it("refreshes a track it imported when Spotify changes it", async () => {
    const { service, rows } = setup();
    await service.applyEntries("w1", [trackEntry("sp1", { title: "Old Name" })]);

    const tally = await service.applyEntries("w1", [trackEntry("sp1", { title: "New Name" })]);

    expect(tally).toMatchObject({ updated: 1, unchanged: 0 });
    expect(rows.get("sp1")).toMatchObject({ title: "New Name", version: 2 });
  });

  it("leaves a track alone once its details have been changed here", async () => {
    const { service, rows } = setup();
    await service.applyEntries("w1", [trackEntry("sp1", { title: "Old Name" })]);
    const row = rows.get("sp1");
    if (row) rows.set("sp1", { ...row, title: "Corrected By Hand" });

    const tally = await service.applyEntries("w1", [trackEntry("sp1", { title: "New Name" })]);

    expect(tally).toMatchObject({ updated: 0, unchanged: 1 });
    expect(rows.get("sp1")?.title).toBe("Corrected By Hand");
  });

  it("counts what it left out, and why", async () => {
    const { service, rows } = setup();
    const entries: SpotifyEntry[] = [
      trackEntry("sp1"),
      { kind: "local" },
      { kind: "episode" },
      { kind: "unavailable" },
      { kind: "unavailable" },
      // The same track listed twice is one track.
      trackEntry("sp1"),
    ];

    const tally = await service.applyEntries("w1", entries);

    expect(tally).toEqual({ created: 1, updated: 0, unchanged: 0, skipped: 3, unavailable: 2 });
    expect(rows.size).toBe(1);
  });

  it("does not bring back a track the user deleted", async () => {
    const { service, rows, seedSeratoRow } = setup();
    seedSeratoRow("sp1", { deletedAt: new Date("2026-12-01T00:00:00Z") });

    const tally = await service.applyEntries("w1", [trackEntry("sp1")]);

    expect(tally).toMatchObject({ created: 0, updated: 0, skipped: 1 });
    expect(rows.get("sp1")?.deletedAt).not.toBeNull();
  });

  it("records when each track was last checked against Spotify", async () => {
    const { service, rows, seedSeratoRow } = setup();
    seedSeratoRow("sp2", { album: "Has Album", durationSeconds: 200 });

    await service.applyEntries("w1", [trackEntry("sp1"), trackEntry("sp2")]);

    // Created, and matched-but-unchanged: both were checked.
    expect(rows.get("sp1")?.syncedAt).toEqual(new Date("2026-12-24T12:00:00Z"));
    expect(rows.get("sp2")?.syncedAt).toEqual(new Date("2026-12-24T12:00:00Z"));
  });
});

describe("importing", () => {
  it("reads every page of a playlist", async () => {
    const { service, spotify, rows } = setup();
    spotify.playlistEntries.set(
      "pl1",
      Array.from({ length: 250 }, (_, index) => trackEntry(`sp${index}`)),
    );

    const result = await service.importPlaylist("w1", "pl1");

    expect(spotify.pageCalls).toEqual(["pl1@0", "pl1@100", "pl1@200"]);
    expect(rows.size).toBe(250);
    expect(result.run).toMatchObject({ tracksSeen: 250, tracksCreated: 250, status: "SUCCEEDED" });
  });

  it("records the run in the shared import history", async () => {
    const { service, spotify, runs } = setup();
    spotify.playlistEntries.set("pl1", [
      trackEntry("sp1"),
      { kind: "local" },
      { kind: "unavailable" },
    ]);

    const result = await service.importPlaylist("w1", "pl1");

    expect(result).toMatchObject({
      run: {
        source: "spotify",
        root: "spotify:playlist:pl1",
        status: "SUCCEEDED",
        tracksSeen: 3,
        tracksCreated: 1,
        tracksUpdated: 0,
        streamingSeen: 1,
        filesMissing: 0,
      },
      unchanged: 0,
      skipped: 1,
      unavailable: 1,
    });
    expect(runs).toHaveLength(1);
  });

  it("imports the saved tracks fifty at a time", async () => {
    const { service, spotify, rows } = setup();
    spotify.saved = Array.from({ length: 120 }, (_, index) => trackEntry(`sp${index}`));

    const result = await service.importSavedTracks("w1");

    expect(spotify.pageCalls).toEqual(["saved@0", "saved@50", "saved@100"]);
    expect(rows.size).toBe(120);
    expect(result.run.root).toBe("spotify:saved-tracks");
  });

  it("records nothing and writes nothing when the playlist cannot be read", async () => {
    // Read everything first, then write: a failure halfway through the
    // reading must not leave half a playlist in the library.
    const { service, spotify, rows, runs } = setup();
    spotify.playlistEntries.set(
      "pl1",
      Array.from({ length: 150 }, (_, index) => trackEntry(`sp${index}`)),
    );
    const read = spotify.listPlaylistEntries.bind(spotify);
    spotify.listPlaylistEntries = async (token, id, page) => {
      if (page.offset > 0) throw new SpotifyNotFoundError();
      return read(token, id, page);
    };

    await expect(service.importPlaylist("w1", "pl1")).rejects.toBeInstanceOf(SpotifyNotFoundError);

    expect(rows.size).toBe(0);
    expect(runs).toHaveLength(0);
  });

  it("passes on that Spotify is not connected", async () => {
    const spotify = new FakeSpotifyApi();
    const fake = fakeRepository();
    const disconnected = {
      withAccessToken: async () => {
        throw new SpotifyNotConnectedError();
      },
    } as unknown as SpotifyConnectionService;
    const service = new SpotifyImportService(disconnected, spotify, fake.repository);

    await expect(service.importPlaylist("w1", "pl1")).rejects.toBeInstanceOf(
      SpotifyNotConnectedError,
    );
    expect(fake.runs).toHaveLength(0);
  });

  it("marks the run failed, without the database's words, when saving fails", async () => {
    const { service, spotify, runs, failWrites } = setup();
    spotify.playlistEntries.set("pl1", [trackEntry("sp1", { title: "Secret Title" })]);
    failWrites();

    await expect(service.importPlaylist("w1", "pl1")).rejects.toThrow();

    expect(runs[0]).toMatchObject({ status: "FAILED", error: "The import could not be saved" });
  });

  it("lists playlists a page at a time", async () => {
    const { service, spotify } = setup();
    spotify.playlists = Array.from({ length: 3 }, (_, index) => ({
      id: `pl${index}`,
      name: `Playlist ${index}`,
      ownerName: "Ada",
      trackCount: 10,
      collaborative: false,
      url: `https://open.spotify.com/playlist/pl${index}`,
    }));

    const page = await service.listPlaylists("w1", { offset: 0, limit: 2 });

    expect(page.items.map((playlist) => playlist.name)).toEqual(["Playlist 0", "Playlist 1"]);
    expect(page).toMatchObject({ total: 3, nextOffset: 2 });
  });
});
