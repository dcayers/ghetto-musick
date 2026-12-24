/**
 * What of the lanes is in the window, for the things that are drawn no further
 * than that: the ruler's ticks, a song's waveform, the lines behind it and its
 * cues.
 *
 * As close as the timeline zooms, a set of forty songs is over half a million
 * pixels long and one song is wider than twenty windows. What is drawn of it is
 * the part on screen and some more on both sides, so that a scroll has
 * something to run into before the next part is ready.
 *
 * A part is measured from the start of the thing it is a part of, and moves in
 * whole steps. So a song does not draw itself again for every pixel that is
 * scrolled, nor for every pixel it slides along while the one before it is
 * trimmed, and the songs of a set do not all do it in the same frame.
 */

/** From here to there along the lanes, in pixels from their start. */
export interface LaneWindow {
  readonly from: number;
  readonly to: number;
}

/** A part of one thing on the lanes, in pixels from its own start. */
export interface Part {
  readonly from: number;
  readonly to: number;
}

/** What a part moves by. */
export const PART_STEP_PX = 512;
/** The least that is drawn past each side of the window. */
export const PART_MARGIN_PX = 384;

/** Where there is no window to go by, nothing is out of it. */
export const EVERYTHING: LaneWindow = {
  from: Number.NEGATIVE_INFINITY,
  to: Number.POSITIVE_INFINITY,
};

/** Where there is one, and it has not been measured: next to nothing is in it. */
export const NOT_YET: LaneWindow = { from: 0, to: 0 };

/** No part at all: the thing is not in the window, nor near it. */
const NOWHERE: Part = { from: -1, to: -1 };

/**
 * What to draw of something this wide that starts at `x`, or null when none of
 * it is in the window or near it.
 */
export function partInView(
  { from: windowFrom, to: windowTo }: LaneWindow,
  { x, width }: { readonly x: number; readonly width: number },
): Part | null {
  if (width <= 0) return null;
  if (!Number.isFinite(windowFrom) || !Number.isFinite(windowTo)) return { from: 0, to: width };
  // Both ends go by the one that is stepped, so that they move together, once
  // for every step that is scrolled and not twice.
  const step = Math.floor((windowFrom - x - PART_MARGIN_PX) / PART_STEP_PX);
  const steps = Math.ceil((windowTo - windowFrom + 2 * PART_MARGIN_PX) / PART_STEP_PX) + 1;
  const from = Math.max(0, step * PART_STEP_PX);
  const to = Math.min(width, (step + steps) * PART_STEP_PX);
  return from < to ? { from, to } : null;
}

/**
 * The window as it is now, and whoever has to know when it moves.
 *
 * Kept outside React: it changes with every frame of a scroll, and hardly any
 * of those change what anything draws.
 */
export class WindowOnLanes {
  private readonly listeners = new Set<() => void>();

  constructor(private now: LaneWindow = EVERYTHING) {}

  readonly get = (): LaneWindow => this.now;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  move(from: number, to: number): void {
    if (from === this.now.from && to === this.now.to) return;
    this.now = { from, to };
    for (const listener of [...this.listeners]) listener();
  }

  /**
   * What to draw of a thing, as the same object for as long as it is the same
   * part. Each thing that is drawn has one of these to itself.
   */
  partOf(box: { readonly x: number; readonly width: number }): () => Part | null {
    let last = NOWHERE;
    return () => {
      const part = partInView(this.now, box) ?? NOWHERE;
      if (part.from !== last.from || part.to !== last.to) last = part;
      return last === NOWHERE || last.from < 0 ? null : last;
    };
  }
}
