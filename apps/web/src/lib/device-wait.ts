import type { SpotifyDeviceList, SpotifyOpenDevice } from "./spotify-api.js";

/**
 * Looks for a device to play on after a Play that found none.
 *
 * ## How often, and for how long
 *
 * Every five seconds for three minutes, so 35 looks at the most. Spotify
 * counts an app's requests over the last thirty seconds and does not publish
 * how many are too many. Five seconds is what the transport already asks at
 * while a song is on (`LOOK_EVERY_SECONDS`), and nothing is on while this
 * waits, so waiting is never heavier than playing. Three minutes is enough to
 * find a phone and sign in on it, and short enough that a page left open over
 * lunch is not still asking.
 *
 * A look that fails is followed by a gap twice as long, up to forty seconds.
 * The usual reason to be turned away is having asked too much.
 */
export const LOOK_FOR_DEVICE_EVERY_MS = 5_000;
export const LOOK_FOR_DEVICE_MS = 3 * 60_000;
export const LONGEST_GAP_MS = 40_000;

type Devices = readonly SpotifyOpenDevice[];

export interface FoundDevice {
  readonly ref: string;
  readonly name: string;
  /** False when it was there all along, and has only now been woken up. */
  readonly isNew: boolean;
}

const canPlay = (device: SpotifyOpenDevice) => device.isControllable && device.ref !== null;

/**
 * The device that has become usable since the Play failed: one that was not
 * there, or that was there and asleep and is active now. With `onlyRef`, that
 * one and no other: the DJ chose it.
 *
 * A device that was listed when Play failed and is listed the same way now is
 * not news. Starting on it would fail as it did before, every few seconds.
 */
export function appearedSince(
  before: Devices,
  now: SpotifyDeviceList,
  onlyRef: string | null = null,
): FoundDevice | null {
  const wasThere = (device: SpotifyOpenDevice) =>
    before.find((other) => other.ref === device.ref && canPlay(other));
  const appeared = now.devices.filter((device) => {
    if (!canPlay(device) || (onlyRef !== null && device.ref !== onlyRef)) return false;
    const old = wasThere(device);
    return old === undefined || (device.isActive && !old.isActive);
  });
  const found = appeared.find((device) => device.ref === now.defaultRef) ?? appeared[0];
  if (found === undefined) return null;
  return { ref: found.ref!, name: found.name, isNew: wasThere(found) === undefined };
}

export interface DeviceWaitDeps {
  /** Milliseconds, monotonic. */
  readonly now: () => number;
  /** Calls back once, unless the returned function is called first. */
  readonly after: (ms: number, callback: () => void) => () => void;
  /** Asks for the list. Whoever reads it, for whatever reason, hands it to `saw`. */
  readonly look: () => Promise<unknown>;
  readonly onFound: (device: FoundDevice) => void;
  readonly onRanOut: () => void;
}

/** The Play that failed, as far as looking for a device goes. */
export interface NoDevice {
  /**
   * What Spotify listed when it failed, or null when it would not say. Then
   * the first list that is read is what there was.
   */
  readonly devices: Devices | null;
  /** The device the DJ chose, while it is still there to be woken up. */
  readonly chosenRef: string | null;
}

interface Wait {
  readonly until: number;
  onlyRef: string | null;
  /** What was open when Play failed. Null until that is known. */
  before: Devices | null;
  gapMs: number;
  cancel: () => void;
}

export class DeviceWait {
  private wait: Wait | null = null;

  constructor(private readonly deps: DeviceWaitDeps) {}

  /** When this wait is over, on the clock of `now`. Null while there is none. */
  get until(): number | null {
    return this.wait?.until ?? null;
  }

  /** Until then, or for the whole of `LOOK_FOR_DEVICE_MS`. */
  start({ devices, chosenRef }: NoDevice, until: number | null = null): void {
    this.stop();
    const wait: Wait = {
      until: until ?? this.deps.now() + LOOK_FOR_DEVICE_MS,
      onlyRef: chosenRef,
      before: devices,
      gapMs: LOOK_FOR_DEVICE_EVERY_MS,
      cancel: () => undefined,
    };
    this.wait = wait;
    this.next(wait);
  }

  stop(): void {
    this.wait?.cancel();
    this.wait = null;
  }

  /** A list that was read, by this or by anything else. */
  saw(list: SpotifyDeviceList): void {
    const { wait } = this;
    if (wait === null) return;
    if (wait.before === null) {
      wait.before = list.devices;
      return;
    }
    // Gone, and the choice of it with it. Any device will do from here on.
    if (!list.devices.some((device) => device.ref === wait.onlyRef)) wait.onlyRef = null;
    const found = appearedSince(wait.before, list, wait.onlyRef);
    if (found === null) {
      // One that has gone since counts as new when it comes back.
      wait.before = list.devices;
      return;
    }
    this.stop();
    this.deps.onFound(found);
  }

  private next(wait: Wait): void {
    const left = wait.until - this.deps.now();
    wait.cancel = this.deps.after(Math.max(0, Math.min(wait.gapMs, left)), () => {
      if (this.deps.now() >= wait.until) {
        this.stop();
        this.deps.onRanOut();
        return;
      }
      this.deps.look().then(
        () => {
          if (this.wait !== wait) return;
          wait.gapMs = LOOK_FOR_DEVICE_EVERY_MS;
          this.next(wait);
        },
        () => {
          if (this.wait !== wait) return;
          wait.gapMs = Math.min(wait.gapMs * 2, LONGEST_GAP_MS);
          this.next(wait);
        },
      );
    });
  }
}
