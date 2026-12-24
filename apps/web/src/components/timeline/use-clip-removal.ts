import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

import { isTypingTarget } from "../canvas-tools.js";
import type { Slot } from "../set-lane.js";
import { useSay } from "./use-say.js";
import { selectedSetItem, useWorkspace } from "../../state/workspace.js";

/** How long to wait for a menu to close: about a second, and then it is not going to. */
const MENU_FRAMES = 60;

/**
 * Taking a song out of the set from the timeline, and Delete, which does it to
 * the selected one.
 *
 * Only the selected one. Focus goes on to the next clip once a song has gone,
 * without selecting it, so a second press of the key does not take that as
 * well: it says how to.
 *
 * Called after `useEffectEditing`, whose Delete comes first: with an effect
 * selected the key is for that.
 */
export function useClipRemoval({
  slots,
  isLit,
  onRemove,
  lanesRef,
  scrollerRef,
  isEnabled,
}: {
  slots: readonly Slot[];
  /** Whether a clip is drawn as the selected one. */
  isLit: (slot: Slot) => boolean;
  onRemove: (slot: Slot) => void;
  lanesRef: RefObject<HTMLElement | null>;
  scrollerRef: RefObject<HTMLElement | null>;
  isEnabled: boolean;
}): (slot: Slot, isFocusKept: boolean) => void {
  const say = useSay();

  /** The clip to put focus on once the one that had it has gone. */
  const focusNext = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (focusNext.current === null) return;
    const itemId = focusNext.current;
    focusNext.current = null;
    let frames = 0;
    // An open menu keeps the focus, and gives it back to what opened it as it
    // closes. Removed from a menu, that is a clip that has gone or a button
    // with nothing left to act on, so this waits until the menu has closed.
    (function attempt() {
      if (document.querySelector('[role="menu"]') !== null) {
        if ((frames += 1) < MENU_FRAMES) requestAnimationFrame(attempt);
        return;
      }
      lanesRef.current
        ?.querySelector<HTMLElement>(`[data-item="${CSS.escape(itemId)}"] [data-clip-body] button`)
        ?.focus();
    })();
  });

  function remove(slot: Slot, isFocusKept: boolean): void {
    const at = slots.findIndex(({ itemId }) => itemId === slot.itemId);
    const beside = slots[at + 1] ?? slots[at - 1];
    onRemove(slot);
    // Refused, it is still there, and so is whatever had the focus.
    const isGone = !useWorkspace.getState().set.items.some(({ id }) => id === slot.itemId);
    if (isGone && isFocusKept && beside !== undefined) focusNext.current = beside.itemId;
  }

  /** The clip whose body has the focus, or null. */
  function focusedSlot(): Slot | null {
    const itemId = document.activeElement
      ?.closest("[data-clip-body]")
      ?.closest("[data-item]")
      ?.getAttribute("data-item");
    return slots.find((slot) => slot.itemId === itemId) ?? null;
  }

  function onRemoveKey(event: KeyboardEvent): void {
    const focused = focusedSlot();
    if (focused !== null) {
      event.preventDefault();
      if (event.repeat) return;
      if (isLit(focused)) remove(focused, true);
      else say(`${focused.track.title} is not selected. Press Enter to select it, then Delete to remove it.`);
      return;
    }
    // With the focus somewhere else, only where nothing else could be meant:
    // nowhere at all, as after a click on the ground, or on the timeline's own
    // controls. Not on a mix, which Delete would then seem to be for.
    const { activeElement } = document;
    const isOurs =
      activeElement === null ||
      activeElement === document.body ||
      (activeElement.closest("[data-timeline-editor]") !== null &&
        activeElement.closest("[data-mix]") === null);
    const picked = selectedSetItem(useWorkspace.getState())?.id;
    const slot = slots.find(({ itemId }) => itemId === picked);
    if (!isOurs || slot === undefined) return;
    event.preventDefault();
    if (!event.repeat) remove(slot, true);
  }

  const latest = useRef(onRemoveKey);
  latest.current = onRemoveKey;
  useEffect(() => {
    if (!isEnabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      if (event.defaultPrevented || event.altKey || event.shiftKey) return;
      if (event.metaKey || event.ctrlKey) return;
      if (isTypingTarget(event.target) || isTypingTarget(document.activeElement)) return;
      // Behind another tab, or under the booth.
      if (scrollerRef.current?.closest("[inert]") !== null) return;
      latest.current(event);
    };
    // Capture, for the reason the zoom keys are.
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [isEnabled, scrollerRef]);

  return remove;
}
