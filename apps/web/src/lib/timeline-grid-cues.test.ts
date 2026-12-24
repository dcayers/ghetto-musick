import { describe, expect, it } from "vitest";

import {
  growSpan,
  moveSpan,
  nudgeSpan,
  placeSpan,
  spanReadout,
  spanText,
  stepText,
  stretchSpan,
} from "./set-effects.js";
import { dragged, type EffectSong } from "./set-effects-layout.js";
import type { SetEffect } from "./set-effects-api.js";
import type { SongCue } from "./song-cues.js";
import { songGrid } from "./song-grid.js";
import { CUE_NUMBERS_CLIP, CUE_TICKS_CLIP, cueMarks } from "./timeline-clip-face.js";
import {
  cueNear,
  cueStops,
  cursorSentence,
  nextCue,
  placeCursor,
  stepCursor,
  type CursorClip,
} from "./timeline-cursor.js";
import {
  DEFAULT_SNAP,
  SNAP_MODES,
  edgeSnapPoints,
  pointsNear,
  snapChosen,
  snapFor,
  snapPoints,
  snapReach,
  snapSentence,
  snapToggled,
  stepLineFor,
  withSnap,
} from "./timeline-snap.js";
import {
  nudgeTrim,
  shortestStretch,
  snapTrim,
  trimReadout,
  trimTo,
  trimToCue,
  type Stretch,
  type TrimSong,
} from "./timeline-trim.js";

/**
 * The Timeline's edits over a song with a real beat grid and hot cues. What
 * they do with only a tempo is in each module's own tests, which were there
 * before the grids were and have not changed.
 */

/** 120 BPM with its first beat at 0:00.4, so that every beat is at .4 or .9. */
const GRID = songGrid([{ positionMs: 400, bpm: 120, beatsUntilNext: null }], 120)!;
/** Eight beats at 120 BPM, and 100 BPM from there on. */
const TWO = songGrid(
  [
    { positionMs: 400, bpm: 120, beatsUntilNext: 8 },
    { positionMs: 4400, bpm: 100, beatsUntilNext: null },
  ],
  120,
)!;

const cue = (pad: number, seconds: number, name: string | null = null): SongCue => ({
  id: `cue-${pad}`,
  pad,
  seconds,
  name,
  color: null,
});
const CUES = [cue(1, 0.397), cue(2, 32.41, "Drop"), cue(3, 64.4)];

const song = { durationSeconds: 300, bpm: 120, grid: GRID };
const span = (startSeconds: number, durationSeconds: number) => ({ startSeconds, durationSeconds });

describe("an effect on a song with a beat grid", () => {
  it("goes on the song's own beats", () => {
    expect(placeSpan(60.2, song)).toEqual(span(60.4, 16));
    expect(moveSpan(span(60.4, 16), 70.1, song)).toEqual(span(69.9, 16));
    expect(stretchSpan(span(60.4, 16), "end", 70.1, song)).toEqual(span(60.4, 9.5));
    expect(nudgeSpan(span(60.4, 16), 1, song)).toEqual(span(60.9, 16));
    expect(growSpan(span(60.4, 16), -1, song)).toEqual(span(60.4, 15.5));
  });

  it("starts at the song's first beat, or its start, and never before it", () => {
    expect(placeSpan(0.1, song)).toEqual(span(0.4, 16));
    expect(moveSpan(span(60.4, 16), 0.1, song)).toEqual(span(0, 16));
    expect(nudgeSpan(span(0.4, 16), -1, song)).toEqual(span(0, 16));
    expect(nudgeSpan(span(0, 16), -1, song)).toBeNull();
  });

  it("is eight bars long across a change of tempo", () => {
    // Four beats at 120 and twenty-eight at 100.
    expect(placeSpan(2.4, { ...song, grid: TWO })).toEqual(span(2.4, 2 + 28 * 0.6));
    expect(spanText(span(2.4, 2 + 28 * 0.6), TWO)).toBe("0:02.4, 8 bars");
  });

  it("says which bar it is at, and not how far in it is", () => {
    expect(spanReadout(span(60.4, 16), GRID)).toBe("1:00.4 · bar 31 beat 1 · 8 bars long");
    expect(spanReadout(span(0, 1), GRID)).toBe("0:00 · before bar 1 · 2 beats long");
    expect(spanReadout(span(60.5, 16), 120)).toBe("1:00.5 · 30¼ bars in · 8 bars long");
  });
});

