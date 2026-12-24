import {
  expect,
  test,
  type BrowserContext,
  type Page,
  type Request,
} from "@playwright/test";

import { AUDIO_TRACKS, swapInAudioLibrary } from "./fixture-library.js";

/**
 * Coming back to the browser tab with a set half planned.
 *
 * The graph and the library are read again then, once they are older than
 * half a minute. That used to put the whole workspace back to how it was when
 * the page loaded, undo history and all. The rules for what such a read may
 * change are unit-tested in `apps/web/src/state/live-refresh.test.ts`; these
 * steps check that the app itself follows them, in the browser, against the
 * server.
 */

const ACCOUNT = {
  name: "Tab Switcher",
  email: `e2e-state-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const [LOW, HIGH] = AUDIO_TRACKS;

/** Longer than a read of the graph or the library counts as fresh. */
const AWAY_MS = 31_000;

const GRAPH = /^\/v1\/graphs\/[^/]+$/;
const TRACKS = /^\/v1\/tracks$/;
const SET_ITEM = /^\/v1\/sets\/[^/]+\/items\/[^/]+$/;
const TRANSITION = /^\/v1\/transitions\/[^/]+$/;

const isTo = (request: Request, method: string, path: RegExp) =>
  request.method() === method && path.test(new URL(request.url()).pathname);

test.describe.configure({ mode: "serial" });

test.describe("coming back to the tab", () => {
  let context: BrowserContext;
  let page: Page;
  let mixId: string;
  let restoreLibrary: () => void = () => undefined;
  /** How far the page's clock has been put forward. */
  let ahead = 0;

  const order = () => page.getByRole("list", { name: "Running order" });
  const clip = (position: number) =>
    order().getByRole("button", { name: new RegExp(`^Position ${position} of \\d+, `) });
  const mix = () =>
    order().getByRole("button", { name: new RegExp(`^Long blend from ${LOW.title} to ${HIGH.title}`) });
  const total = () => page.getByTestId("set-total");
  const undoButton = () => page.getByRole("button", { name: /^Undo / });
  const undo = () => page.keyboard.press("ControlOrMeta+z");

  const landed = (method: string, path: RegExp) =>
    page.waitForResponse(
      (response) => isTo(response.request(), method, path) && response.ok(),
    );

  async function call<T>(
    method: "get" | "post" | "patch",
    path: string,
    data?: unknown,
  ): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }

  /**
   * Leaves the tab for longer than the reads stay fresh, and comes back.
   *
   * The page's clock is put forward rather than waited out. Its timers run on
   * as they were, so nothing that is waiting on one is hurried.
   */
  const leaveAndComeBack = async () => {
    ahead += AWAY_MS;
    await page.clock.setSystemTime(Date.now() + ahead);
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true })),
    );
  };

  const openTimeline = async () => {
    await page.getByRole("radio", { name: "Timeline" }).click();
    await expect(clip(1)).toBeVisible();
  };

  const trimFirstSong = async (choice: string) => {
    const saved = landed("PATCH", SET_ITEM);
    await order().getByRole("button", { name: `Actions for ${LOW.title}` }).click();
    await page.getByRole("menuitem", { name: choice }).click();
    await saved;
  };

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");

    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    page = await context.newPage();
    page.setDefaultTimeout(10_000);

    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await expect(page.getByRole("button", { name: /create a graph/i })).toBeVisible();

    restoreLibrary = swapInAudioLibrary(root);
    const graph = await call<{ id: string }>("post", "/v1/graphs", { name: "Friday's graph" });
    await call("post", "/v1/imports/serato", {});
    const { items } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    const idOf = (title: string) => items.find((track) => track.title === title)!.id;
    await call("post", `/v1/graphs/${graph.id}/nodes/batch`, {
      nodes: AUDIO_TRACKS.map(({ title }, index) => ({
        trackId: idOf(title),
        x: index * 560,
        y: 0,
      })),
    });
    const set = await call<{ id: string }>("post", "/v1/sets", { name: "Friday" });
    for (const { title } of AUDIO_TRACKS) {
      await call("post", `/v1/sets/${set.id}/items`, { trackId: idOf(title) });
    }
    const created = await call<{ id: string }>("post", "/v1/transitions", {
      fromTrackId: idOf(LOW.title),
      toTrackId: idOf(HIGH.title),
      technique: "long-blend",
      tags: [],
    });
    mixId = created.id;
    await call("patch", `/v1/transitions/${mixId}`, { bars: 2 });
    await page.reload();
    await openTimeline();
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  test("leaves an edited set, an edited mix and what can be undone as they were", async () => {
    // Two bars at 120 BPM are four seconds of the two songs together.
    await expect(total()).toHaveText("2 tracks · 0:36");
    await trimFirstSong("Come in a beat later");
    await expect(clip(1)).toHaveAccessibleName(/from 0:00.5 to 0:20/);

    // The mix is part of the graph, so this is what makes the graph come back
    // different from the one the page loaded.
    await mix().click();
    const bars = page.getByRole("textbox", { name: "Mix duration in bars" });
    const saved = landed("PATCH", TRANSITION);
    await bars.fill("3");
    await bars.press("Enter");
    await saved;
    await expect(mix()).toHaveAccessibleName(/, 3 bars/);
    const planned = await total().textContent();
    const undoes = await undoButton().getAttribute("aria-label");
    expect(undoes).toMatch(/^Undo Refine/);

    const read = Promise.all([landed("GET", GRAPH), landed("GET", TRACKS)]);
    await leaveAndComeBack();
    await read;
    // Long enough for the answers to have been put on screen, had they been.
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );

    await expect(clip(1)).toHaveAccessibleName(/from 0:00.5 to 0:20/);
    await expect(mix()).toHaveAccessibleName(/, 3 bars/);
    await expect(total()).toHaveText(planned!);
    await expect(undoButton()).toHaveAccessibleName(undoes!);

    // And the history is not only listed: both steps still work.
    await page.keyboard.press("Escape");
    await mix().focus();
    const mixBack = landed("PATCH", TRANSITION);
    await undo();
    await mixBack;
    await expect(mix()).toHaveAccessibleName(/, 2 bars/);
    const songBack = landed("PATCH", SET_ITEM);
    await undo();
    await songBack;
    await expect(clip(1)).not.toHaveAccessibleName(/plays/);
    await expect(total()).toHaveText("2 tracks · 0:36");
  });

  test("shows what another window changed, beside what was edited here", async () => {
    // A page with no mix edited on it, so there is nothing to protect it from.
    await page.reload();
    await openTimeline();
    await trimFirstSong("Come in a beat later");

    // The other window.
    await call("patch", `/v1/transitions/${mixId}`, { bars: 4 });
    await leaveAndComeBack();

    await expect(mix()).toHaveAccessibleName(/, 4 bars/);
    await expect(clip(1)).toHaveAccessibleName(/from 0:00.5 to 0:20/);
    await expect(undoButton()).toHaveAccessibleName(`Undo Trim ${LOW.title}`);
  });

  test("stays on screen when the API has stopped answering, and says it could not refresh", async () => {
    await page.route("**/v1/**", (route) => route.fulfill({ status: 503, body: "{}" }));
    await leaveAndComeBack();
    // Said once the reads have given up, which is after two more tries each.
    const notice = page.getByRole("status").filter({ hasText: "Could not check for changes" });
    await expect(notice).toHaveCount(1);
    await expect(page.getByText("Can't reach the FlowGraph API.")).toHaveCount(0);
    await expect(clip(1)).toHaveAccessibleName(/from 0:00.5 to 0:20/);
    await expect(mix()).toHaveAccessibleName(/, 4 bars/);
    await expect(undoButton()).toHaveAccessibleName(`Undo Trim ${LOW.title}`);

    // Once it answers again, coming back reads what was missed.
    await page.unroute("**/v1/**");
    await call("patch", `/v1/transitions/${mixId}`, { bars: 8 });
    await leaveAndComeBack();
    await expect(mix()).toHaveAccessibleName(/, 8 bars/);
    await expect(clip(1)).toHaveAccessibleName(/from 0:00.5 to 0:20/);

    const saved = landed("PATCH", SET_ITEM);
    await undoButton().click();
    await saved;
    await expect(clip(1)).not.toHaveAccessibleName(/plays/);
  });

  test("says that the API cannot be reached when there is nothing on screen to keep", async () => {
    await page.route("**/v1/**", (route) => route.fulfill({ status: 503, body: "{}" }));
    await page.reload();
    await expect(page.getByText("Can't reach the FlowGraph API.")).toBeVisible();

    await page.unroute("**/v1/**");
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(clip(1)).toBeVisible();
    await expect(mix()).toHaveAccessibleName(/, 8 bars/);
  });
});
