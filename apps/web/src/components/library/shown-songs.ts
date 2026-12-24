import {
  DEFAULT_SORT,
  SORT_STORAGE_KEY,
  availableSortFields,
  parseSort,
  sortTracks,
  type LibrarySort,
} from "../../lib/library-sort.js";
import type { WorkspaceTrack } from "../../lib/workspace-data.js";
import { useWorkspace, type LibraryFilters } from "../../state/workspace.js";

/**
 * Which songs the library shows, and in what order.
 *
 * Apart from the panel, because the panel is often not there: a phone and a
 * tablet mount it only while it is open, and what a clip or the inspector
 * opens goes by the same list.
 */
export function matches(
  track: WorkspaceTrack,
  filters: LibraryFilters,
  placed: ReadonlySet<string>,
  inSet: ReadonlySet<string>,
): boolean {
  const query = filters.query.trim().toLowerCase();
  if (
    query &&
    !track.title.toLowerCase().includes(query) &&
    !track.artist.toLowerCase().includes(query)
  ) {
    return false;
  }

  if (filters.collection === "canvas" && !placed.has(track.id)) return false;
  if (filters.collection === "unplaced" && placed.has(track.id)) return false;
  if (filters.collection === "set" && !inSet.has(track.id)) return false;

  if (filters.genre !== null && track.genre !== filters.genre) return false;
  if (filters.key !== null && track.keySignature !== filters.key) return false;
  if (filters.source !== null && track.source !== filters.source) return false;
  if (filters.minEnergy !== null && (track.energy === null || track.energy < filters.minEnergy))
    return false;

  // A track with no analysed tempo cannot satisfy a tempo window; excluding it
  // is the honest answer, and the source dot already explains why.
  if (filters.minBpm !== null && (track.bpm === null || track.bpm < filters.minBpm)) return false;
  if (filters.maxBpm !== null && (track.bpm === null || track.bpm > filters.maxBpm)) return false;

  return true;
}

/**
 * The stored order, or the default for one this library cannot honour: the
 * demo has no import dates to be sorted by. The preference is not overwritten,
 * so it is back the next time a live library loads.
 */
export const honouredSort = (
  stored: LibrarySort,
  tracks: readonly WorkspaceTrack[],
): LibrarySort => (availableSortFields(tracks).includes(stored.field) ? stored : DEFAULT_SORT);

function storedSort(): LibrarySort {
  try {
    return parseSort(localStorage.getItem(SORT_STORAGE_KEY));
  } catch {
    // There is none, or it may not be read.
    return DEFAULT_SORT;
  }
}

/** The songs with no tempo that the library shows, for where the panel cannot be asked. */
export function shownWithoutTempo(): readonly string[] {
  const { tracks, filters, nodes, set } = useWorkspace.getState();
  const placed = new Set(nodes.map(({ trackId }) => trackId));
  const inSet = new Set(set.items.map(({ trackId }) => trackId));
  const shown = tracks.filter(
    (track) => track.bpm === null && matches(track, filters, placed, inSet),
  );
  return sortTracks(shown, honouredSort(storedSort(), tracks)).map(({ id }) => id);
}
