import { expect, type Page } from "@playwright/test";

/**
 * The scale the Timeline is drawn at, for steps that measure in pixels.
 *
 * Set in the store and not with the buttons. A step of the buttons is half as
 * much again, from whatever a set happens to fit at, so they come to a round
 * number only by accident, and at the closest zoom a set of a few songs is
 * thousands of pixels wide, where the steps of most specs have nothing on
 * screen to measure to.
 */

const EDITOR = "/src/state/timeline-editor.ts";
const WORKSPACE = "/src/state/workspace.ts";

/**
 * Draws the open set at this many pixels a second, and fails if it comes to any
 * other: a set is never drawn smaller than it fits, nor closer than it goes.
 */
export async function zoomTo(page: Page, pxPerSecond: number): Promise<void> {
  await page.evaluate(
    async ([editor, workspace, zoom]) => {
      const { setId, source } = (await import(workspace)).useWorkspace.getState();
      (await import(editor)).useTimelineEditor.getState().setZoom(setId ?? source, zoom);
    },
    [EDITOR, WORKSPACE, pxPerSecond] as const,
  );
  await expect
    .poll(() => drawnScale(page), { message: "the scale the Timeline is drawn at" })
    .toBeCloseTo(pxPerSecond, 2);
}

/** Read off the ruler, from the two ticks that are furthest apart. */
const drawnScale = (page: Page): Promise<number> =>
  page.getByTestId("time-ruler").evaluate((ruler) => {
    const ticks = [...ruler.querySelectorAll<HTMLElement>("[data-tick]")]
      .map((tick) => ({
        seconds: Number(tick.dataset.tick),
        x: tick.getBoundingClientRect().left,
      }))
      .sort((a, b) => a.seconds - b.seconds);
    const first = ticks[0];
    const last = ticks.at(-1);
    if (first === undefined || last === undefined) return Number.NaN;
    return (last.x - first.x) / (last.seconds - first.seconds);
  });

/** The zoom chosen for the open set, or null while the whole of it is fitted in. */
export const zoomOf = (page: Page): Promise<number | null> =>
  page.evaluate(
    async ([editor, workspace]) => {
      const { setId, source } = (await import(workspace)).useWorkspace.getState();
      const { zooms } = (await import(editor)).useTimelineEditor.getState();
      return (zooms[setId ?? source] ?? null) as number | null;
    },
    [EDITOR, WORKSPACE] as const,
  );
