/**
 * What FlowGraph asks of Spotify.
 *
 * A port, in the sense `SeratoSource` is one. `HttpSpotifyApi` implements it
 * against the real Web API; tests implement it in memory, which is what lets
 * the connect and import logic be exercised without a Spotify account, a
 * network, or a token (plan §21.1, "Spotify adapters against fixtures").
 *
 * The shapes here are ours, not Spotify's. The adapter reduces each response
 * to the handful of fields the import uses and drops the rest at the
 * boundary — which is also how ADR-0007's rule that provider payloads never
 * travel inward is kept: nothing past this file has a payload to pass on.
 */

export interface SpotifyTokenGrant {
  readonly accessToken: string;
  /**
   * Null when a refresh did not rotate the refresh token, in which case the
   * one already held stays valid. When it is present the old one is dead.
   */
  readonly refreshToken: string | null;
  readonly expiresInSeconds: number;
  readonly scopes: readonly string[];
}

export interface SpotifyProfile {
  /** Spotify's `account_id`, which it asks integrations to link on. */
  readonly accountId: string;
  readonly displayName: string | null;
}

export interface SpotifyPage<T> {
  readonly items: readonly T[];
  readonly total: number;
  /** Offset of the next page, or null when this was the last. */
  readonly nextOffset: number | null;
}

export interface SpotifyPlaylist {
  readonly id: string;
  readonly name: string;
  readonly ownerName: string | null;
  readonly trackCount: number | null;
  readonly collaborative: boolean;
  readonly url: string | null;
}

export interface SpotifyTrack {
  readonly id: string;
  readonly title: string;
  /** Every credited artist, in Spotify's order, joined with ", ". */
  readonly artist: string;
  readonly album: string | null;
  readonly durationSeconds: number | null;
}

/**
 * One entry of a playlist or of the saved tracks.
 *
 * A playlist holds more than Spotify tracks, and the ones that are not are
 * named instead of dropped, so the import can report what it left out:
 *
 *  - `local`: a file the user added from their own disk. It has no Spotify id.
 *  - `episode`: a podcast episode.
 *  - `unavailable`: Spotify returned the entry with no track, or with its
 *    metadata blanked, which is how it reports one that has been removed.
 */
export type SpotifyEntry =
  | { readonly kind: "track"; readonly track: SpotifyTrack }
  | { readonly kind: "local" }
  | { readonly kind: "episode" }
  | { readonly kind: "unavailable" };

export interface PageRequest {
  readonly offset: number;
  readonly limit: number;
}

export interface SpotifyApi {
  exchangeCode(input: {
    clientId: string;
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<SpotifyTokenGrant>;

  refresh(input: { clientId: string; refreshToken: string }): Promise<SpotifyTokenGrant>;

  getProfile(accessToken: string): Promise<SpotifyProfile>;

  listPlaylists(accessToken: string, page: PageRequest): Promise<SpotifyPage<SpotifyPlaylist>>;

  listPlaylistEntries(
    accessToken: string,
    playlistId: string,
    page: PageRequest,
  ): Promise<SpotifyPage<SpotifyEntry>>;

  listSavedEntries(accessToken: string, page: PageRequest): Promise<SpotifyPage<SpotifyEntry>>;
}

/** Largest page Spotify serves for a playlist's items. */
export const PLAYLIST_ENTRIES_PAGE_SIZE = 100;
/** Largest page Spotify serves for saved tracks, and for the playlist list. */
export const SAVED_ENTRIES_PAGE_SIZE = 50;

/* ---------------------------------------------------------------- errors -- */

/**
 * Messages on these are fixed strings or Spotify's own short error codes.
 * None may carry a token, an authorization code or a verifier: they are
 * logged, and some are shown to the user.
 */
export class SpotifyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/**
 * The token endpoint answered `invalid_grant`: the code or refresh token is
 * expired, revoked or already used. Only the user authorizing again fixes it.
 */
export class SpotifyGrantRejectedError extends SpotifyError {
  constructor() {
    super("Spotify no longer accepts this authorization");
  }
}

/** The Web API answered 401: the access token is expired or revoked. */
export class SpotifyUnauthorizedError extends SpotifyError {
  constructor() {
    super("Spotify rejected the access token");
  }
}

/**
 * The Web API answered 403. For a Personal-tier app the usual cause is an
 * account that is neither the app's owner nor on its User Management list.
 */
export class SpotifyForbiddenError extends SpotifyError {
  constructor() {
    super(
      "Spotify refused the request. If this Spotify account does not own the " +
        "Spotify app, it has to be added under User Management on that app.",
    );
  }
}

/** 404: no such playlist, or one this account may not read (editorial ones). */
export class SpotifyNotFoundError extends SpotifyError {
  constructor() {
    super("Spotify has no such playlist, or it is not readable from this account");
  }
}

/**
 * 429 that waiting briefly did not clear, or a quota Spotify says not to
 * retry automatically.
 */
export class SpotifyRateLimitedError extends SpotifyError {
  constructor(
    readonly retryAfterSeconds: number | null,
    readonly quotaExceeded: boolean,
  ) {
    super(
      quotaExceeded
        ? "The Spotify app has used up its request quota"
        : "Spotify is limiting requests right now",
    );
  }
}

/** Anything else: a 5xx, a network failure, a response that is not what was documented. */
export class SpotifyUpstreamError extends SpotifyError {}
