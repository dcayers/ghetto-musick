/**
 * Several effects taken together: how far they can go, where copies of them
 * land, and which of them a box drawn over the lanes touches.
 *
 * Pure, like the rest of the timeline's arithmetic. Effects that are changed
 * together keep their spacing to the millisecond, so what is worked out here
 * is one distance for all of them.
 */

import {
  beatsOf,
  lineIn,
  nearestLine,
  stepsOf,
  type GridLine,
  type Snap,
} from "./song-grid.js";
import type { SetEffect } from "./set-effects-api.js";
import {
  SAME,
  songSeconds,
  type EffectSong,
  type PlacedEffect,
  type SnapsNear,
} from "./set-effects-layout.js";
import { clamp, moveSpan, nextStep, toMs, type EffectSpan } from "./set-effects.js";
import {
  EFFECT_ROW_GAP,
  EFFECT_ROW_HEIGHT,
  effectsLane,
  onSetClock,
  type LaneStack,
} from "./timeline-lanes.js";
import type { SnapPoint } from "./timeline-snap.js";

/** One of a group, with the song it is on. */
export interface Member {
  readonly effect: SetEffect;
  readonly song: EffectSong;
}

/** The shortest an effect may be cut to. Shorter cannot be heard as anything. */
const LEAST_SECONDS = 0.05;

const endOf = (span: EffectSpan): number => span.startSeconds + span.durationSeconds;

/** Where a song goes out, in its own time. */
const goesOut = (song: EffectSong): number => song.inSeconds + song.playedSeconds;

/** These in the order they come in the set, with the song each is on. */
export function membersOf(
  effects: readonly SetEffect[],
  songs: readonly EffectSong[],
): readonly Member[] {
  const byItem = new Map(songs.map((song) => [song.itemId, song]));
  return effects
    .flatMap((effect) => {
      const song = byItem.get(effect.setItemId);
      return song === undefined ? [] : [{ effect, song }];
    })
    .sort((a, b) => startOf(a) - startOf(b));
}

/** When an effect starts, on the set's clock. */
const startOf = ({ effect, song }: Member): number => onSetClock(song, effect.startSeconds);

/**
 * What is in hand as the set has it now, or null when that is not what was
 * taken hold of: one of them has been moved, stretched or taken off since, by
 * an undo or in another window. Kept as it was held, it would take that back.
 *
 * A song that is still being added gets the id of its row at any moment, and
 * its effects with it (`idNow`). That is the same song, and the hold goes on.
 */
export function stillHeld(
  held: readonly SetEffect[],
  effects: readonly SetEffect[],
  idNow: (itemId: string) => string,
): readonly SetEffect[] | null {
  const now = held.flatMap((before) => {
    const effect = effects.find(({ id }) => id === before.id);
    return effect !== undefined &&
      idNow(effect.setItemId) === idNow(before.setItemId) &&
      Math.abs(effect.startSeconds - before.startSeconds) < SAME &&
      Math.abs(effect.durationSeconds - before.durationSeconds) < SAME
      ? [effect]
      : [];
  });
  return now.length === held.length ? now : null;
}

/* -------------------------------------------------------------- moving -- */

/** How far a group can go each way, and which of it is in the way there. */
export interface GroupRoom {
  /** Zero or less. */
  readonly back: number;
  /** Zero or more. */
  readonly on: number;
  readonly stopsBack: Member | null;
  readonly stopsOn: Member | null;
}

/**
 * How far these can go together: until the first of them comes to where its
 * song comes in or goes out. One that is past there already holds the rest
 * back that way, and not the other.
 */
export function groupRoom(members: readonly Member[]): GroupRoom {
  let room: GroupRoom = {
    back: Number.NEGATIVE_INFINITY,
    on: Number.POSITIVE_INFINITY,
    stopsBack: null,
    stopsOn: null,
  };
  for (const member of members) {
    const { effect, song } = member;
    const back = Math.min(0, song.inSeconds - effect.startSeconds);
    const on = Math.max(0, goesOut(song) - endOf(effect));
    if (back > room.back) room = { ...room, back, stopsBack: member };
    if (on < room.on) room = { ...room, on, stopsOn: member };
  }
  return room;
}

/** The line of a song nearest a moment of it, or the moment itself. */
function put(song: EffectSong, seconds: number, snap: Snap): number {
  if (snap === "free") return seconds;
  const beats = beatsOf(song);
  return nearestLine(stepsOf(beats), seconds, lineIn(beats, snap));
}

