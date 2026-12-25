import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { CUED_TRACKS, SHAPED_TRACKS, swapInAudioLibrary } from "./fixture-library.js";
import { zoomOf, zoomTo } from "./timeline-zoom.js";

/**
 * The strip over the Timeline's ruler that shows the whole set, whenever the
 * lanes show only a part of it.
 *
 * What the frame on it does is worked out in `lib/timeline-overview.ts`, and
 * unit-tested there. These steps check what a browser has to: that the frame is
 * over what is really in the window, that a press, a drag and a key bring what
 * they should into it, and that none of that draws the lanes again.
 *
 * The last song is streamed and its length is not known, so it is taken to be
 * as long as the others are, and the set's end rests on that.
 */

const ACCOUNT = {
  name: "Long set",
  email: `e2e-overview-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const [MARKED, PLAIN] = CUED_TRACKS;
const [SHAPED] = SHAPED_TRACKS;
const UNKNOWN = {
  title: "No Length",
  artist: "Cloud",
  bpm: "120.00",
  key: "10A",
  seconds: 60,
  streaming: true,
  lengthMissing: true,
} as const;
const SONGS = [MARKED, SHAPED!, PLAIN, UNKNOWN] as const;
/** When each comes in. The first two are mixed, for the 32 seconds from 1:28. */
const STARTS = [0, 88, 208, 268] as const;

const CLOSEST = 72;
const PLAYBACK = "/src/state/playback.ts";
type Moment = { readonly positionSeconds: number };
/** The page, once `reachTransport` has been there. */
type Reach = {
  transport: {
    getState: () => Moment & { stop: () => void };
    subscribe: (heard: (now: Moment, before: Moment) => void) => () => void;
  };
};
/** The lanes' names, over the left of the window. */
const GUTTER = 52;

test.describe.configure({ mode: "serial" });

test.describe("the overview of a set that does not fit the window", () => {
  let context: BrowserContext;
  let page: Page;
  let restoreLibrary: () => void = () => undefined;
  const consoleErrors: string[] = [];

  const overview = () => page.getByTestId("set-overview");
  const slider = () => page.getByRole("slider", { name: "In view" });
  const strip = () => overview().locator("[data-strip]");
  const frame = () => page.getByTestId("overview-frame");
  const end = (edge: "start" | "end") => page.getByTestId(`overview-frame-${edge}`);
  const scroller = () => page.getByTestId("timeline-scroller");
  const ruler = () => page.getByTestId("time-ruler");
  const follow = () => page.getByRole("button", { name: "Follow the playhead" });
  const press = (keys: string) => page.keyboard.press(keys);
  const boxOf = async (target: Locator) => (await target.boundingBox())!;

  async function call<T>(method: "get" | "post" | "patch", path: string, data?: unknown): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }
  const transport = () =>
    page.evaluate(async (path) => {
      const { status, positionSeconds, cursorSeconds, plan } = (
        await import(path)
      ).usePlayback.getState();
      return { status, positionSeconds, cursorSeconds, total: plan.totalSeconds } as {
        status: string;
        positionSeconds: number;
        cursorSeconds: number;
        total: number;
      };
    }, PLAYBACK);
  let total = 0;

  /** The stretch of the set that is in the window, read off the lanes themselves. */
  const inWindow = async () => {
    const [view, zero] = await Promise.all([boxOf(scroller()), boxOf(ruler())]);
    const scale = zero.width / total;
    const start = (view.x + GUTTER - zero.x) / scale;
    const until = (view.x + view.width - zero.x) / scale;
    return { start, end: until, middle: (start + until) / 2, scale };
  };
  /** The one that the frame is over, read off the strip. */
  const inFrame = async () => {
    const [whole, box] = await Promise.all([boxOf(strip()), boxOf(frame())]);
    const scale = whole.width / total;
    return { start: (box.x - whole.x) / scale, end: (box.x + box.width - whole.x) / scale, scale };
  };
  /** The frame is over what is in the window, to a pixel of the strip. */
  const expectFrameToBeRight = () =>
    expect(async () => {
      const [shown, framed] = await Promise.all([inWindow(), inFrame()]);
      expect(Math.abs(framed.start - Math.max(0, shown.start))).toBeLessThan(1.5 / framed.scale);
      expect(Math.abs(framed.end - Math.min(total, shown.end))).toBeLessThan(1.5 / framed.scale);
    }).toPass({ timeout: 3_000 });

  /** A place on the strip, this far into the set. */
  const onStrip = async (seconds: number) => {
    const box = await boxOf(strip());
    return { x: box.x + (seconds / total) * box.width, y: box.y + box.height / 2 };
  };
  const pressStrip = async (seconds: number) => {
    const { x, y } = await onStrip(seconds);
    await page.mouse.click(x, y);
  };
  /** A pixel of the strip, and what a scroll is rounded by. */
  const expectMiddle = async (seconds: number) => {
    const { scale } = await inFrame();
    await expect
      .poll(async () => Math.abs((await inWindow()).middle - seconds))
      .toBeLessThan(1 / scale + 0.1);
  };
  /**
   * What is on the page once the transport has ticked this often more, looked at
   * in one go. A slow machine that plays the set has no time left to be asked
   * for one thing after another, and the set goes on in between. For the same
   * reason the transport is put within reach before it plays (`reachTransport`).
   */
  const afterTicks = (count: number) =>
    page.evaluate(
      async ([ticks, seconds, gutter]) => {
        const { transport: usePlayback } = window as unknown as Reach;
        await new Promise<void>((resolve) => {
          let left = ticks;
          const stop = usePlayback.subscribe((now, before) => {
            if (now.positionSeconds === before.positionSeconds) return;
            left -= 1;
            if (left > 0) return;
            stop();
            resolve();
          });
        });
        // The frame after the next one has it drawn.
        await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)));
        const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
        const whole = box("[data-strip]")!;
        const line = box('[data-testid="overview-playhead"]');
        const view = box('[data-testid="timeline-scroller"]')!;
        const zero = box('[data-testid="time-ruler"]')!;
        const start = ((view.x + gutter - zero.x) * seconds) / zero.width;
        const end = ((view.right - zero.x) * seconds) / zero.width;
        return {
          positionSeconds: usePlayback.getState().positionSeconds,
          playheadAt: line === undefined ? null : ((line.x - whole.x) * seconds) / whole.width,
          hasCursor: box('[data-testid="overview-cursor"]') !== undefined,
          start,
          end,
          middle: (start + end) / 2,
        };
      },
      [count, total, GUTTER] as const,
    );
  const reachTransport = () =>
    page.evaluate(async (path) => {
      (window as unknown as Reach).transport = (await import(path)).usePlayback;
    }, PLAYBACK);
  /** Takes hold in the middle of this, carries it along, and leaves it held. */
  const carry = async (target: Locator, px: number) => {
    const { x, y, width, height } = await boxOf(target);
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    // The first three pixels are what makes a drag of a press, and move nothing.
    await page.mouse.move(x + width / 2 + Math.sign(px) * 3, y + height / 2);
    await page.mouse.move(x + width / 2 + Math.sign(px) * 3 + px, y + height / 2, { steps: 8 });
  };

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");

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
    const { id: setId } = await call<{ id: string }>("post", "/v1/sets", { name: "Friday" });
    for (const trackId of ids) await call("post", `/v1/sets/${setId}/items`, { trackId });
    const { id: mixId } = await call<{ id: string }>("post", "/v1/transitions", {
      fromTrackId: ids[0],
      toTrackId: ids[1],
      technique: "blend",
    });
    await call("patch", `/v1/transitions/${mixId}`, { bars: 16 });

    await page.reload();
    await page.getByRole("radio", { name: "Timeline" }).click();
    await expect(page.locator("[data-clip-body]")).toHaveCount(SONGS.length);
    // The songs before it are 120, 120 and 60 seconds, so it is taken to be 120.
    await expect.poll(async () => (await transport()).total).toBe(388);
    total = 388;
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  test("a set that is all in the window has none, and one that is not has", async () => {
    await expect(overview()).toHaveCount(0);
    const before = await boxOf(scroller());
    await press("+");
    await expect(overview()).toBeVisible();
    // Between the buttons and the ruler, with its zero over the ruler's.
    const [view, whole] = await Promise.all([boxOf(scroller()), boxOf(overview())]);
    expect(whole.y).toBe(before.y);
    expect(view.y).toBe(whole.y + whole.height);
    expect(whole.height).toBeLessThan(40);
    await scroller().evaluate((element) => (element.scrollLeft = 0));
    expect((await boxOf(strip())).x).toBe((await boxOf(ruler())).x);

    await press("0");
    await expect(overview()).toHaveCount(0);
    expect(await boxOf(scroller())).toEqual(before);
  });

  test("it has every song on its deck and every mix, and is the same however close the lanes are", async () => {
    await zoomTo(page, CLOSEST);
    const songs = strip().locator("[data-overview-song]");
    await expect(songs).toHaveCount(SONGS.length);
    const whole = await boxOf(strip());
    const scale = whole.width / total;
    for (const [index, start] of STARTS.entries()) {
      const box = await boxOf(songs.nth(index));
      expect(Math.abs(box.x - whole.x - start * scale)).toBeLessThanOrEqual(1);
      await expect(songs.nth(index)).toHaveAttribute("data-overview-song", index % 2 ? "b" : "a");
    }
    // The one whose length is a guess looks like one, as it does on the lanes.
    const borders = await songs.evaluateAll((all) =>
      all.map((song) => getComputedStyle(song).borderTopStyle),
    );
    expect(borders).toEqual(["solid", "solid", "solid", "dashed"]);

    const mix = await boxOf(strip().locator("[data-overview-mix]"));
    expect(Math.abs(mix.x - whole.x - 88 * scale)).toBeLessThanOrEqual(1);
    expect(Math.abs(mix.width - 32 * scale)).toBeLessThanOrEqual(1);

    const nodes = () => overview().locator("*").count();
    const close = await nodes();
    await zoomTo(page, 6);
    expect(await nodes()).toBe(close);
  });

  test("the frame is over what is in the window, wherever that is scrolled to", async () => {
    for (const zoom of [6, CLOSEST]) {
      await zoomTo(page, zoom);
      for (const seconds of [0, 100, 250, total]) {
        await scroller().evaluate((element, x) => (element.scrollLeft = x), seconds * zoom);
        await expectFrameToBeRight();
      }
    }
  });

  test("a press brings that moment to the middle, on the frame as off it", async () => {
    await zoomTo(page, CLOSEST);
    await pressStrip(200);
    await expectMiddle(200);
    // A little along, which at this zoom is still on the frame.
    await pressStrip(203);
    await expectMiddle(203);
    // Nor does an end of the frame get in the way of it, for as long as it is
    // not dragged. Close in, the ends take more of the strip than the frame does.
    for (const edge of ["end", "start"] as const) {
      const [whole, grip, { scale }] = await Promise.all([boxOf(strip()), boxOf(end(edge)), inFrame()]);
      const x = grip.x + grip.width / 2;
      await page.mouse.click(x, grip.y + grip.height / 2);
      await expectMiddle((x - whole.x) / scale);
      expect(await zoomOf(page)).toBe(CLOSEST);
    }
    // Nothing else was pressed by it.
    expect((await transport()).cursorSeconds).toBe(0);
    // At an end there is nothing to have on the other side of it.
    await pressStrip(0);
    await expect.poll(() => scroller().evaluate((element) => element.scrollLeft)).toBe(0);
    await pressStrip(200);
  });

  test("the frame can be dragged along, and Escape puts it back", async () => {
    const before = await inWindow();
    await carry(frame(), 60);
    const { scale } = await inFrame();
    await expectMiddle(before.middle + 60 / scale);
    await expectFrameToBeRight();
    await press("Escape");
    await expectMiddle(before.middle);
    // The pointer is still down, and has nothing any more.
    await page.mouse.move(700, 300);
    await page.mouse.up();
    await expectMiddle(before.middle);

    await carry(frame(), -80);
    await page.mouse.up();
    await expectMiddle(before.middle - 80 / scale);
    // From anywhere else, it comes to the pointer and goes along with it.
    const { x, y } = await onStrip(100);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await expectMiddle(100);
    await page.mouse.move(x + 50, y, { steps: 5 });
    await page.mouse.up();
    await expectMiddle(100 + 50 / scale);
  });

  test("an end of the frame zooms, and the other end stays where it is", async () => {
    await zoomTo(page, 24);
    await pressStrip(200);
    await expectMiddle(200);
    const before = await inWindow();
    const { scale } = await inFrame();

    await carry(end("end"), 40);
    await page.mouse.up();
    await expect.poll(async () => (await inWindow()).end).toBeCloseTo(before.end + 40 / scale, 0);
    expect((await inWindow()).start).toBeCloseTo(before.start, 0);
    await expectFrameToBeRight();
    const wider = await inWindow();

    await carry(end("start"), 20);
    await page.mouse.up();
    await expect.poll(async () => (await inWindow()).start).toBeCloseTo(wider.start + 20 / scale, 0);
    expect((await inWindow()).end).toBeCloseTo(wider.end, 0);

    // No closer than the lanes go, however far past the other end.
    const now = await inWindow();
    await carry(end("end"), -400);
    await expect.poll(() => zoomOf(page)).toBeCloseTo(CLOSEST, 6);
    expect((await inWindow()).start).toBeCloseTo(now.start, 0);
    await press("Escape");
    await page.mouse.up();
    await expect.poll(async () => (await inWindow()).scale).toBeCloseTo(now.scale, 2);
    expect((await inWindow()).start).toBeCloseTo(now.start, 0);
  });

  test("a flick goes all of its way, though it is one movement and let go of with it", async () => {
    const cdp = await context.newCDPSession(page);
    /** Sent by hand, for the release not to wait until the page has seen the movement. */
    const flick = async (target: Locator, px: number) => {
      const box = await boxOf(target);
      const y = box.y + box.height / 2;
      const send = (type: "mouseMoved" | "mousePressed" | "mouseReleased", by: number, buttons: 0 | 1) =>
        cdp.send("Input.dispatchMouseEvent", {
          type,
          x: box.x + box.width / 2 + by,
          y,
          button: type === "mouseMoved" && buttons === 0 ? "none" : "left",
          buttons,
          clickCount: 1,
        });
      await send("mouseMoved", 0, 0);
      await send("mousePressed", 0, 1);
      await Promise.all([send("mouseMoved", px, 1), send("mouseReleased", px, 0)]);
    };
    for (const [part, target, px] of [
      ["frame", frame(), 60],
      ["frame", frame(), -60],
      ["end", end("end"), 50],
      ["start", end("start"), -50],
    ] as const) {
      await zoomTo(page, 16);
      await pressStrip(200);
      await expectMiddle(200);
      const before = await inWindow();
      const { scale } = await inFrame();
      await flick(target, px);
      // All but the three pixels that make a drag of a press.
      const by = (px - Math.sign(px) * 3) / scale;
      const start = before.start + (part === "end" ? 0 : by);
      const until = before.end + (part === "start" ? 0 : by);
      await expect.poll(async () => (await inWindow()).start, { message: `${part} ${px}` }).toBeCloseTo(start, 0);
      await expect.poll(async () => (await inWindow()).end, { message: `${part} ${px}` }).toBeCloseTo(until, 0);
    }
    await cdp.detach();
  });

  test("dragged out to all of the set, it stays until it is let go of", async () => {
    await zoomTo(page, 6);
    await pressStrip(0);
    await expect.poll(() => scroller().evaluate((element) => element.scrollLeft)).toBe(0);
    await carry(end("end"), 900);
    await expect.poll(() => zoomOf(page)).toBeNull();
    await expect(overview()).toBeVisible();
    await page.mouse.up();
    await expect(overview()).toHaveCount(0);
    expect(await zoomOf(page)).toBeNull();
  });

  test("it is a slider that says what is in view, of how much, and moves by the keys", async () => {
    await zoomTo(page, CLOSEST);
    await scroller().evaluate((element) => (element.scrollLeft = 0));
    await ruler().focus();
    await press("Shift+Tab");
    await expect(slider()).toBeFocused();
    // The panel ends where the strip does, and would cut off a ring outside it.
    expect(
      await slider().evaluate((strip) => parseFloat(getComputedStyle(strip).outlineOffset)),
    ).toBeLessThan(0);
    const length = (await inWindow()).end - (await inWindow()).start;
    const clock = (seconds: number) =>
      `${Math.floor(Math.round(seconds) / 60)}:${String(Math.round(seconds) % 60).padStart(2, "0")}`;
    await expect(slider()).toHaveAttribute(
      "aria-valuetext",
      `0:00 to ${clock((await inWindow()).end)} of ≈6:28`,
    );
    await expect(slider()).toHaveAttribute("aria-valuenow", "0");

    await press("PageUp");
    const first = (await inWindow()).middle;
    await press("ArrowRight");
    await expect.poll(async () => (await inWindow()).middle).toBeCloseTo(first + length / 4, 1);
    await press("ArrowLeft");
    await expect.poll(async () => (await inWindow()).middle).toBeCloseTo(first, 1);
    await press("PageUp");
    await expect.poll(async () => (await inWindow()).middle).toBeCloseTo(first + length, 1);
    await press("End");
    await expect(slider()).toHaveAttribute("aria-valuetext", /^≈6:\d\d to ≈6:28 of ≈6:28$/);
    await expect(slider()).toHaveAttribute(
      "aria-valuenow",
      (await slider().getAttribute("aria-valuemax"))!,
    );
    await press("Home");
    await expect(slider()).toHaveAttribute("aria-valuenow", "0");
    // Those two are the cursor's nearly everywhere else.
    expect((await transport()).cursorSeconds).toBe(0);

    // The zoom's keys are what they are everywhere, and when they leave nothing
    // to go along, the keyboard goes to the ruler and not to nowhere.
    await press("-");
    await expect(slider()).toBeFocused();
    await press("0");
    await expect(overview()).toHaveCount(0);
    await expect(ruler()).toBeFocused();
  });

  test("the cursor, the loop and the playhead are on it, and a press while it plays leaves the playhead", async () => {
    await zoomTo(page, CLOSEST);
    const whole = await boxOf(strip());
    const at = async (id: string) => ((await boxOf(page.getByTestId(id))).x - whole.x) * (total / whole.width);
    const near = 2 * (total / whole.width);
    await page.evaluate(async (path) => {
      const { seek, setLoop } = (await import(path)).usePlayback.getState();
      seek(140);
      setLoop({ startSeconds: 210, endSeconds: 240 });
    }, PLAYBACK);
    expect(Math.abs((await at("overview-cursor")) - 140)).toBeLessThan(near);
    await expect(page.getByTestId("overview-playhead")).toHaveCount(0);
    expect(Math.abs((await at("overview-loop")) - 210)).toBeLessThan(near);
    await expect(page.getByTestId("overview-loop")).toHaveAttribute("data-on", "true");
    // Turned off, it is dashes.
    await ruler().focus();
    await press("l");
    await expect(page.getByTestId("overview-loop")).toHaveAttribute("data-on", "false");

    // Where to press is looked up while the page has the time to say.
    const [at40, button] = await Promise.all([onStrip(40), boxOf(follow()), reachTransport()]);
    await press("Space");
    const playing = await afterTicks(2);
    expect(playing.positionSeconds).toBeGreaterThan(140);
    expect(playing.hasCursor).toBe(false);
    expect(Math.abs(playing.playheadAt! - playing.positionSeconds)).toBeLessThan(near);
    await page.mouse.click(at40.x, at40.y);
    // Several ticks later it has not been taken back.
    const left = await afterTicks(4);
    expect(Math.abs(left.middle - 40)).toBeLessThan(near);
    expect(left.positionSeconds).toBeGreaterThan(playing.positionSeconds);
    await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
    const back = await afterTicks(2);
    expect(back.positionSeconds).toBeGreaterThan(back.start);
    expect(back.positionSeconds).toBeLessThan(back.end);
    await page.evaluate(() => (window as unknown as Reach).transport.getState().stop());
  });

  test("going along it does not draw the lanes again", async () => {
    await zoomTo(page, CLOSEST);
    await pressStrip(150);
    await expectMiddle(150);
    // What a scroll of the same length draws is what it may cost, and no more.
    const drawnBy = async (go: () => Promise<void>) => {
      await page.evaluate(() => {
        const page = window as unknown as { __drawn: number; __watch: MutationObserver };
        page.__drawn = 0;
        page.__watch = new MutationObserver((records) => (page.__drawn += records.length));
        page.__watch.observe(document.querySelector('[data-testid="timeline-scroller"]')!, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        });
      });
      await go();
      return page.evaluate(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const page = window as unknown as { __drawn: number; __watch: MutationObserver };
        page.__watch.disconnect();
        return page.__drawn;
      });
    };
    const start = await scroller().evaluate((element) => element.scrollLeft);
    await carry(frame(), 30);
    await page.mouse.up();
    const length = (await scroller().evaluate((element) => element.scrollLeft)) - start;
    expect(length).toBeGreaterThan(1000);

    await scroller().evaluate((element, x) => (element.scrollLeft = x), start);
    await expectFrameToBeRight();
    const byScroll = await drawnBy(() =>
      scroller().evaluate(
        async (element, by) => {
          for (let step = 1; step <= 10; step += 1) {
            element.scrollLeft += by / 10;
            await new Promise(requestAnimationFrame);
          }
        },
        length,
      ),
    );
    await scroller().evaluate((element, x) => (element.scrollLeft = x), start);
    await expectFrameToBeRight();
    const byFrame = await drawnBy(async () => {
      await carry(frame(), 30);
      await page.mouse.up();
    });
    expect(byFrame).toBeLessThanOrEqual(byScroll + 10);
  });

  test("nothing went wrong on the page", () => {
    expect(consoleErrors).toEqual([]);
  });
});
