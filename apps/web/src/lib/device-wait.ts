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
 * from. So a device that has appeared is started on when it is the one they
 * chose, or, with none chosen, the one the set was on or was shown to go to.
 * When there was none of those either, it is the only computer that is open:
 * they are sitting at it. Any other is offered, another computer too, and stays
 * an offer until they say yes. The choice is asked for with every list, so one
 * made while this waits counts.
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
  /** Somebody is using it, or was until a moment ago. */
  readonly isActive: boolean;
  /** False when it was there all along, and has only now been woken up. */
  readonly isNew: boolean;
}

/** What a list of devices comes to: a device to start on, or one to offer. */
export interface NextDevice {
  readonly device: FoundDevice;
  readonly isToStart: boolean;
}

/** The device the song is waiting for. */
export interface WantedDevice {
  readonly ref: string;
  /** The DJ chose it. Otherwise the set was on it, or was shown to go there. */
  readonly isChosen: boolean;
}

const canPlay = (device: SpotifyOpenDevice) => device.isControllable && device.ref !== null;
const isComputer = (device: SpotifyOpenDevice) => device.type?.toLowerCase() === "computer";

/**
 * The computer to start on when no device was chosen or known: the only one that
 * is open, and only while no other device is the active one. The server has the
 * same rule for a set that comes to its first song on Spotify.
 */
function onlyComputer(devices: Devices): SpotifyOpenDevice | undefined {
  const [computer, another] = devices.filter(canPlay).filter(isComputer);
  if (computer === undefined || another !== undefined) return undefined;
  return devices.some((device) => device.isActive && device.ref !== computer.ref)
    ? undefined
    : computer;
}

/**
 * Whether the song can start without a word from the DJ, once something changes
 * about the devices that are open. The screen promises it only then. With two
 * computers open, or somebody on another device, it is for the DJ to say, and
 * one that takes no commands does not get ready by waiting for it. Nor is the
 * song started on a computer that the DJ is being asked about (`offeredRef`).
 */
export function mayStartByItself(
  wantedRef: string | null,
  now: Devices,
  offeredRef: string | null = null,
): boolean {
  if (wantedRef !== null) {
    const wanted = now.find((device) => device.ref === wantedRef);
    return wanted === undefined || canPlay(wanted);
  }
  const isSomebodyElsewhere = now.some((device) => device.isActive && !isComputer(device));
  const [computer, another] = now.filter(canPlay).filter(isComputer);
  return (
    !isSomebodyElsewhere &&
    another === undefined &&
    (computer === undefined || computer.ref !== offeredRef)
  );
}

/** What is known when a list of devices arrives. */
export interface Before {
  /** The devices that were there. */
  readonly devices: Devices;
  /** The one that the Play that failed was sent to. Null when it named none. */
  readonly triedRef: string | null;
  /** That Play was sent to none of those: the one it was for had gone, or there was none. */
  readonly isNoneTried: boolean;
  readonly wanted: WantedDevice | null;
  readonly offeredRef: string | null;
}

/**
 * What to do about the devices that are open now.
 *
 * A device that Play failed on and that is listed the same way now is not news.
 * Starting on it would fail as it did before, every few seconds. News is one
 * that was not there, or that was asleep and is active.
 *
 * What is offered stays the same for as long as it is there: the question must
 * not change under the DJ's finger.
 */
export function nextDevice(
  { devices: before, triedRef, isNoneTried, wanted, offeredRef }: Before,
  now: Devices,
): NextDevice | null {
  const old = (device: SpotifyOpenDevice) =>
    before.find((other) => other.ref === device.ref && canPlay(other));
  const isNews = (device: SpotifyOpenDevice) => {
    const was = old(device);
    return was === undefined || (device.isActive && !was.isActive);
  };
  // Play may have named none and the server picked one. Then a second try is
  // the only way to know, and that one names it.
  const isUntried = ({ ref }: SpotifyOpenDevice) => ref !== triedRef;
  const found = (device: SpotifyOpenDevice, isToStart: boolean): NextDevice => ({
    device: {
      ref: device.ref!,
      name: device.name,
      isActive: device.isActive,
      isNew: old(device) === undefined,
    },
    isToStart,
  });

  const usable = now.filter(canPlay);
  const target =
    wanted === null ? onlyComputer(now) : usable.find((device) => device.ref === wanted.ref);
  const isChosen = wanted?.isChosen === true;
  // One that the song was going to and that nothing was tried on gets its try too.
  const isDue = isChosen || (wanted !== null && isNoneTried);
  if (target !== undefined && (isNews(target) || (isDue && isUntried(target)))) {
    return found(target, true);
  }
  // The chosen one is there, as it was when Play failed. It may yet wake up.
  if (isChosen && target !== undefined) return null;

  const isWantedGone = wanted !== null && target === undefined;
  const others = usable.filter(
    (device) => isWantedGone || isNews(device) || (isNoneTried && isUntried(device)),
  );
  const other =
    others.find((device) => device.ref === offeredRef) ??
    others.find((device) => device.isActive) ??
    others.find(isComputer) ??
    others[0];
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
  /** The device the song is waiting for, as of now. Null when any may do. */
  readonly wanted: () => WantedDevice | null;
  /** The last start on this device failed a moment ago, and it is not time for another. */
  readonly isTooSoon: (ref: string) => boolean;
  /** To start on. The wait is over, unless it is told to go on (`resume`). */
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
   * the first list that is read is what there was, if that Play named a device.
   */
  readonly devices: Devices | null;
  readonly problem: SpotifyDeviceProblem;
  /** The device it named. */
  readonly triedRef: string | null;
}

