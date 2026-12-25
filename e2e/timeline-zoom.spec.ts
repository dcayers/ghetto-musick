import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";

import {
  CUED_TRACKS,
  HAND_PLAYED_BARS,
  HAND_PLAYED_TRACK,
  SHAPED_TRACKS,
  swapInAudioLibrary,
} from "./fixture-library.js";
import { zoomOf, zoomTo } from "./timeline-zoom.js";

/**
 * Zooming in on the Timeline as far as single beats, and working there.
 *
 * One set of five songs: one whose beats Serato has read, two with a file and
 * only a tempo, one with a tempo marker at every bar, and one that is streamed.
 * How far a zoom goes, which lines and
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

const [MARKED, PLAIN, STREAMED] = CUED_TRACKS;
const [SHAPED] = SHAPED_TRACKS;
const SONGS = [MARKED, SHAPED!, PLAIN, HAND_PLAYED_TRACK, STREAMED] as const;
/** When each of them comes in. The first two are mixed, for the 32 seconds from 1:28. */
const STARTS = [0, 88, 208, 268, 328] as const;

/** As close as it goes, where a beat of these songs is 36 pixels. */
const CLOSEST = 72;
/** The first beat of the first song. A bar of it is two seconds. */
const FIRST_BEAT = 0.3;
const BEAT = 0.5;

