import {
  SpotifyGrantRejectedError,
  SpotifyNotFoundError,
  SpotifyUnauthorizedError,
  type PageRequest,
  type SpotifyApi,
  type SpotifyEntry,
  type SpotifyPage,
  type SpotifyPlaylist,
  type SpotifyProfile,
  type SpotifyTokenGrant,
  type SpotifyTrack,
} from "../spotify-api.js";

/**
 * Spotify, in memory.
 *
 * A working stand-in instead of a set of canned responses: it issues tokens,
 * honours only the ones it issued, expires and rotates them when told to, and
 * pages through whatever playlists a test gives it. The services under test
 * then behave as they would against the real thing, and a test asserts on the
 * library that results instead of on which method was called with what.
 */
export class FakeSpotifyApi implements SpotifyApi {
  profile: SpotifyProfile = { accountId: "spotify-account-1", displayName: "Test DJ" };
  playlists: SpotifyPlaylist[] = [];
  saved: SpotifyEntry[] = [];
  readonly playlistEntries = new Map<string, SpotifyEntry[]>();

  /** The one authorization code this Spotify will redeem. */
  code = "auth-code";
  /** When true, every refresh also replaces the refresh token. */
  rotatesRefreshTokens = false;
  /** Set to make the next call of any kind fail with this, once. */
  failNextWith: Error | null = null;

  readonly accessTokens = new Set<string>();
  readonly refreshTokens = new Set<string>();

  /** What each token-endpoint call was sent, for the tests about PKCE. */
  readonly exchanges: Array<{ clientId: string; codeVerifier: string; redirectUri: string }> = [];
  refreshCalls = 0;
  /** Page requests made, as "<what>@<offset>". */
  readonly pageCalls: string[] = [];

  private issued = 0;

  /** Makes Spotify forget an access token, as it does when one expires or is revoked. */
  revokeAccessTokens(): void {
    this.accessTokens.clear();
  }

  /** Ends the grant: no refresh token works any more. */
  revokeGrant(): void {
    this.accessTokens.clear();
    this.refreshTokens.clear();
  }

  async exchangeCode(input: {
    clientId: string;
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<SpotifyTokenGrant> {
    this.maybeFail();
    this.exchanges.push({
      clientId: input.clientId,
      codeVerifier: input.codeVerifier,
      redirectUri: input.redirectUri,
    });
    if (input.code !== this.code) throw new SpotifyGrantRejectedError();
    return this.issue(true);
  }

  async refresh(input: { clientId: string; refreshToken: string }): Promise<SpotifyTokenGrant> {
    this.maybeFail();
    this.refreshCalls += 1;
    if (!this.refreshTokens.has(input.refreshToken)) throw new SpotifyGrantRejectedError();

    if (this.rotatesRefreshTokens) {
      this.refreshTokens.delete(input.refreshToken);
      return this.issue(true);
    }
    return this.issue(false);
  }

  async getProfile(accessToken: string): Promise<SpotifyProfile> {
    this.authorize(accessToken);
    return this.profile;
  }

  async listPlaylists(
    accessToken: string,
    page: PageRequest,
  ): Promise<SpotifyPage<SpotifyPlaylist>> {
    this.authorize(accessToken);
    this.pageCalls.push(`playlists@${page.offset}`);
    return slice(this.playlists, page);
  }

  async listPlaylistEntries(
    accessToken: string,
    playlistId: string,
    page: PageRequest,
  ): Promise<SpotifyPage<SpotifyEntry>> {
    this.authorize(accessToken);
    this.pageCalls.push(`${playlistId}@${page.offset}`);
    const entries = this.playlistEntries.get(playlistId);
    if (entries === undefined) throw new SpotifyNotFoundError();
    return slice(entries, page);
  }

  async listSavedEntries(accessToken: string, page: PageRequest): Promise<SpotifyPage<SpotifyEntry>> {
    this.authorize(accessToken);
    this.pageCalls.push(`saved@${page.offset}`);
    return slice(this.saved, page);
  }

  private authorize(accessToken: string): void {
    this.maybeFail();
    if (!this.accessTokens.has(accessToken)) throw new SpotifyUnauthorizedError();
  }

  private maybeFail(): void {
    const failure = this.failNextWith;
    if (failure === null) return;
    this.failNextWith = null;
    throw failure;
  }

  private issue(withRefreshToken: boolean): SpotifyTokenGrant {
    this.issued += 1;
    const accessToken = `access-${this.issued}`;
    this.accessTokens.add(accessToken);

    let refreshToken: string | null = null;
    if (withRefreshToken) {
      refreshToken = `refresh-${this.issued}`;
      this.refreshTokens.add(refreshToken);
    }

    return {
      accessToken,
      refreshToken,
      expiresInSeconds: 3600,
      scopes: ["playlist-read-private", "playlist-read-collaborative", "user-library-read"],
    };
  }
}

function slice<T>(all: readonly T[], page: PageRequest): SpotifyPage<T> {
  const items = all.slice(page.offset, page.offset + page.limit);
  const end = page.offset + items.length;
  return { items, total: all.length, nextOffset: end < all.length ? end : null };
}

/** A Spotify track entry. The id doubles as the default title, so a failure names it. */
export function trackEntry(id: string, over: Partial<SpotifyTrack> = {}): SpotifyEntry {
  return {
    kind: "track",
    track: {
      id,
      title: `Title ${id}`,
      artist: "Some Artist",
      album: "Some Album",
      durationSeconds: 300,
      ...over,
    },
  };
}