interface Wait {
  readonly until: number;
  readonly triedRef: string | null;
  readonly isNoneTried: boolean;
  offeredRef: string | null;
  /** The devices that are no news. Null until it is known what there was. */
  before: Devices | null;
  gapMs: number;
  cancel: () => void;
}

export class DeviceWait {
  private wait: Wait | null = null;
  /** The wait that ended in a device, and the last list there is. */
  private ended: { readonly wait: Wait; list: SpotifyDeviceList } | null = null;

  constructor(private readonly deps: DeviceWaitDeps) {}

  /** When this wait is over, on the clock of `now`. Null while there is none. */
  get until(): number | null {
    return this.wait?.until ?? null;
  }

  /** Until then, or for the whole of `LOOK_FOR_DEVICE_MS`. */
  start({ devices, problem, triedRef }: NoDevice, until: number | null = null): void {
    this.stop();
    const wait: Wait = {
      until: until ?? this.deps.now() + LOOK_FOR_DEVICE_MS,
      triedRef,
      isNoneTried: problem === "device-gone" || problem === "device-not-chosen",
      offeredRef: null,
      // Where Spotify says that a device has gone, it is news when it is there,
      // also when the list of that moment had not noticed.
      before:
        problem === "device-gone"
          ? (devices ?? []).filter((device) => device.ref !== triedRef)
          : (devices ?? (triedRef === null ? [] : null)),
      gapMs: LOOK_FOR_DEVICE_EVERY_MS,
      cancel: () => undefined,
    };
    this.wait = wait;
    this.next(wait);
    // What is open came with the refusal, so the DJ is asked in the same breath.
    const next = devices === null || !wait.isNoneTried ? null : this.nextNow(wait, devices);
    if (next?.isToStart === false) this.offer(wait, next.device);
  }

  stop(): void {
    this.wait?.cancel();
    this.wait = null;
    this.ended = null;
  }

  /** Goes on after all: the device that was found is not the one that is wanted now. */
  resume(): void {
    const { ended } = this;
    if (ended === null) return;
    this.ended = null;
    this.wait = ended.wait;
    this.next(ended.wait);
    this.saw(ended.list);
  }

  /** A list that was read, by this or by anything else. */
  saw(list: SpotifyDeviceList): void {
    const { wait } = this;
    if (wait === null) {
      if (this.ended !== null) this.ended.list = list;
      return;
    }
    // A list can be there before the timer is, when the machine has slept.
    if (this.deps.now() >= wait.until) {
      this.runOut();
      return;
    }
    wait.before = stillNoNews(wait.before ?? list.devices, list.devices);
    const next = this.nextNow(wait, list.devices);
    if (next?.isToStart === true) {
      this.stop();
      this.ended = { wait, list };
      this.deps.onFound(next.device);
    } else {
      this.offer(wait, next?.device ?? null);
    }
  }

  /**
   * As `nextIn`. While it is too soon for the device to start on, the DJ is
   * asked about the next best, unless it is the one they chose. It stays news
   * for as long as it is there, so a later list starts on it.
   */
  private nextNow(wait: Wait, now: Devices): NextDevice | null {
    const next = this.nextIn(wait, now);
    if (next?.isToStart !== true || !this.deps.isTooSoon(next.device.ref)) return next;
    if (this.deps.wanted()?.isChosen === true) return null;
    const others = now.filter((device) => device.ref !== next.device.ref);
    const other = this.nextIn(wait, others);
    return other && { ...other, isToStart: false };
  }

  private nextIn(wait: Wait, now: Devices): NextDevice | null {
    return nextDevice({ ...wait, devices: wait.before ?? [], wanted: this.deps.wanted() }, now);
  }

  private offer(wait: Wait, device: FoundDevice | null): void {
    wait.offeredRef = device?.ref ?? null;
    this.deps.onOffer(device);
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
