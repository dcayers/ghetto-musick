import {
  SPOTIFY_PROVIDER,
  grantsSpotifyPlayback,
  spotifyIdSchema,
  type SpotifyPlaybackStartedDto,
  type SpotifyPlayerDeviceDto,
  type SpotifyPlayerStateDto,
  type StartSpotifyPlaybackInput,
} from "@flowgraph/contracts";

import type { SpotifyConnectionService } from "./spotify-connection.service.js";
import {
  SpotifyForbiddenError,
  SpotifyNoDeviceError,
  SpotifyNotFoundError,
  type SpotifyApi,
  type SpotifyDevice,
} from "./spotify-api.js";

/**
 * Spotify playback — ADR-0014.
 *
 * FlowGraph plays a Spotify track by asking the listener's own Spotify to.
 * Three commands and no more: what is playing, play this track from here,
 * pause. Spotify's app does the playing, on whichever device the account has
 * it open; no audio and no token passes through the browser.
 *
 * A track is named by FlowGraph's id and looked up inside the caller's
 * workspace, so the only things that can be played are tracks in that
 * workspace's library.
 *
 * Plain class, plain interfaces, no framework types — ADR-0002 rule 3.
 */

/** The one question this service asks of the track library. */
export interface StreamingIdentityLookup {
  findStreamingIdentity(
    workspaceId: string,
    trackId: string,
  ): Promise<{ sourceProvider: string | null; sourceExternalId: string | null } | null>;
}

/**
 * The connection predates playback, or the user declined the playback
 * scopes. Only authorizing again changes what a connection may do.
 */
export class SpotifyPlaybackPermissionError extends Error {
  constructor() {
    super(
      "Spotify has not given FlowGraph permission to control playback. " +
        "Disconnect Spotify and connect it again to allow it.",
    );
    this.name = "SpotifyPlaybackPermissionError";
  }
}

/** No such track in this workspace. */
export class PlaybackTrackNotFoundError extends Error {
  constructor() {
    super("Track not found");
    this.name = "PlaybackTrackNotFoundError";
  }
}

/** The track is in the library, but not as something Spotify has. */
export class NotASpotifyTrackError extends Error {
  constructor() {
    super("This track did not come from Spotify, so Spotify cannot play it.");
    this.name = "NotASpotifyTrackError";
  }
}

/** The library has a Spotify id for the track and Spotify has no track for it. */
export class SpotifyTrackUnavailableError extends Error {
  constructor() {
    super(
      "Spotify could not find this track. It may have been removed, or may " +
        "not be available in your country.",
    );
    this.name = "SpotifyTrackUnavailableError";
  }
}

/**
 * What a started command reports when Spotify would not say which device it
 * went to. The command worked; the name is a courtesy, and failing over it
 * would turn a track that is playing into an error.
 */
const UNNAMED_DEVICE: SpotifyPlayerDeviceDto = { name: "Spotify", type: null, isActive: true };

export class SpotifyPlaybackService {
  constructor(
    private readonly connection: SpotifyConnectionService,
    private readonly api: SpotifyApi,
    private readonly tracks: StreamingIdentityLookup,
  ) {}

  async state(workspaceId: string): Promise<SpotifyPlayerStateDto> {
    await this.requirePermission(workspaceId);

    const playback = await this.connection.withAccessToken(workspaceId, (token) =>
      this.api.getPlayback(token),
    );
    const { item } = playback;

    return {
      device: playback.device === null ? null : toDeviceDto(playback.device),
      isPlaying: playback.isPlaying,
      progressMs: playback.progressMs,
      item:
        item === null
          ? null
          : {
              spotifyId: item.id,
              title: item.title,
              artist: item.artist,
              album: item.album,
              durationMs: item.durationMs,
              artworkUrl: item.artworkUrl,
              url: item.url,
            },
    };
  }

  async play(
    workspaceId: string,
    input: StartSpotifyPlaybackInput,
  ): Promise<SpotifyPlaybackStartedDto> {
    // The library first: it is ours, it costs nothing, and a track that is
    // not this workspace's must end here without Spotify hearing of it.
    const identity = await this.tracks.findStreamingIdentity(workspaceId, input.trackId);
    if (identity === null) throw new PlaybackTrackNotFoundError();

    const spotifyId = identity.sourceExternalId;
    if (
      identity.sourceProvider !== SPOTIFY_PROVIDER ||
      spotifyId === null ||
      // The Serato import stores whatever Serato recorded. Only something
      // shaped like a Spotify id is put in a Spotify URI or a link.
      !spotifyIdSchema.safeParse(spotifyId).success
    ) {
      throw new NotASpotifyTrackError();
    }

    await this.requirePermission(workspaceId);

    const device = await this.connection.withAccessToken(workspaceId, (token) =>
      this.start(token, spotifyId, input.positionMs),
    );

    return {
      spotifyId,
      url: `https://open.spotify.com/track/${spotifyId}`,
      device: device === null ? UNNAMED_DEVICE : toDeviceDto(device),
    };
  }

