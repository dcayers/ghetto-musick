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
 * With Spotify's own player open in this tab (`spotify-tab.ts`) that rule is
 * simpler: Play plays here, until the DJ says otherwise. Whatever else is open
 * stays in the choice.
 *
 * That is for a press of Play, and the press settles it for the songs after it:
 * a set that goes on by itself goes to the device it was shown to go to, and
 * not to one that has turned up since (`playedOn`).
 *
 * A list that leaves a device out does not say that it has gone. Spotify leaves
 * some models out, and may be playing on one. So the screen goes on naming it,
 * and the set goes on going there, until Spotify refuses to play on it
 * (`goneRef`). Only a device that nobody chose is given up when it leaves the
 * list, once the set is not playing: a web player that was loaded again is
 * another one.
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
  /** The device that is taken to be closed, until Spotify names it again. */
  readonly goneRef: string | null;
  /** The device that Spotify last said is the active one, in a list or in a look at the player. */
  readonly activeRef: string | null;
  /** This tab, while Spotify's player in it is open and can be played on. */
  readonly tab: ChosenDevice | null;
  /** Why it is not, when it was tried. In a sentence for the DJ. */
  readonly tabTrouble: string | null;
  /** True when it could be, had the account been asked for it. Connecting again asks. */
  readonly mayAskForTab: boolean;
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
  goneRef: null,
  activeRef: null,
};

export const useSpotifyDevices = create<SpotifyDevicesState>(() => ({
  ...NOTHING_KNOWN,
  tab: null,
  tabTrouble: null,
  mayAskForTab: false,
  accountName: null,
  trouble: null,
}));

/** The devices Play can be pointed at. */
export function usableDevices(
  list: { readonly devices: readonly SpotifyOpenDevice[] } | null,
): readonly SpotifyOpenDevice[] {
  return (list?.devices ?? []).filter((device) => device.isControllable && device.ref !== null);
}

/** The server's word for a FlowGraph tab, this one or another. */
export const TAB = "Tab";

/**
 * These devices, without a way to play on the other tabs that FlowGraph is open in,
 * or was. A song that is pressed for in this one is not to be heard from another.
 */
export function notOtherTabs(
  devices: readonly SpotifyOpenDevice[],
  { tab }: Pick<SpotifyDevicesState, "tab"> = useSpotifyDevices.getState(),
): SpotifyOpenDevice[] {
  return devices.map((device) =>
    device.type === TAB && device.ref !== tab?.ref ? { ...device, isControllable: false } : device,
  );
}

/** What there is to choose from: the list, and this tab if Spotify has left it out. */
export function openDevices({
  list,
  tab,
}: Pick<SpotifyDevicesState, "list" | "tab">): readonly SpotifyOpenDevice[] {
  const devices = notOtherTabs(list?.devices ?? [], { tab });
  if (tab === null || devices.some((device) => device.ref === tab.ref)) return devices;
  return [{ ...tab, type: TAB, isActive: false, isControllable: true }, ...devices];
}

/** What says where Play goes. */
type Known = Pick<SpotifyDevicesState, "list" | "chosen" | "playedOn" | "goneRef" | "tab">;

/** Where the next Play goes. Null when that is nowhere, or not known. */
export function playsOn(state: Known): ChosenDevice | null {
  const { list, chosen, playedOn, tab } = state;
  const wanted = chosen ?? playedOn;
  if (wanted !== null) {
    const problem = problemWith(state, wanted);
    if (problem === null || problem === "unlisted") return wanted;
  }
  if (chosen !== null) return null;
  if (tab !== null && problemWith(state, tab) === null) return tab;
  const device = usableDevices(list).find((each) => each.ref === list?.defaultRef);
  return device === undefined ? null : { ref: device.ref!, name: device.name };
}

/** What is the matter with this device. One that is only `unlisted` is played on all the same. */
function problemWith(
  { list, goneRef, tab }: Known,
  { ref }: ChosenDevice,
): "gone" | "restricted" | "unlisted" | null {
  if (ref === goneRef) return "gone";
  // Its own player says that it is there, and says so when it is not.
  if (ref === tab?.ref) return null;
  if (tabRefs.has(ref)) return "gone";
  const device = list?.devices.find((each) => each.ref === ref);
  if (device !== undefined) return device.isControllable ? null : "restricted";
  return list === null ? null : "unlisted";
}