describe("a trim of a song with a beat grid", () => {
  const trimmed: TrimSong = { audioSeconds: 300.3, bpm: 120, grid: GRID };
  const whole: Stretch = { inSeconds: 0, outSeconds: 300.3 };

  it("goes on the song's own beats, or either end of its audio", () => {
    expect(trimTo(whole, "in", 32.2, trimmed).inSeconds).toBe(32.4);
    expect(trimTo(whole, "out", 200.1, trimmed).outSeconds).toBe(199.9);
    // Nearer the start of the audio than the first beat in it.
    expect(trimTo(whole, "in", 0.1, trimmed).inSeconds).toBe(0);
    expect(trimTo(whole, "in", 0.3, trimmed).inSeconds).toBe(0.4);
    expect(trimTo(whole, "out", 300.2, trimmed).outSeconds).toBe(300.3);
  });

  it("goes a beat at a time by key, and to the start of the audio before the first", () => {
    const at = (inSeconds: number): Stretch => ({ ...whole, inSeconds });
    expect(nudgeTrim(at(32.4), "in", 1, trimmed)?.inSeconds).toBe(32.9);
    expect(nudgeTrim(at(0.4), "in", -1, trimmed)?.inSeconds).toBe(0);
    expect(nudgeTrim(at(0), "in", -1, trimmed)).toBeNull();
  });

  it("leaves a bar at the tempo there", () => {
    expect(shortestStretch({ ...trimmed, grid: TWO }, 0)).toBe(2);
    expect(shortestStretch({ ...trimmed, grid: TWO }, 100)).toBeCloseTo(2.4, 9);
  });
});

