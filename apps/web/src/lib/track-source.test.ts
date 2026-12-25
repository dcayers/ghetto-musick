import { describe, expect, it } from "vitest";

import { SPOTIFY_CHECKING } from "./playback/plan.js";
import {
  isOnSpotify,
  spotifyClause,
  spotifyMessage,
  spotifyNote,
  spotifyWord,
} from "./track-source.js";

const ON_SPOTIFY = { source: "streaming", streamingProvider: "spotify" } as const;

describe("which songs are on Spotify", () => {
  it("is a song with no file here that the library knows on Spotify", () => {
    expect(isOnSpotify(ON_SPOTIFY)).toBe(true);
    // The file has gone, and Spotify is what is left to play it.
    expect(isOnSpotify({ source: "missing", streamingProvider: "spotify" })).toBe(true);
  });

  it("is not a song with a file here, which is what Play uses", () => {
    expect(isOnSpotify({ source: "local", streamingProvider: "spotify" })).toBe(false);
  });

  it("is not a song streamed from somewhere else, or from nowhere the library knows", () => {
    expect(isOnSpotify({ source: "streaming", streamingProvider: "tidal" })).toBe(false);
    expect(isOnSpotify({ source: "streaming", streamingProvider: null })).toBe(false);
    expect(isOnSpotify({ source: "streaming" })).toBe(false);
    expect(isOnSpotify({ source: null, streamingProvider: null })).toBe(false);
  });
});

describe("what is said of a song on Spotify", () => {
  it("says nothing of any other song", () => {
    expect(spotifyNote({ source: "local", streamingProvider: "spotify" })).toBeNull();
    expect(spotifyNote({ source: "streaming", streamingProvider: null })).toBeNull();
    expect(
      spotifyNote({ source: "local" }, { medium: "file", silentBecause: null }),
    ).toBeNull();
  });

  it("says what Play needs where there is no plan to ask", () => {
    expect(spotifyNote(ON_SPOTIFY)).toEqual({
      isSkipped: false,
      sentence:
        "On Spotify, with no file here. Play needs Spotify to sound it, and a Serato export leaves it out.",
    });
  });

  it("says Play sounds it where the plan plays it through Spotify", () => {
    expect(spotifyNote(ON_SPOTIFY, { medium: "spotify", silentBecause: null })).toEqual({
      isSkipped: false,
      sentence:
        "On Spotify, with no file here. Play sounds it through Spotify, and a Serato export leaves it out.",
    });
  });

  it("says Play will skip it, and why, where the plan has nothing to play it", () => {
    expect(
      spotifyNote(ON_SPOTIFY, { medium: null, silentBecause: "Spotify is not connected" }),
    ).toEqual({
      isSkipped: true,
      sentence: "On Spotify, with no file here. Play will skip it: Spotify is not connected.",
    });
  });

  it("does not call a song skipped while the connection is still being read", () => {
    expect(spotifyNote(ON_SPOTIFY, { medium: null, silentBecause: SPOTIFY_CHECKING })).toEqual(
      spotifyNote(ON_SPOTIFY),
    );
  });

  it("answers the same note for every song that plays, so a list of them can be compared", () => {
    const played = { medium: "spotify", silentBecause: null } as const;
    expect(spotifyNote(ON_SPOTIFY, played)).toBe(spotifyNote(ON_SPOTIFY, played));
    expect(spotifyNote(ON_SPOTIFY)).toBe(spotifyNote(ON_SPOTIFY));
  });
});

describe("the words for it", () => {
  const plays = spotifyNote(ON_SPOTIFY, { medium: "spotify", silentBecause: null })!;
  const skipped = spotifyNote(ON_SPOTIFY, {
    medium: null,
    silentBecause: "Spotify has to be connected again",
  })!;

  it("is one word on the mark, and two where Play will skip the song", () => {
    expect(spotifyWord(plays)).toBe("Spotify");
    expect(spotifyWord(skipped)).toBe("Spotify · skipped");
  });

  it("is a short clause in a name that is read out with the rest of the song", () => {
    expect(spotifyClause(plays)).toBe("on Spotify");
    expect(spotifyClause(skipped)).toBe("on Spotify, which Play will skip");
  });

  it("follows the song's title in a row's message", () => {
    expect(spotifyMessage("Opus", skipped)).toBe(
      "Opus: on Spotify, with no file here. Play will skip it: Spotify has to be connected again.",
    );
  });
});
