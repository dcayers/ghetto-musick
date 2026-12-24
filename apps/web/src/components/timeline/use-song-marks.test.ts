import { describe, expect, it } from "vitest";

import { withFirstBeats, type SongMarks } from "./use-song-marks.js";
import { songGrid } from "../../lib/song-grid.js";
import { TRACKS, type WorkspaceTrack } from "../../lib/workspace-data.js";

const track = (id: string, over: Partial<WorkspaceTrack> = {}): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  bpm: 120,
  firstBeatSeconds: 0.4,
  ...over,
});
const READ = songGrid([{ positionMs: 100, bpm: 126, beatsUntilNext: null }], 126)!;
const CUE = { id: "cue-1", pad: 1, seconds: 3, name: null, color: null };

/** ADR-0019 §5: the first beat is for a song whose file has no grid. */
describe("the grid of each song in a set", () => {
  it("is from the first beat the DJ set, where the file has none or there is no file", () => {
    const read = new Map<string, SongMarks>([["file", { grid: null, cues: [CUE] }]]);
    const marks = withFirstBeats([track("file"), track("streamed")], read);
    expect(marks.get("streamed")?.grid).toMatchObject({ isByHand: true });
    expect(marks.get("streamed")?.cues).toEqual([]);
    expect(marks.get("file")?.grid).toMatchObject({ isByHand: true });
    // What the file does say is kept.
    expect(marks.get("file")?.cues).toEqual([CUE]);
  });

  it("is the one from the file wherever that has one", () => {
    const read = new Map<string, SongMarks>([["file", { grid: READ, cues: [] }]]);
    expect(withFirstBeats([track("file")], read).get("file")?.grid).toBe(READ);
  });

  it("is none for a song with no first beat or no tempo, and nothing is made anew", () => {
    const read = new Map<string, SongMarks>();
    const tracks = [track("a", { firstBeatSeconds: null }), track("b", { bpm: null })];
    expect(withFirstBeats(tracks, read)).toBe(read);
  });

  it("is the same object for the same track, so that nothing is drawn again", () => {
    const one = track("a");
    const grid = () => withFirstBeats([one], new Map()).get("a")?.grid;
    expect(grid()).toBe(grid());
  });
});
