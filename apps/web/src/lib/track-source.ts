/**
 * Which songs are on Spotify, and what that means when Play reaches them.
 *
 * A song with a file here always sounds. One whose only audio is on Spotify
 * sounds when Spotify can be told to play it, and is passed over when it
 * cannot, so which songs those are is the first thing to know before pressing
 * Play. The library, the graph, the inspector and the three views of a set all
 * say it from here, in one wording.
 */
import { SPOTIFY_CHECKING, type PlaybackEntry } from "./playback/plan.js";
import type { WorkspaceTrack } from "./workspace-data.js";

type SourcedTrack = Pick<WorkspaceTrack, "source" | "streamingProvider">;

/** What Play's plan says of one song of the set. */
export type PlannedSound = Pick<PlaybackEntry, "medium" | "silentBecause">;

/**
 * True when the only audio the library knows for a song is on Spotify.
 *
 * The rule `playability` plays by: a file comes first, so a song with both a
 * file here and a Spotify id is not one of these.
 */
export function isOnSpotify(track: SourcedTrack): boolean {
  return track.source !== "local" && track.streamingProvider === "spotify";
}

export interface SpotifyNote {
  /** True when Play will pass the song over, as things stand. */
  readonly isSkipped: boolean;
  /** What that means, in full. It does not name the song. */
  readonly sentence: string;
}

const NO_FILE = "On Spotify, with no file here.";
const NOT_IN_CRATE = "and a Serato export leaves it out.";

const NEEDS_SPOTIFY: SpotifyNote = {
  isSkipped: false,
  sentence: `${NO_FILE} Play needs Spotify to sound it, ${NOT_IN_CRATE}`,
};
const THROUGH_SPOTIFY: SpotifyNote = {
  isSkipped: false,
  sentence: `${NO_FILE} Play sounds it through Spotify, ${NOT_IN_CRATE}`,
};

/**
 * What to say of a song on Spotify, or null for any other song.
 *
 * `planned` is what Play's plan says of it, where the song is in the open set.
 * Without one (the library, the graph, a pair that is not in the set) nothing
 * here knows whether Spotify is connected, so the sentence says only what
 * Play needs.
 *
 * The same two objects are answered for every song that plays, so a list of
 * these can be compared by identity.
 */
export function spotifyNote(
  track: SourcedTrack,
  planned: PlannedSound | null = null,
): SpotifyNote | null {
  if (!isOnSpotify(track)) return null;
  if (planned === null) return NEEDS_SPOTIFY;
  if (planned.medium === "spotify") return THROUGH_SPOTIFY;
  // Still being read: not an answer yet, and a mark that said "skipped" for
  // the first moment of every visit would be a mark nobody believed.
  if (planned.medium !== null || planned.silentBecause === null) return NEEDS_SPOTIFY;
  if (planned.silentBecause === SPOTIFY_CHECKING) return NEEDS_SPOTIFY;
  return {
    isSkipped: true,
    sentence: `${NO_FILE} Play will skip it: ${planned.silentBecause}.`,
  };
}

/** The word on the mark. Short, because it sits on a clip and in a column. */
export function spotifyWord(note: SpotifyNote): string {
  return note.isSkipped ? "Spotify · skipped" : "Spotify";
}

/**
 * The same in the name of a clip, a card or a row, which is read out in
 * sequence with everything else the song is: short, with the reason left to
 * the mark's own sentence.
 */
export function spotifyClause(note: SpotifyNote): string {
  return note.isSkipped ? "on Spotify, which Play will skip" : "on Spotify";
}

/** The note after a song's title, as the set's views say it of a row. */
export function spotifyMessage(title: string, note: SpotifyNote): string {
  return `${title}: ${note.sentence.charAt(0).toLowerCase()}${note.sentence.slice(1)}`;
}
