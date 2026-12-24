import {
  SPOTIFY_PROVIDER,
  grantsSpotifyPlayback,
  spotifyIdSchema,
  type SpotifyDeviceListDto,
  type SpotifyDeviceProblemCode,
  type SpotifyOpenDeviceDto,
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
  SpotifyUnauthorizedError,
  type SpotifyApi,
  type SpotifyError,
  type SpotifyDevice,
} from "./spotify-api.js";
import {
  deviceRef,
  isControllable,
  pickDevice,
  toOpenDevice,
  type TargetDevice,
} from "./spotify-devices.js";
import { SpotifyKnownDevices } from "./spotify-known-devices.js";
import { PlayerCommandLog, type WriteLine } from "./spotify-player-log.js";
import { SpotifyRateLimits } from "./spotify-rate-limits.js";

/**
 * Spotify playback — ADR-0014.
 *
 * FlowGraph plays a Spotify track by asking the listener's own Spotify to.
 * Two commands and no more: play this track from here, optionally on this
 * device, and pause. And two reads: what is playing, and which devices are
 * open. Spotify's app does the playing; no audio and no token passes through
 * the browser.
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
 * A Play had no device to go to, and this is which way.
 *
 * Spotify's own answer is the same few words for all of them. What tells them
 * apart is its device list, read after the refusal.
 */
export class SpotifyDeviceProblemError extends Error {
  constructor(
    readonly code: SpotifyDeviceProblemCode,
    /** What Spotify listed. Null when it would not say. */
    readonly devices: readonly SpotifyOpenDeviceDto[] | null,
    /** True when the Play named its device, and has to name another. */
    readonly wasNamed: boolean,
  ) {
    super(`Spotify has no device to play on (${code})`);
    this.name = "SpotifyDeviceProblemError";
  }
}

/**
 * How long a list is waited for when the device to play on is known without it.
 * Spotify answers in a few tenths of a second, and the set is silent until then.
 */
const LIST_PATIENCE_MS = 2_000;

/**
 * What a started command reports when Spotify would not say which device it
 * went to. The command worked; the name is a courtesy, and failing over it
 * would turn a track that is playing into an error.
 */
const UNNAMED_DEVICE: SpotifyPlayerDeviceDto = {
  ref: null,
  name: "Spotify",
  type: null,
  isActive: true,
};

export class SpotifyPlaybackService {
  constructor(
    private readonly connection: SpotifyConnectionService,
    private readonly api: SpotifyApi,
    private readonly tracks: StreamingIdentityLookup,
    private readonly writeLog: WriteLine = (line) =>
      console.warn(`[${new Date().toISOString()}] ${line}`),
    private readonly limits: SpotifyRateLimits = new SpotifyRateLimits(),
    private readonly known: SpotifyKnownDevices = new SpotifyKnownDevices(),
  ) {}

