import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { swapInAudioLibrary } from "./fixture-library.js";

/**
 * A tempo, a key and a first beat that the DJ sets (ADR-0019).
 *
 * One journey: from the Library's list of songs with no tempo, through the
 * dialog, and back to see that it was kept. What taps come to is unit-tested
 * in `apps/web/src/lib/tap-tempo.test.ts`. Here they are made against a clock
 * that stands still in between, so that what comes out is one number.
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

const PLAYBACK = "/src/state/playback.ts";
const TRACK = /^\/v1\/tracks\/[^/]+$/;

test.describe.configure({ mode: "serial" });

test.describe("a tempo set by hand", () => {
  let context: BrowserContext;
  let page: Page;
  let trackIds: ReadonlyMap<string, string>;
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
  const button = (name: string | RegExp) => dialog().getByRole("button", { name });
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

  /** How far into the set the transport is. */
  const playedSeconds = () =>
    page.evaluate(
      async (path) => (await import(path)).usePlayback.getState().positionSeconds as number,
      PLAYBACK,
    );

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

    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await expect(page.getByRole("button", { name: /create a graph/i })).toBeVisible();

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
    const { id: setId } = await call<{ id: string }>("post", "/v1/sets", { name: "Friday" });
    await call("post", `/v1/sets/${setId}/items`, { trackId: trackIds.get(FILE) });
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
    await expect(row(STREAMED)).toHaveAccessibleName(/125 BPM, Camelot key 9A/);
  });

  test("tapping along to a song that plays here sets its first beat too", async () => {
    await openFor(FILE);
    await button("Play the song").click();
    await expect(button("Pause the song")).toBeVisible();
    // Under way, and not only asked for: a file has to load first.
    await expect.poll(playedSeconds).toBeGreaterThan(0.2);

    await tapAt([500, 500, 500, 500, 500]);
    await expect(tempo()).toHaveValue("120");
    await expect(firstBeat()).toHaveValue(/^0:0\d\.\d{3}$/);
    await expect(dialog()).toContainText("Taken from your first tap");
    const taken = await firstBeat().inputValue();
    await page.clock.resume();
    await button("Pause the song").click();
    await expect(button("Play the song")).toBeVisible();

    // One that is typed is the DJ's, and the taps only offer another.
    await firstBeat().fill("0:00.42");
    await expect(button(`Use your first tap ${taken}`)).toBeVisible();
    await save();
    expect(await stored(FILE)).toMatchObject({ bpm: 120, firstBeatSeconds: 0.42 });
  });

  test("what was set is kept, and an import does not take it", async () => {
    await call("post", "/v1/imports/serato", {});
    await page.reload();
    await expect(row(STREAMED)).toHaveAccessibleName(/125 BPM, Camelot key 9A/);
    await expect(row(FILE)).toHaveAccessibleName(/120 BPM/);
    // Every song has a tempo now, so there is nothing to offer.
    await expect(onlyWithout()).toHaveCount(0);
  });

  test("clearing it brings the way to set it back", async () => {
    await openFor(STREAMED);
    await expect(tempo()).toHaveValue("124.5");
    await tempo().fill("");
    await save();
    expect(sent).toEqual([{ bpm: null }]);
    await expect(
      row(STREAMED).getByRole("button", { name: `Set the tempo of ${STREAMED}` }),
    ).toBeVisible();
    await expect(onlyWithout()).toHaveText(/1$/);
  });

  test("the page reported no errors", () => {
    expect(consoleErrors).toEqual([]);
  });
});
