import { create } from "zustand";

/**
 * Whether the library lists only songs with no tempo.
 *
 * Beside the library's other filters and not one of them: they narrow down to
 * songs to play next, and this one finds the songs there is work to do on. It
 * goes on top of the others, so "In Active Set" with this is what the set
 * still needs. Like them it outlasts the panel, which the layouts unmount.
 */
interface NoTempoFilter {
  readonly isOn: boolean;
  readonly turn: (isOn: boolean) => void;
}

export const useNoTempoFilter = create<NoTempoFilter>((set) => ({
  isOn: false,
  turn: (isOn) => set({ isOn }),
}));
