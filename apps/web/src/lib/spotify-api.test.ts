import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, api } from "./api.js";
import {
  ASKED_FOR_TAB,
  SPOTIFY_OUTCOME_MESSAGE,
  SpotifyDeviceError,
  beginSpotifyAuthorization,
  describeSpotifyImport,
  grantsSpotifyPlayback,
  isSpotifyConnectionProblem,
  playOnSpotify,
  readSpotifyOutcome,
  spotifyAccessOf,
  spotifyFailureMessage,
  SpotifyLimitError,
  type SpotifyConnection,
  type SpotifyImportResult,
} from "./spotify-api.js";

/**
 * The parts of the Spotify import the dialog relies on but cannot show to be
 * right by rendering: what a result is summarised as, and what the address
 * bar is allowed to make the app say after the trip back from Spotify.
 */

function result(over: {
  run?: Partial<SpotifyImportResult["run"]>;
  unchanged?: number;
  skipped?: number;
  unavailable?: number;
}): SpotifyImportResult {
  return {
    run: {
      id: "0193b3c0-0000-7000-8000-000000000001",
      source: "spotify",
      root: "spotify:playlist:pl1",
      status: "SUCCEEDED",
      tracksSeen: 0,
      tracksCreated: 0,
      tracksUpdated: 0,
      filesMissing: 0,
      streamingSeen: 0,
      error: null,
      startedAt: "2026-12-24T12:00:00.000Z",
      finishedAt: "2026-12-24T12:00:05.000Z",
      ...over.run,
    },
    unchanged: over.unchanged ?? 0,
    skipped: over.skipped ?? 0,
    unavailable: over.unavailable ?? 0,
  } as SpotifyImportResult;
}

