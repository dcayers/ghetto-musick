import {
  SpotifyForbiddenError,
  SpotifyNoDeviceError,
  SpotifyNotFoundError,
  SpotifyPremiumRequiredError,
  SpotifyRateLimitedError,
  SpotifyUpstreamError,
} from "./spotify-api.js";
import {
  SpotifyNotConfiguredError,
  SpotifyNotConnectedError,
  SpotifyReconnectRequiredError,
} from "./spotify-connection.service.js";
import {
  NotASpotifyTrackError,
  PlaybackTrackNotFoundError,
  SpotifyPlaybackPermissionError,
  SpotifyTrackUnavailableError,
} from "./spotify-playback.service.js";

/**
 * Which HTTP status a Spotify failure becomes.
 *
 * Decided once, here, because three controllers serve Spotify routes and they
 * must not disagree. Framework-free: it returns a status and a message, and
 * each controller turns that into its framework's exception (ADR-0002).
 *
 * The statuses are chosen for what the *client* should do next:
 *
 *  - 409 — the connection is in the wrong state, and the user can fix it by
 *    connecting or reconnecting. Not 401 or 403: those mean "your FlowGraph
 *    session" everywhere else in this API, and the web app acts on them.
 *    Playback adds its own ways to be in the wrong state, each one something
 *    the listener can put right: no permission to control playback, no
 *    Spotify open, no Premium, a track Spotify does not have.
 *  - 404 — the playlist is not there, or not readable from this account; or
 *    the track asked for is not in this workspace.
 *  - 503 — try again later (rate limit), or ask whoever runs the install
 *    (not configured, quota used up).
 *  - 502 — Spotify itself failed or answered something unreadable.
 */
export interface HttpFailure {
  readonly status: 404 | 409 | 502 | 503;
  readonly message: string;
}

/**
 * Said to someone who has just pressed Play and heard nothing, so each one
 * names what to do. Fixed text: none of it is Spotify's.
 */
export const NO_DEVICE_MESSAGE =
  "Spotify is not open anywhere on this account. Open Spotify on this " +
  "computer or on a phone, then press Play again.";

export const PREMIUM_REQUIRED_MESSAGE =
  "Spotify only lets Premium accounts be controlled by other apps, and the " +
  "connected account is not on Premium.";

export function spotifyHttpFailure(error: unknown): HttpFailure | null {
  if (error instanceof PlaybackTrackNotFoundError) return { status: 404, message: error.message };
  if (error instanceof SpotifyPlaybackPermissionError) {
    return { status: 409, message: error.message };
  }
  if (error instanceof NotASpotifyTrackError) return { status: 409, message: error.message };
  if (error instanceof SpotifyTrackUnavailableError) {
    return { status: 409, message: error.message };
  }
  if (error instanceof SpotifyNoDeviceError) return { status: 409, message: NO_DEVICE_MESSAGE };
  if (error instanceof SpotifyPremiumRequiredError) {
    return { status: 409, message: PREMIUM_REQUIRED_MESSAGE };
  }
  if (error instanceof SpotifyNotConfiguredError) return { status: 503, message: error.message };
  if (error instanceof SpotifyNotConnectedError) return { status: 409, message: error.message };
  if (error instanceof SpotifyReconnectRequiredError) {
    return { status: 409, message: error.message };
  }
  if (error instanceof SpotifyForbiddenError) return { status: 409, message: error.message };
  if (error instanceof SpotifyNotFoundError) return { status: 404, message: error.message };
  if (error instanceof SpotifyRateLimitedError) return { status: 503, message: error.message };
  if (error instanceof SpotifyUpstreamError) {
    return { status: 502, message: "Spotify did not answer as expected. Try again shortly." };
  }
  return null;
}
