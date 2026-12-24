import type { Page } from "@playwright/test";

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

/** Draws the open set at this many pixels a second. */
export const zoomTo = (page: Page, pxPerSecond: number): Promise<void> =>
  page.evaluate(
    async ([editor, workspace, zoom]) => {
      const { setId, source } = (await import(workspace)).useWorkspace.getState();
      (await import(editor)).useTimelineEditor.getState().setZoom(setId ?? source, zoom);
    },
    [EDITOR, WORKSPACE, pxPerSecond] as const,
  );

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