describe("snapping to bars", () => {
  // Bar lines at 0.4, 2.4, 4.4 and so on.
  const whole: Stretch = { inSeconds: 0, outSeconds: 300.9 };
  const trimmed: TrimSong = { audioSeconds: 300.9, bpm: 120, grid: GRID };

  it("puts an effect and either of its edges on bar lines", () => {
    expect(placeSpan(61.2, song, "bar")).toEqual(span(60.4, 16));
    expect(moveSpan(span(60.4, 16), 71.5, song, "bar")).toEqual(span(72.4, 16));
    expect(stretchSpan(span(60.4, 16), "end", 70.1, song, "bar")).toEqual(span(60.4, 10));
    expect(stretchSpan(span(60.4, 16), "start", 69.2, song, "bar")).toEqual(span(68.4, 8));
  });

  it("leaves an edge on a bar line however short the effect gets", () => {
    expect(stretchSpan(span(60.4, 16), "end", 0, song, "bar")).toEqual(span(60.4, 2));
    expect(stretchSpan(span(61.9, 14.5), "end", 0, song, "bar")).toEqual(span(61.9, 0.5));
    expect(stretchSpan(span(60.4, 16), "start", 200, song, "bar")).toEqual(span(74.4, 2));
  });

  it("goes a bar at a time by key, and never the wrong way", () => {
    expect(nudgeSpan(span(60.4, 16), 1, song, "bar")).toEqual(span(62.4, 16));
    // Between two, the nearer end of the gap comes first.
    expect(nudgeSpan(span(60.9, 16), 1, song, "bar")).toEqual(span(62.4, 16));
    expect(nudgeSpan(span(60.9, 16), -1, song, "bar")).toEqual(span(60.4, 16));
    expect(growSpan(span(60.4, 16), -1, song, "bar")).toEqual(span(60.4, 14));
    expect(growSpan(span(60.4, 2), -1, song, "bar")).toBeNull();
    // Less than a beat before a bar line, which is the least there is to have.
    expect(growSpan(span(60.9, 1), -1, song, "bar")).toBeNull();
  });

  it("trims to bar lines, or to either end of the audio when that is nearer", () => {
    expect(trimTo(whole, "in", 33.1, trimmed, "bar").inSeconds).toBe(32.4);
    expect(trimTo(whole, "in", 0.1, trimmed, "bar").inSeconds).toBe(0);
    expect(trimTo(whole, "out", 200.1, trimmed, "bar").outSeconds).toBe(200.4);
    // The last bar line is at 300.4, half a second before the end.
    expect(trimTo(whole, "out", 300.5, trimmed, "bar").outSeconds).toBe(300.4);
    expect(trimTo(whole, "out", 300.8, trimmed, "bar").outSeconds).toBe(300.9);
    expect(nudgeTrim(whole, "out", -1, trimmed, "bar")?.outSeconds).toBe(300.4);
    expect(nudgeTrim({ ...whole, outSeconds: 300.4 }, "out", 1, trimmed, "bar")?.outSeconds).toBe(300.9);
    expect(nudgeTrim({ ...whole, inSeconds: 32.4 }, "in", 1, trimmed, "bar")?.inSeconds).toBe(34.4);
  });

  it("does not turn a trim back to find a bar line", () => {
    const short: Stretch = { inSeconds: 33.5, outSeconds: 36 };
    expect(nudgeTrim(short, "in", 1, trimmed, "bar")).toBeNull();
    expect(nudgeTrim(short, "in", -1, trimmed, "bar")?.inSeconds).toBe(32.4);
  });

  it("puts the cursor on the bar lines of the song it is in", () => {
    const clips: CursorClip[] = [
      { title: "Opus", startSeconds: 0, durationSeconds: 100, inSeconds: 10, bpm: 120, grid: GRID },
    ];
    expect(placeCursor(11.1, clips, 100, "bar")).toBe(10.4);
    expect(placeCursor(99.9, clips, 100, "bar")).toBe(100);
    expect(stepCursor(10.4, 1, clips, 100, "bar")).toBe(12.4);
    expect(stepCursor(11, -1, clips, 100, "bar")).toBe(10.4);
  });

  it("goes by the beat in a song whose bars are not known, and by half seconds without a tempo", () => {
    const noGrid = { durationSeconds: 300, bpm: 120 };
    expect(placeSpan(61.2, noGrid, "bar")).toEqual(placeSpan(61.2, noGrid));
    expect(nudgeSpan(span(60, 16), 1, noGrid, "bar")).toEqual(span(60.5, 16));
    expect(trimTo(whole, "in", 33.1, { audioSeconds: 300.9, bpm: 120 }, "bar").inSeconds).toBe(33);
    const untimed = { durationSeconds: 300, bpm: null };
    expect(moveSpan(span(60, 16), 61.2, untimed, "bar")).toEqual(span(61, 16));
    expect([GRID, noGrid.bpm, null].map((beats) => stepText(beats, "bar"))).toEqual([
      "a bar",
      "a beat",
      "half a second",
    ]);
    expect(stepText(GRID)).toBe("a beat");
  });

  it("lays an effect on a beat where what plays has no bar line", () => {
    // From 60.9 to 62.3, between the bar lines at 60.4 and 62.4.
    const part = { ...song, durationSeconds: 62.3 };
    expect(placeSpan(61.5, part, "bar", 60.9)).toEqual(span(61.4, 0.9));
  });
});

