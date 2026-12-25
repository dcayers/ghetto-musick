import {
  test,
  expect,
  type BrowserContext,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";
import { zoomTo } from "./timeline-zoom.js";

/**
 * Working on a set's mixes on the Timeline, as a DJ does it.
 *
 * One journey over a real workspace: the four tracks of the fixture library,
 * each 5:08 long, dragged into a set and mixed. The arithmetic the pointer
 * goes through (snapping, zoom, where a drop lands) is unit-tested beside it
 * in `apps/web/src/lib/timeline-*.test.ts`; these steps check that a gesture
 * reaches it, that one gesture is one saved edit, and that the times the DJ
 * reads follow.
 *
 * No request in this file reaches Spotify. The one step that needs a connected
 * account answers FlowGraph's own connection route itself.
 */

const ACCOUNT = {
  name: "Timeline Editor",
  email: `e2e-timeline-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

/** Strobe is at 128 BPM, and its file is not on this machine; the others stream. */
const STROBE = "Strobe";
const OPUS = "Opus";
const INNERBLOOM = "Innerbloom";

const TRANSITION = /^\/v1\/transitions\/[^/]+$/;
const TRANSITIONS = /^\/v1\/transitions$/;
const EDITS = /^\/v1\/sets\/[^/]+\/edits$/;

const isTo = (request: Request, method: string, path: RegExp) =>
  request.method() === method && path.test(new URL(request.url()).pathname);

const landed = (page: Page, method: string, path: RegExp) =>
  page.waitForResponse((response) => isTo(response.request(), method, path) && response.ok());

test.describe.configure({ mode: "serial" });

test.describe("the Timeline as an editor", () => {
  let context: BrowserContext;
  let page: Page;
  const consoleErrors: string[] = [];

  const order = () => page.getByRole("list", { name: "Running order" });
  const clip = (position: number, title: string) =>
    order().getByRole("button", { name: new RegExp(`^Position ${position} of \\d+, ${title} by`) });
  const mix = (technique: string, from: string, to: string, inside: Locator = order()) =>
    inside.getByRole("button", { name: new RegExp(`^${technique} from ${from} to ${to}`) });
  const slot = (from: string, to: string) =>
    order().getByRole("button", { name: `No transition from ${from} to ${to}. Add one` });
  const total = () => page.getByTestId("set-total");
  const chip = (technique: string) =>
    page
      .getByRole("toolbar", { name: "Techniques" })
      .getByRole("button", { name: technique, exact: true });
  const libraryRow = (title: string) =>
    page
      .getByRole("grid", { name: "Tracks" })
      .getByRole("row", { name: new RegExp(`^${title} by`) });
  const show = (view: "Graph" | "Timeline") => page.getByRole("radio", { name: view }).click();

  const centreOf = async (target: Locator) => {
    const box = (await target.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };

  /**
   * Carries what is being dragged to a point, and rests there.
   *
   * A browser keeps saying where a drag is while the pointer is still. An
   * automated one speaks once per move, and only of the element entered when
   * that changed, so the last move has to stay on the same one.
   */
  const carryTo = async (x: number, y: number) => {
    await page.mouse.move(x, y, { steps: 8 });
    await page.mouse.move(x + 1, y);
  };

  test.beforeAll(async ({ browser }) => {
    // A context made by hand does not take the config's viewport.
    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    page = await context.newPage();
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
    await expect(libraryRow(STROBE)).toBeVisible();
    await show("Timeline");
  });

  test.afterAll(async () => {
    await context.close();
  });

  test("tracks dragged from the library go in where the mark says", async () => {
    // Into nothing, then past the last track.
    for (const [index, title] of [STROBE, INNERBLOOM].entries()) {
      const added = landed(page, "POST", EDITS);
      await libraryRow(title).dragTo(
        index === 0 ? page.getByText("No tracks in this set") : page.getByTestId("timeline-scroller"),
        index === 0 ? {} : { targetPosition: { x: 600, y: 300 } },
      );
      await added;
      await expect(clip(index + 1, title)).toBeVisible();
    }

    // Between the two, let go only once the mark has said so.
    const from = await centreOf(libraryRow(OPUS));
    const second = (await clip(2, INNERBLOOM).boundingBox())!;
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 20, from.y + 5, { steps: 3 });
    await carryTo(second.x + 20, second.y + 20);
    await expect(page.getByTestId("insertion-mark")).toHaveText("Position 2");
    const added = landed(page, "POST", EDITS);
    await page.mouse.up();
    await added;

    await expect(page.getByTestId("insertion-mark")).toHaveCount(0);
    await expect(clip(1, STROBE)).toBeVisible();
    await expect(clip(2, OPUS)).toBeVisible();
    await expect(clip(3, INNERBLOOM)).toBeVisible();
    // They alternate between the decks, and say which they are on. The last two
    // are on Spotify, and no account is connected here to play them.
    await expect(clip(1, STROBE)).toHaveAccessibleName(/Deck A, comes in at 0:00$/);
    await expect(clip(2, OPUS)).toHaveAccessibleName(
      /Deck B, comes in at 5:08, on Spotify, which Play will skip$/,
    );
    await expect(clip(3, INNERBLOOM)).toHaveAccessibleName(
      /Deck A, comes in at 10:16, on Spotify, which Play will skip$/,
    );
    await expect(total()).toHaveText("3 tracks · 15:24");
  });

  test("an empty slot adds a mix, which takes focus so its length can be set", async () => {
    await slot(STROBE, OPUS).click();
    const created = landed(page, "POST", TRANSITIONS);
    await page.getByRole("menuitem", { name: "Blend", exact: true }).click();
    await created;

    await expect(mix("Blend", STROBE, OPUS)).toBeFocused();
    await expect(mix("Blend", STROBE, OPUS)).toHaveAccessibleName(/, length not set$/);
    await expect(mix("Blend", STROBE, OPUS)).toHaveAttribute("aria-current", "true");
    await expect(slot(STROBE, OPUS)).toHaveCount(0);
  });

  test("the arrow keys change its length, and the set's total follows", async () => {
    const blend = mix("Blend", STROBE, OPUS);
    await blend.focus();
    await page.keyboard.press("ArrowRight");
    await expect(blend).toHaveAccessibleName(/, 1 bar$/);

    // With Shift, by the lengths dance music is phrased in.
    const saved = landed(page, "PATCH", TRANSITION);
    for (const bars of [4, 8, 16]) {
      await page.keyboard.press("Shift+ArrowRight");
      await expect(blend).toHaveAccessibleName(new RegExp(`, ${bars} bars$`));
    }
    await saved;
    // 16 bars at 128 BPM is half a minute, and Opus comes in that much sooner.
    await expect(total()).toHaveText("3 tracks · 14:54");
    await expect(clip(2, OPUS)).toHaveAccessibleName(
      /comes in at 4:38, on Spotify, which Play will skip$/,
    );
    // Said once the keys are still, and once: not a line for every length on
    // the way.
    await expect(
      page.getByRole("status").filter({ hasText: "Blend into Opus: 16 bars ≈ 0:30." }),
    ).toHaveCount(1);

    await page.keyboard.press("ArrowLeft");
    await expect(blend).toHaveAccessibleName(/, 15 bars$/);
    await page.keyboard.press("ArrowRight");
    await expect(blend).toHaveAccessibleName(/, 16 bars$/);
    // The save waits for the keys to rest too, so wait until there is none to
    // come: the drag below counts the saves it makes. There may be none for
    // these two, because 16 is what the server has.
    await expect(page.getByRole("banner").getByText("Saved", { exact: true })).toBeVisible();
    await expect(blend).toBeFocused();
  });

  test("zooming keeps the mix being worked on in view, and 0 goes back to the whole set", async () => {
    const width = async () => (await clip(2, OPUS).boundingBox())!.width;
    const scroller = page.getByTestId("timeline-scroller");
    const overflows = () =>
      scroller.evaluate((element) => element.scrollWidth > element.clientWidth);
    const fitted = await width();
    expect(await overflows()).toBe(false);

    await page.getByRole("button", { name: /^Zoom in/ }).click();
    await expect.poll(width).toBeGreaterThan(fitted * 1.4);
    expect(await overflows()).toBe(true);

    await mix("Blend", STROBE, OPUS).focus();
    await page.keyboard.press("0");
    await expect.poll(width).toBe(fitted);

    // The wheel zooms about the pointer, and only with the modifier.
    const over = await centreOf(clip(2, OPUS));
    await page.mouse.move(over.x, over.y);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -120);
    await page.keyboard.up("Control");
    await expect.poll(width).toBeGreaterThan(fitted * 1.4);

    // All the way in, the mix it was about has not gone anywhere.
    const closer = page.getByRole("button", { name: /^Zoom in/ });
    while (await closer.isEnabled()) await page.keyboard.press("+");
    await expect(mix("Blend", STROBE, OPUS)).toBeInViewport();
    // The next steps measure at a scale where a mix and its songs fit on screen.
    await zoomTo(page, 8);
    await mix("Blend", STROBE, OPUS).scrollIntoViewIfNeeded();
  });

  test("dragging an edge changes the length in one saved, undoable step", async () => {
    // From the last step: 8 pixels to the second, so a bar at 128 BPM is 15
    // pixels.
    const blend = mix("Blend", STROBE, OPUS);
    const edge = (side: "start" | "end") => order().locator(`[data-mix="0"] [data-mix-edge="${side}"]`);
    const patches: unknown[] = [];
    const record = (request: Request) => {
      if (isTo(request, "PATCH", TRANSITION)) patches.push(request.postDataJSON());
    };
    page.on("request", record);

    const end = await centreOf(edge("end"));
    await page.mouse.move(end.x, end.y);
    await page.mouse.down();
    // Seven pixels short of 16 more bars: close enough for 32 to take it.
    await page.mouse.move(end.x + 233, end.y, { steps: 8 });
    await expect(page.getByTestId("mix-length")).toHaveText("32 bars ≈ 1:00");
    // Every time on the page answers to the drag, and nothing is saved yet.
    await expect(total()).toHaveText("3 tracks · 14:24");
    expect(patches).toEqual([]);

    const saved = landed(page, "PATCH", TRANSITION);
    await page.mouse.up();
    await saved;
    await expect(page.getByTestId("mix-length")).toHaveCount(0);
    await expect(blend).toHaveAccessibleName(/, 32 bars$/);
    expect(patches).toEqual([{ bars: 32 }]);

    // One step to take back, however many lengths the drag went through.
    await blend.focus();
    const undone = landed(page, "PATCH", TRANSITION);
    await page.keyboard.press("ControlOrMeta+z");
    await undone;
    await expect(blend).toHaveAccessibleName(/, 16 bars$/);
    await expect(total()).toHaveText("3 tracks · 14:54");

    // Escape lets go of an edge without keeping it. The start edge is the
    // other way round: outwards, to the left, is longer.
    const start = await centreOf(edge("start"));
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x - 60, start.y, { steps: 4 });
    await expect(page.getByTestId("mix-length")).toHaveText("20 bars ≈ 0:38");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(blend).toHaveAccessibleName(/, 16 bars$/);
    page.off("request", record);
    await page.keyboard.press("0");
  });

  test("a technique dropped on a mix changes it, and its menu does the same", async () => {
    let saved = landed(page, "PATCH", TRANSITION);
    await chip("Echo out").dragTo(mix("Blend", STROBE, OPUS));
    await saved;
    await expect(mix("Echo out", STROBE, OPUS)).toHaveAccessibleName(/, 16 bars$/);

    saved = landed(page, "PATCH", TRANSITION);
    await order()
      .getByRole("button", { name: `Change the technique from ${STROBE} to ${OPUS}` })
      .click();
    await page.getByRole("menuitem", { name: "Filter sweep" }).click();
    await saved;
    await expect(mix("Filter sweep", STROBE, OPUS)).toBeVisible();

    // On a slot with nothing planned, the same drop adds the mix. A different
    // chip from the last one, with focus elsewhere in between: the first drag
    // of it has to work.
    const created = landed(page, "POST", TRANSITIONS);
    await chip("Long blend").dragTo(slot(OPUS, INNERBLOOM));
    await created;
    await expect(mix("Long blend", OPUS, INNERBLOOM)).toBeVisible();

    // The palette is one tab stop, and the arrow keys go through it.
    await chip("Long blend").focus();
    await page.keyboard.press("ArrowRight");
    await expect(chip("Blend")).toBeFocused();
    await page.keyboard.press("End");
    await expect(chip("Custom")).toBeFocused();
  });

  test("a clip dragged along the timeline moves in the set", async () => {
    const from = (await clip(3, INNERBLOOM).boundingBox())!;
    const first = (await clip(1, STROBE).boundingBox())!;
    await page.mouse.move(from.x + 40, from.y + 50);
    await page.mouse.down();
    await page.mouse.move(from.x + 20, from.y + 50, { steps: 3 });
    // Over its own place there is no mark, because letting go changes nothing.
    await expect(page.getByTestId("insertion-mark")).toHaveCount(0);
    await carryTo(first.x + 10, first.y + 50);
    await expect(page.getByTestId("insertion-mark")).toHaveText("Position 1");
    const moved = landed(page, "POST", EDITS);
    await page.mouse.up();
    await moved;

    await expect(clip(1, INNERBLOOM)).toBeVisible();
    await expect(clip(2, STROBE)).toBeVisible();
    await expect(clip(3, OPUS)).toBeVisible();
    // The mix that was between two neighbours is still there; the other pair
    // is no longer one, and a new gap has opened.
    await expect(mix("Filter sweep", STROBE, OPUS)).toBeVisible();
    await expect(mix("Long blend", OPUS, INNERBLOOM)).toHaveCount(0);
    await expect(slot(INNERBLOOM, STROBE)).toBeVisible();
  });

  test("a transition selected on the graph is there, focused, when the Timeline opens", async () => {
    await show("Graph");
    for (const title of [STROBE, OPUS, INNERBLOOM]) {
      await page.getByRole("button", { name: `Add ${title} to canvas` }).click();
    }
    const edges = page.locator(".react-flow__edgelabel-renderer button");
    await edges.filter({ hasText: "Filter sweep" }).first().click();
    await show("Timeline");

    const sweep = mix("Filter sweep", STROBE, OPUS);
    await expect(sweep).toBeFocused();
    await expect(sweep).toBeInViewport({ ratio: 1 });
    await expect(sweep).toHaveAttribute("aria-current", "true");
    // Close enough to take hold of both edges without zooming first.
    expect((await sweep.boundingBox())!.width).toBeGreaterThan(150);
  });

  test("one the set does not play opens as its own pair, edited the same way", async () => {
    const before = await total().textContent();
    await show("Graph");
    await page
      .locator(".react-flow__edgelabel-renderer button")
      .filter({ hasText: "Long blend" })
      .first()
      .click();
    await show("Timeline");

    const pair = page.getByRole("list", { name: "The pair being edited" });
    const banner = page.getByRole("group", { name: "Editing one mix" });
    await expect(banner).toContainText(`Editing the mix from ${OPUS} to ${INNERBLOOM}.`);
    await expect(banner).toContainText("These two tracks are not next to each other in");
    await expect(pair.getByRole("button", { name: /^Position \d of 2/ })).toHaveCount(2);
    await expect(order()).toHaveCount(0);

    const long = mix("Long blend", OPUS, INNERBLOOM, pair);
    await expect(long).toBeFocused();
    let saved = landed(page, "PATCH", TRANSITION);
    for (let press = 0; press < 3; press += 1) await page.keyboard.press("Shift+ArrowRight");
    await expect(long).toHaveAccessibleName(/, 8 bars$/);
    await saved;

    saved = landed(page, "PATCH", TRANSITION);
    await chip("Reverb tail").click();
    await saved;
    await expect(mix("Reverb tail", OPUS, INNERBLOOM, pair)).toHaveAccessibleName(/, 8 bars$/);
    // The set has not changed, because this is not in it.
    await expect(total()).toHaveText(before!);

    await page.getByRole("button", { name: "Back to the set" }).click();
    await expect(pair).toHaveCount(0);
    // As it was left in the step before, at the mix that was opened then, with
    // focus on the first clip of what is on screen.
    await expect(mix("Filter sweep", STROBE, OPUS)).toBeInViewport({ ratio: 1 });
    await expect(clip(2, STROBE)).toBeFocused();
  });

  test("a mix Spotify plays says it plays as a cut, and is still edited", async () => {
    // Innerbloom to the end, which makes the pair from the last step neighbours.
    for (const position of [1, 2]) {
      const moved = landed(page, "POST", EDITS);
      await clip(position, INNERBLOOM).focus();
      await page.keyboard.press("Alt+ArrowRight");
      await moved;
      await expect(clip(position + 1, INNERBLOOM)).toBeFocused();
    }
    const tail = mix("Reverb tail", OPUS, INNERBLOOM);
    await expect(tail).toHaveAccessibleName(/, 8 bars$/);

    await page.route(/\/v1\/integrations\/spotify\/player\/devices$/, (route) =>
      route.fulfill({ json: { devices: [], defaultRef: null } }),
    );
    await page.route(/\/v1\/integrations\/spotify$/, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          configured: true,
          connected: true,
          needsReconnect: false,
          displayName: "Ada Vale",
          scopes: ["user-modify-playback-state", "user-read-playback-state"],
          connectedAt: "2026-12-24T12:00:00.000Z",
          expiresAt: "2027-06-22T12:00:00.000Z",
        }),
      }),
    );
    await page.reload();
    await show("Timeline");

    await expect(tail).toHaveAccessibleName(
      /, 8 bars\. Plays as a cut: both tracks are played by Spotify, which does not allow its audio to be blended$/,
    );
    await expect(page.getByRole("group", { name: "Set checks" })).toContainText(
      "1 mix plays as a cut",
    );
    await tail.focus();
    const saved = landed(page, "PATCH", TRANSITION);
    await page.keyboard.press("ArrowLeft");
    await saved;
    await expect(tail).toHaveAccessibleName(/, 7 bars\. Plays as a cut/);
  });

  test("the journey produced no unexpected console errors", () => {
    expect(consoleErrors).toEqual([]);
  });
});
