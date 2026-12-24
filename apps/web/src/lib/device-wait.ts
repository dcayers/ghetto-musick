import {
  spotifyRetryAfterMs,
  whySpotifyIsNoUse,
  type SpotifyDeviceList,
  type SpotifyDeviceProblem,
  type SpotifyOpenDevice,
} from "./spotify-api.js";

/**
 * Looks for a device to play on after a Play that found none.
 *
 * ## Which device
 *
 * Music that starts by itself has to come out of something the DJ expects it
 * from. A device that has appeared is started on only when it is the one they
 * chose, or, with none chosen, a computer that Play would go to: they are
 * sitting at one. Any other is offered, and stays an offer until they say yes.
 * The choice is asked for with every list, so one made while this waits counts.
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
 * A look that fails is followed by a gap twice as long, up to forty seconds, or
 * by as long as Spotify said to wait. When what is wrong is the connection,
 * asking again does not help, and the wait is over.
 */
export const LOOK_FOR_DEVICE_EVERY_MS = 5_000;
export const LOOK_FOR_DEVICE_MS = 3 * 60_000;
export const LONGEST_GAP_MS = 40_000;

/** How long to leave Spotify alone after a look that failed, when the gap before it was `gapMs`. */
export function gapAfterFailure(gapMs: number, error: unknown): number {
  return Math.max(Math.min(gapMs * 2, LONGEST_GAP_MS), spotifyRetryAfterMs(error) ?? 0);
}

type Devices = readonly SpotifyOpenDevice[];

export interface FoundDevice {
  readonly ref: string;
  readonly name: string;
  /** False when it was there all along, and has only now been woken up. */
  readonly isNew: boolean;
}

/** What a list of devices comes to: a device to start on, or one to offer. */
export interface NextDevice {
  readonly device: FoundDevice;
  readonly isToStart: boolean;
}

const canPlay = (device: SpotifyOpenDevice) => device.isControllable && device.ref !== null;
const isComputer = (device: SpotifyOpenDevice) => device.type?.toLowerCase() === "computer";

/**
 * What to do about the devices that are open now.
 *
 * A device that was listed when Play failed and is listed the same way now is
 * not news. Starting on it would fail as it did before, every few seconds. News
 * is one that was not there, or that was asleep and is active.
 *
 * `isGone` says that the device Play was going to has left. Then the others are
 * worth offering although they were there all along: nothing was tried on them.
 */
export function nextDevice(
  before: Devices,
  now: SpotifyDeviceList,
  chosenRef: string | null,
  isGone: boolean,
): NextDevice | null {
  const old = (device: SpotifyOpenDevice) =>
    before.find((other) => other.ref === device.ref && canPlay(other));
  const isNews = (device: SpotifyOpenDevice) => {
    const was = old(device);
    return was === undefined || (device.isActive && !was.isActive);
  };
  const found = (device: SpotifyOpenDevice, isToStart: boolean): NextDevice => ({
    device: { ref: device.ref!, name: device.name, isNew: old(device) === undefined },
    isToStart,
  });

  const usable = now.devices.filter(canPlay);
  const isDefault = (device: SpotifyOpenDevice) => device.ref === now.defaultRef;
  const target = usable.find((device) =>
    chosenRef === null ? isDefault(device) : device.ref === chosenRef,
  );
  if (target !== undefined && isNews(target) && (chosenRef !== null || isComputer(target))) {
    return found(target, true);
  }
  // The chosen one is there, as it was when Play failed. It may yet wake up.
  if (chosenRef !== null && target !== undefined) return null;

  const others = chosenRef !== null || isGone ? usable : usable.filter(isNews);
  const other = others.find(isDefault) ?? others[0];
  return other === undefined ? null : found(other, false);
}

/**
 * The devices that are no news, after another list. It only gets shorter: one
 * that has left, or gone to sleep, is news when it comes back. One that is
 * offered stays news for as long as it is there.
 */
function stillNoNews(before: Devices, now: Devices): Devices {
  return before.flatMap((old) => {
    const device = now.find((each) => each.ref === old.ref);
    if (device === undefined || !canPlay(device)) return [];
    return [{ ...old, isActive: old.isActive && device.isActive }];
  });
}

export interface DeviceWaitDeps {
  /** Milliseconds that have gone by, those the machine was asleep included. */
  readonly now: () => number;
  /** Calls back once, unless the returned function is called first. */
  readonly after: (ms: number, callback: () => void) => () => void;
  /** Asks for the list. Whoever reads it, for whatever reason, hands it to `saw`. */
  readonly look: () => Promise<unknown>;
  /** The device the DJ has chosen, as of now. */
  readonly chosenRef: () => string | null;
  /** To start on. The wait is over. */
  readonly onFound: (device: FoundDevice) => void;
  /** To ask the DJ about, or null when there is none (any more). The wait goes on. */
  readonly onOffer: (device: FoundDevice | null) => void;
  readonly onRanOut: () => void;
  /** Asking again is no use, and this is why. The wait is over. */
  readonly onNoUse: (why: string) => void;
}

/** The Play that failed, as far as looking for a device goes. */
export interface NoDevice {
  /**
   * What Spotify listed when it failed, or null when it would not say. Then
   * the first list that is read is what there was.
   */
  readonly devices: Devices | null;
  readonly problem: SpotifyDeviceProblem;
}

interface Wait {
  readonly until: number;
  readonly isGone: boolean;
  /** The devices that are no news. Null until it is known what there was. */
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
  start({ devices, problem }: NoDevice, until: number | null = null): void {
    this.stop();
    const wait: Wait = {
      until: until ?? this.deps.now() + LOOK_FOR_DEVICE_MS,
      isGone: problem === "device-gone",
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
    // A list can be there before the timer is, when the machine has slept.
    if (this.deps.now() >= wait.until) {
      this.runOut();
      return;
    }
    wait.before = stillNoNews(wait.before ?? list.devices, list.devices);
    const next = nextDevice(wait.before, list, this.deps.chosenRef(), wait.isGone);
    if (next?.isToStart === true) {
      this.stop();
      this.deps.onFound(next.device);
    } else {
      this.deps.onOffer(next?.device ?? null);
    }
  }

  private runOut(): void {
    this.stop();
    this.deps.onRanOut();
  }

  private next(wait: Wait): void {
    const left = wait.until - this.deps.now();
    wait.cancel = this.deps.after(Math.max(0, Math.min(wait.gapMs, left)), () => {
      if (this.deps.now() >= wait.until) {
        this.runOut();
        return;
      }
      this.deps.look().then(
        () => {
          if (this.wait !== wait) return;
          wait.gapMs = LOOK_FOR_DEVICE_EVERY_MS;
          this.next(wait);
        },
        (error: unknown) => {
          if (this.wait !== wait) return;
          const why = whySpotifyIsNoUse(error);
          if (why !== null) {
            this.stop();
            this.deps.onNoUse(why);
            return;
          }
          wait.gapMs = gapAfterFailure(wait.gapMs, error);
          this.next(wait);
        },
      );
    });
  }
}
