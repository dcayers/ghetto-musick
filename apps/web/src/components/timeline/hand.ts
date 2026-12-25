/**
 * What is in hand on the timeline, of all there is to take hold of.
 *
 * Each handle keeps its own drag, and knows only its own pointer. A second
 * finger can come down on another one meanwhile, and two drags at once would
 * each be worked out from a clock that the other is changing. So there is one
 * hand for all of them, and it is asked before any of them is taken.
 */

/**
 * An edge of a clip or of a mix, the cursor on the ruler, an end of the loop
 * there, an effect, the box that selects, or the frame on the overview.
 */
export type Holdable = "edge" | "cursor" | "loop" | "effect" | "box" | "view";

export interface Hand {
  /** Takes hold of something for `owner`. False when something is held already. */
  readonly take: (owner: object, what: Holdable) => boolean;
  /** Lets go, if it is `owner` that has it. */
  readonly letGo: (owner: object) => void;
  readonly holding: () => Holdable | null;
}

export function createHand(): Hand {
  let held: { readonly owner: object; readonly what: Holdable } | null = null;
  return {
    take: (owner, what) => {
      if (held !== null) return false;
      held = { owner, what };
      return true;
    },
    letGo: (owner) => {
      if (held?.owner === owner) held = null;
    },
    holding: () => held?.what ?? null,
  };
}

const NAMES: Readonly<Record<Holdable, string>> = {
  edge: "edge",
  cursor: "cursor",
  loop: "loop",
  effect: "effect",
  box: "selection box",
  view: "overview",
};

/**
 * Why nothing is taken out or copied by a key just now, or null when it can be:
 * something is in hand, and what the key is for may be that, or be under it.
 */
export function editWaitsFor(held: Holdable | null, edit: string): string | null {
  return held === null ? null : `Let go of the ${NAMES[held]} first, then ${edit}.`;
}

/**
 * Why the keys do not move the cursor just now, or null when they do. An edge
 * in hand moves the clock, so what a key found for the cursor to be on would
 * be somewhere else once it is let go. And the cursor goes where it is held.
 */
export function cursorWaitsFor(held: Holdable | null): string | null {
  if (held === "edge") return "Let go of the edge first, then move the cursor.";
  if (held === "cursor") return "Let go of the cursor first, then move it with the keys.";
  return null;
}
