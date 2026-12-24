/** How long to wait for a menu to close: about a second, and then it is not going to. */
const MENU_FRAMES = 60;

/**
 * Does this once no menu is open, which is at once when none is.
 *
 * For what gives the focus to something. An open menu keeps the focus, and
 * gives it back to what opened it as it closes: after an item that took a clip
 * away, that is a clip that has gone or a button with nothing left to act on.
 */
export function afterMenu(run: () => void): void {
  let frames = 0;
  (function attempt() {
    if (document.querySelector('[role="menu"]') === null) run();
    else if ((frames += 1) < MENU_FRAMES) requestAnimationFrame(attempt);
  })();
}

/**
 * Gives the keyboard back once the menu this button opens has closed, for one
 * that was used with a pointer: Space should play, and not open it again.
 *
 * The button gets the focus back a frame or so after the menu has gone, and
 * lets go of it at once.
 */
export function letGoAfterMenu(button: HTMLElement | null | undefined): void {
  if (button === null || button === undefined) return;
  const letGo = () => button.blur();
  button.addEventListener("focus", letGo);
  afterMenu(() => {
    letGo();
    requestAnimationFrame(() =>
      requestAnimationFrame(() => button.removeEventListener("focus", letGo)),
    );
  });
}
