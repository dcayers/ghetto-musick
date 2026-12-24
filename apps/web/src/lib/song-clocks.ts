/**
 * Asks whatever plays a song how far into it that is.
 *
 * The transport's clock is not good enough to put a beat by: a file is let
 * wander a third of a second from it before it is pulled back, and Spotify
 * three. So a file's own player is asked, and for a song on Spotify the last
 * answer about it is carried on (`song-reading.ts`).
 *
 * It listens in on what Play does anyway, and never asks for more: nothing here
 * sends Spotify a question or a command.
 */

import type { Deck, DeckFactory } from "./playback/engine.js";
import { placeAt, readingFrom, type PlaceReading } from "./song-reading.js";

/** What Spotify was last told to play, and where it said it was in it. */
interface OnSpotify {
  readonly trackId: string;
  /** Spotify's own id for it, once it has answered. */
  spotifyId: string | null;
  reading: PlaceReading | null;
}

/** As much of Spotify's answer as says where a song is. */
interface Seen {
  readonly isPlaying: boolean;
  readonly progressMs: number | null;
  readonly item: { readonly spotifyId: string } | null;
}

export class SongClocks {
  /** The file each deck holds, by its address. */
  private readonly files = new Map<Deck, string>();
  private onSpotify: OnSpotify | null = null;

  constructor(private readonly now: () => number) {}

  /** The same decks, with an eye kept on which file is on which. */
  watching(createDeck: DeckFactory): DeckFactory {
    return (onFailure) => {
      const deck = createDeck(onFailure);
      const load = deck.load.bind(deck);
      const clear = deck.clear.bind(deck);
      deck.load = (url) => {
        this.files.set(deck, url);
        load(url);
      };
      deck.clear = () => {
        this.files.delete(deck);
        clear();
      };
      return deck;
    };
  }

  /** How far into a file its player is. Null unless it is running. */
  inFile(url: string): number | null {
    for (const [deck, held] of this.files) {
      if (held === url && !deck.paused && deck.ready) return deck.position;
    }
    return null;
  }

  /** Spotify is being told to play a song. What it said before is no longer true. */
  async playing<T extends { readonly spotifyId: string }>(
    trackId: string,
    started: Promise<T>,
  ): Promise<T> {
    const song: OnSpotify = { trackId, spotifyId: null, reading: null };
    this.onSpotify = song;
    const answer = await started;
    song.spotifyId = answer.spotifyId;
    return answer;
  }

  /** Spotify is being told to stop. */
  stopping(): void {
    this.onSpotify = null;
  }

  /** Passes on an answer about what Spotify is doing, and takes the place from it. */
  async looking<T extends Seen>(look: () => Promise<T>): Promise<T> {
    const song = this.onSpotify;
    const askedAtMs = this.now();
    const seen = await look();
    // The song was changed or moved while the question was on its way when it
    // is another one by now.
    if (song !== null && song === this.onSpotify) {
      const isIt = song.spotifyId !== null && seen.item?.spotifyId === song.spotifyId;
      if (!isIt || !seen.isPlaying || seen.progressMs === null) song.reading = null;
      // One too slow to say when it was true leaves the one before it standing.
      else {
        song.reading = readingFrom(seen.progressMs / 1000, askedAtMs, this.now()) ?? song.reading;
      }
    }
    return seen;
  }

  /** How far into a song Spotify is by now, by the last it said. Null when that is a guess. */
  onSpotifyNow(trackId: string): number | null {
    return this.onSpotify?.trackId === trackId
      ? placeAt(this.onSpotify.reading, this.now())
      : null;
  }
}
