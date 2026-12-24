/**
 * Effect clips on the editor's lanes: how big each is drawn and which row it
 * takes, and where a clip that is being dragged would come to rest.
 *
 * Pure, like the geometry it builds on (`timeline-lanes.ts`). The songs come
 * from the timeline's own clips, so an effect is wherever its song is.
 *
 * An effect is kept in the song's own time and a trim does not touch it
 * (ADR-0018), so trimming a song slides its effects along the clip, and can
 * leave one partly or wholly outside what plays. `playedPart` says which.
 */

import type { SetEffect } from "./set-effects-api.js";
import { clockTenths } from "./set-effect-text.js";
import { beatsOf, lineIn, type Snap } from "./song-grid.js";
import {
  clamp,
  drawnSpan,
  moveSpan,
  placeSpan,
  snapStep,
  songAt,
  stackRows,
  toMs,
  stretchSpan,
  type EffectEdge,
  type EffectSpan,
  type EffectTarget,
  type SongTime,
} from "./set-effects.js";
import {
  outOf,
  onSetClock,
  spanBox,
  type Box,
  type DeckId,
  type TimeScale,
  type TimelineClip,
} from "./timeline-lanes.js";
import { snapTo, type SnapPoint } from "./timeline-snap.js";

/**
 * How much of an effect the set plays, by where its song comes in and goes out.
 * Times are the song's own.
 */
export interface PlayedPart {
  readonly startSeconds: number;
  readonly endSeconds: number;
  /** Which side of what plays it is wholly on, or null when some of it is heard. */
  readonly unplayed: "before" | "after" | null;
  /** True when the song comes in part of the way through it. */
  readonly isCutIn: boolean;
  /** True when the song goes out part of the way through it. */
  readonly isCutOut: boolean;
}

/** The stretch of a song that plays: a clip on the timeline, or an entry in Play's plan. */
export interface PlayedSong {
  readonly inSeconds: number;
  readonly outSeconds: number;
  /** The whole song's length. One that goes out there has not been trimmed there. */
  readonly audioSeconds: number;
}

/** Stored to the millisecond, so two times this close are the same one. */
export const SAME = 0.0015;

export function playedPart(effect: EffectSpan, song: PlayedSong): PlayedPart {
  const { inSeconds, outSeconds } = song;
  const { startSeconds } = effect;
  const endSeconds = startSeconds + effect.durationSeconds;
  // The library counts whole seconds, so an effect at the very end of a song
  // that plays to its end can be up to one past it, and is still heard.
  const isTrimmedOut = outSeconds < song.audioSeconds;
  const until = isTrimmedOut ? outSeconds : outSeconds + 1;
  const unplayed =
    endSeconds <= inSeconds + SAME ? "before" : startSeconds >= until - SAME ? "after" : null;
  return {
    startSeconds: clamp(startSeconds, inSeconds, outSeconds),
    endSeconds: clamp(endSeconds, inSeconds, outSeconds),
    unplayed,
    isCutIn: unplayed === null && startSeconds < inSeconds - SAME,
    isCutOut: unplayed === null && isTrimmedOut && endSeconds > outSeconds + SAME,
  };
}

/**
 * What a trim has done to an effect, as clauses for its name; none when
 * nothing.
 */
export function trimNotes(title: string, part: PlayedPart, song: PlayedSong): string[] {
  const comesIn = `${title} comes in at ${clockTenths(song.inSeconds)}`;
  const goesOut = `${title} goes out at ${clockTenths(song.outSeconds)}`;
  if (part.unplayed === "before") return [`Not played: ${comesIn}, after this ends`];
  // Past the end of the audio itself is not the trim's doing, and is said as such.
  if (part.unplayed === "after" && song.outSeconds >= song.audioSeconds) return [];
  if (part.unplayed === "after") return [`Not played: ${goesOut}, before this starts`];
  return [
    ...(part.isCutIn ? [`${comesIn}, part of the way through this`] : []),
    ...(part.isCutOut ? [`${goesOut}, part of the way through this`] : []),
  ];
}

/** Room for a clip's mark and nothing else, and about the least a mouse can hit. */
export const MIN_EFFECT_WIDTH = 26;

