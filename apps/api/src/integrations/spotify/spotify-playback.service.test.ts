import { describe, expect, it } from "vitest";
import type { SpotifyConnectionDto } from "@flowgraph/contracts";

import {
  SpotifyNoDeviceError,
  SpotifyPremiumRequiredError,
  SpotifyUpstreamError,
} from "./spotify-api.js";
import {
  SpotifyNotConnectedError,
  SpotifyReconnectRequiredError,
  type SpotifyConnectionService,
} from "./spotify-connection.service.js";
import {
  NotASpotifyTrackError,
  PlaybackTrackNotFoundError,
  SpotifyPlaybackPermissionError,
  SpotifyPlaybackService,
  SpotifyTrackUnavailableError,
  pickDevice,
  type StreamingIdentityLookup,
} from "./spotify-playback.service.js";
import { spotifyHttpFailure } from "./spotify-http-errors.js";
import { FakeSpotifyApi, READ_ONLY_SCOPES, device } from "./testing/fake-spotify-api.js";

/**
 * Three guarantees, and the tests are arranged around them.
 *
 * **Only the workspace's own Spotify tracks can be played.** A track is named
 * by FlowGraph's id and looked up in the caller's workspace; anything else
 * ends before Spotify is asked.
 *
 * **Spotify is not asked what is already known.** A connection without the
 * playback scopes is refused here, not by a 403 the user cannot read.
 *
 * **Someone who wants silence gets it.** Pausing what is already silent is
 * success.
 *
 * Spotify is the in-memory fake, which plays, and refuses, as the real one is
 * understood to. The assertions are about what ends up playing and on what.
 */

const WORKSPACE = "workspace-1";
const TRACK = "0190a0a0-0000-7000-8000-000000000001";
const SPOTIFY_ID = "56GaYWGPrKJt6e6SGKKiUD";

const PLAYBACK_SCOPES = [
  ...READ_ONLY_SCOPES,
  "user-modify-playback-state",
  "user-read-playback-state",
];

type Identity = { sourceProvider: string | null; sourceExternalId: string | null };

function setup(over: Partial<SpotifyConnectionDto> = {}) {
  const spotify = new FakeSpotifyApi();
  spotify.accessTokens.add("token");

  const status: SpotifyConnectionDto = {
    configured: true,
    connected: true,
    needsReconnect: false,
    displayName: "Test DJ",
    scopes: PLAYBACK_SCOPES,
    connectedAt: "2026-12-24T12:00:00.000Z",
    expiresAt: null,
    ...over,
  };

  /** Connected as `status` says, and failing the way the real one does when not. */
  const connection = {
    status: async () => status,
    withAccessToken: async <T>(_workspaceId: string, call: (token: string) => Promise<T>) => {
      if (!status.connected) throw new SpotifyNotConnectedError();
      if (status.needsReconnect) throw new SpotifyReconnectRequiredError();
      return call("token");
    },
  } as unknown as SpotifyConnectionService;

  /** The library, keyed the way the real query is scoped: workspace, then track. */
  const library = new Map<string, Identity>([
    [`${WORKSPACE}/${TRACK}`, { sourceProvider: "spotify", sourceExternalId: SPOTIFY_ID }],
  ]);
  const tracks: StreamingIdentityLookup = {
    findStreamingIdentity: async (workspaceId, trackId) =>
      library.get(`${workspaceId}/${trackId}`) ?? null,
  };

  const service = new SpotifyPlaybackService(connection, spotify, tracks);
  const play = (trackId = TRACK, positionMs = 0, workspaceId = WORKSPACE) =>
    service.play(workspaceId, { trackId, positionMs });

  return { service, spotify, library, play };
}

