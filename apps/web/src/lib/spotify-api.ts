import type { paths } from "@flowgraph/api-client";

import { api, ApiError } from "./api.js";
import type { SpotifyAccess } from "./playback/plan.js";

/**
 * Spotify endpoints, through the generated client — ADR-0013.
 *
 * Types are projected out of `paths` rather than restated, for the reason
 * `graph-api.ts` explains.
 *
 * Nothing here talks to Spotify. The browser only ever calls FlowGraph's own
 * API, and the tokens live on the server. One comes through here, the short-lived
 * key that Spotify's own player in this tab asks for (`getSpotifyTabToken`).
 */

export type SpotifyConnection =
  paths["/v1/integrations/spotify"]["get"]["responses"][200]["content"]["application/json"];

export type SpotifyPlaylistPage =
  paths["/v1/integrations/spotify/playlists"]["get"]["responses"][200]["content"]["application/json"];

export type SpotifyPlaylist = SpotifyPlaylistPage["items"][number];

export type SpotifyImportResult =
  paths["/v1/imports/spotify-playlist"]["post"]["responses"][201]["content"]["application/json"];

export type SpotifyPlayerState =
  paths["/v1/integrations/spotify/player"]["get"]["responses"][200]["content"]["application/json"];

/** The device it is playing on, by the same `ref` as in the device list. */
export type SpotifyPlayerDevice = NonNullable<SpotifyPlayerState["device"]>;

export type SpotifyPlaybackStarted =
  paths["/v1/integrations/spotify/player/play"]["put"]["responses"][200]["content"]["application/json"];

export type SpotifyDeviceList =
  paths["/v1/integrations/spotify/player/devices"]["get"]["responses"][200]["content"]["application/json"];

export type SpotifyOpenDevice = SpotifyDeviceList["devices"][number];

type SpotifyPlayConflict =
  paths["/v1/integrations/spotify/player/play"]["put"]["responses"][409]["content"]["application/json"];

/** Why a Play had no device to go to. The contract says what each one means. */
export type SpotifyDeviceProblem = NonNullable<SpotifyPlayConflict["code"]>;

/** What a start comes from. The contract says where each of them may go. */
export type SpotifyStartReason = NonNullable<
  paths["/v1/integrations/spotify/player/play"]["put"]["requestBody"]["content"]["application/json"]["startedBy"]
>;

/** Shared by the status query and everything that invalidates it. */
export const spotifyConnectionQueryKey = ["spotify", "connection"] as const;
export const spotifyPlaylistsQueryKey = ["spotify", "playlists"] as const;

/** Spotify is taking no more requests, and said for how long. */
export class SpotifyLimitError extends ApiError {
  constructor(
    message: string,
    status: number,
    readonly retryAfterSeconds: number,
  ) {
    super(message, status);
    this.name = "SpotifyLimitError";
  }
}

function fail(status: number, fallback: string, error: unknown): never {
  const { message, details } = (typeof error === "object" && error !== null ? error : {}) as {
    message?: unknown;
    details?: { retryAfterSeconds?: unknown };
  };
  const sentence = message === undefined ? fallback : String(message);
  const seconds = details?.retryAfterSeconds;
  if (typeof seconds === "number") throw new SpotifyLimitError(sentence, status, seconds);
  throw new ApiError(sentence, status);
}

export async function getSpotifyConnection(): Promise<SpotifyConnection> {
  const { data, error, response } = await api.GET("/v1/integrations/spotify", {});
  if (error || !data) fail(response.status, "Could not check the Spotify connection", error);
  return data;
}

/** Kept by the browser for this tab, while it is at Spotify to be allowed to play in it. */
export const ASKED_FOR_TAB = "flowgraph-spotify-tab-asked";

/**
 * Starts a connect attempt and returns where to send the browser.
 *
 * A POST, not a link, because starting an attempt changes state on the server:
 * it records the secret half of the PKCE pair that the callback will need.
 */
export async function beginSpotifyAuthorization(): Promise<string> {
  // Whoever begins one for something else than the import says so after this.
  globalThis.sessionStorage?.removeItem(ASKED_FOR_TAB);
  const { data, error, response } = await api.POST("/v1/integrations/spotify/authorize", {});
  if (error || !data) fail(response.status, "Could not start connecting to Spotify", error);
  return data.authorizeUrl;
}

export async function disconnectSpotify(): Promise<void> {
  const { error, response } = await api.DELETE("/v1/integrations/spotify", {});
  if (error) fail(response.status, "Could not disconnect Spotify", error);
}

export async function listSpotifyPlaylists(offset: number): Promise<SpotifyPlaylistPage> {
  const { data, error, response } = await api.GET("/v1/integrations/spotify/playlists", {
    params: { query: { offset } },
  });
  if (error || !data) fail(response.status, "Could not load your Spotify playlists", error);
  return data;
}

/**
 * Imports one playlist and waits for it.
 *
 * Held open for the whole import, as the Serato one is (`import-api.ts`): there
 * is no job queue yet, and a job id for work already done would be a fiction.
 */
