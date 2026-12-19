import { ApiError } from "./api.js";
import { getSet, listSets, type SetDetail, type SetSummary } from "./set-api.js";

/**
 * Which set the workspace opens on.
 *
 * The id of the last set the DJ had open is kept in `localStorage` so a reload
 * comes back to it rather than to whichever set happens to sort first. It is a
 * hint, never a claim: the set may have been deleted in another window, and
 * the id may belong to another account that used this browser. Both cases fall
 * back to the newest set, and the stale id is forgotten so the next reload
 * does not try it again.
 */

export const ACTIVE_SET_KEY = "flowgraph.active-set.v1";

export function readRememberedSetId(): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(ACTIVE_SET_KEY);
    return raw !== null && raw !== "" ? raw : null;
  } catch {
    return null;
  }
}

export function rememberActiveSet(setId: string | null): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (setId === null) localStorage.removeItem(ACTIVE_SET_KEY);
    else localStorage.setItem(ACTIVE_SET_KEY, setId);
  } catch {
    // Private mode or a full quota: the set still opens, it just will not be
    // the one a reload lands on.
  }
}

/**
 * The set to open: the remembered one when it is still in the list, otherwise
 * the first (the API lists newest first). Null when the workspace has none.
 */
export function pickInitialSet(
  sets: readonly SetSummary[],
  remembered: string | null,
): SetSummary | null {
  if (remembered !== null) {
    const match = sets.find((set) => set.id === remembered);
    if (match) return match;
  }
  return sets[0] ?? null;
}

/**
 * Lists the workspace's sets and loads the one to open.
 *
 * A set can be deleted between the list and the read. That 404 is not the
 * workspace failing to load — the DJ still has other sets — so it is retried
 * once against what remains rather than surfaced as an error screen.
 */
export async function loadInitialSet(): Promise<SetDetail | null> {
  const sets = await listSets();
  const remembered = readRememberedSetId();
  const chosen = pickInitialSet(sets, remembered);
  if (chosen === null) return null;
  if (remembered !== null && chosen.id !== remembered) rememberActiveSet(null);

  try {
    return await getSet(chosen.id);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) throw error;
    rememberActiveSet(null);
    const fallback = sets.find((set) => set.id !== chosen.id);
    return fallback ? await getSet(fallback.id) : null;
  }
}
