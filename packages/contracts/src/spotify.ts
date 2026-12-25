import { z } from "zod";
import { errorResponseSchema } from "./errors.js";
import { uuidSchema } from "./ids.js";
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

/* ---------------------------------------------------------------- playback -- */

/**
 * Spotify playback — ADR-0014.
 *
 * FlowGraph does not play Spotify's audio. It asks the listener's own Spotify
 * to: the commands below go from the web app to this API, and from this API to
 * Spotify, which passes them to whichever device the account has open.
 * One of those devices can be the FlowGraph tab itself, and only for that does
 * an access token reach the browser (`spotifyTabTokenSchema`).
 *
 * The scopes that takes, on top of the read-only ones the import uses. A
 * connection made before playback existed does not have them, and the web app
 * asks for a reconnect instead of letting a command fail.
 */
export const SPOTIFY_PLAYBACK_SCOPES = [
  "user-modify-playback-state",
  "user-read-playback-state",
] as const;

/** True when a connection's granted scopes cover the playback commands. */
export function grantsSpotifyPlayback(scopes: readonly string[]): boolean {
  return SPOTIFY_PLAYBACK_SCOPES.every((scope) => scopes.includes(scope));
}

/**
 * What it takes for the FlowGraph tab to be one of the account's devices.
 *
 * `streaming` is the permission. The other two are what Spotify's instructions
 * for its browser player ask for beside it. FlowGraph reads neither the email
 * nor the subscription.
 */
export const SPOTIFY_TAB_SCOPES = ["streaming", "user-read-email", "user-read-private"] as const;

/** True when a connection may play in the browser. Older ones were not asked for it. */
export function grantsSpotifyTab(scopes: readonly string[]): boolean {
  return scopes.includes("streaming");
}

/**
 * A device the account's Spotify is open on.
 *
 * The name is the listener's own ("Dee's MacBook Pro") and is shown so they
 * know where the sound will come from. Spotify's device id stays on the
 * server; a device the DJ can choose is named by `spotifyDeviceRefSchema`.
 */
export const spotifyPlayerDeviceSchema = z.object({
  /** The same device in the device list. Null when Spotify gave no id for it. */
  ref: z.string().nullable(),
  name: z.string(),
  /** Spotify's own label: "Computer", "Smartphone", "Speaker". Or "Tab", for a FlowGraph tab. */
  type: z.string().nullable(),
  isActive: z.boolean(),
});

/**
 * FlowGraph's own name for one of the account's devices.
 *
 * Made from Spotify's device id and not reversible to it (ADR-0014): the
 * browser can say which device it means without holding the identifier
 * Spotify knows it by. Good for as long as Spotify keeps the id, which it
 * promises only "to some extent".
 */
export const spotifyDeviceRefSchema = z
  .string()
  .regex(/^[0-9A-Za-z_-]{22}$/, "Expected a device reference from the device list");

/**
 * The device that Spotify's player in this tab has become, by Spotify's id.
 *
 * The one id that starts in the browser: Spotify gives it to the page. It is
 * exchanged for a `ref` once, and everything after that goes by the `ref`.
 */
export const openSpotifyTabSchema = z.object({
  deviceId: z.string().regex(/^[0-9A-Za-z_-]{1,128}$/, "Expected a Spotify device id"),
});

export const spotifyTabSchema = z.object({
  /** What to send with Play to play in this tab. */
  ref: spotifyDeviceRefSchema,
});

/**
 * A key for Spotify's player in the browser.
 *
 * Spotify's own access token, good for an hour at most and for everything the
 * connection may do. The refresh token, which makes new ones, stays on the
 * server.
 */
export const spotifyTabTokenQuerySchema = z.object({
  /** Spotify refused the last one. Give one that is new, whatever was left of that. */
  fresh: z.stringbool().default(false),
});
export const spotifyTabTokenSchema = z.object({
  accessToken: z.string(),
});

