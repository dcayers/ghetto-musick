import { describe, expect, it } from "vitest";

import { songGrid, type SongGrid } from "./song-grid.js";
import { barLines, barLinesText } from "./timeline-bar-lines.js";
import { LEAST_BAR_PX } from "./timeline-clip-face.js";

const at = (bpm: number, firstBeatSeconds = 0.5): SongGrid =>
  songGrid([{ positionMs: firstBeatSeconds * 1000, bpm, beatsUntilNext: null }], bpm)!;

const grid = at(120);
const whole = { inSeconds: 0, durationSeconds: 60 };
/** As close as the timeline zooms. */
const CLOSEST = 8;
/** A set of twenty minutes or so, fitted into a window. */
const FITTED = 1;

/** The layers as they are drawn: where each is, and every line there is on it. */
const read = (background: string | null) =>
  (background ?? "").split(/(?<=no-repeat), /).filter(Boolean).map((layer) => {
    const [, left, width] = /(-?[\d.]+)px 0 \/ ([\d.]+)px 100%/.exec(layer)!.map(Number);
    const stops = [
      ...layer.matchAll(/bar-line\) ([\d.]+)px ([\d.]+)px, transparent [\d.]+px ([\d.]+)px/g),
    ].map(([, from, to, next]) => ({ from: Number(from), to: Number(to), next: Number(next) }));
    const period = stops.at(-1)!.next - stops[0]!.from;
    const lines = [];
    for (let by = 0; stops[0]!.from + by < width!; by += period) {
      for (const { from, to } of stops) {
        if (from + by < width!) lines.push({ x: left! + from + by, wide: to - from > 1.5 });
      }
    }
    return { left, width, lines, apart: stops[0]!.next - stops[0]!.from };
  });
const linesOf = (background: string | null) => read(background).flatMap(({ lines }) => lines);

/** Which bar each line is at, from 0 for bar 1, by the song's own tempo. */
const barsAt = (bpm: number, firstBeatSeconds: number, pxPerSecond: number, inSeconds = 0) =>
  linesOf(barLines(at(bpm, firstBeatSeconds), { ...whole, inSeconds }, pxPerSecond)).map(
    ({ x, wide }) => ({
      bar: ((x / pxPerSecond + inSeconds - firstBeatSeconds) * bpm) / 240,
      wide,
    }),
  );

describe("the bar lines behind a waveform", () => {
  it("start at the song's first bar and are a bar apart", () => {
    const [layer, ...others] = read(barLines(grid, whole, CLOSEST));
    expect(others).toEqual([]);
    expect(layer).toMatchObject({ left: 0, width: 480, apart: 16 });
    expect(layer!.lines.slice(0, 3).map(({ x }) => x)).toEqual([4, 20, 36]);
    expect(layer!.lines).toHaveLength(30);
  });

  it("stay on the music when the song is trimmed", () => {
    // Bars at 0.5, 2.5, 4.5: with three seconds off, the first is at 1.5.
    const trimmed = { inSeconds: 3, durationSeconds: 57 };
    expect(linesOf(barLines(grid, trimmed, CLOSEST))[0]!.x).toBe(12);
    // In a box that starts a pixel into the clip, a pixel sooner.
    expect(linesOf(barLines(grid, trimmed, CLOSEST, 1))[0]!.x).toBe(11);
  });

  it("are not drawn where the bars are not known", () => {
    expect(barLines(songGrid([], 120), whole, CLOSEST)).toBeNull();
    expect(barLines(null, whole, CLOSEST)).toBeNull();
    expect(barLinesText(songGrid([], 120), whole, CLOSEST)).toBeNull();
    expect(barLinesText(null, whole, CLOSEST)).toBeNull();
  });
});

describe("the bar lines of a song whose bars are narrow", () => {
  it.each([
    [120, CLOSEST, 1],
    [144, CLOSEST, 2],
    [174, CLOSEST, 2],
    [250, CLOSEST, 2],
    [120, FITTED, 8],
    [144, FITTED, 16],
    [174, FITTED, 16],
    [250, FITTED, 16],
  ])("at %i BPM and %i pixels a second are %i bars apart", (bpm, pxPerSecond, apart) => {
    // The first beat of bar 1 is not at the start of the audio.
    for (const inSeconds of [0, 17.3]) {
      const lines = barsAt(bpm, 0.42, pxPerSecond, inSeconds);
      expect(lines.length).toBeGreaterThan(1);
      for (const [index, { bar, wide }] of lines.entries()) {
        // On that bar, counted from bar 1, whatever is trimmed away.
        const nearest = Math.round(bar / apart) * apart;
        expect(bar).toBeCloseTo(nearest, 2);
        expect(wide).toBe(nearest % 16 === 0);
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
    const [first, second, ...others] = read(barLines(two, whole, CLOSEST));
    expect(others).toEqual([]);
    expect(first).toMatchObject({ left: 0, width: 44 });
    expect(first!.lines.map(({ x }) => x)).toEqual([4, 20, 36]);
    // Its first beat is the third of a bar, so its first bar line is two on.
    expect(second).toMatchObject({ left: 44, width: 436 });
    expect(second!.lines.slice(0, 3).map(({ x }) => x)).toEqual([60, 92, 124]);
    // The count goes on: that line is bar 4, and bar 17 is the next wide one.
    expect(second!.lines.findIndex(({ wide }) => wide)).toBe(13);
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
    const [fast, slow] = read(barLines(drifting, whole, CLOSEST));
    expect(fast!.lines).toHaveLength(8);
    expect(slow!.lines[1]!.x - slow!.lines[0]!.x).toBeCloseTo((2 * 240 * CLOSEST) / 135, 2);
    // The change is at bar 17, which is a wide line there too.
    expect(slow!.lines[0]!.wide).toBe(true);
    expect(barLinesText(drifting, whole, CLOSEST)).toMatch(/^A line every 2 bars/);
    // Only the slower part is on this one.
    expect(barLinesText(drifting, { inSeconds: 40, durationSeconds: 20 }, CLOSEST)).toMatch(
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
    expect(barLinesText(slipped, whole, CLOSEST)).toMatch(/^A line every bar/);
    const lines = linesOf(barLines(slipped, whole, CLOSEST));
    expect(lines.length).toBeGreaterThan(28);
  });

  it("are left out when there is a marker at every bar", () => {
    const markers = Array.from({ length: 70 }, (_, index) => ({
      positionMs: index * 2000,
      bpm: 120,
      beatsUntilNext: index === 69 ? null : 4,
    }));
    const long = { inSeconds: 0, durationSeconds: 140 };
    expect(barLines(songGrid(markers, 120), long, CLOSEST)).toBeNull();
    // Half as many are on a shorter clip, and those are thinned out together.
    const lines = linesOf(barLines(songGrid(markers, 120), whole, FITTED));
    expect(lines.map(({ x }) => x)).toEqual([0, 16, 32, 48]);
  });
});

describe("what the clip says of its lines", () => {
  it("is how far apart they are, and which are the wide ones", () => {
    const said = (bpm: number, pxPerSecond: number) => barLinesText(at(bpm), whole, pxPerSecond);
    expect(said(120, CLOSEST)).toBe("A line every bar, a wider one every 16");
    expect(said(174, CLOSEST)).toBe("A line every 2 bars, a wider one every 16");
    expect(said(120, FITTED)).toBe("A line every 8 bars, a wider one every 16");
    expect(said(174, FITTED)).toBe("A line every 16 bars");
    expect(said(174, 0.4)).toBe("A line every 32 bars");
  });
});