/**
 * One press of an arrow key, by the beat or the bar of the one it is pressed
 * on. Zero when stopped.
 */
export function nudgedBy(
  held: Member,
  direction: -1 | 1,
  members: readonly Member[],
  line: GridLine = "beat",
): number {
  const { startSeconds } = held.effect;
  const next = nextStep(startSeconds, direction, beatsOf(held.song), line);
  const { back, on } = groupRoom(members);
  const by = toMs(clamp(next - startSeconds, back, on));
  return Math.abs(by) < SAME ? 0 : by;
}

/**
 * How far a group has been dragged, with the pointer at a moment of the set.
 *
 * It is the one in hand that is put on something: a cue, the cursor, a beat or a bar line.
 * The rest go as far as it does, and none of them past what its song plays.
 */
export function groupDraggedBy(
  { effect, song }: Member,
  heldSeconds: number,
  members: readonly Member[],
  snap: Snap,
  near: SnapsNear,
): { readonly seconds: number; readonly snap?: SnapPoint } {
  const { startSeconds, durationSeconds } = effect;
  const { back, on } = groupRoom(members);
  const at = songSeconds(song, heldSeconds);
  // Either end of the one in hand will do, as when it is dragged by itself.
  const points = snap === "free"
    ? []
    : [0, durationSeconds]
        .flatMap((along) => near(song, at + along).map((point) => ({ point, along })))
        .map(({ point, along }) => ({ point, start: point.seconds - along }))
        .sort((a, b) => Math.abs(a.start - at) - Math.abs(b.start - at));
  for (const { point, start } of points) {
    const by = start - startSeconds;
    if (by < back - SAME || by > on + SAME) continue;
    return { seconds: toMs(clamp(by, back, on)), snap: point };
  }
  const start = put(song, at, snap);
  return { seconds: toMs(clamp(start - startSeconds, back, on)) };
}

/**
 * A group on another song, at the same place in it: the first of them on the
 * nearest line there, and the others as far from it as they were. As near as
 * it goes where the song is too short for that.
 */
export function movedToSong(
  members: readonly Member[],
  song: EffectSong,
  snap: Snap = "beat",
): readonly EffectSpan[] {
  const [first] = members;
  if (first === undefined) return [];
  const starts = members.map(({ effect }) => effect.startSeconds);
  const earliest = Math.min(...starts);
  const latestEnd = Math.max(...members.map(({ effect }) => endOf(effect)));
  const onLine = put(song, earliest, snap) - earliest;
  const by = toMs(
    clamp(onLine, -earliest, Math.max(-earliest, song.durationSeconds - latestEnd)),
  );
  // Each is held to the song by itself as well: a group can be longer than it.
  return members.map(({ effect }) => moveSpan(effect, effect.startSeconds + by, song, "free"));
}

/* ------------------------------------------------------------- copying -- */

/** An effect that was copied: all of it but the song it goes on. */
export interface CopiedEffect extends Pick<SetEffect, "kind" | "params"> {
  /** How long after the first of those it was copied with it starts. */
  readonly offsetSeconds: number;
  readonly durationSeconds: number;
}

/**
 * What a copy of these is. Their spacing is the set's, so effects on two songs
 * that are mixed are pasted as they were heard.
 */
export function copiesOf(members: readonly Member[]): readonly CopiedEffect[] {
  const [first] = members;
  if (first === undefined) return [];
  return members.map((member) => ({
    kind: member.effect.kind,
    params: member.effect.params,
    offsetSeconds: toMs(startOf(member) - startOf(first)),
    durationSeconds: member.effect.durationSeconds,
  }));
}

/** A copy, and where in its song it goes. */
export interface LaidCopy<T> {
  readonly of: T;
  readonly song: EffectSong;
  readonly span: EffectSpan;
}

/** Copies that have been given a place, and what could not be. */
export interface LaidCopies<T> {
  readonly laid: readonly LaidCopy<T>[];
  /** How many of them had to be cut short to go in. */
  readonly shortened: number;
  /** How many are not among them: their song has gone out by then. */
  readonly leftOut: number;
}

/**
 * Holds copies to what their songs play. One that would run past where the
 * song goes out is cut short there, and one that would start after it is left
 * out: it would not be heard.
 */
