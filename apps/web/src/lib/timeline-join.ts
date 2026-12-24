/**
 * Making one song of two parts of it again: which two parts are meant, whether
 * they can be joined, and what the joined clip is.
 *
 * Pure, and the inverse of `timeline-split.ts`. Two parts can be joined when
 * the song plays through them as if it were not cut: the second is next to the
 * first in the set and comes in exactly where the first goes out. So nothing
 * that is heard moves, and nothing after them does.
 */

import { resolvedSetItems, setClock } from "./set-clock.js";
import { clockTenths } from "./set-effect-text.js";
import type { SetEffect } from "./set-effects-api.js";
import { SAME } from "./set-effects-layout.js";
import type {
  WorkspaceSet,
  WorkspaceSetItem,
  WorkspaceTrack,
  WorkspaceTransition,
} from "./workspace-data.js";

/** The set that parts are looked for in. */
export interface JoinSet {
  readonly set: WorkspaceSet;
  readonly tracks: readonly WorkspaceTrack[];
  readonly transitions: readonly WorkspaceTransition[];
}

/** One place in the set, with the part of its song that plays there. */
export interface SongPart {
  readonly item: WorkspaceSetItem;
  readonly title: string;
  /** On the set's clock. */
  readonly startSeconds: number;
  readonly endSeconds: number;
  /** In the song's own time. */
  readonly inSeconds: number;
  readonly outSeconds: number;
  readonly audioSeconds: number;
  /** True when where it goes out is not known. */
  readonly assumed: boolean;
  /** How long the mix out of it is. */
  readonly mixSeconds: number;
}

/** Two parts to make one of, or why that cannot be done. */
export type Join =
  | {
      readonly first: SongPart;
      readonly second: SongPart;
      /** The mixes at its ends that a longer song leaves more room for, by the other song. */
      readonly longerMixes: readonly string[];
    }
  | { readonly reason: string };

/** The longest note the server keeps on a song of a set. */
const LONGEST_NOTE = 2000;

const isSame = (a: number, b: number): boolean => Math.abs(a - b) <= SAME;

function partsOf({ set, tracks, transitions }: JoinSet): SongPart[] {
  const { slots } = setClock(set, tracks, transitions);
  return resolvedSetItems(set, tracks).map(({ item, track }, at) => {
    const { startSeconds, durationSeconds, inSeconds, audioSeconds, assumed, overlapSeconds } =
      slots[at]!;
    return {
      item,
      title: track.title,
      startSeconds,
      endSeconds: startSeconds + durationSeconds,
      inSeconds,
      outSeconds: inSeconds + durationSeconds,
      audioSeconds,
      assumed,
      mixSeconds: overlapSeconds,
    };
  });
}

/* --------------------------------------------------- the clip it becomes -- */

/** The notes of both, the first's and then the second's on a new line. */
const joinedNotes = (first: string | null, second: string | null): string | null =>
  first === null || second === null ? (first ?? second) : `${first}\n${second}`;

/**
 * The first part as the whole of the two: in where it came in, and out where
 * the second went out. It is the same set item, so what is known by its id
 * (the selection, its effects) is still about it.
 */
export const joinedItem = (
  first: WorkspaceSetItem,
  second: WorkspaceSetItem,
): WorkspaceSetItem => ({
  ...first,
  notes: joinedNotes(first.notes, second.notes),
  inSeconds: first.inSeconds ?? null,
  outSeconds: second.outSeconds ?? null,
});

/** The set with two of its items as one, in the place of the first. */
export const joinedSet = (
  set: WorkspaceSet,
  first: WorkspaceSetItem,
  second: WorkspaceSetItem,
): WorkspaceSet => ({
  ...set,
  items: set.items
    .filter(({ id }) => id !== second.id)
    .map((item) => (item.id === first.id ? joinedItem(first, second) : item)),
});

/* ----------------------------------------------------- which two are meant -- */

/**
 * Whether the next song of the set is this one again: its next part, or the
 * whole song once more. It is where the clip has "Join with the next part".
 */
export function isFollowedByItself(set: WorkspaceSet, itemId: string): boolean {
  const at = set.items.findIndex(({ id }) => id === itemId);
  return at !== -1 && set.items[at]!.trackId === set.items[at + 1]?.trackId;
}