describe("playing a track", () => {
  it("plays the workspace's track on the device Spotify has active", async () => {
    const { spotify, play } = setup();
    spotify.devices = [device("phone", { type: "Smartphone" }), device("mac", { isActive: true })];

    const started = await play(TRACK, 90_500);

    expect(spotify.playing).toEqual({ trackId: SPOTIFY_ID, positionMs: 90_500, isPlaying: true });
    expect(started).toEqual({
      spotifyId: SPOTIFY_ID,
      url: `https://open.spotify.com/track/${SPOTIFY_ID}`,
      device: { name: "Device mac", type: "Computer", isActive: true },
    });
    // One command, then one read to name the device. No device was aimed at.
    expect(spotify.playerCalls).toEqual([`play:${SPOTIFY_ID}@90500`, "devices"]);
  });

  it("wakes a computer that has Spotify open but idle", async () => {
    // Spotify calls a device active only for a while after it last played.
    const { spotify, play } = setup();
    spotify.devices = [
      device("phone", { type: "Smartphone" }),
      device("mac"),
      device("speaker", { type: "Speaker" }),
    ];

    const started = await play();

    expect(spotify.playerCalls).toEqual([
      `play:${SPOTIFY_ID}@0`,
      "devices",
      `play:${SPOTIFY_ID}@0→mac`,
    ]);
    expect(spotify.playing?.isPlaying).toBe(true);
    // Reported as active: playing on it is what made it so.
    expect(started.device).toEqual({ name: "Device mac", type: "Computer", isActive: true });
  });

  it("says there is nowhere to play when no Spotify is open", async () => {
    const { spotify, play } = setup();

    const failure = await play().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(SpotifyNoDeviceError);
    expect(spotify.playing).toBeNull();
    expect(spotifyHttpFailure(failure)).toEqual({
      status: 409,
      message:
        "Spotify is not open anywhere on this account. Open Spotify on this " +
        "computer or on a phone, then press Play again.",
    });
  });

  it("says so when the device it aimed at has gone", async () => {
    const { spotify, play } = setup();
    spotify.devices = [device("mac")];
    const listDevices = spotify.listDevices.bind(spotify);
    spotify.listDevices = async (token) => {
      const listed = await listDevices(token);
      spotify.devices = []; // Closed between the listing and the command.
      return listed;
    };

    await expect(play()).rejects.toBeInstanceOf(SpotifyNoDeviceError);
  });

  it("never hands the device id to the caller", async () => {
    const { spotify, play, service } = setup();
    // Named, because the helper's default name repeats the id.
    spotify.devices = [device("secret-device-id", { name: "Studio Mac" })];

    const started = await play();
    const state = await service.state(WORKSPACE);

    expect(JSON.stringify([started, state])).not.toContain("secret-device-id");
  });

  it("does not fail a track that is playing because the device could not be named", async () => {
    const { spotify, play } = setup();
    spotify.devices = [device("mac", { isActive: true })];
    spotify.listDevices = async () => {
      throw new SpotifyUpstreamError("Spotify answered 500");
    };

    const started = await play();

    expect(spotify.playing?.isPlaying).toBe(true);
    expect(started.device).toEqual({ name: "Spotify", type: null, isActive: true });
  });

  it("reports a free account in words the listener can act on", async () => {
    const { spotify, play } = setup();
    spotify.devices = [device("mac", { isActive: true })];
    spotify.premium = false;

    const failure = await play().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(SpotifyPremiumRequiredError);
    expect(spotifyHttpFailure(failure)).toEqual({
      status: 409,
      message:
        "Spotify only lets Premium accounts be controlled by other apps, and the " +
        "connected account is not on Premium.",
    });
  });

  it("says the track is gone from Spotify, not that a playlist is", async () => {
    const { spotify, play } = setup();
    spotify.devices = [device("mac", { isActive: true })];
    spotify.withdrawn.add(SPOTIFY_ID);

    const failure = await play().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(SpotifyTrackUnavailableError);
    expect(spotifyHttpFailure(failure)).toMatchObject({ status: 409 });
    expect(String(failure)).not.toMatch(/playlist/i);
  });
});

describe("what may be played", () => {
  it("answers not-found for a track that is not in the library, and asks Spotify nothing", async () => {
    const { spotify, play } = setup();
    spotify.devices = [device("mac", { isActive: true })];

    const failure = await play("0190a0a0-0000-7000-8000-00000000ffff").catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(PlaybackTrackNotFoundError);
    expect(spotifyHttpFailure(failure)).toEqual({ status: 404, message: "Track not found" });
    expect(spotify.playerCalls).toEqual([]);
  });

  it("answers not-found for another workspace's track, and asks Spotify nothing", async () => {
    const { spotify, play } = setup();
    spotify.devices = [device("mac", { isActive: true })];

    // The track exists; it is the workspace that is wrong.
    await expect(play(TRACK, 0, "workspace-2")).rejects.toBeInstanceOf(PlaybackTrackNotFoundError);
    expect(spotify.playerCalls).toEqual([]);
    expect(spotify.playing).toBeNull();
  });

  it.each<[string, Identity]>([
    ["a local file", { sourceProvider: null, sourceExternalId: null }],
    ["a track from another service", { sourceProvider: "tidal", sourceExternalId: "12345" }],
    ["a Spotify track with no id", { sourceProvider: "spotify", sourceExternalId: null }],
    [
      "an id that is not a Spotify id",
      { sourceProvider: "spotify", sourceExternalId: "../me/player/next?x=" },
    ],
  ])("will not ask Spotify to play %s", async (_name, identity) => {
    const { spotify, library, play } = setup();
    spotify.devices = [device("mac", { isActive: true })];
    library.set(`${WORKSPACE}/${TRACK}`, identity);

    const failure = await play().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(NotASpotifyTrackError);
    expect(spotifyHttpFailure(failure)).toMatchObject({ status: 409 });
    expect(spotify.playerCalls).toEqual([]);
  });
});

