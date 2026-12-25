import { describe, expect, it, beforeEach } from "vitest";
import { newId } from "@flowgraph/contracts";

import { useDatabase, seedWorkspace, seedTrack } from "../../testing/harness.js";
import { TrackRepository } from "../../tracks/track.repository.js";
import { ConnectedAccountRepository } from "../connected-account.repository.js";
import { TokenCipher } from "../token-cipher.js";
import { InMemoryPendingAuthorizations } from "./pending-authorizations.js";
import {
  SpotifyConnectionService,
  SpotifyNotConnectedError,
} from "./spotify-connection.service.js";
import { SpotifyImportRepository } from "./spotify-import.repository.js";
import { SpotifyImportService } from "./spotify-import.service.js";
import {
  NotASpotifyTrackError,
  PlaybackTrackNotFoundError,
  SpotifyPlaybackPermissionError,
  SpotifyPlaybackService,
} from "./spotify-playback.service.js";
import {
  FakeSpotifyApi,
  READ_ONLY_SCOPES,
  device,
  trackEntry,
} from "./testing/fake-spotify-api.js";

/**
 * Spotify playback against real Postgres — ADR-0014.
 *
 * The unit tests fake the library. What they cannot see is the query: that
 * the track lookup really carries the workspace id, that a deleted track is
 * not playable, and that the scopes a connection was granted are the ones
 * read back when deciding whether to ask Spotify at all.
 *
 * Spotify itself is the in-memory fake. Nothing here touches the network.
 */

const SECRET = "a-test-secret-that-is-at-least-32-characters";
const SPOTIFY_ID = "56GaYWGPrKJt6e6SGKKiUD";

