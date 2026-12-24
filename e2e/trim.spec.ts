import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";

import { AUDIO_TRACKS, swapInAudioLibrary } from "./fixture-library.js";
import { GONE, HEARD, levelsAt, listenIn } from "./listening.js";

/**
 * Trimming the songs of a set to where they come in and go out — ADR-0018.
 *
 * One journey over a set that plays one song twice: Low Road, High Road, and
 * Low Road again, twenty seconds each at 120 BPM, from files on this computer.
 * What an edge snaps to and how far it goes is unit-tested in
 * `apps/web/src/lib/timeline-trim.test.ts`, and what a refusal does in
 * `state/trim.test.ts`. These steps check that a trim reaches everything that
 * counts time: the clip, what follows it, the total, the inspector, the
 * effects, Play, and what is published.
 */

const ACCOUNT = {
  name: "Trimmer",
  email: `e2e-trim-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const [LOW, HIGH] = AUDIO_TRACKS;

/** As close as the timeline goes, where a beat of these songs is four pixels. */
const PX_PER_SECOND = 8;

const SET_ITEM = /^\/v1\/sets\/[^/]+\/items\/[^/]+$/;
const TRANSITIONS = /^\/v1\/transitions$/;
const TRANSITION = /^\/v1\/transitions\/[^/]+$/;

const PLAYBACK = "/src/state/playback.ts";

const isTo = (request: Request, method: string, path: RegExp) =>
  request.method() === method && path.test(new URL(request.url()).pathname);

/** Writes down where each song is as it starts, and keeps hold of what plays it. */
function watchAudio(): void {
  const seen = { starts: [] as number[], playing: new Set<HTMLMediaElement>() };
  (window as unknown as { __audio: typeof seen }).__audio = seen;
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
    if (!seen.playing.has(this)) {
      seen.playing.add(this);
      this.addEventListener("playing", () => seen.starts.push(this.currentTime));
    }
    return play.call(this);
  };
}

test.describe.configure({ mode: "serial" });

test.describe("trimming a clip", () => {
  let context: BrowserContext;
  let page: Page;
  let setId: string;
  let restoreLibrary: () => void = () => undefined;
  const consoleErrors: string[] = [];
  /** Every edit of a set item, so a gesture can be held to one. */
  const sent: string[] = [];

  const order = () => page.getByRole("list", { name: "Running order" });
  const clip = (position: number) =>
    order().getByRole("button", { name: new RegExp(`^Position ${position} of \\d+, `) });
  /** The clip with its grips, its buttons and what is beside it. */
  const itemAt = (position: number) => order().locator("li[data-item]").nth(position - 1);
  const edge = (position: number, side: "in" | "out") =>
    itemAt(position).locator(`[data-trim-edge="${side}"]`);
  const readout = () => page.getByTestId("trim-readout");
  const total = () => page.getByTestId("set-total");
  const effect = () => order().locator("[data-effect]");
  const inspector = () =>
    page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Inspector", exact: true }) });
  const said = (text: string) => page.getByText(text).first();
  const undo = () => page.keyboard.press("ControlOrMeta+z");
  const redo = () => page.keyboard.press("ControlOrMeta+Shift+z");

  const trimmed = () =>
    page.waitForResponse((response) => isTo(response.request(), "PATCH", SET_ITEM) && response.ok());

  const boxOf = async (target: Locator) => (await target.boundingBox())!;
  /** A place on the grip that nothing else is over. */
  const gripOf = async (position: number, side: "in" | "out") => {
    const box = await boxOf(edge(position, side));
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };

  /** Takes hold of an edge, carries it this many seconds, and leaves it held. */
  const pull = async (position: number, side: "in" | "out", seconds: number) => {
    const from = await gripOf(position, side);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + seconds * PX_PER_SECOND, from.y, { steps: 6 });
  };

  async function call<T>(method: "get" | "post", path: string, data?: unknown): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }

  const zoomIn = async () => {
    const closer = page.getByRole("button", { name: "Zoom in (+)" });
    await expect(async () => {
      if (await closer.isEnabled()) await closer.click();
      await expect(closer).toBeDisabled({ timeout: 100 });
    }).toPass();
  };

  /** From the server, and as close as it goes. */
  const openTimeline = async () => {
    await page.reload();
    await page.getByRole("radio", { name: "Timeline" }).click();
    await expect(clip(1)).toBeVisible();
    await zoomIn();
  };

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
      if (request.method() !== "GET" && SET_ITEM.test(new URL(request.url()).pathname)) {
        sent.push(request.method());
      }
    });
    await page.addInitScript(listenIn);
    await page.addInitScript(watchAudio);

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
    setId = (await call<{ id: string }>("post", "/v1/sets", { name: "Friday" })).id;
    for (const title of [LOW.title, HIGH.title, LOW.title]) {
      const trackId = tracks.find((track) => track.title === title)!.id;
      await call("post", `/v1/sets/${setId}/items`, { trackId });
    }
    await openTimeline();
  });

  test.beforeEach(() => {
    sent.length = 0;
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  test("dragging the right edge ends it sooner, and what follows comes in sooner", async () => {
    await expect(total()).toHaveText("3 tracks · 1:00");
    await expect(clip(2)).toHaveAccessibleName(/comes in at 0:20$/);

    const before = await boxOf(itemAt(1).locator("[data-clip-body]"));
    // A tenth of a second short of four, to see it pulled onto the beat.
    await pull(1, "out", -3.9);
    await expect(readout()).toHaveText("out 0:16 · plays 0:16");
    // The whole view is worked out from it already, and nothing is saved.
    await expect(total()).toHaveText("3 tracks · 0:56");
    await expect(clip(2)).toHaveAccessibleName(/comes in at 0:16$/);
    expect(sent).toEqual([]);

    const saved = trimmed();
    await page.mouse.up();
    await saved;
    await expect(readout()).toHaveCount(0);
    await expect(clip(1)).toHaveAccessibleName(/, plays 0:16, from 0:00 to 0:16, Deck A, comes in at 0:00$/);
    await expect(clip(1)).toHaveAttribute("aria-current", "true");
    await expect(clip(1)).toBeFocused();
    await expect(said("Low Road goes out at 0:16 and plays 0:16.")).toBeAttached();
    expect(sent).toEqual(["PATCH"]);

    // Drawn for as long as it plays, from where it was.
    const after = await boxOf(itemAt(1).locator("[data-clip-body]"));
    expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(after.width - 16 * PX_PER_SECOND)).toBeLessThanOrEqual(1);
    // With the rest of the song faintly after it.
    const away = await boxOf(page.locator('[data-trimmed-away="out"]'));
    expect(Math.abs(away.width - 4 * PX_PER_SECOND)).toBeLessThanOrEqual(1);
  });

  test("dragging the left edge starts it later, and the right one stays where it is", async () => {
    const body = itemAt(1).locator("[data-clip-body]");
    const before = await boxOf(body);
    await pull(1, "in", 2.1);
    await expect(readout()).toHaveText("in 0:02 · plays 0:14");
    // The music under the edge that is not held has not moved.
    const during = await boxOf(body);
    expect(Math.abs(during.x + during.width - (before.x + before.width))).toBeLessThanOrEqual(1);
    expect(Math.abs(during.x - (before.x + 2 * PX_PER_SECOND))).toBeLessThanOrEqual(1);

    // Alt goes between the beats.
    await page.keyboard.down("Alt");
    const { x, y } = await gripOf(1, "in");
    await page.mouse.move(x + 2, y);
    await expect(readout()).not.toHaveText("in 0:02 · plays 0:14");
    await page.keyboard.up("Alt");
    await page.mouse.move(x, y);
    await expect(readout()).toHaveText("in 0:02 · plays 0:14");

    const saved = trimmed();
    await page.mouse.up();
    await saved;
    await expect(clip(1)).toHaveAccessibleName(/, plays 0:14, from 0:02 to 0:16, Deck A, comes in at 0:00$/);
    await expect(clip(2)).toHaveAccessibleName(/comes in at 0:14$/);
    await expect(clip(3)).toHaveAccessibleName(/comes in at 0:34$/);
    await expect(total()).toHaveText("3 tracks · 0:54");
    expect(sent).toEqual(["PATCH"]);
  });

  test("Escape lets go without a change, and a press on the grip is not a trim", async () => {
    await pull(1, "out", -5);
    await expect(readout()).toHaveText("out 0:11 · plays 0:09");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(total()).toHaveText("3 tracks · 0:54");

    await pull(1, "out", 0);
    await expect(readout()).toHaveCount(0);
    await page.mouse.up();
    await expect(total()).toHaveText("3 tracks · 0:54");
    expect(sent).toEqual([]);
  });

  test("each drag is one step of undo, and redo makes it again", async () => {
    let saved = trimmed();
    await undo();
    await saved;
    await expect(clip(1)).toHaveAccessibleName(/from 0:00 to 0:16/);
    await expect(total()).toHaveText("3 tracks · 0:56");
    saved = trimmed();
    await undo();
    await saved;
    await expect(clip(1)).not.toHaveAccessibleName(/plays/);
    await expect(total()).toHaveText("3 tracks · 1:00");

    for (const length of ["0:56", "0:54"]) {
      saved = trimmed();
      await redo();
      await saved;
      await expect(total()).toHaveText(`3 tracks · ${length}`);
    }
    await expect(clip(1)).toHaveAccessibleName(/plays 0:14, from 0:02 to 0:16/);
  });

  test("the arrow keys move each end a beat, and say where it came to", async () => {
    await clip(1).focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(clip(1)).toHaveAccessibleName(/plays 0:12.5, from 0:03.5 to 0:16/);
    // Said once, where the keys came to rest.
    await expect(said("Low Road comes in at 0:03.5 and plays 0:12.5.")).toBeAttached();
    await page.keyboard.press("Shift+ArrowLeft");
    await expect(clip(1)).toHaveAccessibleName(/plays 0:12, from 0:03.5 to 0:15.5/);
    await expect(said("Low Road goes out at 0:15.5 and plays 0:12.")).toBeAttached();
    await expect(clip(1)).toBeFocused();

    // Three presses in a row were one step, and the other end is another.
    await undo();
    await expect(clip(1)).toHaveAccessibleName(/from 0:03.5 to 0:16/);
    await undo();
    await expect(clip(1)).toHaveAccessibleName(/plays 0:14, from 0:02 to 0:16/);
  });

  test("the clip's menu does the same, and Reset trim plays it whole", async () => {
    const menu = order().getByRole("button", { name: `Actions for ${LOW.title}` }).first();
    let saved = trimmed();
    await menu.click();
    await page.getByRole("menuitem", { name: "Go out a beat later" }).click();
    await saved;
    await expect(clip(1)).toHaveAccessibleName(/from 0:02 to 0:16.5/);

    saved = trimmed();
    await menu.click();
    await page.getByRole("menuitem", { name: "Reset trim" }).click();
    await saved;
    await expect(clip(1)).not.toHaveAccessibleName(/plays/);
    await expect(said("Low Road plays whole again: plays 0:20.")).toBeAttached();
    await expect(total()).toHaveText("3 tracks · 1:00");
    await menu.click();
    await expect(page.getByRole("menuitem", { name: "Reset trim" })).toBeDisabled();
    await page.keyboard.press("Escape");

    saved = trimmed();
    await undo();
    await saved;
    await expect(clip(1)).toHaveAccessibleName(/from 0:02 to 0:16.5/);
    await undo();
    await expect(clip(1)).toHaveAccessibleName(/plays 0:14, from 0:02 to 0:16/);
  });

  test("a clip too thin for its grips has them beside it while it is selected", async () => {
    // Four seconds of it, which all the way out is twenty pixels.
    await clip(2).click();
    const goesOut = inspector().getByRole("textbox", { name: "Goes out at" });
    let saved = trimmed();
    await goesOut.fill("0:04");
    await goesOut.press("Enter");
    await saved;
    await page.getByRole("button", { name: "Fit the whole set (0)" }).click();

    await clip(1).click();
    await expect(edge(2, "out")).toHaveCount(0);
    await clip(2).click();
    await expect(clip(2)).toHaveAttribute("aria-current", "true");
    await expect(edge(2, "out")).toBeVisible();
    const body = await boxOf(itemAt(2).locator("[data-clip-body]"));
    expect((await boxOf(edge(2, "in"))).x).toBeLessThan(body.x);
    expect((await boxOf(edge(2, "out"))).x).toBeGreaterThanOrEqual(body.x + body.width - 1);
    // Nothing on it but itself. Its menu is in the toolbar.
    await expect(itemAt(2).locator("[data-clip-body]").getByRole("button")).toHaveCount(1);

    // Every one of them is what the pointer meets in its place.
    for (const target of [
      edge(2, "in"),
      edge(2, "out"),
      clip(2),
      page.getByRole("button", { name: `Actions for ${HIGH.title}` }),
    ]) {
      const isOnTop = await target.evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        const met = document.elementFromPoint(x + width / 2, y + height / 2);
        return element.contains(met);
      });
      expect(isOnTop, await target.evaluate((element) => element.outerHTML.slice(0, 120))).toBe(true);
    }

    const { x, y } = await gripOf(2, "out");
    await page.mouse.move(x, y);
    await page.mouse.down();
    // Five pixels to the second.
    await page.mouse.move(x + 15, y, { steps: 5 });
    await expect(readout()).toHaveText("out 0:07 · plays 0:07");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(total()).toHaveText("3 tracks · 0:38");

    saved = trimmed();
    await undo();
    await saved;
    await expect(total()).toHaveText("3 tracks · 0:54");
    await zoomIn();
  });

  test("an effect stays on its music, and says when none of it is played", async () => {
    const [{ id: setItemId }] = (
      await call<{ items: { id: string }[] }>("get", `/v1/sets/${setId}`)
    ).items as [{ id: string }];
    await call("post", `/v1/sets/${setId}/effects`, {
      setItemId,
      kind: "echo",
      startSeconds: 0,
      durationSeconds: 4,
      params: { beats: 0.5, feedback: 0.4, mix: 0.6 },
    });
    // The reload finds the trim as well.
    await openTimeline();
    await expect(clip(1)).toHaveAccessibleName(/plays 0:14, from 0:02 to 0:16/);

    // It covers 0:00 to 0:04 of the song, and the first two seconds are off.
    const button = effect().getByRole("button", { name: /^Echo: / });
    await expect(button).toHaveAccessibleName(/Low Road comes in at 0:02, part of the way through this/);
    await expect(effect()).not.toHaveAttribute("data-unplayed");
    const body = await boxOf(itemAt(1).locator("[data-clip-body]"));
    const drawn = await boxOf(effect());
    expect(Math.abs(drawn.x - body.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(drawn.width - 2 * PX_PER_SECOND)).toBeLessThanOrEqual(12);

    const saved = trimmed();
    await pull(1, "in", 2.5);
    await expect(readout()).toHaveText("in 0:04.5 · plays 0:11.5");
    await expect(effect()).toHaveAttribute("data-unplayed", "before");
    await page.mouse.up();
    await saved;
    await expect(button).toHaveAccessibleName(
      /Not played: Low Road comes in at 0:04.5, after this ends/,
    );
    await expect(said("Echo on it is no longer played.")).toBeAttached();

    // Still there to be worked on.
    await button.click();
    await expect(inspector().getByRole("heading", { name: "Echo" })).toBeVisible();
    await expect(inspector()).toContainText("Not played: Low Road comes in at 0:04.5");

    await undo();
    await expect(effect()).not.toHaveAttribute("data-unplayed");
    await expect(clip(1)).toHaveAccessibleName(/plays 0:14, from 0:02 to 0:16/);
  });

  test("one of two copies of a song is selected on its own, with its own trim", async () => {
    await clip(3).click();
    await expect(clip(3)).toHaveAttribute("aria-current", "true");
    await expect(clip(1)).not.toHaveAttribute("aria-current");
    await expect(inspector()).toContainText("Position 3");
    await expect(inspector()).toContainText("plays 0:20 of 0:20");

    const comesIn = inspector().getByRole("textbox", { name: "Comes in at" });
    const goesOut = inspector().getByRole("textbox", { name: "Goes out at" });
    await comesIn.fill("half past");
    await comesIn.press("Enter");
    await expect(inspector().getByRole("alert")).toHaveText("Type a time, such as 1:30.");
    await comesIn.fill("0:19.5");
    await comesIn.press("Enter");
    await expect(inspector().getByRole("alert")).toHaveText("It has to play for at least 0:02.");

    const saved = trimmed();
    await comesIn.fill("0:05");
    await comesIn.press("Enter");
    await saved;
    await expect(inspector().getByRole("alert")).toHaveCount(0);
    await expect(inspector()).toContainText("plays 0:15 of 0:20");
    await expect(clip(3)).toHaveAccessibleName(/plays 0:15, from 0:05 to 0:20/);

    // The other copy keeps its own.
    await clip(1).click();
    await expect(clip(3)).not.toHaveAttribute("aria-current");
    await expect(comesIn).toHaveValue("0:02");
    await expect(goesOut).toHaveValue("0:16");
    await expect(inspector()).toContainText("plays 0:14 of 0:20");

    await clip(3).click();
    const reset = trimmed();
    await inspector().getByRole("button", { name: "Reset trim" }).click();
    await reset;
    await expect(clip(3)).not.toHaveAccessibleName(/plays/);
  });

  test("a trimmed song removed and put back is still trimmed, in every view", async () => {
    await clip(1).click();
    await page.keyboard.press("Delete");
    // The focus goes on to the next song, which is not selected by it.
    await expect(clip(1)).toHaveAccessibleName(new RegExp(HIGH.title));
    await expect(clip(1)).toBeFocused();
    await expect(clip(1)).not.toHaveAttribute("aria-current");
    await expect(total()).toHaveText("2 tracks · 0:40");
    await undo();
    await expect(clip(1)).toHaveAccessibleName(/plays 0:14, from 0:02 to 0:16/);
    // On the server too, where it is a new item.
    await expect(async () => {
      await openTimeline();
      await expect(clip(1)).toHaveAccessibleName(/plays 0:14, from 0:02 to 0:16/, { timeout: 2_000 });
    }).toPass();

    await page.getByRole("radio", { name: "Graph" }).click();
    await expect(page.getByText("3 tracks · 0:54").first()).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^Position 1 of 3, Low Road by .*, plays 0:14$/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^Position 3 of 3, Low Road by [^,]*(?!.*plays)/ }),
    ).toBeVisible();
    await page.getByRole("radio", { name: "List" }).click();
    await expect(page.getByText(/0:54/).first()).toBeVisible();
    await openTimeline();
  });

  test("Play starts the song at its in point and goes on at its out point", async () => {
    await page.getByRole("button", { name: "Play set" }).click();
    const starts = () =>
      page.evaluate(() => (window as unknown as { __audio: { starts: number[] } }).__audio.starts);
    await expect(async () => {
      expect((await starts()).length).toBeGreaterThan(0);
    }).toPass();
    const [first] = await starts();
    expect(first).toBeGreaterThanOrEqual(1.9);
    expect(first).toBeLessThan(3);

    // Two seconds further on in the song than on the set's clock, all along.
    await expect(async () => {
      const ahead = await page.evaluate(async (path) => {
        const { usePlayback } = await import(path);
        const { playing } = (
          window as unknown as { __audio: { playing: Set<HTMLMediaElement> } }
        ).__audio;
        const on = [...playing].find((audio) => !audio.paused);
        return on === undefined ? null : on.currentTime - usePlayback.getState().positionSeconds;
      }, PLAYBACK);
      expect(ahead).not.toBeNull();
      expect(Math.abs(ahead! - 2)).toBeLessThan(0.4);
    }).toPass();
    await expect(async () => {
      const [low, high] = await levelsAt(page, [LOW.lowHz, HIGH.lowHz]);
      expect(low).toBeGreaterThan(HEARD);
      expect(high).toBeLessThan(GONE);
    }).toPass();

    // The next song is at 0:14 on the clock, where this one now ends.
    await page.getByRole("region", { name: "Playback" }).getByRole("button", { name: /^Next track/ }).click();
    await expect(async () => {
      const position = await page.evaluate(
        async (path) => (await import(path)).usePlayback.getState().positionSeconds as number,
        PLAYBACK,
      );
      expect(position).toBeGreaterThanOrEqual(14);
      const [low, high] = await levelsAt(page, [LOW.lowHz, HIGH.lowHz]);
      expect(low).toBeLessThan(GONE);
      expect(high).toBeGreaterThan(HEARD);
    }).toPass();
    await page.getByRole("button", { name: "Stop playback" }).click();
  });

  test("a mix is over the end of what plays, and is heard from its own menu", async () => {
    await order()
      .getByRole("button", { name: `No transition from ${LOW.title} to ${HIGH.title}. Add one` })
      .click();
    const created = page.waitForResponse(
      (response) => isTo(response.request(), "POST", TRANSITIONS) && response.ok(),
    );
    await page.getByRole("menuitem", { name: "Blend", exact: true }).click();
    await created;
    const blend = order().getByRole("button", {
      name: new RegExp(`^Blend from ${LOW.title} to ${HIGH.title}`),
    });
    const lengthened = page.waitForResponse(
      (response) => isTo(response.request(), "PATCH", TRANSITION) && response.ok(),
    );
    await blend.focus();
    await page.keyboard.press("ArrowRight");
    await lengthened;
    // One bar is two seconds, off the end of what plays.
    await expect(clip(2)).toHaveAccessibleName(/comes in at 0:12$/);

    const menu = order().getByRole("button", {
      name: new RegExp(`technique.*${LOW.title} to ${HIGH.title}`, "i"),
    });
    await menu.click();
    await page.getByRole("menuitem", { name: "Hear this mix" }).click();
    // Four bars before the mix, which starts at 0:12: 0:04 on the clock, 0:06 in the song.
    await expect(async () => {
      const heard = await page.evaluate(async (path) => {
        const { status, audition } = (await import(path)).usePlayback.getState();
        return { status, from: audition?.startSeconds, to: audition?.endSeconds };
      }, PLAYBACK);
      expect(heard).toEqual({ status: "playing", from: 4, to: 22 });
    }).toPass();
    await menu.click();
    await page.getByRole("menuitem", { name: "Stop", exact: true }).click();
    await menu.click();
    await expect(page.getByRole("menuitem", { name: "Hear this mix" })).toBeVisible();
    await page.keyboard.press("Escape");
  });

  test("a published version keeps the trim, whatever the set does next", async () => {
    await page.getByRole("button", { name: /^publish friday as version 1$/i }).click();
    await expect(said("published version 1 of friday")).toBeAttached();
    await clip(1).click();
    const saved = trimmed();
    await inspector().getByRole("button", { name: "Reset trim" }).click();
    await saved;

    await page.getByRole("button", { name: /^published versions — \d/i }).click();
    const history = page.getByRole("dialog", { name: /^published versions of/i });
    await history.getByRole("button", { name: /^version 1,/i }).click();
    const version = history.getByRole("article", { name: "Version 1" });
    const track = (position: number) =>
      version.getByRole("listitem").filter({ hasText: `Position ${position}: ` });
    await expect(track(1)).toContainText("Trimmed: 0:02 to 0:16, plays 0:14 of 0:20");
    await expect(track(3)).not.toContainText("Trimmed");
    // The mix takes two seconds off the 0:54.
    await expect(version.getByText(/^Published .* · 3 tracks · /)).toContainText("0:52");
    await page.keyboard.press("Escape");
  });

  test("nothing was logged as an error", () => {
    expect(consoleErrors).toEqual([]);
  });
});
