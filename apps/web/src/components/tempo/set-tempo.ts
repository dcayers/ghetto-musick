import { create } from "zustand";

import { queueFrom, type SongQueue } from "./song-queue.js";
import { useWorkspace } from "../../state/workspace.js";
import { shownWithoutTempo } from "../library/shown-songs.js";

/**
 * Which song the Set tempo dialog is open for, or null while it is closed, and
 * which songs it can go on to.
 *
 * A store and not state of the button that opens it, for the reason the
 * Spotify import has one: the ways in are in panels that the layouts mount and
 * unmount, and a dialog must not vanish with the row it was opened from. The
 * row does go, as soon as it is saved, while only songs with no tempo are
 * listed.
 */
interface SetTempoState {
  readonly trackId: string | null;
  readonly queue: SongQueue;
  /** The DJ has said that this is about all of them, and not one song. */
  readonly isGoingThrough: boolean;
  /**
   * For one song. `withoutTempo` is the library's list, from a caller that has
   * it on screen.
   */
  readonly open: (trackId: string, withoutTempo?: readonly string[]) => void;
  /** For all of these, from the first. */
  readonly goThrough: (withoutTempo: readonly string[]) => void;
  /** To another song, with the dialog staying where it is. */
  readonly goOnTo: (trackId: string) => void;
  readonly close: () => void;
}

const NO_QUEUE: SongQueue = { songs: [], startedAt: 0 };

export const useSetTempo = create<SetTempoState>((set) => ({
  trackId: null,
  queue: NO_QUEUE,
  isGoingThrough: false,
  open: (trackId, withoutTempo = shownWithoutTempo()) => {
    const track = useWorkspace.getState().tracks.find(({ id }) => id === trackId);
    set({ trackId, queue: queueFrom(track, withoutTempo), isGoingThrough: false });
  },
  goThrough: (withoutTempo) => {
    const [first] = withoutTempo;
    if (first === undefined) return;
    set({ trackId: first, queue: { songs: withoutTempo, startedAt: 0 }, isGoingThrough: true });
  },
  // Not if it was closed while the last song was being saved.
  goOnTo: (trackId) =>
    set((state) => (state.trackId === null ? state : { trackId, isGoingThrough: true })),
  close: () => set({ trackId: null, queue: NO_QUEUE, isGoingThrough: false }),
}));

/**
 * Opens it from a control that is gone once the tempo is saved, and gives the
 * focus to something that is not. React Aria looks for the control first, and
 * leaves the focus nowhere when it cannot find it.
 */
export function openSetTempoFrom(trackId: string, instead: () => HTMLElement | null): void {
  useSetTempo.getState().open(trackId);
  const stop = useSetTempo.subscribe((state) => {
    // It may have gone on to other songs before it closes.
    if (state.trackId !== null) return;
    stop();
    window.setTimeout(() => {
      if (document.activeElement === document.body) instead()?.focus();
    }, 50);
  });
}

export const DEMO_TEMPO_HINT =
  "The demo workspace is a fixed snapshot — sign in to a workspace of your own to set a tempo.";