/** A device in the list the DJ chooses from. */
export const spotifyOpenDeviceSchema = z.object({
  /** What to send with Play to choose it. Null when it cannot be chosen. */
  ref: z.string().nullable(),
  name: z.string(),
  /** Spotify's own label: "Computer", "Smartphone", "Speaker". Or "Tab", for a FlowGraph tab. */
  type: z.string().nullable(),
  isActive: z.boolean(),
  /** False when Spotify takes no commands for it from other apps. */
  isControllable: z.boolean(),
});

/**
 * Every device Spotify lists for the account, as of this request.
 *
 * An empty list does not prove that no Spotify is open. It is also what an
 * app signed in to another account looks like from here, and Spotify says it
 * leaves some device models out.
 */
export const spotifyDeviceListSchema = z.object({
  devices: z.array(spotifyOpenDeviceSchema),
  /**
   * Where a press of Play goes when no device is chosen: the active one, or a
   * computer. Never a FlowGraph tab: only the tab itself knows that it is the one.
   * Null when there is neither, and the DJ has to say.
   */
  defaultRef: z.string().nullable(),
});

/**
 * Why a Play had no device to go to, or was not sent to the one it had.
 *
 *  - `no-device`: Spotify lists no device for the account.
 *  - `device-unusable`: the chosen device, or every device when none
 *    was chosen, takes no commands from other apps.
 *  - `device-gone`: others may be open, but the device this Play was
 *    going to is not there any more.
 *  - `no-active-device`: Spotify said it had no active device and the
 *    device list does not explain it.
 *  - `device-not-chosen`: none was named, and none of those that are open is
 *    one to start on without asking. Or it is not known what is open.
 *  - `in-use`: something is playing, and the start was one that nobody pressed.
 */
export const spotifyDeviceProblemCodes = [
  "no-device",
  "device-unusable",
  "device-gone",
  "no-active-device",
  "device-not-chosen",
  "in-use",
] as const;

/**
 * What a start comes from. Sound that nobody pressed for has to come out of
 * something the DJ expects it from, so it may go to fewer devices.
 *
 *  - `press`: the DJ pressed something, and the song is what it plays.
 *  - `set`: a set that is playing has come to the song.
 *  - `wait`: a song that found no device, now that there is one. It starts over
 *    nothing, not even over music that began a moment ago.
 */
export const spotifyStartReasons = ["press", "set", "wait"] as const;
export type SpotifyStartReason = (typeof spotifyStartReasons)[number];
export type SpotifyDeviceProblemCode = (typeof spotifyDeviceProblemCodes)[number];

export const listSpotifyDevicesQuerySchema = z.object({
  /** For somebody who has just opened one: not an answer from a few seconds ago. */
  fresh: z.stringbool().default(false),
});

/**
 * A 409 from a player route.
 *
 * `code` is there only when the trouble is the device. The other conflicts
 * (no connection, no permission, no Premium, a track Spotify does not have)
 * are told apart by `message`, as on every other route.
 */
export const spotifyPlayerConflictSchema = errorResponseSchema.omit({ details: true }).extend({
  code: z.enum(spotifyDeviceProblemCodes).optional(),
  /**
   * What Spotify listed when the Play failed. Absent when it was not asked, or
   * did not say. With `in-use` it is the device that something is playing on.
   */
  details: z.object({ devices: z.array(spotifyOpenDeviceSchema) }).optional(),
});

/**
 * A 503 from a player route: Spotify is taking no more requests for now, or
 * this install has no Spotify app of its own.
 */
export const spotifyPlayerUnavailableSchema = errorResponseSchema.omit({ details: true }).extend({
  /**
   * How long Spotify said to wait. Until then the server answers every read
   * of the player and the devices with this, and asks Spotify nothing. Absent
   * when waiting is not what helps.
   */
  details: z.object({ retryAfterSeconds: z.number().int().positive() }).optional(),
});

/**
 * What Spotify has loaded, described by Spotify.
 *
 * Read live and never stored. Spotify's policy asks that its artwork, track
 * details and a link back be on screen whenever its audio plays, and these
 * are the fields that takes.
 */
