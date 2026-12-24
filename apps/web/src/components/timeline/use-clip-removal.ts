import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

import { afterMenu } from "./after-menu.js";
import { editWaitsFor, type Hand } from "./hand.js";
import { isTypingTarget } from "../canvas-tools.js";
import type { Slot } from "../set-lane.js";
import { useSay } from "./use-say.js";
import { revealSurface } from "../../state/commands.js";
import { askToRemoveMix } from "../../state/removal-question.js";
import { selectedSetItem, useWorkspace } from "../../state/workspace.js";

/** Marks what the timeline shows of a set with nothing in it, which takes the focus from the last song. */
export const EMPTY_SET = { "data-empty-set": "" } as const;

/**
 * With the focus on neither a song nor a mix, Delete is only taken where
 * nothing else could be meant by it: nowhere at all, as after a click on the
 * ground, or on the timeline's own controls.
 */
const isOursToAct = (focused: Element | null): boolean =>
  focused === null ||
  focused === document.body ||
  focused.closest("[data-timeline-editor]") !== null;

/**
 * Taking a song out of the set from the timeline, and Delete, which does it to
 * the selected one. With a mix selected Delete asks what the inspector asks
 * before it removes one, and there: a mix is not only in this set.
 *
 * Only the selected one. Focus goes on to the next clip once a song has gone,
 * without selecting it, so a second press of the key does not take that as
 * well: it says how to.
 *
 * Not while anything is held. The song that would go can be the one it is on,
 * and any other moves what is in hand along the set.
 *
 * Called after `useEffectEditing`, whose Delete comes first: with an effect
 * selected the key is for that.
 */
export function useClipRemoval({
  hand,
  slots,
  isLit,
  onRemove,
  lanesRef,
  scrollerRef,
  hasSet,
}: {
  hand: Hand;
  slots: readonly Slot[];
  /** Whether a clip is drawn as the selected one. */
  isLit: (slot: Slot) => boolean;
  onRemove: (slot: Slot) => void;
  lanesRef: RefObject<HTMLElement | null>;
  scrollerRef: RefObject<HTMLElement | null>;
  /** False for a lone pair, whose songs are in no set. It has a mix all the same. */
  hasSet: boolean;
}): (slot: Slot, isFocusKept: boolean) => void {
  const say = useSay();

  /** The clip to put focus on once the one that had it has gone. */
  const focusNext = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (focusNext.current === null) return;
    const itemId = focusNext.current;
    focusNext.current = null;
    afterMenu(() =>
      lanesRef.current
        ?.querySelector<HTMLElement>(`[data-item="${CSS.escape(itemId)}"] [data-clip-body] button`)
        ?.focus(),
    );
  });

  function remove(slot: Slot, isFocusKept: boolean): void {
    const waitsFor = editWaitsFor(hand.holding(), "remove the song");
    if (waitsFor !== null) {
      say(waitsFor);
      return;
    }
    const at = slots.findIndex(({ itemId }) => itemId === slot.itemId);
    const beside = slots[at + 1] ?? slots[at - 1];
    onRemove(slot);
    // Refused, it is still there, and so is whatever had the focus.
    const isGone = !useWorkspace.getState().set.items.some(({ id }) => id === slot.itemId);
    if (!isGone || !isFocusKept) return;
    if (beside !== undefined) {
      focusNext.current = beside.itemId;
      return;
    }
    // The lanes go with the last song, and this with them. What there is
    // instead has been drawn by the next frame.
    requestAnimationFrame(() =>
      afterMenu(() => document.querySelector<HTMLElement>("[data-empty-set]")?.focus()),
    );
  }

  /** The clip whose body has the focus, or null. */
  function focusedSlot(): Slot | null {
    const itemId = document.activeElement
      ?.closest("[data-clip-body]")
      ?.closest("[data-item]")
      ?.getAttribute("data-item");
    return slots.find((slot) => slot.itemId === itemId) ?? null;
  }

  /** Gives the focus back to a mix, or to where another can be added once it has gone. */
  function focusMix(position: string): void {
    // In a narrow window the inspector is over it, or there instead of it.
    revealSurface("graph");
    // What was answered is drawn first.
    requestAnimationFrame(() =>
      lanesRef.current
        ?.querySelector<HTMLElement>(`[data-mix="${CSS.escape(position)}"] [data-mix-body]`)
        ?.focus(),
    );
  }

  /** The selected mix, or the one with the focus, which has to be selected first. */
  function removeMix(event: KeyboardEvent): boolean {
    const { activeElement } = document;
    const focused = activeElement?.closest("[data-mix]") ?? null;
    // On a song the key is for that, selected or not.
    if (focused === null && (focusedSlot() !== null || !isOursToAct(activeElement))) return false;
    const { selectedTransitionId } = useWorkspace.getState();
    const mix =
      focused ??
      (selectedTransitionId === null
        ? null
        : (lanesRef.current?.querySelector(
            `[data-transition="${CSS.escape(selectedTransitionId)}"]`,
          ) ?? null));
    const transitionId = mix?.getAttribute("data-transition") ?? null;
    // Where there is no mix yet there is nothing to remove, song or mix.
    if (mix === null) return false;
    event.preventDefault();
    if (event.repeat || transitionId === null) return true;
    const waitsFor = editWaitsFor(hand.holding(), "remove the mix");
    if (waitsFor !== null) say(waitsFor);
    else if (transitionId !== selectedTransitionId) {
      say("This mix is not selected. Press Enter to select it, then Delete to remove it.");
    } else askToRemoveMix(transitionId, () => focusMix(mix.getAttribute("data-mix") ?? ""));
    return true;
  }

  function onRemoveKey(event: KeyboardEvent): void {
    if (removeMix(event) || !hasSet) return;
    const focused = focusedSlot();
    if (focused !== null) {
      event.preventDefault();
      if (event.repeat) return;
      if (isLit(focused)) remove(focused, true);
      else say(`${focused.track.title} is not selected. Press Enter to select it, then Delete to remove it.`);
      return;
    }
    const picked = selectedSetItem(useWorkspace.getState())?.id;
    const slot = slots.find(({ itemId }) => itemId === picked);
    if (!isOursToAct(document.activeElement) || slot === undefined) return;
    event.preventDefault();
    if (!event.repeat) remove(slot, true);
  }

  const latest = useRef(onRemoveKey);
  latest.current = onRemoveKey;
  useEffect(() => {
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
  }, [scrollerRef]);

  return remove;
}
