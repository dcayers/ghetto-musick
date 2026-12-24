import { useCallback, useEffect, useRef } from "react";

import { useWorkspace } from "../../state/workspace.js";

/** How long the arrow keys must be still before where they got to is said. */
export const KEY_REST_MS = 300;

/**
 * Announces an edit, now or once the keys have come to rest.
 *
 * A held arrow key changes a length or a position many times a second. The
 * timeline shows every one; only the last is worth saying.
 */
export function useSay(): (message: string, afterMs?: number) => void {
  const announce = useWorkspace((state) => state.announce);
  const resting = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(resting.current), []);
  return useCallback(
    (message, afterMs = 0) => {
      window.clearTimeout(resting.current);
      if (afterMs === 0) announce(message);
      else resting.current = window.setTimeout(() => announce(message), afterMs);
    },
    [announce],
  );
}
