/**
 * Where the account has Spotify open, and which of those devices Play uses.
 *
 * What is open is read when it is about to matter and never on a timer: when
 * the workspace opens with Spotify songs in its set, when the window gets the
 * focus again, when the DJ opens the choice of devices, and while a Play that
 * found no device is waiting for one (`lib/device-wait.ts`). A set
 * that is played from files alone asks nothing.
 *
 * Which device a Play goes to when none was chosen is the server's rule, and it
 * says which one that is (`defaultRef`). It is not worked out again here.
 */

import { create } from "zustand";

import { ApiError } from "../lib/api.js";
import {
  listSpotifyDevices,
  type SpotifyDeviceList,
  type SpotifyOpenDevice,
} from "../lib/spotify-api.js";
import type { SpotifyTrouble } from "../lib/spotify-recovery.js";
import { useWorkspace } from "./workspace.js";

export interface SpotifyDevicesState {
  /** What Spotify last said is open. Null until it has said something. */
  readonly list: SpotifyDeviceList | null;
  readonly isReading: boolean;
  /** Why the last look came to nothing. Null when it did not. `list` is then an older answer. */
  readonly failure: string | null;
  /** The device the DJ chose. Null for the one the server would take. */
  readonly chosenRef: string | null;
  /** The account's own name for itself, when Spotify gave one. */
  readonly accountName: string | null;
  /** A Play that found no device, for as long as its message is up. */
  readonly trouble: SpotifyTrouble | null;
}

const NOTHING_KNOWN = { list: null, isReading: false, failure: null, chosenRef: null };

export const useSpotifyDevices = create<SpotifyDevicesState>(() => ({
  ...NOTHING_KNOWN,
  accountName: null,
  trouble: null,
}));

/** The devices Play can be pointed at. */
export function usableDevices(
  list: { readonly devices: readonly SpotifyOpenDevice[] } | null,
): readonly SpotifyOpenDevice[] {
  return (list?.devices ?? []).filter((device) => device.isControllable && device.ref !== null);
}

/** Where the next Play goes. Null when that is nowhere, or not known. */
export function playsOn({
  list,
  chosenRef,
}: Pick<SpotifyDevicesState, "list" | "chosenRef">): SpotifyOpenDevice | null {
  const ref = chosenRef ?? list?.defaultRef ?? null;
  return usableDevices(list).find((device) => device.ref === ref) ?? null;
}

/** The same, in words. */
export function whereSpotifyPlays(
  state: Pick<SpotifyDevicesState, "list" | "chosenRef" | "isReading">,
): string {
  const device = playsOn(state);
  if (device !== null) return `Spotify: ${device.name}`;
  if (state.list === null) {
    return state.isReading ? "Spotify: looking for a device" : "Spotify: device not known";
  }
  return state.list.devices.length === 0
    ? "Spotify is not open"
    : "Spotify: no usable device";
}

type Listener = (list: SpotifyDeviceList) => void;
const listeners = new Set<Listener>();

/** Told of every list that is read, whatever it was read for. */
export function onSpotifyDevices(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Takes in what is open now. A choice holds until its device is gone, and then
 * Play is back to the server's rule, which the DJ is told: the music would
 * otherwise come out of something else without a word. Not told by whoever has
 * a failure to report that says it already (`isSaid` false).
 */
export function learnSpotifyDevices(list: SpotifyDeviceList, isSaid = true): void {
  const before = useSpotifyDevices.getState();
  const isGone =
    before.chosenRef !== null &&
    !usableDevices(list).some((device) => device.ref === before.chosenRef);
  const chosen = isGone ? playsOn(before) : null;
  const chosenRef = isGone ? null : before.chosenRef;
  useSpotifyDevices.setState({ list, chosenRef, failure: null });
  if (chosen !== null && isSaid) {
    const next = playsOn({ list, chosenRef });
    useWorkspace
      .getState()
      .announce(
        next === null
          ? `Spotify is no longer open on ${chosen.name}.`
          : `Spotify is no longer open on ${chosen.name}. It will play on ${next.name}.`,
      );
  }
  for (const listener of listeners) listener(list);
}

/** Forgets the devices of an account that is not the one connected any more. */
export function forgetSpotifyDevices(): void {
  reading = null;
  useSpotifyDevices.setState(NOTHING_KNOWN);
}

export function setSpotifyAccountName(accountName: string | null): void {
  useSpotifyDevices.setState({ accountName });
}

/** The look that is on its way. However many ask at once, Spotify is asked once. */
let reading: Promise<void> | null = null;

/** Asks what is open. Rejects when there was no answer, which is kept as `failure`. */
export function readSpotifyDevices(): Promise<void> {
  if (reading !== null) return reading;
  useSpotifyDevices.setState({ isReading: true });
  const mine: Promise<void> = listSpotifyDevices()
    .then(
      (list) => {
        if (reading === mine) learnSpotifyDevices(list);
      },
      (error: unknown) => {
        if (reading === mine) {
          useSpotifyDevices.setState({
            failure:
              error instanceof ApiError
                ? error.message
                : "FlowGraph's server could not be reached, so Spotify was not asked.",
          });
        }
        throw error;
      },
    )
    .finally(() => {
      if (reading !== mine) return;
      reading = null;
      useSpotifyDevices.setState({ isReading: false });
    });
  reading = mine;
  return mine;
}

/** As `readSpotifyDevices`, for whoever has nothing to do with a failure. */
export function refreshSpotifyDevices(): void {
  readSpotifyDevices().catch(() => undefined);
}

/** Has Play use this device from now on, until it is gone. */
export function chooseSpotifyDevice(ref: string): void {
  const { list, chosenRef } = useSpotifyDevices.getState();
  const device = usableDevices(list).find((each) => each.ref === ref);
  if (device === undefined || ref === chosenRef) return;
  useSpotifyDevices.setState({ chosenRef: ref });
  useWorkspace.getState().announce(`Spotify will play on ${device.name}.`);
}
