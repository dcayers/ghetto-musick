import { describe, expect, it } from "vitest";

import type { LoopNow } from "./playback/controller.js";
import { buildPlan } from "./playback/plan.js";
import { skipNote } from "./skip-note.js";
import { TRACKS, type WorkspaceSet, type WorkspaceTrack } from "./workspace-data.js";

const track = (id: string, source: WorkspaceTrack["source"]): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  title: `Title ${id}`,
  bpm: 120,
  durationSeconds: 100,
  isDemo: false,
  source,
});

/** `a` from 0:00, then `b` and `c` with no file, then `d`. */
const TRACKS_HERE = [
  track("a", "local"),
  track("b", "missing"),
  track("c", "missing"),
  track("d", "local"),
];
const SET: WorkspaceSet = {
  id: "set-1",
  name: "Friday",
  targetBpm: null,
  targetKey: null,
  items: TRACKS_HERE.map(({ id }) => ({ id: `item-${id}`, trackId: id, notes: null })),
};
const PLAN = buildPlan(SET, TRACKS_HERE, []);

const loop = (startSeconds: number, endSeconds: number, over: Partial<LoopNow> = {}): LoopNow => ({
  startSeconds,
  endSeconds,
  isOn: true,
  refusal: null,
  isApproximate: false,
  ...over,
});

const BOTH = "Will skip 2 tracks with no audio to play.";

describe("skipNote", () => {
  it("says what will be passed over when there is no loop", () => {
    expect(skipNote(PLAN, 10, null)).toBe(BOTH);
  });

  it("leaves it out while a loop goes back before any of it", () => {
    expect(skipNote(PLAN, 25, loop(20, 36))).toBeNull();
    // On the way to the loop as well, and when it ends where the song starts.
    expect(skipNote(PLAN, 5, loop(20, 36))).toBeNull();
    expect(skipNote(PLAN, 90, loop(80, 100))).toBeNull();
  });

  it("names only the songs that the loop gets to", () => {
    expect(skipNote(PLAN, 90, loop(80, 150))).toMatch(/^Will skip Title b: /);
    expect(skipNote(PLAN, 90, loop(80, 250))).toBe(BOTH);
  });

  it("says it when the loop does not hold the set back", () => {
    expect(skipNote(PLAN, 25, loop(20, 36, { isOn: false }))).toBe(BOTH);
    expect(skipNote(PLAN, 25, loop(20, 21, { refusal: "It is too short." }))).toBe(BOTH);
    // Past its end the set goes on.
    expect(skipNote(PLAN, 36, loop(20, 36))).toBe(BOTH);
  });
});
