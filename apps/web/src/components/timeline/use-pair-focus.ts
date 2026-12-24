import { useState } from "react";

import { isPlayedBySet } from "../../lib/timeline-pair.js";
import type { WorkspaceTransition } from "../../lib/workspace-data.js";
import { useWorkspace } from "../../state/workspace.js";

/** Enough to find a transition again after its id has changed. */
type TransitionRef = Pick<
  WorkspaceTransition,
  "id" | "sourceTrackId" | "targetTrackId" | "technique"
>;

/**
 * The transition being edited on its own, when it is not one the set plays.
 *
 * The graph holds many edges the set does not use, and any of them can be
 * selected and brought here. Decided when the selection *changes* and then
 * held, rather than read off the selection as it stands: pressing one of the
 * pair's two tracks selects that track, and moving a track in the set can
 * separate the pair whose transition is selected. Neither is the DJ asking to
 * be taken somewhere else.
 */
export function usePairFocus(order: readonly string[]): {
  pair: WorkspaceTransition | null;
  leave: () => void;
} {
  const tracks = useWorkspace((state) => state.tracks);
  const transitions = useWorkspace((state) => state.transitions);
  const selectedId = useWorkspace((state) => state.selectedTransitionId);
  const [seenId, setSeenId] = useState<string | null>(null);
  const [focus, setFocus] = useState<TransitionRef | null>(null);

  if (selectedId !== seenId) {
    setSeenId(selectedId);
    const selected = transitions.find((tx) => tx.id === selectedId);
    if (selected) setFocus(isPlayedBySet(selected, order, transitions) ? null : selected);
  }

  // By id first. A transition drawn a moment ago changes id when the server
  // answers, and one put back by undo comes back under a new one.
  const found =
    focus === null
      ? undefined
      : (transitions.find((tx) => tx.id === focus.id) ??
        transitions.find(
          (tx) =>
            tx.sourceTrackId === focus.sourceTrackId &&
            tx.targetTrackId === focus.targetTrackId &&
            tx.technique === focus.technique,
        ));
  const hasTracks =
    found !== undefined &&
    [found.sourceTrackId, found.targetTrackId].every((id) => tracks.some((track) => track.id === id));

  return {
    // An edit elsewhere can put the pair into the set, and then the set is
    // the better place to see it.
    pair: hasTracks && !isPlayedBySet(found, order, transitions) ? found : null,
    leave: () => setFocus(null),
  };
}
