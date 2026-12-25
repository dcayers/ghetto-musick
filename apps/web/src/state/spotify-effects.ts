/**
 * Whether effects are heard on the songs that Spotify plays in this tab — ADR-0014,
 * amendment on effects.
 *
 * Off until the DJ turns it on, and off again when the page is loaded again: the
 * browser asks them every time. Without it everything is as it was, and the effects on
 * a song for Spotify are a plan.
 */

import { create } from "zustand";

import { canHearTab, openEffectsWindow, type EffectsWindow } from "../lib/effects-window.js";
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

/** To be called while a press is being handled. Brings the window to the front when it is open. */
export function turnOnSpotifyEffects(): void {
  if (helper !== null) {
    helper.focus();
    return;
  }
  const { announce, announceFailure } = useWorkspace.getState();
  helper = openEffectsWindow({
    onSound: (sound) => {
      spotifyEffects.attach(sound);
      useSpotifyEffects.setState({ status: "on" });
      announce("Effects are heard on Spotify songs now. Keep the small window open.");
    },
    onClosed: () => {
      const wasOn = useSpotifyEffects.getState().status === "on";
      helper = null;
      spotifyEffects.detach();
      useSpotifyEffects.setState({ status: "off" });
      if (wasOn) announce("Effects on Spotify songs are off.");
    },
  });
  if (helper === null) announceFailure(BLOCKED);
  else useSpotifyEffects.setState({ status: "asking" });
}

export function turnOffSpotifyEffects(): void {
  helper?.close();
}

/** Spotify plays in this tab, or will, and its sound goes through the effects. */
export function areSpotifyEffectsHeard(): boolean {
  return useSpotifyEffects.getState().status === "on" && isThisTab(playsOn(useSpotifyDevices.getState()));
}

export { canHearTab };
