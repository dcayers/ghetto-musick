/**
 * Which transitions the open set plays, and what is said about one it does not.
 *
 * The graph holds every transition the DJ has drawn; the set uses the ones
 * between its neighbours. Any of them can be opened on the timeline, so the
 * timeline has to know which kind it was handed.
 */

import {
  techniqueSpec,
  transitionBetween,
  type WorkspaceTransition,
} from "./workspace-data.js";

/**
 * True when the set plays this transition: its two tracks are neighbours in
 * that order, and of the transitions between them it is the one the set uses.
 */
export function isPlayedBySet(
  transition: WorkspaceTransition,
  order: readonly string[],
  transitions: readonly WorkspaceTransition[],
): boolean {
  return (
    areNeighbours(transition, order) &&
    transitionBetween(transitions, transition.sourceTrackId, transition.targetTrackId)?.id ===
      transition.id
  );
}

function areNeighbours(transition: WorkspaceTransition, order: readonly string[]): boolean {
  return order.some(
    (trackId, index) =>
      trackId === transition.sourceTrackId && order[index + 1] === transition.targetTrackId,
  );
}

/** Why a transition is not in the set, as a sentence. */
export function outsideSetReason(
  transition: WorkspaceTransition,
  order: readonly string[],
  transitions: readonly WorkspaceTransition[],
  setName: string | null,
): string {
  if (setName === null) return "There is no set open, so this mix is not in one.";
  const used = transitionBetween(transitions, transition.sourceTrackId, transition.targetTrackId);
  // Two transitions can join one pair with different techniques, and a set
  // plays one of them.
  if (areNeighbours(transition, order) && used !== null) {
    return `${setName} plays ${techniqueSpec(used.technique).label} between these two, so this mix is not in it.`;
  }
  return `These two tracks are not next to each other in ${setName}, so this mix is not in it.`;
}
