import { describe, expect, it } from "vitest";

import { cueLabel, cueName, cuesName, isPlayed, songCues, type SongCue } from "./song-cues.js";
import { songGrid } from "./song-grid.js";

const GRID = songGrid([{ positionMs: 422, bpm: 133.99, beatsUntilNext: null }], 134);

const cue = (pad: number, seconds: number, name: string | null = null): SongCue => ({
  id: `cue-${pad}`,
  pad,
  seconds,
  name,
  color: "#cc0000",
});

describe("a song's cues", () => {
  it("are numbered as the pads are, from 1, and placed in seconds", () => {
    const read = { positionMs: 55_921, musicalPosition: null, color: "#cc0000", source: "serato" as const };
    expect(
      songCues([
        { ...read, id: "a", slot: 0, name: "Drop" },
        { ...read, id: "b", slot: 7, name: "  " },
      ]),
    ).toEqual([
      { id: "a", pad: 1, seconds: 55.921, name: "Drop", color: "#cc0000" },
      { id: "b", pad: 8, seconds: 55.921, name: null, color: "#cc0000" },
    ]);
  });

  it("are played from where the song comes in, up to where it goes out", () => {
    const stretch = { inSeconds: 10, outSeconds: 20 };
    expect([9.99, 10, 15, 20].map((seconds) => isPlayed({ seconds }, stretch))).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });
});

describe("what a cue is called", () => {
  it("is its pad, its name, its time, and its bar and beat", () => {
    expect(cueLabel(cue(2, 55.921, "Drop"), GRID)).toBe("Cue 2, Drop: 0:55.9, bar 32 beat 1");
    expect(cueLabel(cue(2, 55.921), GRID)).toBe("Cue 2: 0:55.9, bar 32 beat 1");
  });

  it("leaves the bar out where only the tempo is known", () => {
    expect(cueLabel(cue(2, 55.921, "Drop"), 134)).toBe("Cue 2, Drop: 0:55.9");
    expect(cueLabel(cue(2, 55.921, "Drop"), null)).toBe("Cue 2, Drop: 0:55.9");
  });

  it("is the pads together for several in one place", () => {
    expect(cueName(cue(2, 1, "Drop"))).toBe("cue 2, Drop");
    expect(cuesName([cue(2, 1, "Drop")])).toBe("cue 2, Drop");
    expect(cuesName([cue(3, 1), cue(4, 1, "Vocal"), cue(5, 1)])).toBe("cues 3, 4 and 5");
  });
});
