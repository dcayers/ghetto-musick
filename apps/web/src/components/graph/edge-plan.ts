import {
  barsText,
  isUnsetBars,
  setTrackIds,
  techniqueSpec,
  transitionBetween,
  type WorkspaceSet,
  type WorkspaceTransition,
} from "../../lib/workspace-data.js";

/**
 * What an edge says about the plan: its technique, its length, and where in
 * the open set it is played.
 *
 * Pure, and shared by the two places that have to agree. The canvas measures a
 * label's text to find room for it (`edge-label-layout.ts`) and the edge draws
 * it (`transition-edge.tsx`); a word one of them left out is a label drawn
 * wider than the gap it was given.
 */

/** One place in the running order a transition is played, counted from one. */
export interface SetLeg {
  readonly from: number;
  readonly to: number;
}

const NO_LEGS: readonly SetLeg[] = [];

/**
 * The transitions the open set plays, with where each one falls.
 *
 * The match is `transitionBetween`'s, the same one the timeline and the set
 * clock use, so the graph cannot mark a different route from the one those
 * play when a pair has more than one. A pair the set plays twice keeps both
 * places: showing only the first would say the second hand-over is unplanned.
 */
export function setPathLegs(
  set: WorkspaceSet,
  transitions: readonly WorkspaceTransition[],
): ReadonlyMap<string, readonly SetLeg[]> {
  const legs = new Map<string, SetLeg[]>();
  const order = setTrackIds(set);
  for (let index = 0; index < order.length - 1; index += 1) {
    const from = order[index];
    const to = order[index + 1];
    if (from === undefined || to === undefined) continue;
    const transition = transitionBetween(transitions, from, to);
    if (transition === null) continue;
    const leg = { from: index + 1, to: index + 2 };
    const known = legs.get(transition.id);
    if (known === undefined) legs.set(transition.id, [leg]);
    else known.push(leg);
  }
  return legs;
}

/** The legs of one transition, or none when the set does not play it. */
export function legsOf(
  path: ReadonlyMap<string, readonly SetLeg[]>,
  transitionId: string,
): readonly SetLeg[] {
  return path.get(transitionId) ?? NO_LEGS;
}

export interface EdgeLabelParts {
  /** "2 → 3", or null when the open set does not play this transition. */
  readonly position: string | null;
  readonly technique: string;
  /** "16 bars", "— bars" while no length is set, or null when left out. */
  readonly bars: string | null;
}

/**
 * The words on an edge's label.
 *
 * The length is left out below the zoom at which nodes drop to a simplified
 * chip. Every label stops being enlarged at that same zoom, so there the
 * length would be too small to read, would crowd the technique words that
 * still are, and would cost an element on every edge at the one moment they
 * are all on screen (ADR-0011). The set's positions stay at every zoom: only
 * the edges the set plays carry one, and finding the path is what the DJ has
 * zoomed out to do.
 */
export function edgeLabelParts(input: {
  readonly technique: string;
  readonly bars: number | null | undefined;
  readonly legs: readonly SetLeg[];
  readonly simplified: boolean;
}): EdgeLabelParts {
  return {
    position:
      input.legs.length === 0
        ? null
        : input.legs.map((leg) => `${leg.from} → ${leg.to}`).join(", "),
    technique: techniqueSpec(input.technique).label,
    bars: input.simplified ? null : barsText(input.bars),
  };
}

/** The same words as one string, for measuring how much room they need. */
export function edgeLabelText(parts: EdgeLabelParts): string {
  return [parts.position, parts.technique, parts.bars].filter((part) => part !== null).join("  ");
}

/**
 * The edge's accessible name: everything its stroke, chip and place in the
 * set say to an eye.
 *
 * One function for both elements that carry it, React Flow's edge and the
 * label's button. They were built separately once, and one of them read an
 * unset length aloud as "null bars".
 *
 * An unset length is said, not skipped. The label shows it as a state of its
 * own, and a name that leaves it out tells a screen reader user the
 * transition is planned when it is not.
 */
export function edgeName(input: {
  readonly technique: string;
  readonly bars: number | null | undefined;
  readonly legs: readonly SetLeg[];
  readonly fromTitle: string | null;
  readonly toTitle: string | null;
  readonly isAiSuggested: boolean;
}): string {
  const endpoints =
    input.fromTitle !== null && input.toTitle !== null
      ? ` from ${input.fromTitle} to ${input.toTitle}`
      : "";
  const length = isUnsetBars(input.bars) ? "length not set" : `${input.bars} bars`;
  const place =
    input.legs.length === 0
      ? // The quieter stroke is the only thing that says "alternative" on
        // screen; it has to be said out loud too (§17).
        "alternative route"
      : `${input.legs.map((leg) => `${leg.from} to ${leg.to}`).join(" and ")} in the set`;
  return [
    `${techniqueSpec(input.technique).label}${endpoints}`,
    length,
    ...(input.isAiSuggested ? ["AI suggested"] : []),
    place,
  ].join(", ");
}
