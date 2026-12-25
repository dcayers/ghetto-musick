import { expect, test, type BrowserContext, type Page, type Route } from "@playwright/test";

import {
  SpotifyForbiddenError,
  SpotifyNoDeviceError,
  SpotifyUpstreamError,
  type SpotifyApi,
} from "../apps/api/src/integrations/spotify/spotify-api.js";
import type { SpotifyConnectionService } from "../apps/api/src/integrations/spotify/spotify-connection.service.js";
import { deviceRef } from "../apps/api/src/integrations/spotify/spotify-devices.js";
import { spotifyHttpFailure } from "../apps/api/src/integrations/spotify/spotify-http-errors.js";
import { SpotifyPlaybackService } from "../apps/api/src/integrations/spotify/spotify-playback.service.js";
import { SPOTIFY_AND_FILES, swapInAudioLibrary } from "./fixture-library.js";
import { HEARD, levelsAt, listenIn } from "./listening.js";

/**
 * A Play that finds no Spotify device, and what a DJ can do about it — ADR-0014.
 *
 * **No request here reaches Spotify.** The stand-in is Spotify itself: the test
 * decides what is open and what is on there. FlowGraph's player routes are
 * answered by the server's own `SpotifyPlaybackService` on top of it, so where a
 * Play goes and what the DJ is told is the server's rule and not a copy of it.
 * What is held here is that the DJ gets it once, with a way on, and that nothing
 * starts which they did not ask for.
 */

const [STREAMED, ON_DISK] = SPOTIFY_AND_FILES;

