import { z } from "zod";

import {
  SpotifyForbiddenError,
  SpotifyGrantRejectedError,
  SpotifyNotFoundError,
  SpotifyRateLimitedError,
  SpotifyUnauthorizedError,
  SpotifyUpstreamError,
  type PageRequest,
  type SpotifyApi,
  type SpotifyEntry,
  type SpotifyPage,
  type SpotifyPlaylist,
  type SpotifyProfile,
  type SpotifyTokenGrant,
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

const MAX_TEXT = 500;
const SPOTIFY_ID = /^[0-9A-Za-z]{1,64}$/;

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
    const search = new URLSearchParams(query).toString();
    const url = `${API_BASE}${path}${search ? `?${search}` : ""}`;

    for (let attempt = 0; ; attempt += 1) {
      let response: Response;
      try {
        response = await this.fetch(url, {
          headers: { authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch {
        throw new SpotifyUpstreamError("Spotify could not be reached");
      }

      if (response.status === 429) {
        const retryAfter = retryAfterSeconds(response);
        // A used-up quota is not a rate limit: Spotify says to stop, not to
        // wait and try again.
        if (isQuotaExceeded(await readJson(response))) {
          throw new SpotifyRateLimitedError(retryAfter, true);
        }

        const wait = retryAfter ?? 1;
        if (attempt >= MAX_RATE_LIMIT_RETRIES || wait > MAX_RETRY_AFTER_SECONDS) {
          throw new SpotifyRateLimitedError(retryAfter, false);
        }
        await this.sleep(wait * 1000);
        continue;
      }

      if (response.status === 401) throw new SpotifyUnauthorizedError();
      if (response.status === 403) throw new SpotifyForbiddenError();
      if (response.status === 404) throw new SpotifyNotFoundError();
      if (!response.ok) throw new SpotifyUpstreamError(`Spotify answered ${response.status}`);

      const payload = await readJson(response);
      if (payload === undefined) throw new SpotifyUpstreamError("Spotify returned an empty response");
      return payload;
    }
  }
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
