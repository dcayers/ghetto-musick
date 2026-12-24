import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { swapInAudioLibrary } from "./fixture-library.js";

/**
 * The Timeline's layers in the other three views: the effects a set has, and
 * what is playing, on the Graph, in the List and in the Booth.
 *
 * Two songs of two minutes at 120 BPM that the browser really plays, mixed
 * over the last sixteen seconds of the first, and a third that is on the graph
 * and not in the set. The set, its mix and its effects are made through the
 * API: laying them by hand is `timeline-effects.spec.ts`.
 *
 * Playing is waited for and never read once. To look at a moment, the
 * transport is sent there: a run is not spent listening to it come round.
 */

const SONGS = [
  { title: "Low Road", artist: "Tone", bpm: "120.00", key: "8A", seconds: 120, lowHz: 110 },
  { title: "High Road", artist: "Tone", bpm: "120.00", key: "9A", seconds: 120, lowHz: 180 },
  { title: "Side Road", artist: "Tone", bpm: "120.00", key: "10A", seconds: 120, lowHz: 260 },
] as const;
const [LOW, HIGH, SIDE] = SONGS;

/** The first song's, in the order they come: at 1:00 for 24 s, and at 1:30 for 8. */
const SENTENCE = "2 effects: High-pass closing at 1:00, Echo ½ beat at 1:30";
/** The mix is eight bars: from 1:44 to 2:00 on the set's clock. */
const IN_FILTER = 62;
const IN_MIX = 110;
const IN_SECOND = 150;

