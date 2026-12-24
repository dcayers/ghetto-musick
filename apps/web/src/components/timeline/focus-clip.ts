import { afterMenu } from "./after-menu.js";
import { EMPTY_SET } from "./use-clip-removal.js";

/** The first of these that is on screen, and not behind another tab. */
const shown = (selector: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>(selector)].find(
    (element) => element.closest("[inert]") === null,
  );

/** Gives the focus to the timeline's ruler. False where the timeline is not on screen. */
export function focusRuler(): boolean {
  const ruler = shown('[data-testid="time-ruler"][role="slider"]');
  ruler?.focus();
  return ruler !== undefined;
}

/**
 * Gives the focus to a song of the set, wherever the set is shown: its clip on
 * the timeline or its row in the list. For null, to what there is of a set
 * with nothing in it.
 *
 * For what is done from beside the set, in the inspector, and takes away the
 * button that did it. The timeline's own keys have refs to go by.
 */
export function focusClip(itemId: string | null): void {
  // What it was done to is drawn again first.
  requestAnimationFrame(() =>
    afterMenu(() => {
      const target =
        itemId === null
          ? shown(`[${Object.keys(EMPTY_SET)[0]!}]`)
          : (shown(`[data-item="${CSS.escape(itemId)}"] [data-clip-body] button`) ??
            shown(`[data-item-id="${CSS.escape(itemId)}"]`));
      target?.focus();
    }),
  );
}
