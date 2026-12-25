/**
 * The effects laid over a song, on the sound of the tab that Spotify plays it in.
 *
 * What a song from a file goes through (`EffectChain`), put on what the DJ shares of
 * the tab (`effects-window.ts`). Only live, only effects, and only while a song on
 * Spotify is due. A song from a file has been through its own already.
 *
 * Nothing is mixed. An echo or a reverb ends with its song: Spotify's rules do not let
 * its sound be heard over anything else, and what rings on would be. A mix with a song
 * on Spotify stays the cut that it is in the plan.
 */

import type { TabSound } from "./effects-window.js";
import { EffectChain } from "./playback/audio-graph.js";
import { NO_EFFECTS, effectSettingsAt } from "./playback/effects.js";
import { goOf, songSecondsAt, soundingAt, type PlaybackPlan } from "./playback/plan.js";
import { DRIFT_TOLERANCE_SECONDS } from "./playback/spotify-remote.js";
import type { TabPlace } from "./spotify-tab-player.js";

/** How often Spotify's player is asked where it is. It is in the page, and answers at once. */
const ASK_MS = 250;
/** Further than this from where it was going to be, the song has been moved. */
const MOVED_SECONDS = 0.5;

export interface SpotifyEffectsDeps {
  /** Milliseconds, monotonic. */
  readonly now: () => number;
  /** Where Spotify's player in the tab is in its song. Null when it plays none. */
  readonly place: () => Promise<TabPlace | null>;
}

interface At {
  readonly seconds: number;
  readonly atMs: number;
}

export class SpotifyEffects {
  private chain: EffectChain | null = null;
  /** Which song the effects are on, and which time that the set plays it. */
  private go: string | null = null;
  /** Where in it they were put last. */
  private last: At | null = null;
  /** What the player said last. */
  private said: At | null = null;
  private askedAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly deps: SpotifyEffectsDeps) {}

  /** The tab's sound goes through here from now on. */
  attach({ context, source }: TabSound): void {
    this.detach();
    this.chain = new EffectChain(context, source, context.destination);
    this.chain.setFader(1, true);
  }

  /** It does not any more, and its window is gone. */
  detach(): void {
    this.chain = null;
    this.forget();
  }

  /** Puts the effects where the song is. Told at every step of the transport. */
  sync(plan: PlaybackPlan, positionSeconds: number, playing: boolean): void {
    if (this.chain === null) return;
    const due = soundingAt(plan, positionSeconds).find(({ entry }) => entry.medium === "spotify");
    if (due === undefined) {
      this.reset();
      return;
    }
    // Paused, everything stays as it is, for Play to go on with.
    if (!playing) {
      this.said = null;
      return;
    }
    const { entry } = due;
    const go = goOf(plan, entry);
    const atMs = this.deps.now();
    this.ask(atMs);
    const seconds = this.placeNow(songSecondsAt(entry, positionSeconds), atMs);
    const { last } = this;
    const isMoved =
      go !== this.go ||
      last === null ||
      Math.abs(seconds - last.seconds - (atMs - last.atMs) / 1000) > MOVED_SECONDS;
    // What still rings is from another song, or from another place in this one.
    if (isMoved) this.chain.flush();
    this.chain.set(effectSettingsAt(entry.effects, seconds, entry.beatSeconds), isMoved);
    this.go = go;
    this.last = { seconds, atMs };
  }

  /** Nothing on Spotify is due: the tab is heard as it is. */
  reset(): void {
    if (this.go === null) return;
    this.chain?.flush();
    this.chain?.set(NO_EFFECTS, true);
    this.forget();
  }

  private forget(): void {
    this.go = null;
    this.last = null;
    this.said = null;
  }

  private ask(atMs: number): void {
    if (atMs - this.askedAt < ASK_MS) return;
    this.askedAt = atMs;
    const { chain } = this;
    this.deps.place().then(
      (place) => {
        if (chain !== this.chain) return;
        this.said =
          place === null || place.isPaused
            ? null
            : { seconds: place.positionMs / 1000, atMs: this.deps.now() };
      },
      () => {
        this.said = null;
      },
    );
  }

  /**
   * Where the song is by what plays it. The set's clock is ahead of that by as long
   * as Spotify took to begin, and is let run up to three seconds from it.
   *
   * Further away than that it is another song, or another place in this one, which
   * Spotify has not left yet.
   */
  private placeNow(bySet: number, atMs: number): number {
    if (this.said === null) return bySet;
    const bySpotify = this.said.seconds + (atMs - this.said.atMs) / 1000;
    return Math.abs(bySpotify - bySet) <= DRIFT_TOLERANCE_SECONDS ? bySpotify : bySet;
  }
}
