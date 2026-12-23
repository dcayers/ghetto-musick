import {
  SpotifyForbiddenError,
  SpotifyNotFoundError,
  SpotifyRateLimitedError,
  SpotifyUpstreamError,
} from "./spotify-api.js";
import {
  SpotifyNotConfiguredError,
  SpotifyNotConnectedError,
  SpotifyReconnectRequiredError,
} from "./spotify-connection.service.js";

/**
 * Which HTTP status a Spotify failure becomes.
 *
 * Decided once, here, because two controllers serve Spotify routes and they
 * must not disagree. Framework-free: it returns a status and a message, and
 * each controller turns that into its framework's exception (ADR-0002).
 *
 * The statuses are chosen for what the *client* should do next:
 *
 *  - 409 — the connection is in the wrong state, and the user can fix it by
 *    connecting or reconnecting. Not 401 or 403: those mean "your FlowGraph
 *    session" everywhere else in this API, and the web app acts on them.
 *  - 404 — the playlist is not there, or not readable from this account.
 *  - 503 — try again later (rate limit), or ask whoever runs the install
 *    (not configured, quota used up).
 *  - 502 — Spotify itself failed or answered something unreadable.
 */
export interface HttpFailure {
  readonly status: 404 | 409 | 502 | 503;
  readonly message: string;
}

export function spotifyHttpFailure(error: unknown): HttpFailure | null {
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