export interface PlacedEffect {
  readonly effect: SetEffect;
  /** The song it is on. */
  readonly clip: TimelineClip;
  /** Exactly the stretch of the song it covers, as far as that is played. */
  readonly span: Box;
  /**
   * What is drawn and pressed: the span, or more where the span is too thin to
   * be either. Zoomed out, eight bars of an hour-long set is five pixels.
   */
  readonly box: Box;
  /** Counted from the top of its deck's effects lane. */
  readonly row: number;
  /** True when it runs past the end of its song and is drawn to the end. */
  readonly isCut: boolean;
  /** What of it is played, and what a trim of its song has taken off. */
  readonly played: PlayedPart;
  /** That in words, for its name. */
  readonly notes: readonly string[];
}

export interface EffectLayout {
  readonly placed: readonly PlacedEffect[];
  readonly rows: Readonly<Record<DeckId, number>>;
}

/** Places every effect whose song is on the timeline. */
export function placeEffects(
  effects: readonly SetEffect[],
  clips: readonly (TimelineClip & { readonly title: string })[],
  scale: TimeScale,
): EffectLayout {
  const byItem = new Map(clips.map((clip) => [clip.itemId, clip]));
  const unstacked = effects.flatMap((effect) => {
    const clip = byItem.get(effect.setItemId);
    if (clip === undefined) return [];
    const { isCut } = drawnSpan(effect, clip.audioSeconds);
    const song = {
      inSeconds: clip.inSeconds,
      outSeconds: outOf(clip),
      audioSeconds: clip.audioSeconds,
    };
    const played = playedPart(effect, song);
    // One that is not played has no stretch of the clip to be drawn over. It
    // is kept at the end it is off, as wide as a mark: on the timeline, on its
    // own song, and somewhere to take hold of it and bring it back.
    const span = spanBox(
      onSetClock(clip, played.startSeconds),
      onSetClock(clip, played.endSeconds),
      scale,
    );
    const songStart = scale.toX(clip.startSeconds);
    const songEnd = scale.toX(clip.startSeconds + clip.durationSeconds);
    const width = Math.max(span.width, MIN_EFFECT_WIDTH);
    // Widened to the right, and to the left only against the end of the song:
    // where a clip starts is the thing about it that has to be true.
    const x = Math.max(songStart, Math.min(span.x, songEnd - width));
    const notes = trimNotes(clip.title, played, song);
    return [{ effect, clip, span, box: { x, width }, isCut, played, notes }];
  });

  const rows: Record<DeckId, number> = { a: 0, b: 0 };
  const rowOf = new Map<SetEffect, number>();
  for (const deck of ["a", "b"] as const) {
    const onDeck = unstacked.filter((entry) => entry.clip.deck === deck);
    const stacked = stackRows(onDeck.map((entry) => entry.box));
    onDeck.forEach((entry, index) => rowOf.set(entry.effect, stacked.rows[index]!));
    rows[deck] = stacked.count;
  }
  return {
    placed: unstacked.map((entry) => ({ ...entry, row: rowOf.get(entry.effect)! })),
    rows,
  };
}

/** A song an effect can be laid on, with what placing one needs to know. */
export interface EffectSong extends EffectTarget, SongTime {
  readonly trackId: string;
  readonly title: string;
}

/** What is being held, and what it was when it was taken hold of. */
export interface EffectGrab {
  /** The whole clip, or one of its edges. */
  readonly part: "body" | EffectEdge;
  readonly origin: SetEffect;
  /** From the held point to the pointer, so it does not jump under the cursor. */
  readonly offsetSeconds: number;
}

export interface PointerPlace {
  /** On the set's clock. */
  readonly seconds: number;
  readonly deck: DeckId;
}

/**
 * The moment being held, on the set's clock: the clip's start, or the edge.
 *
 * Where it is drawn, for an edge and for a clip that is not played, because
 * that is what the pointer is on. So taking hold of one that is off the end of
 * its song and moving it a little brings it in, and not a little nearer.
 */
