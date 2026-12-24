import { expect, test, type BrowserContext, type Page, type Route } from "@playwright/test";

import { SPOTIFY_AND_FILES, swapInAudioLibrary } from "./fixture-library.js";

/**
 * A Play that finds no Spotify device, and what a DJ can do about it — ADR-0014.
 *
 * **No request here reaches Spotify.** FlowGraph's own player routes are
 * answered by the test, which decides what is open, with the shapes the
 * contract defines. The sentences are the server's; what is held here is that
 * the DJ gets them once, with a way on.
 */

const [STREAMED, ON_DISK] = SPOTIFY_AND_FILES;

const ACCOUNT = {
  name: "Quiet Room",
  email: `e2e-spotify-devices-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const WORKSPACE = "/src/state/workspace.ts";
const NOT_OPEN = "Spotify lists no open app for the connected account.";

const device = (ref: string, name: string) => ({
  ref: ref.padEnd(22, "0"),
  name,
  type: "Computer",
  isActive: false,
  isControllable: true,
});
const MACBOOK = device("macbook", "Ada's MacBook");
const PHONE = device("phone", "Ada's phone");

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

test.describe.configure({ mode: "serial" });

test.describe("a Play that finds no Spotify device", () => {
  let context: BrowserContext;
  let page: Page;
  let restoreLibrary: () => void = () => undefined;
  let sets: { spotify: string; files: string };

  /** What the account has open. */
  let open: (typeof MACBOOK)[] = [];
  /** Every request about Spotify's player, in order. */
  const asked: string[] = [];
  const plays: { trackId: string; positionMs: number; deviceRef?: string }[] = [];

  const strip = () => page.getByRole("region", { name: "Playback" });
  /** One for each card in the corner. */
  const cards = () => page.getByRole("button", { name: "Dismiss message" });
  /** The live region, when this is part of what it says. */
  const spoken = (text: string) => page.getByRole("status").filter({ hasText: text });
  const where = () => strip().getByRole("button", { name: /Choose where Spotify plays$/ });
  const looks = () => asked.filter((path) => path.endsWith("/devices")).length;

  async function call<T>(method: "get" | "post", path: string, data?: unknown): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }

  const openSet = (setId: string) =>
    page.evaluate(
      async ([path, id]) => {
        const { useWorkspace } = await import(path);
        await useWorkspace.getState().switchSet(id);
      },
      [WORKSPACE, setId] as const,
    );

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");
    restoreLibrary = swapInAudioLibrary(root, SPOTIFY_AND_FILES);

    context = await browser.newContext();
    await context.route(/^https:\/\/[a-z0-9.-]*(spotify\.com|scdn\.co|spotifycdn\.com)\//, (route) =>
      route.abort(),
    );
    page = await context.newPage();
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (pathname.includes("/integrations/spotify/player")) asked.push(pathname);
    });

    await page.route(/\/v1\/integrations\/spotify$/, (route) =>
      json(route, 200, {
        configured: true,
        connected: true,
        needsReconnect: false,
        displayName: "Ada Vale",
        scopes: ["user-modify-playback-state", "user-read-playback-state"],
        connectedAt: "2026-12-24T12:00:00.000Z",
        expiresAt: "2027-06-22T12:00:00.000Z",
      }),
    );
    const song = {
      spotifyId: "e2eOnlyStreamed",
      url: "https://open.spotify.com/track/e2eOnlyStreamed",
    };
    let on = { deviceName: "", startedAt: 0 };
    await page.route(/\/v1\/integrations\/spotify\/player\/devices$/, (route) =>
      json(route, 200, { devices: open, defaultRef: open[0]?.ref ?? null }),
    );
    await page.route(/\/v1\/integrations\/spotify\/player\/play$/, (route) => {
      const body = route.request().postDataJSON() as (typeof plays)[number];
      plays.push(body);
      const target =
        body.deviceRef === undefined ? open[0] : open.find((each) => each.ref === body.deviceRef);
      if (target === undefined) {
        return json(route, 409, {
          statusCode: 409,
          message: `${NOT_OPEN} Open Spotify on this computer or on a phone, then press Play again.`,
          error: "Conflict",
          code: "no-device",
          details: { devices: open },
          timestamp: "2026-12-24T12:00:00.000Z",
          path: "/v1/integrations/spotify/player/play",
          requestId: "e2e",
        });
      }
      on = { deviceName: target.name, startedAt: Date.now() - body.positionMs };
      const { name, type } = target;
      return json(route, 200, { ...song, device: { name, type, isActive: true } });
    });
    await page.route(/\/v1\/integrations\/spotify\/player\/pause$/, (route) =>
      route.fulfill({ status: 204 }),
    );
    await page.route(/\/v1\/integrations\/spotify\/player$/, (route) =>
      json(route, 200, {
        device: { name: on.deviceName, type: "Computer", isActive: true },
        isPlaying: true,
        progressMs: Date.now() - on.startedAt,
        item: {
          ...song,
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

  test("a set that is played from files never asks Spotify anything", async () => {
    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await expect(page.getByRole("button", { name: /create a graph/i })).toBeVisible();

    await call("post", "/v1/graphs", { name: "Where it plays" });
    await call("post", "/v1/imports/serato", {});
    const { items: tracks } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    const setOf = async (name: string, title: string) => {
      const { id } = await call<{ id: string }>("post", "/v1/sets", { name });
      const trackId = tracks.find((track) => track.title === title)!.id;
      await call("post", `/v1/sets/${id}/items`, { trackId });
      return id;
    };
    sets = {
      spotify: await setOf("From Spotify", STREAMED.title),
      files: await setOf("From files", ON_DISK.title),
    };

    await page.reload();
    await openSet(sets.files);
    await page.getByRole("radio", { name: "Timeline" }).click();
    await expect(strip()).toContainText(ON_DISK.title);
    asked.length = 0;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect(strip().getByRole("button", { name: "Pause", exact: true })).toBeVisible();
    await strip().getByRole("button", { name: "Stop playback" }).click();

    await expect(where()).toHaveCount(0);
    expect(asked).toEqual([]);
  });

  test("the transport says that Spotify is not open before Play is pressed", async () => {
    await openSet(sets.spotify);
    await expect(where()).toContainText("Spotify is not open");
    const before = looks();
    // Nothing is playing, so nothing is asked again until there is a reason to.
    await page.waitForTimeout(6_000);
    expect(looks()).toBe(before);

    open = [MACBOOK];
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(where()).toContainText("Spotify: Ada's MacBook");

    open = [];
    await where().click();
    await expect(page.getByRole("menu")).toContainText("Spotify is not open.");
    await page.keyboard.press("Escape");
    await expect(where()).toContainText("Spotify is not open");
  });

  test("Play says it once, with the account and two ways to open Spotify", async () => {
    const play = strip().getByRole("button", { name: "Play", exact: true });
    await play.click();
    const message = page.getByText(new RegExp(NOT_OPEN)).last();
    await expect(message).toBeVisible();
    await expect(message).toContainText("FlowGraph is connected as Ada Vale.");
    await expect(page.getByRole("link", { name: "Open Spotify" })).toHaveAttribute("href", "spotify:");
    const webPlayer = page.getByRole("link", { name: "Open the web player" });
    await expect(webPlayer).toHaveAttribute("href", "https://open.spotify.com/");
    await expect(webPlayer).toHaveAttribute("target", "_blank");
    await expect(spoken("Waiting for Spotify.")).toHaveCount(1);
    // "Playing From Spotify." has gone with it.
    await expect(cards()).toHaveCount(1);

    await expect(play).toBeVisible();
    await play.click();
    await expect(page.getByText("Failed 2 times")).toBeVisible();
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByText("Failed 3 times")).toBeVisible();
    await expect(cards()).toHaveCount(1);
  });

  test("the song starts by itself when Spotify is opened, and says where", async () => {
    await expect(page.getByRole("button", { name: "Stop waiting" })).toBeVisible();
    plays.length = 0;
    open = [MACBOOK];
    await expect(page.getByText("Spotify opened on Ada's MacBook. Playing.").last()).toBeVisible();
    expect(plays).toEqual([
      { trackId: expect.any(String), positionMs: 0, deviceRef: MACBOOK.ref },
    ]);
    await expect(strip().getByRole("button", { name: "Pause", exact: true })).toBeVisible();
    await expect(
      strip().getByRole("link", { name: /is playing on Spotify · Ada's MacBook/ }),
    ).toBeVisible();
    // The failure is not true any more.
    await expect(page.getByRole("link", { name: "Open Spotify" })).toHaveCount(0);
    await expect(cards()).toHaveCount(1);
    await strip().getByRole("button", { name: "Stop playback" }).click();
  });

  test("Stop ends the wait, and Spotify opening later starts nothing", async () => {
    open = [];
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect(page.getByRole("button", { name: "Stop waiting" })).toBeVisible();
    await strip().getByRole("button", { name: "Stop playback" }).click();
    await expect(page.getByRole("button", { name: "Stop waiting" })).toHaveCount(0);

    plays.length = 0;
    open = [MACBOOK, PHONE];
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(where()).toContainText("Spotify: Ada's MacBook");
    await page.waitForTimeout(6_000);
    expect(plays).toEqual([]);
  });

  test("with several devices the DJ chooses, and Play goes there", async () => {
    await where().click();
    const item = (name: string) => page.getByRole("menuitemradio", { name });
    await expect(item("Ada's MacBook")).toHaveAttribute("aria-checked", "true");
    await item("Ada's phone").click();
    await expect(where()).toContainText("Spotify: Ada's phone");

    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect.poll(() => plays).toEqual([
      { trackId: expect.any(String), positionMs: 0, deviceRef: PHONE.ref },
    ]);
    // The message about the Play before this one is gone.
    await expect(page.getByText(new RegExp(NOT_OPEN))).toHaveCount(0);
    await strip().getByRole("button", { name: "Stop playback" }).click();

    // Until that device is gone.
    open = [MACBOOK];
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(where()).toContainText("Spotify: Ada's MacBook");
    await expect(
      page
        .getByText("Spotify is no longer open on Ada's phone. It will play on Ada's MacBook.")
        .last(),
    ).toBeVisible();
  });

  test("ordinary messages take each other's place, and a failure stays beside them", async () => {
    const say = (message: string, how: "announce" | "announceFailure" = "announce") =>
      page.evaluate(
        async ([path, name, text]) => {
          const { useWorkspace } = await import(path);
          useWorkspace.getState()[name](text);
        },
        [WORKSPACE, how, message] as const,
      );
    await say("Could not save the set.", "announceFailure");
    await say("Cursor at 0:15.");
    await say("Loop off.");
    await say("Loop on, 0:15 to 0:30.");
    await say("Could not save the set.", "announceFailure");

    await expect(page.getByText("Failed 2 times")).toBeVisible();
    await expect(page.getByText("Loop on, 0:15 to 0:30.").last()).toBeVisible();
    await expect(cards()).toHaveCount(2);
    // It is read out each time all the same.
    await expect(spoken("Failed: Could not save the set.")).toHaveCount(1);
  });
});