const ACCOUNT = {
  name: "Layer Reader",
  email: `e2e-view-layers-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

/** The browser's own line for the session probe before sign-in; see `workspace.spec.ts`. */
const EXPECTED_CONSOLE_NOISE = [/401 \(Unauthorized\)/];

const PLAYBACK = "/src/state/playback.ts";

test.describe.configure({ mode: "serial" });

test.describe("effects and playing, outside the Timeline", () => {
  let context: BrowserContext;
  let page: Page;
  let restoreLibrary: () => void = () => undefined;
  const consoleErrors: string[] = [];

  const view = (name: "Graph" | "Timeline" | "List") => page.getByRole("radio", { name });
  const strip = () => page.getByRole("region", { name: "Playback" });
  const inspector = () =>
    page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Inspector", exact: true }) });
  /** A song's node, by the start of its name. */
  const node = (title: string) => page.locator(`.react-flow__node[aria-label^="${title} by"]`);
  const effectsOn = (title: string) => node(title).getByRole("button", { name: /^\d+ effects?: / });
  const edgeLabels = () => page.locator(".react-flow__edgelabel-renderer");
  const edge = (from: string, to: string) =>
    edgeLabels().getByRole("button", { name: new RegExp(` from ${from} to ${to}, `) });
  const row = (title: string) =>
    page
      .getByRole("grid", { name: "Set list, Friday" })
      .locator("tbody tr")
      .filter({ has: page.getByRole("rowheader", { name: title }) });
  const mark = (name: string) =>
    row(LOW.title).getByRole("button", { name: new RegExp(`^${name}`) });
  const booth = () => page.getByRole("region", { name: /^Booth view/ });

  const seek = (seconds: number) =>
    page.evaluate(
      async ([path, to]) => {
        const { usePlayback } = await import(path as string);
        usePlayback.getState().seek(to);
      },
      [PLAYBACK, seconds] as const,
    );
  /** Play, Pause and Stop where the strip cannot be pressed: the booth is over it. */
  const transport = (what: "play" | "pause" | "stop") =>
    page.evaluate(
      async ([path, action]) => {
        const { usePlayback } = await import(path as string);
        usePlayback.getState()[action as "play"]();
      },
      [PLAYBACK, what] as const,
    );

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
    restoreLibrary = swapInAudioLibrary(root, SONGS);

    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("console", (message) => {
      const text = message.text();
      if (message.type() === "error" && !EXPECTED_CONSOLE_NOISE.some((p) => p.test(text))) {
        consoleErrors.push(text);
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
    const [low, high, side] = [idOf(LOW.title), idOf(HIGH.title), idOf(SIDE.title)];
    await call("post", `/v1/graphs/${graph.id}/nodes/batch`, {
      nodes: [
        { trackId: low, x: 0, y: 0 },
        { trackId: high, x: 560, y: 120 },
        { trackId: side, x: 0, y: 260 },
      ],
    });
    const mix = await call<{ id: string }>("post", "/v1/transitions", {
      fromTrackId: low,
      toTrackId: high,
      technique: "long-blend",
      tags: [],
    });
    await call("patch", `/v1/transitions/${mix.id}`, { bars: 8 });
    const set = await call<{ id: string }>("post", "/v1/sets", { name: "Friday" });
    const first = await call<{ id: string }>("post", `/v1/sets/${set.id}/items`, { trackId: low });
    await call("post", `/v1/sets/${set.id}/items`, { trackId: high });
    // The later one first: they are listed as they are played.
    for (const effect of [
      {
        kind: "echo",
        startSeconds: 90,
        durationSeconds: 8,
        params: { beats: 0.5, feedback: 0.5, mix: 0.5 },
      },
      {
        kind: "filter",
        startSeconds: 60,
        durationSeconds: 24,
        params: { mode: "highpass", from: 0, to: 0.7 },
      },
    ]) {
      await call("post", `/v1/sets/${set.id}/effects`, { setItemId: first.id, ...effect });
    }
    await page.reload();
    await expect(edge(LOW.title, HIGH.title)).toBeVisible();
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  test("a node says which effects its song has, and one without has nothing", async () => {
    await expect(effectsOn(LOW.title)).toHaveAccessibleName(`${SENTENCE}. Open in the timeline`);
    await expect(effectsOn(LOW.title)).toHaveText("2");
    await expect(node(LOW.title)).toHaveAttribute("aria-label", /, 2 effects$/);

    // From somewhere else: the page has just loaded, and a tooltip is only
    // opened for a pointer that has been seen to move.
    await page.mouse.move(700, 700);
    await effectsOn(LOW.title).hover();
    await expect(page.getByRole("tooltip")).toHaveText(SENTENCE);
    await page.mouse.move(700, 700);

    await expect(node(HIGH.title)).toBeVisible();
    await expect(node(SIDE.title)).toBeVisible();
    await expect(effectsOn(HIGH.title)).toHaveCount(0);
    await expect(effectsOn(SIDE.title)).toHaveCount(0);
  });

  test("the mark opens the timeline with the first effect selected and in view", async () => {
    const clip = page.getByRole("button", {
      name: "Filter: High-pass closing, on Low Road at 1:00, 12 bars",
    });

    await effectsOn(LOW.title).click();
    await expect(view("Timeline")).toBeChecked();
    await expect(clip).toHaveAttribute("aria-current", "true");
    await expect(clip).toBeInViewport();
    await expect(clip).toBeFocused();
    await expect(inspector()).toContainText("High-pass");

    // The same by keyboard, from the node's one inner stop.
    await view("Graph").click();
    await effectsOn(LOW.title).focus();
    await page.keyboard.press("Enter");
    await expect(view("Timeline")).toBeChecked();
    await expect(clip).toBeFocused();
    await view("Graph").click();
  });

  test("a mix is heard from its edge, which shows it, and stopped there", async () => {
    await edge(LOW.title, HIGH.title).click();
    await edgeLabels().getByRole("button", { name: "Hear this mix" }).click();

    await expect(strip()).toContainText(`Hearing the mix into ${HIGH.title}`);
    await expect(edge(LOW.title, HIGH.title)).toHaveAccessibleName(/, selected, playing$/);
    await expect(page.locator(".react-flow__edges path[data-playing]")).toHaveCount(1);
    await expect(node(LOW.title).locator("[data-playing]")).toBeVisible();
    await expect(node(SIDE.title).locator("[data-playing]")).toHaveCount(0);

    await edgeLabels().getByRole("button", { name: "Stop" }).click();
    await expect(strip()).toBeHidden();
    await expect(edge(LOW.title, HIGH.title)).toHaveAccessibleName(/, selected$/);
    await expect(page.locator("[data-playing]")).toHaveCount(0);
  });

  test("while the set plays, the graph marks the song that is on, and the mix", async () => {
    await page.getByRole("button", { name: "Play set" }).click();
    await expect(node(LOW.title).locator("[data-playing]")).toBeVisible();
    await expect(node(HIGH.title).locator("[data-playing]")).toHaveCount(0);
    await expect(edge(LOW.title, HIGH.title)).not.toHaveAttribute("data-playing");

    await seek(IN_MIX);
    await expect(node(HIGH.title).locator("[data-playing]")).toBeVisible();
    await expect(node(LOW.title).locator("[data-playing]")).toBeVisible();
    await expect(edge(LOW.title, HIGH.title)).toHaveAttribute("data-playing");

    await seek(IN_SECOND);
    await expect(node(LOW.title).locator("[data-playing]")).toHaveCount(0);
    await expect(edge(LOW.title, HIGH.title)).not.toHaveAttribute("data-playing");
  });

  test("the list marks the row that is on, and the effect while it sounds", async () => {
    await view("List").click();
    await expect(row(HIGH.title)).toContainText("Playing");
    await expect(row(LOW.title)).not.toContainText("Playing");

    await seek(IN_FILTER);
    await expect(row(LOW.title)).toContainText("Playing");
    await expect(row(HIGH.title)).not.toContainText("Playing");
    await expect(mark("Filter")).toHaveAttribute("data-sounding");
    await expect(mark("Echo")).not.toHaveAttribute("data-sounding");

    await strip().getByRole("button", { name: "Stop playback" }).click();
    await expect(page.locator("[data-playing]")).toHaveCount(0);
  });

  test("a mark in the list opens that effect, and Delete there is about the effect", async () => {
    await expect(row(LOW.title)).toContainText("2 effects");
    await mark("Echo: ½ beat, on Low Road at 1:30, 4 bars").click();
    await expect(mark("Echo")).toHaveAttribute("aria-current", "true");
    await expect(inspector()).toContainText("Echo");
    await page.keyboard.press("Escape");
    await expect(mark("Echo")).not.toHaveAttribute("aria-current");

    // By the grid's own keys, from the row across to the second mark in it.
    await row(LOW.title).getByRole("rowheader").click();
    await expect(async () => {
      await page.keyboard.press("ArrowRight");
      await expect(mark("Echo")).toBeFocused({ timeout: 200 });
    }).toPass();

    const removed = page.waitForResponse(
      (response) => response.request().method() === "DELETE" && /\/effects\//.test(response.url()),
    );
    await page.keyboard.press("Delete");
    expect((await removed).ok()).toBe(true);
    await expect(row(LOW.title)).toContainText("1 effect");
    await expect(row(LOW.title)).toBeFocused();

    const restored = page.waitForResponse(
      (response) => response.request().method() === "POST" && /\/effects$/.test(response.url()),
    );
    await page.keyboard.press("ControlOrMeta+z");
    expect((await restored).ok()).toBe(true);
    await expect(row(LOW.title)).toContainText("2 effects");
  });

  test("the list opens a mix, and lets it be heard", async () => {
    await row(LOW.title)
      .getByRole("button", { name: /^Long blend from Low Road to High Road/ })
      .click();
    await expect(inspector().getByRole("button", { name: "Hear this mix" })).toBeVisible();

    await row(LOW.title)
      .getByRole("button", { name: "Hear this mix: Low Road into High Road" })
      .click();
    await expect(strip()).toContainText(`Hearing the mix into ${HIGH.title}`);
    await expect(row(LOW.title)).toContainText("Playing");
    await row(LOW.title).getByRole("button", { name: "Stop: Low Road into High Road" }).click();
    await expect(strip()).toBeHidden();
  });

  test("the booth calls the cues out, and follows Play", async () => {
    await page.getByRole("button", { name: "Open booth view" }).click();
    const cues = booth().getByRole("list", { name: `Effects on ${LOW.title}` });
    await expect(cues.getByRole("listitem")).toHaveText([
      /1:00\s*High-pass closing · 12 bars/,
      /1:30\s*Echo ½ beat · 4 bars/,
    ]);
    await expect(booth().getByRole("list", { name: `Effects on ${HIGH.title}` })).toHaveCount(0);
    const playedIt = booth().getByRole("button", { name: "Played it" });
    await expect(playedIt).toBeVisible();

    await transport("play");
    await expect(playedIt).toHaveCount(0);
    await expect(cues.locator("[aria-current]")).toHaveCount(0);
    await seek(IN_FILTER);
    await expect(cues.locator("[aria-current]")).toHaveText(/High-pass closing/);

    // Through the mix it is still the first song's, and then the second's.
    await seek(IN_MIX);
    await expect(cues.locator("[aria-current]")).toHaveCount(0);
    await expect(booth()).toContainText("1 of 2");
    await seek(IN_SECOND);
    await expect(booth()).toContainText("2 of 2");
    await expect(cues).toHaveCount(0);

    // Not playing, it is the DJ who says what has been played.
    await transport("pause");
    await expect(playedIt).toBeVisible();
    await expect(booth()).toContainText("2 of 2");
    await transport("stop");
    await page.keyboard.press("Escape");
    await expect(booth()).toBeHidden();
  });

  test("nothing went wrong in the console on the way", () => {
    expect(consoleErrors).toEqual([]);
  });
});
