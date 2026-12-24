/**
 * The Timeline's cursor: which song it is over, where a press or a key puts
 * it, and what is said about it.
 *
 * Every time here is on the set's clock. The cursor itself is the transport's
 * (`playback/controller.ts`); this is how the Timeline moves it.
 */

import { clockTenths } from "./set-effect-text.js";
import { clamp, hasTempo, nextStep, snapStep, toMs } from "./set-effects.js";
import { onSetClock, type TimelineClip } from "./timeline-lanes.js";

/** A clip the cursor can be over. */
export type CursorClip = Pick<
  TimelineClip,
  "startSeconds" | "durationSeconds" | "inSeconds"
> & { readonly title: string; readonly bpm: number | null };

/** Two times closer than this are the same one: they are kept to the millisecond. */
const SAME = 0.0015;

/** What the cursor moves by where there are no beats to count. */
const PLAIN_STEP_SECONDS = 1;

const endOf = (clip: CursorClip): number => clip.startSeconds + clip.durationSeconds;

/**
 * The song at a moment, or null where there is none. During a mix it is the
 * one coming in, which is the one the DJ is about to count.
 */
export function clipUnder<T extends CursorClip>(clips: readonly T[], seconds: number): T | null {
  return (
    clips.findLast(
      (clip) => clip.startSeconds <= seconds + SAME && endOf(clip) > seconds + SAME,
    ) ?? null
  );
}

/** Where a pointer puts the cursor: the nearest beat of the song there, or just there. */
export function placeCursor(
  seconds: number,
  clips: readonly CursorClip[],
  totalSeconds: number,
  isFree = false,
): number {
  const at = clamp(seconds, 0, totalSeconds);
  const clip = isFree ? null : clipUnder(clips, at);
  if (clip === null || !hasTempo(clip.bpm)) return toMs(at);
  const step = snapStep(clip.bpm);
  const beat = Math.round((clip.inSeconds + at - clip.startSeconds) / step) * step;
  // Not past either end of the song: a beat of it that is not played is no
  // place on the clock.
  return toMs(clamp(onSetClock(clip, beat), clip.startSeconds, Math.min(endOf(clip), totalSeconds)));
}

/**
 * Where one press of an arrow key takes the cursor: the next beat of the song
 * it is over, stopping at the ends of that song, or a second along where there
 * is no song or its tempo is not known.
 */
export function stepCursor(
  seconds: number,
  direction: -1 | 1,
  clips: readonly CursorClip[],
  totalSeconds: number,
): number {
  // Going back from the very start of a song, the beats are the one before's.
  const clip = clipUnder(clips, direction === -1 ? seconds - SAME * 2 : seconds);
  if (clip === null || !hasTempo(clip.bpm)) {
    return toMs(clamp(seconds + direction * PLAIN_STEP_SECONDS, 0, totalSeconds));
  }
  const next = nextStep(clip.inSeconds + seconds - clip.startSeconds, direction, clip.bpm);
  return toMs(
    clamp(onSetClock(clip, next), clip.startSeconds, Math.min(endOf(clip), totalSeconds)),
  );
}

/** "Cursor at 1:30.2, in Opus." */
export function cursorSentence(seconds: number, clips: readonly CursorClip[]): string {
  const clip = clipUnder(clips, seconds);
  return `Cursor at ${clockTenths(seconds)}${clip === null ? "" : `, in ${clip.title}`}.`;
}

/**
 * Where a moment goes when the clock is changed under it by an edge that is
 * drawn as standing still.
 *
 * Trimming the start of a song, or dragging the end of a mix, keeps the music
 * where it is on screen and moves the clocks. A cursor left on its old time
 * would slide away from the music it was put on, and an edge dragged to it
 * could never arrive. After `from` it moves with what is there, and not to
 * before `floor`, where that music now begins. Exactly at `from` it is on the
 * edge and stays on it, which keeps the start of the set the start of the set.
 */
export function rippled(
  seconds: number,
  { from, by, floor = 0 }: { readonly from: number; readonly by: number; readonly floor?: number },
): number {
  return seconds <= from ? seconds : Math.max(floor, seconds + by);
}
