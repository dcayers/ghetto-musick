import { useCallback, useState } from "react";
import {
  SORT_STORAGE_KEY,
  parseSort,
  serializeSort,
  type LibrarySort,
} from "../lib/library-sort.js";

/**
 * The library's order, remembered across reloads.
 *
 * Its own storage key rather than a field on the workspace store: only the
 * library panel reads it, and nothing else — the canvas, the timeline, undo —
 * has any business reacting when the DJ re-orders a list.
 */
function readStored(): LibrarySort {
  if (typeof localStorage === "undefined") return parseSort(null);
  try {
    return parseSort(localStorage.getItem(SORT_STORAGE_KEY));
  } catch {
    // Storage access itself can throw (blocked third-party storage).
    return parseSort(null);
  }
}

export function useLibrarySort(): [LibrarySort, (next: LibrarySort) => void] {
  const [sort, setSort] = useState<LibrarySort>(readStored);

  const update = useCallback((next: LibrarySort) => {
    setSort(next);
    if (typeof localStorage === "undefined") return;
    try {
      localStorage.setItem(SORT_STORAGE_KEY, serializeSort(next));
    } catch {
      // Private browsing and quota exhaustion both throw here. A preference
      // is not worth breaking the library over.
    }
  }, []);

  return [sort, update];
}
