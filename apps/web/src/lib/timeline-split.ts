/**
 * Splitting a song of the set in two at the cursor: which song that is,
 * whether it can be cut there, and what becomes of its effects.
 *
 * Pure. The cut is a moment of the song's own audio: the first half goes out
 * there and the second comes in there, so nothing that is heard moves.
 */

import { resolvedSetItems, setClock } from "./set-clock.js";
import { clockTenths } from "./set-effect-text.js";
import type { SetEffect } from "./set-effects-api.js";
import { SAME } from "./set-effects-layout.js";
import { toMs } from "./set-effects.js";
import { beatLengthAt, beatsOf, stepsOf, type SongGrid } from "./song-grid.js";
import type { CursorClip } from "./timeline-cursor.js";
import type { WorkspaceSet, WorkspaceTrack, WorkspaceTransition } from "./workspace-data.js";

/** A song of the set, with how long the mixes at either end of it are. */
export interface SplitSong extends CursorClip {
  readonly itemId: string;
  /** True when where it ends is not known. */
  readonly assumed: boolean;
  /** The whole song's length, or how long it is drawn where that is not known. */
  readonly audioSeconds: number;
  /** The mix into it. Null for a song that is not mixed into. */
  readonly mixIn: SplitMix | null;
  readonly mixOut: SplitMix | null;
}

export interface SplitMix {
  /** The song on the other side of it. */
  readonly title: string;
  readonly seconds: number;
}

/** The songs of a set as the cursor finds them, in playing order. */
export function splitSongs(
  set: WorkspaceSet,
  tracks: readonly WorkspaceTrack[],
  transitions: readonly WorkspaceTransition[],
  /** The beats of a song's own file, or null to count them from its tempo. */
  gridOf: (trackId: string) => SongGrid | null,
): SplitSong[] {
  const items = resolvedSetItems(set, tracks);
  const { slots } = setClock(set, tracks, transitions);
  const mixWith = (at: number, seconds: number): SplitMix | null =>
    seconds > 0 ? { title: items[at]!.track.title, seconds } : null;
  return items.map(({ item, track }, at) => {
    const { startSeconds, durationSeconds, inSeconds, audioSeconds, assumed, overlapSeconds } =
      slots[at]!;
    return {
      itemId: item.id,
      title: track.title,
      bpm: track.bpm,
      grid: gridOf(track.id),
      startSeconds,
      durationSeconds,
      inSeconds,
      audioSeconds,
      assumed,
      mixIn: mixWith(at - 1, slots[at - 1]?.overlapSeconds ?? 0),
      mixOut: mixWith(at + 1, overlapSeconds),
    };
  });
}

/** Where to cut a song, in its own time, or why it is not to be cut. */
export type Cut =
  | { readonly song: SplitSong; readonly atSeconds: number }
  | { readonly reason: string };

const endOf = (song: SplitSong): number => song.startSeconds + song.durationSeconds;

/**
 * The song to cut with the cursor at a moment of the set.
 *
 * `itemId` is the one that was asked for by name, from its menu or beside it.
 * Otherwise it is the one the cursor is in. In a mix that is two, and no song
 * is cut inside a mix, so there all that has to be told is which was meant.
 */
export function cutAt(
  songs: readonly SplitSong[],
  seconds: number,
  { itemId = null, selectedItemId = null }: {
    readonly itemId?: string | null;
    readonly selectedItemId?: string | null;
  } = {},
): Cut {
  const under = songs.filter(
    (song) => song.startSeconds < seconds - SAME && endOf(song) > seconds + SAME,
  );
  if (itemId !== null) {
    const asked = songs.find((song) => song.itemId === itemId);
    if (asked === undefined) return { reason: "That song is no longer in the set." };
    if (!under.includes(asked)) {
      const isAtEdge =
        Math.abs(asked.startSeconds - seconds) <= SAME || Math.abs(endOf(asked) - seconds) <= SAME;
      return {
        reason: isAtEdge
          ? `The cursor is at the ${seconds > asked.startSeconds + SAME ? "end" : "start"} of ${asked.title}. Move it to where the song should be cut.`
          : `The cursor is not in ${asked.title}. Move it to where the song should be cut.`,
      };
    }
    return cutOf(asked, seconds);
  }

  const [first, second] = under;
  if (first === undefined) {
    return {
      reason:
        songs.length === 0
          ? "There is no song to split."
          : "The cursor is between two songs, or at an end of the set. Move it to where a song should be cut.",
    };
  }
  if (second === undefined) return cutOf(first, seconds);
  const meant = under.find((song) => song.itemId === selectedItemId);
  return meant === undefined
    ? {
        reason: `The cursor is in ${first.title} and ${second.title}, where they are mixed. Move it out of the mix to split one of them.`,
      }
    : cutOf(meant, seconds);
}

