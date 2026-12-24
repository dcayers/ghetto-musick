import { describe, expect, it } from "vitest";

import {
  DEFAULT_PARAMS,
  barsText,
  drawnSpan,
  effectDetail,
  effectLine,
  growSpan,
  isEffectKind,
  moveSpan,
  nudgeSpan,
  placeSpan,
  plannedOnlyReason,
  snapStep,
  songAt,
  spanAfter,
  spanReadout,
  spanText,
  stackRows,
  stretchSpan,
  type EffectSettings,
} from "./set-effects.js";

/** 120 BPM: a beat is half a second and a bar is two. */
const song = { durationSeconds: 300, bpm: 120 };
const unknown = { durationSeconds: 300, bpm: null };
/** A beat that is not a whole number of milliseconds: 0.46875 s. */
const at128 = { durationSeconds: 300, bpm: 128 };
const span = (startSeconds: number, durationSeconds: number) => ({ startSeconds, durationSeconds });

describe("where a new clip goes", () => {
  it("snaps to the nearest beat and runs eight bars", () => {
    expect(placeSpan(60.2, song)).toEqual(span(60, 16));
    expect(placeSpan(60.3, song)).toEqual(span(60.5, 16));
  });

  it("snaps to half seconds and runs fifteen when the tempo is not known", () => {
    expect(snapStep(null)).toBe(0.5);
    expect(placeSpan(10.3, unknown)).toEqual(span(10.5, 15));
    // A tempo of nothing is a tempo that is not known.
    expect(placeSpan(10.3, { ...unknown, bpm: 0 })).toEqual(span(10.5, 15));
  });

  it("goes exactly where it is put when it is placed freely, to the millisecond", () => {
    expect(placeSpan(60.23456, song, true)).toEqual(span(60.235, 16));
  });

  it("is cut short where the song ends", () => {
    expect(placeSpan(295, song)).toEqual(span(295, 5));
  });

  it("keeps a beat of the song when it is dropped on its very end or past it", () => {
    expect(placeSpan(300, song)).toEqual(span(299.5, 0.5));
    expect(placeSpan(900, song)).toEqual(span(299.5, 0.5));
    // The end of this song is not on a beat; the last whole one is used.
    const { startSeconds, durationSeconds } = placeSpan(999, { durationSeconds: 100, bpm: 128 });
    expect(startSeconds).toBeCloseTo(Math.floor(99.53125 / 0.46875) * 0.46875, 2);
    expect(startSeconds + durationSeconds).toBeLessThanOrEqual(100);
  });

  it("starts at the beginning when it is dropped before it", () => {
    expect(placeSpan(-4, song)).toEqual(span(0, 16));
  });

  it("fits inside a song shorter than a beat", () => {
    expect(placeSpan(3, { durationSeconds: 0.3, bpm: 120 })).toEqual(span(0, 0.3));
  });
});

describe("moving a clip", () => {
  it("snaps its start and keeps its length", () => {
    expect(moveSpan(span(60, 16), 70.2, song)).toEqual(span(70, 16));
    expect(moveSpan(span(60, 16), 70.2, song, true)).toEqual(span(70.2, 16));
  });

  it("stops where its end meets the end of the song, and at the beginning", () => {
    expect(moveSpan(span(60, 16), 299, song)).toEqual(span(284, 16));
    expect(moveSpan(span(60, 16), -20, song)).toEqual(span(0, 16));
  });

  it("is cut to fit a shorter song", () => {
    expect(moveSpan(span(60, 16), 8, { durationSeconds: 10, bpm: 120 })).toEqual(span(0, 10));
  });

  it("is nudged to the next beat, from between two as well as from one", () => {
    expect(nudgeSpan(span(60, 16), 1, song)).toEqual(span(60.5, 16));
    expect(nudgeSpan(span(60, 16), -1, song)).toEqual(span(59.5, 16));
    expect(nudgeSpan(span(60.2, 16), 1, song)).toEqual(span(60.5, 16));
    expect(nudgeSpan(span(60.2, 16), -1, song)).toEqual(span(60, 16));
  });

  it("does not stick on a beat that is not a whole number of milliseconds", () => {
    let at = span(0, 15);
    for (let beat = 1; beat <= 64; beat += 1) {
      at = nudgeSpan(at, 1, at128)!;
      expect(at.startSeconds).toBeCloseTo(beat * 0.46875, 2);
    }
    for (let beat = 63; beat >= 0; beat -= 1) {
      at = nudgeSpan(at, -1, at128)!;
      expect(at.startSeconds).toBeCloseTo(beat * 0.46875, 2);
    }
  });

  it("says there is nowhere to go at either end", () => {
    expect(nudgeSpan(span(0, 16), -1, song)).toBeNull();
    expect(nudgeSpan(span(284, 16), 1, song)).toBeNull();
  });
});

