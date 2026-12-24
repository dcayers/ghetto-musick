/**
 * A stretch of the set that is played round and round: which one it may be,
 * what of the plan is heard in it, and where it goes when the set changes.
 *
 * Pure, like the plan it is cut from. The loop is a way of listening and no
 * part of the set: it is kept by the transport (`controller.ts`), which goes
 * back to its start at its end. Songs played from files are looped on the audio
 * clock (`loop-player.ts`), and a song on Spotify by telling it to play from
 * the start of the stretch again (ADR-0014).
 */

import { clipPlan } from "./audition.js";
import {
  goOf,
  heardSeconds,
  isAudible,
  samePlace,
  settle,
  songSecondsAt,
  soundingAt,
  type PlaybackEntry,
  type PlaybackPlan,
} from "./plan.js";

export interface LoopRegion {
  /** Both on the set's clock. */
  readonly startSeconds: number;
  readonly endSeconds: number;
}

const MINUTE_SECONDS = 60;
/**
 * How often Spotify is told to play in any minute, at the most, without a press
 * of the DJ: by going round, and by putting a song back in its place.
 */
export const MOST_PLAYS_A_MINUTE = 6;
/**
 * The shortest loop with a song on Spotify in it, for each of them. Spotify
 * takes up to a second to do what it is told, and every pass is one command to
 * it: much shorter, and most of what is heard is the wait.
 */
export const SHORTEST_SPOTIFY_LOOP_SECONDS = MINUTE_SECONDS / MOST_PLAYS_A_MINUTE;

/** Two times closer than this are the same one: points are kept to the millisecond. */
const SAME = 0.0015;

export const lengthOf = ({ startSeconds, endSeconds }: LoopRegion): number =>
  endSeconds - startSeconds;

/** Whether a place is in the loop. Its end is not: that is its start again. */
export const isInLoop = (region: LoopRegion, seconds: number): boolean =>
  seconds >= region.startSeconds - SAME && seconds < region.endSeconds;

const isHeardIn = (region: LoopRegion) => (entry: PlaybackEntry) =>
  entry.soundFromSeconds < region.endSeconds - SAME &&
  entry.soundUntilSeconds > region.startSeconds + SAME;

/** Whether Spotify plays any of it, which makes it a rough loop and not an exact one. */
export const hasSpotify = (plan: PlaybackPlan, region: LoopRegion): boolean =>
  plan.entries.some((entry) => entry.medium === "spotify" && isHeardIn(region)(entry));

/** When Spotify is told to play each of its songs, in seconds that are heard from the start on. */
function startsIn(plan: PlaybackPlan, region: LoopRegion): readonly number[] {
  const starts = new Map<string, number>();
  for (const entry of plan.entries) {
    if (entry.medium !== "spotify" || !isHeardIn(region)(entry)) continue;
    const song = goOf(plan, entry);
    if (!starts.has(song)) {
      starts.set(song, heardSeconds(plan, region.startSeconds, entry.soundFromSeconds));
    }
  }
  return [...starts.values()];
}

/** The most of these times, in seconds, that there are in any one minute. */
export const mostInAMinute = (times: readonly number[]): number =>
  Math.max(
    0,
    ...times.map(
      (from) => times.filter((at) => at >= from && at < from + MINUTE_SECONDS - SAME).length,
    ),
  );

/** The starts of one pass, and those of the passes after it for as long. */
function rounds(starts: readonly number[], passSeconds: number, untilSeconds: number): number[] {
  const all: number[] = [];
  for (let at = 0; at < untilSeconds; at += passSeconds) {
    all.push(...starts.map((start) => at + start));
  }
  return all;
}

/** How long until each time in the next minute that the clock comes to a song on Spotify by itself. */
export function playsAhead(plan: PlaybackPlan, positionSeconds: number): readonly number[] {
  const { repeatFromSeconds, totalSeconds: endSeconds } = plan;
  // The one that is on now is at nought, and has been sent.
  const ahead = startsIn(plan, { startSeconds: positionSeconds, endSeconds }).filter(
    (at) => at > SAME,
  );
  if (repeatFromSeconds !== undefined) {
    const left = heardSeconds(plan, positionSeconds, endSeconds);
    const pass = heardSeconds(plan, repeatFromSeconds, endSeconds);
    const starts = startsIn(plan, { startSeconds: repeatFromSeconds, endSeconds });
    if (pass > SAME) ahead.push(...rounds(starts, pass, MINUTE_SECONDS).map((at) => left + at));
  }
  return ahead.filter((at) => at < MINUTE_SECONDS);
}

