import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type Response,
} from "@playwright/test";

import { swapInAudioLibrary } from "./fixture-library.js";
import { zoomOf, zoomTo } from "./timeline-zoom.js";

/**
 * A set that is fitted in the window, and what trimming its songs does to that.
 *
 * With the whole set in the window there is nothing to scroll sideways, and it
 * starts at the left. A trim makes the set another length, so it is fitted again
 * at another scale. What was cut off is drawn faintly beside the song, and at
 * the end of the set there is no room for that in the window.
 */

const ACCOUNT = {
  name: "Fitted",
  email: `e2e-fitted-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

/** Four songs of over three minutes. Twelve minutes fill the window on their own. */
const SONGS = ["First", "Second", "Third", "Last"].map((title, at) => ({
  title,
  artist: "Cloud",
  bpm: "120.00",
  key: `${8 + at}A`,
  seconds: 189,
  streaming: true,
}));

const EDITS = /^\/v1\/sets\/[^/]+\/edits$/;

test.describe.configure({ mode: "serial" });

test.describe("a set fitted in the window", () => {
  let context: BrowserContext;
  let page: Page;
  let restoreLibrary: () => void = () => undefined;
  const consoleErrors: string[] = [];

  const scroller = () => page.getByTestId("timeline-scroller");
  const order = () => page.getByRole("list", { name: "Running order" });
  const itemAt = (position: number) => order().locator("li[data-item]").nth(position - 1);
  const clip = (position: number) =>
    order().getByRole("button", { name: new RegExp(`^Position ${position} of \\d+, `) });
  const total = () => page.getByTestId("set-total");
  const away = (side: "in" | "out") => page.locator(`[data-trimmed-away="${side}"]`);
  const undo = () => page.keyboard.press("ControlOrMeta+z");
  const redo = () => page.keyboard.press("ControlOrMeta+Shift+z");
  const isEdit = (response: Response) =>
    response.request().method() === "POST" && EDITS.test(new URL(response.url()).pathname);
  const saved = () => page.waitForResponse((response) => isEdit(response) && response.ok());
  const goesOut = () =>
    page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Inspector", exact: true }) })
      .getByRole("textbox", { name: "Goes out at" });

  const boxOf = async (target: Locator) => (await target.boundingBox())!;

  async function call<T>(method: "get" | "post", path: string, data?: unknown): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }

  /** This long, all of it in the window, from the left, with nothing to scroll to. */
  const expectWhole = async (length: string, when: string) => {
    await expect(total(), when).toHaveText(`4 tracks · ${length}`);
    expect(await zoomOf(page), when).toBeNull();
    const seen = await scroller().evaluate((element) => {
      const { left, width } = element.getBoundingClientRect();
      const bodies = [...element.querySelectorAll("[data-clip-body]")];
      const first = bodies[0]!.getBoundingClientRect();
      const last = bodies.at(-1)!.getBoundingClientRect();
      return {
        scrolled: element.scrollLeft,
        toScroll: element.scrollWidth - element.clientWidth,
        startsAt: first.left - left,
        // The set fills the window, to the same air there is before the first.
        leftFree: left + width - last.right,
      };
    });
    expect(seen, when).toMatchObject({ scrolled: 0, toScroll: 0 });
    expect(seen.startsAt, when).toBeLessThan(80);
    expect(seen.leftFree, when).toBeGreaterThanOrEqual(0);
    expect(seen.leftFree, when).toBeLessThan(40);
  };

  /** Drags an edge of a song by this many pixels, and lets it go. */
  const drag = async (position: number, side: "in" | "out", by: number) => {
    const grip = await boxOf(itemAt(position).locator(`[data-trim-edge="${side}"]`));
    const from = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + by, from.y, { steps: 6 });
    const isSaved = saved();
    await page.mouse.up();
    await isSaved;
  };

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");

    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("console", (message) => {
      // The browser's own lines for the session probe before sign-in, and for
      // the edit that one of these steps has refused.
      if (message.type() === "error" && !/401|422/.test(message.text())) {
        consoleErrors.push(message.text());
      }
    });
    page.on("pageerror", (error) => consoleErrors.push(error.message));

    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await expect(page.getByRole("button", { name: /create a graph/i })).toBeVisible();

    restoreLibrary = swapInAudioLibrary(root, SONGS);
    await call("post", "/v1/graphs", { name: "Friday's graph" });
    await call("post", "/v1/imports/serato", {});
    const { items: tracks } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    const { id: setId } = await call<{ id: string }>("post", "/v1/sets", { name: "Friday" });
    for (const { title } of SONGS) {
      const trackId = tracks.find((track) => track.title === title)!.id;
      await call("post", `/v1/sets/${setId}/items`, { trackId });
    }
    await page.reload();
    await page.getByRole("radio", { name: "Timeline" }).click();
    await expect(clip(4)).toBeVisible();
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  for (const [position, side, by] of [
    [4, "out", -80],
    [4, "in", 80],
    [1, "in", 80],
    [1, "out", -80],
  ] as const) {
    test(`stays whole when song ${position} is dragged shorter at its ${side} point`, async () => {
      await expectWhole("12:36", "before");
      await drag(position, side, by);
      const length = (await total().innerText()).replace("4 tracks · ", "");
      expect(length).toMatch(/^11:/);
      await expectWhole(length, "let go");
      // What was cut off can still be seen, as far as there is room.
      await expect(away(side)).toHaveCount(1);
      await undo();
      await expectWhole("12:36", "undone");
      await redo();
      await expectWhole(length, "made again");
      await undo();
      await expectWhole("12:36", "undone again");
    });
  }

  test("and when the end that was cut off is pulled back out past the window", async () => {
    await drag(4, "out", -80);
    await expect(total()).toHaveText(/ · 11:/);
    // Held there, the lanes go by under it for as long as there is more song.
    const grip = await boxOf(itemAt(4).locator('[data-trim-edge="out"]'));
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + 40, grip.y + grip.height / 2, { steps: 4 });
    await expect(total()).toHaveText("4 tracks · 12:36");
    const isSaved = saved();
    await page.mouse.up();
    await isSaved;
    await expectWhole("12:36", "pulled out again");
  });

  test("and by the keys, from the menu, and in the inspector", async () => {
    await clip(4).click();
    for (let press = 0; press < 8; press += 1) await page.keyboard.press("Shift+ArrowLeft");
    await expectWhole("12:32", "by the keys");

    await order().getByRole("button", { name: "Actions for Last" }).click();
    await page.getByRole("menuitem", { name: /^Go out .* earlier/ }).click();
    await expect(clip(4)).toHaveAccessibleName(/plays 3:04.5, from 0:00 to 3:04.5/);
    // Half a second less, which the total rounds up.
    await expectWhole("12:32", "from the menu");

    await goesOut().fill("2:00");
    await goesOut().press("Enter");
    await expect(clip(4)).toHaveAccessibleName(/plays 2:00, from 0:00 to 2:00/);
    await expectWhole("11:27", "in the inspector");
  });

  test("Fit brings all of it back from closer, and closer there is room for what was cut off", async () => {
    await zoomTo(page, 8);
    // As wide as the rest of the song is long, past the end of the set.
    const rest = await boxOf(away("out"));
    expect(Math.abs(rest.width - 69 * 8)).toBeLessThanOrEqual(1);
    await scroller().evaluate((element) => (element.scrollLeft = element.scrollWidth));
    const { right } = await scroller().evaluate((element) => {
      const last = element.querySelector('[data-trimmed-away="out"]')!.getBoundingClientRect();
      return { right: element.getBoundingClientRect().right - last.right };
    });
    expect(right).toBeGreaterThanOrEqual(-1);

    await page.getByRole("button", { name: /^Fit the whole set/ }).click();
    await expect.poll(() => zoomOf(page)).toBeNull();
    await expectWhole("11:27", "fitted");
  });

  test("and when a trim is refused and taken back", async () => {
    await page.route(
      (url) => EDITS.test(url.pathname),
      (route) =>
        route.fulfill({
          status: 422,
          contentType: "application/json",
          body: JSON.stringify({ message: "The server said no" }),
        }),
    );
    const refused = page.waitForResponse((response) => isEdit(response) && response.status() === 422);
    await goesOut().fill("1:00");
    await goesOut().press("Enter");
    await refused;
    await expect(clip(4)).toHaveAccessibleName(/plays 2:00, from 0:00 to 2:00/);
    await expectWhole("11:27", "taken back");
    await page.unrouteAll();
  });

  test("nothing was logged as an error", () => {
    expect(consoleErrors).toEqual([]);
  });
});