describe("stretching a clip", () => {
  it("moves one edge to a beat and leaves the other where it was", () => {
    expect(stretchSpan(span(60, 16), "end", 80.2, song)).toEqual(span(60, 20));
    expect(stretchSpan(span(60, 16), "start", 50.2, song)).toEqual(span(50, 26));
    expect(stretchSpan(span(60, 16), "end", 80.2, song, true)).toEqual(span(60, 20.2));
  });

  it("cannot leave the song", () => {
    expect(stretchSpan(span(290, 5), "end", 400, song)).toEqual(span(290, 10));
    expect(stretchSpan(span(10, 5), "start", -30, song)).toEqual(span(0, 15));
  });

  it("cannot be pulled inside out", () => {
    expect(stretchSpan(span(60, 16), "end", 20, song)).toEqual(span(60, 0.5));
    expect(stretchSpan(span(60, 16), "start", 200, song)).toEqual(span(75.5, 0.5));
  });

  it("grows and shrinks by a beat from the keyboard, down to one", () => {
    expect(growSpan(span(60, 16), 1, song)).toEqual(span(60, 16.5));
    expect(growSpan(span(60, 16), -1, song)).toEqual(span(60, 15.5));
    expect(growSpan(span(60, 0.5), -1, song)).toBeNull();
    expect(growSpan(span(284, 16), 1, song)).toBeNull();
  });

  it("never sends an end past the song's, whatever the rounding does", () => {
    const odd = { durationSeconds: 187.3337, bpm: 174 };
    for (const edge of ["start", "end"] as const) {
      const next = stretchSpan(span(170.0005, 9), edge, 999, odd);
      expect(next.startSeconds + next.durationSeconds).toBeLessThanOrEqual(odd.durationSeconds);
      expect(next.durationSeconds).toBeGreaterThan(0);
    }
  });
});

describe("a clip that hangs past the end of its song", () => {
  const hanging = span(290, 40);

  it("is drawn to the end and says it is cut", () => {
    expect(drawnSpan(hanging, 300)).toEqual({ startSeconds: 290, endSeconds: 300, isCut: true });
    expect(drawnSpan(span(320, 10), 300)).toEqual({
      startSeconds: 300,
      endSeconds: 300,
      isCut: true,
    });
  });

  it("is not called cut for the part of a second the library rounds off", () => {
    expect(drawnSpan(span(290, 10.7), 300).isCut).toBe(false);
  });

  it("is pulled from the edge that is drawn, and is inside the song afterwards", () => {
    expect(stretchSpan(hanging, "end", 298, song)).toEqual(span(290, 8));
    expect(stretchSpan(hanging, "start", 280, song)).toEqual(span(280, 20));
    expect(moveSpan(hanging, 200, song)).toEqual(span(200, 40));
    expect(growSpan(hanging, -1, song)).toEqual(span(290, 9.5));
  });
});

describe("a copy straight after a clip", () => {
  it("starts where the clip ends and is as long", () => {
    expect(spanAfter(span(60, 16), song)).toEqual(span(76, 16));
  });

  it("is cut short by the end of the song, and refused when there is no room", () => {
    expect(spanAfter(span(280, 16), song)).toEqual(span(296, 4));
    expect(spanAfter(span(284, 16), song)).toBeNull();
  });
});

describe("which song a drop is for", () => {
  // The second song comes in on the other deck while the first is playing.
  const songs = [
    { itemId: "one", deck: "a" as const, startSeconds: 0, durationSeconds: 300 },
    { itemId: "two", deck: "b" as const, startSeconds: 270, durationSeconds: 300 },
    { itemId: "three", deck: "a" as const, startSeconds: 540, durationSeconds: 300 },
  ];

  it("tells two songs that play at once apart by the deck", () => {
    expect(songAt(songs, "a", 280)?.itemId).toBe("one");
    expect(songAt(songs, "b", 280)?.itemId).toBe("two");
  });

  it("is none in the space between two songs on a deck", () => {
    expect(songAt(songs, "a", 400)).toBeNull();
    expect(songAt(songs, "b", 100)).toBeNull();
  });

  it("reaches a little past a song's ends, to the nearer one", () => {
    expect(songAt(songs, "a", 305, 10)?.itemId).toBe("one");
    expect(songAt(songs, "a", 535, 300)?.itemId).toBe("three");
    expect(songAt(songs, "a", 320, 10)).toBeNull();
  });
});