describe("the snap setting", () => {
  const beats = DEFAULT_SNAP;
  const bars = snapChosen(beats, "bars");

  it("goes off and back on to what it was", () => {
    expect(snapToggled(bars)).toEqual({ mode: "off", last: "bars" });
    expect(snapToggled(snapToggled(bars))).toEqual(bars);
    expect(snapToggled(snapToggled(beats))).toEqual(beats);
    expect(snapToggled(snapChosen(bars, "off"))).toEqual(bars);
  });

  it("is turned round by Alt", () => {
    expect([snapFor(beats, false), snapFor(beats, true)]).toEqual(["beat", "free"]);
    expect([snapFor(bars, false), snapFor(bars, true)]).toEqual(["bar", "free"]);
    const off = snapToggled(bars);
    expect([snapFor(off, false), snapFor(off, true)]).toEqual(["free", "bar"]);
  });

  it("gives the arrow keys a bar only with bars", () => {
    expect([bars, beats, snapToggled(bars)].map(stepLineFor)).toEqual(["bar", "beat", "beat"]);
  });

  it("says what it is", () => {
    expect(SNAP_MODES.map(snapSentence)).toEqual(["Snap to bars.", "Snap to beats.", "Snap off."]);
  });
});

describe("snapping to a cue", () => {
  const placed = { itemId: "opus", title: "Opus", startSeconds: 100, inSeconds: 10, playedSeconds: 200 };
  const opus = { ...placed, cues: CUES, mixInSeconds: 0, mixOutSeconds: 0 };
  const still = { cursorSeconds: null, effects: [] };

  it("is offered to effects and to edges, before anything else at the same place", () => {
    expect(snapPoints(opus, still).slice(0, 3)).toEqual([
      { seconds: 0.397, text: "at cue 1" },
      { seconds: 32.41, text: "at cue 2" },
      { seconds: 64.4, text: "at cue 3" },
    ]);
    // The cursor has been put on cue 2: on the set's clock, and back again.
    const on = { cursorSeconds: 100 + 32.41 - 10, effects: [] };
    for (const points of [snapPoints(opus, on), edgeSnapPoints(opus, on)]) {
      expect(pointsNear(points, 32.4, 0.1).map(({ text }) => text)).toEqual([
        "at cue 2",
        "at the cursor",
      ]);
    }
    expect(edgeSnapPoints(placed, still)).toEqual([]);
  });

  it("wins over the beat beside it, and says so", () => {
    const trimmed: TrimSong = { audioSeconds: 300, bpm: 120, grid: GRID };
    const whole: Stretch = { inSeconds: 0, outSeconds: 300 };
    // Nearer to the beat at 32.4 than to the cue ten milliseconds after it.
    const near = pointsNear(edgeSnapPoints(opus, still), 32.38, snapReach(8, GRID));
    const { stretch, snap } = snapTrim(whole, "in", 32.38, trimmed, near);
    expect(stretch.inSeconds).toBe(32.41);
    expect(withSnap(trimReadout("in", stretch), snap?.text)).toBe(
      "in 0:32.4 · plays 4:27.6 · at cue 2",
    );
    // Freely, there is nothing near and nothing to be on.
    expect(snapTrim(whole, "in", 32.38, trimmed, [], "free").stretch.inSeconds).toBe(32.38);
  });

  it("takes either edge of an effect that is being moved", () => {
    const laid: EffectSong = {
      ...song,
      itemId: "opus",
      title: "Opus",
      trackId: "t",
      deck: "a",
      startSeconds: 0,
      inSeconds: 0,
      playedSeconds: 300,
    };
    const origin = { id: "e", setItemId: "opus", kind: "echo", ...span(40.4, 8) } as SetEffect;
    const near = (_: EffectSong, seconds: number) =>
      pointsNear(snapPoints({ ...opus, startSeconds: 0, inSeconds: 0 }, still), seconds, 0.3);
    const to = (seconds: number) =>
      dragged({ part: "body", origin, offsetSeconds: 0 }, { seconds, deck: "a" }, [laid], "opus", "beat", near);
    expect(to(32.3)).toMatchObject({ startSeconds: 32.41, snap: { text: "at cue 2" } });
    expect(to(56.3)).toMatchObject({ startSeconds: 56.4, snap: { text: "at cue 3" } });
  });
});

