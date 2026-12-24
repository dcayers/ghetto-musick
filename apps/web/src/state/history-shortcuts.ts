import { useEffect } from "react";

import { useBooth } from "./booth.js";
import { historySettled, isStepOpen, onHistoryStep, useWorkspace } from "./workspace.js";

/**
 * Cmd/Ctrl+Z and Shift+Cmd/Ctrl+Z, everywhere in the workspace.
 *
 * Global rather than scoped to the canvas. Set edits happen in the timeline
 * and the toast's Undo can leave focus on `body`, and a chord that only works
 * while one panel has focus is a chord the DJ learns not to trust. The one
 * place it must not fire is a text field: there Cmd-Z belongs to the field,
 * and taking it would undo the plan when the DJ meant to undo a typo.
 */

export type HistoryDirection = "undo" | "redo";

interface ChordLike {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

/**
 * Which step a key chord asks for, or null.
 *
 * Either modifier on either platform: Ctrl+Z on a Mac is unusual but not
 * something anything else here binds, and checking the platform would be one
 * more thing to get wrong. Alt is excluded because Alt+Cmd+Z is a different
 * shortcut in most browsers. `key` is lower-cased because Shift turns "z"
 * into "Z".
 */
export function historyShortcut(event: ChordLike): HistoryDirection | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return null;
  if (event.key.toLowerCase() !== "z") return null;
  return event.shiftKey ? "redo" : "undo";
}

/** Input types that hold no text, so Cmd-Z there has nothing of its own to undo. */
const NON_TEXT_INPUTS = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/**
 * True when the focus is somewhere that has an undo of its own.
 *
 * Narrower than the canvas's `isTypingTarget` on purpose: that one also
 * stands down for listboxes and grids, which is right for bare-letter tool
 * keys but wrong here — the timeline is a listbox, and it is exactly where a
 * set edit is undone from. Dialogs and menus still stand it down: the plan is
 * not the active surface while one is open.
 */
export function isTextEntryTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUTS.has(target.type);
  return target.closest('[role="textbox"],[role="combobox"],[role="dialog"],[role="menu"]') !== null;
}

/** What was done, for the ear and for the toast: "Undid: trim Super Shy". */
export function stepText(direction: HistoryDirection, label: string): string {
  const done = direction === "undo" ? "Undid" : "Redid";
  return `${done}: ${label.charAt(0).toLowerCase()}${label.slice(1)}`;
}

/** How many steps have been asked for here and have not been made yet. */
let awaited = 0;
let stopListening: (() => void) | null = null;

/**
 * Undoes or redoes one step of the plan, and says which.
 *
 * What was undone is often somewhere that is not on screen: a song at the other
 * end of the timeline, or an effect while the graph is showing. So it is said,
 * once, wherever the step was asked for from. A step that is refused or fails
 * says so itself, in the store.
 *
 * Steps go to the server one at a time. One that has to wait for the last is
 * said when it happens, because until then it may still not.
 */
export function stepPlan(direction: HistoryDirection): void {
  awaited += 1;
  stopListening ??= onHistoryStep((made, entry) => {
    if (awaited === 0) return;
    awaited -= 1;
    useWorkspace.getState().announce(stepText(made, entry.label));
  });

  const { undo, redo } = useWorkspace.getState();
  const refusal = direction === "undo" ? undo() : redo();
  if (refusal !== null) awaited -= 1;
  // A failure drops what was waiting behind it, so there may be some left.
  void historySettled().then(() => {
    stopListening?.();
    stopListening = null;
    awaited = 0;
  });
}

/**
 * Steps whichever history the visible surface owns.
 *
 * The booth is a performance view over an inert workspace. Rewriting a plan
 * nobody can see from a keypress made mid-set is the one place an undo would
 * do harm, so there the chord steps the booth's own history — "Played it" —
 * and never the plan's. A mis-tap in a dark booth is exactly when the DJ
 * reaches for Cmd-Z, so the chord must not go dead there either.
 */
export function runHistoryShortcut(direction: HistoryDirection): void {
  const state = useWorkspace.getState();
  if (state.boothOpen) {
    const booth = useBooth.getState();
    if (direction === "undo") booth.undo();
    else booth.redo();
    return;
  }
  stepPlan(direction);
}

/**
 * Whether a repeat of a key that is being held takes another step.
 *
 * Only once the server has answered for the last one, so that nothing is left
 * to undo when the key is let go. Presses wait their turn: each of those was
 * meant. And holding it past the end of the stack says nothing, over and over.
 */
function isRepeatTaken(direction: HistoryDirection): boolean {
  const { boothOpen, past, future } = useWorkspace.getState();
  return boothOpen || (!isStepOpen() && (direction === "undo" ? past : future).length > 0);
}

/** What a key does. The event as the window hears it, and what has the focus. */
export function onHistoryKey(
  event: ChordLike &
    Pick<KeyboardEvent, "defaultPrevented" | "preventDefault" | "repeat" | "target">,
  focused: Element | null,
): void {
  // Only an earlier capture listener can have claimed it by now; none
  // does today, but one that did would mean it.
  if (event.defaultPrevented) return;
  const direction = historyShortcut(event);
  if (direction === null) return;
  if (isTextEntryTarget(event.target) || isTextEntryTarget(focused)) return;

  // Prevented even when the stack turns out to be empty: the browser's
  // own Cmd-Z on a page with no field focused does nothing useful, and
  // the store says "nothing to undo" in words.
  event.preventDefault();
  if (event.repeat && !isRepeatTaken(direction)) return;
  runHistoryShortcut(direction);
}

/**
 * Binds the chords once for the app's lifetime.
 *
 * Mount it exactly once: two listeners would step the history twice per
 * press.
 */
export function useHistoryShortcuts(): void {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => onHistoryKey(event, document.activeElement);

    // Capture phase, so no component between the focus and the window can
    // swallow the chord. React Aria stops propagation of *every* key on any
    // control given an `onKeyDown` unless the handler opts back in, and the
    // timeline cards bind Alt+Arrow that way — so with a card focused, a
    // bubbling listener never heard Cmd-Z at all, in the one panel set edits
    // are undone from. The text-field check above is what keeps a field's own
    // undo intact, and it reads the target, which capture already knows.
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, []);
}
