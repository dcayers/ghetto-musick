import { describe, it, expect } from "vitest";
import { parseBeatGrid } from "./beatgrid.js";
import { buildBeatGridPayload } from "./audio-fixtures.js";

/**
 * `Serato BeatGrid` — ADR-0010 §2.
 *
 * The first fixture is not built by this package: it is the fifteen bytes the
 * format's community write-up gives as its example, which is the one grid
 * here that was not written from our own reading of the layout. The numbers
 * in the second come from a file Serato DJ Pro had analysed.
 */

describe("parseBeatGrid", () => {
  it("reads the documented example: one marker, 115 BPM", () => {
    const example = Uint8Array.of(
      0x01, 0x00, // version
      0x00, 0x00, 0x00, 0x01, // one marker
      0x3e, 0x9c, 0x28, 0x38, // position, seconds
      0x42, 0xe6, 0x00, 0x00, // BPM
      0x37, // footer
    );

    const grid = parseBeatGrid(example);

    expect(grid).toHaveLength(1);
    expect(grid![0]!.bpm).toBe(115);
    expect(grid![0]!.positionMs).toBeCloseTo(304.994, 3);
    expect(grid![0]!.beatsUntilNext).toBeNull();
  });

  it("gives positions in milliseconds and keeps the tempo unrounded", () => {
    // What a real analysed file held: 0.422 s in, 133.99 BPM as a 32-bit float.
    const grid = parseBeatGrid(buildBeatGridPayload([{ positionSeconds: 0.422036, bpm: 133.99 }]));

    expect(grid![0]!.positionMs).toBe(422.036);
    // 133.99 is not exactly representable; rounding it to two places would
    // look tidier and would move the last beat of a five-minute track.
    expect(grid![0]!.bpm).toBe(Math.fround(133.99));
  });

  it("derives each earlier section's tempo from its beat count and length", () => {
    const grid = parseBeatGrid(
      buildBeatGridPayload([
        { positionSeconds: 0.5, beatsUntilNext: 64 }, // 64 beats in 32 s
        { positionSeconds: 32.5, beatsUntilNext: 32 }, // 32 beats in 15 s
        { positionSeconds: 47.5, bpm: 126 },
      ]),
    );

    expect(grid).toEqual([
      { positionMs: 500, bpm: 120, beatsUntilNext: 64 },
      { positionMs: 32_500, bpm: 128, beatsUntilNext: 32 },
      { positionMs: 47_500, bpm: 126, beatsUntilNext: null },
    ]);
  });

  it("returns an empty grid for a tag with no markers", () => {
    // What Serato writes for a file it has loaded and not gridded.
    expect(parseBeatGrid(buildBeatGridPayload([]))).toEqual([]);
  });

  it("reads a grid with no footer byte", () => {
    const payload = buildBeatGridPayload([{ positionSeconds: 1, bpm: 100 }]);
    expect(parseBeatGrid(payload.subarray(0, payload.length - 1))).toHaveLength(1);
  });

  describe("refuses what it cannot read whole", () => {
    it("an unknown version", () => {
      const payload = buildBeatGridPayload([{ positionSeconds: 1, bpm: 100 }]);
      payload[0] = 0x02;
      expect(parseBeatGrid(payload)).toBeNull();
    });

    it("a marker count the payload is too short for", () => {
      const payload = buildBeatGridPayload([{ positionSeconds: 1, bpm: 100 }]);
      payload[5] = 3;
      expect(parseBeatGrid(payload)).toBeNull();
    });

    it("an absurd marker count", () => {
      expect(parseBeatGrid(Uint8Array.of(0x01, 0x00, 0xff, 0xff, 0xff, 0xff))).toBeNull();
    });

    it.each([0, -120, Number.NaN, Number.POSITIVE_INFINITY])("a tempo of %s", (bpm) => {
      expect(parseBeatGrid(buildBeatGridPayload([{ positionSeconds: 1, bpm }]))).toBeNull();
    });

    it("markers that do not run forwards", () => {
      const payload = buildBeatGridPayload([
        { positionSeconds: 40, beatsUntilNext: 16 },
        { positionSeconds: 10, bpm: 120 },
      ]);
      expect(parseBeatGrid(payload)).toBeNull();
    });

    it("a section with no beats in it", () => {
      const payload = buildBeatGridPayload([
        { positionSeconds: 1, beatsUntilNext: 0 },
        { positionSeconds: 10, bpm: 120 },
      ]);
      expect(parseBeatGrid(payload)).toBeNull();
    });

    it("fewer bytes than a header", () => {
      expect(parseBeatGrid(Uint8Array.of(0x01, 0x00))).toBeNull();
    });
  });
});
