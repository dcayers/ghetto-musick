import type { SpotifyDeviceList } from "./spotify-api.js";
import {
  DeviceWait,
  LOOK_FOR_DEVICE_MS,
  type FoundDevice,
  type NoDevice,
} from "./device-wait.js";

/**
 * What happens after a Play that found nowhere to play.
 *
 * The transport is held where the song was to start, and one message says what
 * is missing. While that message is up, the app looks for a device
 * (`device-wait.ts`), and when one appears it starts the song.
 *
 * Music that starts by itself has to be music somebody asked for, so the wait
 * belongs to one Play and to nothing else. It is over as soon as any of these
 * is true:
 *
 *  - its message has left the screen, or the DJ pressed "Stop waiting";
 *  - Stop was pressed, or the cursor, the set, or the song under the cursor is
 *    no longer what it was when Play failed;
 *  - something is playing.
 *
 * There is one such message at a time, whoever pressed Play and however often: a
 * start takes the last one's message down when it works, and when it fails too.
 */

export interface SpotifyTrouble {
  /** The sentence on screen, which is how the region knows the card to add to. */
  readonly message: string;
  /**
   *  - `waiting` — looked for a device every few seconds; the song starts when one appears.
   *  - `trying`  — the song is being started again.
   *  - `resting` — nothing happens until the DJ presses something.
   */
  readonly phase: "waiting" | "trying" | "resting";
  /** Resting because the time to wait was up. */
  readonly ranOut: boolean;
}

/** What is being done about it, for the DJ. Null when nothing is. */
export function recoveryNote({ phase, ranOut }: SpotifyTrouble): string | null {
  if (phase === "waiting") return "Waiting for Spotify. The song starts by itself when it is ready.";
  if (phase === "trying") return "Trying again.";
  return ranOut ? `Stopped waiting for Spotify after ${LOOK_FOR_DEVICE_MS / 60_000} minutes.` : null;
}

/** As much of the transport as says whether it is still where Play failed. */
export interface HeldAt {
  readonly status: "stopped" | "playing" | "paused";
  readonly setId: string | null;
  /** The mix that is heard on its own, when one is. */
  readonly transitionId: string | null;
  readonly positionSeconds: number;
  /** The song that Spotify has to play here. Null when it has none to. */
  readonly trackId: string | null;
}

export interface SpotifyRecoveryDeps {
  readonly now: () => number;
  readonly after: (ms: number, callback: () => void) => () => void;
  /** Reads the list of devices, which comes back through `sawDevices`. */
  readonly look: () => Promise<unknown>;
  readonly transport: () => HeldAt;
  /** Starts what is held, without a word. */
  readonly playAgain: () => void;
  readonly pause: () => void;
  readonly announce: (message: string) => void;
  readonly isUp: (message: string) => boolean;
  readonly takeDown: (message: string) => void;
  readonly onChange: (trouble: SpotifyTrouble | null) => void;
}

/** Closer than this the transport has not been moved: it is kept to the millisecond. */
const SAME_SECONDS = 0.001;

export class SpotifyRecovery {
  private trouble: SpotifyTrouble | null = null;
  private heldAt: HeldAt | null = null;
  /** The device that has just appeared, for the one start that is made because of it. */
  private found: FoundDevice | null = null;
  /** When waiting for this Play is over, whatever the app has tried by then. */
  private until: number | null = null;
  /** The last message about a device, which may have been dismissed since. */
  private said: string | null = null;
  private readonly wait: DeviceWait;

  constructor(private readonly deps: SpotifyRecoveryDeps) {
    this.wait = new DeviceWait({
      now: deps.now,
      after: deps.after,
      look: deps.look,
      onFound: (device) => this.startOn(device),
      onRanOut: () => this.rest(true),
    });
  }

  /** The device this start is for, when it is made because that device appeared. */
  get deviceRef(): string | null {
    return this.found?.ref ?? null;
  }

