import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";

import { CUED_TRACKS, SHAPED_TRACKS, swapInAudioLibrary } from "./fixture-library.js";
import { zoomOf, zoomTo } from "./timeline-zoom.js";

/**
 * Zooming in on the Timeline as far as single beats, and working there.
 *
 * One set of three songs: one whose beats Serato has read, one with a file and
 * only a tempo, and one that is streamed. How far a zoom goes, which lines and
 * times there is room for and what is in the window are unit-tested in
 * `apps/web/src/lib`. These steps check what a browser has to: that a point
 * stays under the pointer, that what is dropped lands where it was dropped, and
 * that a set two hundred times as wide as the window is drawn only where it is
 * seen.
 */

const ACCOUNT = {
  name: "Close worker",
  email: `e2e-zoom-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const [MARKED, PLAIN] = CUED_TRACKS;
const [SHAPED] = SHAPED_TRACKS;
const SONGS = [MARKED.title, SHAPED!.title, PLAIN.title] as const;

/** As close as it goes, where a beat of these songs is 36 pixels. */
const CLOSEST = 72;
/** The first beat of the first song. A bar of it is two seconds. */
const FIRST_BEAT = 0.3;
const BEAT = 0.5;

const EFFECTS = /^\/v1\/sets\/[^/]+\/effects$/;
const SET_ITEM = /^\/v1\/sets\/[^/]+\/items\/[^/]+$/;
const PLAYBACK = "/src/state/playback.ts";

const pathOf = (request: Request) => new URL(request.url()).pathname;

/** What the page noted of a wheel: whether the browser was kept from zooming itself. */
interface Noted {
  __wheels: { ctrlKey: boolean; isKept: boolean }[];
}

test.describe.configure({ mode: "serial" });

test.describe("zooming the Timeline in to the beat", () => {
  let context: BrowserContext;
  let page: Page;
  let setId: string;
  let mixId: string;
  let restoreLibrary: () => void = () => undefined;
  const consoleErrors: string[] = [];

  const order = () => page.getByRole("list", { name: "Running order" });
  const itemAt = (position: number) => order().locator("li[data-item]").nth(position - 1);
  const clip = (position: number) =>
    order().getByRole("button", { name: new RegExp(`^Position ${position} of \\d+, `) });
  const body = (position: number) => itemAt(position).locator("[data-clip-body]");
  const cue = (pad: number) => itemAt(1).locator(`[data-cue="${pad}"]`);
  const scroller = () => page.getByTestId("timeline-scroller");
  const ruler = () => page.getByTestId("time-ruler");
  const tick = (seconds: number) => ruler().locator(`[data-tick="${seconds}"]`);
  const controls = () => page.getByRole("group", { name: "Timeline zoom" });
  const closer = () => controls().getByRole("button", { name: /^Zoom in/ });
  const further = () => controls().getByRole("button", { name: /^Zoom out/ });
  const toSelected = () => controls().getByRole("button", { name: /^Zoom to what is selected/ });
  const press = (keys: string) => page.keyboard.press(keys);

  async function call<T>(
    method: "get" | "post" | "patch",
    path: string,
    data?: unknown,
  ): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }
  const landed = (method: string, path: RegExp) =>
    page.waitForResponse(
      (response) =>
        response.request().method() === method &&
        path.test(pathOf(response.request())) &&
        response.ok(),
    );

  const boxOf = async (target: Locator) => (await target.boundingBox())!;
  const centreOf = async (target: Locator) => {
    const box = await boxOf(target);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  /** Puts this moment at the left of the view, at the closest zoom. */
  const scrollTo = (seconds: number) =>
    scroller().evaluate((element, x) => {
      element.scrollLeft = x;
    }, seconds * CLOSEST);
  const scrolledTo = () => scroller().evaluate((element) => element.scrollLeft);
  /** Where a moment of the set is in the window, at this zoom. */
  const xOf = async (seconds: number, pxPerSecond = CLOSEST) =>
    (await boxOf(ruler())).x + seconds * pxPerSecond;
  const transport = () =>
    page.evaluate(async (path) => {
      const { status, positionSeconds, cursorSeconds } = (
        await import(path)
      ).usePlayback.getState();
      return { status, positionSeconds, cursorSeconds } as {
        status: string;
        positionSeconds: number;
        cursorSeconds: number;
      };
    }, PLAYBACK);

  /** Every kind of line on a clip: where its first one is, and how far apart they are. */
  const lines = (position: number) =>
    body(position).evaluate((clipBody) => {
      const element = clipBody.querySelector<HTMLElement>("[data-grid-lines]");
      if (element === null) return [];
      const left = element.getBoundingClientRect().left - clipBody.getBoundingClientRect().left;
      return getComputedStyle(element)
        .backgroundImage.split("repeating-linear-gradient(")
        .slice(1)
        .map((layer) => {
          const stops = [...layer.matchAll(/([\d.]+)px/g)].map(([, px]) => Number(px));
          return { first: left + stops[0]!, apart: stops.at(-1)! - stops[0]!, wide: stops[1]! - stops[0]! };
        });
    });

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");

    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await context.addInitScript(() => {
      const noted = window as unknown as Noted;
      noted.__wheels = [];
      // Last of all, when everything that would keep it from the browser has.
      window.addEventListener("wheel", (event) => {
        noted.__wheels.push({ ctrlKey: event.ctrlKey, isKept: event.defaultPrevented });
      });
    });
    page = await context.newPage();
    page.setDefaultTimeout(10_000);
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
    await expect(page.getByRole("button", { name: /create a graph/i })).toBeVisible();

    restoreLibrary = swapInAudioLibrary(root, [MARKED, SHAPED!, PLAIN]);
    await call("post", "/v1/graphs", { name: "Friday's graph" });
    await call("post", "/v1/imports/serato", {});
    const { items: tracks } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    const ids = SONGS.map((title) => tracks.find((track) => track.title === title)!.id);
    setId = (await call<{ id: string }>("post", "/v1/sets", { name: "Friday" })).id;
    for (const trackId of ids) await call("post", `/v1/sets/${setId}/items`, { trackId });
    const mix = await call<{ id: string }>("post", "/v1/transitions", {
      fromTrackId: ids[0],
      toTrackId: ids[1],
      technique: "blend",
    });
    mixId = mix.id;
    await call("patch", `/v1/transitions/${mixId}`, { bars: 16 });

    await page.reload();
    await page.getByRole("radio", { name: "Timeline" }).click();
    await expect(clip(1)).toBeVisible();
    await expect(cue(1)).toBeVisible();
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  test("+ goes in as far as single beats, and says which press brings them", async () => {
    await expect(further()).toHaveAccessibleName("Zoom out (−). The whole set is showing");
    await expect(further()).toBeDisabled();
    await expect(toSelected()).toHaveAccessibleName(
      "Zoom to what is selected (Z). Select a song, a mix or an effect first, or set a loop",
    );
    await expect(toSelected()).toBeDisabled();
    // Zoomed about what is selected, so that it stays in the window.
    await clip(1).click({ position: { x: 60, y: 8 } });
    // Bars, or some of them, and no beats.
    expect((await lines(1)).every(({ wide, apart }) => wide === 2 || apart > 20)).toBe(true);
    await expect(tick(0.5)).toHaveCount(0);

    let brought: number | null = null;
    for (let presses = 0; presses < 12 && (await closer().isEnabled()); presses += 1) {
      const says = await closer().getAttribute("aria-label");
      const before = (await lines(1)).length;
      await press("+");
      if (says === "Zoom in (+). Beats show from here") {
        await expect.poll(async () => (await lines(1)).length).toBe(before + 1);
        brought = await zoomOf(page);
      }
    }
    // Fourteen pixels or more from one beat to the next, and not the step before.
    expect(brought! * BEAT).toBeGreaterThanOrEqual(14);
    expect((brought! / 1.5) * BEAT).toBeLessThan(14);

    expect(await zoomOf(page)).toBe(CLOSEST);
    await expect(closer()).toBeDisabled();
    await expect(closer()).toHaveAccessibleName("Zoom in (+). This is as close as it goes");
    // A button that is off has no tooltip, so what it is in says it.
    await expect(controls().getByTitle("Zoom in (+). This is as close as it goes").first()).toBeVisible();
  });

  test("beats, bars and phrases are where the song has them", async () => {
    await zoomTo(page, CLOSEST);
    await scrollTo(0);
    // Drawn from the start of the song again once the browser has told of the scroll.
    await expect.poll(async () => (await lines(1))[0]?.first).toBeLessThan(100);
    const [bar, sixteen, beat, ...others] = await lines(1);
    expect(others).toEqual([]);
    expect(bar!.first).toBeCloseTo(FIRST_BEAT * CLOSEST, 1);
    expect(bar!.apart).toBeCloseTo(4 * BEAT * CLOSEST, 1);
    expect(sixteen!.apart).toBeCloseTo(64 * BEAT * CLOSEST, 1);
    expect(sixteen!.wide).toBeCloseTo(2, 2);
    expect(beat!.first).toBeCloseTo(FIRST_BEAT * CLOSEST, 1);
    expect(beat!.apart).toBeCloseTo(BEAT * CLOSEST, 1);
    // From somewhere else: a clip has no tooltip for a pointer that comes out of
    // nowhere after a key was pressed.
    await page.mouse.move(2, 2);
    await clip(1).hover({ position: { x: 300, y: 8 } });
    await expect(page.getByRole("tooltip")).toContainText(
      "A faint line every beat, a line every bar, a wider one every 16",
    );
    await page.mouse.move(0, 0);

    // The last bar is as exactly there as the first.
    await scrollTo(100);
    await expect.poll(async () => (await lines(1))[0]!.first).toBeGreaterThan(5000);
    const late = (await lines(1))[0]!.first / CLOSEST - FIRST_BEAT;
    expect(Math.abs(late / 2 - Math.round(late / 2)) * 2 * CLOSEST).toBeLessThan(0.5);
  });

  test("the ruler has seconds and half seconds, and stays in time", async () => {
    await zoomTo(page, CLOSEST);
    await scrollTo(0);
    await expect(ruler()).toContainText("0:01");
    for (const seconds of [0.5, 1, 7.5]) {
      expect((await boxOf(tick(seconds))).x).toBeCloseTo(await xOf(seconds), 0);
    }
    await scrollTo(60);
    await expect(tick(60.5)).toBeInViewport();
    // Only what is in the window, and a little either side of it.
    await expect(tick(0.5)).toHaveCount(0);
    expect(await ruler().locator("[data-tick]").count()).toBeLessThan(120);
  });

  test("a wide song's shape is drawn as far as it is seen, from its finer one", async () => {
    await zoomTo(page, CLOSEST);
    // Loud for its first minute, and at a fifth of that for its second. The
    // first song and the mix put its start at 88 seconds.
    const shape = () => body(2).locator("svg[data-peaks]");
    await scrollTo(100);
    await expect(shape()).toHaveAttribute("data-peaks", "real");
    await expect(shape()).toHaveAttribute("data-fine", "");
    const box = await boxOf(shape());
    // A hundred and twenty seconds are 8,640 pixels.
    expect(box.width).toBeLessThan(4000);
    expect(box.width).toBeGreaterThan(1300);
    const levels = () =>
      shape().evaluate((svg) =>
        [...svg.querySelector("path")!.getAttribute("d")!.matchAll(/M\S+ ([\d.]+)V([\d.]+)/g)].map(
          ([, top, bottom]) => Number(bottom) - Number(top),
        ),
      );
    expect(Math.min(...(await levels()).slice(4, -4))).toBeGreaterThan(15);
    await scrollTo(175);
    await expect.poll(async () => Math.max(...(await levels()).slice(4, -4))).toBeLessThan(5);
    // Nothing anywhere on the lanes is an image wider than a browser draws.
    const widest = await order().evaluate((list) =>
      Math.max(...[...list.querySelectorAll("canvas, svg[data-peaks]")].map((el) => el.clientWidth)),
    );
    expect(widest).toBeLessThan(16_384);
  });

  test("Ctrl and the wheel zoom about the pointer, and nothing else does", async () => {
    // Where the cue is on a whole pixel, so that what is under the pointer is
    // its time exactly: half a pixel here is four at the closest zoom.
    await zoomTo(page, 10);
    await scroller().evaluate((element) => (element.scrollLeft = 0));
    const wheels = () => page.evaluate(() => (window as unknown as Noted).__wheels.splice(0));
    await wheels();

    // On the tick of a cue: a real thing at a time, wherever it is drawn.
    const at = async () => {
      const box = await boxOf(cue(2));
      return box.x + 4;
    };
    const x = await at();
    const { y } = await centreOf(cue(2));
    await page.mouse.move(x, y);
    await page.keyboard.down("Control");
    for (let notch = 0; notch < 6; notch += 1) {
      await page.mouse.wheel(0, -120);
      await page.waitForTimeout(30);
    }
    await expect.poll(() => zoomOf(page)).toBe(CLOSEST);
    // Five steps on, it has moved by no more than it is rounded to.
    expect(Math.abs((await at()) - x)).toBeLessThanOrEqual(1.5);
    // Back out the same way, it is still there.
    for (let notch = 0; notch < 3; notch += 1) {
      await page.mouse.wheel(0, 120);
      await page.waitForTimeout(30);
    }
    await expect.poll(() => zoomOf(page)).toBeCloseTo(CLOSEST / 1.5 ** 3, 3);
    expect(Math.abs((await at()) - x)).toBeLessThanOrEqual(1.5);
    await page.keyboard.up("Control");
    // The songs out of sight are where they belong too, once it is over: the
    // last comes in at 3:28.
    const last = async () => (await boxOf(body(3))).x - (await xOf(208, CLOSEST / 1.5 ** 3));
    await expect.poll(async () => Math.abs(await last())).toBeLessThanOrEqual(1);

    // Over the buttons too the page itself is not zoomed.
    const button = await centreOf(closer());
    await page.mouse.move(button.x, button.y);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, 120);
    await page.keyboard.up("Control");
    await expect.poll(async () => (await zoomOf(page)) ?? 0).toBeLessThan(CLOSEST / 1.5 ** 3);
    const heard = await wheels();
    expect(heard).toHaveLength(10);
    expect(heard.every(({ isKept }) => isKept)).toBe(true);

    // Without the key it scrolls, as it always did.
    const zoom = await zoomOf(page);
    await page.mouse.move(x, y);
    const from = await scrolledTo();
    await page.mouse.wheel(200, 0);
    await expect.poll(scrolledTo).toBe(from + 200);
    expect(await zoomOf(page)).toBe(zoom);
  });

  test("a pinch on a trackpad goes with the fingers", async () => {
    await zoomTo(page, 10);
    await scroller().evaluate((element) => (element.scrollLeft = 0));
    const x = (await boxOf(cue(2))).x + 4;
    const { y } = await centreOf(cue(2));
    await page.mouse.move(x, y);
    // As Chrome reports one: a wheel with Ctrl that nobody is holding.
    const pinch = (deltaY: number) =>
      scroller().evaluate(
        (element, wheel) => {
          element.dispatchEvent(
            new WheelEvent("wheel", { ...wheel, ctrlKey: true, bubbles: true, cancelable: true }),
          );
        },
        { deltaY, clientX: x, clientY: y },
      );
    for (let step = 0; step < 10; step += 1) await pinch(-Math.LN2 * 10);
    // Fingers twice as far apart, twice as close.
    await expect.poll(() => zoomOf(page)).toBeCloseTo(20, 1);
    expect(Math.abs((await boxOf(cue(2))).x + 4 - x)).toBeLessThanOrEqual(1.5);
  });

  test("Z fills the window with what is selected, and 0 brings the set back", async () => {
    await press("0");

    const view = await boxOf(scroller());
    const isFilledBy = async (target: Locator, share: number) => {
      const box = await boxOf(target);
      expect(box.x).toBeGreaterThan(view.x);
      expect(box.x + box.width).toBeLessThan(view.x + view.width);
      expect(box.width / view.width).toBeGreaterThan(share);
    };

    await clip(3).click({ position: { x: 60, y: 8 } });
    await expect(toSelected()).toHaveAccessibleName("Zoom to what is selected (Z)");
    await press("z");
    await expect(() => isFilledBy(body(3), 0.75)).toPass({ timeout: 5_000 });

    const mix = order().locator(`[data-transition="${mixId}"]`);
    await mix.locator("[data-mix-body]").click();
    await toSelected().click();
    await expect(() => isFilledBy(mix, 0.75)).toPass({ timeout: 5_000 });

    await press("0");
    await expect.poll(() => zoomOf(page)).toBeNull();
    const isWhole = () =>
      scroller().evaluate((element) => element.scrollWidth <= element.clientWidth);
    expect(await isWhole()).toBe(true);
    await expect(further()).toBeDisabled();
  });

  test("an effect dropped at the closest zoom lands on the beat it was dropped on", async () => {
    await zoomTo(page, CLOSEST);
    await scrollTo(30);
    const chip = page
      .getByRole("toolbar", { name: "Effects" })
      .getByRole("button", { name: "Filter", exact: true });
    const from = await centreOf(chip);
    // The third beat of bar 17, and eight pixels late.
    const seconds = FIRST_BEAT + 66 * BEAT;
    const x = (await xOf(seconds)) + 8;
    const { y } = await centreOf(body(1));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 20, from.y + 5, { steps: 3 });
    await page.mouse.move(x, y, { steps: 8 });
    await page.mouse.move(x + 1, y);
    await expect(page.getByTestId("effect-readout")).toContainText("0:33.3 · bar 17 beat 3");
    const added = landed("POST", EFFECTS);
    await page.mouse.up();
    await added;

    const answer = await call<
      { startSeconds: number }[] | { items: { startSeconds: number }[] }
    >("get", `/v1/sets/${setId}/effects`);
    const [effect] = "items" in answer ? answer.items : answer;
    expect(effect!.startSeconds).toBeCloseTo(seconds, 3);
    const drawn = order().locator("[data-effect]").first();
    expect((await boxOf(drawn)).x).toBeCloseTo(await xOf(seconds), 0);

    // To the next beat along and not the one after: thirty pixels are less
    // than one, and nearer to it than to where it was.
    const saved = landed("PATCH", /\/effects\/[^/]+$/);
    const held = await boxOf(drawn);
    await page.mouse.move(held.x + 200, held.y + held.height / 2);
    await page.mouse.down();
    await page.mouse.move(held.x + 230, held.y + held.height / 2, { steps: 6 });
    await page.mouse.up();
    await saved;
    await expect
      .poll(async () => (await boxOf(drawn)).x)
      .toBeCloseTo(await xOf(seconds + BEAT), 0);
  });

  test("a clip's edge follows the pointer to the beat, and to the edge of the window and on", async () => {
    await zoomTo(page, CLOSEST);
    await scrollTo(0);
    const edge = itemAt(1).locator('[data-trim-edge="in"]');
    const from = await centreOf(edge);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 1.85 * CLOSEST, from.y, { steps: 8 });
    await expect(page.getByTestId("trim-readout")).toContainText("0:01.8");
    // Against the right edge of the window, which then moves along under it.
    const view = await boxOf(scroller());
    await page.mouse.move(view.x + view.width - 4, from.y, { steps: 10 });
    await expect
      .poll(async () => (await page.getByTestId("trim-readout").textContent()) ?? "")
      .toMatch(/0:2\d/);
    const saved = landed("PATCH", SET_ITEM);
    await page.mouse.up();
    await saved;
    const { items } = await call<{ items: { inSeconds: number }[] }>("get", `/v1/sets/${setId}`);
    // On a beat of the song, whichever it was let go on.
    const beats = (items[0]!.inSeconds - FIRST_BEAT) / BEAT;
    expect(beats).toBeGreaterThan(38);
    expect(beats).toBeCloseTo(Math.round(beats), 2);
    const undone = landed("PATCH", SET_ITEM);
    await press("ControlOrMeta+z");
    await undone;
  });

  test("a mix's name, a song's title and the loop stay in sight on what is wider than the window", async () => {
    await zoomTo(page, CLOSEST);
    // The mix is from 1:28 to 2:00, which is two thousand pixels.
    const label = order().locator(`[data-transition="${mixId}"] [data-mix-label]`);
    for (const seconds of [84, 95, 112, 117]) {
      await scrollTo(seconds);
      await expect(label).toBeInViewport({ ratio: 1 });
    }
    await expect(itemAt(2).getByText(SHAPED!.title, { exact: true }).first()).toBeInViewport();

    // Shift and a drag along the ruler, on to beats of the song.
    await scrollTo(20);
    const y = (await boxOf(ruler())).y + 6;
    await page.keyboard.down("Shift");
    await page.mouse.move((await xOf(22.3)) + 6, y);
    await page.mouse.down();
    await page.mouse.move((await xOf(30.3)) - 9, y, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up("Shift");
    const loop = await page.evaluate(async (path) => {
      const { loop: now } = (await import(path)).usePlayback.getState();
      return [now.startSeconds, now.endSeconds] as [number, number];
    }, PLAYBACK);
    expect(loop[0]).toBeCloseTo(22.3, 2);
    expect(loop[1]).toBeCloseTo(30.3, 2);
    const band = await boxOf(page.getByTestId("loop-band"));
    expect(band.x).toBeCloseTo(await xOf(22.3), 0);
    expect(band.width).toBeCloseTo(8 * CLOSEST, 0);

    // Z is for what is selected, and again for the loop.
    await clip(1).click({ position: { x: 60, y: 8 } });
    await press("0");
    await press("z");
    await expect.poll(async () => (await boxOf(body(1))).width).toBeLessThan(700);
    await expect.poll(async () => (await boxOf(body(1))).width).toBeGreaterThan(500);
    await press("z");
    await expect
      .poll(async () => (await boxOf(page.getByTestId("loop-band"))).width)
      .toBeGreaterThan(500);
    await expect(page.getByTestId("loop-band")).toBeInViewport({ ratio: 1 });
    await page.evaluate(
      async (path) => (await import(path)).usePlayback.getState().clearLoop(),
      PLAYBACK,
    );
  });

  test("a mix that is chosen elsewhere is brought into the window, at a size to work on", async () => {
    await zoomTo(page, CLOSEST);
    await scrollTo(230);
    const mix = order().locator(`[data-transition="${mixId}"]`);
    await expect(mix).not.toBeInViewport();
    await page.evaluate(
      async ([path, id]) => (await import(path)).useWorkspace.getState().selectTransition(id),
      ["/src/state/workspace.ts", mixId] as const,
    );
    await expect(mix).toBeInViewport({ ratio: 1 });
    const { width } = await boxOf(mix);
    expect(width).toBeGreaterThan(220);
    expect(width).toBeLessThan((await boxOf(scroller())).width * 0.7);
  });

  test("the cursor goes to the beat, and the view goes with the playhead", async () => {
    await zoomTo(page, CLOSEST);
    await scrollTo(0);
    const y = (await boxOf(ruler())).y + 6;
    await page.mouse.click((await xOf(4.8)) + 9, y);
    await expect.poll(async () => (await transport()).cursorSeconds).toBeCloseTo(4.8, 3);
    await expect(page.getByTestId("timeline-cursor")).toHaveText("0:04.8");

    // A second and a half short of the right edge of the window.
    const view = await boxOf(scroller());
    const edge = (view.x + view.width - (await xOf(0))) / CLOSEST;
    await page.mouse.click(await xOf(edge - 1.5), y);
    await press("Space");
    await expect.poll(scrolledTo, { timeout: 10_000 }).toBeGreaterThan(500);
    await expect(page.getByTestId("timeline-playhead")).toBeInViewport();
    await press("Space");
    await expect.poll(async () => (await transport()).status).toBe("paused");
    // To the tenth, now that a tenth is seven pixels.
    const { positionSeconds } = await transport();
    const tenths = Math.round(positionSeconds * 10);
    const rest = tenths % 10 === 0 ? "" : `.${tenths % 10}`;
    await expect(page.getByTestId("timeline-playhead")).toHaveText(
      `0:${String(Math.floor(tenths / 10)).padStart(2, "0")}${rest}`,
    );
    await page
      .getByRole("region", { name: "Playback" })
      .getByRole("button", { name: "Stop playback" })
      .click();
  });

  test("nothing went wrong on the page", () => {
    expect(consoleErrors).toEqual([]);
  });
});
