/**
 * The FlowGraph tab as one of the listener's Spotify devices — ADR-0014,
 * amendment on the tab.
 *
 * Opened when a set has a song for Spotify and the account allows it
 * (`SpotifyDevicesHost`), and left open: closing it would stop a song. While it
 * is open, Play goes to it unless the DJ has said otherwise (`playsOn`). While it
 * is not, or when it cannot be, everything is as it is without it.
 */

import {
  beginSpotifyAuthorization,
  getSpotifyTabToken,
  openSpotifyTab,
  spotifyFailureMessage,
  whySpotifyIsNoUse,
} from "../lib/spotify-api.js";
import { loadSpotifySdk, SpotifyTabPlayer, TAB_TROUBLE } from "../lib/spotify-tab-player.js";
import {
  refreshSpotifyDevices,
  tabClosed,
  tabOpened,
  useSpotifyDevices,
} from "./spotify-devices.js";
import { useWorkspace } from "./workspace.js";

/** What it is called in the choice of devices, and in Spotify's apps. */
export const TAB_NAME = "FlowGraph tab";

let player: SpotifyTabPlayer | null = null;
/** How often Spotify has refused to play on it, one after the other. */
let refusals = 0;

export function openTabPlayer(): void {
  if (player !== null || useSpotifyDevices.getState().tabTrouble !== null) return;
  player = new SpotifyTabPlayer({
    name: TAB_NAME,
    load: loadSpotifySdk,
    token: getSpotifyTabToken,
    register: openSpotifyTab,
    whyNoUse: whySpotifyIsNoUse,
    onReady: (ref) => {
      tabOpened({ ref, name: TAB_NAME });
      // A Play that found nothing open waits for a list with something in it.
      refreshSpotifyDevices(true);
    },
    onLost: () => tabClosed(),
    onTrouble: giveUp,
    onSay: (what) => useWorkspace.getState().announceFailure(what),
  });
  void player.open();
}

/** For another account, or none. A song that is playing in the tab stops. */
export function closeTabPlayer(): void {
  player?.close();
  player = null;
  refusals = 0;
  tabClosed();
}

/** To be called while a press is being handled: the browser then lets Spotify be heard here. */
export function activateTabPlayer(): void {
  player?.activate();
}

/**
 * For an account that was never asked whether a tab may play. It is Spotify that
 * asks, on a page of its own, and then comes back here. The connection there is
 * stays as it is until the answer is yes.
 */
export function askForTabPlayer(): void {
  beginSpotifyAuthorization().then(
    (url) => window.location.assign(url),
    (error: unknown) => useWorkspace.getState().announceFailure(spotifyFailureMessage(error)),
  );
}

function giveUp(why: string): void {
  player?.close();
  player = null;
  tabClosed(why);
  useWorkspace.getState().announce(`${why} Songs play in the Spotify app instead.`);
}

/**
 * Spotify says that the tab is not there, and its player says that it is. After a
 * computer has been asleep that happens, and opening it again puts it right. When
 * the next Play is refused as well it is given up: a tab that takes no songs must
 * not stand in the way of an app that does.
 */
function refused(): void {
  refusals += 1;
  if (refusals > 1) {
    giveUp(TAB_TROUBLE.refused);
    return;
  }
  player?.close();
  player = null;
  tabClosed();
  openTabPlayer();
}

useSpotifyDevices.subscribe(({ tab, goneRef }, before) => {
  if (tab !== null && goneRef === tab.ref && before.goneRef !== goneRef) refused();
});

/** Spotify has taken a song for this device. When that is the tab, the tab works. */
export function songTakenFor(ref: string | null): void {
  if (ref !== null && ref === useSpotifyDevices.getState().tab?.ref) refusals = 0;
}