/**
 * How much of the loop has to be heard. Nothing much where Spotify plays none of it.
 *
 * Ten seconds for each song on Spotify in it. When some of them start close
 * together, that can still be more than six in a minute: the end of one pass
 * and the start of the next. Then it is as long as it takes to be six, and
 * infinity when there are more than that in a minute of one pass.
 */
export function shortestLoop(plan: PlaybackPlan, region: LoopRegion): number {
  const starts = startsIn(plan, region);
  if (starts.length === 0) return 0;
  const until = Math.max(...starts) + MINUTE_SECONDS;
  let shortest = starts.length * SHORTEST_SPOTIFY_LOOP_SECONDS;
  while (mostInAMinute(rounds(starts, shortest, until)) > MOST_PLAYS_A_MINUTE) {
    if (shortest >= until) return Number.POSITIVE_INFINITY;
    shortest += 1;
  }
  return shortest;
}

/**
 * The song that a moment is in: the one heard there, and during a mix the one
 * coming in. Where nothing is heard, the last that has started.
 */
const songAt = (plan: PlaybackPlan, seconds: number): PlaybackEntry | undefined =>
  soundingAt(plan, seconds + SAME).at(-1)?.entry ??
  plan.entries.findLast((entry) => entry.startSeconds <= seconds + SAME);

/**
 * The songs that hold the two ends of a loop. Its end belongs to what is heard
 * just before it, and not to the song that comes in there. In a mix it belongs
 * to the song that the loop starts in, when that is still heard.
 */
function songsAtEnds(
  plan: PlaybackPlan,
  region: LoopRegion,
): readonly [start: PlaybackEntry | undefined, end: PlaybackEntry | undefined] {
  const start = songAt(plan, region.startSeconds);
  const heard = soundingAt(plan, region.endSeconds - SAME).map(({ entry }) => entry);
  return [
    start,
    heard.find((entry) => entry.setItemId === start?.setItemId) ??
      heard.at(-1) ??
      plan.entries.findLast((entry) => entry.startSeconds <= region.endSeconds - SAME),
  ];
}

/** The region as far as the set goes. */
export const cutToSet = (plan: PlaybackPlan, region: LoopRegion): LoopRegion => ({
  startSeconds: Math.max(0, region.startSeconds),
  endSeconds: Math.min(region.endSeconds, plan.totalSeconds),
});

/** "a Spotify song", or "2 Spotify songs". */
const spotifySongs = (count: number): string =>
  count === 1 ? "a Spotify song" : `${count} Spotify songs`;

/** "Only 2 seconds of this loop can be heard, because Night Drive has no audio to play." */
function littleHeard(plan: PlaybackPlan, region: LoopRegion, heard: number): string {
  const silent = plan.entries.filter((entry) => !isAudible(entry) && isHeardIn(region)(entry));
  const whole = Math.floor(heard + SAME);
  const much = whole === 0 ? "Less than a second" : `Only ${whole} second${whole === 1 ? "" : "s"}`;
  const why =
    silent.length === 0
      ? ""
      : silent.length === 1
        ? `, because ${silent[0]!.title} has no audio to play`
        : `, because ${silent.length} songs in it have no audio to play`;
  return `${much} of this loop can be heard${why}.`;
}

/** Why a stretch cannot be looped, in words a DJ can act on; null when it can. */
export function loopRefusal(plan: PlaybackPlan, region: LoopRegion): string | null {
  const beat = songAt(plan, region.startSeconds)?.beatSeconds ?? 0.5;
  if (lengthOf(region) < beat - SAME) {
    return "A loop has to be at least a beat long. Move its start and end further apart.";
  }
  const shortest = shortestLoop(plan, region);
  if (shortest === 0) return null;
  const { length } = startsIn(plan, region);
  if (shortest === Number.POSITIVE_INFINITY) {
    return (
      `More than ${MOST_PLAYS_A_MINUTE} of the ${spotifySongs(length)} in this loop start within ` +
      "one minute, and Spotify is not told to play more often than that. Loop fewer of them."
    );
  }
  const songs = `A loop with ${spotifySongs(length)} in it`;
  const because =
    length === 1
      ? "because Spotify takes a moment to jump back"
      : "because Spotify is told to play each of them at every pass";
  if (lengthOf(region) < shortest - SAME) {
    return `${songs} has to be at least ${shortest} seconds long, ${because}. Make it longer.`;
  }
  // What has no audio is passed over, so the loop is as short as what is left.
  const heard = heardSeconds(plan, region.startSeconds, region.endSeconds);
  if (heard < shortest - SAME) {
    return `${littleHeard(plan, region, heard)} ${songs} needs at least ${shortest}, ${because}. Move it, or make it longer.`;
  }
  return null;
}