export async function importSpotifyPlaylist(playlistId: string): Promise<SpotifyImportResult> {
  const { data, error, response } = await api.POST("/v1/imports/spotify-playlist", {
    body: { playlistId },
  });
  if (error || !data) fail(response.status, "The Spotify import failed", error);
  return data;
}

export async function importSpotifySavedTracks(): Promise<SpotifyImportResult> {
  const { data, error, response } = await api.POST("/v1/imports/spotify-saved-tracks", {});
  if (error || !data) fail(response.status, "The Spotify import failed", error);
  return data;
}

/* ---------------------------------------------------------- playback ----- */

/**
 * The permissions playback needs on top of the import's (ADR-0014).
 *
 * Restated from the contract because the web app depends on the generated
 * client, not on the contracts package, and a scope name is not in a schema.
 * The server checks them again before every command.
 */
const PLAYBACK_SCOPES = ["user-modify-playback-state", "user-read-playback-state"];

/** True when a connection was given permission to control playback. */
export function grantsSpotifyPlayback(connection: Pick<SpotifyConnection, "scopes">): boolean {
  return PLAYBACK_SCOPES.every((scope) => connection.scopes.includes(scope));
}

/**
 * True when the tab itself may be a Spotify player. A connection from before it
 * could was not asked for this, and goes on playing in Spotify's apps.
 */
export function grantsSpotifyTab(connection: Pick<SpotifyConnection, "scopes">): boolean {
  return connection.scopes.includes("streaming");
}

/**
 * Whether Play can use Spotify, from the connection's status.
 *
 * `undefined` is "not read yet". A status that could not be read at all is
 * treated as no Spotify: the set's Spotify tracks are then plain streaming
 * entries, which is what they were before any of this existed.
 */
export function spotifyAccessOf(
  connection: SpotifyConnection | undefined,
  failed: boolean,
): SpotifyAccess {
  if (connection === undefined) return failed ? "unconfigured" : "checking";
  if (!connection.configured) return "unconfigured";
  if (!connection.connected) return "disconnected";
  if (connection.needsReconnect) return "reconnect";
  return grantsSpotifyPlayback(connection) ? "ready" : "permission";
}

/** What Spotify is doing now. Asks Spotify, so not something to poll hard. */
export async function getSpotifyPlayer(): Promise<SpotifyPlayerState> {
  const { data, error, response } = await api.GET("/v1/integrations/spotify/player", {});
  if (error || !data) fail(response.status, "Could not ask Spotify what it is playing", error);
  return data;
}

/**
 * Where the account has Spotify open. Asks Spotify, so for when the answer is
 * about to be used, and not for a steady poll. It can be the one that another
 * tab was given a few seconds ago, unless it has to be fresh.
 */
export async function listSpotifyDevices(isFresh = false): Promise<SpotifyDeviceList> {
  const { data, error, response } = await api.GET("/v1/integrations/spotify/player/devices", {
    params: { query: isFresh ? { fresh: true } : {} },
  });
  if (error || !data) fail(response.status, "Could not ask Spotify where it is open", error);
  return data;
}

/**
 * A key for Spotify's player in this tab. For Spotify's script, and not to be
 * kept. A new one, when Spotify has refused the last (`isFresh`).
 */
export async function getSpotifyTabToken(isFresh = false): Promise<string> {
  const { data, error, response } = await api.POST("/v1/integrations/spotify/player/tab/token", {
    params: { query: isFresh ? { fresh: true } : {} },
  });
  if (error || !data) fail(response.status, "Could not open Spotify in this tab", error);
  return data.accessToken;
}

/** What to call this tab in a Play, from the id that Spotify gave it. */
export async function openSpotifyTab(deviceId: string): Promise<string> {
  const { data, error, response } = await api.POST("/v1/integrations/spotify/player/tab", {
    body: { deviceId },
  });
  if (error || !data) fail(response.status, "Could not open Spotify in this tab", error);
  return data.ref;
}

/** A Play that was sent to no device: the server's sentence, with what it is about. */
export class SpotifyDeviceError extends ApiError {
  constructor(
    message: string,
    status: number,
    readonly problem: SpotifyDeviceProblem,
    /** What Spotify listed at the time. Null when it would not say. */
    readonly devices: readonly SpotifyOpenDevice[] | null,
  ) {
    super(message, status);
    this.name = "SpotifyDeviceError";
  }
}

/**
 * Has the listener's Spotify play one of the library's tracks from a position,
 * on the device with this `ref` when it is known which.
 */
export async function playOnSpotify(
  trackId: string,
  positionMs: number,
  deviceRef: string | null = null,
  startedBy: SpotifyStartReason = "press",
  /** When that device has gone, the server may pick another. Not for one the DJ chose. */
  mayGoElsewhere = false,
): Promise<SpotifyPlaybackStarted> {
  const { data, error, response } = await api.PUT("/v1/integrations/spotify/player/play", {
    body: {
      trackId,
      positionMs,
      startedBy,
      ...(deviceRef === null ? {} : { deviceRef }),
      ...(mayGoElsewhere ? { mayGoElsewhere } : {}),
    },
  });
  if (error && "code" in error && error.code !== undefined) {
    throw new SpotifyDeviceError(
      error.message,
      response.status,
      error.code,
      error.details?.devices ?? null,
    );
  }
  if (error || !data) fail(response.status, "Spotify could not start the track", error);
  return data;
}