export function heldMoment(part: EffectGrab["part"], effect: EffectSpan, song: EffectSong): number {
  const drawn = drawnSpan(effect, song.durationSeconds);
  const at = part === "end" ? drawn.endSeconds : drawn.startSeconds;
  const stretch = {
    inSeconds: song.inSeconds,
    outSeconds: song.inSeconds + song.playedSeconds,
    audioSeconds: song.durationSeconds,
  };
  const isWhereDrawn = part === "body" && playedPart(effect, stretch).unplayed === null;
  return onSetClock(
    song,
    isWhereDrawn ? at : clamp(at, stretch.inSeconds, stretch.outSeconds),
  );
}

/** Where in a song a moment on the set's clock is. */
export const songSeconds = (song: EffectSong, seconds: number): number =>
  song.inSeconds + seconds - song.startSeconds;

/** What there is to snap to near a moment of a song, nearest first. */
export type SnapsNear = (song: EffectSong, seconds: number) => readonly SnapPoint[];

const NOTHING_NEAR: SnapsNear = () => [];

/** A clip as it would be, and what it is snapped to if it is snapped to something. */
export interface SnappedSpan extends EffectSpan {
  readonly snap?: SnapPoint;
}

/** A clip taken there by a snap has to be worth having: a beat of it, at least. */
const isWorthHaving = (span: EffectSpan, song: SongTime): boolean =>
  span.durationSeconds >=
  Math.min(snapStep(beatsOf(song), span.startSeconds), song.durationSeconds) - SAME;

/**
 * A new clip over the part of a song that plays, at a moment on the set's
 * clock. Cut short where the song goes out: past there it would not be heard.
 */
export function newSpan(
  song: EffectSong,
  setSeconds: number,
  snap: Snap = "beat",
  near: SnapsNear = NOTHING_NEAR,
): SnappedSpan {
  const at = songSeconds(song, setSeconds);
  const part = { ...song, durationSeconds: song.inSeconds + song.playedSeconds };
  const snapped = snapTo(snap === "free" ? [] : near(song, at), ({ seconds }) => {
    const span = placeSpan(seconds, part, "free", song.inSeconds);
    return Math.abs(span.startSeconds - seconds) < SAME && isWorthHaving(span, part) ? span : null;
  });
  return snapped === null
    ? placeSpan(at, part, snap, song.inSeconds)
    : { ...snapped.placed, snap: snapped.point };
}

/**
 * A new clip at the cursor, exactly there, where the cursor holds still. In
 * the last beat of a song there is no room for one, and it goes on the beat
 * before.
 */
export function cursorSpan(song: EffectSong, setSeconds: number): EffectSpan {
  const exact = newSpan(song, setSeconds, "free");
  return isWorthHaving(exact, song) ? exact : newSpan(song, setSeconds);
}

/** Whether a song is on at a moment of the set. */
export const plays = (song: EffectSong, seconds: number): boolean =>
  seconds >= song.startSeconds && seconds < song.startSeconds + song.playedSeconds;

/** The cursor, for something that is put on a song at it. */
export interface AtCursor {
  /** On the set's clock. */
  readonly seconds: number;
  /** It is the playhead, going along. */
  readonly isRunning: boolean;
  /** What things snap to just now. */
  readonly snap: Snap;
  /** What a cursor can have been put on, in the song's time: its cues, its mixes' ends. */
  readonly places: readonly SnapPoint[];
}

/**
 * What something put at the cursor is held to. Nothing where the cursor stands,
 * because the DJ stood it there, and the nearest line to one that is running
 * along.
 *
 * With bars, a cursor can stand between two bar lines: it was put there by a
 * key, or before bars were chosen. What is put there goes on the nearer, unless
 * the cursor stands on something that a drag would have been caught by.
 */
function heldTo(song: EffectSong, { seconds, isRunning, snap, places }: AtCursor): Snap {
  if (isRunning || snap === "free") return snap;
  const at = songSeconds(song, seconds);
  const isOnPlace = places.some((place) => Math.abs(place.seconds - at) < SAME);
  return !isOnPlace && lineIn(beatsOf(song), snap) === "bar" ? "bar" : "free";
}

/**
 * Where an effect goes that is added to a song without being put anywhere: at
 * the cursor when it is on this song, and where the song comes in when it is
 * not.
 */
