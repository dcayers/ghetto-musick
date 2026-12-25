import { describe, expect, it } from "vitest";
import type { SpotifyConnectionDto } from "@flowgraph/contracts";

import { HttpSpotifyApi } from "./http-spotify-api.js";
import {
  SpotifyForbiddenError,
  SpotifyPremiumRequiredError,
  SpotifyNotFoundError,
  SpotifyRateLimitedError,
  SpotifyUnauthorizedError,
  SpotifyUpstreamError,
  type SpotifyApi,
} from "./spotify-api.js";
import {
  SpotifyNotConnectedError,
  SpotifyReconnectRequiredError,
  SpotifyTabPermissionError,
  type SpotifyConnectionService,
} from "./spotify-connection.service.js";
import {
  NotASpotifyTrackError,
  PlaybackTrackNotFoundError,
  SpotifyDeviceProblemError,
  SpotifyPlaybackPermissionError,
  SpotifyPlaybackService,
  SpotifyTrackUnavailableError,
  type StreamingIdentityLookup,
} from "./spotify-playback.service.js";
import { deviceRef, pickDevice, pickUnasked } from "./spotify-devices.js";
import { spotifyHttpFailure } from "./spotify-http-errors.js";
import { FakeSpotifyApi, READ_ONLY_SCOPES, device } from "./testing/fake-spotify-api.js";
import { SpotifyKnownDevices } from "./spotify-known-devices.js";
import { SpotifyRateLimits } from "./spotify-rate-limits.js";

/**
 * Four guarantees, and the tests are arranged around them.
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
 * **A Play with nowhere to go says which nowhere.** To the DJ in a sentence
 * that claims no more than Spotify said, to the web app in a code, and to the
 * log in the facts.
 *
 * Spotify is the in-memory fake, which plays, and refuses, as the real one is
 * understood to. The assertions are about what ends up playing and on what.
 */

const WORKSPACE = "workspace-1";
const USER = "user-1";
const TRACK = "0190a0a0-0000-7000-8000-000000000001";
const SPOTIFY_ID = "56GaYWGPrKJt6e6SGKKiUD";

const PLAYBACK_SCOPES = [
  ...READ_ONLY_SCOPES,
  "user-modify-playback-state",
  "user-read-playback-state",
];

type Identity = { sourceProvider: string | null; sourceExternalId: string | null };

