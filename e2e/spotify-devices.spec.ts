import { expect, test, type BrowserContext, type Page, type Route } from "@playwright/test";

import { SPOTIFY_AND_FILES, swapInAudioLibrary } from "./fixture-library.js";

/**
 * A Play that finds no Spotify device, and what a DJ can do about it — ADR-0014.
 *
 * **No request here reaches Spotify.** FlowGraph's own player routes are
 * answered by the test, which decides what is open and what is on there, with
 * the shapes the contract defines. The sentences are the server's; what is held
 * here is that the DJ gets them once, with a way on, and that nothing starts
 * which they did not ask for.
 */

const [STREAMED, ON_DISK] = SPOTIFY_AND_FILES;

const ACCOUNT = {
  name: "Quiet Room",
  email: `e2e-spotify-devices-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const WORKSPACE = "/src/state/workspace.ts";
const DEVICES = "/src/state/spotify-devices.ts";
const NOT_OPEN = "Spotify lists no open app for the connected account.";
const GONE = "The device Spotify was going to play on is no longer there.";

const device = (ref: string, name: string, type: string) => ({
  ref: ref.padEnd(22, "0"),
  name,
  type,
  isActive: false,
  isControllable: true,
});
const MACBOOK = device("macbook", "Ada's MacBook", "Computer");
const PHONE = device("phone", "Ada's phone", "Smartphone");
const active = (it: typeof MACBOOK) => ({ ...it, isActive: true });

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
  /** What is on, on the active device: the set's song, or the listener's own. */
  let on: { song: "ours" | "theirs"; since: number } | null = null;
  /** What was on when a song of ours replaced it. */
  const replaced: string[] = [];
  /** What the reads are turned away with, when they are. */
  let turnedAway: { status: number; message: string; details?: object } | null = null;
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

  /** Opens the choice of devices, which reads them, and closes it again. */
  const openChooser = async (isLeft = true) => {
    const before = looks();
    await where().click();
    await expect.poll(looks).toBeGreaterThan(before);
    await expect(page.getByRole("menu")).not.toContainText("Looking");
    if (isLeft) await page.keyboard.press("Escape");
  };

  /** As a page that has been reloaded, where nothing has been chosen or played yet. */
  const forgetChoice = () =>
    page.evaluate(async (path) => {
      const { useSpotifyDevices } = await import(path);
      useSpotifyDevices.setState({ chosen: null, playedOn: null });
    }, DEVICES);

  /** The window gets the focus, until it has done what it does then. */
  const comeBackTo = (says: string) =>
    expect(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(where()).toContainText(says, { timeout: 400 });
    }).toPass({ timeout: 15_000 });

  const openSet = (setId: string, on = page) =>
    on.evaluate(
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

    // On the context, for a second tab to find the same Spotify.
    await context.route(/\/v1\/integrations\/spotify$/, (route) =>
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
    const refuse = (route: Route, status: number, body: object) =>
      json(route, status, {
        statusCode: status,
        error: "Refused",
        timestamp: "2026-12-24T12:00:00.000Z",
        path: new URL(route.request().url()).pathname,
        requestId: "e2e",
        ...body,
      });
    await context.route(/\/v1\/integrations\/spotify\/player\/devices$/, (route) => {
      if (turnedAway !== null) return refuse(route, turnedAway.status, turnedAway);
      const target =
        open.find((each) => each.isActive) ??
        open.find((each) => each.type === "Computer") ??
        open[0];
      return json(route, 200, { devices: open, defaultRef: target?.ref ?? null });
    });
    await context.route(/\/v1\/integrations\/spotify\/player\/play$/, (route) => {
      const body = route.request().postDataJSON() as (typeof plays)[number];
      plays.push(body);
      const target =
        body.deviceRef === undefined
          ? (open.find((each) => each.isActive) ?? open[0])
          : open.find((each) => each.ref === body.deviceRef);
      if (target === undefined) {
        const isGone = open.length > 0;
        return refuse(route, 409, {
          message: isGone
            ? `${GONE} Open Spotify on it again, or use another device, then press Play again.`
            : `${NOT_OPEN} Open Spotify on this computer or on a phone, then press Play again.`,
          code: isGone ? "device-gone" : "no-device",
          details: { devices: open },
        });
      }
      if (on !== null) replaced.push(on.song);
      on = { song: "ours", since: Date.now() - body.positionMs };
      open = open.map((each) => ({ ...each, isActive: each.ref === target.ref }));
      const { ref, name, type } = target;
      return json(route, 200, { ...song, device: { ref, name, type, isActive: true } });
    });
    await context.route(/\/v1\/integrations\/spotify\/player\/pause$/, (route) => {
      on = null;
      return route.fulfill({ status: 204 });
    });
    await context.route(/\/v1\/integrations\/spotify\/player$/, (route) => {
      if (turnedAway !== null) return refuse(route, turnedAway.status, turnedAway);
      const playing = open.find((each) => each.isActive);
      // A moment late, as Spotify is.
      const isHeard = on !== null && Date.now() - on.since > 1_000;
      return json(route, 200, {
        device: playing ?? null,
        isPlaying: playing !== undefined && isHeard,
        progressMs: on === null ? null : Date.now() - on.since,
        item:
          on === null
            ? null
            : {
                ...song,
                ...(on.song === "ours"
                  ? { title: STREAMED.title, artist: STREAMED.artist }
                  : { spotifyId: "e2eTheListeners", title: "Their own", artist: "Somebody" }),
                album: null,
                durationMs: STREAMED.seconds * 1000,
                artworkUrl: null,
              },
      });
    });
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
    await comeBackTo("Spotify: Ada's MacBook");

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
    await comeBackTo("Spotify: Ada's MacBook");
    await page.waitForTimeout(6_000);
    expect(plays).toEqual([]);
  });

  test("the DJ's own music is not started over: they are told, and it takes a press", async () => {
    open = [];
    await openChooser();
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect(page.getByRole("button", { name: "Stop waiting" })).toBeVisible();
    plays.length = 0;
    replaced.length = 0;

    // They open Spotify by putting something on.
    on = { song: "theirs", since: Date.now() - 60_000 };
    open = [active(MACBOOK)];
    const says =
      "Spotify is ready on Ada's MacBook and is playing something else. Press Try again to play the set.";
    await expect(page.getByText(says).last()).toBeVisible({ timeout: 10_000 });
    await expect(spoken(says)).toHaveCount(1);
    // It takes the place of "Spotify lists no open app", which is not so any more.
    await expect(page.getByText(new RegExp(NOT_OPEN))).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Open Spotify" })).toHaveCount(0);
    await expect(cards()).toHaveCount(1);
    await page.waitForTimeout(6_000);
    expect(plays).toEqual([]);

    await page.getByRole("button", { name: "Try again" }).click();
    await expect(strip().getByRole("button", { name: "Pause", exact: true })).toBeVisible();
    expect(replaced).toEqual(["theirs"]);
    await expect(page.getByText(says)).toHaveCount(0);
    await strip().getByRole("button", { name: "Stop playback" }).click();
  });

  test("a phone that nobody chose is offered, and is the choice once it is said yes to", async () => {
    open = [];
    await openChooser();
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    plays.length = 0;
    open = [PHONE];
    const offer = "Ada's phone is open. Play there?";
    await expect(page.getByText(offer).last()).toBeVisible({ timeout: 10_000 });
    await expect(spoken(offer)).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Stop waiting" })).toBeVisible();
    await page.waitForTimeout(6_000);
    expect(plays).toEqual([]);

    await page.getByRole("button", { name: "Play there" }).click();
    await expect(strip().getByRole("button", { name: "Pause", exact: true })).toBeVisible();
    expect(plays).toMatchObject([{ deviceRef: PHONE.ref }]);
    await strip().getByRole("button", { name: "Stop playback" }).click();

    // From now on it is the phone or nothing, and the MacBook takes a press.
    open = [MACBOOK];
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect(page.getByText(new RegExp(GONE)).last()).toBeVisible();
    await expect(page.getByText("Ada's MacBook is open. Play there?").last()).toBeVisible();
    await expect(where()).toContainText("Spotify is not open on Ada's phone");
    await page.waitForTimeout(6_000);
    expect(plays).toHaveLength(2);
    await page.getByRole("button", { name: "Play there" }).click();
    await expect(strip().getByRole("link", { name: /Ada's MacBook/ })).toBeVisible();
    expect(plays.at(-1)?.deviceRef).toBe(MACBOOK.ref);
    await strip().getByRole("button", { name: "Stop playback" }).click();
    await expect(where()).toContainText("Spotify: Ada's MacBook");
  });

  test("a song that is moved in the Spotify app stays where it was moved to", async () => {
    await forgetChoice();
    open = [MACBOOK, PHONE];
    await openChooser();
    await expect(where()).toContainText("Spotify: Ada's MacBook");
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    const credit = strip().getByRole("link", { name: /playing on Spotify/ });
    await expect(credit).toContainText("Ada's MacBook");

    open = [MACBOOK, active(PHONE)];
    const said = "Playing on Ada's phone.";
    await expect(spoken(said)).toHaveCount(1, { timeout: 10_000 });
    await expect(credit).toContainText("Ada's phone");

    // Pressing on the ruler starts the song again, from another place.
    plays.length = 0;
    await strip().getByRole("slider", { name: "Position in the set" }).press("Home");
    await expect.poll(() => plays.map((play) => play.deviceRef)).toEqual([PHONE.ref]);
    await strip().getByRole("button", { name: "Stop playback" }).click();
    await expect(where()).toContainText("Spotify: Ada's phone");
  });

  test("Stop waiting says so, and leaves the keyboard on Try again", async () => {
    await forgetChoice();
    open = [];
    await openChooser();
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    const stop = page.getByRole("button", { name: "Stop waiting" });
    await expect(stop).toBeVisible();
    await stop.focus();
    await page.keyboard.press("Enter");
    await expect(stop).toHaveCount(0);
    await expect(spoken("Not waiting for Spotify.")).toHaveCount(1);
    await expect(page.getByText("Not waiting for Spotify.").last()).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeFocused();
    // Which is what the next press is on, and not the workspace's own Space.
    plays.length = 0;
    await page.keyboard.press("Space");
    await expect.poll(() => plays.length).toBe(1);
    await expect(stop).toBeVisible();
  });

  test("Spotify is left alone when it says so, and not waited for when it is not connected", async () => {
    turnedAway = {
      status: 503,
      message: "Spotify is limiting requests right now",
      details: { retryAfterSeconds: 20 },
    };
    const before = looks();
    await expect.poll(looks, { timeout: 7_000 }).toBe(before + 1);
    for (let focus = 0; focus < 10; focus += 1) {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page.waitForTimeout(1_000);
    }
    expect(looks()).toBe(before + 1);

    const why = "Spotify access has expired or been withdrawn. Connect Spotify again.";
    turnedAway = { status: 409, message: why };
    await expect(page.getByText(`Not waiting for Spotify. ${why}`).last()).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole("button", { name: "Stop waiting" })).toHaveCount(0);
    turnedAway = null;
  });

  test("two tabs that wait do not start one over the other", async () => {
    const other = await context.newPage();
    try {
      await other.goto("/");
      await expect(other.getByRole("button", { name: /Undo|Command menu/ }).first()).toBeVisible();
      await openSet(sets.spotify, other);
      const tabs = [page, other];
      for (const tab of tabs) {
        const play = tab
          .getByRole("region", { name: "Playback" })
          .getByRole("button", { name: "Play", exact: true });
        await play.click();
        await expect(tab.getByRole("button", { name: "Stop waiting" })).toBeVisible();
      }
      plays.length = 0;
      replaced.length = 0;
      open = [MACBOOK];
      // Both look at the same moment, and Spotify is late to say what is on.
      await Promise.all(
        tabs.map((tab) =>
          tab.evaluate(async (path) => {
            const { refreshSpotifyDevices } = await import(path);
            refreshSpotifyDevices();
          }, DEVICES),
        ),
      );
      await expect
        .poll(async () => {
          const texts = tabs.map((tab) =>
            tab.getByText(/FlowGraph is starting a song from another tab/).count(),
          );
          return (await Promise.all(texts)).filter((count) => count > 0).length;
        })
        .toBe(1);
      await page.waitForTimeout(6_000);
      expect(plays).toHaveLength(1);
      expect(replaced).toEqual([]);
    } finally {
      await other.close();
    }
    await strip().getByRole("button", { name: "Stop playback" }).click();
    on = null;
  });

  test("with several devices the DJ chooses, and Play goes there", async () => {
    await forgetChoice();
    open = [MACBOOK, PHONE];
    const item = (name: string) => page.getByRole("menuitemradio", { name });
    await openChooser(false);
    // Where Play goes without a choice is not shown as one, and can be made one.
    await expect(item("Ada's MacBook")).toContainText("Default");
    await expect(item("Ada's MacBook")).toHaveAttribute("aria-checked", "false");
    await item("Ada's MacBook").click();
    await expect(page.getByText("Spotify will play on Ada's MacBook.").last()).toBeVisible();

    // It holds when another device becomes the active one, and is where Play goes.
    open = [MACBOOK, active(PHONE)];
    await openChooser(false);
    await expect(item("Ada's MacBook")).toHaveAttribute("aria-checked", "true");
    await expect(item("Ada's phone")).not.toContainText("Default");
    await page.keyboard.press("Escape");
    plays.length = 0;
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect.poll(() => plays).toEqual([
      { trackId: expect.any(String), positionMs: 0, deviceRef: MACBOOK.ref },
    ]);
    // The message about the Play before this one is gone.
    await expect(page.getByText(new RegExp(NOT_OPEN))).toHaveCount(0);
    await strip().getByRole("button", { name: "Stop playback" }).click();

    await openChooser(false);
    await item("Ada's phone").click();
    await expect(where()).toContainText("Spotify: Ada's phone");
    // It stays the choice when it is gone, and the DJ is told.
    open = [MACBOOK];
    await comeBackTo("Spotify is not open on Ada's phone");
    await expect(
      page
        .getByText(
          "Spotify is no longer open on Ada's phone. Open it there again, or choose another device.",
        )
        .last(),
    ).toBeVisible();
    await openChooser(false);
    await expect(item("Ada's phone")).toContainText("Spotify is not open on it.");
    await page.keyboard.press("Escape");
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