function fitted<T>(copies: readonly LaidCopy<T>[]): LaidCopies<T> {
  let shortened = 0;
  const laid = copies.flatMap((copy): readonly LaidCopy<T>[] => {
    const { startSeconds, durationSeconds } = copy.span;
    const room = Math.floor((goesOut(copy.song) - startSeconds) * 1000 + 1e-6) / 1000;
    if (room >= durationSeconds - SAME) return [copy];
    if (room < LEAST_SECONDS) return [];
    shortened += 1;
    return [{ ...copy, span: { startSeconds, durationSeconds: room } }];
  });
  return { laid, shortened, leftOut: copies.length - laid.length };
}

/** Copied effects on a song, the first of them at a moment of it. */
export function pasted(
  copies: readonly CopiedEffect[],
  song: EffectSong,
  startSeconds: number,
): LaidCopies<CopiedEffect> {
  return fitted(
    copies.map((copy) => ({
      of: copy,
      song,
      span: {
        startSeconds: toMs(startSeconds + copy.offsetSeconds),
        durationSeconds: copy.durationSeconds,
      },
    })),
  );
}

/**
 * A copy of each, straight after the group: on every song, as far along as the
 * ones that are on it last from the start of the first to the end of the last.
 */
export function duplicated(members: readonly Member[]): LaidCopies<SetEffect> {
  const lengths = new Map<string, number>();
  for (const { song } of members) {
    if (lengths.has(song.itemId)) continue;
    const spans = members.filter((other) => other.song === song).map(({ effect }) => effect);
    const from = Math.min(...spans.map((span) => span.startSeconds));
    lengths.set(song.itemId, Math.max(...spans.map(endOf)) - from);
  }
  return fitted(
    members.map(({ effect, song }) => ({
      of: effect,
      song,
      span: {
        startSeconds: toMs(effect.startSeconds + lengths.get(song.itemId)!),
        durationSeconds: effect.durationSeconds,
      },
    })),
  );
}

/** The songs that can be heard at a moment of the set, in playing order: two in a mix. */
export const songsAt = <T extends EffectSong>(songs: readonly T[], seconds: number): readonly T[] =>
  songs.filter(
    ({ startSeconds, playedSeconds }) =>
      startSeconds <= seconds + SAME && startSeconds + playedSeconds > seconds + SAME,
  );

/* ----------------------------------------------------------- selecting -- */

/** A box on the lanes, in pixels from their top left. */
export interface LanesBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The box between two corners, either of which can be any of the four. */
export function boxBetween(
  a: { readonly x: number; readonly y: number },
  b: { readonly x: number; readonly y: number },
): LanesBox {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

/** The effects a box touches, by as much of them as is drawn, in the order they come. */
export function effectsTouching(
  placed: readonly PlacedEffect[],
  stack: LaneStack,
  box: LanesBox,
): readonly string[] {
  return placed
    .filter(({ box: drawn, clip, row }) => {
      const top =
        effectsLane(stack, clip.deck).top +
        EFFECT_ROW_GAP +
        row * (EFFECT_ROW_HEIGHT + EFFECT_ROW_GAP);
      return (
        drawn.x <= box.x + box.width &&
        drawn.x + drawn.width >= box.x &&
        top <= box.y + box.height &&
        top + EFFECT_ROW_HEIGHT >= box.y
      );
    })
    .sort((a, b) => a.span.x - b.span.x)
    .map(({ effect }) => effect.id);
}

/* --------------------------------------------------------------- words -- */

/** "3 effects", "1 effect". */
export const effectCount = (count: number): string => `${count} effect${count === 1 ? "" : "s"}`;

/**
 * How copies went in: "3 effects pasted on Opus at 1:02.4.", and what had to be
 * done to them. `where` is the rest of the first sentence.
 */
export function laidSentence(
  verb: "pasted" | "duplicated",
  { laid, shortened, leftOut }: LaidCopies<unknown>,
  where: string,
): string {
  const all = laid.length + leftOut;
  const many = leftOut === 0 ? effectCount(all) : `${laid.length} of ${effectCount(all)}`;
  return [
    `${many} ${verb}${where}.`,
    ...(shortened === 0
      ? []
      : [`${shortened} cut short, where the song goes out.`]),
    ...(leftOut === 0 ? [] : [`${leftOut} left out: the song has gone out by then.`]),
  ].join(" ");
}
