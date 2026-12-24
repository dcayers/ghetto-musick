/**
 * Where the account has Spotify open, and which of those devices Play uses.
 *
 * What is open is read when it is about to matter and never on a timer: when
 * the workspace opens with Spotify songs in its set, when the window gets the
 * focus again, when the DJ opens the choice of devices, while a Play that found
 * no device is waiting for one (`lib/device-wait.ts`), and when a song turns out
 * to be playing on another device than the one on screen. A set that is played
 * from files alone asks nothing.
 *
 * Which device a Play goes to is the DJ's newest word: the one they chose here,
 * or the one they have moved the song to in Spotify since. Without either it is
 * the server's rule, and the server says which one that is (`defaultRef`). It is
 * not worked out again here. What is on screen is then named in the Play, so
 * that the song comes out of that device or the DJ is told why not.
 *
 * That is for a press of Play, and the press settles it for the songs after it:
 * a set that goes on by itself goes to the device it was shown to go to, and
 * not to one that has turned up since (`playedOn`).
 */

import { create } from "zustand";

import { ApiError } from "../lib/api.js";
import { gapAfterFailure, LOOK_FOR_DEVICE_EVERY_MS } from "../lib/device-wait.js";
import { elapsedMs } from "../lib/elapsed.js";
import {
  listSpotifyDevices,
  type SpotifyDeviceList,
  type SpotifyOpenDevice,
} from "../lib/spotify-api.js";
import type { SpotifyTrouble } from "../lib/spotify-recovery.js";
import { useWorkspace } from "./workspace.js";

/** The device the DJ said to play on. */
export interface ChosenDevice {
  readonly ref: string;
  /** Kept with it: it has to be named when it is not in the list any more. */
  readonly name: string;
}

/** The device the set is on, in Spotify's own words. */
export interface PlayedOn extends ChosenDevice {
  /**
   * False when a list that was read later does not have it, or not for us. The
   * set still goes there: Spotify leaves some models out of its list, and says
   * so when it is asked to play on one that has gone.
   */
  readonly isOpen: boolean;
  /** The DJ moved the song here in Spotify. A set that goes on does not leave it for another. */
  readonly isMovedTo?: boolean | undefined;
}

export interface SpotifyDevicesState {
  /** What Spotify last said is open. Null until it has said something. */
  readonly list: SpotifyDeviceList | null;
  readonly isReading: boolean;
  /** Why the last look came to nothing. Null when it did not. `list` is then an older answer. */
  readonly failure: string | null;
  /**
   * The device the DJ chose, until they choose another. Also while Spotify is
   * not open on it: music is not to come out of another one because of that.
   * Null for the one the server would take.
   */
  readonly chosen: ChosenDevice | null;
  /**
   * Where Spotify said that our song was, or, before there was one, where the
   * screen said that it would be when Play was pressed. It is newer than what
   * the list says is active, which was read before that song started or was moved.
   */
  readonly playedOn: PlayedOn | null;
  /** The account's own name for itself, when Spotify gave one. */
  readonly accountName: string | null;
  /** A Play that found no device, for as long as its message is up. */
  readonly trouble: SpotifyTrouble | null;
}

const NOTHING_KNOWN = {
  list: null,
  isReading: false,
  failure: null,
  chosen: null,
  playedOn: null,
};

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

/** What says where Play goes. */
type Known = Pick<SpotifyDevicesState, "list" | "chosen" | "playedOn">;

/** Where the next Play goes. Null when that is nowhere, or not known. */
export function playsOn({ list, chosen, playedOn }: Known): ChosenDevice | null {
  const open = (ref: string | null) => {
    const device = usableDevices(list).find((each) => each.ref === ref);
    return device === undefined ? null : { ref: device.ref!, name: device.name };
  };
  if (chosen !== null && chosen.ref !== playedOn?.ref) return open(chosen.ref);
  if (playedOn?.isOpen === true) return playedOn;
  return open(chosen?.ref ?? list?.defaultRef ?? null);
}

/**
 * The device to name in a Play: the one on screen. Null leaves it to the
 * server, when nothing is known here. A chosen device is named whether or not
 * it was there at the last look, and the server says so when it is not.
 */
export function refToPlayOn(state: Known): string | null {
  return state.chosen?.ref ?? playsOn(state)?.ref ?? null;
}

/** Why the chosen device cannot be played on, as far as the last list goes. */
export function chosenProblem({
  list,
  chosen,
  playedOn,
}: Known): "gone" | "restricted" | null {
  if (chosen === null || list === null) return null;
  // Our song was on it after that list was read.
  if (playedOn?.isOpen === true && playedOn.ref === chosen.ref) return null;
  const device = list.devices.find((each) => each.ref === chosen.ref);
  if (device === undefined) return "gone";
  return device.isControllable ? null : "restricted";
}

