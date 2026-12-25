/**
 * Whether effects are heard on the songs that Spotify plays in this tab — ADR-0014,
 * amendment on effects.
 *
 * Off until the DJ turns it on, for which the browser asks them, and on until they turn
 * it off or leave FlowGraph. Loading the page again is not leaving it. Without it
 * everything is as it was, and the effects on a song for Spotify are a plan.
 */

import { create } from "zustand";

import {
  canHearTab,
  onEffectsWindowBack,
  openEffectsWindow,
  type EffectsWindow,
  type EffectsWindowDeps,
} from "../lib/effects-window.js";
import { SpotifyEffects } from "../lib/spotify-effects.js";
import { isThisTab, playsOn, useSpotifyDevices } from "./spotify-devices.js";
import { tabPlace } from "./spotify-tab.js";
import { useWorkspace } from "./workspace.js";

export interface SpotifyEffectsState {
  /** `asking` while the window is open and the DJ has still to share the tab in it. */
  readonly status: "off" | "asking" | "on";
}

export const useSpotifyEffects = create<SpotifyEffectsState>(() => ({ status: "off" }));

/** Told by the transport where the set is. */
export const spotifyEffects = new SpotifyEffects({
  now: () => performance.now(),
  place: tabPlace,
});

let helper: EffectsWindow | null = null;

const BLOCKED =
  "The browser blocked the small window that effects on Spotify songs need. Allow pop-ups for " +
  "FlowGraph, then try again.";

const heard: EffectsWindowDeps = {
  onSound: (sound) => {
    spotifyEffects.attach(sound);
    useSpotifyEffects.setState({ status: "on" });
  },
  onClosed: () => {
    const wasOn = useSpotifyEffects.getState().status === "on";
    helper = null;
    spotifyEffects.detach();
    useSpotifyEffects.setState({ status: "off" });
    if (wasOn) useWorkspace.getState().announce("Effects on Spotify songs are off.");
  },
};

/** To be called while a press is being handled. Brings the window to the front when it is open. */
export function turnOnSpotifyEffects(): void {
  if (helper !== null) {
    helper.focus();
    return;
  }
  const { announce, announceFailure } = useWorkspace.getState();
  helper = openEffectsWindow({
    ...heard,
    onSound: (sound) => {
      heard.onSound(sound);
      announce("Effects are heard on Spotify songs now. Keep the small window open.");
    },
  });
  if (helper === null) announceFailure(BLOCKED);
  else if (useSpotifyEffects.getState().status === "off") {
    useSpotifyEffects.setState({ status: "asking" });
  }
}

/** After the page was loaded again: goes on where the tab is still shared. */
export function goOnWithSpotifyEffects(): void {
  onEffectsWindowBack((take) => {
    if (helper === null) helper = take(heard);
  });
}

export function turnOffSpotifyEffects(): void {
  helper?.close();
}

/** Spotify plays in this tab, or will, and its sound goes through the effects. */
export function areSpotifyEffectsHeard(): boolean {
  return useSpotifyEffects.getState().status === "on" && isThisTab(playsOn(useSpotifyDevices.getState()));
}

export { canHearTab };
