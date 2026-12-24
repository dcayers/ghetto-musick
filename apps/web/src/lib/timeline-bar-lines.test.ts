import { describe, expect, it } from "vitest";

import { gridOf, handGrid, songGrid, type SongGrid } from "./song-grid.js";
import { barLines, barLinesText } from "./timeline-bar-lines.js";
import { LEAST_BAR_PX, LEAST_BEAT_PX, beatsShowFrom } from "./timeline-clip-face.js";
import { MAX_PX_PER_SECOND } from "./timeline-zoom.js";

const at = (bpm: number, firstBeatSeconds = 0.5): SongGrid =>
  songGrid([{ positionMs: firstBeatSeconds * 1000, bpm, beatsUntilNext: null }], bpm)!;

const grid = at(120);
const whole = { inSeconds: 0, durationSeconds: 60 };
/** Close enough for every bar, and not for the beats in one. */
const CLOSE = 8;
/** A set of twenty minutes or so, fitted into a window. */
const FITTED = 1;

type Weight = "beat" | "bar" | "wide";
interface Line {
  readonly x: number;
  readonly weight: Weight;
}

/** The layers as they are drawn: where each is, and every line there is on it. */
const read = (background: string | null) =>
  (background ?? "").split(/(?<=no-repeat), /).filter(Boolean).map((layer) => {
    const [, left, width] = /(-?[\d.]+)px 0 \/ ([\d.]+)px 100%/.exec(layer)!.map(Number);
    const [, from, to, next] = / ([\d.]+)px ([\d.]+)px, transparent [\d.]+px ([\d.]+)px/
      .exec(layer)!
      .map(Number) as [number, number, number, number];
    const weight: Weight = layer.includes("50%") ? "beat" : to - from > 1.5 ? "wide" : "bar";
    const lines: Line[] = [];
    for (let x = from; x < width!; x += next - from) lines.push({ x: left! + x, weight });
    return { left, width, lines, weight, apart: next - from };
  });

/** What is seen: one line where there are several at the same place, as strong as the strongest. */
function linesOf(background: string | null): Line[] {
  const seen: Line[] = [];
  const all = read(background).flatMap(({ lines }) => lines);
  const strength: Weight[] = ["wide", "bar", "beat"];
  all.sort((a, b) => strength.indexOf(a.weight) - strength.indexOf(b.weight));
  for (const line of all) {
    if (!seen.some(({ x }) => Math.abs(x - line.x) < 0.02)) seen.push(line);
  }
  return seen.sort((a, b) => a.x - b.x);
}

/** Which bar each line is at, from 0 for bar 1, by the song's own tempo. */
const barsAt = (bpm: number, firstBeatSeconds: number, pxPerSecond: number, inSeconds = 0) =>
  linesOf(barLines(at(bpm, firstBeatSeconds), { ...whole, inSeconds }, pxPerSecond)).map(
    ({ x, weight }) => ({
      bar: ((x / pxPerSecond + inSeconds - firstBeatSeconds) * bpm) / 240,
      weight,
    }),
  );

describe("the bar lines behind a waveform", () => {
  it("start at the song's first bar and are a bar apart", () => {
    const background = barLines(grid, whole, CLOSE);
    const [bars, wide, ...others] = read(background);
    expect(others).toEqual([]);
    expect(bars).toMatchObject({ weight: "bar", left: 0, width: 480, apart: 16 });
    // A wide one at bar 1, and at bar 17.
    expect(wide).toMatchObject({ weight: "wide", left: 0, width: 480, apart: 16 * 16 });
    const lines = linesOf(background);
    expect(lines.slice(0, 3)).toEqual([
      { x: 4, weight: "wide" },
      { x: 20, weight: "bar" },
      { x: 36, weight: "bar" },
    ]);
    expect(lines).toHaveLength(30);
  });

  it("stay on the music when the song is trimmed", () => {
    // Bars at 0.5, 2.5, 4.5: with three seconds off, the first is at 1.5.
    const trimmed = { inSeconds: 3, durationSeconds: 57 };
    expect(linesOf(barLines(grid, trimmed, CLOSE))[0]!.x).toBe(12);
    // In a box that starts a pixel into the clip, a pixel sooner.
    expect(linesOf(barLines(grid, trimmed, CLOSE, 1))[0]!.x).toBe(11);
  });

  it("are not drawn where the bars are not known", () => {
    expect(barLines(songGrid([], 120), whole, CLOSE)).toBeNull();
    expect(barLines(null, whole, CLOSE)).toBeNull();
    expect(barLinesText(songGrid([], 120), whole, CLOSE)).toBeNull();
    expect(barLinesText(null, whole, CLOSE)).toBeNull();
  });
});

