/**
 * Effect clips on the editor's lanes: how big each is drawn and which row it
 * takes, and where a clip that is being dragged would come to rest.
 *
 * Pure, like the geometry it builds on (`timeline-lanes.ts`). The songs come
 * from the timeline's own clips, so an effect is wherever its song is.
 */

import type { SetEffect } from "./set-effects-api.js";
import {
  drawnSpan,
  moveSpan,
  songAt,
  stackRows,
  stretchSpan,
  type EffectEdge,
  type EffectSpan,
  type EffectTarget,
  type SongTime,
} from "./set-effects.js";
import {
  spanBox,
  type Box,
  type DeckId,
  type TimeScale,
  type TimelineClip,
} from "./timeline-lanes.js";

/** Room for a clip's mark and nothing else, and about the least a mouse can hit. */
export const MIN_EFFECT_WIDTH = 26;

export interface PlacedEffect {
  readonly effect: SetEffect;
  /** The song it is on. */
  readonly clip: TimelineClip;
  /** Exactly the stretch of the song it covers. */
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
}

export interface EffectLayout {
  readonly placed: readonly PlacedEffect[];
  readonly rows: Readonly<Record<DeckId, number>>;
}

/** Places every effect whose song is on the timeline. */
export function placeEffects(
  effects: readonly SetEffect[],
  clips: readonly TimelineClip[],
  scale: TimeScale,
): EffectLayout {
  const byItem = new Map(clips.map((clip) => [clip.itemId, clip]));
  const unstacked = effects.flatMap((effect) => {
    const clip = byItem.get(effect.setItemId);
    if (clip === undefined) return [];
    const drawn = drawnSpan(effect, clip.durationSeconds);
    const span = spanBox(
      clip.startSeconds + drawn.startSeconds,
      clip.startSeconds + drawn.endSeconds,
      scale,
    );
    const songStart = scale.toX(clip.startSeconds);
    const songEnd = scale.toX(clip.startSeconds + clip.durationSeconds);
    const width = Math.max(span.width, MIN_EFFECT_WIDTH);
    // Widened to the right, and to the left only against the end of the song:
    // where a clip starts is the thing about it that has to be true.
    const x = Math.max(songStart, Math.min(span.x, songEnd - width));
    return [{ effect, clip, span, box: { x, width }, isCut: drawn.isCut }];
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

/** The moment being held, on the set's clock: the clip's start, or the edge. */
export function heldMoment(part: EffectGrab["part"], effect: EffectSpan, song: EffectSong): number {
  const drawn = drawnSpan(effect, song.durationSeconds);
  return song.startSeconds + (part === "end" ? drawn.endSeconds : drawn.startSeconds);
}

/**
 * Where a held clip is with the pointer here.
 *
 * Moving goes to whichever song is under the pointer. Between two songs it
 * stays on the one it was last on, against the nearer end, so it never drops
 * off the timeline.
 */
export function dragged(
  grab: EffectGrab,
  pointer: PointerPlace,
  songs: readonly EffectSong[],
  lastItemId: string,
  isFree: boolean,
): (EffectSpan & { readonly setItemId: string }) | null {
  const own = songs.find((song) => song.itemId === lastItemId);
  const held = pointer.seconds - grab.offsetSeconds;
  if (grab.part !== "body") {
    if (own === undefined) return null;
    const span = stretchSpan(grab.origin, grab.part, held - own.startSeconds, own, isFree);
    return { ...span, setItemId: own.itemId };
  }
  const song = songAt(songs, pointer.deck, pointer.seconds) ?? own;
  if (song === undefined) return null;
  const span = moveSpan(grab.origin, held - song.startSeconds, song, isFree);
  return { ...span, setItemId: song.itemId };
}