export const spotifyPlayerItemSchema = z.object({
  spotifyId: z.string(),
  title: z.string(),
  artist: z.string(),
  album: z.string().nullable(),
  durationMs: z.number().int().nullable(),
  /** Cover art on Spotify's image CDN, or null when it sent none we accept. */
  artworkUrl: z.string().nullable(),
  /** The track on Spotify. Built from the id, never taken from a response. */
  url: z.string(),
});

/**
 * Spotify's playback, as of this request.
 *
 * `device` is null when the account has no Spotify open anywhere, which is
 * also when `item` is null and `isPlaying` false. A paused player still has
 * a device and an item.
 */
export const spotifyPlayerStateSchema = z.object({
  device: spotifyPlayerDeviceSchema.nullable(),
  isPlaying: z.boolean(),
  progressMs: z.number().int().nullable(),
  item: spotifyPlayerItemSchema.nullable(),
});

/**
 * Play one of the workspace's tracks through Spotify.
 *
 * Named by FlowGraph's track id, not Spotify's: the server looks up the
 * Spotify id, so a request cannot be made to play something outside the
 * workspace's library.
 */
export const startSpotifyPlaybackSchema = z.object({
  trackId: uuidSchema,
  /** Where in the track to start. A track is at most a few hours long. */
  positionMs: z.number().int().min(0).max(24 * 60 * 60 * 1000).default(0),
  /**
   * The device to play on, by its `ref` in the device list. Left out, a press
   * goes where `defaultRef` points, and any other start to the only computer
   * that is open, when no other device is active.
   */
  deviceRef: spotifyDeviceRefSchema.optional(),
  /** Left out, it was a press. */
  startedBy: z.enum(spotifyStartReasons).optional(),
  /**
   * The set was going to this device, and nobody chose it. When Spotify refuses
   * it and does not list it either, the song goes where it would without a
   * device, unless something is on there. Left out, it goes there or nowhere.
   */
  mayGoElsewhere: z.boolean().optional(),
});

/** What was started, and where it is sounding. */
export const spotifyPlaybackStartedSchema = z.object({
  spotifyId: z.string(),
  /** The track on Spotify. */
  url: z.string(),
  device: spotifyPlayerDeviceSchema,
});

export type SpotifyConnectionDto = z.infer<typeof spotifyConnectionSchema>;
export type SpotifyAuthorizationDto = z.infer<typeof spotifyAuthorizationSchema>;
export type SpotifyCallbackQuery = z.infer<typeof spotifyCallbackQuerySchema>;
export type ListSpotifyPlaylistsQuery = z.infer<typeof listSpotifyPlaylistsQuerySchema>;
export type ListSpotifyDevicesQuery = z.infer<typeof listSpotifyDevicesQuerySchema>;
export type SpotifyPlaylistDto = z.infer<typeof spotifyPlaylistSchema>;
export type SpotifyPlaylistPageDto = z.infer<typeof spotifyPlaylistPageSchema>;
export type StartSpotifyPlaylistImportInput = z.infer<typeof startSpotifyPlaylistImportSchema>;
export type SpotifyImportResultDto = z.infer<typeof spotifyImportResultSchema>;
export type SpotifyPlayerDeviceDto = z.infer<typeof spotifyPlayerDeviceSchema>;
export type SpotifyOpenDeviceDto = z.infer<typeof spotifyOpenDeviceSchema>;
export type SpotifyDeviceListDto = z.infer<typeof spotifyDeviceListSchema>;
export type SpotifyPlayerItemDto = z.infer<typeof spotifyPlayerItemSchema>;
export type SpotifyPlayerStateDto = z.infer<typeof spotifyPlayerStateSchema>;
export type StartSpotifyPlaybackInput = z.infer<typeof startSpotifyPlaybackSchema>;
export type SpotifyPlaybackStartedDto = z.infer<typeof spotifyPlaybackStartedSchema>;
export type OpenSpotifyTabInput = z.infer<typeof openSpotifyTabSchema>;
export type SpotifyTabDto = z.infer<typeof spotifyTabSchema>;
export type SpotifyTabTokenQuery = z.infer<typeof spotifyTabTokenQuerySchema>;
export type SpotifyTabTokenDto = z.infer<typeof spotifyTabTokenSchema>;