describe("the bar lines of a song whose bars are narrow", () => {
  it.each([
    [120, CLOSE, 1],
    [144, CLOSE, 2],
    [174, CLOSE, 2],
    [250, CLOSE, 2],
    [120, FITTED, 8],
    [144, FITTED, 16],
    [174, FITTED, 16],
    [250, FITTED, 16],
  ])("at %i BPM and %i pixels a second are %i bars apart", (bpm, pxPerSecond, apart) => {
    // The first beat of bar 1 is not at the start of the audio.
    for (const inSeconds of [0, 17.3]) {
      const lines = barsAt(bpm, 0.42, pxPerSecond, inSeconds);
      expect(lines.length).toBeGreaterThan(1);
      for (const [index, { bar, weight }] of lines.entries()) {
        // On that bar, counted from bar 1, whatever is trimmed away.
        const nearest = Math.round(bar / apart) * apart;
        expect(bar).toBeCloseTo(nearest, 2);
        expect(weight).toBe(nearest % 16 === 0 ? "wide" : "bar");
        if (index > 0) expect(bar - lines[index - 1]!.bar).toBeCloseTo(apart, 2);
      }
    }
    // As many as there is room for, and no fewer.
    const barPx = (240 / bpm) * pxPerSecond;
    expect(barPx * apart).toBeGreaterThanOrEqual(LEAST_BAR_PX);
    if (apart > 1) expect((barPx * apart) / 2).toBeLessThan(LEAST_BAR_PX);
  });

  it("thin out as the timeline is zoomed out, and those that stay do not move", () => {
    const every = (pxPerSecond: number) =>
      barsAt(174, 0.42, pxPerSecond).map(({ bar }) => Math.round(bar));
    for (const [closer, further] of [[20, 8], [8, 4], [4, 2], [2, 1]] as const) {
      const before = every(closer);
      const after = every(further);
      expect(after.length).toBeLessThan(before.length);
      expect(before).toEqual(expect.arrayContaining(after));
    }
    expect(read(barLines(grid, whole, 7))[0]!.apart).toBeCloseTo(14);
    expect(read(barLines(grid, whole, 6.9))[0]!.apart).toBeCloseTo(27.6);
  });

  it("are left out only where there is not one on the clip", () => {
    // From just after bar 1 to just before bar 17.
    const between = { inSeconds: 1, durationSeconds: 30 };
    expect(linesOf(barLines(grid, between, 0.5))).toEqual([]);
    expect(barLines(grid, whole, 0)).toBeNull();
  });
});

