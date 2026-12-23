import { z } from "zod";
import { importRunSchema } from "./import.js";

/**
 * Spotify contracts — plan §8.6, §13, ADR-0013.
 *
 * Spotify is a catalog identity here and nothing more (plan §4, rule 4). It
 * supplies which tracks are on a playlist, and their titles, artists, albums
 * and lengths. It does not supply tempo or key: Spotify closed its audio
 * features endpoints to new apps in November 2024, so those still come from
 * Serato or from the DJ.
 */

/** The value of `Track.sourceProvider` for a Spotify track. */
export const SPOTIFY_PROVIDER = "spotify";

/**
 * A Spotify id, as found at the end of a Spotify URI.
 *
 * Base62. Checked because the id is placed in a request path, and because a
 * malformed one is a client bug better answered with a 400 than a confusing
 * 404 from Spotify. The length is left loose: 22 is what Spotify issues
 * today, and it is not ours to promise.
 */
export const spotifyIdSchema = z
  .string()
  .regex(/^[0-9A-Za-z]{1,64}$/, "Expected a Spotify id");

/**
 * Whether this install can talk to Spotify, and on whose behalf.
 *
 * Three states the UI has to tell apart: not configured (no Spotify app
 * client id in the environment, which only the person running the API can
 * fix), not connected, and connected. `needsReconnect` is the fourth: a
 * connection Spotify has stopped honouring, which looks connected in the
 * database and is not.
 */
export const spotifyConnectionSchema = z.object({
  configured: z.boolean(),
  connected: z.boolean(),
  needsReconnect: z.boolean(),
  /** The Spotify account's display name, when it has one. */
  displayName: z.string().nullable(),
  scopes: z.array(z.string()),
  connectedAt: z.iso.datetime().nullable(),
  /**
   * When Spotify will stop honouring this connection. It retires a refresh
   * token 180 days after the user authorized, and nothing extends that.
   */
  expiresAt: z.iso.datetime().nullable(),
});

/** Where to send the browser to ask the user for access. */
export const spotifyAuthorizationSchema = z.object({
  authorizeUrl: z.string(),
});

/**
 * What Spotify appends to the redirect URI.
 *
 * All optional: a denied request carries `error` and no `code`, and the
 * route must answer a request that carries none of them with a redirect back
 * to the app, never with a validation error the user would see as raw JSON.
 */
export const spotifyCallbackQuerySchema = z.object({
  code: z.string().max(4096).optional(),
  state: z.string().max(512).optional(),
  error: z.string().max(200).optional(),
});

/**
 * How the callback ended, as carried back to the web app in `?spotify=`.
 *
 * A closed set, because the value arrives in a URL anyone can type: the web
 * app shows one of four fixed messages and never renders the parameter.
 */
export const spotifyCallbackOutcomes = ["connected", "denied", "expired", "failed"] as const;
export type SpotifyCallbackOutcome = (typeof spotifyCallbackOutcomes)[number];

export const listSpotifyPlaylistsQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  /** Spotify's own maximum for this listing. */
  limit: z.coerce.number().int().min(1).max(50).default(50),
});

export const spotifyPlaylistSchema = z.object({
  id: z.string(),
  name: z.string(),
  ownerName: z.string().nullable(),
  /** Null when Spotify did not report a count for the playlist. */
  trackCount: z.number().int().nullable(),
  collaborative: z.boolean(),
  /** Link to the playlist on Spotify, which its terms ask to be shown. */
  url: z.string().nullable(),
});

export const spotifyPlaylistPageSchema = z.object({
  items: z.array(spotifyPlaylistSchema),
  total: z.number().int(),
  /** Offset of the next page, or null when this was the last. */
  nextOffset: z.number().int().nullable(),
});

export const startSpotifyPlaylistImportSchema = z.object({
  playlistId: spotifyIdSchema,
});

/**
 * What an import did.
 *
 * `run` is the same record the Serato import writes, so both appear in one
 * history. The counts beside it are the ones that record cannot hold:
 *
 *  - `unchanged`: already in the library and nothing to refresh.
 *  - `skipped`: on the playlist but not a Spotify track — a local file, a
 *    podcast episode — or listed twice.
 *  - `unavailable`: an entry Spotify returned without a track, which is how
 *    it reports one that has been removed or is not offered in the user's
 *    market.
 */
export const spotifyImportResultSchema = z.object({
  run: importRunSchema,
  unchanged: z.number().int(),
  skipped: z.number().int(),
  unavailable: z.number().int(),
});

export type SpotifyConnectionDto = z.infer<typeof spotifyConnectionSchema>;
export type SpotifyAuthorizationDto = z.infer<typeof spotifyAuthorizationSchema>;
export type SpotifyCallbackQuery = z.infer<typeof spotifyCallbackQuerySchema>;
export type ListSpotifyPlaylistsQuery = z.infer<typeof listSpotifyPlaylistsQuerySchema>;
export type SpotifyPlaylistDto = z.infer<typeof spotifyPlaylistSchema>;
export type SpotifyPlaylistPageDto = z.infer<typeof spotifyPlaylistPageSchema>;
export type StartSpotifyPlaylistImportInput = z.infer<typeof startSpotifyPlaylistImportSchema>;
export type SpotifyImportResultDto = z.infer<typeof spotifyImportResultSchema>;
