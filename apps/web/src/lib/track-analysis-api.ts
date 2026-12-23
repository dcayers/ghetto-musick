import type { paths } from "@flowgraph/api-client";

import { api, ApiError } from "./api.js";

/**
 * A track's stored timing data — its beat grid and cue points — through the
 * generated client.
 *
 * Its own request rather than a field on every track: the library pages a
 * thousand tracks at a time and only the one open in the inspector needs its
 * markers. Types are projected out of `paths` rather than restated, for the
 * reason `graph-api.ts` gives.
 */

export type TrackAnalysis =
  paths["/v1/tracks/{trackId}/analysis"]["get"]["responses"][200]["content"]["application/json"];

export type TrackCue = TrackAnalysis["cues"][number];
export type BeatGridMarker = TrackAnalysis["beatGrid"][number];
export type MusicalPosition = NonNullable<TrackCue["musicalPosition"]>;

/** Every track's analysis sits under this prefix, so one import refreshes them all. */
export const TRACK_ANALYSIS_QUERY_PREFIX = ["track-analysis"] as const;

export const trackAnalysisQueryKey = (trackId: string) =>
  [...TRACK_ANALYSIS_QUERY_PREFIX, trackId] as const;

export async function getTrackAnalysis(trackId: string): Promise<TrackAnalysis> {
  const { data, error, response } = await api.GET("/v1/tracks/{trackId}/analysis", {
    params: { path: { trackId } },
  });
  if (error || !data) {
    const message =
      typeof error === "object" && error && "message" in error
        ? String((error as { message: unknown }).message)
        : "Failed to load this track's markers";
    throw new ApiError(message, response.status);
  }
  return data;
}
