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

/**
 * Opens it from a control that is gone once the tempo is saved, and gives the
 * focus to something that is not. React Aria looks for the control first, and
 * leaves the focus nowhere when it cannot find it.
 */
export function openSetTempoFrom(trackId: string, instead: () => HTMLElement | null): void {
  useSetTempo.getState().open(trackId);
  const stop = useSetTempo.subscribe((state) => {
    if (state.trackId === trackId) return;
    stop();
    if (state.trackId !== null) return;
    window.setTimeout(() => {
      if (document.activeElement === document.body) instead()?.focus();
    }, 50);
  });
}

export const DEMO_TEMPO_HINT =
  "The demo workspace is a fixed snapshot — sign in to a workspace of your own to set a tempo.";
