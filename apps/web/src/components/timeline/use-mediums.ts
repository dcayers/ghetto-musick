import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import type { Slot } from "../set-lane.js";
import { playability, type PlaybackMedium } from "../../lib/playback/plan.js";
import {
  getSpotifyConnection,
  spotifyAccessOf,
  spotifyConnectionQueryKey,
} from "../../lib/spotify-api.js";
import { usePlayback } from "../../state/playback.js";
import { useWorkspace } from "../../state/workspace.js";

const NOTHING_LEARNED: ReadonlyMap<string, string> = new Map();

/**
 * What plays each track drawn: a file here, the Spotify app, or nothing.
 *
 * For the set this is the player's own plan, so the timeline cannot say one
 * thing and Play do another. A pair that is not in the set has no plan to
 * read; the same rule is asked directly, with the connection's status from the
 * query the top bar already keeps.
 */
export function useMediums(
  slots: readonly Slot[],
  isPair: boolean,
): readonly (PlaybackMedium | null)[] {
  const plan = usePlayback((state) => state.plan);
  const live = useWorkspace((state) => state.source === "live");
  const connection = useQuery({
    queryKey: spotifyConnectionQueryKey,
    queryFn: getSpotifyConnection,
    enabled: live && isPair,
    staleTime: 60_000,
    retry: false,
  });
  const access = live ? spotifyAccessOf(connection.data, connection.isError) : "unconfigured";

  return useMemo(
    () =>
      slots.map((slot, position) =>
        isPair
          ? playability(slot.track, NOTHING_LEARNED, access).medium
          : (plan.entries[position]?.medium ?? null),
      ),
    [slots, isPair, plan, access],
  );
}