function setup(over: Partial<SpotifyConnectionDto> = {}, api?: SpotifyApi) {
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
  const connectAgain = (at: string) => {
    status.connectedAt = at;
  };

  /** Connected as `status` says, and failing the way the real one does when not. */
  const connection = {
    status: async () => status,
    withAccessToken: async <T>(_workspaceId: string, call: (token: string) => Promise<T>) => {
      if (!status.connected) throw new SpotifyNotConnectedError();
      if (status.needsReconnect) throw new SpotifyReconnectRequiredError();
      return call("token");
    },
    requireTab: async (_workspaceId: string, userId: string) => {
      if (!status.connected) throw new SpotifyNotConnectedError();
      if (userId !== USER) throw new SpotifyTabPermissionError(true);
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

  const log: string[] = [];
  let now = 0;
  const service = new SpotifyPlaybackService(
    connection,
    api ?? spotify,
    tracks,
    (line) => {
      log.push(line);
    },
    new SpotifyRateLimits(() => now),
    new SpotifyKnownDevices(() => now),
  );
  const pass = (seconds: number) => {
    now += seconds * 1000;
  };
  const play = (trackId = TRACK, positionMs = 0, workspaceId = WORKSPACE) =>
    service.play(workspaceId, { trackId, positionMs });
  /** Play on the device with this Spotify id, chosen the way the web app does. */
  const playOn = (deviceId: string) =>
    service.play(WORKSPACE, {
      trackId: TRACK,
      positionMs: 0,
      deviceRef: deviceRef(WORKSPACE, deviceId),
    });

  return { service, spotify, library, play, playOn, log, pass, connectAgain };
}

/** Closes what `closing` names as soon as the devices have been listed once. */
function closeAfterListing(spotify: FakeSpotifyApi, closing: string) {
  const listDevices = spotify.listDevices.bind(spotify);
  spotify.listDevices = async (token) => {
    const listed = await listDevices(token);
    spotify.devices = spotify.devices.filter((entry) => entry.id !== closing);
    return listed;
  };
}

/** What a log line says, past its opening words. */
function facts(line: string | undefined): Record<string, unknown> {
  expect(line).toMatch(/^Spotify player command (failed|recovered): \{.*\}$/);
  return JSON.parse((line ?? "").replace(/^[^{]*/, "")) as Record<string, unknown>;
}

const REFUSED_NO_ACTIVE = {
  request: "play",
  device: "active",
  status: 404,
  reason: "NO_ACTIVE_DEVICE",
  wording: "no active device",
};

describe("playing a track", () => {
  it("plays the workspace's track on the device Spotify has active", async () => {
    const { spotify, play } = setup();
    spotify.devices = [device("phone", { type: "Smartphone" }), device("mac", { isActive: true })];

    const started = await play(TRACK, 90_500);

    expect(spotify.playing).toEqual({ trackId: SPOTIFY_ID, positionMs: 90_500, isPlaying: true });
    expect(started).toEqual({
      spotifyId: SPOTIFY_ID,
      url: `https://open.spotify.com/track/${SPOTIFY_ID}`,
      device: {
        ref: deviceRef(WORKSPACE, "mac"),
        name: "Device mac",
        type: "Computer",
        isActive: true,
      },
    });
    // One read to see where that is, then one command, aimed at it.
    expect(spotify.playerCalls).toEqual(["devices", `play:${SPOTIFY_ID}@90500→mac`]);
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

    expect(spotify.playerCalls).toEqual(["devices", `play:${SPOTIFY_ID}@0→mac`]);
    expect(spotify.playing?.isPlaying).toBe(true);
    // Reported as active: playing on it is what made it so.
    expect(started.device).toMatchObject({ name: "Device mac", isActive: true });
  });

  it("never hands the device id to the caller", async () => {
    const { spotify, play, service } = setup();
    // Named, because the helper's default name repeats the id.
    spotify.devices = [device("secret-device-id", { name: "Studio Mac" })];

    const started = await play();
    const state = await service.state(WORKSPACE);
    const devices = await service.devices(WORKSPACE);

    expect(JSON.stringify([started, state, devices])).not.toContain("secret-device-id");
  });

  it("plays where Spotify is active when it cannot be seen what is open", async () => {
    const { spotify, play } = setup();
    spotify.devices = [device("mac", { isActive: true })];
    spotify.listDevices = async () => {
      throw new SpotifyUpstreamError("Spotify answered 500");
    };

    const started = await play();

    expect(spotify.playing?.isPlaying).toBe(true);
    expect(started.device).toEqual({ ref: null, name: "Spotify", type: null, isActive: true });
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

describe("a Play with no device to go to", () => {
  it("says that Spotify lists no app, and not that none is open", async () => {
    const { spotify, play, log } = setup();

    const failure = await play().catch((error: unknown) => error);

    expect(spotify.playing).toBeNull();
    expect(spotifyHttpFailure(failure)).toEqual({
      status: 409,
      code: "no-device",
      message:
        "Spotify lists no open app for the connected account. Open Spotify on this computer or " +
        "on a phone, signed in to that same account, then press Play again. If it is open " +
        "already, play any song in it for a moment first.",
      details: { devices: [] },
    });
    expect(log).toHaveLength(1);
    expect(log[0]).toContain("failed");
    expect(facts(log[0])).toEqual({
      command: "play",
      case: "no-device",
      // It was pressed for, so Spotify had the last word.
      refused: [
        {
          request: "play",
          device: "active",
          status: 404,
          reason: "NO_ACTIVE_DEVICE",
          wording: "no active device",
        },
      ],
      deviceCount: 0,
      devices: [],
    });
  });

  it("plays when Spotify is active on a device that it does not list", async () => {
    const { spotify, play } = setup();
    spotify.devices = [device("receiver", { type: "AVR", isActive: true })];
    spotify.listDevices = async () => [];

    expect((await play()).device).toMatchObject({ ref: null });
    expect(spotify.playerCalls).toEqual([`play:${SPOTIFY_ID}@0`]);
  });

  it("names the devices that are open when none of them takes commands", async () => {
    const { spotify, play, log } = setup();
    spotify.devices = [
      device("car", { name: "Car", type: "Automobile", isRestricted: true }),
      { ...device("x", { name: "Hall", type: "Speaker" }), id: null },
    ];

    const failure = await play().catch((error: unknown) => error);

    expect(spotifyHttpFailure(failure)).toEqual({
      status: 409,
      code: "device-unusable",
      message:
        "Spotify is open, but only on devices that other apps may not control. Open Spotify on " +
        "this computer or on a phone, then press Play again.",
      details: {
        devices: [
          {
            ref: deviceRef(WORKSPACE, "car"),
            name: "Car",
            type: "Automobile",
            isActive: false,
            isControllable: false,
          },
          { ref: null, name: "Hall", type: "Speaker", isActive: false, isControllable: false },
        ],
      },
    });
    expect(facts(log[0])).toMatchObject({
      case: "device-unusable",
      deviceCount: 2,
      devices: [
        { type: "Automobile", active: false, restricted: true },
        { type: "Speaker", active: false, restricted: false, id: false },
      ],
    });
  });

  it("says so when the device it aimed at has gone", async () => {
    const { spotify, play, log } = setup();
    spotify.devices = [device("mac"), device("car", { isRestricted: true })];
    closeAfterListing(spotify, "mac");

    const failure = await play().catch((error: unknown) => error);

    expect(spotifyHttpFailure(failure)).toMatchObject({
      status: 409,
      code: "device-gone",
      message:
        "The device Spotify was going to play on is no longer there. Open Spotify on it again, " +
        "or use another device, then press Play again.",
      // As it is now, not as it was when the device was picked.
      details: { devices: [{ name: "Device car" }] },
    });
    expect(facts(log[0])).toMatchObject({
      case: "device-gone",
      refused: [
        {
          request: "play",
          device: "Computer",
          status: 404,
          reason: null,
          wording: "device not found",
        },
      ],
      deviceCount: 1,
    });
  });

  it("goes by the list, not the wording, for whether the device has gone", async () => {
    // How Spotify refuses a device that has left is not in the reference.
    for (const [others, code] of [
      [[device("phone", { type: "Smartphone" })], "device-gone"],
      [[], "no-device"],
    ] as const) {
      const { spotify, play } = setup();
      spotify.devices = [device("mac"), ...others];
      spotify.refusesIdleDevices = true;
      const startPlayback = spotify.startPlayback.bind(spotify);
      spotify.startPlayback = async (token, input) => {
        try {
          await startPlayback(token, input);
        } finally {
          if (input.deviceId !== null) spotify.devices = [...others];
        }
      };

      await expect(play()).rejects.toMatchObject({ code });
    }
  });

  it("says no more than Spotify did when an open device is refused all the same", async () => {
    const { spotify, play, log } = setup();
    spotify.devices = [device("mac")];
    spotify.refusesIdleDevices = true;

    const failure = await play().catch((error: unknown) => error);

    expect(spotifyHttpFailure(failure)).toMatchObject({
      status: 409,
      code: "no-active-device",
      message:
        "Spotify says it has no active device to play on. Play any song in the Spotify app for " +
        "a moment, then press Play here again.",
      details: { devices: [{ name: "Device mac", isControllable: true }] },
    });
    expect(facts(log[0])).toMatchObject({
      case: "no-active-device",
      refused: [{ ...REFUSED_NO_ACTIVE, device: "Computer" }],
      deviceCount: 1,
      devices: [{ type: "Computer", active: false, restricted: false }],
    });
  });

  it("does not call an unread device list an empty one", async () => {
    const { spotify, play, log } = setup();
    spotify.listDevices = async () => {
      throw new SpotifyRateLimitedError(30, false, { status: 429, reason: null, wording: null });
    };

    const failure = await play().catch((error: unknown) => error);

    expect(failure).toMatchObject({ code: "no-active-device", devices: null });
    expect(spotifyHttpFailure(failure)).not.toHaveProperty("details");
    expect(facts(log[0])).toMatchObject({
      refused: [{ request: "devices", status: 429, reason: null }, REFUSED_NO_ACTIVE],
      deviceCount: null,
    });
  });

  it("plays on a computer when the active device is one that takes no commands", async () => {
    const { spotify, play } = setup();
    spotify.devices = [
      device("car", { type: "Automobile", isActive: true, isRestricted: true }),
      device("phone", { type: "Smartphone" }),
      device("mac"),
    ];

    const started = await play();

    expect(spotify.playing?.isPlaying).toBe(true);
    expect(started.device.name).toBe("Device mac");
  });

  it("asks where, and starts nothing, when all that is open is idle and no computer", async () => {
    const { spotify, play, log } = setup();
    spotify.devices = [device("speaker", { name: "Kitchen speaker", type: "Speaker" })];

    const failure = await play().catch((error: unknown) => error);

    expect(spotifyHttpFailure(failure)).toMatchObject({
      status: 409,
      code: "device-not-chosen",
      message:
        "It is not clear on which device Spotify should play, so nothing was started. Choose " +
        "a device for it.",
      details: { devices: [{ name: "Kitchen speaker", isControllable: true }] },
    });
    expect(spotify.playerCalls).toEqual(["devices"]);
    expect(facts(log[0])).toMatchObject({ case: "device-not-chosen", refused: [] });
  });

  it("leaves a refusal that is not about the device as it was", async () => {
    const { spotify, play, log } = setup();
    spotify.devices = [device("mac", { isActive: true })];
    spotify.startPlayback = async () => {
      throw new SpotifyForbiddenError({ status: 403, reason: "UNKNOWN", wording: null });
    };

    await expect(play()).rejects.toBeInstanceOf(SpotifyForbiddenError);
    expect(facts(log[0])).toMatchObject({
      case: "SpotifyForbiddenError",
      refused: [{ status: 403, reason: "UNKNOWN" }],
      devices: [{ type: "Computer", active: true, restricted: false }],
    });
  });

  it("lets a dead token through, to be refreshed and the Play run again", async () => {
    const { spotify, play } = setup();
    spotify.listDevices = async () => {
      throw new SpotifyUnauthorizedError();
    };

    await expect(play()).rejects.toBeInstanceOf(SpotifyUnauthorizedError);
  });
});

describe("a 404 in words nobody has seen before", () => {
  /** The reference does not list a 404 for Play, so what one says is anybody's guess. */
  const answerNotFound = (spotify: FakeSpotifyApi, whenAimedAt: string | null) => {
    const startPlayback = spotify.startPlayback.bind(spotify);
    spotify.startPlayback = async (token, input) => {
      if (input.deviceId !== whenAimedAt) return startPlayback(token, input);
      spotify.playerCalls.push("play: not found");
      throw new SpotifyNotFoundError({ status: 404, reason: null, wording: null });
    };
  };

  it("is about the device when none is listed any more", async () => {
    const { spotify, play, log } = setup();
    answerNotFound(spotify, "mac");
    spotify.devices = [device("mac")];
    closeAfterListing(spotify, "mac");

    await expect(play()).rejects.toMatchObject({ code: "no-device", devices: [] });
    expect(facts(log[0])).toMatchObject({
      case: "no-device",
      refused: [{ status: 404, reason: null, wording: null }],
      deviceCount: 0,
    });
  });

  it("is about the device when the one it was aimed at is not listed any more", async () => {
    const { spotify, playOn } = setup();
    answerNotFound(spotify, "speaker");
    spotify.devices = [device("mac"), device("speaker")];
    closeAfterListing(spotify, "speaker");

    await expect(playOn("speaker")).rejects.toMatchObject({ code: "device-gone" });
  });

  it("is about the track when the device is there", async () => {
    const { spotify, play, playOn } = setup();
    spotify.devices = [device("mac", { isActive: true })];
    answerNotFound(spotify, "mac");
    await expect(play()).rejects.toBeInstanceOf(SpotifyTrackUnavailableError);
    await expect(playOn("mac")).rejects.toBeInstanceOf(SpotifyTrackUnavailableError);
  });

  it("is about the device when that is listed and nothing is active", async () => {
    const { spotify, playOn } = setup();
    spotify.devices = [device("mac")];
    answerNotFound(spotify, "mac");

    await expect(playOn("mac")).rejects.toMatchObject({
      code: "no-active-device",
      devices: [{ name: "Device mac" }],
    });
  });

  it("is about the track, as far as anyone can tell, when the list cannot be read", async () => {
    const { spotify, play } = setup();
    answerNotFound(spotify, null);
    spotify.listDevices = async () => {
      throw new SpotifyUpstreamError("Spotify answered 500");
    };

    await expect(play()).rejects.toMatchObject({
      name: "SpotifyTrackUnavailableError",
      message: expect.stringContaining("did not say why"),
    });
  });

  it("does not blame the track alone when the device may have gone", async () => {
    const { spotify, service, playOn } = setup();
    spotify.devices = [device("mac", { isActive: true })];
    await service.devices(WORKSPACE);
    answerNotFound(spotify, "mac");
    await expect(playOn("mac")).rejects.toThrow(/could not find this track/);
    spotify.listDevices = async () => {
      throw new SpotifyUpstreamError("Spotify answered 500");
    };
    await expect(playOn("mac")).rejects.toThrow(
      /did not say why.*Check that Spotify is open, then press Play again\.$/,
    );
  });
});

describe("a Spotify that says not to ask for a while", () => {
  /** Spotify's limit runs for this long from now. */
  function limit(spotify: FakeSpotifyApi, seconds: number | null, isQuota = false) {
    const listDevices = spotify.listDevices.bind(spotify);
    spotify.listDevices = async () => {
      spotify.playerCalls.push("devices: 429");
      throw new SpotifyRateLimitedError(seconds, isQuota, {
        status: 429,
        reason: null,
        wording: null,
      });
    };
    return () => {
      spotify.listDevices = listDevices;
    };
  }

  it("is not asked again until then, by any read of the workspace", async () => {
    const { service, spotify, pass } = setup();
    spotify.devices = [device("mac", { isActive: true })];
    const lift = limit(spotify, 120);

    const failure = await service.devices(WORKSPACE).catch((error: unknown) => error);
    expect(spotifyHttpFailure(failure)).toEqual({
      status: 503,
      message: "Spotify is limiting requests right now.",
      details: { retryAfterSeconds: 120 },
    });
    lift();

    pass(20);
    // Ten windows that get the focus, and a look at what is playing.
    for (let read = 0; read < 10; read += 1) {
      const again = await service.devices(WORKSPACE).catch((error: unknown) => error);
      expect(spotifyHttpFailure(again)).toMatchObject({ details: { retryAfterSeconds: 100 } });
    }
    await expect(service.state(WORKSPACE)).rejects.toBeInstanceOf(SpotifyRateLimitedError);
    expect(spotify.playerCalls).toEqual(["devices: 429"]);

    pass(100);
    expect((await service.devices(WORKSPACE)).devices).toHaveLength(1);
    expect((await service.state(WORKSPACE)).device?.name).toBe("Device mac");
  });

  it("is not asked what is on either, and the song that has waited is not started", async () => {
    const { service, spotify } = setup();
    spotify.devices = [device("mac")];
    await service.devices(WORKSPACE);
    const lift = limit(spotify, 120);
    await service.devices(WORKSPACE, true).catch(() => undefined);
    lift();
    spotify.playerCalls.length = 0;
    const start = service.play(WORKSPACE, {
      trackId: TRACK,
      positionMs: 0,
      startedBy: "wait",
      deviceRef: deviceRef(WORKSPACE, "mac"),
    });
    await expect(start).rejects.toBeInstanceOf(SpotifyRateLimitedError);
    expect(spotify.playerCalls).toEqual([]);
  });

  it("is still told to play and to pause, which only the DJ asks for", async () => {
    const { service, spotify, play } = setup();
    spotify.devices = [device("mac", { isActive: true })];
    const lift = limit(spotify, 120);
    await service.devices(WORKSPACE).catch(() => undefined);
    lift();

    await play();
    await service.pause(WORKSPACE);

    expect(spotify.playerCalls).toEqual(["devices: 429", `play:${SPOTIFY_ID}@0`, "pause"]);
  });

  it("is heard when it says so to a Play, and to the reads a Play makes", async () => {
    for (const isOnDevice of [true, false]) {
      const { service, spotify, play, playOn } = setup();
      spotify.devices = [device("mac", { isActive: true })];
      limit(spotify, 60);

      // Where Spotify is active it plays, and only where that is is not known.
      if (isOnDevice) await expect(playOn("mac")).rejects.toBeInstanceOf(SpotifyRateLimitedError);
      else await play();
      await expect(service.state(WORKSPACE)).rejects.toMatchObject({ retryAfterSeconds: 60 });
      expect(spotify.playerCalls).not.toContain("state");
    }
  });

  it("is left alone for as long as it counts when it does not say how long", async () => {
    for (const [isQuota, seconds] of [
      [false, 30],
      [true, 300],
    ] as const) {
      const { service, spotify, pass } = setup();
      const lift = limit(spotify, null, isQuota);
      await expect(service.devices(WORKSPACE)).rejects.toMatchObject({
        retryAfterSeconds: seconds,
        quotaExceeded: isQuota,
      });
      lift();
      pass(seconds - 1);
      await expect(service.devices(WORKSPACE)).rejects.toBeInstanceOf(SpotifyRateLimitedError);
      pass(1);
      expect(await service.devices(WORKSPACE)).toEqual({ devices: [], defaultRef: null });
    }
  });

  it("is left alone for no longer than it said, when the server's clock is set back", async () => {
    const { service, spotify, pass } = setup();
    const lift = limit(spotify, 30);
    await service.devices(WORKSPACE).catch(() => undefined);
    lift();

    pass(-3_600);
    await expect(service.devices(WORKSPACE)).rejects.toMatchObject({ retryAfterSeconds: 30 });
    pass(29);
    await expect(service.devices(WORKSPACE)).rejects.toMatchObject({ retryAfterSeconds: 1 });
    pass(1);
    expect(await service.devices(WORKSPACE)).toEqual({ devices: [], defaultRef: null });
  });

  it("is left alone for as long as it said, also when it says no again without a time", async () => {
    const { service, spotify, pass } = setup();
    const lift = limit(spotify, 3_600);
    await service.devices(WORKSPACE).catch(() => undefined);
    lift();

    pass(100);
    spotify.failNextWith = new SpotifyRateLimitedError(null, false);
    await expect(service.pause(WORKSPACE)).rejects.toMatchObject({ retryAfterSeconds: 3_500 });
    await expect(service.state(WORKSPACE)).rejects.toMatchObject({ retryAfterSeconds: 3_500 });

    // With a time it is the newer word, whichever way it goes.
    spotify.failNextWith = new SpotifyRateLimitedError(5, false);
    await expect(service.pause(WORKSPACE)).rejects.toMatchObject({ retryAfterSeconds: 5 });
    pass(5);
    expect(await service.devices(WORKSPACE)).toEqual({ devices: [], defaultRef: null });
  });

  it("is asked for another workspace, which is another account", async () => {
    const { service, spotify } = setup();
    const lift = limit(spotify, 120);
    await service.devices(WORKSPACE).catch(() => undefined);
    lift();

    expect(await service.devices("workspace-2")).toEqual({ devices: [], defaultRef: null });
  });
});

describe("a device the DJ chose", () => {
  it("is played on, wherever Spotify is active, with one read and one command", async () => {
    const { spotify, playOn, log } = setup();
    spotify.devices = [
      device("mac", { isActive: true }),
      device("speaker", { name: "Booth", type: "Speaker" }),
    ];

    const started = await playOn("speaker");

    expect(started.device).toEqual({
      ref: deviceRef(WORKSPACE, "speaker"),
      name: "Booth",
      type: "Speaker",
      isActive: true,
    });
    expect(spotify.playerCalls).toEqual(["devices", `play:${SPOTIFY_ID}@0→speaker`]);
    expect(log).toEqual([]);
  });

  it("is not swapped for another when it has gone, and nothing is sent", async () => {
    const { spotify, playOn, log } = setup();
    spotify.devices = [device("mac", { isActive: true, name: "Studio Mac" })];

    const failure = await playOn("speaker").catch((error: unknown) => error);

    expect(spotifyHttpFailure(failure)).toMatchObject({
      status: 409,
      code: "device-gone",
      details: { devices: [{ name: "Studio Mac", isControllable: true }] },
    });
    expect(spotify.playerCalls).toEqual(["devices"]);
    // Nothing was refused, and the line is still there to be read.
    expect(facts(log[0])).toMatchObject({ case: "device-gone", refused: [], deviceCount: 1 });
  });

  it("is not all there is to say when nothing at all is listed", async () => {
    const { playOn } = setup();

    await expect(playOn("speaker")).rejects.toMatchObject({ code: "no-device", devices: [] });
  });

  it("can go between the read and the command", async () => {
    const { spotify, playOn } = setup();
    spotify.devices = [device("mac"), device("speaker")];
    closeAfterListing(spotify, "speaker");

    await expect(playOn("speaker")).rejects.toMatchObject({ code: "device-gone" });
    expect(spotify.playing).toBeNull();
  });

  it("is refused in its own words when it takes no commands", async () => {
    const { spotify, playOn } = setup();
    spotify.devices = [device("mac"), device("car", { isRestricted: true })];

    const failure = await playOn("car").catch((error: unknown) => error);

    expect(spotifyHttpFailure(failure)).toMatchObject({
      status: 409,
      code: "device-unusable",
      message:
        "Spotify does not let other apps control the device it was going to play on. Choose " +
        "another device, then press Play again.",
    });
    expect(spotify.playerCalls).toEqual(["devices"]);
  });

  it("cannot be named by anything but its reference in this workspace", async () => {
    const { service, spotify } = setup();
    spotify.devices = [device("mac")];

    for (const ref of ["mac", deviceRef("workspace-2", "mac")]) {
      await expect(
        service.play(WORKSPACE, { trackId: TRACK, positionMs: 0, deviceRef: ref }),
      ).rejects.toBeInstanceOf(SpotifyDeviceProblemError);
    }
    expect(spotify.playing).toBeNull();
  });
});

describe("a set that plays on", () => {
  /** Playing on the MacBook, with the note of it as old as this. */
  async function playing(ageSeconds: number) {
    const world = setup();
    const { spotify, service, pass } = world;
    spotify.devices = [device("mac", { isActive: true }), device("phone", { type: "Smartphone" })];
    await service.devices(WORKSPACE);
    pass(ageSeconds);
    spotify.playerCalls.length = 0;
    return world;
  }

  /** The next song of a set that was on this device. */
  const goOnFrom =
    ({ service }: ReturnType<typeof setup>, deviceId = "mac") =>
    (mayGoElsewhere: boolean) =>
      service.play(WORKSPACE, {
        trackId: TRACK,
        positionMs: 0,
        startedBy: "set",
        deviceRef: deviceRef(WORKSPACE, deviceId),
        mayGoElsewhere,
      });

  it.each([5, 300, 3 * 3_600])("asks for no list, %s seconds after the last", async (age) => {
    const { spotify, playOn } = await playing(age);

    expect((await playOn("mac")).device).toMatchObject({ name: "Device mac", isActive: true });
    expect(spotify.playerCalls).toEqual([`play:${SPOTIFY_ID}@0→mac`]);
  });

  it("goes on on a device that Spotify plays on and leaves out of its list", async () => {
    const { spotify, service, playOn, pass } = setup();
    spotify.devices = [device("tv", { name: "Living room TV", isActive: true })];
    spotify.unlisted.add("tv");
    await service.state(WORKSPACE);
    for (const seconds of [1, 70, 600]) {
      pass(seconds);
      expect((await service.devices(WORKSPACE, true)).devices).toEqual([]);
      expect((await playOn("tv")).device.name).toBe("Living room TV");
    }
  });

  it("goes by the player's answers too, which a playing set asks for anyway", async () => {
    const { spotify, service, playOn, pass } = await playing(0);
    spotify.devices = [device("mac"), device("booth", { name: "Booth", isActive: true })];
    pass(300);
    const { device: on } = await service.state(WORKSPACE);
    expect(on?.ref).toBe(deviceRef(WORKSPACE, "booth"));

    expect((await playOn("booth")).device.name).toBe("Booth");
    expect(spotify.playerCalls).toEqual(["state", `play:${SPOTIFY_ID}@0→booth`]);
  });

  it("is still told when the device has left, whichever way that comes out", async () => {
    const { spotify, playOn } = await playing(5);
    spotify.devices = [device("phone", { type: "Smartphone" })];

    // Spotify is told to play on it, says no, and is asked what there is.
    for (let time = 1; time <= 2; time += 1) {
      const failure = await playOn("mac").catch((error: unknown) => error);
      expect(failure).toMatchObject({ code: "device-gone", devices: [{ name: "Device phone" }] });
      expect(spotify.playing).toBeNull();
      expect(spotify.playerCalls.splice(0)).toEqual([`play:${SPOTIFY_ID}@0→mac`, "devices"]);
    }
  });

  it("goes where a set goes without a device when its own has gone and nobody chose it", async () => {
    const world = await playing(5);
    const { spotify } = world;
    const goOn = goOnFrom(world);
    spotify.devices = [device("office", { name: "Office iMac" }), device("tv", { type: "TV" })];
    await expect(goOn(false)).rejects.toMatchObject({ code: "device-gone" });
    expect((await goOn(true)).device.name).toBe("Office iMac");

    // Two computers, or somebody's phone in use: that is for the DJ to say.
    for (const other of [device("spare"), device("phone", { type: "Smartphone", isActive: true })]) {
      spotify.playing = null;
      spotify.devices = [device("office"), other];
      await expect(goOn(true)).rejects.toMatchObject({ code: "device-gone" });
      expect(spotify.playing).toBeNull();
    }
    spotify.devices = [];
    await expect(goOn(true)).rejects.toMatchObject({ code: "no-device", devices: [] });
  });

  it("does not go there over music that is on, or when Spotify does not say", async () => {
    const world = await playing(5);
    const { spotify } = world;
    const goOn = goOnFrom(world);
    // The listener has put something on where the set would go.
    spotify.devices = [device("office", { name: "Office iMac", isActive: true })];
    spotify.playing = { trackId: "their-own", positionMs: 0, isPlaying: true };
    const held = { code: "device-gone", devices: [{ name: "Office iMac", isActive: true }] };
    await expect(goOn(true)).rejects.toMatchObject(held);

    const getPlayback = spotify.getPlayback.bind(spotify);
    spotify.getPlayback = async () => {
      throw new SpotifyUpstreamError("Spotify answered 502");
    };
    await expect(goOn(true)).rejects.toMatchObject(held);
    expect(spotify.playing.trackId).toBe("their-own");

    // On the same screen, with the music paused.
    spotify.getPlayback = getPlayback;
    spotify.playing = { ...spotify.playing, isPlaying: false };
    expect((await goOn(true)).device.name).toBe("Office iMac");
  });

  it("asks about the device that somebody has begun to play on since the list", async () => {
    const world = await playing(5);
    const { spotify } = world;
    spotify.devices = [device("office", { name: "Office iMac" })];
    const getPlayback = spotify.getPlayback.bind(spotify);
    spotify.getPlayback = async (token) => {
      spotify.devices = [device("office", { name: "Office iMac", isActive: true })];
      spotify.playing = { trackId: "their-own", positionMs: 0, isPlaying: true };
      return getPlayback(token);
    };
    await expect(goOnFrom(world)(true)).rejects.toMatchObject({
      code: "device-gone",
      devices: [{ name: "Office iMac", isActive: true }],
    });
  });

  it("does not go there while its own device may still be there", async () => {
    // Not heard of since the server started, and so not asked.
    const restarted = setup();
    restarted.spotify.devices = [device("office")];
    await expect(goOnFrom(restarted)(true)).rejects.toMatchObject({ code: "device-gone" });
    expect(restarted.spotify.playerCalls).toEqual(["devices"]);

    // Refused by Spotify, and in its list.
    const world = await playing(5);
    world.spotify.devices = [device("phone", { type: "Smartphone" }), device("office")];
    const { startPlayback } = world.spotify;
    world.spotify.startPlayback = (token, input) =>
      startPlayback.call(world.spotify, token, { ...input, deviceId: "not there" });
    await expect(goOnFrom(world, "phone")(true)).rejects.toMatchObject({ code: "device-gone" });
    expect(world.spotify.playerCalls).toEqual([`play:${SPOTIFY_ID}@0→not there`, "devices"]);
  });

  it("is still told when the device takes no commands any more", async () => {
    const { spotify, playOn } = await playing(5);
    spotify.devices = [device("mac", { isActive: true, isRestricted: true })];

    await expect(playOn("mac")).rejects.toMatchObject({ code: "device-unusable" });
  });

  it("knows nothing about the devices of another workspace", async () => {
    const { spotify, service, library } = await playing(5);
    library.set(`workspace-2/${TRACK}`, {
      sourceProvider: "spotify",
      sourceExternalId: SPOTIFY_ID,
    });
    spotify.listDevices = async () => {
      throw new SpotifyUpstreamError("Spotify answered 502");
    };

    await expect(
      service.play("workspace-2", {
        trackId: TRACK,
        positionMs: 0,
        deviceRef: deviceRef(WORKSPACE, "mac"),
      }),
    ).rejects.toBeInstanceOf(SpotifyUpstreamError);
    expect(spotify.playing).toBeNull();
  });
});

describe("a device that has no id", () => {
  const TV = { ...device("tv", { type: "TV", isActive: true }), id: null };
  const goOn = ({ service }: ReturnType<typeof setup>) =>
    service.play(WORKSPACE, { trackId: TRACK, positionMs: 0, startedBy: "set" });

  it("does not stop the set that was started on it, listed or not", async () => {
    for (const isListed of [true, false]) {
      const world = setup();
      const { spotify, service, play } = world;
      spotify.devices = [TV];
      const listDevices = spotify.listDevices.bind(spotify);
      spotify.listDevices = async () => [];
      await play();
      if (isListed) spotify.listDevices = listDevices;

      // The player names it, and that says nothing that could be sent.
      expect((await service.state(WORKSPACE)).device).toMatchObject({ ref: null, type: "TV" });
      await goOn(world);
      await service.devices(WORKSPACE, true);
      await goOn(world);
      expect(spotify.playerCalls.filter((call) => call.startsWith("play"))).toEqual([
        `play:${SPOTIFY_ID}@0`,
        `play:${SPOTIFY_ID}@0`,
        `play:${SPOTIFY_ID}@0`,
      ]);
    }
  });

  it("holds while others are open, as long as none of them is the active one", async () => {
    const world = setup();
    const { spotify, service, play } = world;
    spotify.devices = [TV];
    const listDevices = spotify.listDevices.bind(spotify);
    spotify.listDevices = async () => [];
    await play();
    spotify.listDevices = async (token) => (await listDevices(token)).filter(({ id }) => id !== null);
    spotify.devices = [TV, device("mac")];
    await service.devices(WORKSPACE, true);
    expect((await goOn(world)).device.ref).toBeNull();
    expect(spotify.devices).toMatchObject([{ type: "TV", isActive: true }, { isActive: false }]);

    // The TV is closed, and the set goes where one goes without a device.
    spotify.devices = [device("mac")];
    expect((await goOn(world)).device).toMatchObject({ name: "Device mac" });
  });

  it("is where the set is for as long as it is heard there, and a quarter of an hour more", async () => {
    const world = setup();
    const { spotify, service, play, pass } = world;
    spotify.devices = [TV];
    spotify.listDevices = async () => [];
    await play();
    for (let look = 0; look < 3; look += 1) {
      pass(10 * 60);
      await service.state(WORKSPACE);
    }
    pass(14 * 60);
    await goOn(world);
    // By then it may be anybody's device, with their own music on it.
    pass(16 * 60);
    await expect(goOn(world)).rejects.toMatchObject({ code: "no-device" });
  });

  it("is where the set is after any time, once Spotify names it again with nothing on", async () => {
    const world = setup();
    const { spotify, service, play, pass } = world;
    spotify.devices = [TV];
    spotify.listDevices = async () => [];
    await play();
    await service.state(WORKSPACE);
    pass(40 * 60);

    // Another one that cannot be named, or that one with somebody's music on it.
    const theirs = { trackId: "their-own", positionMs: 0, isPlaying: true };
    for (const [device, playing] of [
      [{ ...TV, name: "The neighbours' TV" }, { ...theirs, isPlaying: false }],
      [TV, theirs],
    ] as const) {
      spotify.devices = [device];
      spotify.playing = playing;
      await service.state(WORKSPACE);
      await expect(goOn(world)).rejects.toMatchObject({ code: "no-device" });
      expect(spotify.playing).toEqual(playing);
    }

    spotify.playing = { ...theirs, isPlaying: false };
    await service.state(WORKSPACE);
    await goOn(world);
    expect(spotify.playing).toMatchObject({ trackId: SPOTIFY_ID, isPlaying: true });
  });

  it("is no reason to go on once another device is the active one", async () => {
    const world = setup();
    const { spotify, service, play } = world;
    spotify.devices = [TV];
    spotify.listDevices = async () => [];
    await play();
    spotify.devices = [device("phone", { type: "Smartphone", isActive: true })];
    await service.state(WORKSPACE);
    await expect(goOn(world)).rejects.toMatchObject({ code: "no-device" });
  });
});

describe("another account in the same workspace", () => {
  it("is not sent the devices of the one before", async () => {
    const { spotify, service, playOn, connectAgain } = setup();
    spotify.devices = [device("mac", { isActive: true })];
    await service.devices(WORKSPACE);
    await playOn("mac");
    spotify.playerCalls.length = 0;

    connectAgain("2026-12-25T09:00:00.000Z");
    spotify.devices = [device("office")];
    await expect(playOn("mac")).rejects.toMatchObject({ code: "device-gone" });
    expect(spotify.playerCalls).toEqual(["devices"]);
  });
});

describe("the browser tab", () => {
  it("is played in by its reference, whether or not Spotify lists it yet", async () => {
    const { spotify, service, playOn } = setup();
    spotify.devices = [device("mac", { isActive: true }), device("tab-id")];
    spotify.unlisted.add("tab-id");
    // What was open a moment ago is not what is open now.
    await service.devices(WORKSPACE);
    spotify.playerCalls.length = 0;

    const { ref } = await service.openTab(WORKSPACE, USER, "tab-id");
    expect(ref).toBe(deviceRef(WORKSPACE, "tab-id"));
    const { device: on } = await playOn("tab-id");

    expect(on).toEqual({ ref, name: "FlowGraph tab", type: "Tab", isActive: true });
    expect(spotify.playerCalls).toEqual([`play:${SPOTIFY_ID}@0→tab-id`]);
    await service.devices(WORKSPACE);
    expect(spotify.playerCalls.at(-1)).toBe("devices");
  });

  it("is played in only when it is named, however active it is", async () => {
    const { spotify, service, play } = setup();
    const tab = device("tab-id", { name: "FlowGraph tab", isActive: true });
    spotify.devices = [tab];

    // Pressed in another window, which does not name it.
    expect(await service.devices(WORKSPACE)).toEqual({
      devices: [
        {
          ref: deviceRef(WORKSPACE, "tab-id"),
          name: "FlowGraph tab",
          type: "Tab",
          isActive: true,
          isControllable: true,
        },
      ],
      defaultRef: null,
    });
    await expect(play()).rejects.toMatchObject({ code: "no-device" });
    spotify.devices = [tab, device("mac")];
    expect((await play()).device.name).toBe("Device mac");
    expect(spotify.playerCalls.filter((call) => call.startsWith("play"))).toEqual([
      `play:${SPOTIFY_ID}@0→mac`,
    ]);
  });

  it("is a device like the others when it has been closed", async () => {
    const { spotify, service, playOn } = setup();
    await service.openTab(WORKSPACE, USER, "tab-id");
    spotify.devices = [device("mac")];

    await expect(playOn("tab-id")).rejects.toMatchObject({
      code: "device-gone",
      devices: [{ name: "Device mac" }],
    });
  });

  it("is let in for nobody who may not have a key, nor without a connection", async () => {
    const { service } = setup();
    await expect(service.openTab(WORKSPACE, "user-2", "tab-id")).rejects.toThrow(
      SpotifyTabPermissionError,
    );
    await expect(
      setup({ connected: false }).service.openTab(WORKSPACE, USER, "tab-id"),
    ).rejects.toThrow(SpotifyNotConnectedError);
  });

  it("is let in only to an account that lets songs be played", async () => {
    const { service } = setup({ scopes: [...READ_ONLY_SCOPES, "streaming"] });

    await expect(service.openTab(WORKSPACE, USER, "tab-id")).rejects.toThrow(
      SpotifyPlaybackPermissionError,
    );
  });
});

describe("a start that nobody pressed", () => {
  const start = (
    { service }: ReturnType<typeof setup>,
    startedBy: "set" | "wait",
    deviceId?: string,
  ) =>
    service.play(WORKSPACE, {
      trackId: TRACK,
      positionMs: 0,
      startedBy,
      ...(deviceId === undefined ? {} : { deviceRef: deviceRef(WORKSPACE, deviceId) }),
    });

  it("goes to the only computer when none was named", async () => {
    const world = setup();
    world.spotify.devices = [device("mac"), device("tv", { type: "TV" })];

    expect((await start(world, "set")).device.name).toBe("Device mac");
  });

  it("is not made on a speaker, or a phone with somebody's music on it", async () => {
    for (const open of [
      device("speaker", { type: "Speaker" }),
      device("phone", { type: "Smartphone", isActive: true }),
    ]) {
      const world = setup();
      world.spotify.devices = [open];

      await expect(start(world, "set")).rejects.toMatchObject({
        code: "device-not-chosen",
        devices: [{ name: open.name }],
      });
      expect(world.spotify.playerCalls).toEqual(["devices"]);
    }
  });

  it("is not made anywhere when it cannot be seen what is open", async () => {
    const world = setup();
    world.spotify.devices = [device("speaker", { type: "Speaker", isActive: true })];
    world.spotify.listDevices = async () => {
      throw new SpotifyRateLimitedError(30, false);
    };

    await expect(start(world, "set")).rejects.toMatchObject({
      code: "device-not-chosen",
      devices: null,
    });
    // Nor is it asked again for while Spotify is to be left alone.
    await expect(start(world, "set")).rejects.toMatchObject({ code: "device-not-chosen" });
    expect(world.spotify.playerCalls).toEqual([]);
  });

  it("goes on where the song before it went, for as long as nothing says where that is", async () => {
    const world = setup();
    const { spotify, service } = world;
    const listDevices = spotify.listDevices.bind(spotify);
    spotify.devices = [device("speaker", { type: "Speaker", isActive: true })];
    spotify.listDevices = async () => {
      throw new SpotifyUpstreamError("Spotify answered 502");
    };
    const command = `play:${SPOTIFY_ID}@0`;
    await world.play();
    await start(world, "set");
    expect(spotify.playerCalls).toEqual([command, command]);

    // Once Spotify has said what is open it is for the DJ to say which.
    spotify.devices = [device("speaker", { type: "Speaker" })];
    spotify.listDevices = listDevices;
    await service.devices(WORKSPACE);
    spotify.listDevices = async () => {
      throw new SpotifyUpstreamError("Spotify answered 502");
    };
    await expect(start(world, "set")).rejects.toMatchObject({ code: "device-not-chosen" });
  });

  it("goes over no music that is on by then, when the song has waited", async () => {
    const world = setup();
    const { spotify, log } = world;
    spotify.devices = [device("mac", { isActive: true })];
    // The listener is quicker: it begins while the devices are being listed.
    const listDevices = spotify.listDevices.bind(spotify);
    spotify.listDevices = async (token) => {
      spotify.playing = { trackId: "their-own", positionMs: 0, isPlaying: true };
      return listDevices(token);
    };

    const failure = await start(world, "wait", "mac").catch((error: unknown) => error);

    // With the device that it is on, which need not be the one that was named.
    expect(spotifyHttpFailure(failure)).toMatchObject({
      status: 409,
      code: "in-use",
      details: { devices: [{ ref: deviceRef(WORKSPACE, "mac"), isActive: true }] },
    });
    expect(spotify.playing?.trackId).toBe("their-own");
    expect(spotify.playerCalls).toEqual(["devices", "state"]);
    expect(facts(log[0])).toMatchObject({ case: "in-use", refused: [] });
  });

  it("tells whoever looks next that another device has become the active one", async () => {
    const world = setup();
    const { spotify, service } = world;
    spotify.devices = [device("mac", { isActive: true }), device("phone")];
    await service.devices(WORKSPACE);
    spotify.devices = [device("mac"), device("phone", { isActive: true })];
    spotify.playing = { trackId: "their-own", positionMs: 0, isPlaying: true };
    await expect(start(world, "wait", "mac")).rejects.toMatchObject({ code: "in-use" });
    // The list from a moment ago is not given out again.
    const { devices } = await service.devices(WORKSPACE);
    expect(devices).toMatchObject([{ isActive: false }, { isActive: true }]);
  });

  it("is made when it has waited and nothing is on, straight after the look", async () => {
    const world = setup();
    world.spotify.devices = [device("mac", { isActive: true })];
    world.spotify.playing = { trackId: "their-own", positionMs: 9_000, isPlaying: false };

    await start(world, "wait", "mac");
    expect(world.spotify.playerCalls).toEqual(["devices", "state", `play:${SPOTIFY_ID}@0→mac`]);
  });

  it("is not made when it has waited and Spotify does not say what is on", async () => {
    const world = setup();
    world.spotify.devices = [device("mac")];
    world.spotify.getPlayback = async () => {
      throw new SpotifyUpstreamError("Spotify answered 502");
    };

    await expect(start(world, "wait", "mac")).rejects.toBeInstanceOf(SpotifyUpstreamError);
    expect(world.spotify.playing).toBeNull();
  });
});

describe("the device list", () => {
  it("says which are active, which take commands, and where Play would go", async () => {
    const { service, spotify } = setup();
    spotify.devices = [
      device("phone", { name: "Phone", type: "Smartphone" }),
      device("mac", { name: "Studio Mac" }),
      device("car", { name: "Car", type: "Automobile", isActive: true, isRestricted: true }),
    ];

    expect(await service.devices(WORKSPACE)).toEqual({
      devices: [
        {
          ref: deviceRef(WORKSPACE, "phone"),
          name: "Phone",
          type: "Smartphone",
          isActive: false,
          isControllable: true,
        },
        {
          ref: deviceRef(WORKSPACE, "mac"),
          name: "Studio Mac",
          type: "Computer",
          isActive: false,
          isControllable: true,
        },
        {
          ref: deviceRef(WORKSPACE, "car"),
          name: "Car",
          type: "Automobile",
          isActive: true,
          isControllable: false,
        },
      ],
      defaultRef: deviceRef(WORKSPACE, "mac"),
    });
    // A read, and nothing but.
    expect(spotify.playerCalls).toEqual(["devices"]);
  });

  it("points at no device that is neither active nor a computer", async () => {
    const { service, spotify } = setup();
    spotify.devices = [device("speaker", { type: "Speaker" })];

    expect((await service.devices(WORKSPACE)).defaultRef).toBeNull();
  });

  it("is asked for once, however many tabs look for a device", async () => {
    const { service, spotify, pass } = setup();
    spotify.devices = [device("mac")];
    // Three tabs, each of them every five seconds for a minute, out of step.
    for (let second = 0; second < 60; second += 1) {
      if (second % 5 === 0) {
        await Promise.all([service.devices(WORKSPACE), service.devices(WORKSPACE)]);
      }
      if (second % 5 === 2) expect((await service.devices(WORKSPACE)).devices).toHaveLength(1);
      pass(1);
    }
    expect(spotify.playerCalls).toHaveLength(12);
  });

  it("is asked for anew by a DJ who has just opened Spotify", async () => {
    const { service, spotify } = setup();
    spotify.devices = [device("mac")];
    await service.devices(WORKSPACE);
    spotify.devices = [device("mac"), device("phone", { type: "Smartphone" })];

    expect((await service.devices(WORKSPACE)).devices).toHaveLength(1);
    expect((await service.devices(WORKSPACE, true)).devices).toHaveLength(2);
    // Which is the answer that the others get.
    expect((await service.devices(WORKSPACE)).devices).toHaveLength(2);
    expect(spotify.playerCalls).toHaveLength(2);
  });

  it("is asked for again when the last answer was a no", async () => {
    const { service, spotify } = setup();
    spotify.failNextWith = new SpotifyUpstreamError("Spotify answered 502");
    const both = await Promise.allSettled([
      service.devices(WORKSPACE),
      service.devices(WORKSPACE),
    ]);

    expect(both.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
    expect(await service.devices(WORKSPACE)).toEqual({ devices: [], defaultRef: null });
  });

  it("is not the one from before a song was played on another device, or moved to it", async () => {
    const { service, spotify, playOn } = setup();
    spotify.devices = [device("mac", { isActive: true }), device("phone", { type: "Smartphone" })];
    const active = async () =>
      (await service.devices(WORKSPACE)).devices.find((each) => each.isActive)?.name;
    expect(await active()).toBe("Device mac");

    await playOn("phone");
    expect(await active()).toBe("Device phone");

    spotify.devices = [device("mac", { isActive: true }), device("phone", { type: "Smartphone" })];
    await service.state(WORKSPACE);
    expect(await active()).toBe("Device mac");
  });

  it("is read anew for a Play, which must not miss a Spotify that has just been opened", async () => {
    const { service, spotify, play } = setup();
    expect((await service.devices(WORKSPACE)).devices).toEqual([]);

    spotify.devices = [device("mac")];
    expect((await play()).device.name).toBe("Device mac");
  });

  it("is not given to an account that was connected in the meantime", async () => {
    const devices = new SpotifyKnownDevices(() => 0);
    const ask = (id: string) => () => Promise.resolve([device(id)]);
    await devices.look(WORKSPACE, "token", ask("mac"));

    expect(await devices.look(WORKSPACE, "token", ask("new"))).toMatchObject([{ id: "mac" }]);
    expect(await devices.look(WORKSPACE, "other", ask("theirs"))).toMatchObject([{ id: "theirs" }]);
  });

  it("is empty, with nowhere to play, when Spotify lists none", async () => {
    const { service } = setup();

    expect(await service.devices(WORKSPACE)).toEqual({ devices: [], defaultRef: null });
  });
});

describe("the log", () => {
  it("is quiet about a Play that works and a pause that pauses", async () => {
    const { service, spotify, play, log } = setup();
    spotify.devices = [device("mac", { isActive: true })];

    await play();
    await service.pause(WORKSPACE);

    expect(log).toEqual([]);
  });

  it("is quiet when Spotify was never asked", async () => {
    const { play, log } = setup({ connected: false });

    await expect(play()).rejects.toBeInstanceOf(SpotifyNotConnectedError);
    expect(log).toEqual([]);
  });

  it("records a pause Spotify refused, though the DJ has the silence they wanted", async () => {
    const { service, log } = setup();

    await service.pause(WORKSPACE);

    expect(facts(log[0])).toMatchObject({
      command: "pause",
      case: "nothing to pause",
      refused: [{ request: "pause", device: "active", status: 404 }],
      deviceCount: null,
    });
  });

  it("records a free account, a missing track and a Spotify that did not answer", async () => {
    const { spotify, play, log } = setup();
    spotify.devices = [device("mac", { isActive: true })];

    spotify.withdrawn.add(SPOTIFY_ID);
    await play().catch(() => undefined);
    spotify.premium = false;
    await play().catch(() => undefined);
    spotify.startPlayback = async () => {
      throw new SpotifyUpstreamError("Spotify could not be reached");
    };
    await play().catch(() => undefined);

    expect(log.map((line) => [facts(line).case, facts(line).refused])).toMatchObject([
      ["SpotifyTrackUnavailableError", [{ status: 404 }]],
      ["SpotifyPremiumRequiredError", [{ status: 403, reason: "PREMIUM_REQUIRED" }]],
      ["SpotifyUpstreamError", [{ status: null }]],
    ]);
  });

  it("holds no token, no name, no id and none of Spotify's text, whatever Spotify sends", async () => {
    // Through the real adapter, with a Spotify that puts secrets everywhere.
    const secrets = ["token", "dee@example.com", "0d1841b0976bae2a3a310dd74c0f3df354899bc8"];
    const [token, email, deviceId] = secrets;
    const error = {
      status: 404,
      message: `No active device found for ${email} Bearer ${token}`,
      reason: `leaked ${email}`,
    };
    const devices = [
      { id: deviceId, name: `${email}'s Mac`, type: `Computer ${email}`, is_active: true },
    ];
    const http = new HttpSpotifyApi({
      fetch: (async (url: string) =>
        url.endsWith("/devices")
          ? Response.json({ devices })
          : Response.json({ error }, { status: 404 })) as typeof fetch,
    });
    const { play, log } = setup({}, http);

    const failure = await play().catch((thrown: unknown) => thrown);

    expect(log).toHaveLength(1);
    expect(facts(log[0])).toEqual({
      command: "play",
      case: "no-active-device",
      refused: [
        {
          request: "play",
          device: "unknown",
          status: 404,
          reason: null,
          wording: "no active device",
        },
      ],
      deviceCount: 1,
      devices: [{ type: "unknown", active: true, restricted: false }],
    });
    // The message goes to the log as well: the error handler writes it there.
    const written = `${log[0]} ${spotifyHttpFailure(failure)?.message}`;
    for (const secret of secrets) expect(written).not.toContain(secret);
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
      () => service.devices(WORKSPACE),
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
      device: {
        ref: deviceRef(WORKSPACE, "mac"),
        name: "Studio Mac",
        type: "Computer",
        isActive: true,
      },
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

describe("pickUnasked", () => {
  const phone = device("phone", { type: "Smartphone" });

  it("takes the only computer, whatever else is open", () => {
    expect(pickUnasked([phone, device("mac")])?.id).toBe("mac");
    expect(pickUnasked([device("mac", { isActive: true })])?.id).toBe("mac");
  });

  it("takes none of two computers, even when one of them is active", () => {
    expect(pickUnasked([device("mac", { isActive: true }), device("office")])).toBeNull();
  });

  it("takes no computer while another device is the active one", () => {
    expect(pickUnasked([device("mac"), { ...phone, isActive: true }])).toBeNull();
    const car = device("car", { type: "Automobile", isActive: true, isRestricted: true });
    expect(pickUnasked([device("mac"), car])).toBeNull();
  });

  it("takes no browser tab for a computer, and none away from one that is active", () => {
    const tab = device("tab", { name: "FlowGraph tab" });
    expect(pickUnasked([tab])).toBeNull();
    expect(pickUnasked([tab, device("mac")])?.id).toBe("mac");
    expect(pickUnasked([{ ...tab, isActive: true }, device("mac")])).toBeNull();
  });

  it("takes nothing that is not a computer, or that takes no commands", () => {
    expect(pickUnasked([{ ...phone, isActive: true }])).toBeNull();
    expect(pickUnasked([device("mac", { isRestricted: true })])).toBeNull();
    expect(pickUnasked([])).toBeNull();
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

  it("then none: anything else is for the DJ to say", () => {
    expect(pickDevice([device("speaker", { type: "Speaker" })])).toBeNull();
  });

  it("passes over a computer that takes no commands, and an active device that takes none", () => {
    const picked = pickDevice([
      device("car", { type: "Automobile", isActive: true, isRestricted: true }),
      device("locked", { isRestricted: true }),
      device("mac"),
    ]);

    expect(picked?.id).toBe("mac");
  });

  it("cannot aim at a device with no id", () => {
    expect(pickDevice([{ ...device("x"), id: null }])).toBeNull();
  });

  it("finds nothing among devices that take no commands", () => {
    expect(pickDevice([device("car", { isRestricted: true })])).toBeNull();
    expect(pickDevice([])).toBeNull();
  });
});
