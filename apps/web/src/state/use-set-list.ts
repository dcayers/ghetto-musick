import { useQuery } from "@tanstack/react-query";

import { listSets } from "../lib/set-api.js";
import { useWorkspace } from "./workspace.js";

/** The query key every surface listing sets shares, so one refetch serves all. */
export const SET_LIST_KEY = ["sets"] as const;

/** What a surface needs to offer a set: enough to name it and tell it apart. */
export interface SetChoice {
  readonly id: string;
  readonly name: string;
  readonly itemCount: number;
}

/**
 * The workspace's sets, for anything that offers to open one.
 *
 * Read-only on purpose: *which* set is open lives in the store (`setId`,
 * `switchSet`), and this only lists what there is to switch to. The open
 * set's own entry is patched from the store, because the store is current
 * the moment a track is added or the set is renamed, and the list is only as
 * current as its last read. Off in demo mode, where there is no API.
 */
export function useSetList() {
  const source = useWorkspace((state) => state.source);
  const openId = useWorkspace((state) => state.setId);
  const openName = useWorkspace((state) => state.set.name);
  const openCount = useWorkspace((state) => state.set.items.length);

  const query = useQuery({
    queryKey: SET_LIST_KEY,
    queryFn: listSets,
    enabled: source === "live",
    // Item counts move with every edit, so a list is stale as soon as it is
    // read; callers refetch when they open rather than on a timer.
    staleTime: 0,
  });

  let sets: readonly SetChoice[] | undefined;
  if (query.data) {
    const listed: SetChoice[] = query.data.map(({ id, name, itemCount }) =>
      id === openId ? { id, name: openName, itemCount: openCount } : { id, name, itemCount },
    );
    // A set created a moment ago (from here, or from a palette) is open
    // before any list has been read that contains it. It is listed anyway:
    // a menu that cannot find the set you are editing reads as a lost set.
    if (openId !== null && !listed.some((set) => set.id === openId)) {
      listed.unshift({ id: openId, name: openName, itemCount: openCount });
    }
    sets = listed;
  }

  return { ...query, sets };
}
