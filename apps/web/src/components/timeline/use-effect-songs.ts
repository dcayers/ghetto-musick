import { useMemo } from "react";

import { useSongMarks } from "./use-song-marks.js";
import { resolvedSetItems, setClock } from "../../lib/set-clock.js";
import type { EffectSong } from "../../lib/set-effects-layout.js";
import { timelineClips } from "../../lib/timeline-lanes.js";
import { useWorkspace } from "../../state/workspace.js";

/**
 * The songs of the open set as effects are laid on them, in playing order.
 *
 * For what edits effects without the timeline being there. The timeline has
 * its own, which are where an edge in hand has them.
 */
export function useEffectSongs(): readonly EffectSong[] {
  const set = useWorkspace((state) => state.set);
  const tracks = useWorkspace((state) => state.tracks);
  const transitions = useWorkspace((state) => state.transitions);
  const items = useMemo(() => resolvedSetItems(set, tracks), [set, tracks]);
  const marks = useSongMarks(useMemo(() => items.map(({ track }) => track), [items]));
  return useMemo(
    () =>
      timelineClips(
        items.map(({ item, track }) => ({ itemId: item.id, trackId: track.id })),
        setClock(set, tracks, transitions),
      ).map((clip) => {
        const { id, title, bpm } = items[clip.position]!.track;
        return {
          ...clip,
          title,
          bpm,
          grid: marks.get(id)?.grid ?? null,
          durationSeconds: clip.audioSeconds,
          playedSeconds: clip.durationSeconds,
        };
      }),
    [items, marks, set, tracks, transitions],
  );
}
