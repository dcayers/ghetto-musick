/**
 * Where a song is, from the last time its player was asked.
 *
 * For a song another app plays. All there is to go by is an answer every few
 * seconds that was already old when it came, and a song that plays on at the
 * same speed in between.
 */

/** A place in a song, and the moment it was there. */
export interface PlaceReading {
  readonly songSeconds: number;
  /** In milliseconds, on the clock the place is asked for by. */
  readonly atMs: number;
}

/**
 * The longest a question may take for its answer to be a place. The player
 * looked somewhere in between, so half of this is how far off it can be: a
 * quarter of a second, or half a beat at 120 BPM. Any further, and a first beat
 * that is tapped along to it may be nearer to another beat.
 */
export const SLOWEST_ANSWER_MS = 500;

/** Older than this, and the song may have been paused or moved since. */
export const OLDEST_READING_MS = 12_000;

/**
 * An answer as a reading: the place was right half-way between asking and
 * hearing. Null for one that took too long to say when that was.
 */
export function readingFrom(
  songSeconds: number,
  askedAtMs: number,
  answeredAtMs: number,
): PlaceReading | null {
  const tookMs = answeredAtMs - askedAtMs;
  if (tookMs < 0 || tookMs > SLOWEST_ANSWER_MS) return null;
  return { songSeconds, atMs: askedAtMs + tookMs / 2 };
}

/** Where the song is by now, if it has played on. Null when that is anybody's guess. */
export function placeAt(reading: PlaceReading | null, nowMs: number): number | null {
  if (reading === null) return null;
  const sinceMs = nowMs - reading.atMs;
  if (sinceMs < 0 || sinceMs > OLDEST_READING_MS) return null;
  return reading.songSeconds + sinceMs / 1000;
}
