import { useCallback, useState } from "react";

/**
 * A boolean UI preference that survives a reload.
 *
 * Deliberately not in the workspace store: the store's persisted slice is
 * validated field by field and versioned, and a "legend is open" bit carries
 * none of the risk that discipline exists for. Every storage call is guarded
 * because `localStorage` throws in private modes and when the quota is full,
 * and a preference that cannot be saved should still work for the session.
 */
export function useStoredFlag(
  key: string,
  fallback: boolean,
): [boolean, (next: boolean) => void] {
  const [value, setValue] = useState(() => readFlag(key, fallback));

  const update = useCallback(
    (next: boolean) => {
      setValue(next);
      try {
        localStorage.setItem(key, next ? "1" : "0");
      } catch {
        // Unsaveable is not broken: the flag still holds for this session.
      }
    },
    [key],
  );

  return [value, update];
}

function readFlag(key: string, fallback: boolean): boolean {
  try {
    const raw =
      typeof localStorage === "undefined" ? null : localStorage.getItem(key);
    // Anything but the two values this hook writes is treated as absent.
    return raw === "1" ? true : raw === "0" ? false : fallback;
  } catch {
    return fallback;
  }
}
