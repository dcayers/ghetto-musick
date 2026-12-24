import type { paths } from "@flowgraph/api-client";

import { api, ApiError } from "./api.js";

/**
 * Spotify endpoints, through the generated client — ADR-0013.
 *
 * Types are projected out of `paths` rather than restated, for the reason
 * `graph-api.ts` explains.
 *
 * Nothing here talks to Spotify. The browser only ever calls FlowGraph's own
 * API; the tokens live on the server and never reach this code.
 */

export type SpotifyConnection =
  paths["/v1/integrations/spotify"]["get"]["responses"][200]["content"]["application/json"];

export type SpotifyPlaylistPage =
  paths["/v1/integrations/spotify/playlists"]["get"]["responses"][200]["content"]["application/json"];

export type SpotifyPlaylist = SpotifyPlaylistPage["items"][number];

export type SpotifyImportResult =
  paths["/v1/imports/spotify-playlist"]["post"]["responses"][201]["content"]["application/json"];

/** Shared by the status query and everything that invalidates it. */
export const spotifyConnectionQueryKey = ["spotify", "connection"] as const;
export const spotifyPlaylistsQueryKey = ["spotify", "playlists"] as const;

function fail(status: number, fallback: string, error: unknown): never {
  const message =
    typeof error === "object" && error && "message" in error
      ? String((error as { message: unknown }).message)
      : fallback;
  throw new ApiError(message, status);
}

export async function getSpotifyConnection(): Promise<SpotifyConnection> {
  const { data, error, response } = await api.GET("/v1/integrations/spotify", {});
  if (error || !data) fail(response.status, "Could not check the Spotify connection", error);
  return data;
}

/**
 * Starts a connect attempt and returns where to send the browser.
 *
 * A POST, not a link, because starting an attempt changes state on the server:
 * it records the secret half of the PKCE pair that the callback will need.
 */
export async function beginSpotifyAuthorization(): Promise<string> {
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
