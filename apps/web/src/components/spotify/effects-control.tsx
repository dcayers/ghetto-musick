import { AudioWaveform } from "lucide-react";

import { usePlayback } from "../../state/playback.js";
import { isThisTab, playsOn, useSpotifyDevices } from "../../state/spotify-devices.js";
import {
  canHearTab,
  turnOffSpotifyEffects,
  turnOnSpotifyEffects,
  useSpotifyEffects,
} from "../../state/spotify-effects.js";
import { IconButton } from "../ui.js";

const LABEL = {
  off: "Hear effects on Spotify songs",
  asking: "Share the FlowGraph tab in the small window, to hear effects on Spotify songs",
  on: "Turn effects on Spotify songs off",
} as const;

/** Whether they can be heard here: Spotify plays in this tab, and the browser shares its sound. */
const useCanHearEffects = (): boolean =>
  useSpotifyDevices((state) => isThisTab(playsOn(state))) && canHearTab();

/**
 * Turns on that effects are heard on the songs Spotify plays. Only where they can be.
 * While it is on it stays, also in a set without such songs, because the window and the
 * way the tab is heard stay too.
 */
export function SpotifyEffectsControl({ isNeeded }: { isNeeded: boolean }) {
  const status = useSpotifyEffects((state) => state.status);
  const canHear = useCanHearEffects();
  if (status === "off" && !(isNeeded && canHear)) return null;
  return (
    <IconButton
      icon={AudioWaveform}
      label={LABEL[status]}
      isActive={status === "on"}
      onPress={status === "on" ? turnOffSpotifyEffects : turnOnSpotifyEffects}
    />
  );
}

/**
 * The same, where an effect says that it is planned only: with the reason comes the way
 * to change it. Nothing for a song that is silent for another one.
 */
export function SpotifyEffectsOffer({ setItemId }: { setItemId: string }) {
  const isOff = useSpotifyEffects((state) => state.status !== "on");
  const canHear = useCanHearEffects();
  const isOnSpotify = usePlayback((state) =>
    state.plan.entries.some((entry) => entry.setItemId === setItemId && entry.medium === "spotify"),
  );
  if (!(isOff && canHear && isOnSpotify)) return null;
  return (
    <button
      type="button"
      onClick={turnOnSpotifyEffects}
      className="text-accent-text hover:bg-accent-muted rounded-control -my-0.5 px-1 py-0.5 font-medium"
    >
      Turn them on
    </button>
  );
}
