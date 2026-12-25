import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { AUDIO_TRACKS, swapInAudioLibrary } from "./fixture-library.js";

/**
 * The Timeline at the size of a real set, where a clip is forty pixels wide.
 *
 * Twenty songs in one window leave a clip no room for a button that is not
 * also in the way of selecting it. One was, and a press meant for the clip
 * took the song out of the set. What a clip shows at each width is unit-tested
 * in `apps/web/src/lib/timeline-clip-face.test.ts`. These steps check that
 * every clip can be pressed and nothing is lost by it, and that what is not on
 * the clip is still a press or two away.
 */

const ACCOUNT = {
  name: "Twenty Songs",
  email: `e2e-timeline-clips-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

/** Twenty seconds each, at 120 BPM. */
const [LOW, HIGH] = AUDIO_TRACKS;
const SONGS = 20;

test.describe.configure({ mode: "serial" });

test.describe("a set of twenty songs on the Timeline", () => {
  let context: BrowserContext;
  let page: Page;
  let restoreLibrary: () => void = () => undefined;
  /** Every request that would change a set or what is in it. */
  const sent: string[] = [];

  const order = () => page.getByRole("list", { name: "Running order" });
  const clips = () => order().locator("[data-clip-body]");
  const clip = (position: number) =>
    order().getByRole("button", { name: new RegExp(`^Position ${position} of \\d+, `) });
  const scroller = () => page.getByTestId("timeline-scroller");
  const total = () => page.getByTestId("set-total");
  const inspector = () =>
    page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Inspector", exact: true }) });
  const undo = () => page.keyboard.press("ControlOrMeta+z");
  const saved = (method: string) =>
    page.waitForResponse(
      (response) =>
        response.request().method() === method &&
        /^\/v1\/sets\/[^/]+\/(items|edits)/.test(new URL(response.url()).pathname) &&
        response.ok(),
    );

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");

    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const call = async <T>(method: "get" | "post" | "patch", path: string, data?: unknown) => {
      const response = await page.request[method](path, data === undefined ? {} : { data });
      expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
      return (await response.json()) as T;
    };

    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await expect(page.getByRole("button", { name: /create a graph/i })).toBeVisible();

    restoreLibrary = swapInAudioLibrary(root);
    const graph = await call<{ id: string }>("post", "/v1/graphs", { name: "Friday" });
    await call("post", "/v1/imports/serato", {});
    const { items } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    const idOf = (title: string) => items.find((track) => track.title === title)!.id;
    const [low, high] = [idOf(LOW.title), idOf(HIGH.title)];
    await call("post", `/v1/graphs/${graph.id}/nodes/batch`, {
      nodes: [
        { trackId: low, x: 0, y: 0 },
        { trackId: high, x: 480, y: 200 },
      ],
    });
    // A mix one way and none the other, so the lane between has both.
    const { id } = await call<{ id: string }>("post", "/v1/transitions", {
      fromTrackId: low,
      toTrackId: high,
      technique: "long-blend",
      tags: [],
    });
    await call("patch", `/v1/transitions/${id}`, { bars: 1 });
    const set = await call<{ id: string }>("post", "/v1/sets", { name: "Friday night" });
    for (let at = 0; at < SONGS; at += 1) {
      await call("post", `/v1/sets/${set.id}/items`, { trackId: at % 2 === 0 ? low : high });
    }

    await page.reload();
    await page.getByRole("radio", { name: "Timeline" }).click();
    await expect(clips()).toHaveCount(SONGS);
    page.on("request", (request) => {
      if (request.method() !== "GET" && /^\/v1\/sets\//.test(new URL(request.url()).pathname)) {
        sent.push(`${request.method()} ${new URL(request.url()).pathname}`);
      }
    });
  });

  test.beforeEach(() => {
    sent.length = 0;
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  test("a press anywhere on a clip selects it, and takes nothing out of the set", async () => {
    await page.getByRole("button", { name: /\(0\)/ }).click();
    const widths = await clips().evaluateAll((all) =>
      all.map((element) => element.getBoundingClientRect().width),
    );
    // Else this is not the case it is about.
    expect(Math.max(...widths)).toBeLessThan(60);
    expect(Math.min(...widths)).toBeGreaterThanOrEqual(30);
    const before = await total().innerText();

    for (let position = 1; position <= SONGS; position += 1) {
      const target = clip(position);
      // Its middle, and up where the button that removed it used to be.
      await target.click();
      await expect(target).toHaveAttribute("aria-current", "true");
      await expect(order().locator('[data-clip-body] [aria-current="true"]')).toHaveCount(1);
      await target.click({ position: { x: (widths[position - 1] ?? 40) / 2, y: 12 } });
      await expect(target).toHaveAttribute("aria-current", "true");
    }
    await expect(clips()).toHaveCount(SONGS);
    await expect(total()).toHaveText(before);
    expect(sent).toEqual([]);
  });

  test("a narrow clip says what it is on hover and on focus", async () => {
    const tooltip = page.getByRole("tooltip");
    await page.mouse.move(5, 5);
    await clip(4).hover();
    await expect(tooltip).toContainText(HIGH.title);
    await expect(tooltip).toContainText(HIGH.artist);
    await expect(tooltip).toContainText("120.0 BPM");
    await expect(tooltip).toContainText("plays 0:20");
    await page.mouse.move(5, 5);
    await expect(tooltip).toHaveCount(0);

    // By the keyboard, from the clip before it.
    await clip(4).focus();
    await page.keyboard.press("Shift+F10");
    await page.keyboard.press("Escape");
    await expect(clip(4)).toBeFocused();
    await expect(clip(4)).toHaveAccessibleName(
      new RegExp(`${HIGH.title} by ${HIGH.artist}, .*120.*BPM`),
    );
  });

  test("Delete takes out the selected song, and only that one", async () => {
    await clip(5).click();
    const gone = saved("POST");
    await page.keyboard.press("Delete");
    await gone;
    await expect(clips()).toHaveCount(SONGS - 1);
    // On to the next clip, which another press does not take as well.
    await expect(clip(5)).toBeFocused();
    await page.keyboard.press("Delete");
    await expect(
      page.getByText(`${HIGH.title} is not selected. Press Enter to select it`, { exact: false }).first(),
    ).toBeAttached();
    await expect(clips()).toHaveCount(SONGS - 1);

    const back = saved("POST");
    await undo();
    await back;
    await expect(clips()).toHaveCount(SONGS);
    // Said once, in the words the button had.
    await expect(
      page.getByText(`Undid: remove ${LOW.title} from the set`, { exact: true }).first(),
    ).toBeVisible();
  });

  test("everything else is in the clip's menu, by a right-click, a key or the toolbar", async () => {
    // Where the pointer is.
    await clip(3).click({ button: "right" });
    const menu = page.getByRole("menu", { name: `Actions for ${LOW.title}` });
    await expect(menu).toBeVisible();
    await expect(clip(3)).toHaveAttribute("aria-current", "true");
    let done = saved("PATCH");
    await menu.getByRole("menuitem", { name: "Move earlier in the set" }).click();
    await done;
    await expect(clip(2)).toHaveAttribute("aria-current", "true");
    done = saved("PATCH");
    await undo();
    await done;
    await expect(clip(3)).toHaveAttribute("aria-current", "true");

    // From the keyboard, with the arrows from there.
    await clip(1).focus();
    await page.keyboard.press("Shift+F10");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Move earlier in the set" })).toBeDisabled();
    // A clip's tooltip can still be there for a moment, and an Escape is the
    // tooltip's own for as long as it is.
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(clip(1)).toBeFocused();

    // Taking one out from there goes on to the next, as Delete does.
    await clip(4).focus();
    await page.keyboard.press("Shift+F10");
    await expect(page.getByRole("menu", { name: `Actions for ${HIGH.title}` })).toBeVisible();
    await page.keyboard.press("End");
    let gone = saved("POST");
    await page.keyboard.press("Enter");
    await gone;
    await expect(clips()).toHaveCount(SONGS - 1);
    await expect(clip(4)).toBeFocused();
    let back = saved("POST");
    await undo();
    await back;
    await expect(clips()).toHaveCount(SONGS);

    // And for a finger: select it, and then the toolbar's.
    await clip(6).click();
    await page.getByRole("button", { name: `Actions for ${HIGH.title}` }).click();
    gone = saved("POST");
    await page.getByRole("menuitem", { name: "Remove from the set" }).click();
    await gone;
    await expect(clips()).toHaveCount(SONGS - 1);
    await expect(clip(6)).toBeFocused();
    back = saved("POST");
    await undo();
    await back;
    await expect(clips()).toHaveCount(SONGS);
  });

  test("a time typed after a click on the field replaces the one in it", async () => {
    await clip(2).click();
    const goesOut = inspector().getByRole("textbox", { name: "Goes out at" });
    await expect(goesOut).toHaveValue("0:20");
    await goesOut.click();
    await page.keyboard.type("0:15");
    await expect(goesOut).toHaveValue("0:15");
    const kept = saved("PATCH");
    await page.keyboard.press("Enter");
    await kept;
    await expect(clip(2)).toHaveAccessibleName(/plays 0:15, from 0:00 to 0:15/);

    // A second click is to put one digit right, and leaves the rest alone.
    await clip(3).click();
    await clip(2).click();
    await goesOut.click();
    await goesOut.click();
    expect(
      await goesOut.evaluate((field: HTMLInputElement) => field.selectionEnd! - field.selectionStart!),
    ).toBe(0);
    await page.keyboard.press("Escape");
    await clip(2).focus();
    const undone = saved("PATCH");
    await undo();
    await undone;
    await expect(clip(2)).not.toHaveAccessibleName(/plays/);
  });

  test("Fit says when the set is longer than the window can show", async () => {
    const fit = page.getByRole("button", { name: "Fit the whole set (0)" });
    const isScrolled = () => scroller().evaluate((element) => element.scrollWidth > element.clientWidth);
    await page.setViewportSize({ width: 1600, height: 900 });
    await fit.click();
    expect(await isScrolled()).toBe(false);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(
      page.getByRole("button", { name: /The set is too long to show whole, so it scrolls/ }),
    ).toBeVisible();
    await expect(fit).toHaveCount(0);
    expect(await isScrolled()).toBe(true);
    // Every clip is still wide enough to press.
    const narrowest = await clips().evaluateAll((all) =>
      Math.min(...all.map((element) => element.getBoundingClientRect().width)),
    );
    expect(narrowest).toBeGreaterThanOrEqual(30);
    await page.setViewportSize({ width: 1400, height: 900 });
  });
});
