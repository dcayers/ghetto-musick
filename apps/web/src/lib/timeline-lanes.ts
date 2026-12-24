/**
 * The timeline editor's lanes, and where each track's clip sits on them.
 *
 * Lanes are data: the gutter's names, the lane backgrounds and every clip's
 * vertical position are read from one stack, so adding a lane is adding a row
 * to `EDITOR_LANES` and drawing what goes in it. Nothing else has to move.
 *
 * ## For a layer that draws on a lane
 *
 * `TimeScale` turns seconds into pixels and back at the current zoom, and
 * `TimelineClip` says which set item a clip is, which lane it is on, when it
 * starts and how long it runs. Something positioned in a track's own time sits
 * at `scale.toX(clip.startSeconds + offsetSeconds)`.
 */

import type { TimelineLayout } from "./timeline-layout.js";

/* --------------------------------------------------------------- lanes -- */

export type DeckId = "a" | "b";

export interface LaneSpec {
  readonly id: string;
  /** What the lane holds, which decides what may be dropped on it. */
  readonly kind: "deck" | "transitions";
  /** The deck it belongs to, or null for a lane both decks share. */
  readonly deck: DeckId | null;
  /** The name in the gutter. */
  readonly label: string;
  /** Pixels. */
  readonly height: number;
}

export interface Lane extends LaneSpec {
  /** Pixels from the top of the stack. */
  readonly top: number;
}

export interface LaneStack {
  readonly lanes: readonly Lane[];
  /** The stack's whole height, gaps included. */
  readonly height: number;
}

/** Pixels between two lanes. */
export const LANE_GAP = 4;

/** The transitions run between the decks, where the mix they plan happens. */
export const EDITOR_LANES: readonly LaneSpec[] = [
  { id: "deck-a", kind: "deck", deck: "a", label: "Deck A", height: 96 },
  { id: "transitions", kind: "transitions", deck: null, label: "Mixes", height: 72 },
  { id: "deck-b", kind: "deck", deck: "b", label: "Deck B", height: 96 },
];

export function stackLanes(specs: readonly LaneSpec[], gap = LANE_GAP): LaneStack {
  const lanes: Lane[] = [];
  let top = 0;
  for (const spec of specs) {
    lanes.push({ ...spec, top });
    top += spec.height + gap;
  }
  return { lanes, height: Math.max(0, top - gap) };
}

/** The lane a deck's clips are drawn on. */
export function deckLane(stack: LaneStack, deck: DeckId): Lane {
  return stack.lanes.find((lane) => lane.kind === "deck" && lane.deck === deck)!;
}

/** The lane the transition blocks are drawn on. */
export function transitionLane(stack: LaneStack): Lane {
  return stack.lanes.find((lane) => lane.kind === "transitions")!;
}

/**
 * The deck a track plays on, by its place in the running order.
 *
 * They alternate, as they do in a booth, so the two sides of a mix are never
 * on one lane. Two clips on the same lane cannot meet either: a mix is at most
 * half of the shorter track, so a track has always finished before the
 * next-but-one comes in.
 */
export function deckFor(position: number): DeckId {
  return position % 2 === 0 ? "a" : "b";
}

/* --------------------------------------------------------------- scale -- */

/** Seconds to pixels and back, at one zoom. */
export interface TimeScale {
  readonly pxPerSecond: number;
  /** Whole pixels from the start of the set. */
  readonly toX: (seconds: number) => number;
  /** The moment at a pixel, never before the start of the set. */
  readonly toSeconds: (x: number) => number;
}

/**
 * Positions are rounded once, from the *time*, never accumulated from rounded
 * widths: accumulating would drift a long set's last clip off its ruler tick
 * by a pixel per track. It also means two things that share a moment share a
 * pixel, which is what keeps a transition block flush with both clips' edges.
 */
export function timeScale(pxPerSecond: number): TimeScale {
  return {
    pxPerSecond,
    toX: (seconds) => Math.round(seconds * pxPerSecond),
    toSeconds: (x) => (pxPerSecond > 0 ? Math.max(0, x / pxPerSecond) : 0),
  };
}

/* --------------------------------------------------------------- clips -- */

/** One track in the set, as the editor draws it. */
export interface TimelineClip {
  /** The set item, not the track: a set may play one track twice. */
  readonly itemId: string;
  readonly trackId: string;
  /** Place among the clips drawn, from 0. */
  readonly position: number;
  readonly deck: DeckId;
  readonly startSeconds: number;
  /** The whole track's length, which runs under the mix into the next one. */
  readonly durationSeconds: number;
  /** True when the length is a stand-in for one that is not known. */
  readonly assumed: boolean;
}

/** One clip per layout slot. `items` are the set items the layout was built from. */
export function timelineClips(
  items: readonly { readonly itemId: string; readonly trackId: string }[],
  layout: TimelineLayout,
): TimelineClip[] {
  return layout.slots.flatMap((slot, position) => {
    const item = items[position];
    if (!item) return [];
    return [
      {
        itemId: item.itemId,
        trackId: item.trackId,
        position,
        deck: deckFor(position),
        startSeconds: slot.startSeconds,
        durationSeconds: slot.durationSeconds,
        assumed: slot.assumed,
      },
    ];
  });
}

export interface Box {
  readonly x: number;
  readonly width: number;
}

/** A stretch of time as a box. At least a pixel wide, so it is never lost. */
export function spanBox(startSeconds: number, endSeconds: number, scale: TimeScale): Box {
  const x = scale.toX(startSeconds);
  return { x, width: Math.max(1, scale.toX(endSeconds) - x) };
}

export function clipBox(clip: TimelineClip, scale: TimeScale): Box {
  return spanBox(clip.startSeconds, clip.startSeconds + clip.durationSeconds, scale);
}
