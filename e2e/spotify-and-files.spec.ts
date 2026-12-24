import { expect, test, type BrowserContext, type Page, type Route } from "@playwright/test";

import { SPOTIFY_AND_FILES, swapInAudioLibrary } from "./fixture-library.js";
import { GONE, HEARD, levelsAt, listenIn } from "./listening.js";

/**
 * A set that is part Spotify and part files — ADR-0014.
 *
 * **No request here reaches Spotify.** The three player routes are answered by
 * the test, which decides how long Spotify takes to stop. The files are real,
 * and what the page plays of them is measured.
 */

const [STREAMED, ON_DISK, NO_LENGTH] = SPOTIFY_AND_FILES;

const ACCOUNT = {
  name: "Mixed Set",
  email: `e2e-spotify-files-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const PLAYBACK = "/src/state/playback.ts";
const DEVICE = { name: "Ada's MacBook", type: "Computer", isActive: true };

const json = (route: Route, body: unknown) =>
  route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

test.describe.configure({ mode: "serial" });

test.describe("a set of Spotify songs and files", () => {
  let context: BrowserContext;
  let page: Page;
  let restoreLibrary: () => void = () => undefined;
  const commands: string[] = [];
  /** Lets Spotify answer the pause it was last sent. */
  let answerPause: (() => Promise<void>) | null = null;

  const strip = () => page.getByRole("region", { name: "Playback" });
  const transport = () =>
    page.evaluate(async (path) => {
      const { usePlayback } = await import(path);
      const { status, positionSeconds, plan } = usePlayback.getState();
      return {
        status: status as string,
        at: positionSeconds as number,
        total: plan.totalSeconds as number,
      };
    }, PLAYBACK);
  const seek = (seconds: number) =>
    page.evaluate(
      async ([path, to]) => {
        const { usePlayback } = await import(path as string);
        usePlayback.getState().seek(to);
      },
      [PLAYBACK, seconds] as const,
    );
  /** One reading at a time until one is right: some of it lags a change. */
  const expectTone = (hz: number, isHeard: boolean) =>
    expect(async () => {
      const [level] = await levelsAt(page, [hz]);
      if (isHeard) expect(level).toBeGreaterThan(HEARD);
      else expect(level).toBeLessThan(GONE);
    }).toPass({ timeout: 15_000 });

  async function call<T>(method: "get" | "post", path: string, data?: unknown): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");
    restoreLibrary = swapInAudioLibrary(root, SPOTIFY_AND_FILES);

    context = await browser.newContext();
    await context.addInitScript(listenIn);
    await context.route(/^https:\/\/[a-z0-9.-]*(spotify\.com|scdn\.co|spotifycdn\.com)\//, (route) =>
      route.abort(),
    );
    page = await context.newPage();

    let startedAt = 0;
    const playing = {
      spotifyId: "e2eOnlyStreamed",
      url: "https://open.spotify.com/track/e2eOnlyStreamed",
    };
    await page.route(/\/v1\/integrations\/spotify$/, (route) =>
      json(route, {
        configured: true,
        connected: true,
        needsReconnect: false,
        displayName: "Ada Vale",
        scopes: ["user-modify-playback-state", "user-read-playback-state"],
        connectedAt: "2026-12-24T12:00:00.000Z",
        expiresAt: "2027-06-22T12:00:00.000Z",
      }),
    );
    await page.route(/\/v1\/integrations\/spotify\/player\/play$/, (route) => {
      commands.push("play");
      startedAt = Date.now();
      return json(route, { ...playing, device: DEVICE });
    });
    await page.route(/\/v1\/integrations\/spotify\/player\/pause$/, (route) => {
      commands.push("pause");
      answerPause = () => route.fulfill({ status: 204 });
    });
    await page.route(/\/v1\/integrations\/spotify\/player$/, (route) =>
      json(route, {
        device: DEVICE,
        isPlaying: true,
        progressMs: Date.now() - startedAt,
        item: {
          ...playing,
          title: STREAMED.title,
          artist: STREAMED.artist,
          album: null,
          durationMs: STREAMED.seconds * 1000,
          artworkUrl: null,
        },
      }),
    );
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  test("a file waits for Spotify to have stopped, and the clock waits with it", async () => {
    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await expect(page.getByRole("button", { name: /create a graph/i })).toBeVisible();

    await call("post", "/v1/graphs", { name: "Part and part" });
    await call("post", "/v1/imports/serato", {});
    const { items: tracks } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    const set = await call<{ id: string }>("post", "/v1/sets", { name: "Friday" });
    for (const { title } of SPOTIFY_AND_FILES) {
      const trackId = tracks.find((track) => track.title === title)!.id;
      await call("post", `/v1/sets/${set.id}/items`, { trackId });
    }
    await page.reload();

    await page.getByRole("button", { name: "Play set" }).click();
    await expect.poll(() => commands).toEqual(["play"]);
    await expect.poll(async () => (await transport()).at).toBeGreaterThan(1);

    // On to the file by hand, and Spotify takes its time.
    await strip().getByRole("button", { name: /^next/i }).click();
    await expect.poll(() => commands).toEqual(["play", "pause"]);
    await page.waitForTimeout(1_500);
    expect(await transport()).toMatchObject({ status: "playing", at: STREAMED.seconds });
    await expectTone(ON_DISK.highHz, false);

    await answerPause!();
    await expectTone(ON_DISK.highHz, true);
    // From its start: what it waited for was not taken off it.
    expect((await transport()).at).toBeLessThan(STREAMED.seconds + 15);
    expect(commands).toEqual(["play", "pause"]);
  });

  test("the clock is read by a worker, which a hidden tab does not slow down", async () => {
    await expect
      .poll(() => page.workers().some((worker) => worker.url().includes("tick-worker")))
      .toBe(true);
  });

  test("a file the library has no length for is as long as it is", async () => {
    const { total } = await transport();
    // Taken to be a minute, like the other two, until its file is opened.
    const start = STREAMED.seconds + ON_DISK.seconds;
    if (total !== start + NO_LENGTH.seconds) expect(total).toBe(start + 60);

    // Loaded for later a few seconds ahead of its turn.
    await seek(start - 5);
    await expect.poll(async () => (await transport()).total).toBe(start + NO_LENGTH.seconds);
    await expectTone(NO_LENGTH.highHz, true);

    await seek(start + NO_LENGTH.seconds - 2);
    await expect.poll(async () => (await transport()).status).toBe("stopped");
    expect(commands).toEqual(["play", "pause"]);
  });
});