describe("rows", () => {
  const box = (x: number, width: number) => ({ x, width });

  it("puts clips that do not touch on one row", () => {
    expect(stackRows([box(0, 10), box(10, 10), box(40, 5)])).toEqual({ rows: [0, 0, 0], count: 1 });
  });

  it("gives each of three that overlap a row of its own", () => {
    expect(stackRows([box(0, 100), box(20, 100), box(40, 100)])).toEqual({
      rows: [0, 1, 2],
      count: 3,
    });
  });

  it("fills a gap on a row above before starting another", () => {
    expect(stackRows([box(0, 50), box(20, 50), box(60, 50)])).toEqual({ rows: [0, 1, 0], count: 2 });
  });

  it("leaves the older clip where it is when a newer one is dragged across it", () => {
    for (const x of [0, 30, 60, 90, 120]) {
      expect(stackRows([box(60, 40), box(x, 40)]).rows[0]).toBe(0);
    }
  });

  it("has none for an empty lane", () => {
    expect(stackRows([])).toEqual({ rows: [], count: 0 });
  });
});

describe("what a clip says", () => {
  const filter = (mode: "highpass" | "lowpass", from: number, to: number): EffectSettings => ({
    kind: "filter",
    params: { mode, from, to },
  });
  const eq = (lowDb: number, midDb: number, highDb: number): EffectSettings => ({
    kind: "eq",
    params: { lowDb, midDb, highDb },
  });
  const level = (from: number, to: number): EffectSettings => ({
    kind: "gain",
    params: { from, to },
  });

  it.each<[EffectSettings, string]>([
    [filter("highpass", 0, 0.7), "High-pass closing"],
    [filter("highpass", 1, 0), "High-pass opening"],
    [filter("lowpass", 0.4, 0.4), "Low-pass at 40%"],
    [{ kind: "echo", params: DEFAULT_PARAMS.echo }, "Echo ½ beat"],
    [{ kind: "echo", params: { beats: 1, feedback: 0, mix: 1 } }, "Echo 1 beat"],
    [{ kind: "reverb", params: DEFAULT_PARAMS.reverb }, "Reverb 2.5 s tail"],
    [{ kind: "eq", params: DEFAULT_PARAMS.eq }, "Bass out"],
    [eq(-26, -26, 0), "Bass and mids out"],
    [eq(-26, 0, 3), "Bass out, highs +3 dB"],
    [eq(0, -4.5, 0), "Mids −4.5 dB"],
    [eq(0, 0, 0), "EQ flat"],
    [{ kind: "gain", params: DEFAULT_PARAMS.gain }, "Fade out"],
    [level(0, 1), "Fade in"],
    [level(1, 0.5), "Level down to 50%"],
    [level(1, 1.2), "Level up to 120%"],
    [level(0.8, 0.8), "Level at 80%"],
  ])("%o is %s", (effect, line) => {
    expect(effectLine(effect)).toBe(line);
  });

  it("does not repeat the kind beside the kind", () => {
    expect(effectDetail({ kind: "echo", params: DEFAULT_PARAMS.echo })).toBe("½ beat");
    expect(effectDetail(eq(0, 0, 0))).toBe("Flat");
  });

  it("gives its place in bars when it can count them", () => {
    expect(spanText(span(60, 16), 120)).toBe("1:00, 8 bars");
    expect(spanText(span(60, 15), null)).toBe("1:00, 0:15 long");
    expect(spanText(span(60.5, 0.5), 120)).toBe("1:00.5, 1 beat");
  });

  it("counts bars and beats while it is dragged, and only seconds without a tempo", () => {
    expect(spanReadout(span(60.5, 16), 120)).toBe("1:00.5 · 30¼ bars in · 8 bars long");
    expect(spanReadout(span(0, 1), 120)).toBe("0:00 · 0 bars in · 2 beats long");
    expect(spanReadout(span(60, 15), null)).toBe("1:00 · 0:15 long");
  });

  it.each([
    [0.5, "1 beat"],
    [2, "1 bar"],
    [2.5, "1¼ bars"],
    [2.2, "1.1 bars"],
    [0.7, "1.4 beats"],
    [16, "8 bars"],
  ])("reads %d seconds at 120 BPM as %s", (seconds, text) => {
    expect(barsText(seconds, 120)).toBe(text);
  });

  it("still finds the beat in a time that was stored to the millisecond", () => {
    // A beat is 0.46875 s at 128 BPM, and the third of them is kept as 1.406.
    expect(barsText(1.406, 128)).toBe("3 beats");
  });

  it("knows its own kinds from anything else that is dropped", () => {
    expect(isEffectKind("gain")).toBe(true);
    expect(isEffectKind("blend")).toBe(false);
  });
});

describe("what will be heard", () => {
  it("has nothing to say about a song played from a file here", () => {
    expect(plannedOnlyReason("Strobe", "file")).toBeNull();
  });

  it("says why for a song Spotify plays, and for one nothing plays", () => {
    expect(plannedOnlyReason("Losing It", "spotify")).toBe(
      "Planned only: Spotify plays Losing It, and its sound cannot be changed",
    );
    expect(plannedOnlyReason("Losing It", null, "its file is missing")).toBe(
      "Planned only: Play cannot sound this. Losing It: its file is missing",
    );
  });
});
