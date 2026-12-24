import { create } from "zustand";

import { revealSurface } from "./commands.js";
import { useWorkspace } from "./workspace.js";

/**
 * Asks whether to remove a mix, from anywhere.
 *
 * A mix belongs to the whole workspace, and every set that plays the two songs
 * in a row shows it, so it is never taken out on one press. The inspector has
 * the question, under "Remove transition"; this opens it there.
 */
interface RemovalQuestion {
  readonly transitionId: string;
  /** What to do once it is answered: mostly, give the focus back. */
  readonly onAnswer: (() => void) | null;
}

/** Null once the inspector has taken it up. */
export const useRemovalQuestion = create<{ asked: RemovalQuestion | null }>(() => ({
  asked: null,
}));

export function askToRemoveMix(
  transitionId: string,
  onAnswer: (() => void) | null = null,
): void {
  const { announce, selectTransition, selectedTransitionId } = useWorkspace.getState();
  // Messages lie over the foot of the inspector, which is where it is asked.
  announce(null);
  if (selectedTransitionId !== transitionId) selectTransition(transitionId);
  revealSurface("inspector");
  useRemovalQuestion.setState({ asked: { transitionId, onAnswer } });
}
