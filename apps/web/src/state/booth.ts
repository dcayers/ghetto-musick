import { create } from "zustand";

import { HISTORY_LIMIT, useWorkspace } from "./workspace.js";

/**
 * Where the DJ is in the set while the booth is open, and how they got there.
 *
 * A history of its own rather than entries on the workspace's `past`, for
 * three reasons that all come from the booth being a different scene:
 *
 * - The plan history is deliberately out of reach in the booth
 *   (`useHistoryShortcuts` refuses it), because rewriting a plan nobody can
 *   see, from a keypress made mid-set, is the one place an undo does harm.
 *   Interleaving booth steps with plan edits on one stack would make the next
 *   Cmd-Z either of the two depending on what came last.
 * - "Played it" is not an edit to the plan. Pushing it on the shared stack
 *   would clear the desk's redo stack — an undone canvas edit would become
 *   un-redoable because the DJ opened the booth and played a track.
 * - Position is session-local (there is no `played` column), so a booth step
 *   has nothing to send. It needs none of the op/resolve/stage machinery, and
 *   leaving it on the desk's stack after the booth closed would put an
 *   "Undo Played …" on the top bar that changes nothing visible.
 *
 * The conventions are the desk's: steps return their refusal or null and
 * announce it themselves, the label names the target, the stacks cap at
 * `HISTORY_LIMIT`, and a new step clears the redo stack.
 */

export interface BoothPosition {
  /** Index into the running order of the track that is playing. */
  readonly index: number;
  /**
   * The track playing when it is not the one at `index`.
   *
   * Transitions are workspace-level, so an authored route routinely points
   * at a track that is not in the running order. Taking one of those means
   * the set no longer describes what is happening, and the honest
   * representation is to name the track directly.
   */
  readonly offPlanId: string | null;
  /** A route the DJ chose instead of the planned one, by transition id. */
  readonly tookInstead: string | null;
}

export const BOOTH_START: BoothPosition = { index: 0, offPlanId: null, tookInstead: null };

export interface BoothStep {
  readonly id: number;
  /** The track that was playing before "Played it". */
  readonly from: string;
  /** The track playing after it. */
  readonly to: string;
  /** Includes the chosen branch, so an undo puts the branch back too. */
  readonly before: BoothPosition;
  readonly after: BoothPosition;
}

export const REFUSE_NO_BOOTH_UNDO = "Nothing played yet, so there is nothing to undo.";
export const REFUSE_NO_BOOTH_REDO = "There is nothing to redo.";

interface BoothState {
  position: BoothPosition;
  /** Oldest first; the next undo is the last entry. <= HISTORY_LIMIT. */
  past: readonly BoothStep[];
  /** Oldest first; the next redo is the last entry. */
  future: readonly BoothStep[];

  /**
   * Chooses a route other than the planned one, or clears the choice.
   *
   * Not a step: nothing has been played yet, and the choice is undone by
   * picking another route — the planned one is listed among the alternates
   * as soon as a branch is chosen.
   */
  chooseRoute: (transitionId: string | null) => void;
  /** Records "Played it" as one step and moves to `next`. */
  play: (next: BoothPosition, titles: { from: string; to: string }) => void;
  /**
   * Goes where Play is in the running order.
   *
   * Not a step, and the end of the steps before it: nobody pressed anything,
   * so there is no mis-tap to take back, and an undo would put the booth on a
   * song that is not the one coming out of the speakers.
   */
  follow: (index: number) => void;
  undo: () => string | null;
  redo: () => string | null;
  /** Back to the top of the set with both stacks empty. On every exit. */
  reset: () => void;
}

let stepSeq = 0;

export const useBooth = create<BoothState>((set, get) => ({
  position: BOOTH_START,
  past: [],
  future: [],

  chooseRoute: (tookInstead) =>
    set((state) => ({ position: { ...state.position, tookInstead } })),

  play: (next, { from, to }) => {
    stepSeq += 1;
    const step: BoothStep = { id: stepSeq, from, to, before: get().position, after: next };
    set((state) => ({
      position: next,
      past: [...state.past, step].slice(-HISTORY_LIMIT),
      future: [],
    }));
  },

  follow: (index) =>
    set({ position: { index, offPlanId: null, tookInstead: null }, past: [], future: [] }),

  undo: () => {
    const { past } = get();
    const step = past[past.length - 1];
    if (step === undefined) {
      useWorkspace.getState().announceFailure(REFUSE_NO_BOOTH_UNDO);
      return REFUSE_NO_BOOTH_UNDO;
    }
    set((state) => ({
      position: step.before,
      past: state.past.slice(0, -1),
      future: [...state.future, step],
    }));
    useWorkspace.getState().announce(`Undid Played it. Back to ${step.from}.`);
    return null;
  },

  redo: () => {
    const { future } = get();
    const step = future[future.length - 1];
    if (step === undefined) {
      useWorkspace.getState().announceFailure(REFUSE_NO_BOOTH_REDO);
      return REFUSE_NO_BOOTH_REDO;
    }
    set((state) => ({
      position: step.after,
      past: [...state.past, step],
      future: state.future.slice(0, -1),
    }));
    useWorkspace.getState().announce(`Now playing ${step.to}.`);
    return null;
  },

  reset: () => set({ position: BOOTH_START, past: [], future: [] }),
}));

/** The next booth undo, or null. For the booth's own control. */
export function useBoothUndoStep(): BoothStep | null {
  return useBooth((state) => state.past[state.past.length - 1] ?? null);
}
