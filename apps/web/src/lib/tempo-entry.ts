/**
 * What a DJ types about a song's tempo, first beat and key, and what of it
 * there is to save.
 *
 * The API holds the same bounds and has the last word (`bpmSchema`). They are
 * checked here as well so that a slip is pointed out beside the field it is in
 * and not after a trip to the server.
 */

import type { TrackEdits } from "./api.js";
import { formatCueTime } from "./track-analysis.js";
import { parseTime } from "./timeline-trim.js";
import { formatDuration } from "./workspace-data.js";

export const TEMPO_MIN = 40;
export const TEMPO_MAX = 250;

/** Every key there is, around the wheel, in the notation the app shows them in. */
export const CAMELOT_KEYS: readonly string[] = Array.from({ length: 12 }, (_, index) => [
  `${index + 1}A`,
  `${index + 1}B`,
]).flat();

export const isTempo = (bpm: number): boolean => bpm >= TEMPO_MIN && bpm <= TEMPO_MAX;

/** A field as it was read: its value, null when it is empty, or what is wrong with it. */
export type Entry =
  | { readonly value: number | null; readonly problem: null }
  | { readonly value: null; readonly problem: string };

const entered = (value: number | null): Entry => ({ value, problem: null });
const wrong = (problem: string): Entry => ({ value: null, problem });

/** The number in a field, whether or not it can be a tempo. Null when it holds none. */
export function numberIn(text: string): number | null {
  const typed = text.trim().replace(",", ".");
  return /^(\d+\.?\d*|\.\d+)$/.test(typed) ? Number(typed) : null;
}

/**
 * A tempo as it is typed: "128", "127.5" or "127,5". `isImported` is for a song
 * whose tempo no hand has set: what an import said can be put right, but it is
 * not the DJ's to take away.
 */
export function readTempo(text: string, isImported = false): Entry {
  if (text.trim() === "") {
    return isImported
      ? wrong("This tempo came with the song. Type another one to change it.")
      : entered(null);
  }
  const bpm = numberIn(text);
  if (bpm === null) return wrong("Type the tempo as a number, like 128 or 127.5.");
  if (/[.,]\d{3,}$/.test(text.trim())) return wrong("A tempo has at most two decimal places.");
  if (!isTempo(bpm)) return wrong(`A tempo is between ${TEMPO_MIN} and ${TEMPO_MAX} BPM.`);
  return entered(bpm);
}

/** A place in the song as it is typed: "0:00.42", "1:02" or "62". */
export function readFirstBeat(text: string, songSeconds: number | null): Entry {
  if (text.trim() === "") return entered(null);
  const seconds = parseTime(text);
  if (seconds === null) return wrong("Type the time in minutes and seconds, like 0:00.42.");
  if (songSeconds !== null && seconds >= songSeconds) {
    return wrong(`That is after the end of the song, which is ${formatDuration(songSeconds)} long.`);
  }
  return entered(seconds);
}

/**
 * A field that was only looked at still says what it said. An import may have
 * put a tempo there with more decimals than fit, or one out of bounds, and the
 * DJ who came to set the key must not have to put that right first.
 */
export const readUnless = (
  isUntouched: boolean,
  value: number | null,
  read: () => Entry,
): Entry => (isUntouched ? entered(value) : read());

/** A tempo with the decimals it has and no more: "128", "127.5". */
export const tempoText = (bpm: number | null): string =>
  bpm === null ? "" : String(Math.round(bpm * 100) / 100);

/** To the millisecond, which is what is kept: "0:00.420". */
export const firstBeatText = (seconds: number | null): string =>
  seconds === null ? "" : formatCueTime(seconds * 1000);

/** What the dialog can change about a song. */
export interface SongFacts {
  readonly bpm: number | null;
  readonly keySignature: string | null;
  readonly firstBeatSeconds: number | null;
}

/** Only what differs, or null when nothing does. What is not sent is left alone. */
export function editsBetween(before: SongFacts, after: SongFacts): TrackEdits | null {
  const edits: TrackEdits = {
    ...(after.bpm === before.bpm ? {} : { bpm: after.bpm }),
    ...(after.keySignature === before.keySignature ? {} : { keySignature: after.keySignature }),
    ...(after.firstBeatSeconds === before.firstBeatSeconds
      ? {}
      : { firstBeatSeconds: after.firstBeatSeconds }),
  };
  return Object.keys(edits).length === 0 ? null : edits;
}
