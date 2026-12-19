import type { WorkspaceTrack } from "./workspace-data.js";

/**
 * Library ordering.
 *
 * Sorting happens here, on the client, over the whole library. `/v1/tracks`
 * paginates, but `listAllTracks` walks every page into the store and the
 * filters already run over that full list — so a server-side order would buy a
 * refetch per click and change nothing the DJ sees. If the library ever stops
 * being loaded whole, this has to move behind the endpoint along with the
 * filters.
 */

export type SortField = "bpm" | "key" | "title" | "artist" | "energy" | "added";
export type SortDirection = "asc" | "desc";

export interface LibrarySort {
  readonly field: SortField;
  readonly direction: SortDirection;
}

/** Tempo is the column a DJ scans first, so it is the order a fresh library opens in. */
export const DEFAULT_SORT: LibrarySort = { field: "bpm", direction: "asc" };

interface FieldSpec {
  readonly label: string;
  /** What each direction means for this field, in the DJ's words rather than "ascending". */
  readonly directions: Readonly<Record<SortDirection, string>>;
  /** The direction a field opens in when the DJ switches to it. */
  readonly initial: SortDirection;
}

export const SORT_FIELDS: Readonly<Record<SortField, FieldSpec>> = {
  bpm: {
    label: "BPM",
    directions: { asc: "Slowest first", desc: "Fastest first" },
    initial: "asc",
  },
  key: {
    label: "Key",
    directions: { asc: "1A first", desc: "12B first" },
    initial: "asc",
  },
  title: {
    label: "Title",
    directions: { asc: "A to Z", desc: "Z to A" },
    initial: "asc",
  },
  artist: {
    label: "Artist",
    directions: { asc: "A to Z", desc: "Z to A" },
    initial: "asc",
  },
  energy: {
    label: "Energy",
    directions: { asc: "Lowest first", desc: "Highest first" },
    initial: "desc",
  },
  added: {
    label: "Added",
    directions: { asc: "Oldest first", desc: "Newest first" },
    initial: "desc",
  },
};

export const SORT_FIELD_IDS = Object.keys(SORT_FIELDS) as SortField[];

/**
 * Camelot sort order.
 *
 * "10A" sorts before "2A" lexically, which puts the wheel in an order no DJ
 * recognises — the number is the position on the wheel, so it has to be
 * compared as one. Anything that is not a Camelot code sorts after every code
 * that is.
 */
export function camelotOrder(key: string): number {
  const match = /^(\d{1,2})([AB])$/.exec(key);
  const number = match?.[1];
  const mode = match?.[2];
  if (number === undefined || mode === undefined) return Number.MAX_SAFE_INTEGER;
  return Number(number) * 2 + (mode === "B" ? 1 : 0);
}

/**
 * Case- and accent-insensitive, with digits compared as numbers, so "Track 9"
 * precedes "Track 10" and "Ólafur" files with the Os.
 */
const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/**
 * The value a track is ordered by, or null when the track does not have one.
 *
 * Null is kept distinct from every real value rather than mapped to 0 or "":
 * an unanalysed tempo is not the slowest track in the library, and it must not
 * jump to the top when the order is reversed.
 */
function sortValue(track: WorkspaceTrack, field: SortField): number | string | null {
  switch (field) {
    case "bpm":
      return track.bpm;
    case "key":
      return track.keySignature ? camelotOrder(track.keySignature) : null;
    case "energy":
      return track.energy;
    case "added": {
      if (track.addedAt === null) return null;
      const time = Date.parse(track.addedAt);
      return Number.isNaN(time) ? null : time;
    }
    case "title":
      return track.title;
    case "artist":
      return track.artist;
  }
}

function compareValues(a: number | string, b: number | string): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return collator.compare(String(a), String(b));
}

/**
 * The fixed tail of every comparison: title, then artist, then id.
 *
 * Always ascending, whatever the primary direction. Reversing "BPM" should
 * flip the tempo order, not re-shuffle every run of 124 BPM tracks into Z-A as
 * well. The id makes the order total, so two renders never disagree.
 */
function compareTiebreak(a: WorkspaceTrack, b: WorkspaceTrack): number {
  return (
    collator.compare(a.title, b.title) ||
    collator.compare(a.artist, b.artist) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

export function compareTracks(sort: LibrarySort): (a: WorkspaceTrack, b: WorkspaceTrack) => number {
  const sign = sort.direction === "asc" ? 1 : -1;
  return (a, b) => {
    const left = sortValue(a, sort.field);
    const right = sortValue(b, sort.field);
    // Unknowns trail in both directions: they are the tracks the DJ can say
    // least about, and reversing the order is a request about known values.
    if (left === null && right !== null) return 1;
    if (right === null && left !== null) return -1;
    if (left !== null && right !== null) {
      const primary = compareValues(left, right) * sign;
      if (primary !== 0) return primary;
    }
    return compareTiebreak(a, b);
  };
}

/** A sorted copy. The store's array is shared, so it is never sorted in place. */
export function sortTracks(
  tracks: readonly WorkspaceTrack[],
  sort: LibrarySort,
): WorkspaceTrack[] {
  return [...tracks].sort(compareTracks(sort));
}

/**
 * The fields worth offering for this library.
 *
 * "Added" only appears once some track carries a date. The demo fixture has
 * none, and offering the option there would present title order under a label
 * that claims it is import order.
 */
export function availableSortFields(tracks: readonly WorkspaceTrack[]): SortField[] {
  const hasDates = tracks.some((track) => track.addedAt !== null);
  return SORT_FIELD_IDS.filter((field) => field !== "added" || hasDates);
}

/** Describes an order the way the live region reads it: "BPM: Slowest first". */
export function describeSort(sort: LibrarySort): string {
  const spec = SORT_FIELDS[sort.field];
  // Verbatim rather than lower-cased: "1A first" and "A to Z" both carry
  // capitals that mean something.
  return `${spec.label}: ${spec.directions[sort.direction]}`;
}

/* ----------------------------------------------------------- persistence -- */

export const SORT_STORAGE_KEY = "flowgraph.library-sort.v1";

/**
 * Reads a stored order, validated rather than trusted.
 *
 * `localStorage` is user-writable and outlives deploys, so a field this build
 * no longer knows, or a hand-edited direction, falls back to the default
 * instead of reaching the comparator.
 */
export function parseSort(raw: string | null): LibrarySort {
  if (!raw) return DEFAULT_SORT;
  try {
    const parsed = JSON.parse(raw) as Partial<Record<keyof LibrarySort, unknown>> | null;
    const field = parsed?.field;
    const direction = parsed?.direction;
    if (
      typeof field === "string" &&
      Object.hasOwn(SORT_FIELDS, field) &&
      (direction === "asc" || direction === "desc")
    ) {
      return { field: field as SortField, direction };
    }
  } catch {
    // Corrupt JSON is not worth surfacing; the next write repairs it.
  }
  return DEFAULT_SORT;
}

export function serializeSort(sort: LibrarySort): string {
  return JSON.stringify({ field: sort.field, direction: sort.direction });
}