export async function pauseSpotify(): Promise<void> {
  const { error, response } = await api.PUT("/v1/integrations/spotify/player/pause", {});
  if (error) fail(response.status, "Spotify could not be paused", error);
}

/**
 * A playback failure as a sentence for the DJ.
 *
 * The server's own message is already one (`spotify-http-errors.ts` writes
 * them to be acted on). What it cannot say is that it was never reached, or
 * that the session ended, and a bare "Failed to fetch" helps nobody. Nor does
 * it know what was asked, so how to go on after a Play (`isPlay`) that came at a
 * limit is said here.
 */
export function spotifyFailureMessage(error: unknown, isPlay = false): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return "You are signed out of FlowGraph. Sign in and press Play.";
    if (isPlay && error instanceof SpotifyLimitError) {
      return `${error.message} Wait ${roughly(error.retryAfterSeconds)}, then press Play again.`;
    }
    return error.message;
  }
  return "FlowGraph's server could not be reached, so Spotify was not told.";
}

/** A wait as somebody would say it. Rounded up: a press too early is turned away again. */
function roughly(seconds: number): string {
  const minutes = Math.ceil(seconds / 60);
  if (minutes <= 1) return "a minute";
  return minutes <= 90 ? `${minutes} minutes` : `${Math.ceil(minutes / 60)} hours`;
}

/** How long Spotify said to leave it alone. Null when it did not. */
export function spotifyRetryAfterMs(error: unknown): number | null {
  return error instanceof SpotifyLimitError ? error.retryAfterSeconds * 1000 : null;
}

/**
 * Why asking Spotify the same thing again comes to nothing, for the DJ. Null
 * when it may work in a moment: a limit on requests, a server that failed, or
 * no answer at all.
 */
export function whySpotifyIsNoUse(error: unknown): string | null {
  const isFinal =
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 429;
  return isFinal ? spotifyFailureMessage(error) : null;
}

/**
 * True when the server says the connection itself is the problem.
 *
 * 409 is what every Spotify route answers when there is no usable connection
 * (never connected, expired, or revoked on Spotify's side). The dialog's
 * recovery for that is to re-read the status, not to show a row-level error.
 */
export function isSpotifyConnectionProblem(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409;
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/**
 * A one-line summary of what an import did.
 *
 * Says "already here" for tracks it matched and left alone, which is most of
 * a second import and all of what makes one safe to run. Leaving them out made
 * "Imported 40 tracks — 0 added" read as a failure.
 */
export function describeSpotifyImport(result: SpotifyImportResult, from: string): string {
  const { run } = result;
  const parts = [`${run.tracksCreated} added`];
  if (run.tracksUpdated > 0) parts.push(`${run.tracksUpdated} updated`);
  if (result.unchanged > 0) parts.push(`${result.unchanged} already here`);
  // Only worth saying when it happened.
  if (result.skipped > 0) parts.push(`${result.skipped} left out`);
  if (result.unavailable > 0) parts.push(`${result.unavailable} unavailable on Spotify`);
  return `Read ${plural(run.tracksSeen, "track")} from ${from} — ${parts.join(", ")}.`;
}

/* ----------------------------------------------------- the trip back ----- */

/** The query parameter the API's callback adds when it returns the browser here. */
export const SPOTIFY_OUTCOME_PARAM = "spotify";

export type SpotifyOutcome = "connected" | "denied" | "expired" | "failed";

/**
 * What to tell the DJ for each way the trip to Spotify can end.
 *
 * Fixed text, chosen here. The parameter comes from a URL, and a URL is
 * something anyone can hand you: nothing from it is ever shown, only used to
 * pick one of these four.
 */
export const SPOTIFY_OUTCOME_MESSAGE: Readonly<
  Record<SpotifyOutcome, { text: string; failed: boolean }>
> = {
  connected: { text: "Spotify is connected. Choose a playlist to import.", failed: false },
  denied: { text: "Spotify was not connected — access was declined.", failed: false },
  expired: {
    text: "Connecting to Spotify took too long or was started somewhere else. Try again.",
    failed: true,
  },
  failed: { text: "Spotify could not be connected. Try again.", failed: true },
};

/**
 * Reads the outcome out of a query string, and returns the string without it.
 *
 * Pure, so the rules are testable: an unknown value is ignored, and every
 * other parameter survives untouched.
 */
export function readSpotifyOutcome(search: string): {
  outcome: SpotifyOutcome | null;
  rest: string;
} {
  const params = new URLSearchParams(search);
  const value = params.get(SPOTIFY_OUTCOME_PARAM);
  if (value === null) return { outcome: null, rest: search };

  params.delete(SPOTIFY_OUTCOME_PARAM);
  const remaining = params.toString();
  return {
    outcome: Object.hasOwn(SPOTIFY_OUTCOME_MESSAGE, value) ? (value as SpotifyOutcome) : null,
    rest: remaining === "" ? "" : `?${remaining}`,
  };
}
