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
  getSpotifyConnection,
  getSpotifyTabToken,
  grantsSpotifyTab,
  openSpotifyTab,
  readSpotifyOutcome,
  SPOTIFY_OUTCOME_MESSAGE,
  spotifyFailureMessage,
  spotifyRetryAfterMs,
  whySpotifyIsNoUse,
} from "../lib/spotify-api.js";
import {
  canPlaySpotify,
  loadSpotifySdk,
  SpotifyTabPlayer,
  TAB_TROUBLE,
} from "../lib/spotify-tab-player.js";
import {
  refreshSpotifyDevices,
  setMayAskForTab,
  tabClosed,
  tabOpened,
  useSpotifyDevices,
} from "./spotify-devices.js";
import { useWorkspace } from "./workspace.js";

/** What it is called in the choice of devices, and in Spotify's apps. */
export const TAB_NAME = "FlowGraph tab";

let player: SpotifyTabPlayer | null = null;
/** What a Play called that player last. Null until Spotify has let it in. */
let playerRef: string | null = null;
/** How often it was not there for a song, without one heard from it since. */
let refusals = 0;

/** Offers to ask Spotify for it, where the browser could then play. */
export async function offerTabPlayer(isWanted: () => boolean): Promise<void> {
  const can = await canPlaySpotify();
  if (isWanted()) setMayAskForTab(can);
}

/** Opens it, once. In a browser that cannot play nothing happens, and the choice of devices says so. */
export function openTabPlayer(): void {
  if (player !== null || useSpotifyDevices.getState().tabTrouble !== null) return;
  const mine = new SpotifyTabPlayer({
    name: TAB_NAME,
    load: loadSpotifySdk,
    token: getSpotifyTabToken,
    register: openSpotifyTab,
    whyNoUse: whySpotifyIsNoUse,
    retryAfterMs: spotifyRetryAfterMs,
    onReady: (ref) => {
      playerRef = ref;
      tabOpened({ ref, name: TAB_NAME });
      // A Play that found nothing open waits for a list with something in it.
      refreshSpotifyDevices(true);
    },
    onLost: () => tabClosed(),
    onTrouble: giveUp,
    onSay: (what) => useWorkspace.getState().announceFailure(what),
  });
  player = mine;
  void canPlaySpotify().then((can) => {
    if (player !== mine) return;
    if (can) void mine.open();
    else stopTab(TAB_TROUBLE.browser);
  });
}

/** For another account, or none. A song that is playing in the tab stops. */
export function closeTabPlayer(): void {
  refusals = 0;
  stopTab();
}

/**
 * To be called while a press is being handled: the browser then lets Spotify be
 * heard here. A player that Spotify has lost, as after a night with the lid
 * closed, is opened again. The song that is pressed for goes to it if it finds
 * nothing else, and the next one does in any case.
 */
export function activateTabPlayer(): void {
  if (playerRef !== null && useSpotifyDevices.getState().tab === null) reopen();
  player?.activate();
}

/** Spotify says that a song of ours is playing on this device. When that is the tab, it works. */
export function heardFrom(ref: string | null): void {
  if (ref !== null && ref === playerRef) refusals = 0;
}

/** Kept by the browser for this tab, while it is at Spotify. */
const ASKED = "flowgraph-spotify-tab-asked";

/**
 * For an account that was never asked whether a tab may play. It is Spotify that
 * asks, on a page of its own, and then comes back here (`hearAnswerForTab`). The
 * connection there is stays as it is until the answer is yes.
 */
export function askForTabPlayer(): void {
  beginSpotifyAuthorization().then(
    (url) => {
      window.sessionStorage.setItem(ASKED, "yes");
      window.location.assign(url);
    },
    (error: unknown) => useWorkspace.getState().announceFailure(spotifyFailureMessage(error)),
  );
}

/**
 * Back from Spotify, which was asked for this tab. Takes the answer out of the
 * address before the import reads it: that opens the choice of playlists, and
 * nobody came for those.
 *
 * The address says how it went and can be written by anybody, so of a yes the
 * server is asked.
 */
export function hearAnswerForTab(): void {
  const wasAsked = window.sessionStorage.getItem(ASKED) !== null;
  window.sessionStorage.removeItem(ASKED);
  const { outcome, rest } = readSpotifyOutcome(window.location.search);
  if (!wasAsked || outcome === null) return;
  const { pathname, hash } = window.location;
  window.history.replaceState(window.history.state, "", `${pathname}${rest}${hash}`);

  const { announce, announceFailure } = useWorkspace.getState();
  const say = ({ text, failed }: { text: string; failed: boolean }) =>
    (failed ? announceFailure : announce)(text);
  if (outcome !== "connected") {
    say(SPOTIFY_OUTCOME_MESSAGE[outcome]);
    return;
  }
  getSpotifyConnection()
    .then(
      (status) => status.connected && !status.needsReconnect && grantsSpotifyTab(status),
      () => false,
    )
    .then((isAllowed) => {
      if (isAllowed) announce("Spotify can play in this tab now. Press Play.");
      else say(SPOTIFY_OUTCOME_MESSAGE.failed);
    });
}

function stopTab(why: string | null = null): void {
  player?.close();
  player = null;
  playerRef = null;
  tabClosed(why);
}

function reopen(): void {
  stopTab();
  openTabPlayer();
}

function giveUp(why: string): void {
  stopTab(why);
  useWorkspace.getState().announce(`${why} Songs play in the Spotify app instead.`);
}

/**
 * A song was to play in the tab, and Spotify says that it is not there. After a
 * computer has been asleep that happens, and opening it again puts it right. When
 * the next song is not heard from it either it is given up: a tab that plays
 * nothing must not stand in the way of an app that does.
 */
function refused(): void {
  refusals += 1;
  if (refusals > 1) {
    giveUp(TAB_TROUBLE.refused);
    return;
  }
  reopen();
}

useSpotifyDevices.subscribe(({ goneRef }, before) => {
  if (goneRef !== null && goneRef === playerRef && before.goneRef !== goneRef) refused();
});
