import { z } from "zod";

import {
  SpotifyForbiddenError,
  SpotifyGrantRejectedError,
  SpotifyNoDeviceError,
  SpotifyNotFoundError,
  SpotifyPremiumRequiredError,
  SpotifyRateLimitedError,
  SpotifyUnauthorizedError,
  SpotifyUpstreamError,
  type PageRequest,
  type SpotifyAnswer,
  type SpotifyApi,
  type SpotifyDevice,
  type SpotifyEntry,
  type SpotifyPage,
  type SpotifyPlayback,
  type SpotifyPlayingItem,
  type SpotifyPlaylist,
  type SpotifyProfile,
  type SpotifyTokenGrant,
  type StartPlaybackInput,
} from "./spotify-api.js";

/**
 * The Spotify Web API over HTTPS.
 *
 * Written against the documentation as it stood on 2026-12-24 (ADR-0013
 * lists what was checked). Three things in it are there because the API has
 * been changing underfoot and will again:
 *
 *  - A playlist entry's track is read from `item`, falling back to `track`,
 *    the name it had until February 2026 and still appears under.
 *  - A playlist's size is read from `items.total`, falling back to
 *    `tracks.total`, for the same reason.
 *  - Every response is parsed leniently and reduced to our own shapes. A
 *    field Spotify stops sending costs us that field, not the import.
 *
 * Everything Spotify returns is untrusted input (ADR-0007): it is validated,
 * length-capped, and never interpolated into a URL, and an entry that does
 * not parse becomes `unavailable` instead of an exception.
 *
 * The player endpoints (ADR-0014) were written from the same reading of the
 * reference, which does not describe how they refuse. What that leaves
 * assumed is named where it is relied on: see `playerFailure`. Every error
 * from one carries what Spotify answered, so that a refusal nobody expected
 * can be read from the log.
 */

const TOKEN_URL = "https://accounts.spotify.com/api/token";
const API_BASE = "https://api.spotify.com/v1";

/** Spotify asks for "three to five" attempts on a rate limit. */
const MAX_RATE_LIMIT_RETRIES = 3;
/**
 * The longest a request will sit waiting out a `Retry-After`. Past this the
 * caller is told instead: a person is watching a spinner, and a wait measured
 * in minutes is better reported than endured.
 */
const MAX_RETRY_AFTER_SECONDS = 30;
const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * A player request is somebody pressing Play, or the app asking what is
 * playing so it can keep time. Either is worthless late, so a rate limit is
 * waited out once and only if the wait is this short; otherwise it is
 * reported at once and the person can press again.
 */
const PLAYER_MAX_RETRY_AFTER_SECONDS = 2;
const PLAYER_MAX_RATE_LIMIT_RETRIES = 1;

/** The width asked of cover art: what a transport strip shows, at 2x. */
const ARTWORK_TARGET_WIDTH = 300;
/** Where Spotify serves images from. Art from anywhere else is not shown. */
const ARTWORK_HOSTS = ["scdn.co", "spotifycdn.com"];
const MAX_URL = 2048;

const MAX_TEXT = 500;
const SPOTIFY_ID = /^[0-9A-Za-z]{1,64}$/;
/**
 * A device id is Spotify's, and comes back to Spotify as a query parameter.
 * Loose on purpose (they have been 40 hex characters; that is not ours to
 * promise) but closed to anything that is not plainly an identifier.
 */
const DEVICE_ID = /^[0-9A-Za-z_-]{1,128}$/;

export interface HttpSpotifyApiOptions {
  /** Injected so tests can answer requests without a network. */
  readonly fetch?: typeof fetch;
  /** Injected so a test of the rate-limit path does not actually wait. */
  readonly sleep?: (milliseconds: number) => Promise<void>;
  readonly timeoutMs?: number;
}

export class HttpSpotifyApi implements SpotifyApi {
  private readonly fetch: typeof fetch;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly timeoutMs: number;