describe("Spotify playback integration", () => {
  const db = useDatabase();

  let workspaceId: string;
  let userId: string;
  let otherWorkspaceId: string;
  let otherUserId: string;

  let spotify: FakeSpotifyApi;
  let connection: SpotifyConnectionService;
  let imports: SpotifyImportService;
  let playback: SpotifyPlaybackService;
  let clock: Date;
  let log: string[];

  beforeEach(async () => {
    ({ workspaceId, userId } = await seedWorkspace(db(), "Mine"));
    ({ workspaceId: otherWorkspaceId, userId: otherUserId } = await seedWorkspace(db(), "Theirs"));

    clock = new Date("2026-12-24T12:00:00.000Z");
    spotify = new FakeSpotifyApi();
    spotify.devices = [device("studio-mac", { isActive: true, name: "Studio Mac" })];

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
    log = [];
    playback = new SpotifyPlaybackService(
      connection,
      spotify,
      new TrackRepository(db()),
      (line) => log.push(line),
    );
  });

  const connect = async (workspace = workspaceId, user = userId) => {
    const { authorizeUrl } = connection.beginAuthorization(workspace, user);
    const state = new URL(authorizeUrl).searchParams.get("state") ?? "";
    return connection.completeAuthorization({ state, code: spotify.code });
  };

  /** A track as either import leaves one that Spotify has. */
  const spotifyTrack = async (workspace: string, spotifyId = SPOTIFY_ID, deleted = false) => {
    const id = newId();
    await db().track.create({
      data: {
        id,
        workspaceId: workspace,
        title: "Awake",
        artist: "Solomun",
        tags: [],
        sourceProvider: "spotify",
        sourceExternalId: spotifyId,
        deletedAt: deleted ? clock : null,
      },
    });
    return id;
  };

  it("asks for the playback scopes when connecting, and stores what was granted", async () => {
    const { authorizeUrl } = connection.beginAuthorization(workspaceId, userId);
    expect(new URL(authorizeUrl).searchParams.get("scope")?.split(" ")).toEqual([
      ...READ_ONLY_SCOPES,
      "user-modify-playback-state",
      "user-read-playback-state",
      "streaming",
      "user-read-email",
      "user-read-private",
    ]);

    await connect();

    expect((await connection.status(workspaceId)).scopes).toEqual([
      ...READ_ONLY_SCOPES,
      "user-modify-playback-state",
      "user-read-playback-state",
      "streaming",
      "user-read-email",
      "user-read-private",
    ]);
  });

  it("plays a track the Spotify import brought in", async () => {
    await connect();
    spotify.playlistEntries.set("pl1", [trackEntry(SPOTIFY_ID, { title: "Awake" })]);
    await imports.importPlaylist(workspaceId, "pl1");
    const track = await db().track.findFirstOrThrow({ where: { workspaceId } });

    const started = await playback.play(workspaceId, { trackId: track.id, positionMs: 30_000 });

    expect(spotify.playing).toEqual({ trackId: SPOTIFY_ID, positionMs: 30_000, isPlaying: true });
    expect(started).toEqual({
      spotifyId: SPOTIFY_ID,
      url: `https://open.spotify.com/track/${SPOTIFY_ID}`,
      device: { ref: expect.any(String), name: "Studio Mac", type: "Computer", isActive: true },
    });

    expect(await playback.state(workspaceId)).toMatchObject({
      device: { name: "Studio Mac" },
      isPlaying: true,
      progressMs: 30_000,
      item: { spotifyId: SPOTIFY_ID },
    });

    await playback.pause(workspaceId);
    expect(spotify.playing?.isPlaying).toBe(false);
  });

  it("answers not-found for another workspace's track and asks Spotify nothing", async () => {
    await connect();
    const theirs = await spotifyTrack(otherWorkspaceId);

    await expect(
      playback.play(workspaceId, { trackId: theirs, positionMs: 0 }),
    ).rejects.toBeInstanceOf(PlaybackTrackNotFoundError);

    expect(spotify.playerCalls).toEqual([]);
    expect(spotify.playing).toBeNull();
  });

  it("does not play a track the user deleted", async () => {
    await connect();
    const deleted = await spotifyTrack(workspaceId, SPOTIFY_ID, true);

    await expect(
      playback.play(workspaceId, { trackId: deleted, positionMs: 0 }),
    ).rejects.toBeInstanceOf(PlaybackTrackNotFoundError);
    expect(spotify.playerCalls).toEqual([]);
  });

  it("does not ask Spotify to play a track it does not have", async () => {
    await connect();
    const local = await seedTrack(db(), workspaceId, { title: "On disk" });

    await expect(
      playback.play(workspaceId, { trackId: local, positionMs: 0 }),
    ).rejects.toBeInstanceOf(NotASpotifyTrackError);
    expect(spotify.playerCalls).toEqual([]);
  });

  it("does not play through another workspace's connection", async () => {
    // Theirs is connected; mine is not. My track must not ride on their grant.
    await connect(otherWorkspaceId, otherUserId);
    const mine = await spotifyTrack(workspaceId);

    await expect(
      playback.play(workspaceId, { trackId: mine, positionMs: 0 }),
    ).rejects.toBeInstanceOf(SpotifyNotConnectedError);
    await expect(playback.state(workspaceId)).rejects.toBeInstanceOf(SpotifyNotConnectedError);
    expect(spotify.playerCalls).toEqual([]);
  });

  it("asks for a reconnect when the connection predates playback", async () => {
    // What every connection made before these scopes were requested holds.
    spotify.grantedScopes = [...READ_ONLY_SCOPES];
    await connect();
    const track = await spotifyTrack(workspaceId);

    await expect(
      playback.play(workspaceId, { trackId: track, positionMs: 0 }),
    ).rejects.toBeInstanceOf(SpotifyPlaybackPermissionError);
    expect(spotify.playerCalls).toEqual([]);

    // Reconnecting, this time granted, is the whole fix.
    spotify.grantedScopes = [
      ...READ_ONLY_SCOPES,
      "user-modify-playback-state",
      "user-read-playback-state",
    ];
    await connect();

    await playback.play(workspaceId, { trackId: track, positionMs: 0 });
    expect(spotify.playing?.trackId).toBe(SPOTIFY_ID);
  });

  it("refreshes a stale token and plays once", async () => {
    await connect();
    const track = await spotifyTrack(workspaceId);
    clock = new Date(clock.getTime() + 2 * 60 * 60 * 1000);

    await playback.play(workspaceId, { trackId: track, positionMs: 0 });

    expect(spotify.refreshCalls).toBe(1);
    expect(spotify.playerCalls.filter((call) => call.startsWith("play:"))).toHaveLength(1);
  });

  it("retries once with a fresh token when Spotify has revoked the old one", async () => {
    await connect();
    const track = await spotifyTrack(workspaceId);
    spotify.revokeAccessTokens();

    await playback.play(workspaceId, { trackId: track, positionMs: 0 });

    expect(spotify.refreshCalls).toBe(1);
    expect(spotify.playing?.isPlaying).toBe(true);
  });

  it("plays on the device chosen from the list, and says so when it has gone", async () => {
    await connect();
    const track = await spotifyTrack(workspaceId);
    spotify.devices.push(device("booth", { name: "Booth", type: "Speaker" }));

    const { devices, defaultRef } = await playback.devices(workspaceId);
    expect(devices.map(({ name, isActive }) => [name, isActive])).toEqual([
      ["Studio Mac", true],
      ["Booth", false],
    ]);
    expect(defaultRef).toBe(devices[0]?.ref);

    const chosen = { trackId: track, positionMs: 0, deviceRef: devices[1]?.ref ?? "" };
    const started = await playback.play(workspaceId, chosen);
    expect(started.device.name).toBe("Booth");

    spotify.devices = spotify.devices.filter((entry) => entry.id !== "booth");
    await expect(playback.play(workspaceId, chosen)).rejects.toMatchObject({
      code: "device-gone",
      devices: [{ name: "Studio Mac" }],
    });
  });

  it.each([
    ["no-device", []],
    ["device-unusable", [device("car", { isRestricted: true })]],
    ["no-active-device", [device("mac")]],
    ["device-not-chosen", [device("kitchen", { type: "Speaker" })]],
  ])("refuses with %s, and logs it", async (code, devices) => {
    await connect();
    const track = await spotifyTrack(workspaceId);
    spotify.devices = devices;
    spotify.refusesIdleDevices = true;

    await expect(
      playback.play(workspaceId, { trackId: track, positionMs: 0 }),
    ).rejects.toMatchObject({ code });
    expect(log).toHaveLength(1);
    expect(log[0]).toContain(`"case":"${code}"`);
  });

  it("never returns a token or a device id", async () => {
    await connect();
    const track = await spotifyTrack(workspaceId);

    const started = await playback.play(workspaceId, { trackId: track, positionMs: 0 });
    const state = await playback.state(workspaceId);
    const status = await connection.status(workspaceId);

    const devices = await playback.devices(workspaceId);

    const everything = JSON.stringify([started, state, status, devices]);
    for (const secret of [...spotify.accessTokens, ...spotify.refreshTokens, "studio-mac"]) {
      expect(everything).not.toContain(secret);
    }
  });

  it("puts no token in the error a failed command throws", async () => {
    await connect();
    const track = await spotifyTrack(workspaceId);
    spotify.devices = [];

    const failure = await playback
      .play(workspaceId, { trackId: track, positionMs: 0 })
      .catch((error: unknown) => error);

    // This is what a controller logs and what `spotifyHttpFailure` words.
    const logged = [String(failure), JSON.stringify(failure), (failure as Error).stack, ...log].join();
    expect(log).toHaveLength(1);
    for (const secret of [...spotify.accessTokens, ...spotify.refreshTokens]) {
      expect(logged).not.toContain(secret);
    }
  });
});
