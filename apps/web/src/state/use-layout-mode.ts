import { useCallback, useMemo, useSyncExternalStore } from "react";

/**
 * Tailwind's own `md` and `xl`, read through `matchMedia`.
 *
 * The three regimes differ in *behaviour*, not just in styling — tabs, then a
 * rail plus a scrimmed drawer, then columns with draggable separators — and
 * each slot has to mount exactly once (three mounted graph canvases is three
 * React Flow instances). CSS alone would either duplicate the slots or leave
 * controls wired to the wrong regime, so the breakpoint is read here and one
 * arrangement is rendered. `matchMedia` evaluates the same query the stylesheet
 * does, so the two can never disagree; no element is ever measured.
 *
 * Shared rather than private to the layout, because the set timeline needs the
 * same answer in JS: its metric curve is an SVG whose `width` depends on the
 * lane geometry, and a Tailwind variant cannot reach that. A second copy of the
 * breakpoint is the drift this module exists to prevent.
 */
export type LayoutMode = "compact" | "medium" | "wide";

export function useLayoutMode(): LayoutMode {
  const isMedium = useMediaQuery("(min-width: 48rem)");
  const isWide = useMediaQuery("(min-width: 80rem)");
  return isWide ? "wide" : isMedium ? "medium" : "compact";
}

/**
 * Private. The module's surface is the three-way answer, not the query — a
 * second exported way to ask about the breakpoint is a second place for one to
 * be written differently, which is what this file exists to prevent.
 */
function useMediaQuery(query: string): boolean {
  const list = useMemo(() => window.matchMedia(query), [query]);
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      list.addEventListener("change", onStoreChange);
      return () => list.removeEventListener("change", onStoreChange);
    },
    [list],
  );
  return useSyncExternalStore(subscribe, () => list.matches);
}