  constructor(options: HttpSpotifyApiOptions = {}) {
    this.fetch = options.fetch ?? globalThis.fetch;
    this.sleep =
      options.sleep ?? ((milliseconds) => new Promise((done) => setTimeout(done, milliseconds)));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async exchangeCode(input: {
    clientId: string;
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<SpotifyTokenGrant> {
    return this.requestToken({
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: input.redirectUri,
      client_id: input.clientId,
      code_verifier: input.codeVerifier,
    });
  }

  async refresh(input: { clientId: string; refreshToken: string }): Promise<SpotifyTokenGrant> {
    return this.requestToken({
      grant_type: "refresh_token",
      refresh_token: input.refreshToken,
      client_id: input.clientId,
    });
  }

  async getProfile(accessToken: string): Promise<SpotifyProfile> {
    const parsed = profileSchema.safeParse(await this.get(accessToken, "/me", {}));
    if (!parsed.success) throw new SpotifyUpstreamError("Spotify returned an unreadable profile");

    return {
      // `account_id` is what Spotify asks integrations to link on (May 2026);
      // `id` is the older identifier and the fallback while both are sent.
      accountId: parsed.data.account_id || parsed.data.id,
      displayName: text(parsed.data.display_name),
    };
  }

  async listPlaylists(
    accessToken: string,
    page: PageRequest,
  ): Promise<SpotifyPage<SpotifyPlaylist>> {
    const raw = await this.getPage(accessToken, "/me/playlists", page, {});
    return { ...raw, items: raw.items.flatMap((item) => toPlaylist(item) ?? []) };
  }

  async listPlaylistEntries(
    accessToken: string,
    playlistId: string,
    page: PageRequest,
  ): Promise<SpotifyPage<SpotifyEntry>> {
    // Checked here as well as at the HTTP boundary: this is the one place a
    // caller-supplied string becomes part of a request path.
    if (!SPOTIFY_ID.test(playlistId)) throw new SpotifyNotFoundError();

    const raw = await this.getPage(accessToken, `/playlists/${playlistId}/items`, page, {
      // Without this an episode comes back dressed as a track with empty
      // fields, and cannot be told from a track Spotify has removed.
      additional_types: "track,episode",
    });
    return { ...raw, items: raw.items.map(toEntry) };
  }

  async listSavedEntries(accessToken: string, page: PageRequest): Promise<SpotifyPage<SpotifyEntry>> {
    const raw = await this.getPage(accessToken, "/me/tracks", page, {});
    return { ...raw, items: raw.items.map(toEntry) };
  }

  /* -------------------------------------------------------------- playback -- */

  async getPlayback(accessToken: string): Promise<SpotifyPlayback> {
    const payload = await this.send(accessToken, {
      method: "GET",
      path: "/me/player",
      // Without it Spotify may leave `item` out for anything but a track,
      // which reads the same as "nothing loaded".
      query: { additional_types: "track" },
      player: true,
    });

    // 204, or a 200 with nothing in it: no Spotify is open on this account.
    if (payload === undefined) return NOTHING_PLAYING;

    const parsed = playbackSchema.safeParse(payload);
    if (!parsed.success) {
      throw new SpotifyUpstreamError("Spotify returned an unreadable player state");
    }

    const state = parsed.data;
    const kind = state.currently_playing_type;
    return {
      device: toDevice(state.device),
      isPlaying: state.is_playing ?? false,
      progressMs: wholeMilliseconds(state.progress_ms, true),
      // An episode or an advert is not something FlowGraph asked for, and
      // has no track to describe.
      item: kind == null || kind === "track" ? toPlayingItem(state.item) : null,
    };
  }

  async listDevices(accessToken: string): Promise<readonly SpotifyDevice[]> {
    const payload = await this.send(accessToken, {
      method: "GET",
      path: "/me/player/devices",
      query: {},
      player: true,
    });

    // Not read as an empty list: the DJ would be told that nothing is open on
    // the strength of an answer that said no such thing.
    const parsed = devicesSchema.safeParse(payload);
    if (!parsed.success) {
      throw new SpotifyUpstreamError("Spotify returned an unreadable device list");
    }
    return parsed.data.devices.flatMap((device) => toDevice(device) ?? []);
  }

  async startPlayback(accessToken: string, input: StartPlaybackInput): Promise<void> {
    // The id is ours by now (it was stored by an import), but it becomes part
    // of a URI, and an import is not the only thing that has ever written it.
    if (!SPOTIFY_ID.test(input.spotifyTrackId)) throw new SpotifyNotFoundError();

    await this.send(accessToken, {
      method: "PUT",
      path: "/me/player/play",
      query: deviceQuery(input.deviceId),
      body: {
        uris: [`spotify:track:${input.spotifyTrackId}`],
        position_ms: Math.max(0, Math.trunc(input.positionMs)),
      },
      player: true,
    });
  }

  async pausePlayback(accessToken: string, deviceId?: string | null): Promise<void> {
    await this.send(accessToken, {
      method: "PUT",
      path: "/me/player/pause",
      query: deviceQuery(deviceId ?? null),
      player: true,
    });
  }

  /* -------------------------------------------------------------- plumbing -- */

  private async requestToken(form: Record<string, string>): Promise<SpotifyTokenGrant> {
    let response: Response;
    try {
      response = await this.fetch(TOKEN_URL, {
        method: "POST",
        // No Authorization header and no client secret: this is PKCE.
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form).toString(),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new SpotifyUpstreamError("Spotify could not be reached");
    }

    const payload = await readJson(response);

    if (!response.ok) {
      const code = oauthErrorCode(payload);
      // Expired, revoked, or already redeemed. Distinct from every other
      // failure because it is the only one reauthorizing fixes.
      if (code === "invalid_grant") throw new SpotifyGrantRejectedError();
      throw new SpotifyUpstreamError(
        `Spotify's token endpoint answered ${response.status}${code ? ` (${code})` : ""}`,
      );
    }

    const parsed = tokenSchema.safeParse(payload);
    if (!parsed.success) {
      throw new SpotifyUpstreamError("Spotify returned an unreadable token response");
    }

    return {
      accessToken: parsed.data.access_token,
      refreshToken: parsed.data.refresh_token ?? null,
      expiresInSeconds: parsed.data.expires_in,
      scopes: (parsed.data.scope ?? "").split(" ").filter((scope) => scope.length > 0),
    };
  }

  private async getPage(
    accessToken: string,
    path: string,
    page: PageRequest,
    query: Record<string, string>,
  ): Promise<SpotifyPage<unknown>> {
    const payload = await this.get(accessToken, path, {
      ...query,
      limit: String(page.limit),
      offset: String(page.offset),
    });

    const parsed = pageSchema.safeParse(payload);
    if (!parsed.success) throw new SpotifyUpstreamError("Spotify returned an unreadable page");

    const { items, next, total } = parsed.data;
    return {
      items,
      total: total ?? page.offset + items.length,
      // An empty page ends the listing whatever `next` says: a page that
      // claimed more and delivered nothing would otherwise be asked for
      // forever.
      nextOffset: next && items.length > 0 ? page.offset + items.length : null,
    };
  }

  private async get(
    accessToken: string,
    path: string,
    query: Record<string, string>,
  ): Promise<unknown> {
    const payload = await this.send(accessToken, { method: "GET", path, query });
    if (payload === undefined) throw new SpotifyUpstreamError("Spotify returned an empty response");
    return payload;
  }

  /**
   * One Web API request, with the rate-limit and error handling every one of
   * them shares.
   *
   * Resolves to the parsed body, or to `undefined` when the answer was a
   * success with no JSON in it — which is every player command, and a player
   * state read while nothing is open.
   */
  private async send(accessToken: string, request: ApiRequest): Promise<unknown> {
    const search = new URLSearchParams(request.query).toString();
    const url = `${API_BASE}${request.path}${search ? `?${search}` : ""}`;

    const headers: Record<string, string> = { authorization: `Bearer ${accessToken}` };
    if (request.body !== undefined) headers["content-type"] = "application/json";

    const maxRetries = request.player ? PLAYER_MAX_RATE_LIMIT_RETRIES : MAX_RATE_LIMIT_RETRIES;
    const maxWait = request.player ? PLAYER_MAX_RETRY_AFTER_SECONDS : MAX_RETRY_AFTER_SECONDS;

    for (let attempt = 0; ; attempt += 1) {
      let response: Response;
      try {
        response = await this.fetch(url, {
          method: request.method,
          headers,
          ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch {
        throw new SpotifyUpstreamError("Spotify could not be reached");
      }

      if (response.status === 429) {
        const retryAfter = retryAfterSeconds(response);
        const payload = await readJson(response);
        const answer = request.player ? playerAnswer(429, payload) : null;
        // A used-up quota is not a rate limit: Spotify says to stop, not to
        // wait and try again.
        if (isQuotaExceeded(payload)) {
          throw new SpotifyRateLimitedError(retryAfter, true, answer);
        }

        const wait = retryAfter ?? 1;
        if (attempt >= maxRetries || wait > maxWait) {
          throw new SpotifyRateLimitedError(retryAfter, false, answer);
        }
        await this.sleep(wait * 1000);
        continue;
      }

      if (request.player && !response.ok) {
        throw playerFailure(response.status, await readJson(response));
      }

      if (response.status === 401) throw new SpotifyUnauthorizedError();
      if (response.status === 403) throw new SpotifyForbiddenError();
      if (response.status === 404) throw new SpotifyNotFoundError();
      if (!response.ok) throw new SpotifyUpstreamError(`Spotify answered ${response.status}`);

      return readJson(response);
    }
  }
}

interface ApiRequest {
  readonly method: "GET" | "PUT";
  readonly path: string;
  readonly query: Record<string, string>;
  /** Sent as JSON. Left out entirely when there is none. */
  readonly body?: unknown;
  /** A player endpoint: short patience, and its own reading of 403 and 404. */
  readonly player?: boolean;
}

/* ----------------------------------------------------------------- parsing -- */

const tokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).nullish(),
  expires_in: z.number().int().positive(),
  scope: z.string().nullish(),
});

const profileSchema = z.object({
  id: z.string().min(1),
  account_id: z.string().nullish(),
  display_name: z.string().nullish(),
});

/**
 * `items` is left as unknowns and each one is parsed on its own, so a single
 * entry in an unexpected shape costs that entry and not the page.
 */
const pageSchema = z.object({
  items: z.array(z.unknown()),
  total: z.number().int().nonnegative().nullish(),
  next: z.string().nullish(),
});

const countSchema = z.object({ total: z.number().int().nonnegative().nullish() }).nullish();

const playlistSchema = z.object({
  id: z.string(),
  name: z.string().nullish(),
  collaborative: z.boolean().nullish(),
  owner: z.object({ display_name: z.string().nullish() }).nullish(),
  items: countSchema,
  tracks: countSchema,
});

const trackSchema = z.object({
  id: z.string().nullish(),
  type: z.string().nullish(),
  name: z.string().nullish(),
  duration_ms: z.number().nullish(),
  is_local: z.boolean().nullish(),
  artists: z.array(z.object({ name: z.string().nullish() }).nullish()).nullish(),
  album: z.object({ name: z.string().nullish() }).nullish(),
});

const entrySchema = z.object({
  is_local: z.boolean().nullish(),
  item: trackSchema.nullish(),
  track: trackSchema.nullish(),
});

function toPlaylist(raw: unknown): SpotifyPlaylist | null {
  const parsed = playlistSchema.safeParse(raw);
  // The id comes back to us in an import request, so one we would refuse
  // there is not worth listing here.
  if (!parsed.success || !SPOTIFY_ID.test(parsed.data.id)) return null;

  const playlist = parsed.data;
  return {
    id: playlist.id,
    name: text(playlist.name) ?? "Untitled playlist",
    ownerName: text(playlist.owner?.display_name),
    trackCount: playlist.items?.total ?? playlist.tracks?.total ?? null,
    collaborative: playlist.collaborative ?? false,
    // Built from the id, not taken from `external_urls`: this is rendered as
    // a link, and a URL from a response is a URL someone else wrote.
    url: `https://open.spotify.com/playlist/${playlist.id}`,
  };
}

function toEntry(raw: unknown): SpotifyEntry {
  const parsed = entrySchema.safeParse(raw);
  if (!parsed.success) return { kind: "unavailable" };

  const track = parsed.data.item ?? parsed.data.track;
  if (parsed.data.is_local || track?.is_local) return { kind: "local" };
  if (!track) return { kind: "unavailable" };
  if (track.type != null && track.type !== "track") return { kind: "episode" };

  const title = text(track.name);
  const artist = text(
    (track.artists ?? [])
      .map((entry) => entry?.name?.trim() ?? "")
      .filter((name) => name.length > 0)
      .join(", "),
  );

  // A track Spotify has withdrawn keeps its place on the playlist with its
  // id or its names blanked. There is nothing to import from one.
  if (!track.id || !SPOTIFY_ID.test(track.id) || title === null || artist === null) {
    return { kind: "unavailable" };
  }

  const milliseconds = track.duration_ms;
  return {
    kind: "track",
    track: {
      id: track.id,
      title,
      artist,
      album: text(track.album?.name),
      durationSeconds:
        milliseconds != null && Number.isFinite(milliseconds) && milliseconds > 0
          ? Math.round(milliseconds / 1000)
          : null,
    },
  };
}

/* ---------------------------------------------------------------- playback -- */

const NOTHING_PLAYING: SpotifyPlayback = {
  device: null,
  isPlaying: false,
  progressMs: null,
  item: null,
};

const deviceSchema = z.object({
  id: z.string().nullish(),
  name: z.string().nullish(),
  type: z.string().nullish(),
  is_active: z.boolean().nullish(),
  is_restricted: z.boolean().nullish(),
});

const devicesSchema = z.object({ devices: z.array(z.unknown()) });

/**
 * `device` and `item` are left as unknowns and read on their own, so a
 * device Spotify describes oddly does not cost the position, and the reverse.
 */
const playbackSchema = z.object({
  device: z.unknown().optional(),
  is_playing: z.boolean().nullish(),
  progress_ms: z.number().nullish(),
  currently_playing_type: z.string().nullish(),
  item: z.unknown().optional(),
});

const imageSchema = z.object({
  url: z.string().nullish(),
  width: z.number().nullish(),
});

const playingItemSchema = z.object({
  id: z.string().nullish(),
  type: z.string().nullish(),
  name: z.string().nullish(),
  duration_ms: z.number().nullish(),
  is_local: z.boolean().nullish(),
  artists: z.array(z.object({ name: z.string().nullish() }).nullish()).nullish(),
  album: z
    .object({
      name: z.string().nullish(),
      images: z.array(z.unknown()).nullish(),
    })
    .nullish(),
});

function toDevice(raw: unknown): SpotifyDevice | null {
  const parsed = deviceSchema.safeParse(raw);
  if (!parsed.success) return null;

  const device = parsed.data;
  return {
    id: device.id != null && DEVICE_ID.test(device.id) ? device.id : null,
    // The listener named it, and it is shown so they know where the sound
    // is. One with no name is still a device.
    name: text(device.name) ?? "Spotify",
    type: text(device.type),
    isActive: device.is_active ?? false,
    isRestricted: device.is_restricted ?? false,
  };
}

function toPlayingItem(raw: unknown): SpotifyPlayingItem | null {
  const parsed = playingItemSchema.safeParse(raw);
  if (!parsed.success) return null;

  const item = parsed.data;
  if (item.is_local) return null;
  if (item.type != null && item.type !== "track") return null;

  const title = text(item.name);
  if (!item.id || !SPOTIFY_ID.test(item.id) || title === null) return null;

  return {
    id: item.id,
    title,
    artist:
      text(
        (item.artists ?? [])
          .map((entry) => entry?.name?.trim() ?? "")
          .filter((name) => name.length > 0)
          .join(", "),
      ) ?? "",
    album: text(item.album?.name),
    durationMs: wholeMilliseconds(item.duration_ms, false),
    artworkUrl: pickArtwork(item.album?.images ?? []),
    // Built from the id, like the playlist link: it is rendered as a link.
    url: `https://open.spotify.com/track/${item.id}`,
  };
}

/**
 * The image nearest the size the app shows, from Spotify's own CDN.
 *
 * The URL is put in an `<img>` by the web app, so the browser will fetch it.
 * One that is not HTTPS on a Spotify image host is dropped: a response is
 * not allowed to point the listener's browser somewhere of its choosing.
 */
function pickArtwork(images: readonly unknown[]): string | null {
  let best: { url: string; distance: number } | null = null;

  for (const raw of images) {
    const parsed = imageSchema.safeParse(raw);
    if (!parsed.success) continue;

    const url = spotifyImageUrl(parsed.data.url);
    if (url === null) continue;

    const width = parsed.data.width;
    // An image with no stated size is usable, and ranks behind any with one.
    const distance =
      width != null && Number.isFinite(width)
        ? Math.abs(width - ARTWORK_TARGET_WIDTH)
        : Number.MAX_SAFE_INTEGER;

    if (best === null || distance < best.distance) best = { url, distance };
  }

  return best?.url ?? null;
}

function spotifyImageUrl(value: string | null | undefined): string | null {
  if (!value || value.length > MAX_URL) return null;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;

  const host = url.hostname.toLowerCase();
  const allowed = ARTWORK_HOSTS.some((known) => host === known || host.endsWith(`.${known}`));
  return allowed ? url.toString() : null;
}

/** A count of milliseconds as a whole number, or null when it is not one. */
function wholeMilliseconds(value: number | null | undefined, zeroAllowed: boolean): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  if (value < 0 || (value === 0 && !zeroAllowed)) return null;
  return Math.round(value);
}

function deviceQuery(deviceId: string | null): Record<string, string> {
  // An id that is not shaped like one is left off, and Spotify then uses the
  // active device or says there is none — both of which the caller handles.
  return deviceId !== null && DEVICE_ID.test(deviceId) ? { device_id: deviceId } : {};
}

const playerErrorSchema = z.object({
  error: z.object({
    reason: z.string().nullish(),
    message: z.string().nullish(),
  }),
});

/** Spotify's reason codes are upper case with underscores: "QUOTA_EXCEEDED". */
const REASON_CODE = /^[A-Z][A-Z_]{0,63}$/;

/** The two fields of an error body that say anything. Empty when it has none. */
function readPlayerError(payload: unknown): { reason: string; message: string } {
  const parsed = playerErrorSchema.safeParse(payload);
  if (!parsed.success) return { reason: "", message: "" };
  return { reason: parsed.data.error.reason ?? "", message: parsed.data.error.message ?? "" };
}

/** What Spotify answered, reduced to what may be logged. */
function playerAnswer(status: number, payload: unknown): SpotifyAnswer {
  const { reason, message } = readPlayerError(payload);
  return {
    status,
    reason: REASON_CODE.test(reason) ? reason : null,
    wording: /no active device/i.test(message)
      ? "no active device"
      : /device not found/i.test(message)
        ? "device not found"
        : /device/i.test(message)
          ? "names a device"
          : null,
  };
}

/**
 * What a refusal from a player endpoint means.
 *
 * Checked against the reference on 2026-12-24 (ADR-0014, amendment on
 * devices). It lists 401, 403 and 429 for these endpoints and says nothing
 * about a 404, and the only `reason` it documents anywhere is
 * `QUOTA_EXCEEDED`. So this still rests on the bodies these endpoints have
 * long returned:
 *
 *  - 404 `reason: "NO_ACTIVE_DEVICE"` ("Player command failed: No active
 *    device found"), and a plain 404 "Device not found" for a device id that
 *    has gone. Both mean there is nowhere to play.
 *  - 403 `reason: "PREMIUM_REQUIRED"` ("Player command failed: Premium
 *    required"). That Premium is needed is documented; how it is said is not.
 *  - Any other 403 — "Restriction violated" is what a pause gets when
 *    nothing is playing — and any other 404 keep the errors every other
 *    endpoint throws, and the service decides what they mean for a command.
 *
 * Spotify's text is matched against, never passed on.
 */
function playerFailure(status: number, payload: unknown): Error {
  const answer = playerAnswer(status, payload);

  switch (status) {
    case 401:
      return new SpotifyUnauthorizedError(answer);
    case 403:
      return answer.reason === "PREMIUM_REQUIRED" || /premium/i.test(readPlayerError(payload).message)
        ? new SpotifyPremiumRequiredError(answer)
        : new SpotifyForbiddenError(answer);
    case 404:
      return answer.reason === "NO_ACTIVE_DEVICE" || answer.wording !== null
        ? new SpotifyNoDeviceError(answer)
        : new SpotifyNotFoundError(answer);
    default:
      return new SpotifyUpstreamError(`Spotify answered ${status}`, answer);
  }
}

/** Trimmed and length-capped, or null when there is nothing left. */
function text(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length === 0 ? null : trimmed.slice(0, MAX_TEXT);
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Spotify's short OAuth error code, when the body carries one.
 *
 * Only a value shaped like a code is passed on. The body is someone else's
 * text and this ends up in a log line.
 */
function oauthErrorCode(payload: unknown): string | null {
  const parsed = z.object({ error: z.string() }).safeParse(payload);
  return parsed.success && /^[a-z_]{1,40}$/.test(parsed.data.error) ? parsed.data.error : null;
}

function isQuotaExceeded(payload: unknown): boolean {
  const parsed = z
    .object({ error: z.object({ reason: z.string().nullish() }) })
    .safeParse(payload);
  return parsed.success && parsed.data.error.reason === "QUOTA_EXCEEDED";
}

function retryAfterSeconds(response: Response): number | null {
  const seconds = Number(response.headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null;
}
