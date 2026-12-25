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
  type SpotifyStartReason,
  type SpotifyTabDto,
  type SpotifyTabTokenDto,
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
  type SpotifyPlayback,
} from "./spotify-api.js";
import {
  deviceRef,
  isControllable,
  isTab,
  pickDevice,
  pickUnasked,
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
 * open. Spotify does the playing, in its own app or in its own player in the
 * FlowGraph tab. The tab is a device like the others, and all this service does
 * for it is let it in: a key, and a `ref` for its id.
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
  /** `isSure` is false when it may as well be the device that Spotify did not find. */
  constructor(isSure = true) {
    super(
      isSure
        ? "Spotify could not find this track. It may have been removed, or may " +
            "not be available in your country."
        : "Spotify did not play this track, and did not say why. Spotify may be closed, or the " +
            "track may not be available in your country. Check that Spotify is open, then press " +
            "Play again.",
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
 * How long a press waits for the list when it can do without. Spotify answers in
 * a few tenths of a second, and nothing is heard until then.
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
    this.heard(workspaceId, playback);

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

  /**
   * Where the account has Spotify open, and which of them Play would use. An
   * answer from a few seconds ago will do, unless it has to be a fresh one.
   */
  async devices(workspaceId: string, isFresh = false): Promise<SpotifyDeviceListDto> {
    await this.requirePermission(workspaceId);

    const devices = await this.read(workspaceId, (token) => {
      const ask = () => this.api.listDevices(token);
      return isFresh
        ? this.known.read(workspaceId, token, ask)
        : this.known.look(workspaceId, token, ask);
    });
    const target = pickDevice(devices);

    return {
      devices: devices.map((device) => toOpenDevice(workspaceId, device)),
      defaultRef: target === null ? null : deviceRef(workspaceId, target.id),
    };
  }

  /** The key that Spotify's player in this tab asks for. A new one when it refused the last. */
  async tabToken(
    workspaceId: string,
    userId: string,
    isFresh: boolean,
  ): Promise<SpotifyTabTokenDto> {
    return { accessToken: await this.connection.tokenForTab(workspaceId, userId, isFresh) };
  }

  /**
   * The tab is a device of the account's from now on. Answers with what to call it.
   * For whoever may have a key for it, and nobody else.
   */
  async openTab(workspaceId: string, userId: string, deviceId: string): Promise<SpotifyTabDto> {
    await this.requirePermission(workspaceId);
    await this.connection.requireTab(workspaceId, userId);
    this.known.tabOpened(workspaceId, deviceId);
    return { ref: deviceRef(workspaceId, deviceId) };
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
        const { positionMs, startedBy = "press", mayGoElsewhere = false } = input;
        const start: Start = {
          workspaceId,
          token,
          spotifyId,
          positionMs,
          startedBy,
          mayGoElsewhere,
          log,
        };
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
   * Starts the track when the DJ has neither chosen a device nor been shown one,
   * and reports where.
   *
   * The list comes first, because where the sound may come from is decided here
   * and not by Spotify: a press goes to the active device or a computer, and a
   * start that nobody pressed to fewer (`pickUnasked`). Otherwise nothing is
   * sent, and the DJ is asked.
   *
   * Two starts go to Spotify's active device without a name for it. A press for
   * which nothing is listed, or not in time: Spotify leaves some models out of
   * the list and may be playing on one. And the next song of a set of which the
   * one before went there that way, for as long as nothing says which device that
   * is: a set that plays does not stop because of what a list does not say.
   */
  private async startAnywhere(start: Start): Promise<SpotifyDevice | null> {
    const isPressed = start.startedBy === "press";
    const devices = this.limits.isLimited(start.workspaceId)
      ? null
      : // There is something to do without it only when it was pressed for.
        await (isPressed ? this.listInTime(start) : this.listIfPossible(start));
    const isEmpty = devices?.length === 0;
    if (isPressed && (devices === null || isEmpty)) return this.startUnseen(start, devices);
    if (this.isGoingOnUnseen(start)) {
      try {
        return await this.startUnseen(start, devices);
      } catch (refusal) {
        // Spotify is not active there any more. The list says what there is.
        if (!(refusal instanceof SpotifyDeviceProblemError)) throw refusal;
        this.known.lostUnseen(start.workspaceId);
      }
    }
    if (devices === null) throw this.problem(start, "device-not-chosen", null);
    // A FlowGraph tab that wants the song in it says so.
    if (devices.every(isTab)) throw this.problem(start, "no-device", devices);
    if (!devices.some(isControllable)) throw this.problem(start, "device-unusable", devices);
    const device = isPressed ? pickDevice(devices) : pickUnasked(devices);
    if (device === null) throw this.problem(start, "device-not-chosen", devices);

    return this.startOn(start, device, { wasNamed: false, isRemembered: false });
  }

  private isGoingOnUnseen({ workspaceId, startedBy }: Start): boolean {
    return startedBy === "set" && this.known.isUnseen(workspaceId);
  }

  /**
   * Starts the track wherever Spotify is active. Where that is, the next look at
   * the player tells. `devices` is the list, which does not say it either, or null
   * when there is none.
   */
  private async startUnseen(
    start: Start,
    devices: readonly SpotifyDevice[] | null,
  ): Promise<null> {
    try {
      await this.command(start, null);
    } catch (refusal) {
      const isNotFound = refusal instanceof SpotifyNotFoundError;
      if (refusal instanceof SpotifyNoDeviceError || (isNotFound && devices !== null)) {
        throw this.problem(start, devices?.length === 0 ? "no-device" : "no-active-device", devices);
      }
      // In words we do not know. It may be about the device or about the track.
      if (isNotFound) throw new SpotifyTrackUnavailableError(false);
      throw refusal;
    }
    this.known.playedUnseen(start.workspaceId);
    return null;
  }

  /**
   * Starts the track on the device the DJ chose or was shown, or not at all:
   * playing out of another speaker than the one on screen is worse than saying
   * why not.
   *
   * Which device that is was in a list, or in an answer of the player, and the
   * track goes to it without asking whether it is still there. Spotify refuses
   * when it is not. No list says it better: one that cannot be read would stop a
   * set that is playing, and so would one that leaves the device out.
   */
  private async startOnNamed(start: Start, ref: string): Promise<SpotifyDevice> {
    const { workspaceId } = start;
    const known = this.known.find(workspaceId, ref);
    if (known !== null && isControllable(known)) {
      return this.startOn(start, known, { wasNamed: true, isRemembered: true });
    }

    // Not heard of since the server started, or it took no commands then.
    const devices = await this.listFor(start);
    const named =
      devices.find((device) => device.id !== null && deviceRef(workspaceId, device.id) === ref) ??
      known;
    if (named === null) return this.startWithout(start, null, devices);
    if (!isControllable(named)) throw this.problem(start, "device-unusable", devices, true);

    return this.startOn(start, named, { wasNamed: true, isRemembered: false });
  }

  /**
   * The device this start was for has gone. A set whose device nobody chose goes
   * on where it would without one, when that is clear and nothing is on there.
   * Anything else says so: with nothing listed at all, that is more than one
   * device gone.
   *
   * It has gone when Spotify refused it, as `gone`, and does not list it either.
   * One that was not asked about may be there: no list proves that it is not.
   */
  private async startWithout(
    start: Start,
    gone: TargetDevice | null,
    devices: readonly SpotifyDevice[] | null,
    wasNamed = true,
  ): Promise<SpotifyDevice> {
    const isGone = gone !== null && devices?.every((device) => device.id !== gone.id) === true;
    const next = start.mayGoElsewhere && isGone ? pickUnasked(devices!) : null;
    const player = next === null ? null : await this.lookIfPossible(start);
    if (next === null || player === null || player.isPlaying) {
      const code = devices?.length === 0 ? "no-device" : "device-gone";
      throw this.problem(start, code, withActive(devices, player?.device), wasNamed);
    }
    return this.startOn({ ...start, mayGoElsewhere: false }, next, {
      wasNamed: false,
      isRemembered: false,
    });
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
    if (start.startedBy === "wait") await this.mustBeQuiet(start, wasNamed);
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
      const isGone =
        (refusal as SpotifyError).answer?.wording === "device not found" ||
        (devices !== null && listed === undefined);
      if (isGone) return this.startWithout(start, device, devices, wasNamed);
      // With no active device there was nothing to play on, whatever it says.
      // The track is only to blame when there was.
      if (
        refusal instanceof SpotifyNotFoundError &&
        (devices === null || devices.some((each) => each.isActive))
      ) {
        throw new SpotifyTrackUnavailableError(devices !== null);
      }
      throw this.problem(start, "no-active-device", devices, wasNamed);
    }

    // Playing on it is what makes it the active one.
    const playing = { ...device, isActive: true };
    this.known.heardOf(start.workspaceId, playing);
    return playing;
  }

  /**
   * The last look before a song that has waited starts by itself. The browser
   * has asked already, and music that the listener put on since is not in that
   * answer. When Spotify does not say, nothing is started either.
   */
  private async mustBeQuiet(start: Start, wasNamed: boolean): Promise<void> {
    const { isPlaying, device } = await this.look(start);
    if (isPlaying) {
      throw this.problem(start, "in-use", device === null ? null : [device], wasNamed);
    }
  }

  /** What is on, and where. */
  private async look({ workspaceId, token }: Start): Promise<SpotifyPlayback> {
    this.limits.check(workspaceId);
    const playback = await this.api.getPlayback(token);
    this.heard(workspaceId, playback);
    return playback;
  }

  /** The same, or null when Spotify does not say. */
  private async lookIfPossible(start: Start): Promise<SpotifyPlayback | null> {
    try {
      return await this.look(start);
    } catch (error) {
      if (error instanceof SpotifyUnauthorizedError) throw error;
      this.limits.after(start.workspaceId, error);
      return null;
    }
  }

  private heard(workspaceId: string, { device, isPlaying }: SpotifyPlayback): void {
    if (device !== null) this.known.heardOf(workspaceId, device, isPlaying);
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

  /** Asks Spotify which devices are open. A Play does not go by what another look was told. */
  private listFor({ workspaceId, token, log }: Start): Promise<readonly SpotifyDevice[]> {
    return log.list(() =>
      this.known.read(workspaceId, token, () => this.api.listDevices(token)),
    );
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
   * Refuses before Spotify is asked anything, when the answer is known. What was
   * heard of another account's devices is forgotten here.
   *
   * A connection that is missing or dead is left to `withAccessToken`, which
   * already says so in the words the rest of the app uses.
   */
  private async requirePermission(workspaceId: string): Promise<void> {
    const status = await this.connection.status(workspaceId);
    this.known.isFor(workspaceId, status.connectedAt);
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
  readonly startedBy: SpotifyStartReason;
  readonly mayGoElsewhere: boolean;
  readonly log: PlayerCommandLog;
}

/** The list, with the device as the active one that the player has named since. */
function withActive(
  devices: readonly SpotifyDevice[] | null,
  active: SpotifyDevice | null | undefined,
): readonly SpotifyDevice[] | null {
  if (devices === null || active == null) return devices;
  return devices.map((device) => ({ ...device, isActive: device.id === active.id }));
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
