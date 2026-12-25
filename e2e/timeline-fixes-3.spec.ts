import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";

import {
  AUDIO_TRACKS,
  CUED_TRACKS,
  OFF_BEAT_TRACK,
  UNKNOWN_LENGTH_TRACK,
  swapInAudioLibrary,
} from "./fixture-library.js";
import { zoomTo } from "./timeline-zoom.js";

/**
 * What a review of the Timeline found: an effect that started a beat after its
 * song did, an undo that a held edge took back, keys and fingers that got at
 * the timeline while something on it was held, cues that the keyboard could
 * not get to, and keys that worked in one view only. After it, what two more
 * found in splitting a song and in several effects at once.
 *
 * Every step opens a set of its own, so none of them rests on the one before.
 */

const ACCOUNT = {
  name: "Third pass",
  email: `e2e-timeline-fixes-3-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

/** Twenty seconds each at 120 BPM. */
const [LOW, HIGH] = AUDIO_TRACKS;
/** Two minutes, with cues at 0:00.3, 0:32.3, 1:01.05 and 1:30.3. */
const [MARKED] = CUED_TRACKS;

/** What these steps zoom to. */
const PX_PER_SECOND = 8;

const EDITS = /^\/v1\/sets\/[^/]+\/edits$/;

const PLAYBACK = "/src/state/playback.ts";
const WORKSPACE = "/src/state/workspace.ts";
const ACTIVE_SET = "/src/lib/active-set.ts";

const pathOf = (request: Request) => new URL(request.url()).pathname;

interface Point {
  readonly x: number;
  readonly y: number;
}

test.describe("what a review of the timeline found", () => {
  let context: BrowserContext;
  let page: Page;
  let setId: string;
  let trackIds: ReadonlyMap<string, string>;
  let restoreLibrary: () => void = () => undefined;
  const consoleErrors: string[] = [];
  /** Every edit sent, so a gesture can be held to what it sends. */
  const sent: { readonly method: string; readonly path: string }[] = [];
  const sentTo = (method: string, path: RegExp) =>
    sent.filter((request) => request.method === method && path.test(request.path));

  const view = (name: string) => page.getByRole("radio", { name });
  const order = () => page.getByRole("list", { name: "Running order" });
  const clip = (position: number) =>
    order().getByRole("button", { name: new RegExp(`^Position ${position} of \\d+, `) });
  const itemAt = (position: number) => order().locator("li[data-item]").nth(position - 1);
  const edge = (position: number, side: "in" | "out") =>
    itemAt(position).locator(`[data-trim-edge="${side}"]`);
  const effectBody = () => order().locator("[data-effect-body]");
  const trimReadout = () => page.getByTestId("trim-readout");
  const effectReadout = () => page.getByTestId("effect-readout");
  const total = () => page.getByTestId("set-total");
  const ruler = () => page.getByTestId("time-ruler");
  const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
  const undo = () => page.keyboard.press("ControlOrMeta+z");
  const menuItem = (name: string | RegExp) => page.getByRole("menuitem", { name });
  const reference = () => page.getByRole("dialog", { name: "Keys and gestures" });
  const inspector = () =>
    page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Inspector", exact: true }) });

  const landed = (method: string, path: RegExp) =>
    page.waitForResponse(
      (response) =>
        response.request().method() === method &&
        path.test(pathOf(response.request())) &&
        response.ok(),
    );

  const boxOf = async (target: Locator) => (await target.boundingBox())!;
  const centreOf = async (target: Locator): Promise<Point> => {
    const box = await boxOf(target);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  /** Takes hold here, carries it this many seconds along, and leaves it held. */
  const pull = async (target: Locator, seconds: number) => {
    const from = await centreOf(target);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + seconds * PX_PER_SECOND, from.y, { steps: 6 });
  };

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
  const seek = (seconds: number) =>
    page.evaluate(
      async ([path, to]) => (await import(path as string)).usePlayback.getState().seek(to),
      [PLAYBACK, seconds] as const,
    );
  const expectCursorAt = (seconds: number) =>
    expect.poll(async () => (await transport()).cursorSeconds).toBeCloseTo(seconds, 2);

  async function call<T>(method: "get" | "post" | "patch", path: string, data?: unknown): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }

  const itemsOf = async () =>
    (
      await call<{
        items: { id: string; inSeconds: number | null; outSeconds: number | null }[];
      }>("get", `/v1/sets/${setId}`)
    ).items;

  /** Each effect of the set as [position of its song, start, length], in that order. */
  const storedEffects = async () => {
    const ids = (await itemsOf()).map(({ id }) => id);
    const { items } = await call<{
      items: { setItemId: string; startSeconds: number; durationSeconds: number }[];
    }>("get", `/v1/sets/${setId}/effects`);
    return items
      .map((effect) => [
        ids.indexOf(effect.setItemId) + 1,
        effect.startSeconds,
        effect.durationSeconds,
      ])
      .toSorted((one, two) => one[0]! - two[0]! || one[1]! - two[1]!);
  };
  /** Where in its song each effect of the set starts. */
  const effectStarts = async () => (await storedEffects()).map(([, startSeconds]) => startSeconds);
  /** Filters on the songs at these positions, each from here for this long. */
  const addEffects = async (
    ...effects: readonly (readonly [position: number, start: number, length: number])[]
  ) => {
    const items = await itemsOf();
    for (const [position, startSeconds, durationSeconds] of effects) {
      await call("post", `/v1/sets/${setId}/effects`, {
        setItemId: items[position - 1]!.id,
        kind: "filter",
        startSeconds,
        durationSeconds,
        params: { mode: "highpass", from: 0, to: 1 },
      });
    }
    await openTimeline();
  };

  /** Opens the set from the server, as close as the timeline goes. */
  const openTimeline = async () => {
    await page.evaluate(
      async ([path, id]) => (await import(path)).rememberActiveSet(id),
      [ACTIVE_SET, setId] as const,
    );
    await page.reload();
    await view("Timeline").click();
    await expect(clip(1)).toBeVisible();
    await zoomTo(page, PX_PER_SECOND);
    sent.length = 0;
  };
  /** A new set of these songs, trimmed like this, by position. */
  const open = async (
    titles: readonly string[],
    trims: Readonly<Record<number, { inSeconds: number | null; outSeconds: number | null }>> = {},
  ) => {
    setId = (await call<{ id: string }>("post", "/v1/sets", { name: "Friday" })).id;
    for (const title of titles) {
      await call("post", `/v1/sets/${setId}/items`, { trackId: trackIds.get(title) });
    }
    const items = await itemsOf();
    for (const [position, trim] of Object.entries(trims)) {
      await call("patch", `/v1/sets/${setId}/items/${items[Number(position) - 1]!.id}`, trim);
    }
    await openTimeline();
  };

  /** Two fingers, by the ids they are given. */
  const withFingers = async (
    use: (
      fingers: (type: string, ...points: readonly (Point & { id: number })[]) => Promise<unknown>,
    ) => Promise<void>,
  ) => {
    const touch = await context.newCDPSession(page);
    await use((type, ...points) =>
      touch.send("Input.dispatchTouchEvent", { type, touchPoints: [...points] } as never),
    );
    await touch.detach();
  };

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");

    // A context made by hand does not take the config's viewport.
    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("console", (message) => {
      // The browser's own lines for the session probe before sign-in, and for
      // the answers that the tests of another window are about.
      const isExpected = /401 \(Unauthorized\)|409 \(Conflict|504 \(Gateway/.test(message.text());
      if (message.type() === "error" && !isExpected) {
        consoleErrors.push(message.text());
      }
    });
    page.on("pageerror", (error) => consoleErrors.push(error.message));
    page.on("request", (request) => {
      if (request.method() !== "GET") {
        sent.push({ method: request.method(), path: pathOf(request) });
      }
    });

    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await expect(page.getByRole("button", { name: /create a graph/i })).toBeVisible();

    restoreLibrary = swapInAudioLibrary(root, [
      LOW,
      HIGH,
      MARKED,
      OFF_BEAT_TRACK,
      UNKNOWN_LENGTH_TRACK,
    ]);
    await call("post", "/v1/graphs", { name: "Friday's graph" });
    await call("post", "/v1/imports/serato", {});
    const { items: tracks } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    trackIds = new Map(tracks.map((track) => [track.title, track.id]));
  });

  test.afterEach(async () => {
    // However a step ended, the next one starts with nothing in hand.
    await page.mouse.up();
    await page.unrouteAll({ behavior: "ignoreErrors" });
    expect(consoleErrors.splice(0)).toEqual([]);
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  /* ------------------------------------------------------------ effects -- */

  test("an effect added to a song starts where the song comes in, not a beat after", async () => {
    await open([HIGH.title, OFF_BEAT_TRACK.title]);
    const menu = async (item: string) => {
      await clip(2).click({ button: "right" });
      await menuItem(item).click();
    };
    await menu("Come in at a cue");
    const trimmed = landed("POST", EDITS);
    await menuItem("Come in at cue 1").click();
    await trimmed;
    expect((await itemsOf())[1]!.inSeconds).toBe(33.569);

    // From the menu, and then from the button on the clip. The cursor is in the
    // song before.
    await seek(4);
    let added = landed("POST", EDITS);
    await menu("Add an effect");
    await menuItem("Echo").click();
    await added;
    expect(await effectStarts()).toEqual([33.569]);

    const undone = landed("POST", EDITS);
    await undo();
    await undone;
    added = landed("POST", EDITS);
    await clip(2).hover();
    await itemAt(2).getByRole("button", { name: `Add an effect to ${OFF_BEAT_TRACK.title}` }).click();
    await menuItem("Filter").click();
    await added;
    expect(await effectStarts()).toEqual([33.569]);
  });

  /* ------------------------------------- another window, and a slow server -- */

  test("a trim and its undo write over nothing that another window has done", async () => {
    await open([LOW.title, HIGH.title]);
    const [first] = await itemsOf();
    const elsewhere = (points: Partial<Record<"inSeconds" | "outSeconds", number>>) =>
      call("patch", `/v1/sets/${setId}/items/${first!.id}`, points);
    const since = `another window has trimmed ${LOW.title} since. The set is shown as it is there now.`;

    await elsewhere({ outSeconds: 15 });
    await pull(edge(1, "in"), 4);
    await page.mouse.up();
    await expect(page.getByText(`Could not trim ${LOW.title}: ${since}`).first()).toBeVisible();
    expect((await itemsOf())[0]).toMatchObject({ inSeconds: null, outSeconds: 15 });
    await expect(total()).toHaveText("2 tracks · 0:35");
    if (process.env.SHOTS !== undefined) {
      await page.screenshot({ path: `${process.env.SHOTS}/trim-elsewhere.png` });
    }

    // It is on screen now, and so the same trim goes with it.
    const trimmed = landed("POST", EDITS);
    await pull(edge(1, "in"), 4);
    await page.mouse.up();
    await trimmed;
    expect((await itemsOf())[0]).toMatchObject({ inSeconds: 4, outSeconds: 15 });

    await elsewhere({ outSeconds: 12 });
    await undo();
    await expect(
      page.getByText(`Could not undo Trim ${LOW.title}: ${since} Undo will try it again.`).first(),
    ).toBeVisible();
    expect((await itemsOf())[0]).toMatchObject({ inSeconds: 4, outSeconds: 12 });
    await expect(total()).toHaveText("2 tracks · 0:28");

    // The start is still what the trim made it, and only that is taken back.
    const undone = landed("POST", EDITS);
    await undo();
    await undone;
    expect((await itemsOf())[0]).toMatchObject({ inSeconds: null, outSeconds: 12 });
    await expect(page.getByText(/^Could not undo/)).toHaveCount(0);
  });

  test("a song goes between the two it was put between, or nowhere", async () => {
    await open([LOW.title, HIGH.title, OFF_BEAT_TRACK.title]);
    await call("post", `/v1/sets/${setId}/items`, {
      trackId: trackIds.get(MARKED.title),
      position: 0,
    });
    // Third here, and fourth there by now.
    await clip(3).focus();
    const moved = landed("POST", EDITS);
    await page.keyboard.press("Alt+ArrowLeft");
    await moved;
    await expect(clip(3)).toHaveAccessibleName(new RegExp(OFF_BEAT_TRACK.title));
    await expect(clip(1)).toHaveAccessibleName(new RegExp(MARKED.title));
    const { items } = await call<{ items: { track: { title: string } }[] }>(
      "get",
      `/v1/sets/${setId}`,
    );
    expect(items.map(({ track }) => track.title)).toEqual([
      MARKED.title,
      LOW.title,
      OFF_BEAT_TRACK.title,
      HIGH.title,
    ]);
  });

  test("a request that gets there after it was sent again does nothing", async () => {
    await open([LOW.title, HIGH.title]);
    let late: unknown = null;
    await page.route(
      (url) => EDITS.test(url.pathname),
      async (route) => {
        if (late !== null) return route.continue();
        late = route.request().postDataJSON();
        return route.fulfill({ status: 504, json: { message: "No answer in time" } });
      },
    );
    await seek(10);
    await clip(1).focus();
    const split = landed("POST", EDITS);
    await page.keyboard.press("s");
    await split;
    await expect.poll(async () => (await itemsOf()).length).toBe(3);

    const undone = landed("POST", EDITS);
    await undo();
    await undone;
    expect(await itemsOf()).toHaveLength(2);
    // Everything is as the split expects it again, and it has been done once.
    expect(await call("post", `/v1/sets/${setId}/edits`, late)).toMatchObject({ repeated: true });
    expect((await itemsOf()).map(({ outSeconds }) => outSeconds)).toEqual([null, null]);
    await expect(clip(3)).toHaveCount(0);
    await expect(page.getByText(/^Could not/)).toHaveCount(0);
  });

  /* ------------------------------------------------ while an edge is held -- */

  test("an undo while an edge is held stays undone when it is let go", async () => {
    await open([LOW.title, HIGH.title]);
    const trimmed = landed("POST", EDITS);
    await pull(edge(1, "in"), 4);
    await page.mouse.up();
    await trimmed;
    await expect(total()).toHaveText("2 tracks · 0:36");

    await pull(edge(1, "out"), -4);
    await expect(trimReadout()).toBeVisible();
    const undone = landed("POST", EDITS);
    await undo();
    await undone;
    await expect(trimReadout()).toHaveCount(0);
    await expect(total()).toHaveText("2 tracks · 0:40");

    const edits = sentTo("POST", EDITS).length;
    await page.mouse.move(400, 500);
    await page.mouse.up();
    await page.waitForTimeout(500);
    expect(sentTo("POST", EDITS)).toHaveLength(edits);
    await expect(total()).toHaveText("2 tracks · 0:40");
    expect((await itemsOf())[0]).toMatchObject({ inSeconds: null, outSeconds: null });

    // Nothing is left in hand: an edge can be taken hold of again.
    await pull(edge(1, "out"), -4);
    await expect(trimReadout()).toHaveText("out 0:16 · plays 0:16");
    await page.keyboard.press("Escape");
    await expect(trimReadout()).toHaveCount(0);
  });

  test("the cursor's keys wait while an edge is held, and say so", async () => {
    await open([MARKED.title, HIGH.title]);
    await seek(10);
    await clip(1).focus();
    await pull(edge(1, "in"), 4);
    await expect(trimReadout()).toBeVisible();
    for (const key of [".", ",", "End", "Home"]) {
      await page.keyboard.press(key);
      await page.waitForTimeout(100);
      expect((await transport()).cursorSeconds, key).toBe(10);
    }
    await expect(said("Let go of the edge first, then move the cursor.")).toBeAttached();
    await expect(trimReadout()).toBeVisible();
    const trimmed = landed("POST", EDITS);
    await page.mouse.up();
    await trimmed;

    // Let go, they are the cursor's again, on the clock as it is now.
    const from = (await itemsOf())[0]!.inSeconds!;
    await seek(0);
    await page.keyboard.press(".");
    await expectCursorAt(32.3 - from);
  });

  test("a second finger takes hold of nothing while the first has an edge", async () => {
    await open([LOW.title, HIGH.title]);
    const [first] = await itemsOf();
    await call("post", `/v1/sets/${setId}/effects`, {
      setItemId: first!.id,
      kind: "filter",
      startSeconds: 2,
      durationSeconds: 4,
      params: { mode: "highpass", from: 0, to: 1 },
    });
    await openTimeline();
    // A finger takes hold of an effect that is selected already.
    await effectBody().click();

    await withFingers(async (fingers) => {
      const grip = await centreOf(edge(1, "out"));
      const one = { id: 1, x: grip.x - 48, y: grip.y };
      await fingers("touchStart", { ...one, x: grip.x });
      await fingers("touchMove", { ...one, x: grip.x - 20 });
      await fingers("touchMove", one);
      await expect(trimReadout()).toHaveText("out 0:14 · plays 0:14");

      const cursorAt = await ruler().getAttribute("aria-valuenow");
      const rulerBox = await boxOf(ruler());
      const others: readonly (readonly [string, Point])[] = [
        ["an edge of the next song", await centreOf(edge(2, "out"))],
        ["the ruler", { x: rulerBox.x + 240, y: rulerBox.y + rulerBox.height / 2 }],
        ["an effect", await centreOf(effectBody())],
      ];
      for (const [what, at] of others) {
        const two = { id: 2, ...at };
        await fingers("touchStart", one, two);
        await fingers("touchMove", one, { ...two, x: two.x + 20 });
        await fingers("touchMove", one, { ...two, x: two.x + 40 });
        await expect(trimReadout(), what).toHaveCount(1);
        await expect(trimReadout(), what).toHaveText("out 0:14 · plays 0:14");
        await expect(effectReadout(), what).toHaveCount(0);
        await fingers("touchEnd", two);
        expect(await ruler().getAttribute("aria-valuenow"), what).toBe(cursorAt);
        expect(sent, what).toEqual([]);
      }

      const saved = landed("POST", EDITS);
      await fingers("touchEnd", one);
      await saved;
    });
    await expect(total()).toHaveText("2 tracks · 0:34");
    expect(sent).toHaveLength(1);
  });

  test("nor while it has an effect or the cursor, and either can be taken after", async () => {
    await open([LOW.title, HIGH.title]);
    const [first] = await itemsOf();
    await call("post", `/v1/sets/${setId}/effects`, {
      setItemId: first!.id,
      kind: "filter",
      startSeconds: 2,
      durationSeconds: 4,
      params: { mode: "highpass", from: 0, to: 1 },
    });
    await openTimeline();
    await effectBody().click();

    await withFingers(async (fingers) => {
      const other = { id: 2, ...(await centreOf(edge(2, "out"))) };
      const tryOther = async (one: Point & { id: number }) => {
        await fingers("touchStart", one, other);
        await fingers("touchMove", one, { ...other, x: other.x - 32 });
        await expect(trimReadout()).toHaveCount(0);
        await fingers("touchEnd", other);
      };

      const effect = { id: 1, ...(await centreOf(effectBody())) };
      const carried = { ...effect, x: effect.x + 4 * PX_PER_SECOND };
      await fingers("touchStart", effect);
      await fingers("touchMove", { ...effect, x: effect.x + 16 });
      await fingers("touchMove", carried);
      await expect(effectReadout()).toBeVisible();
      await tryOther(carried);
      const moved = landed("POST", EDITS);
      await fingers("touchEnd", carried);
      await moved;

      const box = await boxOf(ruler());
      const cursor = { id: 1, x: box.x + 8 * PX_PER_SECOND, y: box.y + box.height / 2 };
      await fingers("touchStart", cursor);
      await expect(ruler()).toHaveAttribute("aria-valuenow", "8");
      await tryOther(cursor);
      await fingers("touchEnd", cursor);
      expect(sentTo("POST", EDITS)).toHaveLength(1);

      const saved = landed("POST", EDITS);
      await fingers("touchStart", other);
      await fingers("touchMove", { ...other, x: other.x - 20 });
      await fingers("touchMove", { ...other, x: other.x - 32 });
      await expect(trimReadout()).toBeVisible();
      await fingers("touchEnd", { ...other, x: other.x - 32 });
      await saved;
    });
  });

  test("an undo of an effect while it is held stays undone when it is let go", async () => {
    await open([LOW.title, HIGH.title]);
    await addEffects([1, 2, 8]);
    const grip = (side: string) => order().locator(`[data-effect-edge="${side}"]`);
    await effectBody().click();
    const changed = landed("POST", EDITS);
    await pull(grip("start"), 2);
    await page.mouse.up();
    await changed;
    expect(await storedEffects()).toEqual([[1, 4, 6]]);

    await pull(grip("end"), 2);
    await expect(effectReadout()).toBeVisible();
    const undone = landed("POST", EDITS);
    await undo();
    await undone;
    await expect(effectReadout()).toHaveCount(0);
    await expect(said("The set changed while this was held, so nothing was saved.")).toBeAttached();
    const edits = sentTo("POST", EDITS).length;
    await page.mouse.move(700, 600);
    await page.mouse.up();
    await page.waitForTimeout(500);
    expect(sentTo("POST", EDITS)).toHaveLength(edits);
    expect(await storedEffects()).toEqual([[1, 2, 8]]);

    // And it can be taken hold of again.
    await pull(grip("end"), 2);
    await expect(effectReadout()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(effectReadout()).toHaveCount(0);
  });

  for (const [what, count] of [
    ["several effects", 2],
    ["the edge of one", 1],
  ] as const) {
    test(`a drag of ${what} goes on when their song gets its row`, async () => {
      await open([LOW.title, HIGH.title]);
      await addEffects([1, 11, 2], [1, 15, 2]);
      let answer = () => undefined as void;
      const answered = new Promise<void>((resolve) => (answer = resolve));
      await page.route(
        (url) => EDITS.test(url.pathname),
        async (route) => {
          await answered;
          await route.continue();
        },
      );
      // The second half has no row until the server has answered.
      await seek(10);
      await clip(1).focus();
      await page.keyboard.press("s");
      await expect(clip(3)).toBeVisible();
      const pending = await itemAt(2).getAttribute("data-item");
      await effectBody().first().click();
      if (count === 2) {
        await effectBody().last().click({ modifiers: ["Shift"] });
        await pull(effectBody().first(), 2);
      } else {
        await pull(order().locator('[data-effect-edge="end"]').first(), 1);
      }
      await expect(effectReadout()).toBeVisible();

      answer();
      await expect.poll(() => itemAt(2).getAttribute("data-item")).not.toBe(pending);
      await expect(effectBody()).toHaveCount(2);
      await expect(effectReadout()).toBeVisible();
      await page.mouse.up();
      await expect
        .poll(storedEffects)
        .toEqual(count === 2 ? [[2, 13, 2], [2, 17, 2]] : [[2, 11, 3], [2, 15, 2]]);
      await expect(effectBody()).toHaveCount(2);
    });
  }

  test("Delete waits while a box is drawn over the effects, and while one is dragged", async () => {
    await open([LOW.title, HIGH.title]);
    await addEffects([1, 3, 3], [1, 9, 3]);
    await effectBody().first().click();
    await effectBody().last().click({ modifiers: ["Shift"] });

    const box = await boxOf(ruler());
    const { y } = await centreOf(effectBody().first());
    await page.mouse.move(box.x + 1 * PX_PER_SECOND, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 14 * PX_PER_SECOND, y + 4, { steps: 5 });
    await expect(page.getByTestId("selection-box")).toBeVisible();
    await page.keyboard.press("Delete");
    await expect(
      said("Let go of the selection box first, then remove the effects."),
    ).toBeAttached();
    await expect(effectBody()).toHaveCount(2);
    await page.mouse.up();

    await pull(effectBody().first(), 1);
    await page.keyboard.press("Delete");
    await expect(said("Let go of the effect first, then remove the effects.")).toBeAttached();
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect(sent).toEqual([]);

    // With nothing in hand it is what it was.
    const removed = landed("POST", EDITS);
    await page.keyboard.press("Delete");
    await removed;
    await expect(effectBody()).toHaveCount(0);
  });

  /* ------------------------------------------- several effects, and a split -- */

  test("moving effects to a song leaves the ones that are on it alone", async () => {
    await open([LOW.title, HIGH.title]);
    // The one on the second song is off the beat, and the first ends its own.
    await addEffects([1, 14, 6], [2, 3.25, 4]);
    await effectBody().last().click();
    await effectBody().first().click({ modifiers: ["Shift"] });
    await effectBody().first().click({ button: "right" });
    const moved = landed("POST", EDITS);
    await menuItem(new RegExp(`^Move to ${HIGH.title}`)).click();
    await moved;
    await expect(said(`Filter moved to ${HIGH.title}.`)).toBeAttached();
    expect(await storedEffects()).toEqual([[2, 3.25, 4], [2, 14, 6]]);
    expect(sentTo("POST", EDITS)).toHaveLength(1);

    await undo();
    await expect.poll(storedEffects).toEqual([[1, 14, 6], [2, 3.25, 4]]);
  });

  test("a song of unknown length is cut only where nothing after it moves", async () => {
    // It is drawn as long as the others are, which is twenty seconds.
    await open([LOW.title, UNKNOWN_LENGTH_TRACK.title, HIGH.title]);
    await expect(total()).toHaveText(/1:00/);
    await clip(1).focus();
    await seek(35);
    await page.keyboard.press("s");
    await expect(
      said("Move the cursor to 0:30 or earlier, or set where the song goes out first."),
    ).toBeAttached();
    expect(sent).toEqual([]);

    const startOf = async (position: number) =>
      (await boxOf(itemAt(position).locator("[data-clip-body]"))).x;
    const before = await startOf(3);
    await seek(29);
    const split = landed("POST", EDITS);
    await page.keyboard.press("s");
    await split;
    await expect(clip(4)).toBeVisible();
    expect(await startOf(4)).toBeCloseTo(before, 0);
    await expect(total()).toHaveText(/1:00/);
  });

  /* --------------------------------------------------------------- cues -- */

  test("back, while the set is playing, goes past the cue it has just been taken to", async () => {
    await open([MARKED.title, HIGH.title]);
    await page.evaluate(
      async (path) => (await import(path)).usePlayback.getState().playFrom(64),
      PLAYBACK,
    );
    await expect.poll(async () => (await transport()).status).toBe("playing");
    await ruler().focus();
    /** Playing on from there, and so past it already. */
    const expectPlayingFrom = (seconds: number) =>
      expect(async () => {
        const { status, positionSeconds } = await transport();
        expect(status).toBe("playing");
        expect(positionSeconds).toBeGreaterThan(seconds + 0.2);
        expect(positionSeconds).toBeLessThan(seconds + 1);
      }).toPass({ intervals: [20] });
    await page.keyboard.press(",");
    await expectPlayingFrom(61.05);
    await page.keyboard.press(",");
    await expectPlayingFrom(32.3);
    await page.keyboard.press(",");
    await expectPlayingFrom(0.3);
    await page.evaluate(
      async (path) => (await import(path)).usePlayback.getState().stop(),
      PLAYBACK,
    );
  });

  test("the arrow keys get to every cue in the menu, and to why it cannot be gone to", async () => {
    await open([MARKED.title, HIGH.title], { 1: { inSeconds: 40, outSeconds: null } });
    const openCues = async () => {
      await clip(1).focus();
      await page.keyboard.press("Shift+F10");
      await menuItem("Go out at a cue").focus();
      await page.keyboard.press("ArrowRight");
    };
    await openCues();
    const reason = "it comes in after this";
    await expect(menuItem("Go out at cue 1")).toBeFocused();
    await expect(menuItem("Go out at cue 1")).toBeDisabled();
    await expect(menuItem("Go out at cue 1")).toHaveAccessibleDescription(new RegExp(reason));
    await page.keyboard.press("ArrowDown");
    await expect(menuItem("Go out at cue 2, Drop")).toBeFocused();

    // Chosen, it says why and stays for another.
    await page.keyboard.press("Enter");
    await expect(
      said(`${MARKED.title} was not trimmed to cue 2, Drop: ${reason}.`),
    ).toBeAttached();
    await expect(menuItem("Go out at cue 2, Drop")).toBeFocused();
    expect(sent).toEqual([]);

    await page.keyboard.press("ArrowDown");
    await expect(menuItem("Go out at cue 4")).toBeFocused();
    const saved = landed("POST", EDITS);
    await page.keyboard.press("Enter");
    await saved;
    await expect(page.getByRole("menu")).toHaveCount(0);
    expect((await itemsOf())[0]).toMatchObject({ inSeconds: 40, outSeconds: 61.05 });

    // With none that it can go to, the first is still there to land on.
    await open([MARKED.title, HIGH.title], { 1: { inSeconds: 100, outSeconds: null } });
    await openCues();
    await expect(menuItem("Go out at cue 1")).toBeFocused();
    await page.keyboard.press("End");
    await expect(menuItem("Go out at cue 5, Way out")).toBeFocused();
    await expect(menuItem("Go out at cue 5, Way out")).toBeDisabled();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    expect(sent).toEqual([]);
  });

  /* ---------------------------------------------------------- inspector -- */

  test("the Out field takes the length it shows, when that was rounded down", async () => {
    await open([LOW.title, HIGH.title], { 1: { inSeconds: null, outSeconds: 16 } });
    // As it is once the file has been played and its real length is known.
    await page.evaluate(async (path) => {
      const { useWorkspace } = await import(path);
      useWorkspace.setState(({ tracks }: { tracks: { title: string }[] }) => ({
        tracks: tracks.map((track) =>
          track.title === "Low Road" ? { ...track, durationSeconds: 20.04 } : track,
        ),
      }));
    }, WORKSPACE);
    await clip(1).click();
    const out = inspector().getByRole("textbox", { name: "Goes out at" });
    await expect(inspector().getByText("plays 0:16 of 0:20")).toBeVisible();
    const whole = landed("POST", EDITS);
    await out.fill("0:20");
    await out.press("Enter");
    await whole;
    // To its end, and not to a time four hundredths before it.
    expect((await itemsOf())[0]!.outSeconds).toBeNull();
  });

  /* --------------------------------------------------------------- keys -- */

  test("Home and End move the cursor from a clip, and not from a row of chips", async () => {
    await open([LOW.title, HIGH.title]);
    await clip(1).click();
    await expect(clip(1)).toBeFocused();
    await page.keyboard.press("End");
    await expectCursorAt(40);
    await expect(clip(1)).toBeFocused();
    await page.keyboard.press("Home");
    await expectCursorAt(0);

    await order().getByRole("button", { name: `Actions for ${LOW.title}` }).focus();
    await page.keyboard.press("End");
    await expectCursorAt(40);

    // The chips go to their own ends, and a field to the ends of its text.
    const chips = page.getByRole("toolbar").first().getByRole("button");
    await chips.first().focus();
    await page.keyboard.press("End");
    await expect(chips.last()).toBeFocused();
    await page.keyboard.press("Home");
    await expect(chips.first()).toBeFocused();
    await clip(1).click();
    await inspector().getByRole("textbox", { name: "Goes out at" }).focus();
    await page.keyboard.press("Home");
    await page.waitForTimeout(200);
    await expectCursorAt(40);
  });

  test("? shows the keys in every view, and not to somebody who is typing", async () => {
    await open([LOW.title, HIGH.title]);
    const expectReference = async () => {
      await page.keyboard.press("?");
      await expect(reference()).toHaveCount(1);
      await expect(reference()).toBeFocused();
      await expect(reference()).toContainText("Take the cursor to the start or the end of the set");
      await page.keyboard.press("Escape");
      await expect(reference()).toHaveCount(0);
    };
    await clip(1).click();
    await expectReference();

    await clip(1).click();
    const out = inspector().getByRole("textbox", { name: "Goes out at" });
    await out.focus();
    await page.keyboard.press("?");
    await expect(out).toHaveValue(/\?/);
    await expect(reference()).toHaveCount(0);
    await page.keyboard.press("Escape");

    await view("List").click();
    const list = page.getByRole("grid", { name: "Set list, Friday" });
    await list.locator("tbody tr").first().focus();
    await expectReference();

    // The command palette has it too, with no canvas there to offer it.
    // Its key goes by the platform the page is told it is on, not by this one.
    const isApple = await page.evaluate(() =>
      /mac|iphone|ipad|ipod/i.test(
        (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
          ?.platform ?? navigator.platform,
      ),
    );
    await page.keyboard.press(isApple ? "Meta+k" : "Control+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.getByRole("searchbox", { name: /search commands/i }).fill("Show keys");
    await palette.getByRole("menuitem", { name: /^Show keys and gestures/ }).click();
    await expect(palette).toHaveCount(0);
    await expect(reference()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(reference()).toHaveCount(0);

    // In the booth, Escape closes what is open there and not the booth.
    await page.getByRole("button", { name: "Open booth view" }).click();
    const booth = page.getByRole("region", { name: /^Booth view/ });
    await expect(booth).toBeVisible();
    await expectReference();
    await expect(booth).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(booth).toHaveCount(0);

    // One, and not two, where the canvas has a button for it.
    await view("Graph").click();
    await expect(page.locator(".react-flow")).toBeVisible();
    await expectReference();
  });

  test("a mix with no length is drawn as none, so the first press makes it one bar", async () => {
    await open([LOW.title, HIGH.title]);
    const { id } = await call<{ id: string }>("post", "/v1/transitions", {
      fromTrackId: trackIds.get(LOW.title),
      toTrackId: trackIds.get(HIGH.title),
      technique: "blend",
      tags: [],
    });
    await openTimeline();
    await expect(total()).toHaveText("2 tracks · 0:40");
    const [one, two] = await Promise.all(
      [1, 2].map((at) => boxOf(itemAt(at).locator("[data-clip-body]"))),
    );
    expect(two!.x).toBeCloseTo(one!.x + one!.width, 0);
    const mix = order().locator('[data-mix="0"] [data-mix-body]');
    await mix.focus();
    await page.keyboard.press("ArrowRight");
    await expect(mix).toHaveAccessibleName(/, 1 bar$/);
    await expect(total()).toHaveText("2 tracks · 0:38");
    expect((await page.request.delete(`/v1/transitions/${id}`)).ok()).toBe(true);
  });
});