describe("beginSpotifyAuthorization", () => {
  it("is for the import, whatever Spotify was asked before without an answer", async () => {
    const kept = new Map([[ASKED_FOR_TAB, "yes"]]);
    vi.stubGlobal("sessionStorage", { removeItem: (key: string) => kept.delete(key) });
    vi.spyOn(api, "POST").mockResolvedValue({
      data: { authorizeUrl: "https://accounts.spotify.test/authorize" },
      response: new Response(),
    } as never);

    expect(await beginSpotifyAuthorization()).toBe("https://accounts.spotify.test/authorize");
    expect(kept.size).toBe(0);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});

describe("describeSpotifyImport", () => {
  it("summarises a first import", () => {
    const text = describeSpotifyImport(
      result({ run: { tracksSeen: 40, tracksCreated: 40 } }),
      "Warm Up",
    );

    expect(text).toBe("Read 40 tracks from Warm Up — 40 added.");
  });

  it("says what a second import found already here", () => {
    // Without this a re-import reads "0 added", which looks like a failure.
    const text = describeSpotifyImport(
      result({ run: { tracksSeen: 40, tracksCreated: 0 }, unchanged: 40 }),
      "Warm Up",
    );

    expect(text).toBe("Read 40 tracks from Warm Up — 0 added, 40 already here.");
  });

  it("mentions what was left out only when something was", () => {
    const text = describeSpotifyImport(
      result({
        run: { tracksSeen: 6, tracksCreated: 1, tracksUpdated: 2 },
        unchanged: 0,
        skipped: 2,
        unavailable: 1,
      }),
      "Liked Songs",
    );

    expect(text).toBe(
      "Read 6 tracks from Liked Songs — 1 added, 2 updated, 2 left out, 1 unavailable on Spotify.",
    );
  });

  it("does not pluralise one track", () => {
    expect(describeSpotifyImport(result({ run: { tracksSeen: 1, tracksCreated: 1 } }), "One")).toBe(
      "Read 1 track from One — 1 added.",
    );
  });
});

describe("readSpotifyOutcome", () => {
  it("reads each outcome the callback can send", () => {
    for (const outcome of ["connected", "denied", "expired", "failed"] as const) {
      expect(readSpotifyOutcome(`?spotify=${outcome}`)).toEqual({ outcome, rest: "" });
      expect(SPOTIFY_OUTCOME_MESSAGE[outcome].text).not.toBe("");
    }
  });

  it("leaves an address without the parameter exactly as it was", () => {
    expect(readSpotifyOutcome("")).toEqual({ outcome: null, rest: "" });
    expect(readSpotifyOutcome("?view=list")).toEqual({ outcome: null, rest: "?view=list" });
  });

  it("removes the parameter and keeps the others", () => {
    expect(readSpotifyOutcome("?view=list&spotify=connected&x=1")).toEqual({
      outcome: "connected",
      rest: "?view=list&x=1",
    });
  });

  it("ignores a value it does not know, but still takes it out of the address", () => {
    // The address bar is something anyone can hand you. Nothing in it may
    // choose the words shown — and an unknown value must not linger there.
    expect(readSpotifyOutcome("?spotify=%3Cb%3Ehello")).toEqual({ outcome: null, rest: "" });
    expect(readSpotifyOutcome("?spotify=")).toEqual({ outcome: null, rest: "" });
  });

  it("is not fooled by names every object has", () => {
    expect(readSpotifyOutcome("?spotify=toString").outcome).toBeNull();
    expect(readSpotifyOutcome("?spotify=constructor").outcome).toBeNull();
  });
});

describe("isSpotifyConnectionProblem", () => {
  it("is what a 409 means, and nothing else", () => {
    expect(isSpotifyConnectionProblem(new ApiError("Spotify is not connected", 409))).toBe(true);
    expect(isSpotifyConnectionProblem(new ApiError("Playlist not found", 404))).toBe(false);
    expect(isSpotifyConnectionProblem(new ApiError("Slow down", 503))).toBe(false);
    expect(isSpotifyConnectionProblem(new TypeError("Failed to fetch"))).toBe(false);
  });
});

/* ------------------------------------------------------------ playback -- */

const IMPORT_SCOPES = ["playlist-read-private", "playlist-read-collaborative", "user-library-read"];
const PLAYBACK_SCOPES = ["user-modify-playback-state", "user-read-playback-state"];

function connection(over: Partial<SpotifyConnection> = {}): SpotifyConnection {
  return {
    configured: true,
    connected: true,
    needsReconnect: false,
    displayName: "Dee",
    scopes: [...IMPORT_SCOPES, ...PLAYBACK_SCOPES],
    connectedAt: "2026-12-24T00:00:00.000Z",
    expiresAt: "2027-06-22T00:00:00.000Z",
    ...over,
  };
}

describe("grantsSpotifyPlayback", () => {
  it("needs both playback permissions", () => {
    expect(grantsSpotifyPlayback(connection())).toBe(true);
    expect(grantsSpotifyPlayback(connection({ scopes: IMPORT_SCOPES }))).toBe(false);
    expect(
      grantsSpotifyPlayback(
        connection({ scopes: [...IMPORT_SCOPES, "user-modify-playback-state"] }),
      ),
    ).toBe(false);
  });
});

describe("spotifyAccessOf", () => {
  it("is ready only for a working connection that was given playback", () => {
    expect(spotifyAccessOf(connection(), false)).toBe("ready");
  });

  it("tells a connection made for imports apart from one that is gone", () => {
    expect(spotifyAccessOf(connection({ scopes: IMPORT_SCOPES }), false)).toBe("permission");
    expect(spotifyAccessOf(connection({ needsReconnect: true }), false)).toBe("reconnect");
    expect(spotifyAccessOf(connection({ connected: false, scopes: [] }), false)).toBe(
      "disconnected",
    );
  });

  it("is not there at all on an install with no Spotify app", () => {
    expect(spotifyAccessOf(connection({ configured: false, connected: false }), false)).toBe(
      "unconfigured",
    );
  });

  it("is being checked until the status has been read", () => {
    expect(spotifyAccessOf(undefined, false)).toBe("checking");
  });

  it("falls back to no Spotify when the status could not be read", () => {
    expect(spotifyAccessOf(undefined, true)).toBe("unconfigured");
  });
});

describe("spotifyFailureMessage", () => {
  it("passes on the server's sentence, which is written to be acted on", () => {
    const message = "Spotify says it has no active device to play on. Play any song in the Spotify app for a moment, then press Play here again.";
    expect(spotifyFailureMessage(new ApiError(message, 409))).toBe(message);
  });

  it("says the session ended instead of the server's 'Authentication required'", () => {
    expect(spotifyFailureMessage(new ApiError("Authentication required", 401))).toBe(
      "You are signed out of FlowGraph. Sign in and press Play.",
    );
  });

  it("says when to press Play again after one that came at a limit, and only after a Play", () => {
    const limit = (seconds: number) =>
      new SpotifyLimitError("Spotify is limiting requests right now.", 503, seconds);
    const said = (seconds: number) => spotifyFailureMessage(limit(seconds), true);
    expect(said(30)).toBe(
      "Spotify is limiting requests right now. Wait a minute, then press Play again.",
    );
    expect(said(61)).toContain("Wait 2 minutes, then");
    expect(said(5_400)).toContain("Wait 90 minutes, then");
    expect(said(5_401)).toContain("Wait 2 hours, then");
    expect(spotifyFailureMessage(limit(30))).toBe("Spotify is limiting requests right now.");
  });

  it("says the server was not reached instead of the browser's own error", () => {
    expect(spotifyFailureMessage(new TypeError("Failed to fetch"))).toBe(
      "FlowGraph's server could not be reached, so Spotify was not told.",
    );
  });
});

describe("playOnSpotify", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The API answering a Play, whatever is asked of it. */
  function answer(status: number, body: object) {
    const reply = status < 400 ? { data: body } : { error: body };
    return vi
      .spyOn(api, "PUT")
      .mockResolvedValue({ ...reply, response: new Response(null, { status }) } as never);
  }

  it("names a device only when it is known which, and says what the start comes from", async () => {
    const put = answer(200, { spotifyId: "s1" });

    await playOnSpotify("t1", 500);
    await playOnSpotify("t1", 500, "abcdefghijklmnopqrstuv", "set");

    expect(put.mock.calls.map(([, init]) => (init as { body: unknown }).body)).toEqual([
      { trackId: "t1", positionMs: 500, startedBy: "press" },
      {
        trackId: "t1",
        positionMs: 500,
        startedBy: "set",
        deviceRef: "abcdefghijklmnopqrstuv",
      },
    ]);
  });

  it("says which device problem it was, and what was open", async () => {
    const devices = [
      { ref: null, name: "Car", type: "Automobile", isActive: true, isControllable: false },
    ];
    answer(409, { message: "Not here.", code: "device-unusable", details: { devices } });

    const failure = await playOnSpotify("t1", 0).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(SpotifyDeviceError);
    // Still what everything that already handles a failed Play looks for.
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({
      message: "Not here.",
      status: 409,
      problem: "device-unusable",
      devices,
    });
  });

  it("does not know the devices when the server could not read them", async () => {
    answer(409, { message: "No active device.", code: "no-active-device" });

    await expect(playOnSpotify("t1", 0)).rejects.toMatchObject({
      problem: "no-active-device",
      devices: null,
    });
  });

  it("leaves a conflict that is not about a device as a plain failure", async () => {
    answer(409, { message: "Spotify is not connected." });

    const failure = await playOnSpotify("t1", 0).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).not.toBeInstanceOf(SpotifyDeviceError);
  });
});
