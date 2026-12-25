import { SPOTIFY_PLAYBACK_SCOPES, SPOTIFY_TAB_SCOPES } from "@flowgraph/contracts";

import {
  SpotifyForbiddenError,
  SpotifyGrantRejectedError,
  SpotifyNoDeviceError,
  SpotifyNotFoundError,
  SpotifyPremiumRequiredError,
  SpotifyUnauthorizedError,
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
  type SpotifyTrack,
  type StartPlaybackInput,
} from "../spotify-api.js";

const NO_ACTIVE_DEVICE: SpotifyAnswer = {
  status: 404,
  reason: "NO_ACTIVE_DEVICE",
  wording: "no active device",
};
const DEVICE_NOT_FOUND: SpotifyAnswer = { status: 404, reason: null, wording: "device not found" };
const NOT_FOUND: SpotifyAnswer = { status: 404, reason: null, wording: null };
const PREMIUM_REQUIRED: SpotifyAnswer = { status: 403, reason: "PREMIUM_REQUIRED", wording: null };
const RESTRICTION_VIOLATED: SpotifyAnswer = { status: 403, reason: "UNKNOWN", wording: null };

/** What Spotify grants a connection made before playback existed. */
export const READ_ONLY_SCOPES = [
  "playlist-read-private",
  "playlist-read-collaborative",
  "user-library-read",
] as const;

/** What it grants one made before the tab could play. */
export const APP_ONLY_SCOPES = [...READ_ONLY_SCOPES, ...SPOTIFY_PLAYBACK_SCOPES] as const;

/**
 * Spotify, in memory.
 *
 * A working stand-in instead of a set of canned responses: it issues tokens,
 * honours only the ones it issued, expires and rotates them when told to, and
 * pages through whatever playlists a test gives it. The services under test
 * then behave as they would against the real thing, and a test asserts on the
 * library that results instead of on which method was called with what.
 *
 * It is a player too (ADR-0014): give it `devices` and it plays on them, with
 * the refusals the real one is understood to make — no device, a device that
 * takes no commands, no Premium, a pause while nothing is playing. The
 * reference describes none of them, so each carries the answer it stands for.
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
  /** The scopes the next authorization is granted. */
  grantedScopes: string[] = [
    ...READ_ONLY_SCOPES,
    ...SPOTIFY_PLAYBACK_SCOPES,
    ...SPOTIFY_TAB_SCOPES,
  ];

  /** Where the account has Spotify open. Empty: nowhere. */
  devices: SpotifyDevice[] = [];
  /** The ids of those that it leaves out of its list, as it does with some models. */
  readonly unlisted = new Set<string>();
  /** What is loaded, playing or paused. Null: nothing has been played. */
  playing: { trackId: string; positionMs: number; isPlaying: boolean } | null = null;
  /** False for a free account, which Spotify lets nobody else control. */
  premium = true;
  /**
   * True for a Spotify that will not wake an idle device it is named, and says
   * again that none is active. The reference does not rule it out.
   */
  refusesIdleDevices = false;
  /** Track ids Spotify no longer has. */
  readonly withdrawn = new Set<string>();
  /**
   * Every player request, in order: "state", "devices", "pause",
   * "pause→<device>", "play:<track>@<ms>" or "play:<track>@<ms>→<device>".
   */
  readonly playerCalls: string[] = [];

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

  async getPlayback(accessToken: string): Promise<SpotifyPlayback> {
    this.authorize(accessToken);
    this.playerCalls.push("state");

    const device = this.devices.find((entry) => entry.isActive) ?? null;
    if (device === null) return { device: null, isPlaying: false, progressMs: null, item: null };

    return {
      device,
      isPlaying: this.playing?.isPlaying ?? false,
      progressMs: this.playing?.positionMs ?? null,
      item: this.playing === null ? null : playingItem(this.playing.trackId),
    };
  }

  async listDevices(accessToken: string): Promise<readonly SpotifyDevice[]> {
    this.authorize(accessToken);
    this.playerCalls.push("devices");
    return this.devices.filter(({ id }) => id === null || !this.unlisted.has(id));
  }

  async startPlayback(accessToken: string, input: StartPlaybackInput): Promise<void> {
    this.authorize(accessToken);
    this.playerCalls.push(
      `play:${input.spotifyTrackId}@${input.positionMs}${input.deviceId === null ? "" : `→${input.deviceId}`}`,
    );
    if (!this.premium) throw new SpotifyPremiumRequiredError(PREMIUM_REQUIRED);

    const target =
      input.deviceId === null
        ? this.devices.find((entry) => entry.isActive)
        : this.devices.find((entry) => entry.id === input.deviceId);
    if (target === undefined) {
      throw new SpotifyNoDeviceError(input.deviceId === null ? NO_ACTIVE_DEVICE : DEVICE_NOT_FOUND);
    }
    if (target.isRestricted) throw new SpotifyForbiddenError(RESTRICTION_VIOLATED);
    if (!target.isActive && this.refusesIdleDevices) {
      throw new SpotifyNoDeviceError(NO_ACTIVE_DEVICE);
    }
    if (this.withdrawn.has(input.spotifyTrackId)) throw new SpotifyNotFoundError(NOT_FOUND);

    // Playing on a device is what makes it the active one.
    this.devices = this.devices.map((entry) => ({ ...entry, isActive: entry === target }));
    this.playing = {
      trackId: input.spotifyTrackId,
      positionMs: input.positionMs,
      isPlaying: true,
    };
  }

  async pausePlayback(accessToken: string, deviceId?: string | null): Promise<void> {
    this.authorize(accessToken);
    this.playerCalls.push(deviceId == null ? "pause" : `pause→${deviceId}`);
    if (!this.premium) throw new SpotifyPremiumRequiredError(PREMIUM_REQUIRED);
    if (!this.devices.some((entry) => entry.isActive)) {
      throw new SpotifyNoDeviceError(NO_ACTIVE_DEVICE);
    }
    // Spotify refuses a pause when nothing is playing.
    if (this.playing === null || !this.playing.isPlaying) {
      throw new SpotifyForbiddenError(RESTRICTION_VIOLATED);
    }

    this.playing = { ...this.playing, isPlaying: false };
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
      scopes: [...this.grantedScopes],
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

/** A device as Spotify lists one. Inactive unless said otherwise. */
export function device(id: string, over: Partial<SpotifyDevice> = {}): SpotifyDevice {
  return {
    id,
    name: `Device ${id}`,
    type: "Computer",
    isActive: false,
    isRestricted: false,
    ...over,
  };
}

/** What the fake says is loaded: the id doubles as the title, as with `trackEntry`. */
export function playingItem(id: string): SpotifyPlayingItem {
  return {
    id,
    title: `Title ${id}`,
    artist: "Some Artist",
    album: "Some Album",
    durationMs: 300_000,
    artworkUrl: `https://i.scdn.co/image/${id}`,
    url: `https://open.spotify.com/track/${id}`,
  };
}