describe("coming in and going out at a cue", () => {
  const trimmed: TrimSong = { audioSeconds: 300, bpm: 120, grid: GRID };
  const at: Stretch = { inSeconds: 10, outSeconds: 100 };

  it("puts the end exactly there", () => {
    expect(trimToCue(at, "in", 32.41, trimmed)).toEqual({
      stretch: { inSeconds: 32.41, outSeconds: 100 },
    });
    expect(trimToCue(at, "out", 32.41, trimmed)).toEqual({
      stretch: { inSeconds: 10, outSeconds: 32.41 },
    });
    // Into what was trimmed off.
    expect(trimToCue(at, "in", 0.397, trimmed)).toEqual({
      stretch: { inSeconds: 0.397, outSeconds: 100 },
    });
  });

  it("says why it cannot where it cannot", () => {
    expect(trimToCue(at, "in", 10, trimmed)).toEqual({ reason: "already comes in here" });
    expect(trimToCue(at, "out", 100, trimmed)).toEqual({ reason: "already goes out here" });
    expect(trimToCue(at, "in", 100, trimmed)).toEqual({ reason: "it goes out before this" });
    expect(trimToCue(at, "in", 120, trimmed)).toEqual({ reason: "it goes out before this" });
    expect(trimToCue(at, "out", 4, trimmed)).toEqual({ reason: "it comes in after this" });
    expect(trimToCue(at, "in", 98.5, trimmed)).toEqual({ reason: "would leave less than one bar" });
    expect(trimToCue(at, "out", 11.5, trimmed)).toEqual({ reason: "would leave less than one bar" });
    expect(trimToCue(at, "out", 11.5, { audioSeconds: 300, bpm: null })).toEqual({
      reason: "would leave less than two seconds",
    });
    expect(trimToCue(at, "out", 301, trimmed)).toEqual({ reason: "later than the song is drawn" });
    // Exactly a bar is enough.
    expect(trimToCue(at, "in", 98, trimmed)).toHaveProperty("stretch");
  });
});