  /**
   * A start failed. `hold` puts the transport on hold and says the message.
   * `noDevice` is left out when the failure was about something else.
   */
  failed(message: string, hold: () => void, noDevice?: NoDevice): void {
    // The app's own start used up some of the time. It does not buy more.
    const until = this.found === null ? null : this.until;
    this.over();
    hold();
    if (noDevice === undefined) return;
    this.said = message;
    this.heldAt = this.deps.transport();
    this.set({ message, phase: "waiting", ranOut: false });
    this.wait.start(noDevice, until);
    this.until = this.wait.until;
  }

  /** Spotify is playing what it was asked to. */
  started(deviceName: string | null): void {
    const { found } = this;
    this.over();
    if (found === null) return;
    const name = deviceName ?? found.name;
    this.deps.announce(
      found.isNew ? `Spotify opened on ${name}. Playing.` : `Spotify is ready on ${name}. Playing.`,
    );
  }

  sawDevices(list: SpotifyDeviceList): void {
    this.wait.saw(list);
  }

  /** Called whenever the transport has changed. */
  transportChanged(): void {
    if (this.trouble === null) return;
    const at = this.deps.transport();
    if (at.status === "playing") {
      if (!this.isSameSong(at)) this.leave();
      else if (this.trouble.phase !== "trying") this.trying();
      return;
    }
    if (at.setId !== this.heldAt?.setId) this.leave();
    // Stopped, moved, or paused before there was an answer.
    else if (this.trouble.phase === "trying" || !this.isAsLeft(at)) this.rest();
  }

  /** Called whenever the messages on screen have changed. */
  messagesChanged(): void {
    if (this.trouble === null || this.deps.isUp(this.trouble.message)) return;
    const isOurStart = this.trouble.phase === "trying" && this.found !== null;
    this.leave();
    // Dismissed while the app was starting the song by itself.
    if (isOurStart) this.deps.pause();
  }

  /** "Stop waiting". The message stays, with what can be done about it. */
  cancel(): void {
    if (this.trouble?.phase === "waiting") this.rest();
  }

  /** "Try again": the same as Play, from where the transport is. */
  tryAgain(): void {
    if (this.trouble === null || this.trouble.phase === "trying") return;
    this.trying();
    this.deps.playAgain();
    if (this.deps.transport().status !== "playing") this.rest();
  }

  private startOn(device: FoundDevice): void {
    if (!this.isAsLeft(this.deps.transport())) {
      this.rest();
      return;
    }
    this.found = device;
    this.tryAgain();
  }

  private trying(): void {
    this.wait.stop();
    this.set({ ...this.trouble!, phase: "trying", ranOut: false });
  }

  private rest(ranOut = false): void {
    this.wait.stop();
    this.found = null;
    if (this.trouble === null || this.trouble.phase === "resting") return;
    this.set({ ...this.trouble, phase: "resting", ranOut });
  }

  /** The message is only a message now: nothing is waited for or offered. */
  private leave(): void {
    this.wait.stop();
    this.found = null;
    this.set(null);
  }

  /** As `leave`, and the message goes too: it is not true any more. */
  private over(): void {
    const { said } = this;
    this.leave();
    this.said = null;
    if (said !== null) this.deps.takeDown(said);
  }

  private set(trouble: SpotifyTrouble | null): void {
    if (trouble === this.trouble) return;
    this.trouble = trouble;
    this.deps.onChange(trouble);
  }

  private isSameSong(at: HeldAt): boolean {
    const was = this.heldAt;
    return (
      was !== null &&
      at.setId === was.setId &&
      at.transitionId === was.transitionId &&
      at.trackId === was.trackId
    );
  }

  private isAsLeft(at: HeldAt): boolean {
    return (
      at.status === "paused" &&
      this.isSameSong(at) &&
      Math.abs(at.positionSeconds - this.heldAt!.positionSeconds) < SAME_SECONDS
    );
  }
}