describe("permission", () => {
  it("refuses a connection made before playback, without asking Spotify", async () => {
    const { service, spotify, play } = setup({ scopes: [...READ_ONLY_SCOPES] });
    spotify.devices = [device("mac", { isActive: true })];

    const attempts = [
      () => play(),
      () => service.state(WORKSPACE),
      () => service.pause(WORKSPACE),
    ];
    for (const attempt of attempts) {
      const failure = await attempt().catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(SpotifyPlaybackPermissionError);
      expect(spotifyHttpFailure(failure)).toEqual({
        status: 409,
        message:
          "Spotify has not given FlowGraph permission to control playback. " +
          "Disconnect Spotify and connect it again to allow it.",
      });
    }
    expect(spotify.playerCalls).toEqual([]);
  });

  it("refuses when only one of the two playback scopes was granted", async () => {
    const { spotify, play } = setup({
      scopes: [...READ_ONLY_SCOPES, "user-read-playback-state"],
    });

    await expect(play()).rejects.toBeInstanceOf(SpotifyPlaybackPermissionError);
    expect(spotify.playerCalls).toEqual([]);
  });

  it("says not connected, not no permission, when there is no connection", async () => {
    const { service, play } = setup({ connected: false, scopes: [] });

    await expect(play()).rejects.toBeInstanceOf(SpotifyNotConnectedError);
    await expect(service.state(WORKSPACE)).rejects.toBeInstanceOf(SpotifyNotConnectedError);
    await expect(service.pause(WORKSPACE)).rejects.toBeInstanceOf(SpotifyNotConnectedError);
  });

  it("says reconnect when the connection is dead, whatever scopes it had", async () => {
    const { play } = setup({ needsReconnect: true, scopes: [...READ_ONLY_SCOPES] });

    await expect(play()).rejects.toBeInstanceOf(SpotifyReconnectRequiredError);
  });
});

describe("pausing", () => {
  it("pauses what is playing", async () => {
    const { service, spotify, play } = setup();
    spotify.devices = [device("mac", { isActive: true })];
    await play();

    await service.pause(WORKSPACE);

    expect(spotify.playing?.isPlaying).toBe(false);
  });

  it("is content when Spotify is already paused", async () => {
    const { service, spotify, play } = setup();
    spotify.devices = [device("mac", { isActive: true })];
    await play();
    await service.pause(WORKSPACE);

    // Spotify answers the second with a 403.
    await expect(service.pause(WORKSPACE)).resolves.toBeUndefined();
  });

  it("is content when no Spotify is open", async () => {
    const { service } = setup();

    await expect(service.pause(WORKSPACE)).resolves.toBeUndefined();
  });

  it("still reports a free account", async () => {
    // A different 403, and not one that means "already silent".
    const { service, spotify } = setup();
    spotify.devices = [device("mac", { isActive: true })];
    spotify.premium = false;

    await expect(service.pause(WORKSPACE)).rejects.toBeInstanceOf(SpotifyPremiumRequiredError);
  });

  it("still reports Spotify failing", async () => {
    const { service, spotify } = setup();
    spotify.failNextWith = new SpotifyUpstreamError("Spotify answered 500");

    await expect(service.pause(WORKSPACE)).rejects.toBeInstanceOf(SpotifyUpstreamError);
  });
});

describe("player state", () => {
  it("reports what Spotify is doing", async () => {
    const { service, spotify, play } = setup();
    spotify.devices = [device("mac", { isActive: true, name: "Studio Mac" })];
    await play(TRACK, 12_000);

    expect(await service.state(WORKSPACE)).toEqual({
      device: { name: "Studio Mac", type: "Computer", isActive: true },
      isPlaying: true,
      progressMs: 12_000,
      item: {
        spotifyId: SPOTIFY_ID,
        title: `Title ${SPOTIFY_ID}`,
        artist: "Some Artist",
        album: "Some Album",
        durationMs: 300_000,
        artworkUrl: `https://i.scdn.co/image/${SPOTIFY_ID}`,
        url: `https://open.spotify.com/track/${SPOTIFY_ID}`,
      },
    });
  });

  it("says nothing is open when no Spotify is", async () => {
    const { service } = setup();

    expect(await service.state(WORKSPACE)).toEqual({
      device: null,
      isPlaying: false,
      progressMs: null,
      item: null,
    });
  });
});

describe("pickDevice", () => {
  it("takes the active device first", () => {
    const picked = pickDevice([device("mac"), device("phone", { type: "Smartphone", isActive: true })]);

    expect(picked?.id).toBe("phone");
  });

  it("then a computer, however Spotify spells it", () => {
    const picked = pickDevice([
      device("phone", { type: "Smartphone" }),
      device("mac", { type: "computer" }),
    ]);

    expect(picked?.id).toBe("mac");
  });

  it("then anything that will take a command", () => {
    const picked = pickDevice([
      device("car", { type: "Automobile", isRestricted: true }),
      device("speaker", { type: "Speaker" }),
    ]);

    expect(picked?.id).toBe("speaker");
  });

  it("passes over a computer that takes no commands", () => {
    const picked = pickDevice([
      device("locked", { isRestricted: true }),
      device("phone", { type: "Smartphone" }),
    ]);

    expect(picked?.id).toBe("phone");
  });

  it("cannot aim at a device with no id", () => {
    expect(pickDevice([{ ...device("x"), id: null }])).toBeNull();
  });

  it("finds nothing among devices that take no commands", () => {
    expect(pickDevice([device("car", { isRestricted: true })])).toBeNull();
    expect(pickDevice([])).toBeNull();
  });
});
