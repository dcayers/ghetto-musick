import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";

import { AUDIO_TRACKS, swapInAudioLibrary } from "./fixture-library.js";

/**
 * The Timeline's cursor: where Play starts, what the keys move, and what a
 * drag snaps to.
 *
 * Two sets over the same two songs, twenty seconds each at 120 BPM, mixed
 * over two bars, which is four seconds. Friday is both songs once: Low Road
 * from 0:00, High Road from 0:16, and the end at 0:36. Saturday is the pair of
 * them six times, which is wider than the window. Where a pointer or a key
 * takes the cursor, and what wins over what in a snap, is unit-tested in
 * `apps/web/src/lib/timeline-*.test.ts`; these steps check that a gesture
 * reaches Play, the saved effects, and the screen.
 */

const ACCOUNT = {
  name: "Cursor Mover",
  email: `e2e-cursor-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const [LOW, HIGH] = AUDIO_TRACKS;

/** As close as the timeline goes, where a beat of these songs is four pixels. */
const PX_PER_SECOND = 8;

const EFFECTS = /^\/v1\/sets\/[^/]+\/effects$/;
const EFFECT = /^\/v1\/sets\/[^/]+\/effects\/[^/]+$/;

const PLAYBACK = "/src/state/playback.ts";

const isTo = (request: Request, method: string, path: RegExp) =>
  request.method() === method && path.test(new URL(request.url()).pathname);

test.describe.configure({ mode: "serial" });

test.describe("the Timeline's cursor", () => {
  let context: BrowserContext;
  let page: Page;
  let restoreLibrary: () => void = () => undefined;
  const consoleErrors: string[] = [];

  const order = () => page.getByRole("list", { name: "Running order" });
  const song = (title: string) =>
    order()
      .getByRole("button", { name: new RegExp(`^Position \\d+ of \\d+, ${title} by`) })
      .first();
  const effect = (name: string) =>
    order().getByRole("button", { name: new RegExp(`^${name.replace(/[.½]/g, "\\$&")}`) });
  const chip = (kind: string) =>
    page
      .getByRole("toolbar", { name: "Effects" })
      .getByRole("button", { name: kind, exact: true });
  const mix = () =>
    order()
      .getByRole("button", { name: new RegExp(` from ${LOW.title} to ${HIGH.title}`) })
      .first();
  const ruler = () => page.getByTestId("time-ruler");
  const cursor = () => page.getByTestId("timeline-cursor");
  const playhead = () => page.getByTestId("timeline-playhead");
  const guide = () => page.getByTestId("snap-guide");
  const readout = () => page.getByTestId("effect-readout");
  const strip = () => page.getByRole("region", { name: "Playback" });
  const view = (name: "Graph" | "Timeline" | "List") => page.getByRole("radio", { name });
  const said = (text: string | RegExp) => page.getByText(text).first();
  const undo = () => page.keyboard.press("ControlOrMeta+z");
  const landed = (method: string, path: RegExp) =>
    page.waitForResponse((response) => isTo(response.request(), method, path) && response.ok());

  const transport = () =>
    page.evaluate(async (path) => {
      const { usePlayback } = await import(path);
      const { status, positionSeconds, cursorSeconds } = usePlayback.getState();
      return { status, positionSeconds, cursorSeconds } as {
        status: string;
        positionSeconds: number;
        cursorSeconds: number;
      };
    }, PLAYBACK);
  /** Waits for the transport to be like this, the place to within a second and a half after it. */
  const expectTransport = (status: string, from: number, within = 1.5) =>
    expect(async () => {
      const now = await transport();
      expect(now.status).toBe(status);
      expect(now.positionSeconds).toBeGreaterThanOrEqual(from - 0.01);
      expect(now.positionSeconds).toBeLessThan(from + within);
    }).toPass({ timeout: 5_000 });

  /** The point this many seconds along the ruler. */
  const onRuler = async (seconds: number) => {
    const box = (await ruler().boundingBox())!;
    return { x: box.x + seconds * PX_PER_SECOND, y: box.y + box.height / 2 };
  };
  /** Presses the ruler this many seconds along. Exactly there, between the beats, with Alt. */
  const place = async (seconds: number, isFree = false) => {
    const { x, y } = await onRuler(seconds);
    if (isFree) await page.keyboard.down("Alt");
    await page.mouse.click(x, y);
    if (isFree) await page.keyboard.up("Alt");
  };
  const centreOf = async (target: Locator) => {
    const box = (await target.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  /** Carries a chip to here and leaves it held. */
  const carryChip = async (kind: string, to: { x: number; y: number }, isShift = false) => {
    const from = await centreOf(chip(kind));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 20, from.y + 5, { steps: 3 });
    // Not before: Chrome takes a press with Shift for a selection of text.
    if (isShift) await page.keyboard.down("Shift");
    // An automated drag speaks once per move, and only of the element entered
    // when that changed, so the last move has to stay on the same one.
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.move(to.x + 1, to.y);
  };
  /** Takes the effects off again, so that each step starts with none. */
  const undoUntilNone = async () => {
    await expect(async () => {
      if ((await order().locator("[data-effect]").count()) > 0) await undo();
      await expect(order().locator("[data-effect]")).toHaveCount(0, { timeout: 500 });
    }).toPass();
  };

  const zoomIn = async () => {
    const closer = page.getByRole("button", { name: "Zoom in (+)" });
    await expect(async () => {
      if (await closer.isEnabled()) await closer.click();
      await expect(closer).toBeDisabled({ timeout: 100 });
    }).toPass();
  };
  const openSet = async (from: string, to: string) => {
    await page.getByRole("button", { name: `${from} — switch set` }).click();
    await page.getByRole("menuitemradio", { name: new RegExp(`^${to}`) }).click();
    await expect(page.getByRole("button", { name: `${to} — switch set` })).toBeVisible();
    await expect(song(LOW.title)).toBeVisible();
  };
  const scroller = () => page.getByTestId("timeline-scroller");
  const scrolledTo = () => scroller().evaluate((element) => element.scrollLeft);

  async function call<T>(
    method: "get" | "post" | "patch",
    path: string,
    data?: unknown,
  ): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");
    restoreLibrary = swapInAudioLibrary(root);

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

    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await expect(page.getByRole("button", { name: /create a graph/i })).toBeVisible();

    const graph = await call<{ id: string }>("post", "/v1/graphs", { name: "Roads" });
    await call("post", "/v1/imports/serato", {});
    const { items: tracks } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    const idOf = (title: string) => tracks.find((track) => track.title === title)!.id;
    const [low, high] = [idOf(LOW.title), idOf(HIGH.title)];
    await call("post", `/v1/graphs/${graph.id}/nodes/batch`, {
      nodes: [
        { trackId: low, x: 0, y: 0 },
        { trackId: high, x: 560, y: 120 },
      ],
    });
    const transition = await call<{ id: string }>("post", "/v1/transitions", {
      fromTrackId: low,
      toTrackId: high,
      technique: "blend",
      tags: [],
    });
    await call("patch", `/v1/transitions/${transition.id}`, { bars: 2 });
    for (const [name, times] of [["Saturday", 6], ["Friday", 1]] as const) {
      const { id } = await call<{ id: string }>("post", "/v1/sets", { name });
      for (const trackId of Array.from({ length: times }, () => [low, high]).flat()) {
        await call("post", `/v1/sets/${id}/items`, { trackId });
      }
    }
    await page.reload();
    await view("Timeline").click();
    await expect(song(LOW.title)).toBeVisible();
    // Whichever of the two it opened.
    if (!(await page.getByRole("button", { name: "Friday — switch set" }).isVisible())) {
      await openSet("Saturday", "Friday");
    }
    await zoomIn();
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  test("a press on the ruler places it, silently, and it stays through another view", async () => {
    await expect(cursor()).toHaveText("0:00");
    // Off the beat by a tenth of a second or so, to see it pulled on.
    await place(10.1);
    await expect(cursor()).toHaveText("0:10");
    await expect(ruler()).toHaveAttribute("aria-valuetext", `0:10, in ${LOW.title}`);
    expect(await transport()).toEqual({ status: "stopped", positionSeconds: 10, cursorSeconds: 10 });
    // Down the ruler and every lane.
    const line = (await cursor().boundingBox())!;
    expect(Math.abs(line.x - (await onRuler(10)).x)).toBeLessThanOrEqual(1);
    expect(line.y).toBeLessThanOrEqual((await ruler().boundingBox())!.y + 1);

    await view("Graph").click();
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
    await view("Timeline").click();
    await expect(cursor()).toHaveText("0:10");
  });

  test("Space plays from the cursor and pauses, and Stop goes back to it", async () => {
    await page.keyboard.press("Space");
    await expectTransport("playing", 10);
    await expect(playhead()).toBeVisible();
    await expect(cursor()).toHaveCount(0);

    await page.keyboard.press("Space");
    await expect.poll(async () => (await transport()).status).toBe("paused");
    await expect(playhead()).toBeVisible();

    // The press leaves the keyboard free for the next one.
    await strip().getByRole("button", { name: "Stop playback" }).click();
    await expect(cursor()).toHaveText("0:10");
    await page.keyboard.press("Space");
    await expectTransport("playing", 10);
    await strip().getByRole("button", { name: "Stop playback" }).click();

    // Stop again is the start of the set.
    await strip().getByRole("button", { name: "Back to the start" }).click();
    await expect(cursor()).toHaveText("0:00");
  });

  test("dragging along the ruler scrubs, silently while stopped and as a seek while playing", async () => {
    const from = await onRuler(4);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((await onRuler(12)).x, from.y, { steps: 6 });
    await expect(cursor()).toHaveText("0:12");
    expect((await transport()).status).toBe("stopped");
    await page.mouse.move((await onRuler(18)).x, from.y, { steps: 3 });
    await page.mouse.up();
    await expect(cursor()).toHaveText("0:18");
    expect(await transport()).toMatchObject({ status: "stopped", cursorSeconds: 18 });

    // Escape leaves it where it was.
    await page.mouse.move((await onRuler(18)).x, from.y);
    await page.mouse.down();
    await page.mouse.move((await onRuler(6)).x, from.y, { steps: 3 });
    await expect(cursor()).toHaveText("0:06");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(cursor()).toHaveText("0:18");

    await page.keyboard.press("Space");
    await expectTransport("playing", 18);
    await place(5);
    await expectTransport("playing", 5);
    await strip().getByRole("button", { name: "Stop playback" }).click();
  });

  test("the arrow keys, Home and End move it, and say where it is", async () => {
    await place(10);
    await ruler().focus();
    await page.keyboard.press("ArrowRight");
    await expect(cursor()).toHaveText("0:10.5");
    await expect(said(`Cursor at 0:10.5, in ${LOW.title}.`)).toBeAttached();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(cursor()).toHaveText("0:09.5");
    await page.keyboard.press("End");
    await expect(cursor()).toHaveText("0:36");
    await page.keyboard.press("Home");
    await expect(cursor()).toHaveText("0:00");

    // The ground behind the clips has the same keys, and a clip has its own.
    const lanes = (await order().boundingBox())!;
    await page.mouse.click((await onRuler(50)).x, lanes.y + 10);
    await page.keyboard.press("ArrowRight");
    await expect(cursor()).toHaveText("0:00.5");
  });

  test("Space is left to what already uses it, and Shift+Space plays what is selected", async () => {
    await page.getByRole("button", { name: /^search/i }).first().click();
    const search = page.getByRole("searchbox", { name: /search tracks/i });
    await search.focus();
    await page.keyboard.type("low road");
    await expect(search).toHaveValue("low road");
    await search.fill("");
    expect((await transport()).status).toBe("stopped");

    // A button that has the focus by keyboard is pressed by it.
    await page.getByRole("button", { name: "Zoom out (−)" }).focus();
    await page.keyboard.press("Space");
    await expect(page.getByRole("button", { name: "Zoom in (+)" })).toBeEnabled();
    expect((await transport()).status).toBe("stopped");
    await zoomIn();

    // On a clip that is selected it would only select it again, so it plays.
    await song(HIGH.title).click();
    await page.keyboard.press("Shift+Space");
    await expectTransport("playing", 16);
    await page.keyboard.press("Space");
    await expect.poll(async () => (await transport()).status).toBe("paused");

    // Four bars before the mix, which is at 0:16.
    await mix().click();
    await page.keyboard.press("Shift+Space");
    await expectTransport("playing", 8);
    await strip().getByRole("button", { name: "Stop playback" }).click();
  });

  test("Space plays in the Graph too, where the canvas has other uses for it", async () => {
    await place(3);
    await view("Graph").click();
    const node = page.locator(".react-flow__node").filter({ hasText: LOW.title });
    await node.click();
    await page.keyboard.press("Space");
    await expectTransport("playing", 3);
    await page.keyboard.press("Space");
    await expect.poll(async () => (await transport()).status).toBe("paused");
    await strip().getByRole("button", { name: "Stop playback" }).click();
    await view("Timeline").click();
    await expect(cursor()).toHaveText("0:03");
  });

  test("a chip pressed adds its effect at the cursor, and so does the song's menu", async () => {
    await place(5.25, true);
    await expect(cursor()).toHaveText("0:05.3");
    await song(LOW.title).click();
    let added = landed("POST", EFFECTS);
    await chip("Echo").click();
    await added;
    await expect(order().locator("[data-effect]")).toHaveCount(1);
    const box = (await order().locator("[data-effect]").boundingBox())!;
    expect(Math.abs(box.x - (await onRuler(5.25)).x)).toBeLessThanOrEqual(1.5);
    await undoUntilNone();

    // The cursor is not over this one, so it goes where the song comes in.
    added = landed("POST", EFFECTS);
    await song(HIGH.title).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Add an effect" }).click();
    await page.getByRole("menuitem", { name: "Filter" }).click();
    await added;
    await expect(effect(`Filter: High-pass closing, on ${HIGH.title} at 0:00`)).toBeVisible();
    await undoUntilNone();
  });

  test("an effect's edge snaps to the cursor and to the start of the mix, and Alt lets go", async () => {
    await place(2, false);
    await song(LOW.title).click();
    let saved = landed("POST", EFFECTS);
    await chip("Filter").click();
    await saved;
    // Between two beats, where only the cursor can hold it.
    await place(10.25, true);

    const edge = page.locator('[data-effect-edge="end"]');
    const from = await centreOf(edge);
    const end = (await onRuler(18)).x;
    const carryTo = async (seconds: number) =>
      page.mouse.move(from.x + (await onRuler(seconds)).x - end, from.y, { steps: 6 });
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await carryTo(10.5);
    await expect(readout()).toContainText("at the cursor");
    await expect(guide()).toHaveAttribute("data-snap", "at the cursor");
    const line = (await guide().boundingBox())!;
    expect(Math.abs(line.x - (await onRuler(10.25)).x)).toBeLessThanOrEqual(1.5);

    await carryTo(16.2);
    await expect(guide()).toHaveAttribute("data-snap", "start of the mix");
    await expect(readout()).toContainText("start of the mix");

    await page.keyboard.down("Alt");
    await carryTo(16.3);
    await expect(guide()).toHaveCount(0);
    await page.keyboard.up("Alt");

    await carryTo(16.2);
    await expect(guide()).toHaveCount(1);
    saved = landed("PATCH", EFFECT);
    await page.mouse.up();
    await saved;
    await expect(guide()).toHaveCount(0);
    await expect(
      effect(`Filter: High-pass closing, on ${LOW.title} at 0:02, 7 bars`),
    ).toBeVisible();
    await undoUntilNone();
  });

  test("a clip's edge and a mix's edge snap to the cursor too", async () => {
    await place(10.25, true);
    await song(LOW.title).click();
    const pull = async (edge: Locator, seconds: number) => {
      const from = await centreOf(edge);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + seconds * PX_PER_SECOND, from.y, { steps: 6 });
    };
    await pull(order().locator('[data-trim-edge="out"]').first(), -9.6);
    await expect(page.getByTestId("trim-readout")).toHaveText(
      "out 0:10.3 · plays 0:10.3 · at the cursor",
    );
    await expect(guide()).toHaveAttribute("data-snap", "at the cursor");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(guide()).toHaveCount(0);

    // A mix is whole bars long, so it can only come near.
    await pull(order().locator('[data-mix-edge="start"]').first(), -5.6);
    await expect(page.getByTestId("mix-length")).toHaveText(/5 bars.* · nearest bar to the cursor$/);
    await expect(guide()).toHaveCount(1);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(guide()).toHaveCount(0);
  });

  test("an effect dropped on a mix covers all of it, on the song going out, or with Shift on the one coming in", async () => {
    const at = await centreOf(mix());
    await carryChip("Filter", at);
    await expect(readout()).toContainText("over the mix");
    let added = landed("POST", EFFECTS);
    await page.mouse.up();
    await added;
    // Four seconds, up to where Low Road goes out.
    await expect(
      effect(`Filter: High-pass closing, on ${LOW.title} at 0:16, 2 bars`),
    ).toBeVisible();
    await undoUntilNone();

    await carryChip("Filter", at, true);
    added = landed("POST", EFFECTS);
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await added;
    await expect(
      effect(`Filter: High-pass closing, on ${HIGH.title} at 0:00, 2 bars`),
    ).toBeVisible();
    await undoUntilNone();
  });

  test("the mix's own menu does the same by keyboard", async () => {
    await order()
      .getByRole("button", { name: new RegExp(`technique.*${LOW.title} to ${HIGH.title}`, "i") })
      .first()
      .focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: `Add an effect to ${HIGH.title}` }).focus();
    await page.keyboard.press("ArrowRight");
    const reverb = page.getByRole("menuitem", { name: "Reverb", exact: true });
    await expect(reverb).toBeVisible();
    await reverb.focus();
    const added = landed("POST", EFFECTS);
    await page.keyboard.press("Enter");
    await added;
    await expect(
      order().getByRole("button", { name: new RegExp(`^Reverb.* on ${HIGH.title} at 0:00, 2 bars`) }),
    ).toBeVisible();
    await undoUntilNone();
  });

  test("each set keeps its cursor, its zoom and the stretch on screen", async () => {
    await place(7);
    await openSet("Friday", "Saturday");
    await expect(cursor()).toHaveText("0:00");
    // The whole of it, until a zoom is chosen for it.
    await expect(page.getByRole("button", { name: "Zoom in (+)" })).toBeEnabled();
    await zoomIn();
    await scroller().evaluate((element) => (element.scrollLeft = 500));
    await expect.poll(scrolledTo).toBe(500);

    await openSet("Saturday", "Friday");
    await expect(cursor()).toHaveText("0:07");
    await expect(page.getByRole("button", { name: "Zoom in (+)" })).toBeDisabled();

    await openSet("Friday", "Saturday");
    await expect.poll(scrolledTo).toBe(500);
    await view("List").click();
    await expect(page.getByRole("grid", { name: "Set list, Saturday" })).toBeVisible();
    await view("Timeline").click();
    await expect.poll(scrolledTo).toBe(500);
    await expect(page.getByRole("button", { name: "Zoom in (+)" })).toBeDisabled();
  });

  test("the view goes along with the playhead, until the DJ scrolls away", async () => {
    const follow = page.getByRole("button", { name: "Follow the playhead" });
    await expect(follow).toHaveAttribute("aria-pressed", "true");
    await scroller().evaluate((element) => (element.scrollLeft = 0));
    // Two seconds short of the right edge of the window.
    const box = (await scroller().boundingBox())!;
    const start = (await onRuler(0)).x;
    const edge = Math.floor((box.x + box.width - start) / PX_PER_SECOND);
    await place(edge - 2);
    await page.keyboard.press("Space");
    await expect.poll(scrolledTo, { timeout: 10_000 }).toBeGreaterThan(100);
    await expect(playhead()).toBeInViewport();

    // Away by hand, and it stays there.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(-3000, 0);
    await expect.poll(scrolledTo).toBe(0);
    await expect(follow).toHaveAttribute("aria-pressed", "false");
    await page.waitForTimeout(600);
    expect(await scrolledTo()).toBe(0);

    await follow.click();
    await expect(follow).toHaveAttribute("aria-pressed", "true");
    await expect.poll(scrolledTo).toBeGreaterThan(100);
    await strip().getByRole("button", { name: "Stop playback" }).click();
  });

  test("an edit keeps the cursor on its music, and the view on the edit", async () => {
    // Late in the set, where the start of it is out of sight.
    await scroller().evaluate((element) => (element.scrollLeft = element.scrollWidth));
    const last = (await onRuler(0)).x;
    const box = (await scroller().boundingBox())!;
    const inSight = Math.ceil((box.x + box.width / 2 - last) / PX_PER_SECOND);
    await place(inSight);
    await scroller().evaluate((element) => (element.scrollLeft = 0));

    // Low Road comes in two seconds later in itself, so everything after it is
    // two seconds sooner on the clock.
    await song(LOW.title).click();
    const from = await centreOf(order().locator('[data-trim-edge="in"]').first());
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 2 * PX_PER_SECOND, from.y, { steps: 6 });
    await expect(page.getByTestId("trim-readout")).toHaveText("in 0:02 · plays 0:18");
    const saved = landed("PATCH", /^\/v1\/sets\/[^/]+\/items\/[^/]+$/);
    await page.mouse.up();
    await saved;
    await expect.poll(async () => (await transport()).cursorSeconds).toBe(inSight - 2);
    expect(await scrolledTo()).toBeLessThan(50);
    await undo();
  });

  test("nothing went wrong on the way", () => {
    expect(consoleErrors).toEqual([]);
  });
});