export function isListed(list: SpotifyDeviceList, ref: string): boolean {
  return list.devices.some((device) => device.ref === ref);
}

/**
 * The device to name in a Play: the one on screen. Null leaves it to the
 * server, when nothing is known here. A chosen device is named whether or not
 * it was there at the last look, and the server says so when it is not.
 */
export function refToPlayOn(state: Known): string | null {
  return state.chosen?.ref ?? playsOn(state)?.ref ?? null;
}

/** Where the next Play goes, in words. */
export function whereSpotifyPlays(state: Known & Pick<SpotifyDevicesState, "isReading">): string {
  const device = playsOn(state);
  if (device !== null) return `Spotify: ${device.name}`;
  if (state.chosen !== null) {
    const { name } = state.chosen;
    return problemWith(state, state.chosen) === "gone"
      ? `Spotify is not open on ${name}`
      : `Spotify: ${name} cannot be used`;
  }
  if (state.list === null) {
    return state.isReading ? "Spotify: looking for a device" : "Spotify: device not known";
  }
  if (state.list.devices.every((each) => each.type === TAB)) return "Spotify is not open";
  return usableDevices({ devices: openDevices(state) }).length === 0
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
 * When the chosen device is not listed any more, or takes no commands, the DJ is
 * told, and whether Play still goes there. Once, and not when a message about a
 * Play that failed is up, or whoever calls this has one to give (`isSaid` false).
 * Those say it already.
 */
export function learnSpotifyDevices(list: SpotifyDeviceList, isSaid = true): void {
  const before = useSpotifyDevices.getState();
  const active = list.devices.find((device) => device.isActive);
  const now = {
    ...before,
    list,
    failure: null,
    goneRef: before.goneRef !== null && isListed(list, before.goneRef) ? null : before.goneRef,
    activeRef: active?.ref ?? before.activeRef,
  };
  useSpotifyDevices.setState(now);
  if (isPressedBlind) goWithShownDevice(false);

  const { chosen, trouble } = now;
  const problem = chosen && problemWith(now, chosen);
  const isNews = chosen !== null && problem !== null && problem !== problemWith(before, chosen);
  if (isNews && isSaid && trouble === null) {
    useWorkspace
      .getState()
      .announce(
        problem === "restricted"
          ? `Spotify does not let other apps control ${chosen.name} any more. Choose another device.`
          : `Spotify does not list ${chosen.name} right now. The set still goes there. ` +
              "If Spotify is closed on it, open it again or choose another device.",
      );
  }
  for (const listener of listeners) listener(list);
}

/** When the DJ made the choice there is, on the clock of `elapsedMs`. */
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
  isPressedBlind = false;
  const { playedOn, chosen, goneRef } = useSpotifyDevices.getState();
  const isOverruled =
    chosen !== null && chosen.ref !== ref && movedSince !== null && chosenAt <= movedSince;
  // Said again every few seconds while a song plays, and mostly nothing new.
  if (playedOn?.ref === ref && goneRef !== ref && !isOverruled && movedSince === null) return;
  const isMovedTo = movedSince !== null || wasMovedTo(ref);
  useSpotifyDevices.setState({
    playedOn: { ref, name, isMovedTo },
    chosen: isOverruled ? { ref, name } : chosen,
    goneRef: goneUnless(ref),
  });
}

/** Spotify would not play on it or has stopped there, or it is given up (`playback.ts`). */
export function heardItHasGone(ref: string | null): void {
  if (ref !== null && ref !== useSpotifyDevices.getState().goneRef) {
    useSpotifyDevices.setState({ goneRef: ref });
  }
}

/** What is taken to be closed when this device is known to be open. */
function goneUnless(ref: string): string | null {
  const { goneRef } = useSpotifyDevices.getState();
  return goneRef === ref ? null : goneRef;
}

