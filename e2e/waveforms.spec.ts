import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { SHAPED_TRACKS, swapInAudioLibrary } from "./fixture-library.js";
import { zoomTo } from "./timeline-zoom.js";

/**
 * The real shape of a local file — ADR-0017.
 *
 * Real WAV files, read by the import, served by the audio route, decoded by
 * the browser and kept in its own database. The one that matters is loud for
 * its first half and at a fifth of that for its second, so whether the drawing
 * is the song's is a question of which half is taller.
 */

const [SONG, JUNK, STREAMED] = SHAPED_TRACKS.map((track) => track.title) as [
  string,
  string,
  string,
];

const ACCOUNT = {
  name: "Shape Reader",
  email: `e2e-waveforms-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

/** Counts the files the page decodes. A reload starts it again from nothing. */
function countDecodes(): void {
  const counted = window as unknown as { __decodes: number };
  counted.__decodes = 0;
  const decode = BaseAudioContext.prototype.decodeAudioData;
  BaseAudioContext.prototype.decodeAudioData = function (this: BaseAudioContext, ...args) {
    counted.__decodes += 1;
    return decode.apply(this, args);
  };
}

test.describe.configure({ mode: "serial" });

test.describe("waveforms read from local files", () => {
  let context: BrowserContext;
  let page: Page;
  let restoreLibrary: () => void = () => undefined;
  const consoleErrors: string[] = [];
  /** Whole files asked for since this was last emptied, by track. */
  const filesRead: string[] = [];

  const decodes = () =>
    page.evaluate(() => (window as unknown as { __decodes: number }).__decodes);
  const show = (view: "Graph" | "Timeline") => page.getByRole("radio", { name: view }).click();
  const clip = (title: string) =>
    page
      .getByRole("list", { name: "Running order" })
      .getByRole("button", { name: new RegExp(`^Position \\d of 3, ${title} by`) });
  const shapeIn = (title: string) => clip(title).locator("svg[data-peaks]");
  const detail = () => page.getByLabel(/^Cursor position\./);

  /** The height of every bar of a clip's peaks, left to right. */
  const barsOf = async (title: string): Promise<number[]> => {
    const path = await shapeIn(title).locator("path").first().getAttribute("d");
    return [...path!.matchAll(/M\S+ ([\d.]+)V([\d.]+)/g)].map(
      ([, top, bottom]) => Number(bottom) - Number(top),
    );
  };

  /** Loud, then a fifth of it, changing over in the middle. */
  const expectTheSongsShape = async () => {
    const bars = await barsOf(SONG);
    const middle = bars.length / 2;
    // Not the bar the change falls in.
    const loud = bars.slice(0, Math.floor(middle) - 1);
    const quiet = bars.slice(Math.ceil(middle) + 1);
    expect(Math.min(...loud)).toBeGreaterThan(17);
    expect(Math.max(...quiet)).toBeLessThan(4);
    expect(Math.min(...quiet)).toBeGreaterThan(3);
    return bars.length;
  };

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");
    restoreLibrary = swapInAudioLibrary(root, SHAPED_TRACKS);

    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await context.addInitScript(countDecodes);
    page = await context.newPage();
    page.on("request", (request) => {
      if (/\/audio$/.test(request.url()) && request.headers().range === undefined) {
        filesRead.push(request.url());
      }
    });
    page.on("console", (message) => {
      // The browser's own line for the session probe before sign-in.
      if (message.type() === "error" && !/401 \(Unauthorized\)/.test(message.text())) {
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
    await page.getByRole("button", { name: /create a graph/i }).click();
    await page.getByRole("button", { name: /^import from serato$/i }).first().click();
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  test("listing a library reads no files", async () => {
    const rows = page.getByRole("grid", { name: "Tracks" }).locator("svg[data-peaks]");
    await expect(rows).toHaveCount(3);
    // Long enough for a read to have begun, had anything asked for one.
    await page.waitForTimeout(500);

    expect(filesRead).toEqual([]);
    expect(await decodes()).toBe(0);
    await expect(rows.first()).toHaveAttribute("data-peaks", "placeholder");
  });

  test("a clip in the Timeline takes the shape of its file", async () => {
    for (const title of [SONG, JUNK, STREAMED]) {
      await page.getByText(title, { exact: false }).first().click();
      await page.getByRole("button", { name: new RegExp(`add ${title}.*to the set`, "i") }).click();
    }
    await expect(page.getByText(/^3 tracks ·/)).toBeVisible();
    await show("Timeline");

    await expect(shapeIn(SONG)).toHaveAttribute("data-peaks", "real");
    await expect.poll(() => barsOf(SONG).then((bars) => bars.length)).toBeGreaterThan(40);
    await expectTheSongsShape();
  });

  test("a closer clip has more bars, and the same shape", async () => {
    const before = await expectTheSongsShape();
    // Close, with the whole of the song still drawn. How one is drawn that is
    // much wider than the window is in `timeline-zoom.spec.ts`.
    await zoomTo(page, 8);

    await expect.poll(() => barsOf(SONG).then((bars) => bars.length)).toBeGreaterThan(before * 3);
    await expectTheSongsShape();
    await page.getByRole("button", { name: /fit/i }).first().click();
  });

  test("the inspector shows the same shape and says where it is from", async () => {
    await clip(SONG).click();

    await expect(detail()).toHaveAccessibleName("Cursor position. Waveform. No cue markers.");
    await expect(detail().locator("svg")).toHaveAttribute("data-peaks", "real");
    await expect(page.getByText("Read from this track's file.")).toBeVisible();
  });

  test("the lists show it too, now that it is known", async () => {
    const row = page.getByRole("grid", { name: "Tracks" }).getByRole("row", { name: SONG });
    await expect(row.locator("svg[data-peaks]")).toHaveAttribute("data-peaks", "real");
  });

  test("a streamed track keeps its placeholder and says why", async () => {
    await expect(shapeIn(STREAMED)).toHaveAttribute("data-peaks", "placeholder");
    await clip(STREAMED).click();

    await expect(detail()).toHaveAccessibleName(/^Cursor position\. Placeholder waveform/);
    await expect(
      page.getByText("Placeholder shape. This track is streamed, so there is no file here to read."),
    ).toBeVisible();
  });

  test("a file that is not audio says so, and is tried once", async () => {
    await clip(JUNK).click();
    await expect(
      page.getByText("Placeholder shape. This browser could not read this track's file."),
    ).toBeVisible();

    // Away and back mounts every clip again, which is when it would be retried.
    await show("Graph");
    await show("Timeline");
    await expect(shapeIn(SONG)).toHaveAttribute("data-peaks", "real");
    await page.waitForTimeout(500);
    expect(await decodes()).toBe(2);
    expect(filesRead).toHaveLength(2);
  });

  test("after a reload the shape comes back without the file being read", async () => {
    filesRead.length = 0;
    await page.reload();
    await show("Timeline");

    await expect(shapeIn(SONG)).toHaveAttribute("data-peaks", "real");
    await expect.poll(() => barsOf(SONG).then((bars) => bars.length)).toBeGreaterThan(40);
    await expectTheSongsShape();

    // The one that could not be read is tried again on a new visit, and it is
    // the only one: its attempt having been made says the queue got past the
    // song whose shape was kept.
    await expect.poll(decodes).toBe(1);
    expect(filesRead).toHaveLength(1);
  });

  test("the journey produced no unexpected console errors", () => {
    expect(consoleErrors).toEqual([]);
  });
});
