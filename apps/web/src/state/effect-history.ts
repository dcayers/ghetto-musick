/**
 * The arithmetic of effect edits on the undo stack: folding one into the one
 * before it, and taking one that the server refused back out from under those
 * made since.
 *
 * An op holds a clip whole, as it was and as it became, so undoing one never
 * depends on what else has happened. That also means a refused edit is written
 * into every op after it. `without` is what takes it out of them.
 */

import type { SetEffect } from "../lib/set-effects-api.js";
import type { EditOp, EffectOp, HistoryEntry } from "./workspace.js";

/** What can be changed about a clip on its own: where it is, and what it does. */
const PARTS = ["place", "params"] as const;
type Part = (typeof PARTS)[number];

/** Settings are flat objects of numbers and one word. */
export function sameParams(a: SetEffect["params"], b: SetEffect["params"]): boolean {
  if (a === b) return true;
  const other = b as Record<string, unknown>;
  return Object.entries(a).every(([key, value]) => other[key] === value);
}

const isSamePart = (part: Part, a: SetEffect, b: SetEffect): boolean =>
  part === "params"
    ? sameParams(a.params, b.params)
    : a.setItemId === b.setItemId &&
      a.startSeconds === b.startSeconds &&
      a.durationSeconds === b.durationSeconds;

/** A clip with some of its parts as they are in another version of it. */
function withParts(clip: SetEffect, from: SetEffect, parts: readonly Part[]): SetEffect {
  if (parts.length === 0) return clip;
  const { setItemId, startSeconds, durationSeconds, params } = from;
  return {
    ...clip,
    ...(parts.includes("place") ? { setItemId, startSeconds, durationSeconds } : {}),
    ...(parts.includes("params") ? { params } : {}),
  } as SetEffect;
}

export const inverseEffect = (op: EffectOp): EffectOp => ({ ...op, from: op.to, to: op.from });

/** Whether an op leaves its clip just as it found it. */
export const isNoChange = ({ from, to }: EffectOp): boolean =>
  from === null || to === null
    ? from === to
    : PARTS.every((part) => isSamePart(part, from, to));

/** What takes one edit to a clip out from under the newer ones: see `without`. */
export interface Without {
  /**
   * To be given the newer ones in the order they were made. Answers with each as
   * it is without the refused one, or with null where nothing is left of it. An
   * edit that says the same thing again (where the clip is, or what it does)
   * stands, and starts from where the refused one did.
   */
  readonly next: (op: EffectOp) => EffectOp | null;
  /** The clip itself without it, given what is on screen. */
  readonly clip: (here: SetEffect | null) => SetEffect | null;
  /**
   * The same from here on, for edits that have been undone. They were made on
   * those given so far, and the ones that come after were not made on them.
   */
  readonly aside: () => Without;
}

/** Takes one edit to a clip out from under the newer ones. */
export function without(refused: EffectOp): Without {
  const { from, to } = refused;
  const isBoth = from !== null && to !== null;
  return withoutParts(
    refused,
    isBoth ? PARTS.filter((part) => !isSamePart(part, from, to)) : [],
    false,
  );
}

function withoutParts(
  refused: EffectOp,
  given: readonly Part[],
  wasEditedSince: boolean,
): Without {
  const { from, to } = refused;
  let parts = given;
  // One that was taken out can have been put back, by an undo, and edited since.
  let isEditedSince = wasEditedSince;
  return {
    aside: () => withoutParts(refused, parts, isEditedSince),
    next: (op) => {
      // Never made, so there was nothing to edit.
      if (from === null) return null;
      isEditedSince = true;
      if (op.from === null) return op;
      const start = withParts(op.from, from, parts);
      if (op.to === null) return { ...op, from: start };
      const { from: before, to: after } = op;
      parts = parts.filter((part) => isSamePart(part, before, after));
      return { ...op, from: start, to: withParts(after, from, parts) };
    },
    clip: (here) => {
      if (from === null) return null;
      if (to === null) return isEditedSince ? here : (here ?? from);
      return here === null ? null : withParts(here, from, parts);
    },
  };
}

