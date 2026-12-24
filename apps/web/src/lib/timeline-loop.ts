/**
 * The loop on the Timeline's ruler: where its ends are put, and what is said
 * of it. Which stretch can be looped, and where it goes when the set changes,
 * is `playback/loop.ts`'s.
 *
 * Every time here is on the set's clock.
 */

import type { LoopRegion } from "./playback/loop.js";
import { clockTenths } from "./set-effect-text.js";
import { barsText } from "./set-effects.js";
import { barBeatText, beatsOf, type Snap } from "./song-grid.js";
import { clipUnder, cueStops, placeCursor, type CursorClip } from "./timeline-cursor.js";
import { atCueText, snapReach } from "./timeline-snap.js";

export type LoopEdge = "start" | "end";

/** Two times closer than this are the same one. */
const SAME = 0.0015;

/** Somewhere an end of the loop is pulled to. */
export interface LoopStop {
  readonly seconds: number;
  readonly text: string;
}

/**
 * Everything on the timeline for an end of the loop to snap to, the likeliest
 * to be meant first. Where a song comes in or goes out is where a mix starts or
 * ends, when there is one. The cursor is null while it is running along.
 */
export function loopStops(
  clips: readonly CursorClip[],
  cursorSeconds: number | null,
): LoopStop[] {
  return [
    ...cueStops(clips).map(({ seconds, cues }) => ({ seconds, text: atCueText(cues[0]!) })),
    ...(cursorSeconds === null ? [] : [{ seconds: cursorSeconds, text: "at the cursor" }]),
    ...clips.flatMap(({ title, startSeconds, durationSeconds }) => [
      { seconds: startSeconds, text: `where ${title} comes in` },
      { seconds: startSeconds + durationSeconds, text: `where ${title} goes out` },
    ]),
  ];
}

/** Where a pointer puts an end of the loop, and what has caught it there. */
export function placeLoopEdge(
  seconds: number,
  {
    clips,
    stops,
    totalSeconds,
    snap,
    pxPerSecond,
  }: {
    readonly clips: readonly CursorClip[];
    readonly stops: readonly LoopStop[];
    readonly totalSeconds: number;
    readonly snap: Snap;
    readonly pxPerSecond: number;
  },
): { readonly seconds: number; readonly text: string | null } {
  if (snap !== "free") {
    const clip = clipUnder(clips, seconds);
    const reach =
      clip === null
        ? snapReach(pxPerSecond, null)
        : snapReach(pxPerSecond, beatsOf(clip), clip.inSeconds + seconds - clip.startSeconds);
    let caught: LoopStop | null = null;
    for (const stop of stops) {
      const away = Math.abs(stop.seconds - seconds);
      const best = caught === null ? reach : Math.abs(caught.seconds - seconds) - SAME;
      if (away <= best) caught = stop;
    }
    if (caught !== null) {
      return { seconds: Math.min(totalSeconds, caught.seconds), text: caught.text };
    }
  }
  return { seconds: placeCursor(seconds, clips, totalSeconds, snap), text: null };
}

/** The loop with one end somewhere else, not past the other one. */
export function withEdge(region: LoopRegion, edge: LoopEdge, seconds: number): LoopRegion {
  return edge === "start"
    ? { ...region, startSeconds: Math.min(seconds, region.endSeconds) }
    : { ...region, endSeconds: Math.max(seconds, region.startSeconds) };
}

/* --------------------------------------------------------------- words -- */

/** "1:20 to 1:52" */
export const loopTimes = ({ startSeconds, endSeconds }: LoopRegion): string =>
  `${clockTenths(startSeconds)} to ${clockTenths(endSeconds)}`;

/** "16 bars", by the song it starts in. Null for one of unknown tempo. */
export function loopBars(
  { startSeconds, endSeconds }: LoopRegion,
  clips: readonly CursorClip[],
): string | null {
  const bpm = clipUnder(clips, startSeconds)?.bpm ?? null;
  return bpm === null ? null : barsText(endSeconds - startSeconds, bpm);
}

/** "1:20 to 1:52, 16 bars" */
export const loopWords = (region: LoopRegion, clips: readonly CursorClip[]): string =>
  [loopTimes(region), loopBars(region, clips)].filter(Boolean).join(", ");

/** Where an end is, for a screen reader: "1:20, bar 41", or "1:21, bar 41 beat 3". */
export function loopEdgeText(seconds: number, clips: readonly CursorClip[]): string {
  const clip = clipUnder(clips, seconds);
  const bar =
    clip === null
      ? null
      : barBeatText(beatsOf(clip), clip.inSeconds + seconds - clip.startSeconds);
  return [clockTenths(seconds), bar?.replace(/ beat 1$/, "")].filter(Boolean).join(", ");
}

/** Said, and shown on the ruler, once one end has been marked and the other has not. */
export function loopMarkText(edge: LoopEdge, seconds: number): string {
  const at = `Loop ${edge} at ${clockTenths(seconds)}.`;
  return edge === "start"
    ? `${at} Press O where it ends, or choose Loop to here.`
    : `${at} Press I where it starts, or choose Loop from here.`;
}

/** Said when an edit has moved the music that the one end was marked on. */
export const lostMarkText = (edge: LoopEdge): string =>
  `The loop ${edge} is gone, because the music it was on has moved. Set it again.`;

export const NO_LOOP =
  "There is no loop yet. Hold Shift and drag along the ruler, or press I and O at the cursor. The loop button above the timeline does the same as the keys.";
