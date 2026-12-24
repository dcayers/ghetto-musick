import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { AUDIO_TRACKS, swapInAudioLibrary } from "./fixture-library.js";
import { GONE, HEARD, contextStates, levelsAt, listenIn } from "./listening.js";

/**
 * Hearing one mix on its own — ADR-0016.
 *
 * Two songs of 20 seconds at 120 BPM, whose files the browser really plays. A
 * mix of one bar is the last two seconds of the first song, from 18 to 20 on
 * the clock, and four bars either side make what is heard 10 to 28. One of two
 * bars is 16 to 20, heard from 8 and also to 28.
 *
 * Where the clock has been is written down by the page itself, at every tick.
 * Asking from here and comparing would be a race that a busy machine loses.
 */

const [LOW, HIGH] = AUDIO_TRACKS;

const ACCOUNT = {
  name: "Mix Listener",
  email: `e2e-audition-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

/** The browser's own line for the session probe before sign-in; see `workspace.spec.ts`. */
const EXPECTED_CONSOLE_NOISE = [/401 \(Unauthorized\)/];

const PLAYBACK = "/src/state/playback.ts";
const WORKSPACE = "/src/state/workspace.ts";

test.describe.configure({ mode: "serial" });

test.describe("hearing one mix on its own", () => {
  let context: BrowserContext;
  let page: Page;
  let restoreLibrary: () => void = () => undefined;
  const consoleErrors: string[] = [];
  /** Where the set was paused before any mix was heard, which it goes back to. */
  let left = 0;

  const strip = () => page.getByRole("region", { name: "Playback" });
  const inspector = () =>
    page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Inspector", exact: true }) });
  const hear = () => inspector().getByRole("button", { name: "Hear this mix" });
  const stopInInspector = () => inspector().getByRole("button", { name: "Stop", exact: true });
  const loop = () => inspector().getByRole("button", { name: "Loop", exact: true });
  /** The transition's label on the graph, which is a button that selects it. */
  const edge = (from: string, to: string) =>
    page.locator(".react-flow__edgelabel-renderer").getByRole("button", {
      name: new RegExp(` from ${from} to ${to}, `),
    });

  /**
   * The transport: the place in the set, and in the mix being heard. The set
   * plays the first of the mixes here, so its place moves with that one.
   */
  const transport = () =>
    page.evaluate(async (path) => {
      const { usePlayback } = await import(path);
      const { status, positionSeconds, audition } = usePlayback.getState();
      return {
        status: status as string,
        set: positionSeconds as number,
        mix: (audition?.positionSeconds ?? null) as number | null,
      };
    }, PLAYBACK);

  /** Every place in a mix the clock has shown since this was last called. */
  const visited = () =>
    page.evaluate(() => {
      const page = window as unknown as { __visited: number[] };
      const places = page.__visited;
      page.__visited = [];
      return places;
    });

  /** On to a later part of the mix, so that a run is not spent listening. */
  const skipTo = (seconds: number) =>
    page.evaluate(
      async ([path, to]) => {
        const { usePlayback } = await import(path as string);
        usePlayback.getState().seekInMix(to);
      },
      [PLAYBACK, seconds] as const,
    );

  /** One reading, as in `playback-effects.spec.ts`: some of it lags a change. */
  const expectTones = ({ heard = [], gone = [] }: { heard?: number[]; gone?: number[] }) =>
    expect(async () => {
      const levels = await levelsAt(page, [...heard, ...gone]);
      for (const level of levels.slice(0, heard.length)) expect(level).toBeGreaterThan(HEARD);
      for (const level of levels.slice(heard.length)) expect(level).toBeLessThan(GONE);
    }).toPass({ timeout: 15_000 });

  async function call<T>(method: "get" | "post" | "patch", path: string, data?: unknown): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");
    restoreLibrary = swapInAudioLibrary(root);

    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(listenIn);
    page = await context.newPage();
    page.on("console", (message) => {
      const text = message.text();
      if (message.type() === "error" && !EXPECTED_CONSOLE_NOISE.some((p) => p.test(text))) {
        consoleErrors.push(text);
      }
    });
    page.on("pageerror", (error) => consoleErrors.push(error.message));
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  test("a set of two songs, with a mix it plays and a mix it does not", async () => {
    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await expect(page.getByRole("button", { name: /create a graph/i })).toBeVisible();

    const graph = await call<{ id: string }>("post", "/v1/graphs", { name: "Two roads" });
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
        { trackId: high, x: 480, y: 200 },
      ],
    });
    // There and back again. The set goes there, so the way back is not in it.
    for (const [fromTrackId, toTrackId, technique, bars] of [
      [low, high, "long-blend", 1],
      [high, low, "filter-sweep", 2],
    ] as const) {
      const { id } = await call<{ id: string }>("post", "/v1/transitions", {
        fromTrackId,
        toTrackId,
        technique,
        tags: [],
      });
      await call("patch", `/v1/transitions/${id}`, { bars });
    }
    const set = await call<{ id: string }>("post", "/v1/sets", { name: "Friday" });
    for (const trackId of [low, high]) await call("post", `/v1/sets/${set.id}/items`, { trackId });

    await page.reload();
    await expect(edge(LOW.title, HIGH.title)).toBeVisible();
    await page.evaluate(async (path) => {
      const { usePlayback } = await import(path);
      const page = window as unknown as { __visited: number[] };
      page.__visited = [];
      usePlayback.subscribe((state: { audition: { positionSeconds: number } | null }) => {
        if (state.audition !== null) page.__visited.push(state.audition.positionSeconds);
      });
    }, PLAYBACK);
  });

  test("it starts before the mix, stops after it, and the set is where it was", async () => {
    // The set, left paused part of the way into its first song.
    await page.getByRole("button", { name: "Play set" }).click();
    await expect.poll(async () => (await transport()).set).toBeGreaterThan(2);
    await strip().getByRole("button", { name: "Pause", exact: true }).click();
    left = (await transport()).set;

    await edge(LOW.title, HIGH.title).click();
    await visited();
    await hear().click();

    await expect(strip()).toContainText(`Hearing the mix into ${HIGH.title}`);
    await expect(stopInInspector()).toBeVisible();
    // The first song alone, before the mix.
    await expectTones({ heard: [LOW.highHz], gone: [HIGH.highHz] });
    expect((await transport()).status).toBe("playing");

    await skipTo(17);
    await expectTones({ heard: [HIGH.highHz], gone: [LOW.highHz] });
    await skipTo(26.5);

    await expect.poll(async () => (await transport()).mix).toBeNull();
    expect(await transport()).toEqual({ status: "paused", set: left, mix: null });
    await expect(strip()).not.toContainText("Hearing the mix");
    await expect(hear()).toBeVisible();
    // Quiet: with the graph asleep nothing is played, and nothing can be measured.
    await expect.poll(() => contextStates(page)).toEqual(["suspended"]);

    const places = await visited();
    expect(places[0]).toBeGreaterThanOrEqual(10);
    expect(places[0]).toBeLessThan(10.5);
    // To the end of what is heard, and no further: the song goes on to 38.
    expect(Math.max(...places)).toBeGreaterThan(27);
    expect(Math.max(...places)).toBeLessThanOrEqual(28);
  });

  test("looped, it comes round again, and an edit is heard on the next pass", async () => {
    await loop().click();
    await expect(loop()).toHaveAttribute("aria-pressed", "true");
    await hear().click();
    await expect(strip()).toContainText(`Hearing the mix into ${HIGH.title}`);
    await visited();

    /** Skips near the end, and answers with where the next pass started. */
    const nextPass = async (nearTheEnd: number) => {
      await skipTo(nearTheEnd);
      await visited();
      const seen: number[] = [];
      await expect
        .poll(async () => {
          seen.push(...(await visited()));
          return seen.findIndex((place, index) => index > 0 && place < seen[index - 1]!);
        })
        .toBeGreaterThan(0);
      return seen.find((place, index) => index > 0 && place < seen[index - 1]!)!;
    };

    const again = await nextPass(26.5);
    expect(again).toBeGreaterThanOrEqual(10);
    expect(again).toBeLessThan(10.5);
    await expectTones({ heard: [LOW.highHz], gone: [HIGH.highHz] });

    // Twice as long: it starts at 16, so it is heard from 8.
    await page.evaluate(async (path) => {
      const { useWorkspace } = await import(path);
      const { selectedTransitionId, updateTransition } = useWorkspace.getState();
      updateTransition(selectedTransitionId, { bars: 2 });
    }, WORKSPACE);
    const longer = await nextPass(26.5);
    expect(longer).toBeGreaterThanOrEqual(8);
    expect(longer).toBeLessThan(8.5);

    await stopInInspector().click();
    await expect(hear()).toBeVisible();
    // Back to the set, paused where it was before any of this.
    expect(await transport()).toEqual({ status: "paused", set: left, mix: null });

    await loop().click();
    await expect(loop()).toHaveAttribute("aria-pressed", "false");
    await strip().getByRole("button", { name: "Stop playback" }).click();
    await expect(strip()).toBeHidden();
  });

  test("a mix the set does not play is heard as a pair, from the keyboard", async () => {
    // With the edge focused, the way a DJ who does not use a mouse gets there.
    await edge(HIGH.title, LOW.title).focus();
    await visited();
    await page.keyboard.press("a");

    await expect(strip()).toContainText(`Hearing the mix into ${LOW.title}`);
    await expect(stopInInspector()).toBeVisible();
    await expectTones({ heard: [HIGH.highHz], gone: [LOW.highHz] });
    await skipTo(15.5);
    // The strip names what is done to the sound here as it does in the set.
    await expect(strip().getByText("Filter sweep")).toBeVisible();
    await expectTones({ heard: [LOW.highHz], gone: [HIGH.highHz] });
    await skipTo(26.5);

    // Nothing was playing before it, so nothing is after it.
    await expect(strip()).toBeHidden();
    expect(await transport()).toEqual({ status: "stopped", set: 0, mix: null });
    const places = await visited();
    expect(places[0]).toBeGreaterThanOrEqual(8);
    expect(places[0]).toBeLessThan(8.5);
    expect(Math.max(...places)).toBeGreaterThan(27);
    expect(Math.max(...places)).toBeLessThanOrEqual(28);

    // The same key stops one that is on.
    await page.keyboard.press("a");
    await expect(strip()).toBeVisible();
    await page.keyboard.press("a");
    await expect(strip()).toBeHidden();
  });

  test("the command palette plays it and stops it too", async () => {
    const shortcut = await page.evaluate(() =>
      /mac|iphone|ipad|ipod/i.test(
        (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
          ?.platform ?? navigator.platform,
      )
        ? "Meta+k"
        : "Control+k",
    );
    const palette = page.getByRole("dialog", { name: "Command palette" });
    const run = async (command: string) => {
      await page.keyboard.press(shortcut);
      const field = palette.getByRole("searchbox", { name: /search commands/i });
      // Typing it has an "a" in it, which here is a letter and not the key.
      await field.pressSequentially("hear");
      await expect(palette.getByRole("menuitem", { name: new RegExp(`^${command}`) })).toBeVisible();
      await page.keyboard.press("Enter");
      await expect(palette).toHaveCount(0);
    };

    await run("Hear this mix");
    await expect(strip()).toContainText(`Hearing the mix into ${LOW.title}`);
    await run("Stop hearing this mix");
    await expect(strip()).toBeHidden();
  });

  test("the journey produced no unexpected console errors", () => {
    expect(consoleErrors).toEqual([]);
  });
});