/**
 * Why a mix that is heard on its own is not played round and round, by the same
 * rules, to go after what comes of that: "It plays once: ". Null when it can be.
 */
export function mixRefusal(plan: PlaybackPlan, region: LoopRegion): string | null {
  const shortest = shortestLoop(plan, region);
  if (heardSeconds(plan, region.startSeconds, region.endSeconds) >= shortest - SAME) return null;
  const songs = `with ${spotifySongs(startsIn(plan, region).length)} in it`;
  return lengthOf(region) < shortest - SAME
    ? `${songs}, it has to be at least ${shortest} seconds long to repeat.`
    : `${songs}, at least ${shortest} seconds of it have to be heard for it to repeat.`;
}

/** What is wrong with a pass that came round sooner than Spotify may be told to play again. */
const shortPass = (plan: PlaybackPlan, region: LoopRegion): string =>
  "A song in it is over sooner than your library says, and what is left is under " +
  `${shortestLoop(plan, region)} seconds, which is too short with ` +
  `${spotifySongs(startsIn(plan, region).length)} in it.`;

/** Why a loop was stopped that came round too soon. */
export const shortPassMessage = (plan: PlaybackPlan, region: LoopRegion): string =>
  `The loop has stopped. ${shortPass(plan, region)} Move the loop, or turn it off.`;

/** The same for a mix that is heard on its own. */
export const shortMixMessage = (plan: PlaybackPlan, region: LoopRegion): string =>
  `The mix does not repeat. ${shortPass(plan, region)}`;

/** Whether there is anything in the loop to hear. */
export const isLoopHeard = (plan: PlaybackPlan, region: LoopRegion): boolean =>
  plan.entries.some((entry) => isAudible(entry) && isHeardIn(region)(entry));

/**
 * The plan as it is heard with the loop on: over at the loop's end, where the
 * clock goes back to its start. What comes before the loop is left as it is,
 * for a set that is played into it.
 */
export function loopedPlan(plan: PlaybackPlan, region: LoopRegion): PlaybackPlan {
  return {
    ...clipPlan(plan, { startSeconds: 0, endSeconds: region.endSeconds }),
    repeatFromSeconds: region.startSeconds,
    isRegion: true,
  };
}

/** The first song heard as a loop or a mix starts over, or null when nothing in it is heard. */
export function firstInLoop(plan: PlaybackPlan): PlaybackEntry | null {
  if (plan.repeatFromSeconds === undefined) return null;
  const from = settle(plan, plan.repeatFromSeconds).positionSeconds;
  return from === null
    ? null
    : (plan.entries.findLast(
        (entry) =>
          isAudible(entry) && entry.soundFromSeconds <= from && entry.soundUntilSeconds > from,
      ) ?? null);
}

/* ------------------------------------------------- when the set changes -- */

/** Whether two plans have the same songs in the same places, whatever is done to their sound. */
export const isSameSet = (one: PlaybackPlan, other: PlaybackPlan): boolean =>
  one === other ||
  (one.entries.length === other.entries.length &&
    one.entries.every((entry, at) => {
      const is = other.entries[at]!;
      return (
        entry.setItemId === is.setItemId &&
        entry.trackId === is.trackId &&
        Math.abs(entry.startSeconds - is.startSeconds) < SAME &&
        Math.abs(entry.endSeconds - is.endSeconds) < SAME &&
        Math.abs(entry.inSeconds - is.inSeconds) < SAME
      );
    }));

/** Where a moment of the set has gone, and whether its music is still in the set. */
interface Carried {
  readonly seconds: number;
  readonly isKept: boolean;
}

