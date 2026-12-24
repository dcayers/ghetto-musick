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
 * What the Timeline does when something else happens at the same time: the set
 * changes under an edge that is held, a menu closes over what it took away, a
 * key repeats, a second finger comes down.
 *
 * Every step opens a set of its own, so none of them rests on the one before.
 * The songs are twenty seconds each at 120 BPM, where a bar is two seconds.
 */

const ACCOUNT = {
  name: "Two hands",
  email: `e2e-timeline-fixes-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const [LOW, HIGH] = AUDIO_TRACKS;

/** As close as the timeline goes, where a beat of these songs is four pixels. */
const PX_PER_SECOND = 8;

const SET_ITEMS = /^\/v1\/sets\/[^/]+\/items$/;
const SET_ITEM = /^\/v1\/sets\/[^/]+\/items\/[^/]+$/;
const REORDER = /^\/v1\/sets\/[^/]+\/items\/reorder$/;
const EFFECT = /^\/v1\/sets\/[^/]+\/effects\/[^/]+$/;
const TRANSITIONS = /^\/v1\/transitions$/;
const TRANSITION = /^\/v1\/transitions\/[^/]+$/;
const VERSION = /^\/v1\/sets\/[^/]+\/versions\/\d+$/;

const PLAYBACK = "/src/state/playback.ts";
const WORKSPACE = "/src/state/workspace.ts";
const ACTIVE_SET = "/src/lib/active-set.ts";

const pathOf = (request: Request) => new URL(request.url()).pathname;
const isTo = (request: Request, method: string, path: RegExp) =>
  request.method() === method && path.test(pathOf(request));

interface Point {
  readonly x: number;
  readonly y: number;
}

test.describe("the timeline while something else happens", () => {
  let context: BrowserContext;
  let page: Page;
  let setId: string;
  let trackIds: ReadonlyMap<string, string>;
  let restoreLibrary: () => void = () => undefined;
  const consoleErrors: string[] = [];
  /** Every edit sent, as its method and path, so a gesture can be held to one. */
  const sent: { readonly method: string; readonly path: string; readonly body: unknown }[] = [];
  const sentTo = (method: string, path: RegExp) =>
    sent.filter((request) => request.method === method && path.test(request.path));

  const order = () => page.getByRole("list", { name: "Running order" });
  const clip = (position: number) =>
    order().getByRole("button", { name: new RegExp(`^Position ${position} of \\d+, `) });
  const itemAt = (position: number) => order().locator("li[data-item]").nth(position - 1);
  const edge = (position: number, side: "in" | "out") =>
    itemAt(position).locator(`[data-trim-edge="${side}"]`);
  const mixEdge = (position: number, side: "start" | "end") =>
    order().locator(`[data-mix="${position}"] [data-mix-edge="${side}"]`);
  const effect = () => order().locator("[data-effect]");
  const effectBody = () => order().locator("[data-effect-body]");
  const readout = () => page.getByTestId("trim-readout");
  const total = () => page.getByTestId("set-total");
  const ruler = () => page.getByTestId("time-ruler");
  const scroller = () => page.getByTestId("timeline-scroller");
  const said = (text: string | RegExp) => page.getByText(text).first();
  const undo = () => page.keyboard.press("ControlOrMeta+z");
  /** By what it says. Its key is in its name as well, after that. */
  const menuItem = (text: string) => page.getByRole("menuitem", { name: new RegExp(`^${text}`) });
  const inspector = () =>
    page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Inspector", exact: true }) });

  const landed = (method: string, path: RegExp) =>
    page.waitForResponse((response) => isTo(response.request(), method, path) && response.ok());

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

  /** That nothing is held any more: a key that does nothing during a drag works. */
  const expectZoomToWork = async () => {
    const width = async () => (await boxOf(clip(1))).width;
    const before = await width();
    await page.keyboard.press("-");
    await expect.poll(width).toBeLessThan(before - 5);
    await page.keyboard.press("+");
    await expect.poll(width).toBeCloseTo(before, 0);
  };

  /** What has the focus, by what it is called or what is written on it. */
  const focused = () =>
    page.evaluate(() => {
      const { activeElement } = document;
      if (activeElement === null || activeElement === document.body) return "nothing";
      return activeElement.getAttribute("aria-label") ?? activeElement.textContent ?? "";
    });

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

  const addMix = async (from: string, to: string, bars: number) => {
    const { id } = await call<{ id: string }>("post", "/v1/transitions", {
      fromTrackId: trackIds.get(from),
      toTrackId: trackIds.get(to),
      technique: "blend",
      tags: [],
    });
    await call("patch", `/v1/transitions/${id}`, { bars });
    return id;
  };
  const removeMix = async (id: string) => {
    expect((await page.request.delete(`/v1/transitions/${id}`)).ok()).toBe(true);
  };

  const zoomIn = async () => {
    const closer = page.getByRole("button", { name: "Zoom in (+)" });
    await expect(async () => {
      if (await closer.isEnabled()) await closer.click();
      await expect(closer).toBeDisabled({ timeout: 100 });
    }).toPass();
  };

  /** A new set of these songs. */
  const makeSet = async (titles: readonly string[]) => {
    setId = (await call<{ id: string }>("post", "/v1/sets", { name: "Friday" })).id;
    for (const title of titles) {
      await call("post", `/v1/sets/${setId}/items`, { trackId: trackIds.get(title) });
    }
  };
  /** Opens it from the server, as close as the timeline goes. */
  const openTimeline = async () => {
    await page.evaluate(
      async ([path, id]) => (await import(path)).rememberActiveSet(id),
      [ACTIVE_SET, setId] as const,
    );
    await page.reload();
    await page.getByRole("radio", { name: "Timeline" }).click();
    await expect(clip(1)).toBeVisible();
    await zoomIn();
    sent.length = 0;
  };
  const open = async (...titles: readonly string[]) => {
    await makeSet(titles);
    await openTimeline();
  };

  /** By the library and the button over the timeline, which puts it at the end. */
  const addSong = async (title: string) => {
    await page
      .getByRole("grid", { name: "Tracks" })
      .getByRole("row", { name: new RegExp(`^${title} by`) })
      .click();
    await page.getByRole("button", { name: `Add ${title} to the set`, exact: true }).click();
  };

  const addEffect = (setItemId: string, startSeconds: number) =>
    call("post", `/v1/sets/${setId}/effects`, {
      setItemId,
      kind: "filter",
      startSeconds,
      durationSeconds: 8,
      params: { mode: "highpass", from: 0, to: 1 },
    });

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");

    // A context made by hand does not take the config's viewport.
    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("console", (message) => {
      // The browser's own line for the session probe before sign-in, and for
      // the read that one of these steps makes fail.
      if (message.type() === "error" && !/401 \(Unauthorized\)|ERR_FAILED/.test(message.text())) {
        consoleErrors.push(message.text());
      }
    });
    page.on("pageerror", (error) => consoleErrors.push(error.message));
    page.on("request", (request) => {
      if (request.method() === "GET") return;
      sent.push({
        method: request.method(),
        path: pathOf(request),
        body: request.postDataJSON() as unknown,
      });
    });

    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await expect(page.getByRole("button", { name: /create a graph/i })).toBeVisible();

    restoreLibrary = swapInAudioLibrary(root);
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

  /* ------------------------------------------------------ edges in hand -- */

  test("an edge is let go when the server's answer draws its clip again", async () => {
    await open(LOW.title, LOW.title);
    let answer = () => undefined as void;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    await page.route(
      (url) => SET_ITEMS.test(url.pathname),
      async (route) => {
        await answered;
        await route.continue();
      },
    );
    await addSong(HIGH.title);
    await expect(clip(3)).toBeVisible();
    const before = await itemAt(3).getAttribute("data-item");

    // Hold of it before the server has said what it is called.
    await pull(edge(3, "out"), -6);
    await expect(readout()).toHaveText("out 0:14 · plays 0:14");
    answer();
    await expect(itemAt(3)).not.toHaveAttribute("data-item", before!);

    await expectZoomToWork();
    await expect(readout()).toHaveCount(0);
    await expect(total()).toHaveText("3 tracks · 1:00");
    await expect(said(/The set changed while its edge was held/)).toBeVisible();
    await page.mouse.up();
    expect(sentTo("PATCH", SET_ITEM)).toEqual([]);

    // And there is nothing left over from it: the same edge can be trimmed.
    const saved = landed("PATCH", SET_ITEM);
    await pull(edge(3, "out"), -6);
    await page.mouse.up();
    await saved;
    await expect(total()).toHaveText("3 tracks · 0:54");
  });

  test("Delete does not take out a song while an edge is held", async () => {
    await open(LOW.title, HIGH.title, LOW.title);
    await clip(2).click();
    await pull(edge(2, "out"), -6);
    await page.keyboard.press("Delete");
    await expect(total()).toHaveText("3 tracks · 0:54");
    await expect(said("Let go of the edge first, then remove the song.")).toBeVisible();
    await expect(readout()).toHaveText("out 0:14 · plays 0:14");

    // The drag was not ended by it either.
    const saved = landed("PATCH", SET_ITEM);
    await page.mouse.up();
    await saved;
    await expect(total()).toHaveText("3 tracks · 0:54");
    expect(sentTo("DELETE", SET_ITEM)).toEqual([]);

    // With nothing held it is what it always was.
    const removed = landed("DELETE", SET_ITEM);
    await page.keyboard.press("Delete");
    await removed;
    await expect(total()).toHaveText("2 tracks · 0:40");
  });

  test("an edge is let go when undo takes its clip away", async () => {
    await open(LOW.title, LOW.title);
    const added = landed("POST", SET_ITEMS);
    await addSong(HIGH.title);
    await added;
    await pull(edge(3, "out"), -6);
    await expect(readout()).toHaveText("out 0:14 · plays 0:14");
    await undo();
    await expect(clip(3)).toHaveCount(0);
    await expectZoomToWork();
  });

  test("a mix's edge is let go when undo takes the mix away", async () => {
    await open(LOW.title, HIGH.title);
    await order()
      .getByRole("button", { name: `No transition from ${LOW.title} to ${HIGH.title}. Add one` })
      .click();
    const created = landed("POST", TRANSITIONS);
    await menuItem("Blend").click();
    await created;
    await pull(mixEdge(0, "end"), 4);
    await expect(page.getByTestId("mix-length")).toHaveText("2 bars ≈ 0:04");
    const gone = landed("DELETE", TRANSITION);
    await undo();
    await gone;
    await expect(order().locator("[data-mix] [data-mix-edge]")).toHaveCount(0);
    await expect(total()).toHaveText("2 tracks · 0:40");
    await expectZoomToWork();
  });

  test("a held edge of a mix is never taken to be another mix's", async () => {
    const mixes = [
      await addMix(LOW.title, HIGH.title, 1),
      await addMix(HIGH.title, LOW.title, 1),
    ];
    await open(LOW.title, HIGH.title, LOW.title);
    // Put in at the front, so that taking it back moves every mix along one.
    const added = landed("POST", SET_ITEMS);
    await page.evaluate(
      async ([path, id]) => (await import(path)).useWorkspace.getState().addTrackToSet(id, 0),
      [WORKSPACE, trackIds.get(HIGH.title)!] as const,
    );
    await added;
    await expect(clip(4)).toBeVisible();
    sent.length = 0;

    await pull(mixEdge(1, "end"), 2);
    await expect(page.getByTestId("mix-length")).toHaveText("2 bars ≈ 0:04");
    const gone = landed("DELETE", SET_ITEM);
    await undo();
    await gone;
    await expect(page.getByTestId("mix-length")).toHaveCount(0);
    await page.mouse.up();
    await expectZoomToWork();
    expect(sentTo("PATCH", TRANSITION)).toEqual([]);
    for (const id of mixes) await removeMix(id);
  });

  test("an edge stays in hand when its clip gets too narrow to hold it", async () => {
    const mixes = [
      await addMix(LOW.title, HIGH.title, 1),
      await addMix(HIGH.title, LOW.title, 1),
    ];
    // The third song plays for no longer than its two mixes, so on the deck of
    // the second and the fourth there is nothing free between them.
    await makeSet([HIGH.title, LOW.title, HIGH.title, LOW.title]);
    await call("patch", `/v1/sets/${setId}/items/${(await itemsOf())[2]!.id}`, {
      inSeconds: null,
      outSeconds: 4,
    });
    await openTimeline();
    await page.keyboard.press("-");
    await expect.poll(async () => (await boxOf(clip(2))).width).toBeLessThan(120);
    const scale = (await boxOf(clip(2))).width / 20;

    const from = await centreOf(edge(2, "out"));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x - 15 * scale, from.y, { steps: 10 });
    await expect(readout()).toHaveText("out 0:05 · plays 0:05");
    // And it can be pulled back out again.
    await page.mouse.move(from.x - 10 * scale, from.y, { steps: 5 });
    await expect(readout()).toHaveText("out 0:10 · plays 0:10");
    const saved = landed("PATCH", SET_ITEM);
    await page.mouse.up();
    await saved;
    for (const id of mixes) await removeMix(id);
  });

  test("an edge whose button was let go somewhere else is not still held", async () => {
    await open(LOW.title, HIGH.title);
    await pull(edge(1, "out"), -6);
    await expect(readout()).toHaveText("out 0:14 · plays 0:14");
    // As the browser says it once its own menu has had the button's release.
    const { x, y } = await centreOf(edge(1, "out"));
    await edge(1, "out").dispatchEvent("pointermove", {
      pointerId: 1,
      buttons: 0,
      clientX: x - 40,
      clientY: y,
      bubbles: true,
    });
    await expect(readout()).toHaveCount(0);
    await expect(total()).toHaveText("2 tracks · 0:40");
    await expectZoomToWork();
    await page.mouse.up();
    expect(sentTo("PATCH", SET_ITEM)).toEqual([]);
  });

  test("a second finger neither moves an edge that is held nor lets it go", async () => {
    await open(LOW.title, HIGH.title);
    await clip(1).click();
    const touch = await context.newCDPSession(page);
    const fingers = (type: string, ...points: readonly (Point & { id: number })[]) =>
      touch.send("Input.dispatchTouchEvent", { type, touchPoints: [...points] } as never);
    const grip = await boxOf(edge(1, "out"));
    const x = grip.x + grip.width / 2;
    const first = { id: 1, x: x - 48, y: grip.y + 12 };
    await fingers("touchStart", { ...first, x });
    await fingers("touchMove", { ...first, x: x - 20 });
    await fingers("touchMove", first);
    await expect(readout()).toHaveText("out 0:14 · plays 0:14");

    const held = await boxOf(edge(1, "out"));
    const second = { id: 2, x: held.x + held.width / 2, y: held.y + held.height - 6 };
    await fingers("touchStart", first, second);
    await fingers("touchMove", first, { ...second, x: second.x - 32 });
    await expect(readout()).toHaveText("out 0:14 · plays 0:14");
    // By the finger that is lifted.
    await fingers("touchEnd", second);
    await expect(readout()).toHaveText("out 0:14 · plays 0:14");

    const saved = landed("PATCH", SET_ITEM);
    await fingers("touchEnd", first);
    await saved;
    await expect(total()).toHaveText("2 tracks · 0:34");
    await touch.detach();
  });

  test("a second finger on the ruler does not take the cursor with it", async () => {
    await open(LOW.title, HIGH.title);
    const touch = await context.newCDPSession(page);
    const fingers = (type: string, ...points: readonly (Point & { id: number })[]) =>
      touch.send("Input.dispatchTouchEvent", { type, touchPoints: [...points] } as never);
    const box = await boxOf(ruler());
    const at = (seconds: number) => ({ x: box.x + seconds * PX_PER_SECOND, y: box.y + 12 });
    await fingers("touchStart", { id: 1, ...at(4) });
    await fingers("touchMove", { id: 1, ...at(8) });
    await expect(ruler()).toHaveAttribute("aria-valuenow", "8");
    await fingers("touchStart", { id: 1, ...at(8) }, { id: 2, ...at(30) });
    await fingers("touchMove", { id: 1, ...at(8) }, { id: 2, ...at(32) });
    await expect(ruler()).toHaveAttribute("aria-valuenow", "8");
    await fingers("touchEnd");
    await expect(ruler()).toHaveAttribute("aria-valuenow", "8");
    await touch.detach();
  });

  /* -------------------------------------------------------------- menus -- */

  test("a right-click on an edge opens the menu of what it is an edge of", async () => {
    await open(LOW.title, HIGH.title);
    await addEffect((await itemsOf())[0]!.id, 4);
    await openTimeline();

    const clipMenu = page.getByRole("menu", { name: `Actions for ${LOW.title}` });
    for (const side of ["in", "out"] as const) {
      await edge(1, side).click({ button: "right" });
      await expect(clipMenu).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(clipMenu).toHaveCount(0);
    }

    const effectMenu = page.getByRole("menu", { name: `Actions for the Filter on ${LOW.title}` });
    for (const side of ["start", "end"]) {
      await effect().locator(`[data-effect-edge="${side}"]`).click({ button: "right" });
      await expect(effectMenu).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(effectMenu).toHaveCount(0);
    }
    expect(sent).toEqual([]);
  });

  test("a right-click in a clip's open menu does not open another", async () => {
    await open(LOW.title, HIGH.title);
    await order().getByRole("button", { name: `Actions for ${LOW.title}` }).click();
    const menu = page.getByRole("menu");
    await expect(menu).toHaveCount(1);
    const before = await boxOf(menu);
    await menuItem("Move later in the set").click({ button: "right" });
    await page.waitForTimeout(300);
    await expect(menu).toHaveCount(1);
    expect(await boxOf(menu)).toEqual(before);
  });

  test("focus goes on to the song, or along with the effect, when a menu took or moved it", async () => {
    await open(LOW.title, HIGH.title);
    const [first] = await itemsOf();
    await addEffect(first!.id, 2);
    await addEffect(first!.id, 11);
    await openTimeline();

    // From a right-click.
    let removed = landed("DELETE", EFFECT);
    await effectBody().first().click({ button: "right" });
    await menuItem("Remove").click();
    await removed;
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(clip(1)).toBeFocused();

    // To another song, where it is drawn afresh.
    const moved = landed("PATCH", EFFECT);
    await effectBody().click({ button: "right" });
    await menuItem(`Move to ${HIGH.title}`).click();
    await moved;
    await expect(itemAt(2).locator("[data-effect-body]")).toBeFocused();

    // From the toolbar, whose button has nothing left to act on.
    removed = landed("DELETE", EFFECT);
    await page.getByRole("button", { name: `Actions for the Filter on ${HIGH.title}` }).click();
    await menuItem("Remove").click();
    await removed;
    await expect(clip(2)).toBeFocused();
  });

  test("removing a song leaves the focus somewhere, wherever it was removed from", async () => {
    await open(LOW.title, HIGH.title);
    await clip(2).click();
    let removed = landed("DELETE", SET_ITEM);
    const button = inspector().getByRole("button", { name: "Remove from the set" });
    await button.focus();
    await page.keyboard.press("Enter");
    await removed;
    await expect(button).toHaveCount(0);
    // What is left of the inspector, from its top.
    await expect.poll(focused).toBe("Metadata");

    // The only song there is, with nothing beside it to go on to.
    await clip(1).click();
    removed = landed("DELETE", SET_ITEM);
    await page.keyboard.press("Delete");
    await removed;
    await expect(page.getByRole("group", { name: "No tracks in this set" })).toBeFocused();
  });

  /* ---------------------------------------------------------------- fit -- */

  test("Fit keeps its place in a set that is longer than the window", async () => {
    test.setTimeout(90_000);
    await open(...Array.from({ length: 60 }, (_, at) => (at % 2 === 0 ? LOW : HIGH).title));
    const lookAt = (seconds: number) =>
      scroller().evaluate((element, x) => (element.scrollLeft = x), seconds * PX_PER_SECOND);
    const scrollsAtFit = () =>
      scroller().evaluate((element) => element.scrollWidth > element.clientWidth + 100);

    // With nothing chosen, about the middle of what is on screen: song 20 is
    // on from 6:20, and the window is a little under two minutes wide.
    await lookAt(340);
    await expect(clip(20)).toBeInViewport();
    const width = (await boxOf(clip(20))).width;
    const middle = async (position: number) => {
      const view = await boxOf(scroller());
      return Math.abs((await centreOf(clip(position))).x - (view.x + view.width / 2));
    };
    await page.keyboard.press("0");
    await expect.poll(async () => (await boxOf(clip(20))).width).toBeLessThan(width / 2);
    expect(await scrollsAtFit()).toBe(true);
    await expect.poll(() => middle(20)).toBeLessThan(150);

    // With a song chosen, about that one, wherever it was on screen.
    await zoomIn();
    await lookAt(800);
    await clip(42).click();
    const before = (await centreOf(clip(42))).x;
    await page.keyboard.press("0");
    await expect.poll(async () => (await boxOf(clip(42))).width).toBeLessThan(width / 2);
    expect(Math.abs((await centreOf(clip(42))).x - before)).toBeLessThan(40);
  });

  /* ------------------------------------------------------- held-down keys -- */

  test("holding Alt and an arrow moves a song one place, as one step to undo", async () => {
    await open(LOW.title, HIGH.title, HIGH.title, HIGH.title);
    await clip(1).focus();
    const moved = landed("PATCH", REORDER);
    await page.keyboard.down("Alt");
    await page.keyboard.down("ArrowRight");
    for (let repeat = 0; repeat < 4; repeat += 1) await page.keyboard.down("ArrowRight");
    await page.keyboard.up("ArrowRight");
    await page.keyboard.up("Alt");
    await moved;
    await expect(clip(2)).toHaveAccessibleName(new RegExp(LOW.title));
    await expect(clip(2)).toBeFocused();
    // Any others would have gone out by now: they are sent one after another.
    await page.waitForTimeout(500);
    expect(sentTo("PATCH", REORDER)).toHaveLength(1);

    const undone = landed("PATCH", REORDER);
    await undo();
    await undone;
    await expect(clip(1)).toHaveAccessibleName(new RegExp(LOW.title));
  });

  test("Stop goes back to where Play started, whatever the arrow keys were about to do", async () => {
    await open(LOW.title, HIGH.title);
    const transport = () =>
      page.evaluate(async (path) => {
        const { status, cursorSeconds } = (await import(path)).usePlayback.getState();
        return { status, cursorSeconds } as { status: string; cursorSeconds: number };
      }, PLAYBACK);
    await page.evaluate(
      async (path) => (await import(path)).usePlayback.getState().playFrom(4),
      PLAYBACK,
    );
    await expect.poll(async () => (await transport()).status).toBe("playing");
    await ruler().focus();
    // Both before the key has come to rest.
    await page.evaluate(async (path) => {
      const { usePlayback } = await import(path);
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }),
      );
      usePlayback.getState().stop();
    }, PLAYBACK);
    await page.waitForTimeout(500);
    expect(await transport()).toEqual({ status: "stopped", cursorSeconds: 4 });
    await expect(ruler()).toHaveAttribute("aria-valuenow", "4");
  });

  /* --------------------------------------------- the inspector and export -- */

  test("the Out field takes the length it shows, when the song's is not a round one", async () => {
    await open(LOW.title, HIGH.title);
    const out = inspector().getByRole("textbox", { name: "Goes out at" });
    // As it is once the file has been played and its real length is known.
    await page.evaluate(async (path) => {
      const { useWorkspace } = await import(path);
      useWorkspace.setState(({ tracks }: { tracks: { title: string }[] }) => ({
        tracks: tracks.map((track) =>
          track.title === "Low Road" ? { ...track, durationSeconds: 19.97 } : track,
        ),
      }));
    }, WORKSPACE);
    await clip(1).click();
    await expect(out).toHaveValue("0:20");
    const type = async (text: string) => {
      await out.fill(text);
      await out.press("Enter");
    };
    const trimmed = landed("PATCH", SET_ITEM);
    await type("0:16");
    await trimmed;
    await expect(inspector().getByText("plays 0:16 of 0:20")).toBeVisible();

    const whole = landed("PATCH", SET_ITEM);
    await type("0:20");
    await whole;
    await expect(inspector().getByRole("alert")).toHaveCount(0);
    await expect(inspector().getByText("plays 0:20 of 0:20")).toBeVisible();
    // To its end, and not to a time that happens to be there.
    expect((await itemsOf())[0]!.outSeconds).toBeNull();

    // Longer than it is, it still says so.
    await type("0:21");
    await expect(inspector().getByRole("alert")).toHaveText(`${LOW.title} is 0:20 long.`);
  });

  test("the export says a version's trims are left out, also when they cannot be counted", async () => {
    await makeSet([LOW.title, HIGH.title, LOW.title]);
    const [first, , last] = await itemsOf();
    for (const { id } of [first!, last!]) {
      await call("patch", `/v1/sets/${setId}/items/${id}`, { inSeconds: 4, outSeconds: null });
    }
    await call("post", `/v1/sets/${setId}/publish`, {});
    await openTimeline();
    const dialog = page.getByRole("dialog", { name: "Export to Serato" });
    const openExport = async () => {
      await page.getByRole("button", { name: "Export set to Serato" }).click();
      await expect(dialog.getByRole("list", { name: "Crate contents" })).toBeVisible();
    };

    await page.route(
      (url) => VERSION.test(url.pathname),
      (route) => route.abort(),
    );
    await openExport();
    await expect(
      dialog.getByText("A crate only lists tracks, so any trims in this version will not be in it."),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();

    // One song, though it is there twice and trimmed both times.
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await openTimeline();
    await openExport();
    await expect(
      dialog.getByText(
        "A crate only lists tracks, so the trim on 1 track in this version will not be in it. That track plays whole in Serato.",
      ),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
  });
});
