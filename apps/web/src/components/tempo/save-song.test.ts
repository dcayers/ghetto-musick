import { describe, expect, it } from "vitest";

import { savedSentence } from "./save-song.js";
import { TRACKS, type WorkspaceTrack } from "../../lib/workspace-data.js";

const song: WorkspaceTrack = {
  ...TRACKS[0]!,
  title: "Locket",
  bpm: 144,
  keySignature: "9B",
  firstBeatSeconds: 0.5,
};

describe("what is said once a song is saved", () => {
  it("is what was changed, and not what else is known of the song", () => {
    expect(savedSentence(song, { firstBeatSeconds: 0.5 })).toBe(
      "Saved Locket: first beat at 0:00.500.",
    );
    expect(savedSentence(song, { bpm: 144 })).toBe("Saved Locket: 144 BPM.");
    expect(savedSentence(song, { keySignature: "9B" })).toBe("Saved Locket: key 9B.");
    expect(savedSentence(song, { bpm: 144, keySignature: "9B", firstBeatSeconds: 0.5 })).toBe(
      "Saved Locket: 144 BPM, first beat at 0:00.500, key 9B.",
    );
  });

  it("is that there is none of what was cleared", () => {
    const bare = { ...song, bpm: null, keySignature: null, firstBeatSeconds: null };
    expect(savedSentence(bare, { bpm: null, keySignature: null, firstBeatSeconds: null })).toBe(
      "Saved Locket: no tempo, no first beat, no key.",
    );
  });

  it("is what came with the song, when clearing brought that back", () => {
    expect(savedSentence(song, { bpm: null, keySignature: null })).toBe(
      "Saved Locket: tempo back to 144 BPM, key back to 9B.",
    );
  });
});