/** Where an entry has a moment of its song on the set's clock, or null when it does not play it. */
function placeIn(
  entry: PlaybackEntry | undefined,
  trackId: string,
  songSeconds: number,
): number | null {
  if (entry === undefined || entry.trackId !== trackId) return null;
  const seconds = entry.startSeconds + songSeconds - entry.inSeconds;
  return seconds >= entry.startSeconds - SAME && seconds <= entry.endSeconds + SAME
    ? seconds
    : null;
}

const itemIn = (plan: PlaybackPlan, setItemId: string): PlaybackEntry | undefined =>
  plan.entries.find((entry) => entry.setItemId === setItemId);

function carried(
  before: PlaybackPlan,
  after: PlaybackPlan,
  seconds: number,
  was = songAt(before, seconds),
): Carried {
  if (was === undefined || after.entries.length === 0) return { seconds, isKept: true };
  const song = songSecondsAt(was, seconds);

  const same = itemIn(after, was.setItemId);
  // One that played it before as well is another copy of the song. The other
  // part of a song that was split did not, or only at the moment they meet.
  const isAnotherCopy = ({ setItemId }: PlaybackEntry) => {
    const place = placeIn(itemIn(before, setItemId), was.trackId, song);
    return place !== null && Math.abs(place - seconds) > SAME;
  };
  for (const entry of [same, ...after.entries.filter((entry) => !isAnotherCopy(entry))]) {
    const place = placeIn(entry, was.trackId, song);
    if (place !== null) return { seconds: place, isKept: true };
  }
  if (same !== undefined) {
    const place = same.startSeconds + song - same.inSeconds;
    return {
      seconds: Math.min(same.endSeconds, Math.max(same.startSeconds, place)),
      isKept: false,
    };
  }
  for (const next of before.entries.slice(before.entries.indexOf(was) + 1)) {
    const still = itemIn(after, next.setItemId);
    if (still !== undefined) return { seconds: still.startSeconds, isKept: false };
  }
  return { seconds: after.totalSeconds, isKept: false };
}

/**
 * Where the music at a moment has gone, after an edit.
 *
 * It is looked for in the same place in the set first, then wherever else the
 * song plays that part of itself, which is where the second half of a song
 * goes when it is split, and where it comes back when the two are joined. Music
 * that was trimmed off is where the song now comes in or goes out, and a song
 * that was taken out has left the place where the next one starts.
 */
export const carriedPlace = (before: PlaybackPlan, after: PlaybackPlan, seconds: number): number =>
  carried(before, after, seconds).seconds;

/** A stretch of the set's clock, or of a song's own audio. */
type Stretch = readonly [from: number, until: number];

const isSome = ([from, until]: Stretch): boolean => until - from > SAME;

const within = (stretches: readonly Stretch[], [from, until]: Stretch): Stretch[] =>
  stretches
    .map((it): Stretch => [Math.max(it[0], from), Math.min(it[1], until)])
    .filter(isSome);

const without = (stretches: readonly Stretch[], [from, until]: Stretch): Stretch[] =>
  stretches.flatMap((it) => [
    ...within([it], [Number.NEGATIVE_INFINITY, from]),
    ...within([it], [until, Number.POSITIVE_INFINITY]),
  ]);

/** What an entry plays of its song, in the song's own seconds. */
const audioOf = (entry: PlaybackEntry): Stretch => [
  songSecondsAt(entry, entry.startSeconds),
  songSecondsAt(entry, entry.endSeconds),
];

/**
 * Where a stretch of a song is heard after the set changed, on the set's clock:
 * in the same place in the set, or in the other half of a song that was split
 * (as in `carried`). In more than one piece when that is what became of it.
 */
function heardAfter(
  before: PlaybackPlan,
  after: PlaybackPlan,
  was: PlaybackEntry,
  stretch: Stretch,
): Stretch[] {
  const same = itemIn(after, was.setItemId);
  const others = after.entries.filter((entry) => entry !== same);
  const heard: Stretch[] = [];
  let left = [stretch];
  for (const entry of same === undefined ? others : [same, ...others]) {
    if (entry.trackId !== was.trackId) continue;
    let found = within(left, audioOf(entry));
    // What another copy of the song played before too is that copy's own.
    const itself = entry === same ? undefined : itemIn(before, entry.setItemId);
    if (itself?.trackId === was.trackId) found = without(found, audioOf(itself));
    for (const part of found) left = without(left, part);
    const zero = entry.startSeconds - entry.inSeconds;
    heard.push(
      ...within(
        found.map(([from, until]): Stretch => [zero + from, zero + until]),
        [entry.soundFromSeconds, entry.soundUntilSeconds],
      ),
    );
  }
  return heard;
}