describe("the bar lines of a song that changes tempo", () => {
  const two = songGrid(
    [
      { positionMs: 500, bpm: 120, beatsUntilNext: 10 },
      { positionMs: 5500, bpm: 60, beatsUntilNext: null },
    ],
    120,
  )!;

  it("are a layer for each tempo, each with its own bars", () => {
    const background = barLines(two, whole, CLOSE);
    const [first, , second] = read(background);
    expect(first).toMatchObject({ weight: "bar", left: 0, width: 44 });
    expect(first!.lines.map(({ x }) => x)).toEqual([4, 20, 36]);
    // Its first beat is the third of a bar, so its first bar line is two on.
    expect(second).toMatchObject({ weight: "bar", left: 44, width: 436 });
    expect(second!.lines.slice(0, 3).map(({ x }) => x)).toEqual([60, 92, 124]);
    // The count goes on: that line is bar 4, and bar 17 is the next wide one.
    const after = linesOf(background).filter(({ x }) => x >= 44);
    expect(after.findIndex(({ weight }) => weight === "wide")).toBe(13);
  });

  it("are for the same bars all along the clip, by the tempo with the narrowest", () => {
    // Bars of 13.7 pixels, and then of 14.2.
    const drifting = songGrid(
      [
        { positionMs: 500, bpm: 140, beatsUntilNext: 64 },
        { positionMs: 500 + (64 * 60_000) / 140, bpm: 135, beatsUntilNext: null },
      ],
      140,
    )!;
    const background = barLines(drifting, whole, CLOSE);
    const slowFrom = Math.round((0.5 + (64 * 60) / 140) * CLOSE);
    const fast = linesOf(background).filter(({ x }) => x < slowFrom);
    const slow = linesOf(background).filter(({ x }) => x >= slowFrom);
    expect(fast).toHaveLength(8);
    expect(slow[1]!.x - slow[0]!.x).toBeCloseTo((2 * 240 * CLOSE) / 135, 2);
    // The change is at bar 17, which is a wide line there too.
    expect(slow[0]!.weight).toBe("wide");
    expect(barLinesText(drifting, whole, CLOSE)).toMatch(/^A line every 2 bars/);
    // Only the slower part is on this one.
    expect(barLinesText(drifting, { inSeconds: 40, durationSeconds: 20 }, CLOSE)).toMatch(
      /^A line every bar/,
    );
  });

  it("do not thin out for a beat between two markers that are a hair out", () => {
    const slipped = songGrid(
      [
        { positionMs: 500, bpm: 120, beatsUntilNext: 16 },
        { positionMs: 8500, bpm: 6000, beatsUntilNext: 1 },
        { positionMs: 8510, bpm: 120, beatsUntilNext: null },
      ],
      120,
    )!;
    expect(barLinesText(slipped, whole, CLOSE)).toMatch(/^A line every bar/);
    const lines = linesOf(barLines(slipped, whole, CLOSE));
    expect(lines.length).toBeGreaterThan(28);
  });

  it("are whole at every change of tempo, and where an edge lands", () => {
    // As a drummer plays: a marker at every bar, none of them on a whole pixel.
    const markers = Array.from({ length: 40 }, (_, index) => ({
      positionMs: 311.7 + index * 1935.48 + 9 * Math.sin(index * 2.4),
      bpm: 124,
      beatsUntilNext: index === 39 ? null : 4,
    }));
    const played = songGrid(markers, 124)!;
    for (const inSeconds of [0, 7.31]) {
      const clip = { inSeconds, durationSeconds: 80 - inSeconds };
      for (const pxPerSecond of [8, 18, 27, 40.5, 60, MAX_PX_PER_SECOND]) {
        const layers = read(barLines(played, clip, pxPerSecond));
        for (const { positionMs } of markers) {
          const x = (positionMs / 1000 - inSeconds) * pxPerSecond;
          if (x < 0) continue;
          // How much of the pixel that starts there is drawn, in its own layer.
          const seen = layers.flatMap(({ left, width, lines }) =>
            lines
              .filter((line) => Math.abs(line.x - x) < 0.02)
              .map((line) => Math.min(1, left! + width! - line.x)),
          );
          expect(Math.max(0, ...seen)).toBeCloseTo(1, 1);
        }
      }
    }
  });

  it("are left out when there is a marker at every bar", () => {
    const markers = Array.from({ length: 70 }, (_, index) => ({
      positionMs: index * 2000,
      bpm: 120,
      beatsUntilNext: index === 69 ? null : 4,
    }));
    const long = { inSeconds: 0, durationSeconds: 140 };
    expect(barLines(songGrid(markers, 120), long, CLOSE)).toBeNull();
    // Half as many are on a shorter clip, and those are thinned out together.
    const lines = linesOf(barLines(songGrid(markers, 120), whole, FITTED));
    expect(lines.map(({ x }) => x)).toEqual([0, 16, 32, 48]);
    // And as close as it zooms, there is not one too many of them in a window.
    expect(barLines(songGrid(markers, 120), long, MAX_PX_PER_SECOND)).not.toBeNull();
  });
});

