import { useMemo, useSyncExternalStore } from "react";

import type { Command } from "../../lib/commands.js";
import { revealSurface, useRegisterCommands } from "../../state/commands.js";
import { useWorkspace } from "../../state/workspace.js";

/**
 * The library's commands, and the channel they reach the library through.
 *
 * Registered from the always-mounted palette rather than from `LibraryPanel`,
 * because the panel is often not mounted when the DJ asks for it: the tablet
 * layout mounts it only inside an open drawer, and a collapsed desktop column
 * renders a rail in its place. Every layout can bring the library forward
 * (`revealSurface`), so the commands are always true; what they need is a way
 * to reach a panel that may only exist a render from now. A request is left
 * here, the layout is asked to show the library, and the panel picks the
 * request up whenever it next renders — at once if it was already showing, on
 * mount if it was not.
 */

export type LibraryRequest =
  | { readonly kind: "search"; readonly seq: number }
  | { readonly kind: "track"; readonly trackId: string; readonly seq: number };

let pending: LibraryRequest | null = null;
let sequence = 0;
const listeners = new Set<() => void>();

function publish(next: LibraryRequest | null) {
  pending = next;
  for (const listener of listeners) listener();
}

/** Asks the library to open its search, or to show a track. Newest request wins. */
export function requestLibrary(
  request: { kind: "search" } | { kind: "track"; trackId: string },
): void {
  // Shown first: the request should find the panel on its way in, not race it.
  revealSurface("library");
  sequence += 1;
  publish({ ...request, seq: sequence });
}

/** Marks a request handled. A newer one left meanwhile is kept. */
export function settleLibraryRequest(request: LibraryRequest): void {
  if (pending?.seq === request.seq) publish(null);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const snapshot = () => pending;

/** The library request waiting to be handled, or null. */
export function useLibraryRequest(): LibraryRequest | null {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/**
 * "Search the library", and one "show in the library" command per track.
 *
 * One per track in the whole library, not the filtered list: a track hidden
 * by the current filters is still in the library, and showing it clears them
 * (the panel says so) rather than pretending it is not there.
 */
export function useLibraryCommands(): void {
  const tracks = useWorkspace((state) => state.tracks);

  const commands = useMemo((): Command[] => {
    const list: Command[] = [
      {
        id: "library-search",
        title: "Search the library",
        group: "library",
        keywords: ["find", "filter", "focus"],
        run: () => requestLibrary({ kind: "search" }),
      },
    ];
    for (const track of tracks) {
      list.push({
        id: `library-track:${track.id}`,
        title: track.title,
        ...(track.artist ? { detail: track.artist } : {}),
        label: `Show ${track.title}${track.artist ? ` by ${track.artist}` : ""} in the library`,
        group: "library-tracks",
        run: () => requestLibrary({ kind: "track", trackId: track.id }),
      });
    }
    return list;
  }, [tracks]);

  useRegisterCommands("library", commands);
}
