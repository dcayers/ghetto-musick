import { useMemo } from "react";

import { resolvedSetItems, setClock } from "../lib/set-clock.js";
import type { TimelineSlot } from "../lib/timeline-layout.js";
import { useWorkspace } from "../state/workspace.js";

/**
 * When an item of the open set plays and how much of its song that is, or null
 * when it is not in the set.
 *
 * From the set clock, as every view of the set is, so the inspector states the
 * numbers the timeline draws.
 */
export function usePlayedSlot(itemId: string | null): TimelineSlot | null {
  const set = useWorkspace((state) => state.set);
  const tracks = useWorkspace((state) => state.tracks);
  const transitions = useWorkspace((state) => state.transitions);
  return useMemo(() => {
    if (itemId === null) return null;
    const at = resolvedSetItems(set, tracks).findIndex(({ item }) => item.id === itemId);
    return setClock(set, tracks, transitions).slots[at] ?? null;
  }, [itemId, set, tracks, transitions]);
}
