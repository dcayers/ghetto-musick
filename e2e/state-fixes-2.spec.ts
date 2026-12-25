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

const SET_ITEMS = /\/v1\/sets\/[^/]+\/items$/;
const EDITS = /\/v1\/sets\/[^/]+\/edits$/;
const SET_ITEM = /\/v1\/sets\/[^/]+\/items\/[^/]+$/;
const TRANSITION = /\/v1\/transitions\/[^/]+$/;

const isTo = (request: Request, method: string, path: RegExp) =>
  request.method() === method && path.test(new URL(request.url()).pathname);

test.describe.configure({ mode: "serial" });

test.describe("the plan and the server", () => {
  let context: BrowserContext;
  let page: Page;
  let graphId: string;
  let setId: string;
  let lowId: string;
  let highId: string;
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
      await page.unrouteAll({ behavior: "wait" });
    };
  };

  const comeInLater = async (title: string) => {
    await order().getByRole("button", { name: `Actions for ${title}` }).click();
    await page.getByRole("menuitem", { name: "Come in a beat later" }).click();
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
    const graph = await call<{ id: string }>("post", "/v1/graphs", { name: "Friday's graph" });
    graphId = graph.id;
    await call("post", "/v1/imports/serato", {});
    const { items } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    const idOf = (title: string) => items.find((track) => track.title === title)!.id;
    [lowId, highId] = [idOf(LOW.title), idOf(HIGH.title)];
    const set = await call<{ id: string }>("post", "/v1/sets", { name: "Friday" });
    setId = set.id;
    for (const trackId of [lowId, highId]) {
      await call("post", `/v1/sets/${set.id}/items`, { trackId });
    }
    await call("post", "/v1/transitions", {
      fromTrackId: lowId,
      toTrackId: highId,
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

  test("an edit still on its way is not published without: the button waits, and says why", async () => {
    await expect(publish()).toHaveAccessibleName("Publish Friday as version 1");
    await expect(publish()).toBeEnabled();

    const release = await holdSetItemAnswers();
    await comeInLater(LOW.title);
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

  test("an edit still on its way is asked about before the page is left, and not once it is saved", async () => {
    /** What the browser asked. The answer is always to stay. */
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.type());
      void dialog.dismiss();
    });

    const release = await holdSetItemAnswers();
    await comeInLater(LOW.title);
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

  test("a Cmd-Z held while the server answers takes back one edit, not all of them", async () => {
    // By turns, because trims of one song in a row are one step of undo.
    for (const [position, title, start] of [
      [1, LOW.title, "0:01.5"],
      [2, HIGH.title, "0:00.5"],
      [1, LOW.title, "0:02"],
    ] as const) {
      const saved = landed("PATCH", SET_ITEM);
      await comeInLater(title);
      await expect(clip(position)).toHaveAccessibleName(new RegExp(`from ${start} to 0:20`));
      await saved;
    }
    const expectOneTakenBack = async () => {
      await expect(clip(1)).toHaveAccessibleName(/from 0:01.5 to 0:20/);
      await expect(clip(2)).toHaveAccessibleName(/from 0:00.5 to 0:20/);
    };

    const release = await holdSetItemAnswers();
    await page.keyboard.down("ControlOrMeta");
    // The first is the press, and the rest are the key being held.
    for (let press = 0; press < 12; press += 1) await page.keyboard.down("z");
    await page.keyboard.up("z");
    await page.keyboard.up("ControlOrMeta");
    await expectOneTakenBack();

    // Nothing is left to be taken back once the key has been let go.
    await release();
    await expect(bar("Saved")).toBeVisible();
    await page.waitForTimeout(500);
    await expectOneTakenBack();
    const { items } = await call<{ items: { inSeconds: number | null }[] }>(
      "get",
      `/v1/sets/${setId}`,
    );
    expect(items.map((item) => item.inSeconds)).toEqual([1.5, 0.5]);
  });

  test("nothing is selected once one of two copies of a song is taken out", async () => {
    await call("post", `/v1/sets/${setId}/items`, { trackId: lowId });
    await page.reload();
    await expect(clip(3)).toHaveAccessibleName(new RegExp(LOW.title));

    await clip(3).click();
    await expect(clip(3)).toHaveAttribute("aria-current", "true");
    await expect(clip(1)).not.toHaveAttribute("aria-current");

    const removed = landed("POST", EDITS);
    await page.keyboard.press("Delete");
    await expect(clip(3)).toHaveCount(0);
    await removed;
    await expect(order().locator("[aria-current]")).toHaveCount(0);

    // It is still the one that was picked when it comes back.
    const back = landed("POST", SET_ITEMS);
    await page.keyboard.press("ControlOrMeta+z");
    await back;
    await expect(clip(3)).toHaveAttribute("aria-current", "true");
    await expect(clip(1)).not.toHaveAttribute("aria-current");
  });

  test("a mix is not offered a technique its two songs are already connected with", async () => {
    await call("post", "/v1/transitions", {
      fromTrackId: lowId,
      toTrackId: highId,
      technique: "cut",
      tags: [],
    });
    await page.reload();
    await mix().click();
    await page.getByRole("button", { name: /Transition technique/ }).click();
    const options = page.getByRole("listbox", { name: "Transition technique" });
    await expect(options.getByRole("option", { name: /^Cut/ })).toBeDisabled();
    await expect(options.getByRole("option", { name: /^Blend/ })).toBeEnabled();

    const saved = landed("PATCH", TRANSITION);
    await options.getByRole("option", { name: /^Blend/ }).click();
    await saved;
    await expect(page.getByRole("button", { name: /Transition technique/ })).toContainText("Blend");
  });

  test("a technique the two songs already have is refused on the canvas, in one sentence", async () => {
    const placed = [lowId, highId].map((trackId, at) => ({ trackId, x: 60 + at * 420, y: 120 }));
    await call("post", `/v1/graphs/${graphId}/nodes/batch`, { nodes: placed });
    // Wide enough for the open legend to be beside the mix, not over it.
    await page.setViewportSize({ width: 1900, height: 900 });
    await page.reload();
    await page.getByRole("radio", { name: "Graph" }).click();
    const edge = page
      .locator(".react-flow__edgelabel-renderer button")
      .filter({ hasText: /^(?!.*Cut).*Blend/ });
    await expect(edge).toBeVisible();

    await page.getByRole("button", { name: "Legend", exact: true }).click();
    const legend = page.getByRole("region", { name: "Transition legend" });
    const sent: string[] = [];
    page.on("request", (request) => {
      if (isTo(request, "PATCH", TRANSITION)) sent.push(request.url());
    });
    await legend.getByText("Cut", { exact: true }).last().dragTo(edge);
    await expect(
      page.getByText(/Those tracks are already connected with that technique/).first(),
    ).toBeVisible();
    await expect(page.getByText(/changed to Cut/)).toHaveCount(0);
    expect(sent).toEqual([]);
    await expect(edge).toHaveText(/Blend/);
  });
});
