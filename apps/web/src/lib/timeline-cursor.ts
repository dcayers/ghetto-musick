/**
 * The Timeline's cursor: which song it is over, where a press or a key puts
 * it, and what is said about it.
 *
 * Every time here is on the set's clock. The cursor itself is the transport's
 * (`playback/controller.ts`); this is how the Timeline moves it.
 */

import { clockTenths } from "./set-effect-text.js";
import { clamp, toMs } from "./set-effects.js";
import { cuesName, isPlayed, type SongCue } from "./song-cues.js";
import {
  barBeatText,
  beatsOf,
  lineIn,
  nearestLine,
  nextLine,
  type GridLine,
  type Snap,
  type SongBeats,
} from "./song-grid.js";
import { onSetClock, type TimelineClip } from "./timeline-lanes.js";
import { formatDuration } from "./workspace-data.js";

/** A clip the cursor can be over. */
export type CursorClip = Pick<
  TimelineClip,
  "startSeconds" | "durationSeconds" | "inSeconds"
> &
  SongBeats & {
    readonly title: string;
    /** Its hot cues, played or not. None while they are not known. */
    readonly cues?: readonly SongCue[];
  };

/** Two times closer than this are the same one: they are kept to the millisecond. */
const SAME = 0.0015;

/** What the cursor moves by where there are no beats to count. */
const PLAIN_STEP_SECONDS = 1;

const endOf = (clip: Pick<CursorClip, "startSeconds" | "durationSeconds">): number =>
  clip.startSeconds + clip.durationSeconds;

/**
 * Where the last song goes out, which is as far as the cursor goes. The length
 * a set is given everywhere is this to the nearest second.
 */
export const endOfSet = (
  clips: readonly Pick<CursorClip, "startSeconds" | "durationSeconds">[],
): number => clips.reduce((end, clip) => Math.max(end, endOf(clip)), 0);

/** Where in a clip's song a moment on the set's clock is. */
const inSong = (clip: CursorClip, seconds: number): number =>
  clip.inSeconds + seconds - clip.startSeconds;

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

/** Where a pointer puts the cursor: the nearest line of the song there, or just there. */
export function placeCursor(
  seconds: number,
  clips: readonly CursorClip[],
  totalSeconds: number,
  snap: Snap = "beat",
): number {
  const at = clamp(seconds, 0, totalSeconds);
  if (snap === "free") return toMs(at);
  const clip = clipUnder(clips, at);
  const grid = clip === null ? null : beatsOf(clip);
  if (clip === null || grid === null) return toMs(at);
  const line = nearestLine(grid, inSong(clip, at), lineIn(grid, snap));
  // Not past either end of the song: a line of it that is not played is no
  // place on the clock.
  return toMs(clamp(onSetClock(clip, line), clip.startSeconds, Math.min(endOf(clip), totalSeconds)));
}

/**
 * Where one press of an arrow key takes the cursor: the next beat, or bar
 * line, of the song it is over, stopping at the ends of that song, or a second
 * along where there is no song or its tempo is not known.
 */
export function stepCursor(
  seconds: number,
  direction: -1 | 1,
  clips: readonly CursorClip[],
  totalSeconds: number,
  line: GridLine = "beat",
): number {
  // Going back from the very start of a song, the beats are the one before's.
  const clip = clipUnder(clips, direction === -1 ? seconds - SAME * 2 : seconds);
  const grid = clip === null ? null : beatsOf(clip);
  if (clip === null || grid === null) {
    return toMs(clamp(seconds + direction * PLAIN_STEP_SECONDS, 0, totalSeconds));
  }
  const next = nextLine(grid, inSong(clip, seconds), direction, lineIn(grid, line));
  return toMs(
    clamp(onSetClock(clip, next), clip.startSeconds, Math.min(endOf(clip), totalSeconds)),
  );
}

/* ---------------------------------------------------------------- cues -- */

/** The cues of one song that are at one moment of the set. */
export interface CueStop {
  /** On the set's clock. */
  readonly seconds: number;
  readonly clip: CursorClip;
  /** In pad order. More than one where the DJ has set several in one place. */
  readonly cues: readonly SongCue[];
}

