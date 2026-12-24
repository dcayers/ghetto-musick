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