/**
 * Where the music of a loop is heard after the set changed: that of the song it
 * starts in first, and then that of the others, in their order.
 */
function musicAfter(before: PlaybackPlan, after: PlaybackPlan, region: LoopRegion): Stretch[] {
  const [first] = songsAtEnds(before, region);
  const songs = before.entries.filter(isHeardIn(region));
  return [...songs.filter((song) => song === first), ...songs.filter((song) => song !== first)]
    .map((song): [PlaybackEntry, Stretch] => [
      song,
      [
        songSecondsAt(song, Math.max(song.startSeconds, region.startSeconds)),
        songSecondsAt(song, Math.min(song.endSeconds, region.endSeconds)),
      ],
    ])
    .flatMap(([song, stretch]) => heardAfter(before, after, song, stretch));
}

/** How far it goes on from a moment without a break. */
function endOfRun(music: readonly Stretch[], from: number): number {
  const until = Math.max(from, ...music.filter((it) => it[0] <= from + SAME).map((it) => it[1]));
  return until > from ? endOfRun(music, until) : until;
}

/**
 * The loop after the set changed, on the music it was on; null when there is
 * nothing left of it. `isEdit` is false when a song turned out to be another
 * length, which moves it as it moves the cursor.
 *
 * It never goes round music that was not in it. So when another song has come
 * between its two ends, or they have been moved apart, it is round the song it
 * starts in, up to where that goes out. And when that song has gone, it is round
 * what is left of the next.
 */
export function carriedLoop(
  before: PlaybackPlan,
  after: PlaybackPlan,
  region: LoopRegion,
  isEdit = true,
): LoopRegion | null {
  if (before.entries.length === 0 || after.entries.length === 0) return region;
  const isLongEnough = ({ startSeconds, endSeconds }: LoopRegion): boolean => {
    const beat = songAt(after, startSeconds)?.beatSeconds ?? 0.5;
    return endSeconds - startSeconds >= beat - SAME;
  };
  if (!isEdit) {
    const moved = cutToSet(after, {
      startSeconds: samePlace(before, after, region.startSeconds),
      endSeconds: samePlace(before, after, region.endSeconds),
    });
    return isLongEnough(moved) ? moved : null;
  }
  const music = musicAfter(before, after, region);
  const end = carried(before, after, region.endSeconds, songsAtEnds(before, region)[1]);
  for (const [startSeconds] of music) {
    const until = endOfRun(music, startSeconds);
    // Up to the music it ended at, when that is still in one piece with its start.
    const upTo = { startSeconds, endSeconds: Math.min(until, end.seconds) };
    if (end.isKept && end.seconds <= until + SAME && isLongEnough(upTo)) return upTo;
    const whole = { startSeconds, endSeconds: until };
    if (isLongEnough(whole)) return whole;
  }
  return null;
}

/**
 * The loop as it was in an earlier plan of the set, where this one has it; null
 * when it is not all there. That is what an undo gives back: the same places in
 * the set, with the music that was under the loop's ends, as far apart.
 */
export function restoredLoop(
  was: PlaybackPlan,
  now: PlaybackPlan,
  region: LoopRegion,
): LoopRegion | null {
  const place = (seconds: number, entry: PlaybackEntry | undefined): number | null =>
    entry === undefined
      ? null
      : placeIn(itemIn(now, entry.setItemId), entry.trackId, songSecondsAt(entry, seconds));
  const [first, last] = songsAtEnds(was, region);
  const startSeconds = place(region.startSeconds, first);
  const endSeconds = place(region.endSeconds, last);
  if (startSeconds === null || endSeconds === null) return null;
  const isAsLong = Math.abs(endSeconds - startSeconds - lengthOf(region)) < SAME;
  // Two songs can have changed places between its ends, and are as long.
  const isAllThere = endOfRun(musicAfter(was, now, region), startSeconds) > endSeconds - SAME;
  return isAsLong && isAllThere ? { startSeconds, endSeconds } : null;
}
