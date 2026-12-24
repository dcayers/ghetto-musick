import { createContext, useContext, useMemo, useSyncExternalStore } from "react";

import { WindowOnLanes, type Part } from "../../lib/timeline-in-view.js";

/**
 * The timeline's window on its lanes, for whatever on them draws only what is
 * in it. Without a timeline around it, everything is.
 */
export const InView = createContext<WindowOnLanes>(new WindowOnLanes());

/**
 * What to draw of something that starts at `x` on the lanes and is this wide:
 * the part that is in the window and a little more, from its own start. Null
 * for none of it.
 *
 * Whoever asks is drawn again when that part is another one, and not before.
 */
export function usePartInView(x: number, width: number): Part | null {
  const view = useContext(InView);
  const part = useMemo(() => view.partOf({ x, width }), [view, x, width]);
  return useSyncExternalStore(view.subscribe, part, part);
}
