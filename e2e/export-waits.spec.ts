import {
  expect,
  test,
  type BrowserContext,
  type Page,
  type Request,
} from "@playwright/test";

import { AUDIO_TRACKS, swapInAudioLibrary } from "./fixture-library.js";

/**
 * The export of the live set waits for changes to save, as Publish does.
 *
 * A crate is made from what the server has. While an edit is on its way that
 * is not what is on screen, and "as it is now" would be untrue of it.
 *
 * Nothing is written here, not to the fixture library either: the request that
 * would do it is answered on the way out, and the API never hears of it.
 */

const ACCOUNT = {
  name: "Packing Early",
  email: `e2e-export-waits-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const [LOW, HIGH] = AUDIO_TRACKS;

const REORDER = /^\/v1\/sets\/[^/]+\/items\/reorder$/;
const PREVIEW = /^\/v1\/exports\/serato-crate\/preview$/;
const WRITE = /^\/v1\/exports\/serato-crate$/;
/** Served by Vite, so this is the very module the page runs. */
const WORKSPACE = "/src/state/workspace.ts";

const isTo = (request: Request, path: RegExp) => path.test(new URL(request.url()).pathname);

test.describe("exporting the live set while a change to it is unsaved", () => {
  let context: BrowserContext;
  let page: Page;
  let restoreLibrary: () => void = () => undefined;
  /** What the previews were asked for: a version's number, or null for the live set. */
  const previews: (number | null)[] = [];
  let writes = 0;

  const dialog = () => page.getByRole("dialog", { name: "Export to Serato" });
  const write = () => dialog().getByRole("button", { name: "Write crate" });
  const waiting = () => dialog().getByText("Waiting for changes to save", { exact: true });
  const listed = () => dialog().getByRole("list", { name: "Crate contents" }).getByRole("listitem");
  const clip = (position: number) =>
    page
      .getByRole("list", { name: "Running order" })
      .getByRole("button", { name: new RegExp(`^Position ${position} of \\d+, `) });
  /** From the store: the bar that says it is behind the dialog. */
  const isSaved = () =>
    page.evaluate(
      async (path) => (await import(path)).useWorkspace.getState().saveState === "saved",
      WORKSPACE,
    );

  async function call<T>(method: "get" | "post", path: string, data?: unknown): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }

  /** Keeps a new running order from the server until the returned function is called. */
  const holdReorder = async (): Promise<() => Promise<void>> => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const matches = (url: URL) => REORDER.test(url.pathname);
    await page.route(matches, async (route) => {
      await released;
      await route.continue();
    });
    return async () => {
      release();
      await page.unroute(matches);
    };
  };

  /** The first song to the end, in the page's own store: a dialog is over the rest. */
  const moveFirstSongLast = () =>
    page.evaluate(
      async (path) => (await import(path)).useWorkspace.getState().reorderSet(0, 1),
      WORKSPACE,
    );

  const openExport = async () => {
    await page.getByRole("button", { name: "Export set to Serato" }).click();
    await expect(dialog()).toBeVisible();
  };
  const cancel = async () => {
    await dialog().getByRole("button", { name: "Cancel" }).click();
    await expect(dialog()).toHaveCount(0);
  };
  const choose = async (option: RegExp) => {
    await dialog().getByRole("button", { name: /export from/i }).click();
    await page.getByRole("option", { name: option }).click();
  };

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");

    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("request", (request) => {
      if (!isTo(request, PREVIEW)) return;
      previews.push((request.postDataJSON() as { versionNumber?: number }).versionNumber ?? null);
    });
    await page.route(
      (url) => WRITE.test(url.pathname),
      async (route) => {
        writes += 1;
        await route.fulfill({
          status: 201,
          json: { fileName: "Friday.crate", trackCount: 2, versionNumber: null },
        });
      },
    );

    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await expect(page.getByRole("button", { name: /create a graph/i })).toBeVisible();

    restoreLibrary = swapInAudioLibrary(root);
    await call("post", "/v1/graphs", { name: "Friday's graph" });
    await call("post", "/v1/imports/serato", {});
    const { items } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    const set = await call<{ id: string }>("post", "/v1/sets", { name: "Friday" });
    for (const { title } of [LOW, HIGH]) {
      const trackId = items.find((track) => track.title === title)!.id;
      await call("post", `/v1/sets/${set.id}/items`, { trackId });
    }
    await page.reload();
    await page.getByRole("radio", { name: "Timeline" }).click();
    await expect(clip(1)).toHaveAccessibleName(new RegExp(LOW.title));
  });

  test.beforeEach(() => {
    previews.length = 0;
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  test("it waits, says why, and then lists what is on screen", async () => {
    const release = await holdReorder();
    await clip(1).focus();
    await page.keyboard.press("Alt+ArrowRight");
    await expect(clip(1)).toHaveAccessibleName(new RegExp(HIGH.title));

    await openExport();
    await expect(waiting()).toBeVisible();
    await expect(write()).toBeDisabled();
    await expect(write()).toHaveAccessibleDescription("Waiting for changes to save");
    // The order the server still has is not shown for the one on screen.
    expect(previews).toEqual([]);
    await expect(listed()).toHaveCount(0);

    await release();
    await expect(listed()).toHaveText([new RegExp(HIGH.title), new RegExp(LOW.title)]);
    await expect(write()).toBeEnabled();
    await expect(waiting()).toHaveCount(0);
    expect(previews).toEqual([null]);
    await cancel();
    // As it was, for the next step.
    await moveFirstSongLast();
    await expect.poll(isSaved).toBe(true);
  });

  test("a list that is open already is made again after a change", async () => {
    await openExport();
    await expect(listed()).toHaveText([new RegExp(LOW.title), new RegExp(HIGH.title)]);
    await expect(write()).toBeEnabled();

    const release = await holdReorder();
    await moveFirstSongLast();
    await expect(waiting()).toBeVisible();
    await expect(write()).toBeDisabled();

    await release();
    await expect(listed()).toHaveText([new RegExp(HIGH.title), new RegExp(LOW.title)]);
    await expect(write()).toBeEnabled();
    await expect(waiting()).toHaveCount(0);

    // What has been written has been, whatever is changed after it.
    await write().click();
    await expect(dialog().getByText(/^Wrote Friday\.crate to Serato/)).toBeVisible();
    expect(writes).toBe(1);
    const releaseNext = await holdReorder();
    await moveFirstSongLast();
    expect(await isSaved()).toBe(false);
    await expect(waiting()).toHaveCount(0);
    previews.length = 0;
    await releaseNext();
    await expect.poll(isSaved).toBe(true);
    await expect(dialog().getByText(/^Wrote Friday\.crate to Serato/)).toBeVisible();
    expect(previews).toEqual([]);
    await dialog().getByRole("button", { name: "Done" }).click();
  });

  test("a published version does not wait: no edit changes it", async () => {
    await page.getByRole("button", { name: "Publish Friday as version 1" }).click();
    await expect(page.getByText(/published version 1 of friday/i).first()).toBeAttached();

    const release = await holdReorder();
    await moveFirstSongLast();
    await openExport();
    await expect(listed()).toHaveText([new RegExp(LOW.title), new RegExp(HIGH.title)]);
    await expect(write()).toBeEnabled();
    await expect(waiting()).toHaveCount(0);

    // The live set is one choice away, and does.
    await choose(/^live set/i);
    await expect(waiting()).toBeVisible();
    await expect(write()).toBeDisabled();
    await choose(/^version 1 /i);
    await expect(waiting()).toHaveCount(0);
    await expect(write()).toBeEnabled();
    expect(previews).not.toContain(null);

    await release();
    await expect.poll(isSaved).toBe(true);
    await cancel();
    expect(writes).toBe(1);
  });
});
