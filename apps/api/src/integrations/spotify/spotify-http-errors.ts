import type { SpotifyDeviceProblemCode, SpotifyOpenDeviceDto } from "@flowgraph/contracts";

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
  SpotifyTabPermissionError,
} from "./spotify-connection.service.js";
import {
  NotASpotifyTrackError,
  PlaybackTrackNotFoundError,
  SpotifyDeviceProblemError,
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
 *    device to play on, no Premium, a track Spotify does not have.
 *  - 404 — the playlist is not there, or not readable from this account; or
 *    the track asked for is not in this workspace.
 *  - 503 — try again later (rate limit), or ask whoever runs the install
 *    (not configured, quota used up).
 *  - 502 — Spotify itself failed or answered something unreadable.
 */
export interface HttpFailure {
  readonly status: 404 | 409 | 502 | 503;
  readonly message: string;
  /** Which device problem it was, for the web app to act on. */
  readonly code?: SpotifyDeviceProblemCode;
  readonly details?:
    | { readonly devices: readonly SpotifyOpenDeviceDto[] }
    | { readonly retryAfterSeconds: number };
}

/**
 * Said to someone who has just pressed Play and heard nothing, so each one
 * names what to do. Fixed text: none of it is Spotify's, and device names are
 * left to `details`, because a message also ends up in the log.
 *
 * None claims more than Spotify said. An empty device list is what a closed
 * app looks like, and also one signed in to another account; and listeners
 * have reported it for an app that was open but had not played anything yet.
 */
export const DEVICE_PROBLEM_MESSAGE: Readonly<Record<SpotifyDeviceProblemCode, string>> = {
  "no-device":
    "Spotify lists no open app for the connected account. Open Spotify on this computer or on " +
    "a phone, signed in to that same account, then press Play again. If it is open already, " +
    "play any song in it for a moment first.",
  "device-unusable":
    "Spotify is open, but only on devices that other apps may not control. Open Spotify on " +
    "this computer or on a phone, then press Play again.",
  "device-gone":
    "The device Spotify was going to play on is no longer there. Open Spotify on it again, or " +
    "use another device, then press Play again.",
  "no-active-device":
    "Spotify says it has no active device to play on. Play any song in the Spotify app for a " +
    "moment, then press Play here again.",
  "device-not-chosen":
    "It is not clear on which device Spotify should play, so nothing was started. Choose a " +
    "device for it.",
  "in-use":
    "Spotify is playing something already, and the song was not started over it. Press Play to " +
    "play the set.",
};

/** For a Play that named its device, which the DJ may have chosen or only been shown. */
const NAMED_UNUSABLE_MESSAGE =
  "Spotify does not let other apps control the device it was going to play on. Choose another " +
  "device, then press Play again.";

export const PREMIUM_REQUIRED_MESSAGE =
  "Spotify only lets Premium accounts be controlled by other apps, and the " +
  "connected account is not on Premium.";

export function spotifyHttpFailure(error: unknown): HttpFailure | null {
  if (error instanceof PlaybackTrackNotFoundError) return { status: 404, message: error.message };
  if (error instanceof SpotifyPlaybackPermissionError) {
    return { status: 409, message: error.message };
  }
  if (error instanceof SpotifyTabPermissionError) return { status: 409, message: error.message };
  if (error instanceof NotASpotifyTrackError) return { status: 409, message: error.message };
  if (error instanceof SpotifyTrackUnavailableError) {
    return { status: 409, message: error.message };
  }
  if (error instanceof SpotifyDeviceProblemError) {
    return {
      status: 409,
      message:
        error.code === "device-unusable" && error.wasNamed
          ? NAMED_UNUSABLE_MESSAGE
          : DEVICE_PROBLEM_MESSAGE[error.code],
      code: error.code,
      ...(error.devices === null ? {} : { details: { devices: error.devices } }),
    };
  }
  // From a read. Play turns its own into one of the above.
  if (error instanceof SpotifyNoDeviceError) {
    return {
      status: 409,
      message: DEVICE_PROBLEM_MESSAGE["no-active-device"],
      code: "no-active-device",
    };
  }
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
  if (error instanceof SpotifyRateLimitedError) {
    const { message, retryAfterSeconds } = error;
    return {
      status: 503,
      message,
      ...(retryAfterSeconds === null ? {} : { details: { retryAfterSeconds } }),
    };
  }
  if (error instanceof SpotifyUpstreamError) {
    return { status: 502, message: "Spotify did not answer as expected. Try again shortly." };
  }
  return null;
}