  async state(workspaceId: string): Promise<SpotifyPlayerStateDto> {
    await this.requirePermission(workspaceId);

    const playback = await this.read(workspaceId, (token) => this.api.getPlayback(token));
    const { item } = playback;
    if (playback.device !== null) this.known.heardOf(workspaceId, playback.device);

    return {
      device: playback.device === null ? null : toDeviceDto(workspaceId, playback.device),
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

  /** Where the account has Spotify open, and which of them Play would use. */
  async devices(workspaceId: string): Promise<SpotifyDeviceListDto> {
    await this.requirePermission(workspaceId);

    const devices = await this.read(workspaceId, (token) => this.list(workspaceId, token));
    const target = pickDevice(devices);

    return {
      devices: devices.map((device) => toOpenDevice(workspaceId, device)),
      defaultRef: target === null ? null : deviceRef(workspaceId, target.id),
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

    const log = new PlayerCommandLog("play", this.writeLog);
    let device: SpotifyDevice | null;
    try {
      device = await this.connection.withAccessToken(workspaceId, (token) => {
        const start: Start = { workspaceId, token, spotifyId, positionMs: input.positionMs, log };
        return input.deviceRef === undefined
          ? this.startAnywhere(start)
          : this.startOnNamed(start, input.deviceRef);
      });
    } catch (error) {
      log.failed(caseOf(error));
      throw this.limits.after(workspaceId, error);
    }
    log.done("playing");

    return {
      spotifyId,
      url: `https://open.spotify.com/track/${spotifyId}`,
      device: device === null ? UNNAMED_DEVICE : toDeviceDto(workspaceId, device),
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

    const log = new PlayerCommandLog("pause", this.writeLog);
    try {
      await this.connection.withAccessToken(workspaceId, (token) =>
        log.send(null, () => this.api.pausePlayback(token)),
      );
      log.done("paused");
    } catch (error) {
      if (
        // Nothing open to pause.
        error instanceof SpotifyNoDeviceError ||
        error instanceof SpotifyNotFoundError ||
        // What Spotify answers a pause with when nothing is playing. A
        // free account is a different 403 and a different error.
        error instanceof SpotifyForbiddenError
      ) {
        log.done("nothing to pause");
        return;
      }
      log.failed(caseOf(error));
      throw this.limits.after(workspaceId, error);
    }
  }

  /**
   * Starts the track where Spotify is active, or failing that where
   * `pickDevice` says, and reports where.
   *
   * Tried first with no device named, which plays on the account's active
   * device. Spotify calls a device active only for a while after it last
   * played, so an app that has sat open and idle is not. Nor will an active
   * device play if it is one that takes no commands. In both cases the open
   * devices are listed and the command is aimed at one.
   *
   * A 404 in words we do not know may be about the device or about the track.
   * With no active device there was nothing to play on, whatever it says, and
   * the track is only blamed when there was.
   */
  private async startAnywhere(start: Start): Promise<SpotifyDevice | null> {
    try {
      await this.command(start, null);
    } catch (refusal) {
      if (
        !(
          refusal instanceof SpotifyNoDeviceError ||
          refusal instanceof SpotifyForbiddenError ||
          refusal instanceof SpotifyNotFoundError
        )
      ) {
        throw refusal;
      }

      const devices = await this.listIfPossible(start);
      if (
        refusal instanceof SpotifyNotFoundError &&
        (devices === null || devices.some((device) => device.isActive))
      ) {
        throw new SpotifyTrackUnavailableError();
      }
      if (
        refusal instanceof SpotifyForbiddenError &&
        !devices?.some((device) => device.isActive && device.isRestricted)
      ) {
        // Not about the device, as far as anyone can tell.
        throw refusal;
      }

      if (devices === null) throw this.problem(start, "no-active-device", null);
      if (devices.length === 0) throw this.problem(start, "no-device", devices);
      const device = pickDevice(devices);
      if (device === null) throw this.problem(start, "device-unusable", devices);

      return this.startOn(start, device, { wasNamed: false, isRemembered: false });
    }

    return this.activeDevice(start);
  }

  /**
   * Starts the track on the device the DJ chose or was shown, or not at all:
   * playing out of another speaker than the one on screen is worse than saying
   * why not.
   *
   * Which device that is was in the last list, or in the player's last answer.
   * The list is only read again when that is a while ago. When it cannot be
   * read, or not soon, the track goes to the device as it was known: a set that
   * is playing does not stop because of a question that is only asked to be sure.
   */
  private async startOnNamed(start: Start, ref: string): Promise<SpotifyDevice> {
    const { workspaceId } = start;
    const known = this.known.find(workspaceId, ref);
    const devices =
      known === null
        ? await this.listFor(start)
        : known.isFresh || this.limits.isLimited(workspaceId)
          ? null
          : await this.listInTime(start);
    if (known !== null && devices === null) {
      return this.startOn(start, known.device, { wasNamed: true, isRemembered: true });
    }

    const listed = devices ?? [];
    const named = listed.find(
      (device) => device.id !== null && deviceRef(workspaceId, device.id) === ref,
    );
    if (named === undefined) throw this.goneFrom(start, listed);
    if (!isControllable(named)) throw this.problem(start, "device-unusable", listed, true);

    return this.startOn(start, named, { wasNamed: true, isRemembered: false });
  }

  /**
   * Aims the command at a device from the list, or at one that is remembered.
   *
   * Nothing is sent first to make it the active one. The reference describes
   * a separate request that moves playback, but does not say a command needs
   * it, and does say the order of two player requests is not guaranteed.
   */
  private async startOn(
    start: Start,
    device: TargetDevice,
    { wasNamed, isRemembered }: { readonly wasNamed: boolean; readonly isRemembered: boolean },
  ): Promise<SpotifyDevice> {
    try {
      await this.command(start, device);
    } catch (refusal) {
      const isAboutDevice =
        refusal instanceof SpotifyNoDeviceError || refusal instanceof SpotifyNotFoundError;
      // Whether it still takes commands is not known of one that is remembered.
      const mayBeRestricted = isRemembered && refusal instanceof SpotifyForbiddenError;
      if (!isAboutDevice && !mayBeRestricted) throw refusal;

      // It was there a moment ago. Whether it still is decides what the DJ
      // is told; how Spotify words the refusal is not documented.
      const devices = await this.listIfPossible(start);
      const listed = devices?.find((each) => each.id === device.id);
      if (mayBeRestricted) {
        if (listed === undefined || isControllable(listed)) throw refusal;
        throw this.problem(start, "device-unusable", devices, wasNamed);
      }
      if (devices?.length === 0) throw this.problem(start, "no-device", devices, wasNamed);
      const isGone =
        (refusal as SpotifyError).answer?.wording === "device not found" ||
        (devices !== null && listed === undefined);
      if (isGone) throw this.problem(start, "device-gone", devices, wasNamed);
      // With no active device there was nothing to play on, whatever it says.
      // The track is only to blame when there was.
      if (
        refusal instanceof SpotifyNotFoundError &&
        (devices === null || devices.some((each) => each.isActive))
      ) {
        throw new SpotifyTrackUnavailableError();
      }
      throw this.problem(start, "no-active-device", devices, wasNamed);
    }

    // Playing on it is what makes it the active one.
    const playing = { ...device, isActive: true };
    this.known.heardOf(start.workspaceId, playing);
    return playing;
  }

  /** The named device is not in the list. With nothing in it at all, that is more than one gone. */
  private goneFrom(start: Start, devices: readonly SpotifyDevice[]): SpotifyDeviceProblemError {
    const code = devices.length === 0 ? "no-device" : "device-gone";
    return this.problem(start, code, devices, true);
  }

  private async command(start: Start, device: TargetDevice | null): Promise<void> {
    await start.log.send(device, () =>
      this.api.startPlayback(start.token, {
        spotifyTrackId: start.spotifyId,
        positionMs: start.positionMs,
        deviceId: device?.id ?? null,
      }),
    );
  }

  /** Asks Spotify which devices are open, and remembers them. */
  private async list(workspaceId: string, token: string): Promise<readonly SpotifyDevice[]> {
    const devices = await this.api.listDevices(token);
    this.known.listed(workspaceId, devices);
    return devices;
  }

  /** The same for a Play, whose log has what came of it. */
  private listFor({ workspaceId, token, log }: Start): Promise<readonly SpotifyDevice[]> {
    return log.list(() => this.list(workspaceId, token));
  }

  /**
   * The same when there is something to go by without it. Null when it cannot be
   * read, or not soon. An answer that comes later is still remembered.
   */
  private async listInTime(start: Start): Promise<readonly SpotifyDevice[] | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLate = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), LIST_PATIENCE_MS);
    });
    try {
      return await Promise.race([this.listIfPossible(start), tooLate]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** The device list for a Play that can do without. Null when it cannot be read. */
  private async listIfPossible(start: Start): Promise<readonly SpotifyDevice[] | null> {
    try {
      return await this.listFor(start);
    } catch (error) {
      // A dead token is refreshed and the whole command run again.
      if (error instanceof SpotifyUnauthorizedError) throw error;
      this.limits.after(start.workspaceId, error);
      return null;
    }
  }

  private problem(
    { workspaceId }: Start,
    code: SpotifyDeviceProblemCode,
    devices: readonly SpotifyDevice[] | null,
    wasNamed = false,
  ): SpotifyDeviceProblemError {
    return new SpotifyDeviceProblemError(
      code,
      devices?.map((device) => toOpenDevice(workspaceId, device)) ?? null,
      wasNamed,
    );
  }

  /** The device a command with no device named went to, if Spotify will say. */
  private async activeDevice({ workspaceId, token }: Start): Promise<SpotifyDevice | null> {
    try {
      const devices = await this.list(workspaceId, token);
      return devices.find((device) => device.isActive) ?? null;
    } catch (error) {
      this.limits.after(workspaceId, error);
      // The track is playing. Not knowing where is not worth an error, and a
      // 401 here must not make the caller run the whole command again.
      return null;
    }
  }

  /** A question to Spotify, unless it has said not to ask for a while. */
  private async read<T>(workspaceId: string, ask: (token: string) => Promise<T>): Promise<T> {
    this.limits.check(workspaceId);
    try {
      return await this.connection.withAccessToken(workspaceId, ask);
    } catch (error) {
      throw this.limits.after(workspaceId, error);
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

/** One Play, on its way to Spotify. */
interface Start {
  readonly workspaceId: string;
  readonly token: string;
  readonly spotifyId: string;
  readonly positionMs: number;
  readonly log: PlayerCommandLog;
}

/** What a failure is called in the log: a code, or the name of our own error. */
function caseOf(error: unknown): string {
  if (error instanceof SpotifyDeviceProblemError) return error.code;
  return error instanceof Error ? error.name : "unknown";
}

function toDeviceDto(workspaceId: string, device: SpotifyDevice): SpotifyPlayerDeviceDto {
  // The id stops here, as in the list.
  const { ref, name, type, isActive } = toOpenDevice(workspaceId, device);
  return { ref, name, type, isActive };
}
