import { useEffect, useLayoutEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";

import {
  getSpotifyConnection,
  grantsSpotifyPlayback,
  grantsSpotifyTab,
  spotifyConnectionQueryKey,
} from "../../lib/spotify-api.js";
import { hasSpotifySongs, usePlayback } from "../../state/playback.js";
import {
  forgetSpotifyDevices,
  refreshSpotifyDevices,
  refreshSpotifyDevicesOnFocus,
  setMayAskForTab,
  setSpotifyAccountName,
} from "../../state/spotify-devices.js";
import { goOnWithSpotifyEffects } from "../../state/spotify-effects.js";
import {
  closeTabPlayer,
  hearAnswerForTab,
  offerTabPlayer,
  openTabPlayer,
} from "../../state/spotify-tab.js";
import { useWorkspace } from "../../state/workspace.js";

/**
 * Keeps what the app knows about the listener's Spotify devices fresh, for as
 * long as there is something for Spotify to play.
 *
 * Read when that begins, which for a set with Spotify songs is when the
 * workspace opens, and when the window gets the focus again: going to Spotify
 * and back is what changes the answer. Never on a timer, never for a set that
 * is played from files alone, and not for a window that is only gone back and
 * forth to (`refreshSpotifyDevicesOnFocus`).
 *
 * It is also what makes this tab one of those devices, when the connection allows it.
 * Spotify's script is not loaded for one that does not.
 */
export function SpotifyDevicesHost() {
  const isLive = useWorkspace((state) => state.source === "live");
  const plan = usePlayback((state) => state.audition?.plan ?? state.plan);
  // Songs count only once the connection may play them, so this is false too
  // while there is no connection, or one that cannot.
  const isNeeded = hasSpotifySongs(plan);

  // The same query as `useSpotifyAccess`, which costs no request of its own.
  const { data } = useQuery({
    queryKey: spotifyConnectionQueryKey,
    queryFn: getSpotifyConnection,
    enabled: isLive,
    staleTime: 60_000,
    retry: false,
  });
  const account = data?.connected === true ? data.connectedAt : null;
  const accountName = data?.connected === true ? data.displayName : null;

  useEffect(() => setSpotifyAccountName(accountName), [accountName]);

  const canPlay = data?.connected === true && !data.needsReconnect && grantsSpotifyPlayback(data);
  const isTabAllowed = canPlay && grantsSpotifyTab(data);
  useEffect(() => {
    if (!isNeeded || !canPlay || isTabAllowed) return;
    let isCurrent = true;
    void offerTabPlayer(() => isCurrent);
    return () => {
      isCurrent = false;
      setMayAskForTab(false);
    };
  }, [isNeeded, canPlay, isTabAllowed]);

  const known = useRef(account);
  useEffect(() => {
    if (known.current === account) return;
    known.current = account;
    // Another connection has other devices.
    forgetSpotifyDevices();
  }, [account]);

  // Layout effects come first, and the import reads the address in the other kind.
  useLayoutEffect(hearAnswerForTab, []);
  useEffect(goOnWithSpotifyEffects, []);

  // Not closed when the last song for Spotify leaves the set: it may be playing.
  useEffect(() => closeTabPlayer, [account]);
  useEffect(() => {
    if (isNeeded && isTabAllowed) openTabPlayer();
  }, [isNeeded, isTabAllowed, account]);

  useEffect(() => {
    if (!isNeeded) return;
    refreshSpotifyDevices();
    window.addEventListener("focus", refreshSpotifyDevicesOnFocus);
    return () => window.removeEventListener("focus", refreshSpotifyDevicesOnFocus);
  }, [isNeeded, account]);

  return null;
}
