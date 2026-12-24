import {
  expect,
  test,
  type BrowserContext,
  type Page,
  type Request,
} from "@playwright/test";

import { AUDIO_TRACKS, swapInAudioLibrary } from "./fixture-library.js";

/**
 * What the app says and does while an edit is still on its way to the server.
 *
 * The rules are unit-tested in `apps/web/src/state/open-work.test.ts`. These
 * steps check that the bar, the Publish button and the browser's own question
 * follow them, with an answer from the real server held back on the way.
 */

const ACCOUNT = {
  name: "Slow Connection",
  email: `e2e-state-2-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const [LOW, HIGH] = AUDIO_TRACKS;

const SET_ITEM = /\/v1\/sets\/[^/]+\/items\/[^/]+$/;
const TRANSITION = /\/v1\/transitions\/[^/]+$/;

const isTo = (request: Request, method: string, path: RegExp) =>
  request.method() === method && path.test(new URL(request.url()).pathname);

test.describe.configure({ mode: "serial" });

test.describe("an edit the server has not answered for yet", () => {
  let context: BrowserContext;
  let page: Page;
  let setId: string;
  let restoreLibrary: () => void = () => undefined;

  const order = () => page.getByRole("list", { name: "Running order" });
  const clip = (position: number) =>
    order().getByRole("button", { name: new RegExp(`^Position ${position} of \\d+, `) });
  const mix = () =>
    order().getByRole("button", { name: new RegExp(`^Long blend from ${LOW.title} to ${HIGH.title}`) });
  const publish = () => page.getByRole("button", { name: /^publish\b/i });
  const bar = (words: string) => page.getByRole("banner").getByText(words, { exact: true });

  const landed = (method: string, path: RegExp) =>
    page.waitForResponse(
      (response) => isTo(response.request(), method, path) && response.ok(),
    );

  async function call<T>(method: "get" | "post" | "patch", path: string, data?: unknown): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }

  /**
   * Lets the page's PATCHes of set items get to the server, and keeps the
   * answers from the page until the returned function is called.
   */
  const holdSetItemAnswers = async (): Promise<() => Promise<void>> => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route(SET_ITEM, async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      const response = await route.fetch();
      await released;
      await route.fulfill({ response });
    });
    return async () => {
      release();
      await page.unroute(SET_ITEM, undefined);
    };
  };

  const trimFirstSong = async (choice: string) => {
    await order().getByRole("button", { name: `Actions for ${LOW.title}` }).click();
    await page.getByRole("menuitem", { name: choice }).click();
  };

  const openTimeline = async () => {
    await page.getByRole("radio", { name: "Timeline" }).click();
    await expect(clip(1)).toBeVisible();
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
    await call("post", "/v1/graphs", { name: "Friday's graph" });
    await call("post", "/v1/imports/serato", {});
    const { items } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    const idOf = (title: string) => items.find((track) => track.title === title)!.id;
    const set = await call<{ id: string }>("post", "/v1/sets", { name: "Friday" });
    setId = set.id;
    for (const { title } of AUDIO_TRACKS) {
      await call("post", `/v1/sets/${set.id}/items`, { trackId: idOf(title) });
    }
    await call("post", "/v1/transitions", {
      fromTrackId: idOf(LOW.title),
      toTrackId: idOf(HIGH.title),
      technique: "long-blend",
      tags: [],
    });
    await page.reload();
    await openTimeline();
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  test("is not published without: the button waits, and says why", async () => {
    await expect(publish()).toHaveAccessibleName("Publish Friday as version 1");
    await expect(publish()).toBeEnabled();

    const release = await holdSetItemAnswers();
    await trimFirstSong("Come in a beat later");
    await expect(clip(1)).toHaveAccessibleName(/from 0:00.5 to 0:20/);
    await expect(publish()).toBeDisabled();
    await expect(publish()).toHaveAccessibleName("Publish — waiting for changes to save");

    // Another kind of edit, made after it and answered before it.
    await mix().click();
    const bars = page.getByRole("textbox", { name: "Mix duration in bars" });
    const saved = landed("PATCH", TRANSITION);
    await bars.fill("3");
    await bars.press("Enter");
    // Not in the half second before it is sent, either.
    await expect(publish()).toBeDisabled();
    await saved;
    await expect(mix()).toHaveAccessibleName(/, 3 bars/);
    // Long enough for the answer to have been taken for all of it.
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await expect(bar("Saving…")).toBeVisible();
    await expect(publish()).toBeDisabled();

    await release();
    await expect(bar("Saved")).toBeVisible();
    await expect(publish()).toBeEnabled();
    await publish().click();
    await expect(page.getByText(/published version 1 of friday/i).first()).toBeAttached();

    const version = await call<{ items: { inSeconds: number | null }[] }>(
      "get",
      `/v1/sets/${setId}/versions/1`,
    );
    expect(version.items[0]!.inSeconds).toBeCloseTo(0.5);
  });

  test("is asked about before the page is left, and not once it is saved", async () => {
    /** Reloads, and answers the browser's question with "stay". Null when there is none. */
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.type());
      void dialog.dismiss();
    });

    const release = await holdSetItemAnswers();
    await trimFirstSong("Come in a beat later");
    await expect(bar("Saving…")).toBeVisible();
    await page.evaluate(() => setTimeout(() => window.location.reload()));
    await expect.poll(() => asked).toEqual(["beforeunload"]);
    // Still here, with the edit.
    await expect(clip(1)).toHaveAccessibleName(/from 0:01 to 0:20/);

    await release();
    await expect(bar("Saved")).toBeVisible();
    await page.reload();
    expect(asked).toEqual(["beforeunload"]);
    await expect(clip(1)).toHaveAccessibleName(/from 0:01 to 0:20/);
  });
});
