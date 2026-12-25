import { describe, expect, it, beforeEach } from "vitest";
import { newId } from "@flowgraph/contracts";

import { useDatabase, seedWorkspace } from "../../testing/harness.js";
import { ImportRepository, externalKey } from "../../imports/import.repository.js";
import { ImportService } from "../../imports/import.service.js";
import { TrackRepository } from "../../tracks/track.repository.js";
import { TrackService } from "../../tracks/track.service.js";
import { ConnectedAccountRepository } from "../connected-account.repository.js";
import { TokenCipher } from "../token-cipher.js";
import { InMemoryPendingAuthorizations } from "./pending-authorizations.js";
import { SpotifyConnectionService } from "./spotify-connection.service.js";
import { SpotifyImportRepository } from "./spotify-import.repository.js";
import { SpotifyImportService } from "./spotify-import.service.js";
import { FakeSpotifyApi, trackEntry } from "./testing/fake-spotify-api.js";

/**
 * The Spotify connection and import against real Postgres.
 *
 * The unit tests prove the logic with in-memory repositories. What they
 * cannot see is the database: whether the migration created the unique
 * indexes the idempotency rests on, whether a soft-deleted row collides with
 * an insert, whether "unchanged" really leaves a row's `updatedAt` alone, and
 * whether every query carries its workspace id into the WHERE clause.
 *
 * Spotify itself is the in-memory fake. Nothing here touches the network.
 */

const SECRET = "a-test-secret-that-is-at-least-32-characters";
const SPOTIFY_ID = "56GaYWGPrKJt6e6SGKKiUD";
const OVERWRITTEN = {
  accessTokenCiphertext: "overwritten",
  refreshTokenCiphertext: "overwritten",
  accessTokenExpiresAt: new Date("2027-01-01T00:00:00Z"),
};

