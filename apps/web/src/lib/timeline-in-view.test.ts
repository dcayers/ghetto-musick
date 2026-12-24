import { describe, expect, it, vi } from "vitest";

import {
  EVERYTHING,
  NOT_YET,
  PART_MARGIN_PX,
  PART_STEP_PX,
  WindowOnLanes,
  partInView,
} from "./timeline-in-view.js";

/** A song of six minutes as close as the timeline zooms, the second in its set. */
const SONG = { x: 25_000, width: 26_000 };
const at = (from: number, width = 1200) => ({ from, to: from + width });

describe("the part of a clip that is drawn", () => {
  it("has all that is in the window, and some more on each side of it", () => {
    for (let from = SONG.x + 2000; from < SONG.x + 20_000; from += 137) {
      const part = partInView(at(from), SONG)!;
      expect(SONG.x + part.from).toBeLessThanOrEqual(from - PART_MARGIN_PX);
      expect(SONG.x + part.to).toBeGreaterThanOrEqual(from + 1200 + PART_MARGIN_PX);
    }
  });

  it("is never much more than the window, however wide the clip is", () => {
    for (const width of [26_000, 2_000_000]) {
      for (let from = SONG.x - 2000; from < SONG.x + 30_000; from += 511) {
        const part = partInView(at(from), { ...SONG, width });
        if (part === null) continue;
        expect(part.to - part.from).toBeLessThanOrEqual(
          1200 + 2 * PART_MARGIN_PX + 2 * PART_STEP_PX,
        );
      }
    }
  });

  it("stops at the clip's own ends", () => {
    expect(partInView(at(SONG.x - 400), SONG)!.from).toBe(0);
    expect(partInView(at(SONG.x + SONG.width - 600), SONG)!.to).toBe(SONG.width);
    // The whole of one that is narrower than the window.
    expect(partInView(at(0), { x: 300, width: 200 })).toEqual({ from: 0, to: 200 });
  });

  it("is none of a clip that is nowhere near, and some of one just out of sight", () => {
    expect(partInView(at(0), SONG)).toBeNull();
    expect(partInView(at(SONG.x + SONG.width + 5000), SONG)).toBeNull();
    expect(partInView(at(SONG.x - 1200 - PART_MARGIN_PX + 1), SONG)).not.toBeNull();
    expect(partInView(at(0), { x: 100, width: 0 })).toBeNull();
  });

  it("changes once for each step that is scrolled, and both ends together", () => {
    const parts = Array.from(
      { length: PART_STEP_PX * 4 },
      (_, moved) => partInView(at(SONG.x + 5000 + moved), SONG)!,
    );
    const changes = parts.filter(
      (part, index) => index > 0 && part.from !== parts[index - 1]!.from,
    );
    expect(changes).toHaveLength(4);
    expect(new Set(parts.map(({ from, to }) => to - from)).size).toBe(1);
  });

  it("is all of it until there is a window to go by", () => {
    expect(partInView(EVERYTHING, SONG)).toEqual({ from: 0, to: SONG.width });
  });
});

describe("the window on the lanes", () => {
  it("draws next to nothing of a wide song before it has been measured", () => {
    const { from, to } = new WindowOnLanes(NOT_YET).partOf({ x: 0, width: 400_000 })()!;
    expect(to - from).toBeLessThan(2000);
    expect(new WindowOnLanes(NOT_YET).partOf(SONG)()).toBeNull();
  });

  it("says when it has moved, and not when it is told the same again", () => {
    const window = new WindowOnLanes();
    const heard = vi.fn();
    const stop = window.subscribe(heard);
    window.move(0, 1200);
    window.move(0, 1200);
    expect(heard).toHaveBeenCalledTimes(1);
    window.move(10, 1210);
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    window.move(20, 1220);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("hands out the same part until it is another one", () => {
    const window = new WindowOnLanes();
    const part = window.partOf(SONG);
    window.move(SONG.x + 5000, SONG.x + 6200);
    const first = part();
    window.move(SONG.x + 5001, SONG.x + 6201);
    expect(part()).toBe(first);
    window.move(SONG.x + 5000 + PART_STEP_PX, SONG.x + 6200 + PART_STEP_PX);
    expect(part()).not.toBe(first);
    expect(part()).not.toEqual(first);
    window.move(0, 1200);
    expect(part()).toBeNull();
    expect(part()).toBeNull();
  });
});
