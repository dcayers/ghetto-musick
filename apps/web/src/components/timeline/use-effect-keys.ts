import { useEffect, useRef, type RefObject } from "react";

import { editWaitsFor, type Hand } from "./hand.js";
import { useSay } from "./use-say.js";
import { isTypingTarget } from "../canvas-tools.js";
import type { SetEffect } from "../../lib/set-effects-api.js";
import { useSetEffects } from "../../state/set-effects.js";

/** What the keys do. All of it is about effects. */
export interface EffectKeyActions {
  /** These are never called for none. */
  readonly remove: (effects: readonly SetEffect[]) => void;
  readonly duplicate: (effects: readonly SetEffect[]) => void;
  /** With nothing to copy or cut they say so. */
  readonly copy: (effects: readonly SetEffect[]) => void;
  readonly cut: (effects: readonly SetEffect[]) => void;
  readonly paste: () => void;
  readonly selectAll: () => void;
  readonly letGo: () => void;
}

/**
 * The effects something is about: every one that is selected, or only the one
 * given where that is not among them.
 */
export function withItsGroup(effectId: string | null): readonly SetEffect[] {
  const { effects, selectedEffectIds } = useSetEffects.getState();
  const isMeant =
    effectId === null || selectedEffectIds.includes(effectId)
      ? (id: string) => selectedEffectIds.includes(id)
      : (id: string) => id === effectId;
  return effects.filter(({ id }) => isMeant(id));
}

const focusedEffectId = (): string | null =>
  document.activeElement?.closest("[data-effect]")?.getAttribute("data-effect") ?? null;

/**
 * Whether the focus is in the editor, or nowhere: an undo can take away what
 * had it, and a press on a clip gives it to nothing in some browsers.
 */
export function isInEditor(): boolean {
  const { activeElement } = document;
  return (
    activeElement === null ||
    activeElement === document.body ||
    activeElement.closest("[data-timeline-editor]") !== null
  );
}

/** Whether there is text selected on the page, which is the browser's to copy. */
const hasTextSelected = (): boolean => (window.getSelection()?.toString() ?? "") !== "";

/**
 * Lets go of text that is selected on the page, for when effects are picked: a
 * press on a button leaves it, and Cmd/Ctrl+C would go on being about the text.
 */
export function letGoOfText(): void {
  if (hasTextSelected()) window.getSelection()?.removeAllRanges();
}

/**
 * Listens for the editor's keys while it is what the DJ is working in: not
 * while they type, nor with a menu or a dialog open, nor behind another view.
 */
export function useEditorKeys(
  onKeyDown: (event: KeyboardEvent) => void,
  {
    scrollerRef,
    isEnabled,
  }: {
    scrollerRef: RefObject<HTMLElement | null>;
    /** False for a lone pair, which has no set to edit. */
    isEnabled: boolean;
  },
): void {
  const latest = useRef(onKeyDown);
  latest.current = onKeyDown;
  useEffect(() => {
    if (!isEnabled) return;
    const listener = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.shiftKey) return;
      if (isTypingTarget(event.target) || isTypingTarget(document.activeElement)) return;
      // Behind another tab, or under the booth.
      if (scrollerRef.current?.closest("[inert]") !== null) return;
      // An open menu or dialog has the keyboard.
      if (document.activeElement?.closest('[role="menu"], [role="dialog"], [role="alertdialog"]')) {
        return;
      }
      latest.current(event);
    };
    // Capture, for the reason the zoom keys are: a control that listens for
    // one key stops all of them.
    window.addEventListener("keydown", listener, { capture: true });
    return () => window.removeEventListener("keydown", listener, { capture: true });
  }, [isEnabled, scrollerRef]);
}

/** A letter that does one thing to the song under the cursor, with the focus in the editor or nowhere. */
export function useLetterKey({
  letter,
  onPress,
  scrollerRef,
  isEnabled,
  isBusy,
}: {
  letter: string;
  onPress: () => void;
  scrollerRef: RefObject<HTMLElement | null>;
  /** False for a lone pair, which has no set to edit. */
  isEnabled: boolean;
  /** True while something is in hand, which the song under it is part of. */
  isBusy: () => boolean;
}): void {
  useEditorKeys(
    (event) => {
      if (event.metaKey || event.ctrlKey || event.key.toLowerCase() !== letter) return;
      if (!isInEditor() || isBusy()) return;
      event.preventDefault();
      if (!event.repeat) onPress();
    },
    { scrollerRef, isEnabled },
  );
}

/**
 * The keys that are about the selected effects, or the one with the focus.
 *
 * Delete and Cmd/Ctrl+D work wherever the focus is, as they did when only one
 * could be selected, and wait while something is in hand. Copying, pasting and
 * selecting all are keys that every page has, so they are taken only with the
 * focus in the editor.
 *
 * Called before `useClipRemoval`, whose Delete comes second: with an effect
 * selected the key is for that.
 */
export function useEffectKeys({
  hand,
  actions,
  scrollerRef,
  isEnabled,
  isBusy,
}: {
  hand: Hand;
  actions: EffectKeyActions;
  scrollerRef: RefObject<HTMLElement | null>;
  /** False for a lone pair, which has no set to lay an effect in. */
  isEnabled: boolean;
  /** True while something is in hand. Escape is for that, and the rest waits. */
  isBusy: () => boolean;
}): void {
  const say = useSay();

  function onKeyDown(event: KeyboardEvent): void {
    const isMod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    const effects = withItsGroup(focusedEffectId());

    const isRemove = !isMod && (key === "delete" || key === "backspace");
    if (isRemove || (isMod && key === "d")) {
      if (effects.length === 0) return;
      // The browser would bookmark the page, or go back one.
      event.preventDefault();
      const them = effects.length === 1 ? "the effect" : "the effects";
      const waitsFor = editWaitsFor(hand.holding(), `${isRemove ? "remove" : "duplicate"} ${them}`);
      if (waitsFor !== null) say(waitsFor);
      else if (isRemove) actions.remove(effects);
      else if (!event.repeat) actions.duplicate(effects);
      return;
    }

    if (!isInEditor() || isBusy()) return;
    if (!isMod && key === "escape") {
      // On a handle of the loop it is for the loop.
      if (document.activeElement?.closest("[data-loop-handle]")) return;
      if (useSetEffects.getState().selectedEffectIds.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      actions.letGo();
      return;
    }
    if (!isMod) return;
    if ((key === "c" || key === "x") && hasTextSelected()) return;
    const act = {
      a: actions.selectAll,
      c: () => actions.copy(effects),
      x: () => actions.cut(effects),
      v: actions.paste,
    }[key];
    if (act === undefined) return;
    event.preventDefault();
    if (!event.repeat) act();
  }

  useEditorKeys(onKeyDown, { scrollerRef, isEnabled });
}
