import { useMemo } from "react";

import type { PlannedSound } from "../../lib/track-source.js";
import { usePlayback } from "../../state/playback.js";

/**
 * What Play's plan says of each song of the open set, by set item.
 *
 * Read from the player's own plan, as `usePlannedOnly` is, so a mark that
 * says Play will skip a song cannot disagree with what Play then does. A song
 * that is not in the set has nothing in here.
 */
export function usePlanSounds(): ReadonlyMap<string, PlannedSound> {
  const plan = usePlayback((state) => state.plan);
  return useMemo(() => new Map(plan.entries.map((entry) => [entry.setItemId, entry])), [plan]);
}