describe("the beat lines, once there is room for them", () => {
  const closest = (from: number, to: number, song: SongGrid | null = grid) =>
    barLines(song, whole, MAX_PX_PER_SECOND, 0, { from, to });

  it("are between the bar lines and fainter, with the wide ones still the strongest", () => {
    // Bar 16, and into bar 17, at 32.5 seconds in.
    const from = 30.4 * MAX_PX_PER_SECOND;
    const lines = linesOf(closest(from, from + 3 * MAX_PX_PER_SECOND));
    expect(lines.map(({ weight }) => weight)).toEqual([
      "bar",
      "beat",
      "beat",
      "beat",
      "wide",
      "beat",
    ]);
    for (const [index, { x }] of lines.entries()) {
      expect((x + from) / MAX_PX_PER_SECOND).toBeCloseTo(30.5 + index / 2, 2);
    }
  });

  it("come all at once, and leave the bars where they were", () => {
    for (const bpm of [90, 120, 174]) {
      const weights = (pxPerSecond: number) =>
        new Set(linesOf(barLines(at(bpm), whole, pxPerSecond)).map(({ weight }) => weight));
      expect(weights(beatsShowFrom(bpm) - 0.1)).toEqual(new Set(["bar", "wide"]));
      expect(weights(beatsShowFrom(bpm) + 0.1)).toEqual(new Set(["bar", "wide", "beat"]));
      expect(beatsShowFrom(bpm)).toBeLessThan(MAX_PX_PER_SECOND);
      expect((60 / bpm) * beatsShowFrom(bpm)).toBeCloseTo(LEAST_BEAT_PX);
    }
  });

  it("are the same lines whichever part of the clip is drawn", () => {
    const px = MAX_PX_PER_SECOND;
    const all = linesOf(barLines(at(133, 0.42), whole, px)).map(({ x, weight }) => ({ x, weight }));
    for (const from of [0, 512, 2048, 3584]) {
      const to = Math.min(from + 1000, whole.durationSeconds * px);
      const part = linesOf(barLines(at(133, 0.42), whole, px, 0, { from, to }));
      const there = all.filter(({ x }) => x >= from && x < to);
      expect(part).toHaveLength(there.length);
      for (const [index, { x, weight }] of part.entries()) {
        expect(x + from).toBeCloseTo(there[index]!.x, 1);
        expect(weight).toBe(there[index]!.weight);
      }
    }
  });

  it("are few layers of one line each, however long the clip is", () => {
    const hour = { inSeconds: 0, durationSeconds: 3600 };
    const background = barLines(grid, hour, MAX_PX_PER_SECOND, 0, { from: 100_000, to: 102_000 })!;
    expect(read(background)).toHaveLength(3);
    expect(background.length).toBeLessThan(700);
  });

  it("are all there is for a song with a tempo and no grid, and only once they fit", () => {
    const counted = gridOf(120);
    expect(barLines(counted, whole, CLOSE)).toBeNull();
    expect(barLinesText(counted, whole, CLOSE)).toBeNull();
    const lines = linesOf(closest(0, 200, counted));
    expect(lines.map(({ x }) => x)).toEqual([0, 36, 72, 108, 144, 180]);
    // Which of them starts a bar is not known, and not guessed.
    expect(new Set(lines.map(({ weight }) => weight))).toEqual(new Set(["beat"]));
    expect(barLinesText(counted, whole, MAX_PX_PER_SECOND)).toBe("A faint line every beat");
    expect(closest(0, 200, gridOf(null))).toBeNull();
  });

  it("are asked for by name where the DJ set the first beat, as the bars are", () => {
    const hand = handGrid(120, 0.5)!;
    expect(closest(0, 200, hand)).toBeNull();
    expect(closest(0, 200, { ...hand, isRead: true })).toBe(closest(0, 200));
  });
});

describe("what the clip says of its lines", () => {
  it("is how far apart they are, and which are the wide ones", () => {
    const said = (bpm: number, pxPerSecond: number) => barLinesText(at(bpm), whole, pxPerSecond);
    expect(said(120, CLOSE)).toBe("A line every bar, a wider one every 16");
    expect(said(174, CLOSE)).toBe("A line every 2 bars, a wider one every 16");
    expect(said(120, FITTED)).toBe("A line every 8 bars, a wider one every 16");
    expect(said(174, FITTED)).toBe("A line every 16 bars");
    expect(said(174, 0.4)).toBe("A line every 32 bars");
    expect(said(120, MAX_PX_PER_SECOND)).toBe(
      "A faint line every beat, a line every bar, a wider one every 16",
    );
  });
});