/**
 * The part that comes after one. The next song of the set when it is the same
 * one, wherever it comes in. Further on, only one that goes on exactly from
 * here: a song can also be in a set twice, and those are not two parts of it.
 */
function partAfter(parts: readonly SongPart[], first: SongPart): SongPart | undefined {
  const at = parts.indexOf(first);
  return parts.find(
    (part, index) =>
      index > at &&
      part.item.trackId === first.item.trackId &&
      (index === at + 1 || isSame(part.inSeconds, first.outSeconds)),
  );
}

/** A part and the next one, asked for in the clip's menu or beside it. */
export function joinWithNext(inSet: JoinSet, itemId: string): Join {
  const parts = partsOf(inSet);
  const first = parts.find(({ item }) => item.id === itemId);
  if (first === undefined) return { reason: "That song is no longer in the set." };
  const second = partAfter(parts, first);
  return second === undefined
    ? { reason: `${first.title} has no other part after it to join it with.` }
    : joinOf(inSet, first, second);
}

/**
 * The two parts to join with the cursor at a moment of the set: the two that
 * meet there, or else the one it is in and the next, or the one before.
 */
export function joinAt(
  inSet: JoinSet,
  seconds: number,
  selectedItemId: string | null = null,
): Join {
  const parts = partsOf(inSet);
  if (parts.length === 0) return { reason: "There is no song to join." };

  const pairs = parts.flatMap((first) => {
    const second = partAfter(parts, first);
    return second === undefined ? [] : [{ first, second }];
  });
  // A split leaves the cursor right here. Two that do not follow on can meet as
  // well, and then the one that comes in may still go with the next.
  const meeting = pairs.find(
    ({ first, second }) => isSame(first.endSeconds, seconds) && isSame(second.startSeconds, seconds),
  );
  const met = meeting && joinOf(inSet, meeting.first, meeting.second);
  if (met !== undefined && "first" in met) return met;

  // Where a song starts it is in that song: it is the one Play would start.
  const under = parts.filter(
    (part) => part.startSeconds <= seconds + SAME && part.endSeconds > seconds + SAME,
  );
  if (under.length === 0) {
    return {
      reason: "The cursor is at the end of the set. Move it into one of the parts to join.",
    };
  }
  const pairsWith = (part: SongPart) => [
    ...pairs.filter(({ first }) => first === part),
    ...pairs.filter(({ second }) => second === part),
  ];
  // In a mix it is in two songs. Most often only one of them is in parts.
  const inParts = under.filter((part) => pairsWith(part).length > 0);
  const meant = under.find(({ item }) => item.id === selectedItemId) ?? inParts[0] ?? under[0]!;
  if (inParts.length > 1 && meant.item.id !== selectedItemId) {
    const [one, other] = inParts;
    return {
      reason: `The cursor is in ${one!.title} and ${other!.title}, where they are mixed. Select the one to join, or move the cursor out of the mix.`,
    };
  }

  const joins = pairsWith(meant).map(({ first, second }) => joinOf(inSet, first, second));
  return (
    joins.find((join) => "first" in join) ??
    met ??
    joins[0] ?? { reason: `${meant.title} has no other part next to it to join it with.` }
  );
}

/* ------------------------------------------------- whether they can be one -- */

function joinOf(inSet: JoinSet, first: SongPart, second: SongPart): Join {
  const { title } = first;
  const { items } = inSet.set;
  const [from, to] = [items.indexOf(first.item), items.indexOf(second.item)];
  if (to !== from + 1) return { reason: inTheWay(inSet, title, items.slice(from + 1, to)) };

  if (first.assumed || first.outSeconds > first.audioSeconds - SAME) {
    return { reason: `The first part plays ${title} to its end, so there is nothing of it to go on with.` };
  }
  if (!isSame(second.inSeconds, first.outSeconds)) return { reason: doNotMeet(first, second) };

  const notes = joinedNotes(first.item.notes, second.item.notes) ?? "";
  if (notes.length > LONGEST_NOTE) {
    return { reason: `The notes on the two parts of ${title} are too long to keep on one clip.` };
  }

  const before = partsOf(inSet);
  const after = partsOf({ ...inSet, set: joinedSet(inSet.set, first.item, second.item) });
  const at = before.findIndex(({ item }) => item.id === first.item.id);
  // Where a song of unknown length ends is a guess that goes by where it comes
  // in (`playedStretch`). The two parts can have been guessed longer than one.
  if (!isSame(after[at]!.outSeconds, second.outSeconds)) {
    return {
      reason: `The library has no length for ${title}, so one clip would be drawn shorter than the two parts are, and every song after it would move. Set where the second part goes out first.`,
    };
  }

  // A mix is cut down to half of the shorter song, and this one gets longer.
  const isLonger = (was: SongPart | undefined, is: SongPart | undefined) =>
    (is?.mixSeconds ?? 0) > (was?.mixSeconds ?? 0) + SAME;
  return {
    first,
    second,
    longerMixes: [
      ...(isLonger(before[at - 1], after[at - 1]) ? [before[at - 1]!.title] : []),
      ...(isLonger(before[at + 1], after[at]) ? [before[at + 2]!.title] : []),
    ],
  };
}

