import { create } from "zustand";

/**
 * Whether the Spotify import dialog is open.
 *
 * A store rather than local state in the button that opens it, because the
 * button and the dialog cannot live in the same place. The button is in the
 * library panel, which the layouts mount and unmount freely: a drawer on a
 * tablet, a hidden column on a desktop, a different tree after a resize. The
 * dialog is a modal over the whole workspace and has to outlast all of that —
 * most of all on the way back from Spotify, when the page has just reloaded
 * and the library may not be on screen at all.
 */
interface SpotifyImportState {
  readonly isOpen: boolean;
  readonly open: () => void;
  readonly close: () => void;
}

export const useSpotifyImport = create<SpotifyImportState>((set) => ({
  isOpen: false,
  open: () => set({ isOpen: true }),
  close: () => set({ isOpen: false }),
}));
