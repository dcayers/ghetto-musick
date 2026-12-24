import { useEffect, type MouseEvent } from "react";

import { isTypingTarget } from "./canvas-tools.js";
import { playFromSelected } from "../state/play-from.js";
import { usePlayback } from "../state/playback.js";
import { useSetEffects } from "../state/set-effects.js";
import { useWorkspace } from "../state/workspace.js";

/** Everything Space presses, chooses, turns or steps when it has the focus. */
const SPACE_IS_TAKEN = [
  "button",
  "a[href]",
  "summary",
  "[role=button]",
  "[role=link]",
  "[role=tab]",
  "[role=switch]",
  "[role=checkbox]",
  "[role=radio]",
  "[role=slider]",
  "[role=option]",
  "[role=menuitem]",
  "[role=alertdialog]",
  // A node is picked with it, and connected with it.
  ".react-flow__node",
  ".react-flow__edge",
].join(",");

/**
 * Where it would only select what is selected already, and the ruler and the
 * loop's handles on it, which have arrow keys and no use for it. The view switcher is the one that matters
 * most: a press of "Timeline" leaves the focus on it.
 */
const SPACE_IS_FREE = [
  "[data-cursor-keys]",
  "[data-loop-handle]",
  "[role=radio][aria-checked=true]",
  "[role=tab][aria-selected=true]",
  "[data-clip-body] button[aria-current=true]",
  "button[data-mix-body][aria-current=true]",
  "button[data-effect-body][aria-current=true]",
].join(",");

/**
 * What covers the page while it is open. Nothing behind it is for the keyboard,
 * wherever the focus is: a button in it that is disabled by its own press lets
 * the focus fall to the page.
 */
const DIALOG = "[role=dialog], [role=alertdialog]";

/** A node that is selected, and whose Space the graph may still want. */
const SELECTED_NODE = ".react-flow__node.selected";

function isTaken(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest(SPACE_IS_TAKEN) !== null && !target.matches(SPACE_IS_FREE);
}

/** Selects the clip, mix or effect that has the focus. False when none has. */
function selectFocused(target: EventTarget | null): boolean {
  const body =
    target instanceof Element
      ? target.closest("[data-clip-body], [data-mix-body], [data-effect-body]")
      : null;
  if (body === null) return false;
  const idOf = (name: string) => body.closest(`[${name}]`)?.getAttribute(name) ?? null;
  const workspace = useWorkspace.getState();
  const effectId = body.matches("[data-effect-body]") ? idOf("data-effect") : null;
  if (effectId !== null) {
    useSetEffects.getState().selectEffect(effectId);
    return true;
  }
  if (body.matches("[data-mix-body]")) {
    const transitionId = idOf("data-transition");
    if (transitionId === null) return false;
    if (transitionId !== workspace.selectedTransitionId) workspace.selectTransition(transitionId);
    return true;
  }
  const itemId = idOf("data-item");
  // A song of a pair on its own is not an item of the set.
  if (itemId === null || !workspace.set.items.some((item) => item.id === itemId)) return false;
  workspace.selectSetItem(itemId);
  return true;
}

/**
 * Space plays and pauses, and with Shift plays from the start of what is
 * selected: a song, an effect, or a few bars before a mix. In every view.
 *
 * It stands down wherever it means something already, as the other global keys
 * do: a field, a list's typeahead, a dialog, a button. On a clip that is
 * selected it means nothing, so there it plays: a DJ who has just pressed a
 * clip wants to hear it. Shift+Space on a clip is always about that clip.
 *
 * Listened for in the capture phase, because React Aria stops the keys pressed
 * on its own controls from bubbling. A node of the graph is the exception. The
 * canvas may take the key to connect it, and says so by stopping it, so there
 * it is waited for on its way back up.
 */
export function useTransportKeys(): void {
  useEffect(() => {
    /** The press of Space that is being answered, whose release is not a click. */
    let isAnswering = false;
    let onNode: KeyboardEvent | null = null;

    const answer = (event: KeyboardEvent) => {
      // Or the page scrolls, and the canvas takes it for the start of a pan.
      event.preventDefault();
      event.stopPropagation();
      isAnswering = true;
      if (event.repeat) return;
      if (event.shiftKey) playFromSelected();
      else usePlayback.getState().toggle();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== " " || event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target) || isTypingTarget(document.activeElement)) return;
      if (useWorkspace.getState().boothOpen) return;
      if (document.querySelector(DIALOG) !== null) return;
      const { target } = event;
      if (event.shiftKey && selectFocused(target)) {
        answer(event);
        return;
      }
      if (target instanceof Element && target.matches(SELECTED_NODE)) {
        onNode = event;
        return;
      }
      if (!isTaken(target)) answer(event);
    };
    const onKeyDownAfter = (event: KeyboardEvent) => {
      if (event !== onNode) return;
      onNode = null;
      if (!event.defaultPrevented) answer(event);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== " " || !isAnswering) return;
      isAnswering = false;
      // Some browsers press a button as the key comes up.
      event.preventDefault();
    };

    window.addEventListener("keydown", onKeyDown, { capture: true });
    window.addEventListener("keydown", onKeyDownAfter);
    window.addEventListener("keyup", onKeyUp, { capture: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
      window.removeEventListener("keydown", onKeyDownAfter);
      window.removeEventListener("keyup", onKeyUp, { capture: true });
    };
  }, []);
}

/**
 * Gives the keyboard back after a control is pressed with a pointer.
 *
 * For the transport strip and the timeline's own buttons. A press leaves the
 * focus on what was pressed, where Space presses it again: Space after Stop
 * would go to the start of the set, and after an effect's chip would add
 * another. A control reached by keyboard keeps the focus, as it must.
 *
 * Goes on the element around them, as `onClickCapture`: before the control
 * hears the press, so that one that moves the focus itself still does.
 */
export function letGoOfKeyboard(event: MouseEvent<HTMLElement>): void {
  // A press made by a key counts no clicks.
  if (event.detail === 0) return;
  const { activeElement } = document;
  if (activeElement instanceof HTMLElement && event.currentTarget.contains(activeElement)) {
    activeElement.blur();
  }
}