/**
 * An entry with other effect ops in place of its own, or null with nothing
 * left. Splitting a song is more than what it does to the effects on it.
 *
 * One of its own that comes to nothing stays. Two moves of a group can be one
 * entry that ends where it began, and the second be refused for each in turn.
 * So does any with `isMore`, for when more is to be taken out of it.
 */
export function withOps(
  entry: HistoryEntry,
  ops: readonly EffectOp[],
  isMore = false,
): HistoryEntry | null {
  const own = effectOps(entry);
  const left = ops.filter((op) => isMore || own.includes(op) || !isNoChange(op));
  const besides = (held: readonly EditOp[]) => held.filter((op) => op.op !== "changeEffect");
  const reapply = [...besides(entry.reapply), ...left];
  if (reapply.length === 0) return null;
  return { ...entry, revert: [...besides(entry.revert), ...left.map(inverseEffect)], reapply };
}

/**
 * An edit's ops without what it did to effects on a song that the server never
 * made. One that took an effect off that song again is of the effect going from
 * where it had been before to where it is now.
 *
 * To be given a run of edits one by one, oldest first. `strays` gathers what
 * each effect was before it was put on the song, and still holds it at the end
 * for those that never left it. `before` is asked for that where the edit that
 * put it there is not one of the run.
 */
export function leaveSongOut(
  ops: readonly EffectOp[],
  isOnIt: (effect: SetEffect | null) => boolean,
  strays: Map<string, SetEffect | null>,
  before: (op: EffectOp) => SetEffect | null = ({ from }) => from,
): readonly EffectOp[] {
  return ops.flatMap((op) => {
    if (!isOnIt(op.from) && !isOnIt(op.to)) return [op];
    if (!strays.has(op.effectId)) strays.set(op.effectId, before(op));
    if (isOnIt(op.to)) return [];

    const from = strays.get(op.effectId) ?? null;
    strays.delete(op.effectId);
    // Put on the song and taken off it again, and never anywhere else.
    return from === null && op.to === null ? [] : [{ ...op, from }];
  });
}

/** The effect edits an entry holds. */
export const effectOps = ({ reapply }: Pick<HistoryEntry, "reapply">): readonly EffectOp[] =>
  reapply.filter((op) => op.op === "changeEffect");

/**
 * Two edits to the same clips as one entry, or null when they are two steps.
 *
 * A held arrow key nudges a clip many times, and one Cmd-Z takes it back to
 * where it was. Only the same edit to the same clips, and never one that added
 * or removed them. Two of a clip's settings are two edits, however soon one
 * follows the other.
 */
export function coalesceEffects(previous: HistoryEntry, entry: HistoryEntry): HistoryEntry | null {
  if (previous.kind !== entry.kind) return null;
  const [first, last] = [effectOps(previous), effectOps(entry)];
  if (first.length === 0 || first.length !== last.length) return null;
  // Two splits of a song can be about the same clips. They are two steps.
  if (first.length !== previous.reapply.length) return null;

  const joined: EffectOp[] = [];
  for (const op of first) {
    const next = last.find((other) => other.effectId === op.effectId);
    if (next === undefined) return null;
    if (op.from === null || op.to === null || next.to === null) return null;
    if (changedSettings(op) !== changedSettings(next)) return null;
    joined.push({ ...op, to: next.to });
  }
  return {
    ...previous,
    label: entry.label,
    at: entry.at,
    revert: joined.map(inverseEffect),
    reapply: joined,
  };
}

/** The names of the settings an op changes, as one string to compare. */
function changedSettings({ from, to }: EffectOp): string {
  const before: Record<string, unknown> = { ...from?.params };
  return Object.entries({ ...to?.params })
    .filter(([name, value]) => before[name] !== value)
    .map(([name]) => name)
    .join();
}