/** The same, in words. */
export function whereSpotifyPlays(state: Known & Pick<SpotifyDevicesState, "isReading">): string {
  const device = playsOn(state);
  if (device !== null) return `Spotify: ${device.name}`;
  if (state.chosen !== null) {
    const { name } = state.chosen;
    const problem = chosenProblem(state);
    if (problem === "gone") return `Spotify is not open on ${name}`;
    return problem === "restricted" ? `Spotify: ${name} cannot be used` : `Spotify: ${name}`;
  }
  if (state.list === null) {
    return state.isReading ? "Spotify: looking for a device" : "Spotify: device not known";
  }
  if (state.list.devices.length === 0) return "Spotify is not open";
  return usableDevices(state.list).length === 0
    ? "Spotify: no usable device"
    : "Spotify: no device chosen";
}

type Listener = (list: SpotifyDeviceList) => void;
const listeners = new Set<Listener>();

/** Told of every list that is read, whatever it was read for, and of it again after a choice. */
export function onSpotifyDevices(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Takes in what is open now.
 *
 * When the chosen device has left, or takes no commands any more, the DJ is
 * told: nothing will play until they do something about it. Once, and not when
 * a message about a Play that failed is up, or whoever calls this has one to
 * give (`isSaid` false). Those say it already.
 */
export function learnSpotifyDevices(
  list: SpotifyDeviceList,
  isSaid = true,
  askedAt = elapsedMs(),
): void {
  const before = useSpotifyDevices.getState();
  const { chosen, trouble } = before;
  let { playedOn } = before;
  if (playedOn !== null) {
    const isListed = usableDevices(list).some((device) => device.ref === playedOn?.ref);
    // The player has just named it, and knows better than a list that does not.
    const heardFor = HEARD_MS - (askedAt - heardAt);
    if (isListed || heardFor <= 0) playedOn = { ...playedOn, isOpen: isListed };
    else learnAgain(list, heardFor);
  }
  if (list !== before.list) listAskedAt = askedAt;
  useSpotifyDevices.setState({ list, failure: null, playedOn });
  if (isPressedBlind) goWithShownDevice(false);

  const problem = chosenProblem({ list, chosen, playedOn });
  if (chosen !== null && problem !== null && isSaid && trouble === null) {
    if (problem !== chosenProblem(before)) {
      useWorkspace
        .getState()
        .announce(
          problem === "gone"
            ? `Spotify is no longer open on ${chosen.name}. Open it there again, or choose another device.`
            : `Spotify does not let other apps control ${chosen.name} any more. Choose another device.`,
        );
    }
  }
  for (const listener of listeners) listener(list);
}

/** For how long a list does not close a device that the player has named: two of its looks. */
const HEARD_MS = 10_000;
/** When Spotify's player last named the device that our music is on, on the clock of `elapsedMs`. */
let heardAt = -Infinity;

/** When the list there is was asked for, on the same clock. */
let listAskedAt = -Infinity;

/**
 * A list that has to wait for what the player said counts once that is old, if
 * nothing newer was said. The player that names the device again has the last
 * word on it, and not a list from before that.
 */
function learnAgain(list: SpotifyDeviceList, afterMs: number): void {
  const wasHeardAt = heardAt;
  setTimeout(() => {
    if (heardAt === wasHeardAt && useSpotifyDevices.getState().list === list) {
      learnSpotifyDevices(list);
    }
  }, afterMs);
}

/** The device that was the active one by the list there is, unless that is from before `since`. */
export function activeSince(since: number): string | null {
  const { list } = useSpotifyDevices.getState();
  if (listAskedAt <= since) return null;
  return usableDevices(list).find((device) => device.isActive)?.ref ?? null;
}

/** When the DJ made the choice there is, on the same clock. */
let chosenAt = -Infinity;
/** Play was pressed while the screen still said that it was looking for a device. */
let isPressedBlind = false;

/**
 * Our song is on this device, and the next one goes there too.
 *
 * `movedSince` when it was on another before: the DJ has moved it in Spotify at
 * some time after that. It counts over a choice they made here when that is
 * older. One made since is the newest word, and stays.
 */
export function heardOnDevice(
  { ref, name }: ChosenDevice,
  movedSince: number | null = null,
): void {
  heardAt = elapsedMs();
  isPressedBlind = false;
  const { playedOn, chosen } = useSpotifyDevices.getState();
  const isOverruled =
    chosen !== null && chosen.ref !== ref && movedSince !== null && chosenAt <= movedSince;
  // Said again every few seconds while a song plays, and mostly nothing new.
  if (playedOn?.ref === ref && playedOn.isOpen && !isOverruled && movedSince === null) return;
  const isMovedTo = movedSince !== null || wasMovedTo(ref);
  useSpotifyDevices.setState({
    playedOn: { ref, name, isOpen: true, isMovedTo },
    chosen: isOverruled ? { ref, name } : chosen,
  });
}

/** Spotify has said that the device is gone, which is newer than when it last named it. */
export function heardOfNoDevice(): void {
  heardAt = -Infinity;
}

/**
 * Play was pressed with this on screen, so this is where the set goes, also when
 * its first song on Spotify is an hour away. When the answer was still on its
 * way, what it puts on screen counts as what was there.
 *
 * With no device on screen, a set that is started goes to none in particular,
 * whatever an earlier one was on. One that goes on (`isNew` false) is going where
 * it was, whether or not that is open now.
 */
export function goWithShownDevice(isNew = true): void {
  const state = useSpotifyDevices.getState();
  const shown = playsOn(state);
  isPressedBlind = shown === null && state.list === null && state.isReading;
  if (shown === null && !isNew) return;
  if (shown === null) forgetPlayedOn();
  else goWithDevice(shown);
}

/** The set goes to this device, which the DJ has been told of. */
export function goWithDevice({ ref, name }: ChosenDevice): void {
  useSpotifyDevices.setState({
    playedOn: { ref, name, isOpen: true, isMovedTo: wasMovedTo(ref) },
  });
}

/** The set is on this device, because the DJ moved it there. */
function wasMovedTo(ref: string): boolean | undefined {
  const { playedOn } = useSpotifyDevices.getState();
  return playedOn?.ref === ref ? playedOn.isMovedTo : undefined;
}

/**
 * Goes back to what the list says is active. For when nothing of ours is on:
 * what was used in Spotify since then is where the DJ is now.
 */
export function forgetPlayedOn(): void {
  useSpotifyDevices.setState({ playedOn: null });
}

/** Forgets the devices of an account that is not the one connected any more. */
export function forgetSpotifyDevices(): void {
  isPressedBlind = false;
  heardAt = -Infinity;
  reading = null;
  lastAskedAt = null;
  backOff = null;
  useSpotifyDevices.setState(NOTHING_KNOWN);
}

export function setSpotifyAccountName(accountName: string | null): void {
  useSpotifyDevices.setState({ accountName });
}

/** The look that is on its way. However many ask at once, Spotify is asked once. */
let reading: Promise<void> | null = null;
/** That one does not take an answer from a few seconds ago. */
let isReadingFresh = false;
/** When the last look began, on the clock of `elapsedMs`. */
let lastAskedAt: number | null = null;
/** After a look that failed: until when to leave Spotify alone, and for how long that is. */
let backOff: { readonly until: number; readonly gapMs: number } | null = null;

/** An answer that has not come by then does not come. The server's own time is up before that. */
const ANSWER_PATIENCE_MS = 20_000;

/** The list, or a failure when there is no answer. */
function listInTime(isFresh: boolean): Promise<SpotifyDeviceList> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("No answer")), ANSWER_PATIENCE_MS);
    listSpotifyDevices(isFresh)
      .then(resolve, reject)
      .finally(() => clearTimeout(timer));
  });
}