  /**
   * Pauses, and is content if there was nothing to pause.
   *
   * "Stop" is sent when a set ends and when the user presses pause, and by
   * then Spotify may already be silent: closed, paused from the phone, or at
   * the end of the track. Spotify reports each of those as a failure. For
   * someone who wanted silence, each is success.
   */
  async pause(workspaceId: string): Promise<void> {
    await this.requirePermission(workspaceId);

    try {
      await this.connection.withAccessToken(workspaceId, (token) => this.api.pausePlayback(token));
    } catch (error) {
      if (
        // Nothing open to pause.
        error instanceof SpotifyNoDeviceError ||
        error instanceof SpotifyNotFoundError ||
        // What Spotify answers a pause with when nothing is playing. A
        // free account is a different 403 and a different error.
        error instanceof SpotifyForbiddenError
      ) {
        return;
      }
      throw error;
    }
  }

  /**
   * Starts the track and says where.
   *
   * Tried first with no device named, which plays on the account's active
   * device. Spotify calls a device active only for a while after it last
   * played, so an app that has sat open and idle is not: when there is no
   * active device the open ones are listed and the command is aimed at one.
   */
  private async start(
    token: string,
    spotifyId: string,
    positionMs: number,
  ): Promise<SpotifyDevice | null> {
    try {
      await this.command(token, spotifyId, positionMs, null);
    } catch (error) {
      if (!(error instanceof SpotifyNoDeviceError)) throw error;

      const device = pickDevice(await this.api.listDevices(token));
      if (device === null) throw new SpotifyNoDeviceError();

      await this.command(token, spotifyId, positionMs, device.id);
      // Playing on it is what makes it the active one.
      return { ...device, isActive: true };
    }

    return this.activeDevice(token);
  }

  private async command(
    token: string,
    spotifyId: string,
    positionMs: number,
    deviceId: string | null,
  ): Promise<void> {
    try {
      await this.api.startPlayback(token, { spotifyTrackId: spotifyId, positionMs, deviceId });
    } catch (error) {
      // The port's not-found speaks of playlists. Here it is the track.
      if (error instanceof SpotifyNotFoundError) throw new SpotifyTrackUnavailableError();
      throw error;
    }
  }

  /** The device a command with no device named went to, if Spotify will say. */
  private async activeDevice(token: string): Promise<SpotifyDevice | null> {
    try {
      const devices = await this.api.listDevices(token);
      return devices.find((device) => device.isActive) ?? null;
    } catch {
      // The track is playing. Not knowing where is not worth an error, and a
      // 401 here must not make the caller run the whole command again.
      return null;
    }
  }

  /**
   * Refuses before Spotify is asked anything, when the answer is known.
   *
   * A connection that is missing or dead is left to `withAccessToken`, which
   * already says so in the words the rest of the app uses.
   */
  private async requirePermission(workspaceId: string): Promise<void> {
    const status = await this.connection.status(workspaceId);
    if (!status.connected || status.needsReconnect) return;
    if (!grantsSpotifyPlayback(status.scopes)) throw new SpotifyPlaybackPermissionError();
  }
}

/**
 * Where to play when no device is active.
 *
 * The active one if a race made one active after all; otherwise a computer,
 * because the person pressing Play is at one; otherwise anything that will
 * take a command. A device with no id cannot be aimed at.
 */
export function pickDevice(devices: readonly SpotifyDevice[]): (SpotifyDevice & { id: string }) | null {
  const targetable = devices.filter(
    (device): device is SpotifyDevice & { id: string } => device.id !== null,
  );

  return (
    targetable.find((device) => device.isActive) ??
    targetable.find((device) => !device.isRestricted && device.type?.toLowerCase() === "computer") ??
    targetable.find((device) => !device.isRestricted) ??
    null
  );
}

function toDeviceDto(device: SpotifyDevice): SpotifyPlayerDeviceDto {
  // The id stops here.
  return { name: device.name, type: device.type, isActive: device.isActive };
}