/**
 * Every place in the set with a cue that is played, in order. One in audio
 * that is trimmed off is at no time on this clock, and is left out.
 *
 * Two songs in a mix can have cues at the same moment. The one coming in is
 * then first, as it is everywhere the cursor is over both.
 */
export function cueStops(clips: readonly CursorClip[]): CueStop[] {
  return clips
    .flatMap((clip, order) => {
      const played = { inSeconds: clip.inSeconds, outSeconds: clip.inSeconds + clip.durationSeconds };
      const stops: (CueStop & { readonly order: number })[] = [];
      for (const cue of clip.cues ?? []) {
        if (!isPlayed(cue, played)) continue;
        const seconds = toMs(Math.max(clip.startSeconds, onSetClock(clip, cue.seconds)));
        const at = stops.findIndex((stop) => Math.abs(stop.seconds - seconds) < SAME);
        if (at === -1) stops.push({ seconds, clip, cues: [cue], order });
        else stops[at] = { ...stops[at]!, cues: [...stops[at]!.cues, cue] };
      }
      return stops;
    })
    .sort((a, b) => a.seconds - b.seconds || b.order - a.order);
}

/** How far past a cue the playhead still counts as on it, on the way back. */
const JUST_PASSED_SECONDS = 1;

/**
 * The next cue of the set that way, or null when there is none.
 *
 * With the playhead running along, the last one behind it is the one it was
 * just taken to, and back from there is the one before that. So one it passed
 * less than a second ago is not gone back to again, unless there is no other.
 * Previous on the transport does the same with songs.
 */
export function nextCue(
  stops: readonly CueStop[],
  seconds: number,
  direction: -1 | 1,
  isRunning = false,
): CueStop | null {
  if (direction === 1) return stops.find((stop) => stop.seconds > seconds + SAME) ?? null;
  const before = (moment: number) => stops.findLast((stop) => stop.seconds < moment) ?? null;
  return (isRunning ? before(seconds - JUST_PASSED_SECONDS) : null) ?? before(seconds - SAME);
}

/**
 * The cue a pointer at a moment has caught, or null. The nearest within reach,
 * which is each song's own: it stops short of the next beat.
 */
export function cueNear(
  stops: readonly CueStop[],
  seconds: number,
  reachOf: (clip: CursorClip) => number,
): CueStop | null {
  let nearest: CueStop | null = null;
  let best = Number.POSITIVE_INFINITY;
  for (const stop of stops) {
    const away = Math.abs(stop.seconds - seconds);
    if (away >= best || away > reachOf(stop.clip)) continue;
    nearest = stop;
    best = away;
  }
  return nearest;
}

/* --------------------------------------------------------------- words -- */

/**
 * The time of a cursor that is standing still, the same wherever it is given:
 * to the tenth, because it was put there by hand. At the very end of the set it
 * is the length the set is said to have, to the second.
 */
export const cursorClock = (seconds: number, endSeconds: number): string =>
  endSeconds > 0 && seconds >= endSeconds - SAME
    ? formatDuration(endSeconds)
    : clockTenths(seconds);

/**
 * "Cursor at 1:30.2, in Opus.", with the bar and beat of a song whose beat
 * grid is known and the cue when it is on one: "Cursor at 3:55.9, in Opus, at
 * cue 2, Drop, bar 32 beat 1."
 */
export function cursorSentence(seconds: number, clips: readonly CursorClip[]): string {
  const under = clipUnder(clips, seconds);
  const stops = cueStops(clips).filter((stop) => Math.abs(stop.seconds - seconds) < SAME);
  const stop = stops.find(({ clip }) => clip === under) ?? stops[0];
  const clip = stop?.clip ?? under;
  const bar = clip === null ? null : barBeatText(beatsOf(clip), inSong(clip, seconds));
  return `${[
    `Cursor at ${cursorClock(seconds, endOfSet(clips))}`,
    ...(clip === null ? [] : [`in ${clip.title}`]),
    ...(stop === undefined ? [] : [`at ${cuesName(stop.cues)}`]),
    ...(bar === null ? [] : [bar]),
  ].join(", ")}.`;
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