export function addedSpan(song: EffectSong, cursor: AtCursor): EffectSpan {
  // Freely, because where a song comes in need not be on a beat: a cue is not.
  if (!plays(song, cursor.seconds)) return newSpan(song, song.startSeconds, "free");
  const snap = heldTo(song, cursor);
  return snap === "free"
    ? cursorSpan(song, cursor.seconds)
    : newSpan(song, cursor.seconds, snap);
}

/** The same for the first of what is pasted, as a moment of the song. */
export function pasteStart(song: EffectSong, cursor: AtCursor): number {
  const until = song.startSeconds + song.playedSeconds;
  const isOnSong =
    cursor.seconds >= song.startSeconds - SAME && cursor.seconds < until - SAME;
  if (!isOnSong) return song.inSeconds;
  const snap = heldTo(song, cursor);
  return snap === "free"
    ? Math.max(song.inSeconds, songSeconds(song, cursor.seconds))
    : newSpan(song, cursor.seconds, snap).startSeconds;
}

/** Which of the two songs of a mix. */
export type MixSide = "out" | "in";

/**
 * An effect over exactly a mix, in the time of the song it is laid on. Null
 * when the two songs do not overlap, and there is nothing to be over.
 *
 * Not put on the beat: the mix is where the DJ said it is, and an effect that
 * began a little before it would be heard over the song alone.
 */
export function mixEffectSpan(
  mix: { readonly startSeconds: number; readonly endSeconds: number },
  song: EffectSong,
): EffectSpan | null {
  const startSeconds = toMs(songSeconds(song, mix.startSeconds));
  const endSeconds = toMs(songSeconds(song, mix.endSeconds));
  if (endSeconds - startSeconds < SAME) return null;
  return { startSeconds, durationSeconds: toMs(endSeconds - startSeconds) };
}

/**
 * Where a held clip is with the pointer here.
 *
 * Moving goes to whichever song is under the pointer. Between two songs it
 * stays on the one it was last on, against the nearer end, so it never drops
 * off the timeline.
 *
 * Something near the edge in hand is taken before the beat or the bar line. A clip being moved
 * has two edges to line up, and either will do.
 */
export function dragged(
  grab: EffectGrab,
  pointer: PointerPlace,
  songs: readonly EffectSong[],
  lastItemId: string,
  to: Snap,
  near: SnapsNear = NOTHING_NEAR,
): (SnappedSpan & { readonly setItemId: string }) | null {
  const own = songs.find((song) => song.itemId === lastItemId);
  const held = pointer.seconds - grab.offsetSeconds;
  const { origin, part } = grab;
  if (part !== "body") {
    if (own === undefined) return null;
    const at = songSeconds(own, held);
    const snapped = snapTo(to === "free" ? [] : near(own, at), ({ seconds }) => {
      const span = stretchSpan(origin, part, seconds, own, "free");
      const edge = part === "start" ? span.startSeconds : span.startSeconds + span.durationSeconds;
      return Math.abs(edge - seconds) < SAME && isWorthHaving(span, own) ? span : null;
    });
    return snapped === null
      ? { ...stretchSpan(origin, part, at, own, to), setItemId: own.itemId }
      : { ...snapped.placed, setItemId: own.itemId, snap: snapped.point };
  }
  const song = songAt(songs, pointer.deck, pointer.seconds) ?? own;
  if (song === undefined) return null;
  const at = songSeconds(song, held);
  const length = Math.min(origin.durationSeconds, song.durationSeconds);
  // Each point with how far the clip's start is from its beginning there.
  const ends = to === "free"
    ? []
    : [0, length]
        .flatMap((along) => near(song, at + along).map((point) => ({ ...point, along })))
        .sort((a, b) => Math.abs(a.seconds - a.along - at) - Math.abs(b.seconds - b.along - at));
  for (const { along, ...point } of ends) {
    const span = moveSpan(origin, point.seconds - along, song, "free");
    if (Math.abs(span.startSeconds + along - point.seconds) >= SAME) continue;
    return { ...span, setItemId: song.itemId, snap: point };
  }
  return { ...moveSpan(origin, at, song, to), setItemId: song.itemId };
}
