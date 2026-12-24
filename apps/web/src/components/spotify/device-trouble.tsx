import { Button } from "react-aria-components";
import { ExternalLink } from "lucide-react";

import { SPOTIFY_APP_URL, SPOTIFY_WEB_PLAYER_URL } from "../../lib/open-spotify.js";
import { recoveryNote, type SpotifyTrouble } from "../../lib/spotify-recovery.js";
import { stopWaitingForSpotify, trySpotifyAgain } from "../../state/playback.js";

const ACTION =
  "text-accent-text hover:bg-accent-muted rounded-control inline-flex min-h-6 items-center gap-1 px-1.5 text-label font-medium";

/**
 * What a DJ can do about a Play that found no device, under the message that
 * says so: open Spotify, try again, or stop the app from waiting for it.
 */
export function DeviceTrouble({ trouble }: { trouble: SpotifyTrouble }) {
  const note = recoveryNote(trouble);
  return (
    <>
      <div className="mt-1 -ml-1.5 flex flex-wrap items-center gap-x-1">
        <Button onPress={trySpotifyAgain} className={ACTION}>
          Try again
        </Button>
        <a href={SPOTIFY_APP_URL} className={ACTION}>
          Open Spotify
        </a>
        <a
          href={SPOTIFY_WEB_PLAYER_URL}
          target="_blank"
          rel="noreferrer noopener"
          className={ACTION}
        >
          Open the web player
          <ExternalLink size={11} aria-hidden="true" />
        </a>
      </div>
      {note !== null && (
        <div className="mt-1 flex items-center justify-between gap-2">
          {/* Hidden as the message is: the live region is what says it. */}
          <p aria-hidden="true" className="text-ink-muted text-label">
            {note}
          </p>
          {trouble.phase === "waiting" && (
            <Button onPress={stopWaitingForSpotify} className={`${ACTION} shrink-0`}>
              Stop waiting
            </Button>
          )}
        </div>
      )}
    </>
  );
}