const ACCOUNT = {
  name: "Quiet Room",
  email: `e2e-spotify-devices-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const WORKSPACE = "/src/state/workspace.ts";
const PLAYBACK = "/src/state/playback.ts";
const DEVICES = "/src/state/spotify-devices.ts";
/** Two tones, one on either side of a filter at 632 Hz. */
const LOW_HZ = 100;
const HIGH_HZ = 5_000;
const NOT_OPEN = "Spotify lists no open app for the connected account.";
const GONE = "The device Spotify was going to play on is no longer there.";
const NOT_CHOSEN = "It is not clear on which device Spotify should play, so nothing was started.";

const ACCOUNT_OF = "e2e-workspace";
const device = (id: string, name: string, type: string) => ({
  id,
  ref: deviceRef(ACCOUNT_OF, id),
  /** Spotify leaves some models out of its list. */
  isListed: true,
  name,
  type,
  isActive: false,
  isControllable: true,
});
const MACBOOK = device("macbook", "Ada's MacBook", "Computer");
const OFFICE = device("office", "Office iMac", "Computer");
const PHONE = device("phone", "Ada's phone", "Smartphone");
const SPEAKER = device("speaker", "Kitchen speaker", "Speaker");
const TV = { ...device("tv", "Living room TV", "TV"), isListed: false };
/** This browser tab, once Spotify's player has opened in it. Each time as another device. */
const tab = (id: string) => device(id, "FlowGraph tab", "Computer");
const active = (it: typeof MACBOOK) => ({ ...it, isActive: true });
const asSpotifySays = ({ id, name, type, isActive, isControllable }: typeof MACBOOK) => ({
  id,
  name,
  type,
  isActive,
  isRestricted: !isControllable,
});

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

/**
 * Spotify's player for the browser, as far as FlowGraph uses it. It opens with the
 * key that it is given, tells the test (`tabOpens`), and then the page.
 */
const SDK = `
  window.Spotify = {
    Player: class {
      constructor(options) { this.options = options; this.on = {}; }
      addListener(event, listener) { this.on[event] = listener; return true; }
      async connect() {
        const key = await new Promise((give) => this.options.getOAuthToken(give));
        this.id = await window.tabOpens(this.options.name, key);
        this.on.ready({ device_id: this.id });
        return true;
      }
      disconnect() { window.tabCloses(this.id); }
      async activateElement() { window.activations = (window.activations ?? 0) + 1; }
      async getCurrentState() { return null; }
    },
  };
  window.onSpotifyWebPlaybackSDKReady();
`;

test.describe.configure({ mode: "serial" });

test.describe("a Play that finds no Spotify device", () => {
  let context: BrowserContext;
  let page: Page;
  let restoreLibrary: () => void = () => undefined;
  let sets: { spotify: string; files: string; both: string };

  /** What the account has open. */
  let open: (typeof MACBOOK)[] = [];
  /** What is on, on the active device: the set's song, or the listener's own. */
  let on: { song: "ours" | "theirs"; since: number } | null = null;
  /** What was on when a song of ours replaced it. */
  const replaced: string[] = [];
  /** What the reads are turned away with, when they are. */
  let turnedAway: { status: number; message: string; details?: object } | null = null;
  /** The list of devices cannot be read, for the app or for a Play. */
  let isListBroken = false;
  /** The listener puts something on after the app has looked, right before its song. */
  let isLateMusicOn = false;
  /** What the account has allowed. */
  let scopes = ["user-modify-playback-state", "user-read-playback-state"];
  /** Every time that Spotify's player opened in the tab: its name, and the key it got. */
  const tabs: { name: string; key: string }[] = [];
  /** How often the page asked for Spotify's script, and for a key. */
  const asksForTab = { script: 0, key: 0 };
  /** The browser decodes protected sound. The one that runs the tests does not. */
  let canDecode = true;
  /** Spotify's servers do not know a tab that is open. */
  let isTabUnknown = false;
  /** Every request about Spotify's player, in order. */
  const asked: string[] = [];
  const plays: {
    trackId: string;
    positionMs: number;
    startedBy: "press" | "set" | "wait";
    deviceRef?: string;
    mayGoElsewhere?: boolean;
  }[] = [];

  /** What Spotify is, as far as the server can tell. */
  const spotify: Pick<SpotifyApi, "listDevices" | "startPlayback" | "getPlayback" | "pausePlayback"> = {
    listDevices: async () => {
      if (isListBroken) throw new SpotifyUpstreamError("Spotify answered 502");
      return open.filter((each) => each.isListed).map(asSpotifySays);
    },
    startPlayback: async (_token, { deviceId, positionMs }) => {
      const target = open.find((each) => (deviceId === null ? each.isActive : each.id === deviceId));
      if (target === undefined) {
        throw new SpotifyNoDeviceError({
          status: 404,
          reason: deviceId === null ? "NO_ACTIVE_DEVICE" : null,
          wording: deviceId === null ? null : "device not found",
        });
      }
      if (!target.isControllable) {
        throw new SpotifyForbiddenError({ status: 403, reason: "UNKNOWN", wording: null });
      }
      if (on !== null) replaced.push(on.song);
      on = { song: "ours", since: Date.now() - positionMs };
      open = open.map((each) => ({ ...each, isActive: each.id === target.id }));
    },
    getPlayback: async () => {
      const playing = open.find((each) => each.isActive);
      if (playing === undefined) return { device: null, isPlaying: false, progressMs: null, item: null };
      // A moment late, as Spotify is.
      const isHeard = on !== null && Date.now() - on.since > 1_000;
      const theirs = { id: "e2eTheListeners", title: "Their own", artist: "Somebody" };
      const ours = { id: "e2eOnlyStreamed", title: STREAMED.title, artist: STREAMED.artist };
      return {
        device: asSpotifySays(playing),
        isPlaying: isHeard,
        progressMs: on === null ? null : Date.now() - on.since,
        item:
          on === null
            ? null
            : {
                ...(on.song === "ours" ? ours : theirs),
                url: "https://open.spotify.com/track/e2eOnlyStreamed",
                album: null,
                durationMs: STREAMED.seconds * 1000,
                artworkUrl: null,
              },
      };
    },
    pausePlayback: async () => {
      on = null;
    },
  };
  const connection = {
    status: async () => ({
      connected: true,
      needsReconnect: false,
      scopes: ["user-modify-playback-state", "user-read-playback-state"],
      connectedAt: "2026-12-24T12:00:00.000Z",
    }),
    withAccessToken: async <T>(_workspaceId: string, call: (token: string) => Promise<T>) =>
      call("no token"),
    tokenForTab: async () => "a key for the tab",
    requireTab: async () => undefined,
  };
  const server = new SpotifyPlaybackService(
    connection as unknown as SpotifyConnectionService,
    spotify as SpotifyApi,
    {
      findStreamingIdentity: async () => ({
        sourceProvider: "spotify",
        sourceExternalId: "e2eOnlyStreamed",
      }),
    },
    () => undefined,
  );

  const strip = () => page.getByRole("region", { name: "Playback" });
  /** One for each card in the corner. */
  const cards = () => page.getByRole("button", { name: "Dismiss message" });
  /** The live region, when this is part of what it says. */
  const spoken = (text: string) => page.getByRole("status").filter({ hasText: text });
  const where = () => strip().getByRole("button", { name: /Choose where Spotify plays$/ });
  const looks = () => asked.filter((path) => path.includes("/devices")).length;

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
  const comeBackTo = (says: string, at = where()) =>
    expect(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(at).toContainText(says, { timeout: 400 });
    }).toPass({ timeout: 15_000 });

  /**
   * In place of the browser's own question, which cannot be answered here: a sound with
   * a low and a high tone in it, as if it came from the tab.
   */
  const answerSharing = async (helper: Page, { isRefusedFirst = false } = {}) => {
    await helper.evaluate(listenIn);
    await helper.evaluate(
      ([low, high, refusals]) => {
        let left = refusals;
        navigator.mediaDevices.getDisplayMedia = async () => {
          left -= 1;
          if (left >= 0) throw new DOMException("Permission denied", "NotAllowedError");
          const tones = new AudioContext();
          const out = tones.createMediaStreamDestination();
          for (const hz of [low, high]) {
            const tone = new OscillatorNode(tones, { frequency: hz });
            tone.connect(out);
            tone.start();
          }
          return out.stream;
        };
      },
      [LOW_HZ, HIGH_HZ, isRefusedFirst ? 1 : 0] as const,
    );
  };
  const expectHighPass = (helper: Page) =>
    expect(async () => {
      const [low, high] = await levelsAt(helper, [LOW_HZ, HIGH_HZ]);
      expect(high).toBeGreaterThan(HEARD);
      expect(low).toBeLessThan(high! - 30);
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
      const { pathname, search } = new URL(request.url());
      if (pathname.includes("/integrations/spotify/player")) asked.push(pathname + search);
    });

    // On the context, for a second tab to find the same Spotify.
    await context.route(/\/v1\/integrations\/spotify$/, (route) =>
      json(route, 200, {
        configured: true,
        connected: true,
        needsReconnect: false,
        displayName: "Ada Vale",
        scopes,
        connectedAt: "2026-12-24T12:00:00.000Z",
        expiresAt: "2027-06-22T12:00:00.000Z",
      }),
    );
    const answer = async (route: Route, ask: () => Promise<unknown>) => {
      const refuse = (status: number, body: object) =>
        json(route, status, {
          statusCode: status,
          error: "Refused",
          timestamp: "2026-12-24T12:00:00.000Z",
          path: new URL(route.request().url()).pathname,
          requestId: "e2e",
          ...body,
        });
      try {
        const body = await ask();
        return body === undefined ? route.fulfill({ status: 204 }) : json(route, 200, body);
      } catch (error) {
        const failure = spotifyHttpFailure(error);
        if (failure === null) throw error;
        return refuse(failure.status, failure);
      }
    };
    const read = (route: Route, ask: () => Promise<unknown>) =>
      turnedAway === null
        ? answer(route, ask)
        : json(route, turnedAway.status, { statusCode: turnedAway.status, ...turnedAway });

    await context.route(/\/v1\/integrations\/spotify\/player\/devices(\?.*)?$/, (route) =>
      read(route, () => server.devices(ACCOUNT_OF, route.request().url().includes("fresh=true"))),
    );
    await context.route(/\/v1\/integrations\/spotify\/player\/play$/, (route) => {
      const body = route.request().postDataJSON() as (typeof plays)[number];
      plays.push(body);
      if (body.startedBy === "wait" && isLateMusicOn) {
        on = { song: "theirs", since: Date.now() - 2_000 };
        open = [...open.map((each) => ({ ...each, isActive: false })), active(PHONE)];
      }
      return answer(route, () => server.play(ACCOUNT_OF, body));
    });
    await context.route(/\/v1\/integrations\/spotify\/player\/pause$/, (route) =>
      answer(route, () => server.pause(ACCOUNT_OF)),
    );
    await context.route(/\/v1\/integrations\/spotify\/player$/, (route) =>
      read(route, () => server.state(ACCOUNT_OF)),
    );
    await context.route(/\/v1\/integrations\/spotify\/player\/tab$/, (route) => {
      const { deviceId } = route.request().postDataJSON() as { deviceId: string };
      return answer(route, () => server.openTab(ACCOUNT_OF, "ada", deviceId));
    });
    await context.route(/\/v1\/integrations\/spotify\/player\/tab\/token(\?.*)?$/, (route) => {
      asksForTab.key += 1;
      const isFresh = route.request().url().includes("fresh=true");
      return answer(route, () => server.tabToken(ACCOUNT_OF, "ada", isFresh));
    });
    await context.route("https://sdk.scdn.co/spotify-player.js", (route) => {
      asksForTab.script += 1;
      return route.fulfill({ contentType: "text/javascript", body: SDK });
    });
    await context.exposeFunction("canDecode", () => canDecode);
    await context.addInitScript(() => {
      navigator.requestMediaKeySystemAccess = async () => {
        const { canDecode: ask } = window as unknown as { canDecode: () => Promise<boolean> };
        if (await ask()) return {} as MediaKeySystemAccess;
        throw new DOMException("Unsupported", "NotSupportedError");
      };
    });
    await context.exposeFunction("tabOpens", (name: string, key: string) => {
      tabs.push({ name, key });
      const id = `tab-${tabs.length}`;
      if (!isTabUnknown) open = [...open, tab(id)];
      return id;
    });
    await context.exposeFunction("tabCloses", (id: string) => {
      open = open.filter((each) => each.id !== id);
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
    const setOf = async (name: string, ...titles: string[]) => {
      const { id } = await call<{ id: string }>("post", "/v1/sets", { name });
      for (const title of titles) {
        const trackId = tracks.find((track) => track.title === title)!.id;
        await call("post", `/v1/sets/${id}/items`, { trackId });
      }
      return id;
    };
    // The newest is the one a page opens with, so that is the one without Spotify.
    sets = {
      spotify: await setOf("From Spotify", STREAMED.title),
      both: await setOf("From both", ON_DISK.title, STREAMED.title),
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
      { trackId: expect.any(String), positionMs: 0, startedBy: "wait", deviceRef: MACBOOK.ref },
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

  test("music that begins between the last look and the song is not started over either", async () => {
    await forgetChoice();
    open = [];
    on = null;
    await openChooser();
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect(page.getByRole("button", { name: "Stop waiting" })).toBeVisible();
    plays.length = 0;
    replaced.length = 0;
    isLateMusicOn = true;
    open = [MACBOOK];
    const says =
      "Spotify is ready on Ada's MacBook, but is playing something else on Ada's phone. Press Try again to play the set.";
    await expect(page.getByText(says).last()).toBeVisible({ timeout: 10_000 });
    await expect(cards()).toHaveCount(1);
    await expect(strip().getByRole("button", { name: "Play", exact: true })).toBeVisible();
    expect(plays).toMatchObject([{ startedBy: "wait" }]);
    expect(replaced).toEqual([]);
    isLateMusicOn = false;

    // The press is for the device in the message, wherever Spotify is by now.
    await openChooser();
    await expect(where()).toContainText("Spotify: Ada's phone");
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(strip().getByRole("link", { name: /Ada's MacBook/ })).toBeVisible();
    expect(plays.at(-1)).toMatchObject({ startedBy: "press", deviceRef: MACBOOK.ref });
    await strip().getByRole("button", { name: "Stop playback" }).click();
    on = null;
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

  /** Starts the set of a file and a song from Spotify, shortly before the second. */
  const comeToTheSong = async () => {
    await forgetChoice();
    open = [];
    on = null;
    await openSet(sets.both);
    await expect(strip()).toContainText(ON_DISK.title);
    await openChooser();
    await expect(where()).toContainText("Spotify is not open");
    plays.length = 0;
    await page.evaluate(
      async ([path, at]) => {
        const { usePlayback } = await import(path);
        usePlayback.getState().playFrom(at);
      },
      [PLAYBACK, ON_DISK.seconds - 4] as const,
    );
  };

  test("a set is held where only a speaker is open, and goes on with one press", async () => {
    await comeToTheSong();
    open = [SPEAKER];
    const says = `The set is paused here. ${NOT_CHOSEN} Choose a device for it.`;
    await expect(page.getByText(says).last()).toBeVisible({ timeout: 15_000 });
    const offer = "Kitchen speaker is open. Play there?";
    await expect(page.getByText(offer).last()).toBeVisible();
    // Read out in one go, or the question would cut off what it is about.
    await expect(spoken("The set is paused here.").filter({ hasText: offer })).toHaveCount(1);
    await expect(strip().getByRole("button", { name: "Play", exact: true })).toBeVisible();
    await expect(where()).toContainText("Spotify: no device chosen");
    await expect(cards()).toHaveCount(1);
    await page.waitForTimeout(6_000);
    expect(plays).toEqual([
      { trackId: expect.any(String), positionMs: expect.any(Number), startedBy: "set" },
    ]);

    await page.getByRole("button", { name: "Play there" }).click();
    await expect(strip().getByRole("link", { name: /Kitchen speaker/ })).toBeVisible();
    expect(plays.at(-1)).toMatchObject({ startedBy: "press", deviceRef: SPEAKER.ref });
    await strip().getByRole("button", { name: "Stop playback" }).click();
  });

  test("a set does not go on over the listener's own music, until Play is pressed", async () => {
    await comeToTheSong();
    open = [active(PHONE)];
    on = { song: "theirs", since: Date.now() - 60_000 };
    replaced.length = 0;
    const says = `Spotify is playing something else. Press Play to play ${STREAMED.title} there.`;
    await expect(page.getByText(says).last()).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(3_000);
    expect(plays).toEqual([]);
    expect(replaced).toEqual([]);

    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect(strip().getByRole("link", { name: /Ada's phone/ })).toBeVisible();
    expect(plays).toMatchObject([{ startedBy: "press" }]);
    await strip().getByRole("button", { name: "Stop playback" }).click();
  });

  test("a set does not go on on a phone, or on one of two computers", async () => {
    await comeToTheSong();
    // The active one, with nothing playing: what is playing there stops the set before this.
    open = [active(PHONE)];
    const offer = page.getByText("Ada's phone is active in Spotify. Play there?").last();
    await expect(offer).toBeVisible({ timeout: 15_000 });

    open = [OFFICE, MACBOOK, PHONE];
    asked.length = 0;
    await openChooser();
    // Whoever opens it wants to see what they have just opened.
    expect(asked.some((path) => path.endsWith("/devices?fresh=true"))).toBe(true);
    // The question stays about the device it was about.
    await expect(page.getByText("Ada's phone is open. Play there?").last()).toBeVisible();
    await page.waitForTimeout(6_000);
    expect(plays).toHaveLength(1);

    // And any of them can be picked where Spotify is chosen to play.
    await openChooser(false);
    await page.getByRole("menuitemradio", { name: "Office iMac" }).click();
    await expect(strip().getByRole("link", { name: /Office iMac/ })).toBeVisible();
    expect(plays).toHaveLength(2);
    await strip().getByRole("button", { name: "Stop playback" }).click();
  });

  test("a set goes on by itself on the only computer, and says so", async () => {
    await comeToTheSong();
    open = [MACBOOK, SPEAKER];
    const said = "Playing on Ada's MacBook.";
    await expect(page.getByText(said).last()).toBeVisible({ timeout: 15_000 });
    await expect(spoken(said)).toHaveCount(1);
    expect(plays).toMatchObject([{ startedBy: "set" }]);
    await strip().getByRole("button", { name: "Stop playback" }).click();
    await openSet(sets.spotify);
  });

  test("Play works without the list of devices, and says where it plays all the same", async () => {
    await forgetChoice();
    isListBroken = true;
    open = [active(PHONE)];
    on = null;
    await page.evaluate(async (path) => {
      const { useSpotifyDevices } = await import(path);
      useSpotifyDevices.setState({ list: null });
    }, DEVICES);
    plays.length = 0;
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    const said = "Playing on Ada's phone.";
    await expect(page.getByText(said).last()).toBeVisible({ timeout: 10_000 });
    await expect(spoken(said)).toHaveCount(1);
    expect(plays).toEqual([{ trackId: expect.any(String), positionMs: 0, startedBy: "press" }]);
    await strip().getByRole("button", { name: "Stop playback" }).click();
    isListBroken = false;
  });

  test("a device that Spotify plays on and never lists is played on, before a pause and after", async () => {
    await forgetChoice();
    open = [active(TV)];
    on = null;
    await openChooser();
    await expect(where()).toContainText("Spotify is not open");
    plays.length = 0;
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect(spoken("Playing on Living room TV.")).toHaveCount(1, { timeout: 10_000 });
    await strip().getByRole("button", { name: "Pause", exact: true }).click();
    await openChooser();
    await expect(where()).toContainText("Spotify: Living room TV");
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect(strip().getByRole("link", { name: /Living room TV/ })).toBeVisible();
    expect(plays.map((play) => play.deviceRef)).toEqual([undefined, TV.ref]);
    await strip().getByRole("button", { name: "Stop playback" }).click();
  });

  test("no start by itself is promised on a device that takes no commands", async () => {
    await forgetChoice();
    open = [MACBOOK, PHONE];
    on = null;
    await openChooser(false);
    await page.getByRole("menuitemradio", { name: "Ada's MacBook" }).click();
    await expect(page.getByText("Spotify will play on Ada's MacBook.").last()).toBeVisible();

    open = [{ ...MACBOOK, isControllable: false }, PHONE];
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    const why = /does not let other apps control the device it was going to play on/;
    await expect(page.getByText(why).last()).toBeVisible();
    const waits = "Waiting for Spotify. The song starts on the device you choose.";
    await expect(page.getByText(waits).last()).toBeVisible();
    await expect(page.getByText(/starts by itself/)).toHaveCount(0);

    // Once it takes them, the song does start by itself.
    open = [MACBOOK, PHONE];
    await expect(strip().getByRole("link", { name: /Ada's MacBook/ })).toBeVisible();
    await strip().getByRole("button", { name: "Stop playback" }).click();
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
      message: "Spotify is limiting requests right now.",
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
      { trackId: expect.any(String), positionMs: 0, startedBy: "press", deviceRef: MACBOOK.ref },
    ]);
    // The message about the Play before this one is gone.
    await expect(page.getByText(new RegExp(NOT_OPEN))).toHaveCount(0);
    await strip().getByRole("button", { name: "Stop playback" }).click();

    await openChooser(false);
    await item("Ada's phone").click();
    await expect(where()).toContainText("Spotify: Ada's phone");
    // A list without it does not say that it is closed, and the DJ hears just that.
    open = [MACBOOK];
    await comeBackTo(
      "Spotify does not list Ada's phone right now. The set still goes there.",
      page.getByText(/^Spotify does not list/).last(),
    );
    await expect(where()).toContainText("Spotify: Ada's phone");
    await openChooser(false);
    await expect(item("Ada's phone")).toContainText("Play still goes there.");
    await expect(item("Ada's phone")).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");

    // It is closed once Spotify has refused to play on it, and stays the choice.
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect(where()).toContainText("Spotify is not open on Ada's phone");
    await openChooser(false);
    await expect(item("Ada's phone")).toContainText("Spotify is not open on it.");
    await page.keyboard.press("Escape");
    open = [MACBOOK, PHONE];
    await expect(strip().getByRole("link", { name: /Ada's phone/ })).toBeVisible({ timeout: 15_000 });
    await strip().getByRole("button", { name: "Stop playback" }).click();
  });

  test("without the Spotify app the song can play in this tab, once Spotify has allowed it", async () => {
    // All of the above was a connection that was never asked for it. It has had no
    // word of having to connect again, and nothing of Spotify's in the page.
    expect(tabs).toEqual([]);
    expect(asksForTab).toEqual({ script: 0, key: 0 });
    open = [];
    on = null;
    await page.reload();
    // Whichever set it was in.
    await expect(strip()).toContainText("Cursor in");
    await openSet(sets.spotify);
    await expect(where()).toContainText("Spotify is not open");
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect(page.getByText(new RegExp(NOT_OPEN)).last()).toBeVisible();

    // Spotify asks on a page of its own, and sends the browser back here.
    await context.route(/\/v1\/integrations\/spotify\/authorize$/, (route) => {
      scopes = [...scopes, "streaming"];
      return json(route, 200, {
        authorizeUrl: new URL("/?spotify=connected", page.url()).toString(),
      });
    });
    await page.getByRole("button", { name: "Play in this tab" }).click();
    // Back in the same set, and not in the choice of playlists to import.
    await expect(page.getByText("Spotify can play in this tab now. Press Play.").last()).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(new URL(page.url()).search).toBe("");
    await expect(where()).toContainText("Spotify: FlowGraph tab");
    expect(tabs).toEqual([{ name: "FlowGraph tab", key: "a key for the tab" }]);
    plays.length = 0;
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect(
      strip().getByRole("link", { name: /is playing on Spotify · FlowGraph tab/ }),
    ).toBeVisible();
    expect(plays).toEqual([
      { trackId: expect.any(String), positionMs: 0, startedBy: "press", deviceRef: tab("tab-1").ref },
    ]);
    expect(await page.evaluate(() => (window as { activations?: number }).activations)).toBe(1);
    await expect(page.getByText(new RegExp(NOT_OPEN))).toHaveCount(0);
    await strip().getByRole("button", { name: "Stop playback" }).click();
    await expect.poll(() => on).toBeNull();
  });

  test("the other devices can still be chosen, and the tab again after that", async () => {
    open = [...open, MACBOOK, PHONE];
    const item = (name: string) => page.getByRole("menuitemradio", { name: new RegExp(name) });
    await openChooser(false);
    await expect(item("FlowGraph tab")).toContainText("This tab. Closing it stops the music.");
    await expect(item("FlowGraph tab")).toContainText("Default");
    await expect(page.getByRole("menuitem", { name: "Play in this tab" })).toHaveCount(0);
    await item("Ada's phone").click();
    plays.length = 0;
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect(strip().getByRole("link", { name: /Ada's phone/ })).toBeVisible();
    await strip().getByRole("button", { name: "Stop playback" }).click();

    await openChooser(false);
    await item("FlowGraph tab").click();
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect(strip().getByRole("link", { name: /FlowGraph tab/ })).toBeVisible();
    await strip().getByRole("button", { name: "Stop playback" }).click();
    expect(plays.map(({ deviceRef: ref }) => ref)).toEqual([PHONE.ref, tab("tab-1").ref]);
  });

  test("effects are heard on a song in the tab, once the DJ has shared it with the small window", async () => {
    await page.evaluate(
      async ([playback, workspace, seconds]) => {
        const { setSetEffects } = await import(playback);
        const { useWorkspace } = await import(workspace);
        setSetEffects([
          {
            id: "sweep",
            setItemId: useWorkspace.getState().set.items[0].id,
            startSeconds: 0,
            durationSeconds: seconds,
            kind: "filter",
            params: { mode: "highpass", from: 0.5, to: 0.5 },
          },
        ]);
      },
      [PLAYBACK, WORKSPACE, STREAMED.seconds] as const,
    );
    plays.length = 0;
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect(strip().getByRole("link", { name: /FlowGraph tab/ })).toBeVisible();
    await expect(strip().getByText("High-pass")).toHaveCount(0);

    const opening = page.waitForEvent("popup");
    await strip().getByRole("button", { name: "Hear effects on Spotify songs" }).click();
    const helper = await opening;
    const words = helper.getByRole("status");
    await expect(words).toContainText("Choose the tab with FlowGraph in it");
    await answerSharing(helper, { isRefusedFirst: true });
    const share = helper.getByRole("button", { name: "Share the FlowGraph tab" });
    await share.click();
    await expect(words).toContainText("Nothing was shared.");
    await share.click();
    await expect(words).toContainText("Effects on Spotify songs are on.");

    // The filter is on that sound, and said in the strip.
    await expectHighPass(helper);
    await expect(strip().getByText("High-pass")).toBeVisible();
    await expect(strip().getByRole("button", { name: "Turn effects on Spotify songs off" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Closing the window turns them off, and the song goes on.
    await helper.close();
    await expect(strip().getByRole("button", { name: "Hear effects on Spotify songs" })).toBeVisible();
    await expect(strip().getByText("High-pass")).toHaveCount(0);
    await expect(strip().getByRole("link", { name: /FlowGraph tab/ })).toBeVisible();
    expect(plays).toHaveLength(1);
    await strip().getByRole("button", { name: "Stop playback" }).click();
  });

  test("a tab that Spotify has lost is opened again, and given up when that does not help", async () => {
    // As after a night with the lid closed: the tab thinks that it is there.
    await forgetChoice();
    open = [MACBOOK];
    on = null;
    plays.length = 0;
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect(page.getByText(new RegExp(GONE)).last()).toBeVisible();
    // Pressed once, and that is enough.
    await expect(strip().getByRole("link", { name: /FlowGraph tab/ })).toBeVisible();
    expect(plays).toMatchObject([
      { startedBy: "press", deviceRef: tab("tab-1").ref },
      { startedBy: "wait", deviceRef: tab("tab-2").ref },
    ]);
    // Heard from it, by the next look at what Spotify plays.
    const played = () => asked.filter((path) => path.endsWith("/player")).length;
    const before = played();
    await expect.poll(played).toBeGreaterThan(before + 1);
    await strip().getByRole("button", { name: "Stop playback" }).click();
    await expect(where()).toContainText("Spotify: FlowGraph tab");

    isTabUnknown = true;
    open = [MACBOOK];
    on = null;
    const play = strip().getByRole("button", { name: "Play", exact: true });
    await play.click();
    // The song tries the tab that was opened for it, and that was the last time.
    await expect(page.getByText(/^Spotify would not play in this tab\./).last()).toBeVisible();
    await expect(where()).toContainText("Spotify: Ada's MacBook");
    expect(tabs).toHaveLength(3);
    await play.click();
    await expect(strip().getByRole("link", { name: /Ada's MacBook/ })).toBeVisible();
    await strip().getByRole("button", { name: "Stop playback" }).click();
    await openChooser(false);
    await expect(page.getByRole("menu")).toContainText("Spotify would not play in this tab.");
    await page.keyboard.press("Escape");
    expect(tabs).toHaveLength(3);
  });

  test("a browser that cannot play Spotify gets no key and no message, and plays in the app", async () => {
    isTabUnknown = false;
    canDecode = false;
    const before = { ...asksForTab };
    open = [MACBOOK];
    on = null;
    await page.reload();
    await expect(where()).toContainText("Spotify: Ada's MacBook");
    await openChooser(false);
    await expect(page.getByRole("menu")).toContainText("This browser cannot play Spotify in a tab.");
    await expect(page.getByRole("menuitemradio")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(cards()).toHaveCount(0);

    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect(strip().getByRole("link", { name: /Ada's MacBook/ })).toBeVisible();
    await strip().getByRole("button", { name: "Stop playback" }).click();
    expect(asksForTab).toEqual(before);
  });

  test("a song is heard from the window it was pressed in, and the other one lets go", async () => {
    canDecode = true;
    open = [];
    on = null;
    await page.reload();
    await expect(where()).toContainText("Spotify: FlowGraph tab");
    const mine = tab(`tab-${tabs.length}`).ref;
    const other = await context.newPage();
    await other.goto("/");
    const there = other.getByRole("region", { name: "Playback" });
    await expect(there).toContainText("Spotify: FlowGraph tab");
    const theirs = tab(`tab-${tabs.length}`).ref;
    expect(theirs).not.toBe(mine);
    plays.length = 0;

    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect(strip().getByRole("link", { name: /FlowGraph tab/ })).toBeVisible();
    const stop = strip().getByRole("button", { name: "Stop playback" });
    await there.getByRole("button", { name: "Play", exact: true }).click();
    await expect(there.getByRole("link", { name: /FlowGraph tab/ })).toBeVisible();
    await expect(
      page.getByText("Spotify is playing in another FlowGraph tab, so the set is paused here.").last(),
    ).toBeVisible({ timeout: 15_000 });
    await stop.click();
    expect(on?.song).toBe("ours");
    await openChooser(false);
    const items = page.getByRole("menuitemradio");
    await expect(items).toHaveCount(2);
    await expect(items.filter({ hasText: "Another tab, or one that was closed." })).toBeDisabled();
    await page.keyboard.press("Escape");

    await there.getByRole("button", { name: "Stop playback" }).click();
    await expect.poll(() => on).toBeNull();
    expect(plays.map(({ deviceRef: ref, startedBy }) => ({ ref, startedBy }))).toEqual([
      { ref: mine, startedBy: "press" },
      { ref: theirs, startedBy: "press" },
    ]);
    await other.close();
  });

  test("effects are turned on where one says that it is not heard, and go on after a reload", async () => {
    const { items } = await call<{ items: { id: string }[] }>("get", `/v1/sets/${sets.spotify}`);
    await call("post", `/v1/sets/${sets.spotify}/effects`, {
      setItemId: items[0]!.id,
      startSeconds: 0,
      durationSeconds: STREAMED.seconds,
      kind: "filter",
      params: { mode: "highpass", from: 0.5, to: 0.5 },
    });
    open = [];
    on = null;
    await page.reload();
    await openSet(sets.spotify);
    await expect(where()).toContainText("Spotify: FlowGraph tab");
    await page.getByRole("radio", { name: "Timeline" }).click();
    const clip = page
      .getByRole("list", { name: "Running order" })
      .getByRole("button", { name: /^Filter: High-pass/ });
    const inspector = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Inspector", exact: true }) });
    await clip.click();
    await expect(inspector).toContainText("effects on Spotify songs are off.");

    const opening = page.waitForEvent("popup");
    await inspector.getByRole("button", { name: "Turn them on" }).click();
    const helper = await opening;
    await answerSharing(helper);
    await helper.getByRole("button", { name: "Share the FlowGraph tab" }).click();
    const words = helper.getByRole("status");
    await expect(words).toContainText("Effects on Spotify songs are on.");
    await expect(inspector).not.toContainText("Planned only");

    // The DJ is not asked again, and the small window is the same one.
    await page.reload();
    const off = strip().getByRole("button", { name: "Turn effects on Spotify songs off" });
    await expect(off).toBeVisible();
    await expect(words).toContainText("Effects on Spotify songs are on.");
    await expect(where()).toContainText("Spotify: FlowGraph tab");
    await expect(clip).not.toHaveAccessibleName(/Planned only/);
    plays.length = 0;
    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect(strip().getByText("High-pass")).toBeVisible();
    await expectHighPass(helper);
    expect(plays).toHaveLength(1);

    await off.click();
    await expect.poll(() => helper.isClosed()).toBe(true);
    await expect(strip().getByText("High-pass")).toHaveCount(0);
    await expect(clip).toHaveAccessibleName(/Planned only/);
    await strip().getByRole("button", { name: "Stop playback" }).click();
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
