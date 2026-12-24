import { useMemo } from "react";
import { useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query";

import { songCues, type SongCue } from "../../lib/song-cues.js";
import { beatsOf, handGrid, readGrid, type SongGrid } from "../../lib/song-grid.js";
import {
  getTrackAnalysis,
  trackAnalysisQueryKey,
  type TrackAnalysis,
} from "../../lib/track-analysis-api.js";
import type { WorkspaceTrack } from "../../lib/workspace-data.js";

/** What is known of a song besides its tempo, for the edits that are made to it. */
export interface SongMarks {
  /**
   * From its file, or from the first beat the DJ set where the file has none.
   * Null without either, and beats are counted from the tempo.
   */
  readonly grid: SongGrid | null;
  /** In pad order, and wherever they are in the song. */
  readonly cues: readonly SongCue[];
}

/** Worked out once for each answer, so that nothing drawn from it is drawn again. */
const read = new WeakMap<TrackAnalysis, SongMarks>();
function marksOf(analysis: TrackAnalysis): SongMarks {
  const known = read.get(analysis);
  if (known !== undefined) return known;
  const marks = { grid: readGrid(analysis.beatGrid), cues: songCues(analysis.cues) };
  read.set(analysis, marks);
  return marks;
}

/** Likewise for each track: one that changed is another object. */
const made = new WeakMap<WorkspaceTrack, SongGrid | null>();
function madeByHand(track: WorkspaceTrack): SongGrid | null {
  const known = made.get(track);
  if (known !== undefined) return known;
  const grid = handGrid(track.bpm, track.firstBeatSeconds);
  made.set(track, grid);
  return grid;
}

/** Only a file has Serato's markers in it, and only a track from the library has a file. */
const hasFile = ({ source, isDemo }: WorkspaceTrack): boolean => source === "local" && !isDemo;

/**
 * The same request the inspector makes, under the same key, so opening a track
 * there costs nothing more. What is in a file changes when it is imported
 * again, which asks for these again; until then an answer stays good.
 */
const analysisQuery = (trackId: string) => ({
  queryKey: trackAnalysisQueryKey(trackId),
  queryFn: () => getTrackAnalysis(trackId),
  staleTime: Infinity,
});

/** Its own function and not one made at each render, which would do this at each render. */
const byTrack = (
  results: readonly UseQueryResult<TrackAnalysis>[],
): ReadonlyMap<string, SongMarks> =>
  new Map(results.flatMap(({ data }) => (data === undefined ? [] : [[data.trackId, marksOf(data)]])));

const NO_CUES: readonly SongCue[] = [];

/** What the files say, with the first beats the DJ set for the songs whose files have no grid. */
export function withFirstBeats(
  tracks: readonly WorkspaceTrack[],
  read: ReadonlyMap<string, SongMarks>,
): ReadonlyMap<string, SongMarks> {
  const byHand = tracks.flatMap((track): [string, SongMarks][] => {
    const marks = read.get(track.id);
    const grid = marks?.grid ? null : madeByHand(track);
    return grid === null ? [] : [[track.id, { grid, cues: marks?.cues ?? NO_CUES }]];
  });
  return byHand.length === 0 ? read : new Map([...read, ...byHand]);
}

/**
 * The beat grid and the hot cues of every song in a running order, by track.
 *
 * One request for each track, however often it is in the set, and none for one
 * that is streamed or has no file. A track that has no first beat set by hand is
 * not in the map while its answer is on the way, or when there was none: its
 * beats are then counted from its tempo, and it has no cues.
 */
export function useSongMarks(
  tracks: readonly WorkspaceTrack[],
): ReadonlyMap<string, SongMarks> {
  const queries = useMemo(
    () => [...new Set(tracks.filter(hasFile).map(({ id }) => id))].map(analysisQuery),
    [tracks],
  );
  const read = useQueries({ queries, combine: byTrack });
  return useMemo(() => withFirstBeats(tracks, read), [tracks, read]);
}

/** One track's beats, for the inspector: from its file, or what else is known until that is read. */
export function useTrackBeats(track: WorkspaceTrack): SongGrid | null {
  const { data } = useQuery({ ...analysisQuery(track.id), enabled: hasFile(track) });
  const grid = (data === undefined ? null : marksOf(data).grid) ?? madeByHand(track);
  return useMemo(() => beatsOf({ bpm: track.bpm, grid }), [track.bpm, grid]);
}
