import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { swapInAudioLibrary } from "./fixture-library.js";

/**
 * A tempo, a key and a first beat that the DJ sets (ADR-0019).
 *
 * One journey: from the Library's list of songs with no tempo, through the
 * dialog, to the beats and bars that the Timeline then has, and back to see
 * that it was all kept. What taps come to is unit-tested in
 * `apps/web/src/lib/tap-tempo.test.ts`, and what a first beat does to the grid
 * in `hand-grid.test.ts`. Here most taps are made against a clock that stands
 * still in between, so that what comes out is one number.
 *
 * The set has two songs of a minute each with a mix of eight bars between them,
 * and gets a third, faster one at the end.
 */

const ACCOUNT = {
  name: "Tapper",
  email: `e2e-tempo-by-hand-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

/** In the order the library lists them: by title. */
const TIMED = "Already Counted";
const FILE = "Bare File";
const STREAMED = "Cloud Song";

/** At the closest zoom. */
const PX_PER_SECOND = 8;

const PLAYBACK = "/src/state/playback.ts";
const TRACK = /^\/v1\/tracks\/[^/]+$/;

test.describe.configure({ mode: "serial" });

async function signUp(page: Page, account: typeof ACCOUNT): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: /create one/i }).click();
  await page.getByRole("textbox", { name: "Name" }).fill(account.name);
  await page.getByRole("textbox", { name: "Email" }).fill(account.email);
  await page.getByRole("textbox", { name: "Password" }).fill(account.password);
  await page.getByRole("button", { name: /create account/i }).click();
  await expect(page.getByRole("button", { name: /create a graph/i })).toBeVisible();
}

test.describe("a tempo set by hand", () => {
  let context: BrowserContext;
  let page: Page;
  let trackIds: ReadonlyMap<string, string>;
  let setId: string;
  let restoreLibrary: () => void = () => undefined;
  const consoleErrors: string[] = [];
  /** What the dialog has asked the server to change. */
  const sent: unknown[] = [];

  const library = () => page.getByRole("grid", { name: "Tracks" });
  const row = (title: string) => library().getByRole("row", { name: new RegExp(`^${title} by `) });
  const onlyWithout = () => page.getByRole("button", { name: /^Only songs with no tempo/ });
  const dialog = () => page.getByRole("dialog", { name: "Set tempo and key" });
  const tempo = () => dialog().getByRole("textbox", { name: "Tempo in BPM" });
  const firstBeat = () => dialog().getByRole("textbox", { name: "First beat of a bar" });
  const button = (name: string | RegExp) => dialog().getByRole("button", { name, exact: true });
  const tapped = () => page.getByTestId("tap-reading");

  const openFor = async (title: string) => {
    await row(title).getByRole("button", { name: `More for ${title}` }).click();
    await page.getByRole("menuitem", { name: "Set tempo and key…" }).click();
    await expect(dialog()).toContainText(title);
  };
  const save = async () => {
    await button("Save").click();
    await expect(dialog()).toBeHidden();
  };

  /** How far into a song its player is, or null while it is not being heard. */
  const heardAt = (title: string) =>
    page.evaluate(
      async ([path, id]) => (await import(path)).songNow(id) as number | null,
      [PLAYBACK, trackIds.get(title)!] as const,
    );
  const transport = () =>
    page.evaluate(async (path) => {
      const { status, cursorSeconds, loop } = (await import(path)).usePlayback.getState();
      return {
        status: status as string,
        cursor: cursorSeconds as number,
        loop: loop === null ? null : ([loop.startSeconds, loop.endSeconds] as [number, number]),
      };
    }, PLAYBACK);

  const order = () => page.getByRole("list", { name: "Running order" });
  const clip = (position: number) =>
    order().getByRole("button", { name: new RegExp(`^Position ${position} of \\d+, `) });
  const clipBody = (position: number) =>
    order().locator("li[data-item]").nth(position - 1).locator("[data-clip-body]");
  const inspector = () =>
    page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Inspector", exact: true }) });
  /** The bar lines drawn on a clip: where the first is and how far apart, in seconds. */
  const barsOn = (position: number) =>
    clipBody(position).evaluate((body, pxPerSecond) => {
      const lines = body.querySelector("[data-bars-by-hand]");
      if (lines === null) return null;
      const style = getComputedStyle(lines);
      const stops = [...style.backgroundImage.matchAll(/([\d.]+)px/g)].map(([, px]) => Number(px));
      const left =
        lines.getBoundingClientRect().left -
        body.getBoundingClientRect().left +
        Number.parseFloat(style.backgroundPositionX);
      return {
        first: (left + stops[0]!) / pxPerSecond,
        bar: (stops[3]! - stops[0]!) / pxPerSecond,
      };
    }, PX_PER_SECOND);
  /** When a clip comes in on the set's clock, by where it is drawn. */
  const startOf = async (position: number) => {
    const from = (await clipBody(1).boundingBox())!.x;
    return ((await clipBody(position).boundingBox())!.x - from) / PX_PER_SECOND;
  };
  const openTimeline = async () => {
    await page.getByRole("radio", { name: "Timeline" }).click();
    await expect(clip(1)).toBeVisible();
    const closer = page.getByRole("button", { name: "Zoom in (+)" });
    await expect(async () => {
      if (await closer.isEnabled()) await closer.click();
      await expect(closer).toBeDisabled({ timeout: 100 });
    }).toPass();
  };
  /** Everything the set keeps of its songs and what is done to them. */
  const savedEdits = async () => {
    const { items } = await call<{ items: Record<string, unknown>[] }>("get", `/v1/sets/${setId}`);
    return {
      trims: items.map(({ id, inSeconds, outSeconds }) => ({ id, inSeconds, outSeconds })),
      effects: await call<unknown>("get", `/v1/sets/${setId}/effects`),
    };
  };

  /** Taps with the T key at these gaps, with the page's clock stopped in between. */
  const tapAt = async (gapsMs: readonly number[]) => {
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    await page.keyboard.press("t");
    for (const gap of gapsMs) {
      await page.clock.runFor(gap);
      await page.keyboard.press("t");
    }
  };

  async function call<T>(method: "get" | "post", path: string, data?: unknown): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }
  const stored = (title: string) =>
    call<{ bpm: number | null; keySignature: string | null; firstBeatSeconds: number | null }>(
      "get",
      `/v1/tracks/${trackIds.get(title)}`,
    );

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");

    context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("console", (message) => {
      // The browser's own lines for the session probe before sign-in, and for
      // the save that one step has the server turn down.
      if (message.type() === "error" && !/status of (401|500)/.test(message.text())) {
        consoleErrors.push(message.text());
      }
    });
    page.on("pageerror", (error) => consoleErrors.push(error.message));
    page.on("request", (request) => {
      if (request.method() === "PATCH" && TRACK.test(new URL(request.url()).pathname)) {
        sent.push(request.postDataJSON());
      }
    });
    // Before the page has loaded, so that everything on it tells one time.
    await page.clock.install();

    await signUp(page, ACCOUNT);

    restoreLibrary = swapInAudioLibrary(root, [
      { title: TIMED, artist: "Tone", bpm: "174.00", key: "8A", seconds: 60, streaming: true },
      { title: FILE, artist: "Tone", bpm: "", key: "", seconds: 60, lowHz: 110, highHz: 5000 },
      { title: STREAMED, artist: "Cloud", bpm: "", key: "", seconds: 60, streaming: true },
    ]);
    await call("post", "/v1/graphs", { name: "Friday's graph" });
    await call("post", "/v1/imports/serato", {});
    const { items } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    trackIds = new Map(items.map(({ id, title }) => [title, id]));
    const mix = await call<{ id: string }>("post", "/v1/transitions", {
      fromTrackId: trackIds.get(FILE),
      toTrackId: trackIds.get(STREAMED),
      technique: "blend",
    });
    await call("patch", `/v1/transitions/${mix.id}`, { bars: 8 });
    setId = (await call<{ id: string }>("post", "/v1/sets", { name: "Friday" })).id;
    await call("post", `/v1/sets/${setId}/items`, { trackId: trackIds.get(FILE) });
    await call("post", `/v1/sets/${setId}/items`, { trackId: trackIds.get(STREAMED) });
    // Something to be moved by mistake: an end cut off one, an effect on the other.
    const { items: placed } = await call<{ items: { id: string }[] }>("get", `/v1/sets/${setId}`);
    await call("patch", `/v1/sets/${setId}/items/${placed[1]!.id}`, {
      inSeconds: null,
      outSeconds: 50,
    });
    await call("post", `/v1/sets/${setId}/effects`, {
      setItemId: placed[0]!.id,
      kind: "gain",
      startSeconds: 20.42,
      durationSeconds: 16,
      params: { from: 1, to: 0.5 },
    });
    await page.reload();
    await expect(row(TIMED)).toBeVisible();
  });

  test.beforeEach(() => {
    sent.length = 0;
  });

  test.afterEach(async () => {
    await page.clock.resume();
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  test("the library counts the songs with no tempo, and lists only those when asked", async () => {
    await expect(onlyWithout()).toHaveText(/2$/);
    await onlyWithout().click();
    await expect(onlyWithout()).toHaveAttribute("aria-pressed", "true");
    await expect(library().getByRole("row")).toHaveCount(2);
    await expect(row(TIMED)).toHaveCount(0);
  });

  test("tapping gives the tempo, and leaves a late tap out of it", async () => {
    await row(STREAMED).getByRole("button", { name: `Set the tempo of ${STREAMED}` }).click();
    await expect(dialog()).toContainText(`${STREAMED} by Cloud`);
    await expect(dialog()).toContainText("approximate");
    await expect(button("Save")).toBeDisabled();

    await tapAt([500, 500]);
    await expect(tapped()).toHaveText("1 more tap");
    await expect(tempo()).toHaveValue("");
    // The fifth is a fifth of a second late, and the one after it is not.
    for (const gap of [500, 700, 300, 500, 500, 500]) {
      await page.clock.runFor(gap);
      await page.keyboard.press("t");
    }
    await expect(tapped()).toHaveText("120 BPM from 9 taps");
    await expect(tempo()).toHaveValue("120");
    // FlowGraph is not playing it, so there is no telling where the taps were.
    await expect(firstBeat()).toHaveValue("");

    // After a pause the count starts again, and the field keeps what it has.
    await page.clock.runFor(2_100);
    await page.keyboard.press("t");
    await expect(tapped()).toHaveText("3 more taps");
    await expect(tempo()).toHaveValue("120");
  });

  test("taps that no song can have are not offered", async () => {
    await page.clock.runFor(2_100);
    await tempo().fill("");
    await tapAt([11, 11, 11, 11, 11]);
    await expect(tapped()).toHaveText("too fast for a tempo, tap once on every beat");
    await expect(tempo()).toHaveValue("");
    await page.clock.runFor(2_100);
    await tapAt([1_900, 1_900, 1_900]);
    await expect(tapped()).toHaveText("too slow for a tempo, tap on every beat");
    await expect(tempo()).toHaveValue("");
    await expect(button(/^Use your taps/)).toHaveCount(0);
  });

  test("the button taps too, and the tempo can be halved, doubled and rounded", async () => {
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 3000));
    const tap = button("Tap the beat");
    await tap.click();
    // Rounded to whole milliseconds, as a clock is: 87.1 and a little.
    for (let count = 0; count < 5; count += 1) {
      await page.clock.runFor(689);
      await tap.click();
    }
    await expect(tempo()).toHaveValue("87.1");
    await button("Round to 87").click();
    await expect(tempo()).toHaveValue("87");
    await expect(button("Round")).toBeDisabled();
    await button("Double").click();
    await expect(tempo()).toHaveValue("174");
    // Twice that is no tempo.
    await expect(button("Double")).toBeDisabled();
    await button("Halve").click();
    await expect(tempo()).toHaveValue("87");
  });

  test("a value that is not allowed is pointed out in words, and is not sent", async () => {
    await tempo().fill("300");
    await expect(dialog()).not.toContainText("between 40 and 250");
    await button("Save").click();
    await expect(dialog()).toContainText("A tempo is between 40 and 250 BPM.");
    await expect(tempo()).toBeFocused();
    await expect(tempo()).toHaveAttribute("aria-invalid", "true");

    await tempo().fill("124.5");
    await firstBeat().fill("2:00");
    await button("Save").click();
    await expect(dialog()).toContainText("after the end of the song, which is 1:00 long");
    expect(sent).toEqual([]);
  });

  test("a save that fails says so and loses nothing", async () => {
    await firstBeat().fill("0:01.25");
    await dialog().getByRole("button", { name: /Key$/ }).click();
    await page.getByRole("option", { name: "9A", exact: true }).click();

    await page.route(
      (url) => TRACK.test(url.pathname),
      (route) => route.fulfill({ status: 500, json: { statusCode: 500, message: "boom" } }),
    );
    await button("Save").click();
    await expect(dialog().getByRole("alert")).toHaveText(
      "The server could not save this. Try again.",
    );
    await expect(tempo()).toHaveValue("124.5");
    await expect(button("Save")).toBeFocused();
    await page.unrouteAll({ behavior: "wait" });
  });

  test("a save shows in the library at once, and takes the song off the list", async () => {
    sent.length = 0;
    await save();
    expect(sent).toEqual([{ bpm: 124.5, keySignature: "9A", firstBeatSeconds: 1.25 }]);

    await expect(row(STREAMED)).toHaveCount(0);
    await expect(onlyWithout()).toHaveText(/1$/);
    // The next one to do has moved up, and the keyboard is on it.
    await expect(row(FILE)).toBeFocused();

    await onlyWithout().click();
    await expect(row(STREAMED)).toHaveAccessibleName(
      /125 BPM, set by hand, Camelot key 9A, set by hand/,
    );
    // The one that came with its song is not marked.
    await expect(row(TIMED)).toHaveAccessibleName(/174 BPM, Camelot key 8A, /);
    await expect(row(STREAMED).locator("[data-by-hand]")).toHaveCount(2);
    await expect(row(TIMED).locator("[data-by-hand]")).toHaveCount(0);
  });

  test("tapping along to a song that plays here sets its first beat too", async () => {
    await openFor(FILE);
    // A tempo that is there already is right, and closer than taps come.
    await tempo().fill("120");
    await button("Play the song").click();
    await expect(button("Pause the song")).toBeVisible();
    // A file that was slow to start is moved once, a second in, to where the
    // set's clock is. Taps on either side of that have no first beat in common.
    await expect.poll(() => heardAt(FILE)).toBeGreaterThan(1.8);

    // In real time, as the audio runs: what the page's clock is told would be
    // no time at all to the player.
    const from = (await heardAt(FILE))!;
    for (let count = 0; count < 6; count += 1) {
      await page.keyboard.press("t");
      await page.waitForTimeout(500);
    }
    await expect(tapped()).toHaveText(/^1[012]\d(\.\d)? BPM from 6 taps$/);
    await expect(tempo()).toHaveValue("120");
    await expect(firstBeat()).toHaveValue(/^0:0\d\.\d{3}$/);
    await expect(dialog()).toContainText("Taken from your first tap");
    const taken = await firstBeat().inputValue();
    // Where the song was at the first of them.
    expect(Math.abs(Number(taken.slice(2)) - from)).toBeLessThan(0.15);
    await button("Pause the song").click();
    await expect(button("Play the song")).toBeVisible();
    // The taps only offer theirs, unless they come to the same.
    const byTaps = (await tapped().innerText()).split(" ")[0]!;
    await expect(button(`Use your taps ${byTaps}`)).toHaveCount(byTaps === "120" ? 0 : 1);

    // One that is typed is the DJ's, and the taps only offer another.
    await firstBeat().fill("0:00.42");
    await expect(button(`Use your first tap ${taken}`)).toBeVisible();
    await save();
    expect(await stored(FILE)).toMatchObject({ bpm: 120, firstBeatSeconds: 0.42 });
  });

  test("the Timeline counts beats and bars from the first beat", async () => {
    await openTimeline();
    await expect(clip(1)).toHaveAccessibleName(/tempo set by hand/);
    await expect(clip(2)).toHaveAccessibleName(/tempo set by hand, key set by hand/);
    const bars = await barsOn(1);
    expect(bars!.first).toBeCloseTo(0.42, 2);
    expect(bars!.bar).toBeCloseTo(2, 2);
    // Eight of its bars before the end of the first song.
    expect(await startOf(2)).toBeCloseTo(44, 1);

    const ruler = page.getByTestId("time-ruler");
    const box = (await ruler.boundingBox())!;
    const at = (seconds: number) => [box.x + seconds * PX_PER_SECOND, box.y + 6] as const;
    await page.mouse.click(...at(21));
    expect((await transport()).cursor).toBeCloseTo(20.92, 3);
    await page.getByRole("button", { name: /, what to snap to$/ }).click();
    await page.getByRole("menuitemradio", { name: /^Bars/ }).click();
    await page.mouse.click(...at(21));
    expect((await transport()).cursor).toBeCloseTo(20.42, 3);

    // And a loop over it, from bar to bar.
    await page.keyboard.down("Shift");
    await page.mouse.move(...at(8.1));
    await page.mouse.down();
    await page.mouse.move(...at(11), { steps: 3 });
    await page.mouse.move(...at(14.2), { steps: 3 });
    await page.mouse.up();
    await page.keyboard.up("Shift");
    const { loop } = await transport();
    expect(loop![0]).toBeCloseTo(8.42, 3);
    expect(loop![1]).toBeCloseTo(14.42, 3);
  });

  test("another tempo lays the Timeline out again, and moves nothing that is saved", async () => {
    const before = await savedEdits();
    expect(before.trims[1]).toMatchObject({ outSeconds: 50 });
    expect(JSON.stringify(before.effects)).toContain('"startSeconds":20.42');
    await clip(1).click();
    await expect(inspector().getByText("Set by hand", { exact: true })).toHaveCount(2);
    await expect(inspector()).toContainText("First beat");
    await expect(inspector()).toContainText("0:00.420");

    const change = inspector().getByRole("button", { name: "Set tempo and key…" });
    await change.click();
    await expect(firstBeat()).toHaveValue("0:00.420");
    await tempo().fill("96");
    await save();
    expect(sent).toEqual([{ bpm: 96 }]);
    await expect(change).toBeFocused();

    // Two and a half seconds a bar, from the same first beat.
    await expect.poll(async () => (await barsOn(1))?.bar).toBeCloseTo(2.5, 2);
    expect((await barsOn(1))!.first).toBeCloseTo(0.42, 2);
    await expect.poll(() => startOf(2)).toBeCloseTo(40, 1);
    expect(await savedEdits()).toEqual(before);
  });

  test("what was set is kept, and an import does not take it", async () => {
    await call("post", "/v1/imports/serato", {});
    await page.reload();
    await expect(row(STREAMED)).toHaveAccessibleName(
      /125 BPM, set by hand, Camelot key 9A, set by hand/,
    );
    await expect(row(FILE)).toHaveAccessibleName(/96 BPM, set by hand/);
    // Every song has a tempo now, so there is nothing to offer.
    await expect(onlyWithout()).toHaveCount(0);
    await openTimeline();
    expect((await barsOn(1))!.first).toBeCloseTo(0.42, 2);
    await openFor(STREAMED);
    await expect(firstBeat()).toHaveValue("0:01.250");
    await button("Cancel").click();
  });

  test("a tempo that came with its song can be changed and not taken away", async () => {
    await openFor(TIMED);
    await tempo().fill("");
    await button("Save").click();
    await expect(dialog()).toContainText("This tempo came with the song.");
    await button("Cancel").click();
    expect(sent).toEqual([]);
  });

  test("the keys stay with the dialog when a button there has done all it can", async () => {
    await openFor(TIMED);
    const tap = button("Tap the beat");
    await tempo().fill("126.9");
    await button("Round to 127").click();
    await expect(button("Round")).toBeDisabled();
    await expect(tap).toBeFocused();
    await page.keyboard.press("t");
    await expect(tapped()).toHaveText("3 more taps");
    await page.keyboard.press("Space");
    await expect(tapped()).toHaveText("2 more taps");

    // A key that is held down is one tap, however long it is held.
    await page.waitForTimeout(2_100);
    for (const key of ["t", "Space"]) {
      for (let count = 0; count < 5; count += 1) await page.keyboard.down(key);
      await page.keyboard.up(key);
    }
    await expect(tapped()).toHaveText("2 more taps");

    // From a field to a button that goes on working, it stays on the button.
    await tempo().fill("60");
    await button("Double").click();
    await expect(tempo()).toHaveValue("120");
    await expect(button("Double")).toBeFocused();

    // By the keyboard too, and at the end of what a tempo can be. With the
    // page's clock stopped, because in a tab that is not on screen a timer can
    // take a second, and whatever is pressed meanwhile goes to the page behind.
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    for (const [name, from, to] of [
      ["Double", "125", "250"],
      ["Halve", "80", "40"],
    ] as const) {
      await tempo().fill(from);
      await button(name).focus();
      await page.keyboard.press("Enter");
      await expect(tempo()).toHaveValue(to);
      await expect(button(name)).toBeDisabled();
      await expect(tap).toBeFocused();
    }
    await page.clock.resume();

    // Not even a Space that reaches the page behind plays the set.
    await page.evaluate(() => {
      (document.activeElement as HTMLElement).blur();
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    });
    expect((await transport()).status).toBe("stopped");
    await expect(tap).toBeFocused();

    // The list of keys gives it back to what opened it.
    const picker = dialog().getByRole("button", { name: /Key$/ });
    await picker.click();
    await page.getByRole("option", { name: "3B", exact: true }).click();
    await expect(picker).toBeFocused();
    await page.waitForTimeout(150);
    await expect(picker).toBeFocused();

    // A press beside the dialog loses nothing, and Escape is there to leave.
    await page.mouse.click(5, 5);
    await expect(tempo()).toHaveValue("40");
    await page.waitForTimeout(2_100);
    await page.keyboard.press("t");
    await expect(tapped()).toHaveText("3 more taps");
    await page.keyboard.press("Escape");
    await expect(dialog()).toBeHidden();

    // With nothing in it to lose, a press beside it is enough.
    await openFor(TIMED);
    await expect(tempo()).toHaveValue("174");
    await page.mouse.click(5, 5);
    await expect(dialog()).toBeHidden();
    expect(sent).toEqual([]);
  });

  test("clearing it brings the ways to set it back", async () => {
    await openFor(STREAMED);
    await expect(tempo()).toHaveValue("124.5");
    await expect(dialog()).toContainText("Set by hand. Empty the field to take it back.");
    await tempo().fill("");
    await save();
    expect(sent).toEqual([{ bpm: null }]);
    await expect(
      row(STREAMED).getByRole("button", { name: `Set the tempo of ${STREAMED}` }),
    ).toBeVisible();
    await expect(onlyWithout()).toHaveText(/1$/);
    // Without a tempo there is nothing to count from the first beat.
    await expect.poll(() => barsOn(2)).toBeNull();
  });

  test("a clip and the inspector offer it for a song with no tempo", async () => {
    await clip(2).click();
    await inspector().getByRole("button", { name: `Set the tempo of ${STREAMED}` }).click();
    await expect(dialog()).toContainText(STREAMED);
    await button("Cancel").click();

    await clipBody(2).getByRole("button", { name: `Set the tempo of ${STREAMED}` }).click();
    await expect(tempo()).toHaveValue("");
    // The first beat is still there, and counts again with a tempo to count at.
    await expect(firstBeat()).toHaveValue("0:01.250");
    await tempo().fill("100");
    await save();
    await expect.poll(async () => (await barsOn(2))?.first).toBeCloseTo(1.25, 2);
    // The button is gone, and the keyboard is on the clip that had it.
    await expect(clip(2)).toBeFocused();
  });

  test("a fast song has bar lines too, at any zoom, and says which bars they are", async () => {
    await call("post", `/v1/sets/${setId}/items`, { trackId: trackIds.get(TIMED) });
    await page.reload();
    await openTimeline();
    // Its tempo came with it, and nobody has said where a bar starts.
    expect(await barsOn(3)).toBeNull();

    await openFor(TIMED);
    await firstBeat().fill("0:00.3");
    await save();
    expect(sent).toEqual([{ firstBeatSeconds: 0.3 }]);
    await expect(
      page.getByText(`Saved ${TIMED}: first beat at 0:00.300.`, { exact: true }).first(),
    ).toBeAttached();

    // A bar of 174 BPM is eleven pixels, so there is a line for every other one.
    const barSeconds = 240 / 174;
    await expect.poll(async () => (await barsOn(3))?.first).toBeCloseTo(0.3, 2);
    expect((await barsOn(3))!.bar).toBeCloseTo(2 * barSeconds, 2);
    await clip(3).scrollIntoViewIfNeeded();
    await clip(3).hover();
    await expect(page.getByRole("tooltip")).toContainText(
      "Bars counted from 0:00.300, set by hand. A line every 2 bars, a wider one every 16",
    );
    await page.getByRole("button", { name: /^Zoom out/ }).click();
    await expect.poll(async () => (await barsOn(3)) !== null).toBe(true);
  });

  test("the page reported no errors", () => {
    expect(consoleErrors).toEqual([]);
  });
});

/** In the order the library lists them: the ones with a tempo first. */
const DONE = "Awake";
const TO_DO = ["Blue", "Cobalt", "Denim", "Ebony"] as const;

test.describe("the songs with no tempo, one after another", () => {
  let context: BrowserContext;
  let page: Page;
  let trackIds: ReadonlyMap<string, string>;
  let restoreLibrary: () => void = () => undefined;
  /** What the dialog has asked the server to change, and of which song. */
  const sent: [string, unknown][] = [];

  const library = () => page.getByRole("grid", { name: "Tracks" });
  const row = (title: string) => library().getByRole("row", { name: new RegExp(`^${title} by `) });
  const oneByOne = () => page.getByRole("button", { name: "Set tempos one by one…" });
  const dialog = () => page.getByRole("dialog", { name: "Set tempo and key" });
  const tempo = () => dialog().getByRole("textbox", { name: "Tempo in BPM" });
  const button = (name: string) => dialog().getByRole("button", { name, exact: true });
  const transportStatus = () =>
    page.evaluate(
      async (path) => (await import(path)).usePlayback.getState().status as string,
      PLAYBACK,
    );
  /** The song in front, where that is among them, and Tap ready for it. */
  const expectOn = async (title: string, place: string | null) => {
    await expect(dialog()).toContainText(`${title} by Tone`);
    if (place === null) await expect(dialog()).not.toContainText("without a tempo");
    else await expect(dialog()).toContainText(`${place} without a tempo`);
    await expect(button("Tap the beat")).toBeFocused();
    await expect(page.getByTestId("tap-reading")).toHaveText("on every beat");
  };
  const openFor = async (title: string) => {
    await row(title).getByRole("button", { name: `More for ${title}` }).click();
    await page.getByRole("menuitem", { name: "Set tempo and key…" }).click();
  };
  const tempos = async () => {
    const { items } = (await (await page.request.get("/v1/tracks?limit=100")).json()) as {
      items: { title: string; bpm: number | null }[];
    };
    return Object.fromEntries(items.map(({ title, bpm }) => [title, bpm]));
  };
  async function post<T>(path: string, data: unknown): Promise<T> {
    const response = await page.request.post(path, { data });
    expect(response.ok(), `${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");
    context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (request.method() !== "PATCH" || !TRACK.test(pathname)) return;
      const title = [...trackIds].find(([, id]) => pathname.endsWith(id))?.[0] ?? pathname;
      sent.push([title, request.postDataJSON()]);
    });
    await signUp(page, { ...ACCOUNT, email: `e2e-tempo-one-by-one-${Date.now()}@example.test` });

    restoreLibrary = swapInAudioLibrary(root, [
      { title: DONE, artist: "Tone", bpm: "128.00", key: "8A", seconds: 60, streaming: true },
      { title: TO_DO[0], artist: "Tone", bpm: "", key: "", seconds: 60, lowHz: 110, highHz: 5000 },
      ...TO_DO.slice(1).map((title) => ({
        title,
        artist: "Tone",
        bpm: "",
        key: "",
        seconds: 60,
        streaming: true,
      })),
    ]);
    await post("/v1/graphs", { name: "Friday's graph" });
    await post("/v1/imports/serato", {});
    const { items } = (await (await page.request.get("/v1/tracks?limit=100")).json()) as {
      items: { id: string; title: string }[];
    };
    trackIds = new Map(items.map(({ id, title }) => [title, id]));
    const { id } = await post<{ id: string }>("/v1/sets", { name: "Friday" });
    await post(`/v1/sets/${id}/items`, { trackId: trackIds.get(TO_DO[0]) });
    await page.reload();
    await expect(row(DONE)).toBeVisible();
  });

  test.beforeEach(() => {
    sent.length = 0;
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  test("saves one, skips one, saves another and is left with Escape", async () => {
    await oneByOne().click();
    await expectOn("Blue", "1 of 4");
    await expect(dialog()).toContainText("What you save is kept when you leave.");
    await expect(button("Save and next")).toBeDisabled();
    const isSameDialog = await dialog().evaluateHandle((element) => element);

    // What was started for a song does not go on into the next one's taps.
    await button("Play the song").click();
    await expect(button("Pause the song")).toBeVisible();
    await tempo().fill("120");
    await button("Save and next").click();
    await expectOn("Cobalt", "2 of 4");
    await expect(dialog().getByRole("status").first()).toHaveText(
      "Saved Blue: 120 BPM. The music is paused. Now Cobalt by Tone, 2 of 4 without a tempo.",
    );
    expect(await transportStatus()).toBe("paused");
    await expect(tempo()).toHaveValue("");
    // The dialog stayed where it was, and did not close and open again.
    expect(await dialog().evaluate((now, before) => now === before, isSameDialog)).toBe(true);

    // The library is read again in the middle, as after an import.
    await page.evaluate(
      async (path) => (await import(path)).refreshLibrary(),
      "/src/state/library-refresh.ts",
    );
    await expectOn("Cobalt", "2 of 4");

    await tempo().fill("99");
    await button("Skip").click();
    await expectOn("Denim", "3 of 4");
    await expect(dialog()).toContainText("Skipped Cobalt.");
    expect(sent).toEqual([["Blue", { bpm: 120 }]]);

    // One that is not saved stays in front, with why.
    await page.route(
      (url) => TRACK.test(url.pathname),
      (route) => route.fulfill({ status: 500, json: { statusCode: 500, message: "boom" } }),
    );
    await tempo().fill("90");
    await button("Save and next").click();
    await expect(dialog().getByRole("alert")).toHaveText(
      "The server could not save this. Try again.",
    );
    await expect(dialog()).toContainText("Denim by Tone");
    await expect(dialog()).toContainText("3 of 4 without a tempo");
    await expect(tempo()).toHaveValue("90");
    await expect(button("Save and next")).toBeFocused();
    await page.unrouteAll({ behavior: "wait" });

    // Enter in a field goes on too, now that this is about all of them. Tap is
    // ready even when the save is quicker than the finger on the key.
    await tempo().focus();
    await page.keyboard.down("Enter");
    await expectOn("Ebony", "4 of 4");
    await page.keyboard.up("Enter");
    await expect(page.getByTestId("tap-reading")).toHaveText("on every beat");
    await expect(dialog()).toContainText("Saved Denim: 90 BPM.");
    await expect(button("Save and next")).toHaveCount(0);
    await expect(button("Skip")).toHaveCount(0);

    await tempo().fill("100");
    await page.keyboard.press("Escape");
    await expect(dialog()).toBeHidden();
    await expect(oneByOne()).toBeFocused();
    expect(sent).toEqual([
      ["Blue", { bpm: 120 }],
      ["Denim", { bpm: 90 }],
      ["Denim", { bpm: 90 }],
    ]);
    expect(await tempos()).toEqual({ Awake: 128, Blue: 120, Cobalt: null, Denim: 90, Ebony: null });
    await expect(page.getByRole("button", { name: /^Only songs with no tempo/ })).toHaveText(/2$/);
  });

  test("a song opened by itself can go on from there, and the first ones come round", async () => {
    await openFor("Ebony");
    await expectOn("Ebony", "2 of 2");
    // There and empty, so that a screen reader says what comes into it.
    await expect(dialog().getByRole("status").first()).toHaveText("");
    await button("Skip").click();
    await expectOn("Cobalt", "1 of 2");
    await expect(button("Skip")).toHaveCount(0);
    await button("Cancel").click();
    await expect(dialog()).toBeHidden();

    // From one that has a tempo there is nothing to skip.
    await openFor(DONE);
    await expectOn(DONE, null);
    await expect(button("Skip")).toHaveCount(0);
    await tempo().fill("127");
    await button("Save and next").click();
    await expectOn("Cobalt", "1 of 2");
    await button("Cancel").click();
    expect(sent).toEqual([[DONE, { bpm: 127 }]]);
  });

  test("a set that was playing already plays on, and the dialog says so", async () => {
    await page.evaluate(
      async (path) => (await import(path)).usePlayback.getState().playFrom(0),
      PLAYBACK,
    );
    await expect.poll(transportStatus).toBe("playing");
    await oneByOne().click();
    await expectOn("Cobalt", "1 of 2");
    await button("Skip").click();
    await expectOn("Ebony", "2 of 2");
    await expect(dialog()).toContainText("Skipped Cobalt. The set is still playing.");
    expect(await transportStatus()).toBe("playing");
    await button("Cancel").click();
    await page.evaluate(
      async (path) => (await import(path)).usePlayback.getState().stop(),
      PLAYBACK,
    );
    expect(sent).toEqual([]);
  });

  test("the last one takes the way in with it, and the keyboard is on the list", async () => {
    await oneByOne().click();
    await tempo().fill("100");
    await button("Save and next").click();
    await expectOn("Ebony", "2 of 2");
    await tempo().fill("101");
    await button("Save").click();
    await expect(dialog()).toBeHidden();
    await expect(oneByOne()).toHaveCount(0);
    await expect(library().locator("[role=row]:focus")).toHaveCount(1);
    expect(await tempos()).toEqual({ Awake: 127, Blue: 120, Cobalt: 100, Denim: 90, Ebony: 101 });
  });
});
