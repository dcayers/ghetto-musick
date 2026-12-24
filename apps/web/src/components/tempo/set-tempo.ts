import { create } from "zustand";

/**
 * Which song the Set tempo dialog is open for, or null while it is closed.
 *
 * A store and not state of the button that opens it, for the reason the
 * Spotify import has one: the ways in are in panels that the layouts mount and
 * unmount, and a dialog must not vanish with the row it was opened from. The
 * row does go, as soon as it is saved, while only songs with no tempo are
 * listed.
 */
interface SetTempoState {
  readonly trackId: string | null;
  readonly open: (trackId: string) => void;
  readonly close: () => void;
}

export const useSetTempo = create<SetTempoState>((set) => ({
  trackId: null,
  open: (trackId) => set({ trackId }),
  close: () => set({ trackId: null }),
}));

export const DEMO_TEMPO_HINT =
  "The demo workspace is a fixed snapshot — sign in to a workspace of your own to set a tempo.";
