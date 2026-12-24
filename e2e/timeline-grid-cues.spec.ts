import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";

import { CUED_TRACKS, swapInAudioLibrary } from "./fixture-library.js";
import { zoomTo } from "./timeline-zoom.js";

/**
 * A song's own beat grid and hot cues on the Timeline.
 *
 * One journey over a set of two songs: one that Serato has analysed, twice,
 * with one that it has not in between. How beats are counted is unit-tested in
 * `apps/web/src/lib/song-grid.test.ts`, and what snaps to what in
 * `timeline-grid-cues.test.ts`. These steps check that the grid and the cues
 * get from the file to the clip, and that everything that can be put on a cue
 * comes to exactly the time in the file.
 */

const ACCOUNT = {
  name: "Cue juggler",
  email: `e2e-grid-cues-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const [MARKED, PLAIN] = CUED_TRACKS;

/** What these steps zoom to, where a bar of these songs is 16 pixels. */
const PX_PER_SECOND = 8;

const SET_ITEM = /^\/v1\/sets\/[^/]+\/items\/[^/]+$/;
const EFFECT = /^\/v1\/sets\/[^/]+\/effects\/[^/]+$/;
const ANALYSIS = /^\/v1\/tracks\/([^/]+)\/analysis$/;

const PLAYBACK = "/src/state/playback.ts";

const pathOf = (request: Request) => new URL(request.url()).pathname;

test.describe.configure({ mode: "serial" });

test.describe("beat grids and hot cues on the timeline", () => {
  let context: BrowserContext;
  let page: Page;
  let setId: string;
  let trackIds: { readonly marked: string; readonly plain: string };
  let restoreLibrary: () => void = () => undefined;
  const consoleErrors: string[] = [];
  /** Every edit of a set item, so a gesture can be held to what it sends. */
  const sent: unknown[] = [];
  /** The tracks whose analysis was asked for. */
  const asked: string[] = [];

  const order = () => page.getByRole("list", { name: "Running order" });
  const clip = (position: number) =>
    order().getByRole("button", { name: new RegExp(`^Position ${position} of \\d+, `) });
  const itemAt = (position: number) => order().locator("li[data-item]").nth(position - 1);
  const body = (position: number) => itemAt(position).locator("[data-clip-body]");
  const marks = (position: number) => itemAt(position).locator("[data-cue]");
  const mark = (position: number, pad: number) =>
    itemAt(position).locator(`[data-cue="${pad}"]`);
  const edge = (position: number, side: "in" | "out") =>
    itemAt(position).locator(`[data-trim-edge="${side}"]`);
  const ruler = () => page.getByTestId("time-ruler");
  const cursor = () => page.getByTestId("timeline-cursor");
  const guide = () => page.getByTestId("snap-guide");
  const trimmingAt = () => page.getByTestId("trim-readout");
  const said = (text: string) => page.getByText(text).first();
  const undo = () => page.keyboard.press("ControlOrMeta+z");

  const boxOf = async (target: Locator) => (await target.boundingBox())!;
  const centreOf = async (target: Locator) => {
    const box = await boxOf(target);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  /** Takes hold here, carries it this many seconds along, and leaves it held. */
  const pull = async (from: { x: number; y: number }, seconds: number) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + seconds * PX_PER_SECOND, from.y, { steps: 8 });
  };
  const patched = (path: RegExp) =>
    page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        path.test(pathOf(response.request())) &&
        response.ok(),
    );

  const cursorSeconds = () =>
    page.evaluate(
      async (path) => (await import(path)).usePlayback.getState().cursorSeconds as number,
      PLAYBACK,
    );
  /** Exactly there: to the millisecond that times are kept to. */
  const expectCursorAt = (seconds: number) => expect.poll(cursorSeconds).toBeCloseTo(seconds, 3);

  /** Where a clip's ends are on the server, which is what a trim comes to in the end. */
  const trimOf = async (position: number) => {
    const { items } = await call<{
      items: { inSeconds: number | null; outSeconds: number | null }[];
    }>("get", `/v1/sets/${setId}`);
    return items[position - 1]!;
  };

  async function call<T>(method: "get" | "post", path: string, data?: unknown): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }

  const openTimeline = async () => {
    await page.reload();
    await page.getByRole("radio", { name: "Timeline" }).click();
    await expect(clip(1)).toBeVisible();
    await zoomTo(page, PX_PER_SECOND);
  };
  /** Puts this moment at the left of the view, wherever the last step left it. */
  const scrollTo = (seconds: number) =>
    page.getByTestId("timeline-scroller").evaluate((scroller, x) => {
      scroller.scrollLeft = x;
    }, seconds * PX_PER_SECOND);

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");

    context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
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
      const path = pathOf(request);
      if (request.method() !== "GET" && SET_ITEM.test(path)) sent.push(request.postDataJSON());
      const [, trackId] = ANALYSIS.exec(path) ?? [];
      if (trackId !== undefined) asked.push(trackId);
    });

    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await expect(page.getByRole("button", { name: /create a graph/i })).toBeVisible();

    restoreLibrary = swapInAudioLibrary(root, CUED_TRACKS);
    await call("post", "/v1/graphs", { name: "Friday's graph" });
    await call("post", "/v1/imports/serato", {});
    const { items: tracks } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    const idOf = (title: string) => tracks.find((track) => track.title === title)!.id;
    trackIds = { marked: idOf(MARKED.title), plain: idOf(PLAIN.title) };
    setId = (await call<{ id: string }>("post", "/v1/sets", { name: "Friday" })).id;
    for (const title of [MARKED.title, PLAIN.title, MARKED.title, "Only Streamed"]) {
      await call("post", `/v1/sets/${setId}/items`, { trackId: idOf(title) });
    }
  });

  test.beforeEach(() => {
    sent.length = 0;
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  test("the timeline is there before the cues are, and nothing moves when they come", async () => {
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await page.route(
      (url) => ANALYSIS.test(url.pathname),
      async (route) => {
        await held;
        await route.continue();
      },
    );
    asked.length = 0;
    await openTimeline();
    await expect(marks(1)).toHaveCount(0);
    const before = await Promise.all([1, 2, 3].map((position) => boxOf(body(position))));

    answer();
    await expect(marks(1)).toHaveCount(4);
    const after = await Promise.all([1, 2, 3].map((position) => boxOf(body(position))));
    expect(after).toEqual(before);
    await page.unrouteAll({ behavior: "wait" });

    // Once for a song that is in the set twice, and never for a streamed one.
    expect([...asked].sort()).toEqual([trackIds.marked, trackIds.plain].sort());
  });

  test("each cue is on the clip where it is in the song, and says what it is", async () => {
    const from = await boxOf(body(1));
    for (const [pad, seconds] of [
      [1, 0.3],
      [2, 32.3],
      [4, 61.05],
      [5, 90.3],
    ] as const) {
      // What is pressed is ten pixels round a tick two wide, four in.
      const { x } = await boxOf(mark(1, pad));
      expect(Math.abs(x + 4 - (from.x + seconds * PX_PER_SECOND))).toBeLessThanOrEqual(1);
      await expect(mark(1, pad)).toHaveText(`${pad}`);
    }
    const cues = itemAt(1).getByRole("group", { name: `Hot cues in ${MARKED.title}` });
    for (const name of [
      "Cue 1: 0:00.3, bar 1 beat 1",
      "Cue 2, Drop: 0:32.3, bar 17 beat 1",
      "Cue 4: 1:01.1, bar 31 beat 2.5",
      "Cue 5, Way out: 1:30.3, bar 46 beat 1",
    ]) {
      await expect(cues.getByRole("button", { name, exact: true })).toHaveAttribute("title", name);
    }
    // Eight more stops in the tab order for every song would be no help.
    await expect(mark(1, 2)).toHaveAttribute("tabindex", "-1");
    // The same song again has them too, once it is on screen, and the one with
    // no markers has none.
    await expect(marks(2)).toHaveCount(0);
    await scrollTo(200);
    await expect(marks(3)).toHaveCount(4);
    await expect(marks(2)).toHaveCount(0);
    await scrollTo(0);
    await expect(marks(1)).toHaveCount(4);
  });

  test("bar lines start at the song's first beat, and are not guessed for one without a grid", async () => {
    const lines = (position: number) =>
      body(position).evaluate((clipBody) =>
        [...clipBody.querySelectorAll("*")]
          .map((element) => ({ element, style: getComputedStyle(element) }))
          .filter(({ style }) => style.backgroundImage.startsWith("repeating-linear-gradient"))
          .map(({ element, style }) => ({
            stops: [...style.backgroundImage.matchAll(/([\d.]+)px/g)].map(([, px]) => Number(px)),
            // Where the layer starts, from the clip's own edge.
            left:
              element.getBoundingClientRect().left -
              clipBody.getBoundingClientRect().left +
              Number.parseFloat(style.backgroundPositionX),
          })),
      );
    const [background, ...others] = await lines(1);
    expect(others).toEqual([]);
    // Three tenths of a second in, and then every two seconds.
    const { stops, left } = background!;
    expect(left + stops[0]!).toBeCloseTo(0.3 * PX_PER_SECOND, 2);
    expect(stops[3]! - stops[0]!).toBeCloseTo(2 * PX_PER_SECOND, 2);
    expect(await lines(2)).toEqual([]);

    // Further out they would run together, so there is one for every other bar,
    // and the first is still where the song's first bar is.
    await page.getByRole("button", { name: /^Zoom out/ }).click();
    const further = PX_PER_SECOND / 1.5;
    await expect
      .poll(async () => {
        const [drawn] = await lines(1);
        return drawn === undefined ? null : (drawn.stops[3]! - drawn.stops[0]!) / further;
      })
      .toBeCloseTo(4, 2);
    const [thinned] = await lines(1);
    expect(thinned!.left + thinned!.stops[0]!).toBeCloseTo(0.3 * further, 2);
    expect(await lines(2)).toEqual([]);
    await page.getByRole("button", { name: "Zoom in (+)" }).click();
    await expect.poll(async () => (await lines(1)).length).toBe(1);
  });

  test("a press on a cue takes the cursor to it and selects its clip, and nothing else", async () => {
    await scrollTo(0);
    await mark(1, 4).click();
    await expectCursorAt(61.05);
    await expect(clip(1)).toHaveAttribute("aria-current", "true");
    await expect(clip(1)).toBeFocused();
    await expect(
      said(`Cursor at 1:01.1, in ${MARKED.title}, at cue 4, bar 31 beat 2.5.`),
    ).toBeAttached();
    expect(sent).toEqual([]);
  });

  test("a drag that starts on a cue still moves the clip in the set", async () => {
    // Both songs in the window: the last cue of one, and most of the other.
    await scrollTo(80);
    const from = await centreOf(mark(1, 5));
    const second = await boxOf(body(2));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 20, from.y + 5, { steps: 3 });
    // Two moves on the same element: an automated drag speaks once a move.
    const to = { x: second.x + PLAIN.seconds * PX_PER_SECOND * 0.75, y: second.y + 20 };
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.move(to.x + 1, to.y);
    await expect(page.getByTestId("insertion-mark")).toHaveText("Position 2");
    await page.mouse.up();
    await expect(clip(2)).toHaveAccessibleName(new RegExp(MARKED.title));
    await expect(clip(1)).toHaveAccessibleName(new RegExp(PLAIN.title));
    await undo();
    await expect(clip(1)).toHaveAccessibleName(new RegExp(MARKED.title));
  });

  test("an edge dragged near a cue lands on it, to the millisecond", async () => {
    await scrollTo(0);
    // Pad 4 is half a beat off the grid, so no beat could have put it there.
    const grip = await centreOf(edge(1, "in"));
    await pull(grip, 61.25);
    await expect(trimmingAt()).toHaveText("in 1:01.1 · plays 0:59 · at cue 4");
    await expect(guide()).toBeVisible();

    // Freely, it is where the pointer is.
    await page.keyboard.down("Alt");
    await page.mouse.move(grip.x + 61.375 * PX_PER_SECOND, grip.y);
    await expect(trimmingAt()).toHaveText("in 1:01.4 · plays 0:58.6");
    await expect(guide()).toHaveCount(0);
    await page.keyboard.up("Alt");
    await page.mouse.move(grip.x + 61.25 * PX_PER_SECOND, grip.y);
    await expect(trimmingAt()).toContainText("at cue 4");

    const saved = patched(SET_ITEM);
    await page.mouse.up();
    await saved;
    expect(sent).toEqual([{ inSeconds: 61.05, outSeconds: null }]);
    // The two cues before it are in what was cut away, and it is at the edge.
    await expect(marks(1)).toHaveCount(2);
    const start = (await boxOf(body(1))).x;
    expect(Math.abs((await boxOf(mark(1, 4))).x + 4 - start)).toBeLessThanOrEqual(1);
    expect(
      Math.abs((await boxOf(mark(1, 5))).x + 4 - start - (90.3 - 61.05) * PX_PER_SECOND),
    ).toBeLessThanOrEqual(1);
    // The same song further on keeps all of its own.
    await scrollTo(140);
    await expect(marks(3)).toHaveCount(4);
    await scrollTo(0);

    const undone = patched(SET_ITEM);
    await undo();
    await undone;
    await expect(marks(1)).toHaveCount(4);
  });

  test("the clip's menu comes in and goes out at a cue", async () => {
    await scrollTo(0);
    const menu = order().getByRole("button", { name: `Actions for ${MARKED.title}` }).first();
    const choose = async (submenu: string) => {
      await menu.click();
      await page.getByRole("menuitem", { name: submenu }).click();
    };

    await choose("Come in at a cue");
    let saved = patched(SET_ITEM);
    await page.getByRole("menuitem", { name: "Come in at cue 2, Drop" }).click();
    await saved;
    expect(await trimOf(1)).toMatchObject({ inSeconds: 32.3, outSeconds: null });
    await expect(said(`${MARKED.title} comes in at 0:32.3 and plays 1:27.7.`)).toBeAttached();

    // Every cue is in the list. One that cannot be gone to says why.
    await choose("Go out at a cue");
    const at = (name: string) => page.getByRole("menuitem", { name });
    await expect(at("Go out at cue 1")).toBeDisabled();
    await expect(at("Go out at cue 1")).toContainText("it comes in after this · 0:00.3");
    await expect(at("Go out at cue 2, Drop")).toBeDisabled();
    await expect(at("Go out at cue 4")).toBeEnabled();
    saved = patched(SET_ITEM);
    await at("Go out at cue 5, Way out").click();
    await saved;
    expect(await trimOf(1)).toMatchObject({ inSeconds: 32.3, outSeconds: 90.3 });
    // It goes out as that one is reached, so it is not one of those played.
    await expect(marks(1)).toHaveCount(2);

    // The song that has no cues has no such items, and all the others.
    await clip(2).click();
    await page.keyboard.press("Shift+F10");
    await expect(page.getByRole("menuitem", { name: "Come in a beat later" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Come in at a cue" })).toHaveCount(0);
    await page.keyboard.press("Escape");
  });

  test("the keys go from cue to cue, across songs and past what is cut away", async () => {
    // Trimmed to 0:32.3 and 1:30.3: cue 2 is where it starts, cue 4 is 28.75
    // seconds in, and the first and the last are not played.
    await ruler().focus();
    await page.keyboard.press("Home");
    await expectCursorAt(0);
    const again = 58 + PLAIN.seconds;
    for (const seconds of [28.75, again + 0.3, again + 32.3]) {
      await page.keyboard.press(".");
      await expectCursorAt(seconds);
    }
    await expect(
      said(`Cursor at 2:30.3, in ${MARKED.title}, at cue 2, Drop, bar 17 beat 1.`),
    ).toBeAttached();

    // From wherever the focus is.
    await clip(2).focus();
    for (const seconds of [again + 0.3, 28.75, 0]) {
      await page.keyboard.press(",");
      await expectCursorAt(seconds);
    }
    await page.keyboard.press(",");
    await expect(said("No hot cue before the cursor.")).toBeAttached();
    await expectCursorAt(0);
    await expect(clip(2)).toBeFocused();

    for (const inSeconds of [32.3, null]) {
      const undone = patched(SET_ITEM);
      await undo();
      await undone;
      expect(await trimOf(1)).toMatchObject({ inSeconds, outSeconds: null });
    }
  });

  test("the cursor and an effect are caught by a cue as well", async () => {
    await scrollTo(0);
    const { x, y, height } = await boxOf(ruler());
    await page.mouse.move(x + 40 * PX_PER_SECOND, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + 61.25 * PX_PER_SECOND, y + height / 2, { steps: 5 });
    await expect(cursor()).toContainText("at cue 4");
    await expect(guide()).toBeVisible();
    await page.mouse.up();
    await expect(guide()).toHaveCount(0);
    await expectCursorAt(61.05);

    const { items } = await call<{ items: { id: string }[] }>("get", `/v1/sets/${setId}`);
    await call("post", `/v1/sets/${setId}/effects`, {
      setItemId: items[0]!.id,
      kind: "echo",
      startSeconds: 40.3,
      durationSeconds: 8,
      params: { beats: 0.5, feedback: 0.4, mix: 0.6 },
    });
    await openTimeline();
    await scrollTo(0);
    await expect(marks(1)).toHaveCount(4);
    const effect = order().locator("[data-effect]");
    await pull(await centreOf(effect), -7.8);
    // On a beat of the grid too, and it is the cue that is named.
    await expect(page.getByTestId("effect-readout")).toContainText("bar 17 beat 1");
    await expect(page.getByTestId("effect-readout")).toContainText("at cue 2");
    const saved = patched(EFFECT);
    await page.mouse.up();
    const moved = (await (await saved).json()) as { startSeconds?: number };
    expect(moved.startSeconds ?? (await effectStart())).toBeCloseTo(32.3, 3);
  });

  async function effectStart(): Promise<number> {
    const { effects } = await call<{ effects: { startSeconds: number }[] }>(
      "get",
      `/v1/sets/${setId}`,
    );
    return effects[0]!.startSeconds;
  }

  test("a song without analysis is trimmed on beats counted from its start, as before", async () => {
    await clip(2).scrollIntoViewIfNeeded();
    // A tenth of a second past ten: to the beat, which is at a whole half second.
    await pull(await centreOf(edge(2, "in")), 10.1);
    await expect(trimmingAt()).toHaveText("in 0:10 · plays 0:50");
    const saved = patched(SET_ITEM);
    await page.mouse.up();
    await saved;
    expect(sent).toEqual([{ inSeconds: 10, outSeconds: null }]);
    await clip(2).focus();
    await page.keyboard.press("ArrowRight");
    await expect(clip(2)).toHaveAccessibleName(/plays 0:49.5, from 0:10.5 to 1:00/);

    // The other one's beats are its own: three tenths after each of these.
    await scrollTo(0);
    await pull(await centreOf(edge(1, "in")), 10.1);
    await expect(trimmingAt()).toHaveText("in 0:10.3 · plays 1:49.7");
    await page.keyboard.press("Escape");
    await page.mouse.up();
  });

  test("nothing was logged as an error", () => {
    expect(consoleErrors).toEqual([]);
  });
});
