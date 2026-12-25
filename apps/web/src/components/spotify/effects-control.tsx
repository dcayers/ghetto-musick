import { AudioWaveform } from "lucide-react";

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

/**
 * Turns on that effects are heard on the songs Spotify plays. Only where they can be:
 * in this tab, and in a browser that shares a tab's sound. While it is on it stays, also
 * in a set without such songs, because the window and the way the tab is heard stay too.
 */
export function SpotifyEffectsControl({ isNeeded }: { isNeeded: boolean }) {
  const status = useSpotifyEffects((state) => state.status);
  const isInTab = useSpotifyDevices((state) => isThisTab(playsOn(state)));
  if (status === "off" && !(isNeeded && isInTab && canHearTab())) return null;
  return (
    <IconButton
      icon={AudioWaveform}
      label={LABEL[status]}
      isActive={status === "on"}
      onPress={status === "on" ? turnOffSpotifyEffects : turnOnSpotifyEffects}
    />
  );
}