describe("Spotify integration", () => {
  const db = useDatabase();

  let workspaceId: string;
  let userId: string;
  let otherWorkspaceId: string;

  let spotify: FakeSpotifyApi;
  let connection: SpotifyConnectionService;
  let imports: SpotifyImportService;
  let clock: Date;

  beforeEach(async () => {
    ({ workspaceId, userId } = await seedWorkspace(db(), "Mine"));
    otherWorkspaceId = (await seedWorkspace(db(), "Theirs")).workspaceId;

    clock = new Date("2026-12-24T12:00:00.000Z");
    spotify = new FakeSpotifyApi();
    connection = new SpotifyConnectionService(
      new ConnectedAccountRepository(db()),
      spotify,
      new TokenCipher(SECRET),
      new InMemoryPendingAuthorizations(),
      {
        clientId: "client-id",
        redirectUri: "http://127.0.0.1:4000/v1/integrations/spotify/callback",
        webAppUrl: "http://localhost:3000",
      },
      () => clock,
    );
    imports = new SpotifyImportService(
      connection,
      spotify,
      new SpotifyImportRepository(db()),
      () => clock,
    );
  });

  /** The whole connect flow, as a browser going to Spotify and back. */
  const connect = async (workspace = workspaceId, user = userId) => {
    const { authorizeUrl } = connection.beginAuthorization(workspace, user);
    const state = new URL(authorizeUrl).searchParams.get("state") ?? "";
    return connection.completeAuthorization({ state, code: spotify.code });
  };

  const tracksIn = (workspace: string) =>
    db().track.findMany({ where: { workspaceId: workspace }, orderBy: { title: "asc" } });

  describe("connecting", () => {
    it("stores the account with its tokens encrypted", async () => {
      expect((await connect()).outcome).toBe("connected");

      const row = await db().connectedAccount.findFirstOrThrow({ where: { workspaceId } });
      expect(row).toMatchObject({
        provider: "spotify",
        userId,
        externalAccountId: "spotify-account-1",
        displayName: "Test DJ",
      });
      // Checked against the row as stored, which is the thing a backup holds.
      expect(JSON.stringify(row)).not.toContain("access-1");
      expect(JSON.stringify(row)).not.toContain("refresh-1");
      expect(new TokenCipher(SECRET).decrypt(row.refreshTokenCiphertext)).toBe("refresh-1");
    });

    it("keeps one account per workspace across reconnects", async () => {
      // The upsert leans on the unique index the migration creates.
      await connect();
      await connect();
      await connect();

      expect(await db().connectedAccount.count({ where: { workspaceId } })).toBe(1);
    });

    it("writes a refreshed token back, so the next process start finds it", async () => {
      await connect();
      clock = new Date(clock.getTime() + 2 * 60 * 60 * 1000);

      await connection.withAccessToken(workspaceId, async (token) => token);

      const row = await db().connectedAccount.findFirstOrThrow({ where: { workspaceId } });
      expect(new TokenCipher(SECRET).decrypt(row.accessTokenCiphertext)).toBe("access-2");
      expect(row.accessTokenExpiresAt.getTime()).toBeGreaterThan(clock.getTime());
    });

    it("disconnects without deleting what was imported", async () => {
      // Plan §26: disconnecting must not delete the user's planning data.
      await connect();
      spotify.playlistEntries.set("pl1", [trackEntry(SPOTIFY_ID)]);
      await imports.importPlaylist(workspaceId, "pl1");

      await connection.disconnect(workspaceId);

      expect(await db().connectedAccount.count({ where: { workspaceId } })).toBe(0);
      expect(await tracksIn(workspaceId)).toHaveLength(1);
    });

    it("does not leave tokens behind when the workspace is deleted", async () => {
      await connect();

      await db().workspace.delete({ where: { id: workspaceId } });

      expect(await db().connectedAccount.count()).toBe(0);
    });
  });

  describe("importing", () => {
    beforeEach(async () => {
      await connect();
    });

    it("brings a playlist in as streaming tracks and records the run", async () => {
      spotify.playlistEntries.set("pl1", [
        trackEntry(SPOTIFY_ID, { title: "Awake", artist: "Solomun", album: "Nobody", durationSeconds: 508 }),
        trackEntry("3n3Ppam7vgaVa1iaRUc9Lp", { title: "Opus", artist: "Eric Prydz" }),
      ]);

      const result = await imports.importPlaylist(workspaceId, "pl1");

      expect(result.run).toMatchObject({
        source: "spotify",
        root: "spotify:playlist:pl1",
        status: "SUCCEEDED",
        tracksSeen: 2,
        tracksCreated: 2,
        streamingSeen: 2,
      });

      const [awake] = await tracksIn(workspaceId);
      expect(awake).toMatchObject({
        title: "Awake",
        artist: "Solomun",
        album: "Nobody",
        durationSeconds: 508,
        sourceProvider: "spotify",
        sourceExternalId: SPOTIFY_ID,
        // Spotify supplies neither, and nothing here may invent them.
        importedBpm: null,
        importedKeySignature: null,
        energy: null,
        tags: [],
        sourceSyncedAt: clock,
      });

      // And the library API serves them as streaming, not as missing files.
      const library = await new TrackService(new TrackRepository(db())).list(workspaceId, {
        limit: 50,
      });
      expect(library.items.map((track) => track.source)).toEqual(["streaming", "streaming"]);

      const run = await db().importRun.findFirstOrThrow({ where: { workspaceId } });
      expect(run.finishedAt).not.toBeNull();
    });

    it("survives many re-runs without growing", async () => {
      spotify.playlistEntries.set("pl1", [trackEntry(SPOTIFY_ID), trackEntry("3n3Ppam7vgaVa1iaRUc9Lp")]);

      for (let run = 0; run < 4; run += 1) {
        await imports.importPlaylist(workspaceId, "pl1");
      }

      expect(await db().track.count({ where: { workspaceId } })).toBe(2);
    });

    it("leaves an unchanged track's version and updatedAt where they were", async () => {
      // An "unchanged" row that still bumped its version would throw a
      // conflict at whoever had that track open in the inspector.
      spotify.playlistEntries.set("pl1", [trackEntry(SPOTIFY_ID)]);
      await imports.importPlaylist(workspaceId, "pl1");
      const [before] = await tracksIn(workspaceId);

      clock = new Date("2026-12-25T09:00:00.000Z");
      const second = await imports.importPlaylist(workspaceId, "pl1");

      const [after] = await tracksIn(workspaceId);
      expect(second).toMatchObject({ unchanged: 1, run: { tracksCreated: 0, tracksUpdated: 0 } });
      expect(after?.version).toBe(before?.version);
      expect(after?.updatedAt).toEqual(before?.updatedAt);
      // But it was checked, and says when.
      expect(after?.sourceSyncedAt).toEqual(clock);
    });

    it("updates the row Serato imported instead of adding a second", async () => {
      // A streaming entry exactly as the Serato import writes one (ADR-0010).
      const trackId = newId();
      await db().track.create({
        data: {
          id: trackId,
          workspaceId,
          title: "Awake",
          artist: "Solomun",
          importedBpm: 124,
          importedKeySignature: "6A",
          genre: "Melodic House",
          energy: 4,
          tags: ["opener"],
          sourceProvider: "spotify",
          sourceExternalId: SPOTIFY_ID,
        },
      });
      spotify.playlistEntries.set("pl1", [
        trackEntry(SPOTIFY_ID, { title: "Awake - Remastered", album: "Nobody", durationSeconds: 508 }),
      ]);

      const result = await imports.importPlaylist(workspaceId, "pl1");

      expect(result.run).toMatchObject({ tracksCreated: 0, tracksUpdated: 1 });
      const tracks = await tracksIn(workspaceId);
      expect(tracks).toHaveLength(1);
      expect(tracks[0]).toMatchObject({
        id: trackId,
        // Serato's and the user's, untouched (§4.1).
        title: "Awake",
        genre: "Melodic House",
        importedKeySignature: "6A",
        energy: 4,
        tags: ["opener"],
        // Empty before, filled from Spotify.
        album: "Nobody",
        durationSeconds: 508,
        version: 2,
      });
      expect(Number(tracks[0]?.importedBpm)).toBe(124);
    });

    it("keeps what it filled when Serato is imported again", async () => {
      // Both imports, in the order a DJ runs them. Serato lists the track
      // with no album and no length, Spotify fills them, and Serato is
      // imported again with nothing more to say about either.
      const serato = new ImportService(
        new ImportRepository(db()),
        { discoverRoots: () => [], scan: () => ({ root: "/x", tracks: [] }) },
        ["/nonexistent"],
      );
      const listed = {
        filePath: null,
        location: "streaming",
        fileType: "streaming",
        title: "Awake",
        artist: "Solomun",
        album: null,
        genre: "Melodic House",
        bpm: 124,
        key: "6A",
        durationSeconds: null,
        streamingProvider: "spotify",
        streamingId: SPOTIFY_ID,
      } as const;

      await serato.applyManifests(workspaceId, [listed]);
      spotify.playlistEntries.set("pl1", [
        trackEntry(SPOTIFY_ID, { title: "Awake", artist: "Solomun", album: "Nobody", durationSeconds: 508 }),
      ]);
      await imports.importPlaylist(workspaceId, "pl1");

      await serato.applyManifests(workspaceId, [listed]);

      const tracks = await tracksIn(workspaceId);
      expect(tracks).toHaveLength(1);
      expect(tracks[0]).toMatchObject({
        album: "Nobody",
        durationSeconds: 508,
        importedKeySignature: "6A",
        genre: "Melodic House",
      });

      // So the two imports settle: a second Spotify import has nothing left
      // to fill, where it used to refill what Serato had just emptied.
      const again = await imports.importPlaylist(workspaceId, "pl1");
      expect(again).toMatchObject({ unchanged: 1, run: { tracksUpdated: 0 } });
    });

    it("leaves a track the Serato import will find by the same id", async () => {
      // The other direction: Spotify first, Serato later. This is the lookup
      // the Serato import does for a streaming entry.
      spotify.playlistEntries.set("pl1", [trackEntry(SPOTIFY_ID)]);
      await imports.importPlaylist(workspaceId, "pl1");

      const index = await new ImportRepository(db()).streamingTrackIndex(workspaceId);

      const [created] = await tracksIn(workspaceId);
      expect(index.byExternalId.get(externalKey("spotify", SPOTIFY_ID))?.id).toBe(created?.id);
    });

    it("does not resurrect, or collide with, a track the user deleted", async () => {
      // The unique index covers soft-deleted rows, so an import that could
      // not see this one would fail on insert.
      await db().track.create({
        data: {
          id: newId(),
          workspaceId,
          title: "Deleted",
          artist: "Someone",
          tags: [],
          sourceProvider: "spotify",
          sourceExternalId: SPOTIFY_ID,
          deletedAt: new Date("2026-12-01T00:00:00Z"),
        },
      });
      spotify.playlistEntries.set("pl1", [trackEntry(SPOTIFY_ID), trackEntry("3n3Ppam7vgaVa1iaRUc9Lp")]);

      const result = await imports.importPlaylist(workspaceId, "pl1");

      expect(result).toMatchObject({ skipped: 1, run: { tracksCreated: 1 } });
      const deleted = await db().track.findFirstOrThrow({
        where: { workspaceId, sourceExternalId: SPOTIFY_ID },
      });
      expect(deleted.deletedAt).not.toBeNull();
    });

    it("does not fail when another import inserted the track first", async () => {
      const repository = new SpotifyImportRepository(db());
      const track = {
        externalId: SPOTIFY_ID,
        title: "Awake",
        artist: "Solomun",
        album: null,
        durationSeconds: null,
        metadataHash: "hash",
      };

      expect(await repository.createTracks(workspaceId, [track], clock)).toBe(1);
      // The same insert again, as a second import racing the first would send.
      expect(await repository.createTracks(workspaceId, [track], clock)).toBe(0);
      expect(await db().track.count({ where: { workspaceId } })).toBe(1);
    });

    it("imports the saved tracks", async () => {
      spotify.saved = [trackEntry(SPOTIFY_ID), { kind: "unavailable" }];

      const result = await imports.importSavedTracks(workspaceId);

      expect(result).toMatchObject({
        unavailable: 1,
        run: { root: "spotify:saved-tracks", tracksSeen: 2, tracksCreated: 1 },
      });
    });
  });

  describe("tenant isolation", () => {
    it("keeps the same Spotify track separate in each workspace", async () => {
      // The unique index is per workspace: one DJ importing a track must not
      // block, or be handed, another's row.
      await connect(workspaceId);
      await connect(otherWorkspaceId);
      spotify.playlistEntries.set("pl1", [trackEntry(SPOTIFY_ID)]);

      await imports.importPlaylist(workspaceId, "pl1");
      const theirs = await imports.importPlaylist(otherWorkspaceId, "pl1");

      expect(theirs.run).toMatchObject({ tracksCreated: 1, tracksUpdated: 0 });
      expect(await tracksIn(workspaceId)).toHaveLength(1);
      expect(await tracksIn(otherWorkspaceId)).toHaveLength(1);
    });

    it("does not use another workspace's Spotify connection", async () => {
      await connect(workspaceId);
      spotify.playlistEntries.set("pl1", [trackEntry(SPOTIFY_ID)]);

      await expect(imports.importPlaylist(otherWorkspaceId, "pl1")).rejects.toThrow(
        "Spotify is not connected.",
      );
      expect((await connection.status(otherWorkspaceId)).connected).toBe(false);
      expect(await tracksIn(otherWorkspaceId)).toHaveLength(0);
    });

    it("does not read or change another workspace's tracks", async () => {
      await connect(workspaceId);
      spotify.playlistEntries.set("pl1", [trackEntry(SPOTIFY_ID, { title: "Mine" })]);
      await imports.importPlaylist(workspaceId, "pl1");
      const [mine] = await tracksIn(workspaceId);
      const repository = new SpotifyImportRepository(db());
      const later = new Date("2027-01-01T00:00:00.000Z");

      expect(await repository.findBySpotifyIds(otherWorkspaceId, [SPOTIFY_ID])).toEqual([]);
      await repository.updateTrack(otherWorkspaceId, mine?.id ?? "", { title: "Hijacked" }, later);
      await repository.markSynced(otherWorkspaceId, [mine?.id ?? ""], later);

      const [after] = await tracksIn(workspaceId);
      expect(after).toMatchObject({ title: "Mine", version: 1, sourceSyncedAt: clock });
    });

    it("does not read or change another workspace's connection", async () => {
      await connect(workspaceId);
      const accounts = new ConnectedAccountRepository(db());
      const before = await db().connectedAccount.findFirstOrThrow({ where: { workspaceId } });

      expect(await accounts.find(otherWorkspaceId, "spotify")).toBeNull();
      await accounts.markReauthorizationRequired(otherWorkspaceId, "spotify", before, new Date());
      expect(
        await accounts.saveRefreshedTokens(otherWorkspaceId, "spotify", before, OVERWRITTEN),
      ).toBe(false);
      expect(await accounts.disconnect(otherWorkspaceId, "spotify")).toBe(false);

      const after = await db().connectedAccount.findFirstOrThrow({ where: { workspaceId } });
      expect(after).toEqual(before);
    });

    it("does not change a connection that has taken the place of the one it was about", async () => {
      await connect(workspaceId);
      const accounts = new ConnectedAccountRepository(db());
      const find = () => db().connectedAccount.findFirstOrThrow({ where: { workspaceId } });
      const first = await find();
      await new Promise((resolve) => setTimeout(resolve, 5));
      await connect(workspaceId);
      const second = await find();

      await accounts.markReauthorizationRequired(workspaceId, "spotify", first, new Date());
      expect(await accounts.saveRefreshedTokens(workspaceId, "spotify", first, OVERWRITTEN)).toBe(
        false,
      );
      expect(await find()).toEqual(second);

      // Nor one that has another refresh token by now than the one that was refused.
      const mark = (connection: Parameters<typeof accounts.markReauthorizationRequired>[2]) =>
        accounts.markReauthorizationRequired(workspaceId, "spotify", connection, new Date());
      const { connectedAt } = second;
      expect(await mark({ connectedAt, refreshTokenCiphertext: "an older one" })).toBe(false);
      expect(await find()).toEqual(second);

      // Of the one there is it is stored, made anew or in the place of another.
      expect(await accounts.saveRefreshedTokens(workspaceId, "spotify", second, OVERWRITTEN)).toBe(
        true,
      );
      expect(await find()).toMatchObject({ accessTokenCiphertext: "overwritten" });
      expect(await mark(await find())).toBe(true);
      expect((await find()).reauthorizationRequiredAt).not.toBeNull();
    });

    it("does not finish or fail another workspace's run", async () => {
      const repository = new SpotifyImportRepository(db());
      const run = await repository.startRun(workspaceId, "spotify:playlist:pl1");

      expect(
        await repository.finishRun(otherWorkspaceId, run.id, {
          tracksSeen: 9,
          tracksCreated: 9,
          tracksUpdated: 0,
          streamingSeen: 9,
        }),
      ).toBeNull();
      await repository.failRun(otherWorkspaceId, run.id, "not yours");

      const after = await db().importRun.findFirstOrThrow({ where: { id: run.id } });
      expect(after).toMatchObject({ status: "RUNNING", tracksSeen: 0, error: null });
    });
  });
});