const EFFECT = /^\/v1\/sets\/[^/]+\/effects\/[^/]+$/;
const EFFECTS = /^\/v1\/sets\/[^/]+\/effects$/;
const TRANSITION = /^\/v1\/transitions\/[^/]+$/;
const SET_ITEM = /^\/v1\/sets\/[^/]+\/items\/[^/]+$/;
const PLAYBACK = "/src/state/playback.ts";
/** The lanes' names, over the left of the window. */
const GUTTER = 52;
/** How near a side of the window something in hand has the lanes move along under it. */
const EDGE = 40;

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
  const guide = () => page.getByTestId("snap-guide");
  /**
   * A place to hold something at and let go of it. Near a side of the window the
   * lanes go on moving for as long as it is held there, and where it lands is
   * then a matter of how fast the machine is.
   */
  const clearOfEdges = async (x: number) => {
    const view = await boxOf(scroller());
    expect(x, "clear of the left of the window").toBeGreaterThan(view.x + GUTTER + EDGE);
    expect(x, "clear of the right of the window").toBeLessThan(view.x + view.width - EDGE);
    return x;
  };
  /** Takes hold here, carries it this many pixels along, and leaves it held. */
  const carry = async (from: { x: number; y: number }, px: number) => {
    await clearOfEdges(from.x + px);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + px, from.y, { steps: 8 });
  };
  /** Presses the ruler there. Between the beats, with Alt. */
  const putCursor = async (seconds: number, isFree = false) => {
    if (isFree) await page.keyboard.down("Alt");
    await page.mouse.click(await xOf(seconds), (await boxOf(ruler())).y + 6);
    if (isFree) await page.keyboard.up("Alt");
    await expect
      .poll(async () => Math.abs((await transport()).cursorSeconds - seconds))
      .toBeLessThan(isFree ? 1 / CLOSEST : 0.001);
  };
  const items = async () =>
    (
      await call<{ items: { inSeconds: number | null; outSeconds: number | null }[] }>(
        "get",
        `/v1/sets/${setId}`,
      )
    ).items;
  const undoOf = async (path: RegExp) => {
    const undone = landed("PATCH", path);
    await press("ControlOrMeta+z");
    await undone;
  };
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

    restoreLibrary = swapInAudioLibrary(root, SONGS);
    await call("post", "/v1/graphs", { name: "Friday's graph" });
    await call("post", "/v1/imports/serato", {});
    const { items: tracks } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    const ids = SONGS.map(({ title }) => tracks.find((track) => track.title === title)!.id);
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
    await expect.poll(async () => (await lines(1)).length).toBe(2);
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
    await page.mouse.move(await clearOfEdges(x), y, { steps: 8 });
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
    await page.mouse.move(await clearOfEdges(held.x + 230), held.y + held.height / 2, { steps: 6 });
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
    await scrollTo(21.5);
    const y = (await boxOf(ruler())).y + 6;
    await page.keyboard.down("Shift");
    await page.mouse.move(await clearOfEdges((await xOf(22.3)) + 6), y);
    await page.mouse.down();
    await page.mouse.move(await clearOfEdges((await xOf(30.3)) - 9), y, { steps: 6 });
    await expect(page.getByTestId("loop-readout")).toHaveText("0:22.3 to 0:30.3, 4 bars");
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

  /* ------------------------------------------------ editing, this close up -- */

  test("a mix's edge goes to a bar, and comes near the cursor", async () => {
    await zoomTo(page, CLOSEST);
    await scrollTo(82);
    await putCursor(84.3);
    const mix = order().locator(`[data-transition="${mixId}"]`);
    const length = page.getByTestId("mix-length");
    const start = await centreOf(mix.locator('[data-mix-edge="start"]'));
    // Two bars longer, and nine pixels short of it.
    await carry(start, -4 * CLOSEST + 9);
    await expect(length).toHaveText("18 bars ≈ 0:36");
    expect(Math.abs((await boxOf(mix)).x - (await xOf(84)))).toBeLessThanOrEqual(1);
    await page.mouse.move(start.x + (84.3 - 88) * CLOSEST + 3, start.y);
    await expect(length).toHaveText("18 bars ≈ 0:36 · nearest bar to the cursor");
    const saved = landed("PATCH", TRANSITION);
    await page.mouse.up();
    expect((await saved).request().postDataJSON()).toEqual({ bars: 18 });
    expect(Math.abs((await boxOf(body(2))).x - (await xOf(84)))).toBeLessThanOrEqual(1);
    await undoOf(TRANSITION);

    // The other end of it, which stays under the pointer while it is held.
    await scrollTo(113);
    const end = await centreOf(mix.locator('[data-mix-edge="end"]'));
    await carry(end, -4 * CLOSEST - 9);
    await expect(length).toHaveText("14 bars ≈ 0:28");
    const box = await boxOf(mix);
    expect(Math.abs(box.x + box.width - (end.x - 4 * CLOSEST))).toBeLessThan(BEAT * CLOSEST);
    await press("Escape");
    await page.mouse.up();
    await expect(length).toHaveCount(0);
    await expect.poll(async () => Math.abs((await boxOf(mix)).x - (await xOf(88)))).toBeLessThanOrEqual(1);
  });

  test("an effect is stretched to a beat, a cue, the cursor and a mix, and Alt lets go", async () => {
    await zoomTo(page, CLOSEST);
    await scrollTo(47);
    // The one that was dropped there: sixteen seconds from 33.8.
    const effect = order().locator("[data-effect]").first();
    const edge = effect.locator('[data-effect-edge="end"]');
    const endsAt = async () => {
      const { x, width } = await boxOf(effect);
      return (x + width - (await xOf(0))) / CLOSEST;
    };
    const readout = page.getByTestId("effect-readout");
    const from = await endsAt();
    expect(from).toBeCloseTo(49.8, 1);
    await carry(await centreOf(edge), 6 * CLOSEST + 9);
    await expect(readout).toContainText("11 bars long");
    await expect.poll(endsAt).toBeCloseTo(55.8, 1);
    await press("Escape");
    await page.mouse.up();
    await expect.poll(endsAt).toBeCloseTo(49.8, 1);
    let saved = landed("PATCH", EFFECT);
    await carry(await centreOf(edge), 6 * CLOSEST + 9);
    await page.mouse.up();
    await saved;
    await expect.poll(endsAt).toBeCloseTo(55.8, 1);

    // The cue on pad 4 and the cursor are both between two beats. A beat is
    // eighteen pixels from the cue, and it is held from six.
    await scrollTo(54);
    await putCursor(58.05, true);
    const held = await centreOf(edge);
    const carryTo = (seconds: number, px = 0) =>
      page.mouse.move(held.x + (seconds - 55.8) * CLOSEST + px, held.y, { steps: 6 });
    await carry(held, 40);
    await carryTo(58.05, 4);
    await expect(readout).toContainText("at the cursor");
    await expect(guide()).toHaveAttribute("data-snap", "at the cursor");
    expect(Math.abs((await boxOf(guide())).x - (await xOf(58.05)))).toBeLessThanOrEqual(1.5);
    await carryTo(61.05, 12);
    await expect(guide()).toHaveCount(0);
    await expect.poll(endsAt).toBeCloseTo(61.3, 1);
    await page.keyboard.down("Alt");
    await carryTo(61.05, 4);
    await expect(readout).not.toContainText("at cue 4");
    await page.keyboard.up("Alt");
    await carryTo(61.05, 5);
    await expect(readout).toContainText("at cue 4");
    saved = landed("PATCH", EFFECT);
    await page.mouse.up();
    const { durationSeconds } = (await (await saved).json()) as { durationSeconds: number };
    expect(33.8 + durationSeconds).toBeCloseTo(61.05, 3);
    await undoOf(EFFECT);
    await undoOf(EFFECT);

    // The mix starts three tenths before a beat of the song that goes out.
    await scrollTo(82);
    await putCursor(84.3);
    await page.mouse.click(await xOf(85), (await centreOf(body(1))).y);
    const added = landed("POST", EFFECTS);
    await page
      .getByRole("toolbar", { name: "Effects" })
      .getByRole("button", { name: "Echo", exact: true })
      .click();
    await added;
    const echo = order().locator('[data-kind="echo"] [data-effect-edge="start"]');
    await carry(await centreOf(echo), (88 - 84.3) * CLOSEST + 4);
    await expect(readout).toContainText("start of the mix");
    await expect(guide()).toHaveAttribute("data-snap", "start of the mix");
    await press("Escape");
    await page.mouse.up();
    const gone = landed("DELETE", EFFECT);
    await press("ControlOrMeta+z");
    await gone;
    await expect(order().locator("[data-effect]")).toHaveCount(1);
  });

  test("the cursor is caught by a cue that is off the beat, and only near it", async () => {
    await zoomTo(page, CLOSEST);
    await scrollTo(57);
    const y = (await boxOf(ruler())).y + 6;
    const cursor = page.getByTestId("timeline-cursor");
    await page.mouse.move(await xOf(59.3), y);
    await page.mouse.down();
    await page.mouse.move((await xOf(61.05)) - 5, y, { steps: 6 });
    await expect(cursor).toContainText("at cue 4");
    expect(Math.abs((await boxOf(guide())).x - (await xOf(61.05)))).toBeLessThanOrEqual(1.5);
    await page.mouse.move((await xOf(61.05)) + 12, y, { steps: 3 });
    await expect(cursor).toHaveText("1:01.3");
    await page.mouse.move((await xOf(61.05)) + 5, y, { steps: 3 });
    await expect(cursor).toContainText("at cue 4");
    await page.mouse.up();
    await expect.poll(async () => (await transport()).cursorSeconds).toBeCloseTo(61.05, 3);
  });

  test("a box round effects stays on its moments through a scroll and a zoom", async () => {
    await zoomTo(page, CLOSEST);
    await scrollTo(44);
    const box = page.getByTestId("selection-box");
    const lane = await centreOf(page.locator('[data-lane="effects-a"]'));
    const selected = order().locator('[data-effect-body][aria-current="true"]');
    const isFrom = async (seconds: number, to: number, zoom: number) => {
      const { x, width } = await boxOf(box);
      expect(Math.abs(x + width - (await xOf(seconds, zoom)))).toBeLessThanOrEqual(2);
      expect(Math.abs(x - to)).toBeLessThanOrEqual(2);
    };
    // From past the end of the effect that ends at 49.8.
    const to = await xOf(49);
    await page.mouse.move(await xOf(52), lane.y);
    await page.mouse.down();
    await page.mouse.move(to, lane.y + 10, { steps: 6 });
    await expect(selected).toHaveCount(1);
    await isFrom(52, to, CLOSEST);

    // The pointer is where it was, and the moment it started from is not.
    await press("-");
    await expect.poll(() => zoomOf(page)).toBeCloseTo(CLOSEST / 1.5);
    await expect(() => isFrom(52, to, CLOSEST / 1.5)).toPass({ timeout: 3_000 });
    await press("+");
    await expect.poll(() => zoomOf(page)).toBe(CLOSEST);
    await expect(() => isFrom(52, to, CLOSEST)).toPass({ timeout: 3_000 });

    // Against the edge of the window, which moves along under it.
    const before = await scrolledTo();
    const edge = (await boxOf(scroller())).x + 70;
    await page.mouse.move(edge, lane.y + 10, { steps: 4 });
    await expect.poll(scrolledTo).toBeLessThan(before - 3 * CLOSEST);
    await page.mouse.move(edge + 200, lane.y + 10);
    await expect(() => isFrom(52, edge + 200, CLOSEST)).toPass({ timeout: 3_000 });
    await page.mouse.up();
    await expect(box).toHaveCount(0);
    await expect(selected).toHaveCount(1);
  });

  test("a loop's handles go to the beat", async () => {
    await zoomTo(page, CLOSEST);
    await scrollTo(20);
    const y = (await boxOf(ruler())).y + 6;
    await page.keyboard.down("Shift");
    await page.mouse.move(await clearOfEdges(await xOf(23.3)), y);
    await page.mouse.down();
    await page.mouse.move(await clearOfEdges(await xOf(26.3)), y, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up("Shift");
    const loop = () =>
      page.evaluate(async (path) => {
        const { loop: now } = (await import(path)).usePlayback.getState();
        return [now.startSeconds, now.endSeconds].map((seconds) => Math.round(seconds * 1000));
      }, PLAYBACK);
    expect(await loop()).toEqual([23_300, 26_300]);
    for (const [side, by, now] of [
      ["end", 1.5, [23_300, 27_800]],
      ["start", -1, [22_300, 27_800]],
    ] as const) {
      const handle = page.getByRole("slider", { name: `Loop ${side}` });
      await carry(await centreOf(handle), by * CLOSEST + 9);
      await page.mouse.up();
      expect(await loop()).toEqual(now);
      expect((await boxOf(page.getByTestId("loop-band"))).width).toBeCloseTo(
        ((now[1] - now[0]) / 1000) * CLOSEST,
        0,
      );
    }
    await page.evaluate(
      async (path) => (await import(path)).usePlayback.getState().clearLoop(),
      PLAYBACK,
    );
  });

  test("a song's end goes to a beat, and the next one comes in there", async () => {
    await zoomTo(page, CLOSEST);
    await scrollTo(262);
    await carry(await centreOf(itemAt(3).locator('[data-trim-edge="out"]')), -3 * CLOSEST + 9);
    await expect(page.getByTestId("trim-readout")).toHaveText("out 0:57 · plays 0:57");
    const meet = async () => {
      const [out, next] = [await boxOf(body(3)), await boxOf(body(4))];
      const at = await xOf(265);
      return Math.max(Math.abs(out.x + out.width - at), Math.abs(next.x - at));
    };
    expect(await meet()).toBeLessThanOrEqual(1);
    const saved = landed("PATCH", SET_ITEM);
    await page.mouse.up();
    await saved;
    expect((await items())[2]).toMatchObject({ outSeconds: 57 });
    expect(await meet()).toBeLessThanOrEqual(1);
    await undoOf(SET_ITEM);
  });

  test("an edit keeps the cursor on its music, and the view on the edit", async () => {
    await zoomTo(page, CLOSEST);
    await scrollTo(212);
    await putCursor(215.5);
    await scrollTo(0);
    await carry(await centreOf(itemAt(1).locator('[data-trim-edge="in"]')), 2.3 * CLOSEST + 7);
    await expect(page.getByTestId("trim-readout")).toContainText("in 0:02.3");
    const saved = landed("PATCH", SET_ITEM);
    await page.mouse.up();
    await saved;
    // Everything after it is that much sooner, and so is the cursor.
    await expect.poll(async () => (await transport()).cursorSeconds).toBeCloseTo(213.2, 3);
    expect(await scrolledTo()).toBeLessThan(50);
    await undoOf(SET_ITEM);
  });

  test("S cuts a song at the cursor, to the pixel, and J makes it whole", async () => {
    await zoomTo(page, CLOSEST);
    await scrollTo(8);
    await putCursor(12.3);
    await press("s");
    await expect(page.getByText(`${MARKED.title} is split at 0:12.3.`).first()).toBeVisible();
    await expect.poll(async () => (await items()).length).toBe(6);
    expect((await items()).slice(0, 2)).toMatchObject([{ outSeconds: 12.3 }, { inSeconds: 12.3 }]);
    const [first, second] = [await boxOf(body(1)), await boxOf(body(2))];
    const at = await xOf(12.3);
    expect(Math.abs(first.x + first.width - at)).toBeLessThanOrEqual(1);
    expect(Math.abs(second.x - at)).toBeLessThanOrEqual(1);

    // Both halves and what was laid over them are saved before it is undone.
    await expect(page.getByRole("banner").getByText("Saved", { exact: true })).toBeVisible();
    await press("j");
    await expect.poll(async () => (await items()).length).toBe(5);
    await expect(page.getByText(`${MARKED.title} is one clip again`).first()).toBeVisible();
    expect((await boxOf(body(1))).width).toBeCloseTo(MARKED.seconds * CLOSEST, 0);
  });

  test("there is a line at every tempo marker, and it is where an edge lands", async () => {
    await zoomTo(page, CLOSEST);
    await scrollTo(STARTS[3]);
    await expect.poll(async () => (await lines(4)).length).toBeGreaterThan(3);
    const start = await xOf(STARTS[3]);
    const { y } = await boxOf(body(4).locator("[data-grid-lines]"));
    // As it is on screen: how light each column of pixels is, above a waveform
    // that is flat because the file is silent.
    const bars = HAND_PLAYED_BARS.slice(0, 4);
    const from = Math.floor(start);
    const shot = await page.screenshot({
      clip: { x: from, y: Math.round(y) + 4, width: 520, height: 1 },
    });
    const light = await page.evaluate(async (png) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = 1;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, image.width, 1);
      return Array.from(
        { length: image.width },
        (_, x) => data[x * 4]! + data[x * 4 + 1]! + data[x * 4 + 2]!,
      );
    }, shot.toString("base64"));
    const ground = light.toSorted((a, b) => a - b)[Math.floor(light.length / 2)]!;
    /** The light of a line that starts here, which can be over two columns. */
    const lineAt = (seconds: number) => {
      const x = Math.floor(start + seconds * CLOSEST) - from;
      return light[x]! + light[x + 1]! - 2 * ground;
    };
    const beats = bars.map((bar) => lineAt(bar + 60 / 124));
    expect(Math.min(...beats)).toBeGreaterThan(0);
    for (const bar of bars) {
      expect(lineAt(bar), `the line at ${bar}`).toBeGreaterThan(1.5 * Math.max(...beats));
    }

    // An edge comes to the third of them, and is where that line was.
    const third = bars[2]!;
    await carry(await centreOf(itemAt(4).locator('[data-trim-edge="in"]')), third * CLOSEST + 5);
    await expect(page.getByTestId("trim-readout")).toContainText("in 0:04.2");
    const saved = landed("PATCH", SET_ITEM);
    await page.mouse.up();
    await saved;
    expect((await items())[3]!.inSeconds).toBeCloseTo(third, 2);
    await undoOf(SET_ITEM);
  });

  test("a wide song that has no shape has a plain band, and nothing that looks like music", async () => {
    await zoomTo(page, CLOSEST);
    await scrollTo(STARTS[4] + 5);
    const shape = body(5).locator("svg[data-peaks]");
    await expect(shape).toHaveAttribute("data-peaks", "placeholder");
    await expect(shape.locator("*")).toHaveCount(1);
    const band = await boxOf(shape.locator("rect"));
    const view = await boxOf(scroller());
    expect(band.x).toBeLessThan(view.x + 60);
    expect(band.x + band.width).toBeGreaterThan(view.x + view.width);
    expect(band.height).toBeLessThan((await boxOf(shape)).height / 2);
  });

  test("while another song plays, Z goes to what is selected and stays there", async () => {
    const follow = page.getByRole("button", { name: "Follow the playhead" });
    const isOn = (state: boolean) =>
      expect(follow).toHaveAttribute("aria-pressed", String(state));
    await zoomTo(page, CLOSEST);
    await scrollTo(226);
    await putCursor(230);
    await press("0");
    await clip(1).click({ position: { x: 20, y: 8 } });
    await press("Space");
    await expect.poll(async () => (await transport()).status).toBe("playing");
    await isOn(true);

    // The set is at its start before and after, so nothing has been scrolled.
    await press("z");
    await expect.poll(async () => (await boxOf(body(1))).width).toBeGreaterThan(500);
    await isOn(false);
    await page.waitForTimeout(600);
    expect(await scrolledTo()).toBe(0);
    await expect(body(1)).toBeInViewport({ ratio: 0.99 });

    // The same from wherever the playhead is, at the same zoom, time after time.
    for (let time = 0; time < 5; time += 1) {
      await follow.click();
      await isOn(true);
      await expect(page.getByTestId("timeline-playhead")).toBeInViewport();
      expect(await scrolledTo()).toBeGreaterThan(300);
      await press("z");
      await page.waitForTimeout(250);
      expect(await scrolledTo()).toBe(0);
      await isOn(false);
    }

    // The whole set has the playhead in it, so 0 takes nothing away from it.
    await follow.click();
    await press("0");
    await page.waitForTimeout(250);
    await isOn(true);
    await page
      .getByRole("region", { name: "Playback" })
      .getByRole("button", { name: "Stop playback" })
      .click();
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

  /**
   * Where the playhead is drawn at every frame of this many milliseconds, in
   * seconds of the set, beside where the transport last said it was. From the
   * first word of it on: how old what it said before that is cannot be told.
   *
   * How many frames there are, and how soon after such a word, is up to the
   * machine. A busy one can draw each of them right after one. So it can go on,
   * for ten seconds more, until this many were drawn further along than told.
   */
  const watchPlayhead = (forMs: number, untilAhead = 0) =>
    page.evaluate(
      async ([path, ms, pxPerSecond, wanted]) => {
        const { usePlayback } = await import(path);
        const leftOf = (id: string): number | undefined =>
          document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect().left;
        const heard: { seconds: number; atMs: number }[] = [];
        const hear = ({ positionSeconds }: { positionSeconds: number }) =>
          heard.push({ seconds: positionSeconds, atMs: performance.now() });
        if (usePlayback.getState().status !== "playing") hear(usePlayback.getState());
        const stop = usePlayback.subscribe(hear);
        const frames: { seconds: number; told: number; sinceMs: number; words: number }[] = [];
        const until = performance.now() + ms;
        let isAhead = 0;
        const isDone = () =>
          performance.now() > (isAhead < wanted ? until + 10_000 : until);
        while (!isDone()) {
          await new Promise(requestAnimationFrame);
          const last = heard.at(-1);
          const line = leftOf("timeline-playhead");
          if (last === undefined || line === undefined) continue;
          const seconds = (line - leftOf("time-ruler")!) / pxPerSecond;
          if (seconds > last.seconds + 1 / pxPerSecond) isAhead += 1;
          frames.push({
            seconds,
            told: last.seconds,
            sinceMs: performance.now() - last.atMs,
            words: heard.length,
          });
        }
        stop();
        return frames;
      },
      [PLAYBACK, forMs, CLOSEST, untilAhead] as const,
    );
  /** Those on which it was drawn further along than it had been told. */
  const ahead = (frames: Awaited<ReturnType<typeof watchPlayhead>>) =>
    frames.filter(({ seconds, told }) => seconds > told + 1 / CLOSEST);

  test("the playhead moves between the ticks of the transport, and stops where it is paused", async () => {
    await zoomTo(page, CLOSEST);
    await scrollTo(0);
    await putCursor(1.3);
    await press("Space");
    await expect.poll(async () => (await transport()).positionSeconds).toBeGreaterThan(1.4);
    const frames = await watchPlayhead(1500, 5);
    const pixel = 1 / CLOSEST;
    for (const { seconds, told, sinceMs } of frames) {
      // Where the clock is, or on its way there for as long as it has said nothing.
      expect(seconds).toBeGreaterThan(told - pixel);
      expect(seconds).toBeLessThan(told + Math.min(sinceMs / 1000, 0.1) + pixel);
    }
    expect(ahead(frames).length).toBeGreaterThanOrEqual(5);

    await press("Space");
    await expect.poll(async () => (await transport()).status).toBe("paused");
    const { positionSeconds } = await transport();
    const still = await watchPlayhead(200);
    expect(still.length).toBeGreaterThan(0);
    for (const { seconds } of still) {
      expect(Math.abs(seconds - positionSeconds)).toBeLessThan(pixel);
    }
    await page
      .getByRole("region", { name: "Playback" })
      .getByRole("button", { name: "Stop playback" })
      .click();
  });

  test("it waits where the transport waits, and only steps for who wants less motion", async () => {
    // What the transport says of a song that has to wait for Spotify, said here
    // by hand: the clock goes for a while, and then it is where it was.
    const WAITS_AT = 4.75;
    const tickByHand = () =>
      page.evaluate(
        async ([path, waitsAt]) => {
          const { usePlayback } = await import(path);
          const from = performance.now();
          const since = () => (performance.now() - from) / 1000;
          while (since() < 1.6) {
            const positionSeconds = Math.min(4 + since(), waitsAt);
            usePlayback.setState({ status: "playing", positionSeconds, cursorSeconds: positionSeconds });
            // Longer than between two ticks, so that there is a frame in between.
            await new Promise((resolve) => setTimeout(resolve, 80));
          }
        },
        [PLAYBACK, WAITS_AT] as const,
      );
    const stop = () =>
      page.evaluate(async (path) => {
        const { usePlayback } = await import(path);
        usePlayback.setState({ status: "stopped", positionSeconds: 0, cursorSeconds: 0 });
      }, PLAYBACK);

    for (const reducedMotion of ["no-preference", "reduce"] as const) {
      await page.emulateMedia({ reducedMotion });
      const [frames] = await Promise.all([watchPlayhead(1500), tickByHand()]);
      await stop();
      if (reducedMotion === "reduce") expect(ahead(frames)).toEqual([]);
      else expect(ahead(frames).length).toBeGreaterThan(0);
      // Told once that the clock is there, it can be on its way still. Told twice,
      // it is not.
      const first = frames.find(({ told }) => told === WAITS_AT)!;
      const waiting = frames.filter(({ words }) => words > first.words);
      expect(waiting.length).toBeGreaterThan(0);
      for (const { seconds } of waiting) {
        expect(Math.abs(seconds - WAITS_AT)).toBeLessThan(1 / CLOSEST);
      }
    }
    await page.emulateMedia({ reducedMotion: null });
  });

  test("nothing went wrong on the page", () => {
    expect(consoleErrors).toEqual([]);
  });
});