function inTheWay(
  { tracks }: JoinSet,
  title: string,
  between: readonly WorkspaceSetItem[],
): string {
  const [one] = between;
  const what =
    between.length > 1
      ? `${between.length} songs are`
      : `${tracks.find(({ id }) => id === one!.trackId)?.title ?? "Another song"} is`;
  return `${what} between the two parts of ${title}. Move or remove ${between.length > 1 ? "them" : "it"} first.`;
}

function doNotMeet(first: SongPart, second: SongPart): string {
  const goal = first.outSeconds;
  if (!second.assumed && second.outSeconds <= goal + SAME) {
    return `The second part is over at ${clockTenths(second.outSeconds)}, before the first goes out at ${clockTenths(goal)}, so it cannot go on from there.`;
  }
  // Tenths are what every other time is shown in. Where the two would read the
  // same, what is between them is what has to be seen.
  const comesIn = clockTenths(second.inSeconds);
  const shown = comesIn === clockTenths(goal) ? clockExact(second.inSeconds) : comesIn;
  return `The second part comes in at ${shown}, not where the first goes out. Trim it to ${clockExact(goal)} first.`;
}

/**
 * A time with all of it, for one that is to be typed: "1:52", "1:52.131". A
 * song that was cut on a beat goes out between two tenths, and tenths typed
 * would never bring the two parts together.
 */
function clockExact(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  const rest = ms % 1000;
  const whole = clockTenths((ms - rest) / 1000);
  return rest === 0 ? whole : `${whole}.${String(rest).padStart(3, "0").replace(/0+$/, "")}`;
}

/* --------------------------------------------------------------- effects -- */

/**
 * How many effects are heard for longer once the parts are one. Each goes on
 * past the end of its own part, over music that the other one plays.
 *
 * It is what pulling a clip's edge back out does as well: an effect belongs to
 * a place in the song, and is heard there whenever that plays.
 */
export function effectsUncovered(
  effects: readonly Pick<SetEffect, "setItemId" | "startSeconds" | "durationSeconds">[],
  { first, second }: { readonly first: SongPart; readonly second: SongPart },
): number {
  return effects.filter(({ setItemId, startSeconds, durationSeconds }) => {
    const other = { [first.item.id]: second, [second.item.id]: first }[setItemId];
    return (
      other !== undefined &&
      startSeconds < other.outSeconds - SAME &&
      startSeconds + durationSeconds > other.inSeconds + SAME
    );
  }).length;
}

/** "Opus is one clip again, joined at 1:52. It is at position 2 of the set." */
export function joinSentence(
  { first, longerMixes }: { readonly first: SongPart; readonly longerMixes: readonly string[] },
  position: number,
  uncovered: number,
): string {
  const { title, outSeconds } = first;
  return [
    `${title} is one clip again, joined at ${clockTenths(outSeconds)}. It is at position ${position + 1} of the set.`,
    ...(longerMixes.length === 0
      ? []
      : [
          `There is more of it to mix, so ${longerMixes.length > 1 ? "its mixes" : "its mix"} with ${longerMixes.join(" and ")} ${longerMixes.length > 1 ? "are" : "is"} longer now.`,
        ]),
    ...(uncovered === 0
      ? []
      : [
          uncovered === 1
            ? "1 effect goes on past the join, and is heard there now."
            : `${uncovered} effects go on past the join, and are heard there now.`,
        ]),
  ].join(" ");
}