function cutOf(song: SplitSong, seconds: number): Cut {
  const { title, mixIn, mixOut } = song;
  const atSeconds = toMs(song.inSeconds + seconds - song.startSeconds);
  const before = seconds - song.startSeconds;
  const after = endOf(song) - seconds;

  const inside = [
    mixIn !== null && before < mixIn.seconds - SAME ? mixIn : null,
    mixOut !== null && after < mixOut.seconds - SAME ? mixOut : null,
  ].find((mix) => mix !== null);
  if (inside !== undefined) {
    return {
      reason: `${title} cannot be split inside its mix with ${inside!.title}. Move the cursor out of the mix.`,
    };
  }

  const beat = beatLengthAt(stepsOf(beatsOf(song)), atSeconds);
  const beatText = beatsOf(song) === null ? "half a second" : "a beat";
  if (before < beat - SAME) {
    return { reason: `${title} cannot be split less than ${beatText} after it comes in.` };
  }
  if (song.assumed && atSeconds > song.audioSeconds / 2 + SAME) {
    return { reason: tooLateToGuess(song, Math.max(beat, 2 * (mixIn?.seconds ?? 0))) };
  }
  if (after < beat - SAME) {
    return { reason: `${title} cannot be split less than ${beatText} before it goes out.` };
  }

  // A mix takes up half of a song at most, and each half is a song. One that is
  // too short for the mix at its end would cut the mix down.
  if (mixIn !== null && before < 2 * mixIn.seconds - SAME) {
    return { reason: tooShort(song, mixIn, "first", song.startSeconds + 2 * mixIn.seconds) };
  }
  if (mixOut !== null && after < 2 * mixOut.seconds - SAME) {
    return { reason: tooShort(song, mixOut, "second", endOf(song) - 2 * mixOut.seconds) };
  }
  return { song, atSeconds };
}

/**
 * Why a song is not cut past the middle of a length that is a guess. What comes
 * in later than that is taken to go on for half of the guess (`playedStretch`),
 * which is past where the song ends now, and every song after it would move.
 */
function tooLateToGuess(song: SplitSong, leastSeconds: number): string {
  const why = `The library has no length for ${song.title}, so a second half from here would be drawn longer than what is left of it.`;
  const limit = Math.min(
    song.startSeconds + song.audioSeconds / 2 - song.inSeconds,
    endOf(song) - 2 * (song.mixOut?.seconds ?? 0),
  );
  // Down to a tenth, or the time that is given could be one that is too late.
  const shown = Math.floor(limit * 10 + 1e-6) / 10;
  return shown < song.startSeconds + leastSeconds - SAME
    ? `${why} Set where the song goes out first.`
    : `${why} Move the cursor to ${clockTenths(shown)} or earlier, or set where the song goes out first.`;
}

/** Why a half that is shorter than its mix needs cannot be, and where there is room. */
function tooShort(
  song: SplitSong,
  mix: SplitMix,
  half: "first" | "second",
  limitSeconds: number,
): string {
  const why = `Splitting ${song.title} here would shorten its mix with ${mix.title}: the ${half} half has to be twice as long as the mix.`;
  const [from, until] = [
    song.startSeconds + 2 * (song.mixIn?.seconds ?? 0),
    endOf(song) - 2 * (song.mixOut?.seconds ?? 0),
  ];
  if (from > until + SAME) return `${why} There is no room in this song for that.`;
  return `${why} Move the cursor to ${clockTenths(limitSeconds)} or ${half === "first" ? "later" : "earlier"}.`;
}

/** What a split does to one effect. Null for a half it is not on. */
export interface SplitEffect {
  readonly first: Pick<SetEffect, "startSeconds" | "durationSeconds" | "params"> | null;
  readonly second: Pick<SetEffect, "startSeconds" | "durationSeconds" | "params"> | null;
}

/**
 * An effect of a song that is cut, on the half that has the music it is over,
 * or cut there itself where that is both of them.
 *
 * A filter or a level that moves goes on moving as it did: the first part goes
 * as far as it had got by the cut, and the second takes over from there. With
 * the whole sweep in both, it would jump back at the cut and run twice as fast.
 */
export function splitEffect(effect: SetEffect, atSeconds: number): SplitEffect {
  const { startSeconds, durationSeconds, params } = effect;
  const endSeconds = startSeconds + durationSeconds;
  const whole = { startSeconds, durationSeconds, params };
  if (endSeconds <= atSeconds + SAME) return { first: whole, second: null };
  if (startSeconds >= atSeconds - SAME) return { first: null, second: whole };

  const [before, after] = splitParams(effect, (atSeconds - startSeconds) / durationSeconds);
  return {
    first: { startSeconds, durationSeconds: toMs(atSeconds - startSeconds), params: before },
    second: {
      startSeconds: atSeconds,
      durationSeconds: toMs(endSeconds - atSeconds),
      params: after,
    },
  };
}

/** Fine enough that the two parts of a sweep meet, and short enough to read. */
const toThousandths = (value: number): number => Math.round(value * 1000) / 1000;

function splitParams(
  effect: SetEffect,
  share: number,
): readonly [SetEffect["params"], SetEffect["params"]] {
  if (effect.kind !== "filter" && effect.kind !== "gain") return [effect.params, effect.params];
  const { from, to } = effect.params;
  const middle = toThousandths(from + (to - from) * share);
  return [
    { ...effect.params, to: middle },
    { ...effect.params, from: middle },
  ];
}

/** "Opus is split at 1:10. The second half comes in there, at position 3." */
export const splitSentence = (title: string, atSeconds: number, position: number): string =>
  `${title} is split at ${clockTenths(atSeconds)}. The second half comes in there, at position ${position + 1} of the set.`;
