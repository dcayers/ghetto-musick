import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { Button } from "react-aria-components";
import { ExternalLink } from "lucide-react";

import { SPOTIFY_APP_URL, SPOTIFY_WEB_PLAYER_URL } from "../../lib/open-spotify.js";
import { offerText, type SpotifyTrouble } from "../../lib/spotify-recovery.js";
import { useSpotifyDevices } from "../../state/spotify-devices.js";
import { askForTabPlayer } from "../../state/spotify-tab.js";
import {
  playOnOfferedDevice,
  stopWaitingForSpotify,
  trySpotifyAgain,
} from "../../state/playback.js";

const ACTION =
  "text-accent-text hover:bg-accent-muted rounded-control inline-flex min-h-6 items-center gap-1 px-1.5 text-label font-medium";

/**
 * What a DJ can do about a Play that found no device, under the message that
 * says so: open Spotify, or let it play in this tab, try again, say yes to another
 * device that is open, or stop the app from waiting.
 */
export function DeviceTrouble({ trouble }: { trouble: SpotifyTrouble }) {
  const tryAgain = useRef<HTMLButtonElement>(null);
  const { note, offer } = trouble;
  const mayAskForTab = useSpotifyDevices((state) => state.mayAskForTab);
  return (
    <>
      <div className="mt-1 -ml-1.5 flex flex-wrap items-center gap-x-1">
        <Button ref={tryAgain} onPress={trySpotifyAgain} className={ACTION}>
          Try again
        </Button>
        {/* Once it is known to be open there is nothing to open. */}
        {trouble.update === null && (
          <>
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
            {mayAskForTab && (
              <Button onPress={askForTabPlayer} className={ACTION}>
                Play in this tab
              </Button>
            )}
          </>
        )}
      </div>
      {offer !== null && (
        <Line text={offerText(offer)}>
          <PassingButton label="Play there" onPress={playOnOfferedDevice} next={tryAgain} />
        </Line>
      )}
      {note !== null && (
        <Line text={note}>
          {trouble.phase === "waiting" && (
            <PassingButton label="Stop waiting" onPress={stopWaitingForSpotify} next={tryAgain} />
          )}
        </Line>
      )}
    </>
  );
}

function Line({ text, children }: { text: string; children: ReactNode }) {
  return (
    <div className="mt-1 flex items-center justify-between gap-2">
      {/* Hidden as the message is: the live region is what says it. */}
      <p aria-hidden="true" className="text-ink-muted text-label">
        {text}
      </p>
      {children}
    </div>
  );
}

/**
 * A button that goes away when it is pressed, or by itself. The keyboard is
 * then on `next`: left on nothing, the next press of Space would be the
 * workspace's shortcut for Play.
 */
function PassingButton({
  label,
  onPress,
  next,
}: {
  label: string;
  onPress: () => void;
  next: RefObject<HTMLButtonElement | null>;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const mine = button.current;
    // Runs while the button is still on the page, and has the focus if it had.
    return () => {
      if (mine !== null && mine === document.activeElement) next.current?.focus();
    };
  }, [next]);
  return (
    <Button ref={button} onPress={onPress} className={`${ACTION} shrink-0`}>
      {label}
    </Button>
  );
}
