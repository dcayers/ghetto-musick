import { useMemo } from "react";

import { plannedOnlyReason } from "../../lib/set-effects.js";
import { usePlayback } from "../../state/playback.js";

/**
 * Why the effects on each song will not be heard, by set item. A song that is
 * not in here is played from a file on this computer, and its effects are.
 *
 * Read from the player's own plan, so the timeline and the inspector cannot
 * promise a sound that Play does not make.
 */
export function usePlannedOnly(): ReadonlyMap<string, string> {
  const plan = usePlayback((state) => state.plan);
  return useMemo(() => {
    const reasons = new Map<string, string>();
    for (const entry of plan.entries) {
      const reason = plannedOnlyReason(entry.title, entry.medium, entry.silentBecause);
      if (reason !== null) reasons.set(entry.setItemId, reason);
    }
    return reasons;
  }, [plan]);
}