/** Spotify's player has named this device, whatever was on there. */
export function heardOfActive(ref: string): void {
  useSpotifyDevices.setState({ activeRef: ref });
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
    playedOn: { ref, name, isMovedTo: wasMovedTo(ref) },
    goneRef: goneUnless(ref),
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

/** What this tab has been called. It is another device each time its player opens. */
const tabRefs = new Set<string>();
/** It is this tab, or was when that was last opened. */
export function isThisTab(device: { readonly ref: string | null } | null): boolean {
  return device?.ref != null && tabRefs.has(device.ref);
}

/** FlowGraph is open in another tab, and this is Spotify's player in that. */
export function isAnotherTab({ ref, type }: Pick<SpotifyOpenDevice, "ref" | "type">): boolean {
  return type === TAB && ref !== null && !tabRefs.has(ref);
}

/** The DJ sent the set to this tab: they chose it here, or moved the song to it in Spotify. */
export function wasSentHere(): boolean {
  const { chosen, playedOn } = useSpotifyDevices.getState();
  return chosen === null ? playedOn?.isMovedTo === true && isThisTab(playedOn) : isThisTab(chosen);
}

/** It is this tab, and that will not play again until the page is loaded again. */
export function isGivenUp(device: { readonly ref: string | null } | null): boolean {
  return useSpotifyDevices.getState().tabTrouble !== null && isThisTab(device);
}

/**
 * Where a song goes that was going to this device, or to none that is known: to
 * this tab when it can play, by what it is called now. When it was going to this
 * tab and that is given up, to none in particular, unless the DJ had sent it here.
 */
export function goesTo(known: ChosenDevice | null): ChosenDevice | null {
  const { tab } = useSpotifyDevices.getState();
  if (known !== null && !isThisTab(known)) return known;
  return tab ?? (isGivenUp(known) && !wasSentHere() ? null : known);
}

/**
 * Spotify's player in this tab is open, and this is what a Play calls it. What
 * was said of the tab before goes for it as it is now.
 */
export function tabOpened(tab: ChosenDevice): void {
  const { chosen, playedOn } = useSpotifyDevices.getState();
  useSpotifyDevices.setState({
    tab,
    tabTrouble: null,
    chosen: isThisTab(chosen) ? { ...chosen, ...tab } : chosen,
    playedOn: isThisTab(playedOn) ? { ...playedOn, ...tab } : playedOn,
    goneRef: goneUnless(tab.ref),
  });
  tabRefs.add(tab.ref);
}

/**
 * It is not, for now or, with a reason, for good. Then a set that went to it
 * because nothing else was said may go elsewhere. A word of the DJ's stays, as it
 * does for every device that is closed: music is not to come out of another one
 * because of that.
 */
export function tabClosed(tabTrouble: string | null = null): void {
  const { playedOn } = useSpotifyDevices.getState();
  const isOver = tabTrouble !== null && isThisTab(playedOn) && !wasSentHere();
  useSpotifyDevices.setState({ tab: null, tabTrouble, playedOn: isOver ? null : playedOn });
}

export function setMayAskForTab(mayAskForTab: boolean): void {
  useSpotifyDevices.setState({ mayAskForTab });
}

/** Forgets the devices of an account that is not the one connected any more. */
export function forgetSpotifyDevices(): void {
  isPressedBlind = false;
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
  lastAskedAt = elapsedMs();
  useSpotifyDevices.setState({ isReading: true });
  const mine: Promise<void> = listInTime(isFresh)
    .then(
      (list) => {
        if (reading !== mine) return;
        backOff = null;
        learnSpotifyDevices(list);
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

/** Has Play use this device from now on, until another is chosen. For one in `openDevices`. */
export function chooseSpotifyDevice(ref: string): void {
  const { list, tab, chosen } = useSpotifyDevices.getState();
  const device = usableDevices({ devices: openDevices({ list, tab }) }).find(
    (each) => each.ref === ref,
  );
  if (device === undefined || ref === chosen?.ref) return;
  chooseOfferedDevice({ ref, name: device.name });
  if (list === null) return;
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
  useSpotifyDevices.setState({ chosen: { ref, name }, goneRef: goneUnless(ref) });
  useWorkspace.getState().announce(`Spotify will play on ${name}.`);
}