describe("the cursor over songs with grids and cues", () => {
  const clip = (title: string, startSeconds: number, over: Partial<CursorClip> = {}): CursorClip => ({
    title,
    startSeconds,
    durationSeconds: 100,
    inSeconds: 0,
    bpm: 120,
    grid: GRID,
    cues: CUES,
    ...over,
  });
  /** Strobe has its first ten seconds trimmed off, and cue 1 with them. */
  const CLIPS = [clip("Opus", 0), clip("Strobe", 90, { inSeconds: 10 })];
  const stops = cueStops(CLIPS);

  it("goes on the song's own beats", () => {
    expect(placeCursor(30.2, CLIPS, 190)).toBe(30.4);
    expect(stepCursor(30.4, 1, CLIPS, 190)).toBe(30.9);
    expect(stepCursor(30.4, -1, CLIPS, 190)).toBe(29.9);
    expect(stepCursor(0.4, -1, CLIPS, 190)).toBe(0);
  });

  it("goes from cue to cue across the songs, past the ones that are not played", () => {
    expect(stops.map(({ seconds, clip: { title } }) => [seconds, title])).toEqual([
      [0.397, "Opus"],
      [32.41, "Opus"],
      [64.4, "Opus"],
      [112.41, "Strobe"],
      [144.4, "Strobe"],
    ]);
    expect(nextCue(stops, 0, 1)?.seconds).toBe(0.397);
    expect(nextCue(stops, 64.4, 1)?.seconds).toBe(112.41);
    expect(nextCue(stops, 112.41, -1)?.seconds).toBe(64.4);
    expect(nextCue(stops, 144.4, 1)).toBeNull();
    expect(nextCue(stops, 0.397, -1)).toBeNull();
    expect(nextCue(cueStops([clip("Opus", 0, { cues: [] })]), 0, 1)).toBeNull();
  });

  it("goes back past the cue the playhead has only just reached", () => {
    // Taken to the one at 64.4, and half a second on since.
    expect(nextCue(stops, 64.9, -1, true)?.seconds).toBe(32.41);
    expect(nextCue(stops, 65.3, -1, true)?.seconds).toBe(32.41);
    // Longer ago than that it is the one to go back to, as Previous does.
    expect(nextCue(stops, 65.5, -1, true)?.seconds).toBe(64.4);
    // Standing still, it is where the DJ put it, however near that is.
    expect(nextCue(stops, 64.9, -1)?.seconds).toBe(64.4);
    // The first there is has none before it, and is still one to go back to.
    expect(nextCue(stops, 0.9, -1, true)?.seconds).toBe(0.397);
    expect(nextCue(stops, 0.397, -1, true)).toBeNull();
    // On from there nothing changes.
    expect(nextCue(stops, 64.3, 1, true)?.seconds).toBe(64.4);
  });

  it("makes one stop of several cues in one place", () => {
    const together = [cue(3, 20.4), cue(4, 20.4), cue(5, 20.4)];
    const [only, ...others] = cueStops([clip("Opus", 0, { cues: together })]);
    expect(others).toEqual([]);
    expect(only!.cues.map(({ pad }) => pad)).toEqual([3, 4, 5]);
  });

  it("is caught by a cue within reach of the pointer", () => {
    const reach = () => 0.3;
    expect(cueNear(stops, 32.2, reach)?.seconds).toBe(32.41);
    expect(cueNear(stops, 33, reach)).toBeNull();
  });

  it("says the song, the cue and the bar it is at", () => {
    expect(cursorSentence(30.4, CLIPS)).toBe("Cursor at 0:30.4, in Opus, bar 16 beat 1.");
    expect(cursorSentence(112.41, CLIPS)).toBe(
      "Cursor at 1:52.4, in Strobe, at cue 2, Drop, bar 17 beat 1.",
    );
    // A song with only a tempo is said as it always was.
    expect(cursorSentence(30.5, [clip("Opus", 0, { grid: null, cues: [] })])).toBe(
      "Cursor at 0:30.5, in Opus.",
    );
  });

  it("names the song whose cue it is on while two are on", () => {
    const over = [clip("Opus", 0, { cues: [cue(4, 95)] }), clip("Strobe", 90, { cues: [] })];
    expect(cursorSentence(95, over)).toMatch(/^Cursor at 1:35, in Opus, at cue 4, /);
  });
});

describe("a clip's cue marks", () => {
  const at = (...xs: number[]) => xs.map((x, index) => ({ cue: cue(index + 1, x), x }));

  it("have numbers on a wide clip, are ticks on a narrower one, and are not on a thin one", () => {
    const numbers = (width: number) => cueMarks(at(10, 60), width).map(({ number }) => number);
    expect(numbers(CUE_NUMBERS_CLIP)).toEqual(["1", "2"]);
    expect(numbers(CUE_NUMBERS_CLIP - 1)).toEqual([null, null]);
    expect(numbers(CUE_TICKS_CLIP)).toEqual([null, null]);
    expect(numbers(CUE_TICKS_CLIP - 1)).toEqual([]);
  });

  it("have a number only where there is room for it before the next, and on the clip", () => {
    expect(cueMarks(at(10, 18, 60, 395), 400).map(({ number }) => number)).toEqual([
      null,
      "2",
      "3",
      null,
    ]);
  });

  it("are one mark where there is nothing to see between them", () => {
    const [together, apart] = cueMarks(at(50, 50, 52, 90), 400);
    expect(together).toMatchObject({ x: 50, number: "1+" });
    expect(together!.cues.map(({ pad }) => pad)).toEqual([1, 2, 3]);
    expect(apart).toMatchObject({ x: 90, number: "4" });
  });
});