/**
 * Asks what is open. Rejects when there was no answer, which is kept as `failure`.
 *
 * `isFresh` is for a DJ who has just opened Spotify somewhere and wants to see
 * it. Whoever asks every few seconds is content with what another tab was told.
 */
export function readSpotifyDevices(isFresh = false): Promise<void> {
  if (reading !== null) {
    if (!isFresh || isReadingFresh) return reading;
    // What is on its way may be from before Spotify was opened.
    return reading.then(() => readSpotifyDevices(true));
  }
  isReadingFresh = isFresh;
  const askedAt = elapsedMs();
  lastAskedAt = askedAt;
  useSpotifyDevices.setState({ isReading: true });
  const mine: Promise<void> = listInTime(isFresh)
    .then(
      (list) => {
        if (reading !== mine) return;
        backOff = null;
        learnSpotifyDevices(list, true, askedAt);
      },
      (error: unknown) => {
        if (reading === mine) {
          isPressedBlind = false;
          const gapMs = gapAfterFailure(backOff?.gapMs ?? LOOK_FOR_DEVICE_EVERY_MS, error);
          backOff = { until: elapsedMs() + gapMs, gapMs };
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
export function refreshSpotifyDevices(isFresh = false): void {
  readSpotifyDevices(isFresh).catch(() => undefined);
}

/**
 * As `refreshSpotifyDevices`, for a window that has got the focus. Going back
 * and forth between two windows is no reason to ask each time, and a Spotify
 * that has turned us away is not asked again because of it.
 */
export function refreshSpotifyDevicesOnFocus(): void {
  const now = elapsedMs();
  if (lastAskedAt !== null && now - lastAskedAt < LOOK_FOR_DEVICE_EVERY_MS) return;
  if (backOff !== null && now < backOff.until) return;
  refreshSpotifyDevices(true);
}

/** Has Play use this device from now on, until another is chosen. For one in the list. */
export function chooseSpotifyDevice(ref: string): void {
  const { list, chosen } = useSpotifyDevices.getState();
  const device = usableDevices(list).find((each) => each.ref === ref);
  if (list === null || device === undefined || ref === chosen?.ref) return;
  chooseOfferedDevice({ ref, name: device.name });
  // What is open has not changed, and what it means for a Play that waits has.
  for (const listener of listeners) listener(list);
}

/**
 * The same for a device that the DJ was asked about. It need not be in the list
 * on screen: the question can come from a refused Play, when no list can be read.
 */
export function chooseOfferedDevice({ ref, name }: ChosenDevice): void {
  if (ref === useSpotifyDevices.getState().chosen?.ref) return;
  chosenAt = elapsedMs();
  useSpotifyDevices.setState({ chosen: { ref, name } });
  useWorkspace.getState().announce(`Spotify will play on ${name}.`);
}
