import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";

import { AUDIO_TRACKS, swapInAudioLibrary } from "./fixture-library.js";
import { zoomTo } from "./timeline-zoom.js";

/**
 * Laying effects over a set's songs on the Timeline, as a DJ does it.
 *
 * One journey over a real workspace: two songs whose files are on this
 * computer, twenty seconds each at 120 BPM, and one that only streams. What a
 * drop works out to (snapping, clamping, stacking) is unit-tested in
 * `apps/web/src/lib/set-effects*.test.ts`, and that an effect changes the
 * sound in `playback-effects.spec.ts`. These steps check that a gesture
 * reaches both: that one gesture is one saved edit and one step of undo, and
 * that what is on the timeline is what Play plays.
 *
 * No request in this file reaches Spotify. The one step that needs a connected
 * account answers FlowGraph's own connection route itself.
 */

const ACCOUNT = {
  name: "Effects Layer",
  email: `e2e-effect-lanes-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const [LOW, HIGH] = AUDIO_TRACKS;
/** At 122 BPM, from a streaming library. */
const STREAMED = "Innerbloom";

/** What these steps zoom to, where a beat of these songs is four pixels. */
const PX_PER_SECOND = 8;

const EFFECTS = /^\/v1\/sets\/[^/]+\/effects$/;
const EFFECT = /^\/v1\/sets\/[^/]+\/effects\/[^/]+$/;
const SET_ITEMS = /^\/v1\/sets\/[^/]+\/items$/;
const EDITS = /^\/v1\/sets\/[^/]+\/edits$/;

const isTo = (request: Request, method: string, path: RegExp) =>
  request.method() === method && path.test(new URL(request.url()).pathname);

const landed = (page: Page, method: string, path: RegExp) =>
  page.waitForResponse((response) => isTo(response.request(), method, path) && response.ok());

test.describe.configure({ mode: "serial" });

test.describe("effects on the Timeline", () => {
  let context: BrowserContext;
  let page: Page;
  let restoreLibrary: () => void = () => undefined;
  const consoleErrors: string[] = [];
  /** Every edit sent, so a gesture can be held to one. */
  const sent: string[] = [];

  const order = () => page.getByRole("list", { name: "Running order" });
  const song = (title: string) =>
    order().getByRole("button", { name: new RegExp(`^Position \\d+ of \\d+, ${title} by`) });
  /** An effect by the start of its name: "Filter: High-pass closing, on Low Road at 0:02, 8 bars". */
  const effect = (name: string) =>
    order().getByRole("button", { name: new RegExp(`^${name.replace(/[.½]/g, "\\$&")}`) });
  /** The whole clip around that button: its grips, its menu and its marks. */
  const clipOf = (body: Locator) => body.locator("xpath=..");
  const chip = (kind: string) =>
    page
      .getByRole("toolbar", { name: "Effects" })
      .getByRole("button", { name: kind, exact: true });
  const inspector = () =>
    page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Inspector", exact: true }) });
  const readout = () => page.getByTestId("effect-readout");
  const libraryRow = (title: string) =>
    page
      .getByRole("grid", { name: "Tracks" })
      .getByRole("row", { name: new RegExp(`^${title} by`) });
  const undo = () => page.keyboard.press("ControlOrMeta+z");
  const redo = () => page.keyboard.press("ControlOrMeta+Shift+z");

  /** The point this many seconds into a song, halfway down something. */
  const pointIn = async (title: string, seconds: number, level: Locator = song(title)) => {
    const across = (await song(title).boundingBox())!;
    const down = (await level.boundingBox())!;
    return { x: across.x + seconds * PX_PER_SECOND, y: down.y + down.height / 2 };
  };

  const centreOf = async (target: Locator) => {
    const box = (await target.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };

  /** Presses here, carries it by this much, and leaves it held. */
  const carry = async (from: { x: number; y: number }, by: { x: number; y?: number }) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + by.x, from.y + (by.y ?? 0), { steps: 6 });
  };

  /** The playhead stops with the last lane, and not at the bottom of the window. */
  const expectPlayheadToEndWithTheLanes = async () => {
    const bottomOf = async (target: Locator) => {
      const box = (await target.boundingBox())!;
      return box.y + box.height;
    };
    const playhead = page.getByTestId("timeline-playhead");
    await expect(playhead).toBeVisible();
    await expect(async () => {
      const lanes = await bottomOf(page.locator('[data-lane="effects-b"]'));
      expect(await bottomOf(playhead)).toBeCloseTo(lanes, 0);
    }).toPass({ timeout: 5_000 });
  };

  const addSong = async (title: string) => {
    const added = landed(page, "POST", SET_ITEMS);
    await libraryRow(title).click();
    await page.getByRole("button", { name: new RegExp(`add ${title}.*to the set`, "i") }).click();
    await added;
    await expect(song(title)).toBeVisible();
  };

  const zoomIn = () => zoomTo(page, PX_PER_SECOND);

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");

    // A context made by hand does not take the config's viewport.
    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("console", (message) => {
      // The browser's own line for the session probe before sign-in.
      if (message.type() === "error" && !/401 \(Unauthorized\)/.test(message.text())) {
        consoleErrors.push(message.text());
      }
    });
    page.on("pageerror", (error) => consoleErrors.push(error.message));
    page.on("request", (request) => {
      if (request.method() === "GET") return;
      const { pathname } = new URL(request.url());
      if ([EFFECTS, EFFECT, EDITS].some((path) => path.test(pathname))) {
        sent.push(request.method());
      }
    });

    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await page.getByRole("button", { name: /create a graph/i }).click();
    // Twice: the streaming songs, and then the ones with files.
    await page.getByRole("button", { name: /^import from serato$/i }).first().click();
    await expect(libraryRow(STREAMED)).toBeVisible();
    restoreLibrary = swapInAudioLibrary(root);
    await page.getByRole("button", { name: /^import from serato$/i }).first().click();
    await expect(libraryRow(LOW.title)).toBeVisible();

    await page.getByRole("radio", { name: "Timeline" }).click();
    await addSong(LOW.title);
    await addSong(HIGH.title);
    await zoomIn();
  });

  test.beforeEach(() => {
    sent.length = 0;
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  test("an effect dragged from the palette goes on the song, on the beat", async () => {
    await expect(page.getByText("Drag an effect here, or onto a song")).toBeVisible();

    const from = await centreOf(chip("Filter"));
    // Off the beat by a tenth of a second or so, to see it pulled on.
    const to = await pointIn(LOW.title, 2.1);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 20, from.y + 5, { steps: 3 });
    // An automated drag speaks once per move, and only of the element entered
    // when that changed, so the last move has to stay on the same one.
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.move(to.x + 1, to.y);
    await expect(readout()).toHaveText("0:02 · 1 bar in · 8 bars long");
    expect(sent).toEqual([]);

    const added = landed(page, "POST", EFFECTS);
    await page.mouse.up();
    await added;

    const clip = effect("Filter: High-pass closing, on Low Road at 0:02, 8 bars");
    await expect(clip).toBeVisible();
    await expect(clip).toHaveAttribute("aria-current", "true");
    await expect(clip).toBeFocused();
    await expect(readout()).toHaveCount(0);
    // Drawn over the stretch it covers.
    const box = (await clipOf(clip).boundingBox())!;
    const start = await pointIn(LOW.title, 2);
    expect(Math.abs(box.x - start.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(box.width - 16 * PX_PER_SECOND)).toBeLessThanOrEqual(1);
    expect(sent).toEqual(["POST"]);
  });

  test("dragging it moves it along its song, and the pointer decides how far", async () => {
    const saved = landed(page, "PATCH", EFFECT);
    await carry(await centreOf(effect("Filter")), { x: 8 });
    await expect(readout()).toHaveText("0:03 · 1½ bars in · 8 bars long");
    // Past the end, it stops where it still fits.
    await page.mouse.move((await pointIn(LOW.title, 19)).x, (await centreOf(effect("Filter"))).y);
    await expect(readout()).toHaveText("0:04 · 2 bars in · 8 bars long");
    expect(sent).toEqual([]);
    await page.mouse.up();
    await saved;

    await expect(effect("Filter: High-pass closing, on Low Road at 0:04, 8 bars")).toBeVisible();
    expect(sent).toEqual(["PATCH"]);
  });

  test("dragging an edge stretches it, and Escape lets go without a change", async () => {
    const edge = page.locator('[data-effect-edge="end"]');
    await carry(await centreOf(edge), { x: -8 * PX_PER_SECOND });
    await expect(readout()).toHaveText("0:04 · 2 bars in · 4 bars long");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(effect("Filter: High-pass closing, on Low Road at 0:04, 8 bars")).toBeVisible();
    expect(sent).toEqual([]);

    const saved = landed(page, "PATCH", EFFECT);
    await carry(await centreOf(edge), { x: -8 * PX_PER_SECOND });
    await page.mouse.up();
    await saved;
    await expect(effect("Filter: High-pass closing, on Low Road at 0:04, 4 bars")).toBeVisible();
    expect(sent).toEqual(["PATCH"]);
  });

  test("dragged onto another song it belongs to that one, and undo brings it back", async () => {
    const clip = effect("Filter");
    const from = await centreOf(clip);
    // The middle of a clip that is eight seconds long, to four seconds in.
    const to = await pointIn(HIGH.title, 8);
    const saved = landed(page, "PATCH", EFFECT);
    await carry(from, { x: to.x - from.x, y: to.y - from.y });
    await expect(readout()).toHaveText("0:04 · 2 bars in · 4 bars long");
    await page.mouse.up();
    await saved;
    await expect(effect("Filter: High-pass closing, on High Road at 0:04, 4 bars")).toBeFocused();
    expect(sent).toEqual(["PATCH"]);

    const back = landed(page, "PATCH", EFFECT);
    await undo();
    await back;
    await expect(effect("Filter: High-pass closing, on Low Road at 0:04, 4 bars")).toBeVisible();
  });

  test("the inspector sets it, one step of undo for one drag of a slider", async () => {
    await effect("Filter").click();
    await expect(inspector().getByRole("heading", { name: "Filter" })).toBeVisible();
    await expect(inspector()).toContainText(LOW.title);
    await expect(inspector()).toContainText("4 bars");

    const type = landed(page, "PATCH", EFFECT);
    await inspector().getByRole("radio", { name: "Low-pass" }).click();
    await type;
    await expect(effect("Filter: Low-pass closing, on Low Road")).toBeVisible();

    const end = inspector().getByRole("slider", { name: "At the end" });
    const before = await end.inputValue();
    sent.length = 0;
    const slid = landed(page, "PATCH", EFFECT);
    await carry(await centreOf(end), { x: -40 });
    // Shown while it is held, and not sent.
    await expect(end).not.toHaveValue(before);
    expect(sent).toEqual([]);
    await page.mouse.up();
    await slid;
    expect(sent).toEqual(["PATCH"]);
    const after = await end.inputValue();

    await undo();
    await expect(end).toHaveValue(before);
    await expect(effect("Filter: Low-pass closing")).toBeVisible();
    await undo();
    await expect(effect("Filter: High-pass closing")).toBeVisible();
    await redo();
    await expect(effect("Filter: Low-pass closing")).toBeVisible();
    const saved = landed(page, "PATCH", EFFECT);
    await redo();
    await saved;
    await expect(end).toHaveValue(after);
  });

  test("the keys move it, stretch it, copy it and take it off", async () => {
    await effect("Filter").focus();
    await page.keyboard.press("ArrowLeft");
    await expect(effect("Filter: Low-pass closing, on Low Road at 0:03.5, 4 bars")).toBeFocused();
    await page.keyboard.press("Shift+ArrowRight");
    await expect(effect("Filter: Low-pass closing, on Low Road at 0:03.5, 4¼ bars")).toBeVisible();
    // Said once, where the keys came to rest.
    await expect(page.getByText("Filter on Low Road: 0:03.5, 4¼ bars.").first()).toBeAttached();
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("ArrowRight");
    await expect(effect("Filter: Low-pass closing, on Low Road at 0:04, 4 bars")).toBeVisible();

    const added = landed(page, "POST", EFFECTS);
    await page.keyboard.press("ControlOrMeta+d");
    await added;
    // Right after itself: four seconds, and then the eight it lasts.
    const copy = effect("Filter: Low-pass closing, on Low Road at 0:12, 4 bars");
    await expect(copy).toBeFocused();

    const removed = landed(page, "DELETE", EFFECT);
    await page.keyboard.press("Delete");
    await removed;
    await expect(copy).toHaveCount(0);
    await expect(effect("Filter")).toHaveCount(1);
    await expect(song(LOW.title)).toBeFocused();
  });

  test("Alt copies it, onto a second row where the two overlap", async () => {
    const lane = page.locator('[data-lane="effects-a"]');
    const before = (await lane.boundingBox())!.height;

    const added = landed(page, "POST", EFFECTS);
    await page.keyboard.down("Alt");
    await carry(await centreOf(effect("Filter")), { x: -2 * PX_PER_SECOND });
    await page.keyboard.up("Alt");
    await page.mouse.move((await centreOf(effect("Filter").first())).x - 2 * PX_PER_SECOND, (await centreOf(effect("Filter").first())).y);
    await expect(readout()).toHaveText("0:02 · 1 bar in · 4 bars long");
    await page.mouse.up();
    await added;

    await expect(effect("Filter")).toHaveCount(2);
    await expect(effect("Filter: Low-pass closing, on Low Road at 0:04, 4 bars")).toBeVisible();
    await expect(effect("Filter: Low-pass closing, on Low Road at 0:02, 4 bars")).toBeFocused();
    expect((await lane.boundingBox())!.height).toBeGreaterThan(before);

    const removed = landed(page, "DELETE", EFFECT);
    await undo();
    await removed;
    await expect(effect("Filter")).toHaveCount(1);
    expect((await lane.boundingBox())!.height).toBe(before);
  });

  test("a reload finds it as it was left", async () => {
    await page.reload();
    await page.getByRole("radio", { name: "Timeline" }).click();
    await expect(effect("Filter: Low-pass closing, on Low Road at 0:04, 4 bars")).toBeVisible();
    await expect(effect("Filter")).toHaveCount(1);
  });

  test("Play lights the clip while it sounds, and the transport names it", async () => {
    const clip = clipOf(effect("Filter"));
    const strip = page.getByRole("region", { name: "Playback" });
    await expect(clip).not.toHaveAttribute("data-planned");
    await expect(clip).not.toHaveAttribute("data-sounding");

    await page.getByRole("button", { name: "Play set" }).click();
    // Four seconds in, and for eight.
    await expect(clip).toHaveAttribute("data-sounding", "true");
    await expect(strip.getByText("Low-pass")).toBeVisible();

    await expectPlayheadToEndWithTheLanes();

    // Added while it plays, at the playhead, and heard with the other.
    const added = landed(page, "POST", EFFECTS);
    await effect("Filter").click();
    await chip("EQ").click();
    await added;
    await expect(clipOf(effect("EQ"))).toHaveAttribute("data-sounding", "true");
    // On a second row, so the lane has grown.
    await expectPlayheadToEndWithTheLanes();

    await strip.getByRole("button", { name: "Stop playback" }).click();
    await expect(clip).not.toHaveAttribute("data-sounding");
  });

  test("removing the song takes its effects, and undoing that brings them back", async () => {
    await expect(page.locator("[data-effect]")).toHaveCount(2);
    const gone = landed(page, "POST", EDITS);
    await song(LOW.title).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Remove from the set" }).click();
    await gone;
    await expect(page.locator("[data-effect]")).toHaveCount(0);

    await undo();
    await expect(song(LOW.title)).toBeVisible();
    await expect(page.locator("[data-effect]")).toHaveCount(2);
    // It is shown before it is saved, and leaving would cut that short.
    await expect(page.getByRole("banner").getByText("Saved", { exact: true })).toBeVisible();
    // On the server too: the song is a new item there, and so are they.
    await expect(async () => {
      await page.reload();
      await page.getByRole("radio", { name: "Timeline" }).click();
      await expect(page.locator("[data-effect]")).toHaveCount(2, { timeout: 3_000 });
    }).toPass();
    await expect(effect("Filter: Low-pass closing, on Low Road at 0:04, 4 bars")).toBeVisible();
  });

  test("on a song Spotify plays it is planned only, and says why", async () => {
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
    await page.getByRole("radio", { name: "Timeline" }).click();
    await addSong(STREAMED);

    // The way to do it without a drag.
    const added = landed(page, "POST", EFFECTS);
    await song(STREAMED).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Add an effect" }).click();
    await page.getByRole("menuitem", { name: "Echo" }).click();
    await added;

    const reason = `Planned only: Spotify plays ${STREAMED}, and its sound cannot be changed`;
    const clip = effect(`Echo: ½ beat, on ${STREAMED} at 0:00, 8 bars`);
    await expect(clip).toHaveAccessibleName(new RegExp(`${reason}$`));
    await expect(clip).toHaveAttribute("title", new RegExp(reason));
    await expect(clipOf(clip)).toHaveAttribute("data-planned", "true");
    await expect(inspector()).toContainText(reason);
    // The song with a file is as it was.
    await expect(clipOf(effect("EQ"))).not.toHaveAttribute("data-planned");

    const removed = landed(page, "DELETE", EFFECT);
    await inspector().getByRole("button", { name: "Remove effect" }).click();
    await removed;
    await expect(clip).toHaveCount(0);
  });

  test("nothing went wrong along the way", () => {
    expect(consoleErrors).toEqual([]);
  });
});
