import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type Request,
  type Route,
} from "@playwright/test";

import { AUDIO_TRACKS, swapInAudioLibrary } from "./fixture-library.js";
import { listenIn } from "./listening.js";
import { zoomTo } from "./timeline-zoom.js";

/**
 * Splitting a song of the set in two at the cursor, and what is seen, saved
 * and heard at the cut.
 *
 * Where a song may be cut and what becomes of each effect is unit-tested in
 * `apps/web/src/lib/timeline-split.test.ts`, and how a split is saved, undone
 * and taken back in `state/set-edits.test.ts`. These steps check that the key,
 * the menu and the inspector reach both, and that Play goes through a cut as
 * if it were not there: the page's own sound is measured across it.
 *
 * Every step opens a set of its own. The songs are twenty seconds each at 120
 * BPM, where a beat is half a second, and there is a mix of one bar, two
 * seconds, from the first into the second. **No request here reaches Spotify**:
 * its player routes are answered by the test.
 */

const ACCOUNT = {
  name: "Split Songs",
  email: `e2e-timeline-split-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const [LOW, HIGH] = AUDIO_TRACKS;
/** From a streaming library. */
const STREAMED = "Innerbloom";
const PX_PER_SECOND = 8;

const ACTIVE_SET = "/src/lib/active-set.ts";
const PLAYBACK = "/src/state/playback.ts";
const WRITES = /^\/v1\/sets\/[^/]+\/(items|effects)(\/[^/]+)?$/;

const pathOf = (request: Request) => new URL(request.url()).pathname;
const json = (route: Route, body: unknown) =>
  route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

/** An effect in the few words these steps go by: kind, position of its song, start, length. */
type Placed = readonly [kind: Kind, position: number, start: number, length: number];
/** A song of the set: its title, and where it comes in and goes out. */
type Part = readonly [title: string, inSeconds: number | null, outSeconds: number | null];

const PARAMS = {
  filter: { mode: "highpass", from: 0, to: 1 },
  echo: { beats: 0.5, feedback: 0.5, mix: 0.5 },
  reverb: { mix: 0.35, decaySeconds: 2.5 },
} as const;
type Kind = keyof typeof PARAMS;

/** What the init script below leaves on the page. */
interface Watched {
  /** Everything the page has told a deck to do, and with which file in it. */
  __told: { what: string; url: string }[];
  __meter?: { peaks: number[]; stop: () => void };
  __heard: { tap: AnalyserNode | null };
}

/** Records what the decks are told. Runs in the page, before any of its scripts. */
function watchDecks(): void {
  const told: Watched["__told"] = [];
  (window as unknown as Watched).__told = told;
  const media = HTMLMediaElement.prototype;
  for (const name of ["play", "pause", "load"] as const) {
    const before = media[name] as (this: HTMLMediaElement) => unknown;
    media[name] = function (this: HTMLMediaElement) {
      told.push({ what: name, url: this.src });
      return before.call(this);
    } as never;
  }
  const place = Object.getOwnPropertyDescriptor(media, "currentTime")!;
  Object.defineProperty(media, "currentTime", {
    ...place,
    set(this: HTMLMediaElement, seconds: number) {
      told.push({ what: `seek ${seconds}`, url: this.src });
      place.set!.call(this, seconds);
    },
  });
}

test.describe("splitting a song on the Timeline", () => {
  let context: BrowserContext;
  let page: Page;
  let setId: string;
  let trackIds: ReadonlyMap<string, string>;
  let restoreLibrary: () => void = () => undefined;
  const consoleErrors: string[] = [];
  /** Every edit sent to the set. */
  const sent: string[] = [];

  const order = () => page.getByRole("list", { name: "Running order" });
  const clips = () => order().locator("li[data-item]");
  const clip = (position: number) =>
    order().getByRole("button", { name: new RegExp(`^Position ${position} of \\d+, `) });
  const ruler = () => page.getByTestId("time-ruler");
  const said = (text: string | RegExp) => page.getByText(text).first();
  const press = (keys: string) => page.keyboard.press(keys);
  const menuItem = (text: string) =>
    page.getByRole("menuitem", { name: new RegExp(`^${text}`) });
  const inspector = () =>
    page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Inspector", exact: true }) });
  const view = (name: string) => page.getByRole("radio", { name });

  async function call<T>(
    method: "get" | "post" | "patch",
    path: string,
    data?: unknown,
  ): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }

  interface Item {
    readonly id: string;
    readonly track: { readonly title: string };
    readonly inSeconds: number | null;
    readonly outSeconds: number | null;
  }
  interface Row {
    readonly kind: Kind;
    readonly setItemId: string;
    readonly startSeconds: number;
    readonly durationSeconds: number;
    readonly params: Record<string, unknown>;
  }
  const itemsOnServer = async () =>
    (await call<{ items: Item[] }>("get", `/v1/sets/${setId}`)).items;
  const partsOnServer = async (): Promise<Part[]> =>
    (await itemsOnServer()).map(({ track, inSeconds, outSeconds }) => [
      track.title,
      inSeconds,
      outSeconds,
    ]);
  const rowsOnServer = async (): Promise<Row[]> => {
    const answer = await call<Row[] | { items: Row[] }>("get", `/v1/sets/${setId}/effects`);
    return "items" in answer ? answer.items : answer;
  };
  const effectsOnServer = async (): Promise<Placed[]> => {
    const ids = (await itemsOnServer()).map(({ id }) => id);
    return (await rowsOnServer())
      .map(
        (row): Placed => [
          row.kind,
          ids.indexOf(row.setItemId) + 1,
          row.startSeconds,
          row.durationSeconds,
        ],
      )
      .toSorted((one, two) => one[1] - two[1] || one[2] - two[2]);
  };
  const expectSaved = async (parts: readonly Part[], effects: readonly Placed[] = []) => {
    await expect(clips()).toHaveCount(parts.length);
    await expect.poll(partsOnServer).toEqual(parts);
    await expect.poll(effectsOnServer).toEqual(effects);
    // The page can still wait to hear of it, and the next step for the page.
    await expect(
      page.getByRole("status").getByText("Saved", { exact: true }),
    ).toBeVisible();
  };

  /** Waits for the first song's cut to be saved, on both sides of it, and says where it is. */
  const savedCut = async (): Promise<number> => {
    let at: number | null = null;
    await expect(async () => {
      const [first, second] = await partsOnServer();
      at = first![2];
      expect(at).not.toBeNull();
      expect(second!.slice(0, 2)).toEqual([first![0], at]);
    }).toPass({ timeout: 10_000 });
    return at!;
  };

  const placeCursor = async (seconds: number) => {
    const { x, y, height } = (await ruler().boundingBox())!;
    await page.mouse.click(x + seconds * PX_PER_SECOND, y + height / 2);
  };
  const openMenu = async (target: Locator) => {
    await target.focus();
    await press("Shift+F10");
    await expect(page.getByRole("menu").first()).toBeVisible();
  };

  const zoomIn = () => zoomTo(page, PX_PER_SECOND);
  const open = async (titles: readonly string[], effects: readonly Placed[] = []) => {
    setId = (await call<{ id: string }>("post", "/v1/sets", { name: "Friday" })).id;
    const ids: string[] = [];
    for (const title of titles) {
      const trackId = trackIds.get(title);
      ids.push((await call<{ id: string }>("post", `/v1/sets/${setId}/items`, { trackId })).id);
    }
    for (const [kind, position, startSeconds, durationSeconds] of effects) {
      const setItemId = ids[position - 1];
      const params = PARAMS[kind];
      await call("post", `/v1/sets/${setId}/effects`, {
        setItemId,
        kind,
        startSeconds,
        durationSeconds,
        params,
      });
    }
    await page.evaluate(
      async ([path, id]) => (await import(path)).rememberActiveSet(id),
      [ACTIVE_SET, setId] as const,
    );
    await page.reload();
    await view("Timeline").click();
    await expect(clip(1)).toBeVisible();
    await zoomIn();
    await expect(order().locator("[data-effect]")).toHaveCount(effects.length);
    sent.length = 0;
  };

  const transport = () =>
    page.evaluate(async (path) => {
      const { usePlayback } = await import(path);
      const { status, positionSeconds } = usePlayback.getState();
      return { status: status as string, at: positionSeconds as number };
    }, PLAYBACK);
  const playedPast = (seconds: number) =>
    expect.poll(async () => (await transport()).at, { timeout: 15_000 }).toBeGreaterThan(seconds);

  /** Starts to measure how loud the page is, some way under a frame at a time. */
  const startMeter = async (title: string) => {
    const started = await page.evaluate((trackId) => {
      const watched = window as unknown as Watched;
      const before = watched.__told.filter(({ url }) => url.includes(trackId));
      const { tap } = watched.__heard;
      const meter = tap!.context.createAnalyser();
      // 46 ms, read three times as often: nothing falls between two readings.
      meter.fftSize = 2048;
      tap!.connect(meter);
      const samples = new Float32Array(meter.fftSize);
      const peaks: number[] = [];
      const timer = window.setInterval(() => {
        meter.getFloatTimeDomainData(samples);
        peaks.push(samples.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0));
      }, 15);
      watched.__told.length = 0;
      watched.__meter = { peaks, stop: () => window.clearInterval(timer) };
      return before.map(({ what }) => what);
    }, trackIds.get(title)!);
    // Or what it is not told from here on would mean nothing.
    expect(started).toContain("play");
  };
  /**
   * The quietest moment since, beside the usual one, and what the deck with
   * this song in it was told. The other one may be getting the next song ready.
   */
  const readMeter = (title: string) =>
    page.evaluate((trackId) => {
      const { __meter: meter, __told: told } = window as unknown as Watched;
      meter!.stop();
      const sorted = meter!.peaks.toSorted((a, b) => a - b);
      const usual = sorted[Math.floor(sorted.length / 2)]!;
      return {
        readings: sorted.length,
        quietest: sorted[0]! / usual,
        told: told.filter(({ url }) => url.includes(trackId)).map(({ what }) => what),
      };
    }, trackIds.get(title)!);

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");

    // A context made by hand does not take the config's viewport.
    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await context.addInitScript(listenIn);
    await context.addInitScript(watchDecks);
    await context.route(
      /^https:\/\/[a-z0-9.-]*(spotify\.com|scdn\.co|spotifycdn\.com)\//,
      (route) => route.abort(),
    );
    page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("console", (message) => {
      // The browser's own line for the session probe before sign-in, and for
      // the write that one of these steps makes fail.
      if (
        message.type() === "error" &&
        !/401 \(Unauthorized\)|500 \(Internal/.test(message.text())
      ) {
        consoleErrors.push(message.text());
      }
    });
    page.on("pageerror", (error) => consoleErrors.push(error.message));
    page.on("request", (request) => {
      if (request.method() !== "GET" && WRITES.test(pathOf(request))) sent.push(request.method());
    });

    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await expect(page.getByRole("button", { name: /create a graph/i })).toBeVisible();

    await call("post", "/v1/graphs", { name: "Friday's graph" });
    // The songs that stream, and then the ones with files.
    await call("post", "/v1/imports/serato", {});
    restoreLibrary = swapInAudioLibrary(root);
    await call("post", "/v1/imports/serato", {});
    const { items: tracks } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    trackIds = new Map(tracks.map((track) => [track.title, track.id]));
    const mix = await call<{ id: string }>("post", "/v1/transitions", {
      fromTrackId: trackIds.get(LOW.title),
      toTrackId: trackIds.get(HIGH.title),
      technique: "blend",
    });
    await call("patch", `/v1/transitions/${mix.id}`, { bars: 1 });
  });

  test.afterEach(async () => {
    await page.mouse.up();
    await page.unrouteAll({ behavior: "ignoreErrors" });
    expect(consoleErrors.splice(0)).toEqual([]);
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  /* ---------------------------------------------------------- splitting -- */

  const WHOLE: readonly Part[] = [
    [LOW.title, null, null],
    [HIGH.title, null, null],
  ];
  const SPLIT: readonly Part[] = [
    [LOW.title, null, 10],
    [LOW.title, 10, null],
    [HIGH.title, null, null],
  ];

  test("S cuts the song under the cursor, and its effects stay on their music", async () => {
    const before: readonly Placed[] = [
      ["echo", 1, 2, 3],
      ["filter", 1, 8, 4],
      ["reverb", 1, 14, 2],
    ];
    await open([LOW.title, HIGH.title], before);
    const total = page.getByTestId("set-total");
    await expect(total).toHaveText("2 tracks · 0:38");
    const whole = (await clip(1).boundingBox())!;

    await placeCursor(10);
    await press("s");
    await expect(
      said(`${LOW.title} is split at 0:10. The second half comes in there, at position 2 of the set.`),
    ).toBeVisible();
    const after: readonly Placed[] = [
      ["echo", 1, 2, 3],
      ["filter", 1, 8, 2],
      ["filter", 2, 10, 2],
      ["reverb", 2, 14, 2],
    ];
    await expectSaved(SPLIT, after);
    // One sweep still, that goes on from where it had got to.
    const sweeps = (await rowsOnServer())
      .filter(({ kind }) => kind === "filter")
      .toSorted((one, two) => one.startSeconds - two.startSeconds)
      .map(({ params }) => [params.from, params.to]);
    expect(sweeps).toEqual([
      [0, 0.5],
      [0.5, 1],
    ]);

    // Where the clip was there are two, side by side on its deck.
    const [first, second] = [(await clip(1).boundingBox())!, (await clip(2).boundingBox())!];
    expect(first.x).toBeCloseTo(whole.x, 0);
    expect(second.x + second.width).toBeCloseTo(whole.x + whole.width, 0);
    expect(second.y).toBe(first.y);
    await expect(clip(2)).toHaveAccessibleName(/Deck A/i);
    await expect(clip(3)).toHaveAccessibleName(/Deck B/i);
    await expect(total).toHaveText("3 tracks · 0:38");
    // No mix is offered at the cut, and the one after the song is after it still.
    await expect(order().locator("[data-mix]")).toHaveCount(1);
    await expect(clips().nth(1).locator("[data-mix]")).toHaveCount(1);
    await expect(page.getByRole("button", { name: /^No transition/ })).toHaveCount(0);

    await press("ControlOrMeta+z");
    await expectSaved(WHOLE, before);
    await press("ControlOrMeta+Shift+z");
    await expectSaved(SPLIT, after);
  });

  test("it says why where a song cannot be cut, and sends nothing", async () => {
    await open([LOW.title, HIGH.title]);
    await placeCursor(19);
    await press("s");
    await expect(
      said(`The cursor is in ${LOW.title} and ${HIGH.title}, where they are mixed.`),
    ).toBeVisible();
    await clip(1).click();
    await press("s");
    await expect(
      said(`${LOW.title} cannot be split inside its mix with ${HIGH.title}.`),
    ).toBeVisible();
    await placeCursor(17);
    await press("s");
    await expect(said("Move the cursor to 0:16 or earlier.")).toBeVisible();
    await ruler().focus();
    await press("Home");
    await press("s");
    await expect(said("or at an end of the set.")).toBeVisible();
    await expect(clips()).toHaveCount(2);
    expect(sent).toEqual([]);
  });

  test("the clip's menu splits that clip, or says that the cursor is not in it", async () => {
    await open([LOW.title, HIGH.title]);
    await placeCursor(10);
    await openMenu(clip(2));
    await menuItem("Split at the cursor").click();
    await expect(said(`The cursor is not in ${HIGH.title}.`)).toBeVisible();
    expect(sent).toEqual([]);

    await placeCursor(28);
    await openMenu(clip(2));
    // By its first letter, which with a menu open is not the key.
    await press("s");
    await expect(menuItem("Split at the cursor")).toBeFocused();
    await expect(clips()).toHaveCount(2);
    await press("Enter");
    await expect(said(`${HIGH.title} is split at 0:10.`)).toBeVisible();
    await expectSaved([
      [LOW.title, null, null],
      [HIGH.title, null, 10],
      [HIGH.title, 10, null],
    ]);
    // The first half is the clip that was there.
    await expect(clip(2)).toBeFocused();
  });

  test("the inspector's button splits the clip it is about, which stays selected", async () => {
    await open([LOW.title, HIGH.title]);
    await clip(1).click();
    await placeCursor(10);
    const button = inspector().getByRole("button", { name: "Split at the cursor" });
    await button.focus();
    await press("Enter");
    await expectSaved(SPLIT);
    await expect(button).toBeFocused();
    await expect(clip(1)).toHaveAttribute("aria-current", "true");
    await expect(clip(2)).not.toHaveAttribute("aria-current", "true");
    await expect(inspector().getByRole("textbox", { name: "Goes out at" })).toHaveValue("0:10");
  });

  test("an S that is typed is a letter", async () => {
    await open([LOW.title, HIGH.title]);
    await placeCursor(10);
    const field = page.getByRole("searchbox", { name: /^search tracks/i });
    if (!(await field.isVisible())) {
      await page.getByRole("button", { name: "Search tracks" }).click();
    }
    await field.focus();
    await press("s");
    await expect(field).toHaveValue("s");
    await expect(clips()).toHaveCount(2);
    expect(sent).toEqual([]);
  });

  test("a stretch in the middle is taken out with two cuts and Delete", async () => {
    await open([LOW.title, HIGH.title]);
    await placeCursor(6);
    await press("s");
    await expect(clips()).toHaveCount(3);
    await placeCursor(12);
    // Said to wait for the first where that is still being saved.
    await expect(async () => {
      await press("s");
      await expect(clips()).toHaveCount(4, { timeout: 500 });
    }).toPass();
    await clip(2).click();
    await press("Delete");
    await expectSaved([
      [LOW.title, null, 6],
      [LOW.title, 12, null],
      [HIGH.title, null, null],
    ]);
    // Nothing after it has changed decks.
    await expect(clip(2)).toHaveAccessibleName(/Deck A/i);
    await expect(clip(3)).toHaveAccessibleName(/Deck B/i);
    await view("List").click();
    await expect(
      page.getByRole("grid", { name: /^Set list/ }).getByText("Cuts to 0:12"),
    ).toBeVisible();
    await view("Timeline").click();
  });

  test("a split the server refuses is taken back whole, and says so", async () => {
    const effects: readonly Placed[] = [
      ["echo", 1, 2, 3],
      ["reverb", 1, 14, 2],
    ];
    await open([LOW.title, HIGH.title], effects);
    await placeCursor(10);
    await page.route(/\/v1\/sets\/[^/]+\/items\/[^/]+$/, (route) =>
      route.request().method() === "PATCH"
        ? route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ message: "The server said no" }),
          })
        : route.continue(),
    );
    await press("s");
    await expect(
      said(
        `Could not split ${LOW.title}, so it is one clip again. The server said no. Press S again to split.`,
      ),
    ).toBeVisible();
    await expectSaved(WHOLE, effects);
  });

  /* --------------------------------------------------------- elsewhere -- */

  test("every other view says that the song plays on", async () => {
    await open([LOW.title, HIGH.title]);
    await placeCursor(10);
    await press("s");
    await expectSaved(SPLIT);
    // Nothing is found wrong with it: no repeat, and no mix that is missing.
    await expect(page.getByRole("group", { name: "Set checks" })).toContainText("No issues");

    await view("List").click();
    const rows = page.getByRole("grid", { name: /^Set list/ }).getByRole("row");
    await expect(rows.filter({ hasText: LOW.title })).toHaveCount(2);
    await expect(rows.filter({ hasText: LOW.title }).nth(0)).toContainText("Plays on");
    await expect(rows.filter({ hasText: LOW.title }).nth(1)).toContainText("Blend");
    await expect(page.getByText("No transition")).toHaveCount(0);
    await expect(page.getByText(/^\d+ gaps?$/)).toHaveCount(0);

    await view("Graph").click();
    await expect(page.getByText("Plays on")).toBeVisible();
    await expect(
      page.getByRole("button", { name: `Add a transition from ${LOW.title} to ${LOW.title}` }),
    ).toHaveCount(0);

    await page.getByRole("button", { name: /booth/i }).first().click();
    const booth = page.getByRole("region", { name: /^Booth view/ });
    await expect(booth.getByText("Plays on")).toBeVisible();
    await expect(booth.getByText("Up next")).toBeVisible();
    await booth.getByRole("button", { name: "Played it" }).click();
    await expect(booth).toContainText(HIGH.title);
    await expect(booth).toContainText("Blend");
    await press("Escape");
    await expect(booth).toHaveCount(0);
  });

  /* ----------------------------------------------------------- playback -- */

  test("Play goes through a cut without a gap, and the deck is told nothing", async () => {
    await open([LOW.title, HIGH.title]);
    await placeCursor(10);
    await press("s");
    await expectSaved(SPLIT);
    await placeCursor(7);
    await press("Space");
    await playedPast(8.5);
    await startMeter(LOW.title);
    await playedPast(11.5);
    const { readings, quietest, told } = await readMeter(LOW.title);
    expect(readings).toBeGreaterThan(80);
    expect(quietest).toBeGreaterThan(0.8);
    expect(told).toEqual([]);
    await press("Space");
  });

  test("a song goes on playing while it is split", async () => {
    await open([LOW.title, HIGH.title]);
    await placeCursor(5);
    await press("Space");
    await playedPast(6.5);
    await startMeter(LOW.title);
    await press("s");
    // On the beat nearest to where it had got to.
    await expect(said(new RegExp(`^${LOW.title} is split at 0:(0[6-9]|1\\d)(\\.5)?\\.`))).toBeVisible();
    await expect(clips()).toHaveCount(3);
    await playedPast((await transport()).at + 1.5);
    const { quietest, told } = await readMeter(LOW.title);
    expect(quietest).toBeGreaterThan(0.8);
    expect(told).toEqual([]);
    await press("Space");
    expect((await savedCut()) % 0.5).toBe(0);
  });

  test("Spotify is told to play a split song once", async () => {
    const commands: string[] = [];
    let started = { at: 0, positionMs: 0 };
    const device = { name: "Ada's MacBook", type: "Computer", isActive: true };
    const song = { spotifyId: "e2eInnerbloom", url: "https://open.spotify.com/track/e2eInnerbloom" };
    await page.route(/\/v1\/integrations\/spotify\/player\/devices$/, (route) =>
      json(route, { devices: [], defaultRef: null }),
    );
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
      const { positionMs } = route.request().postDataJSON() as { positionMs: number };
      started = { at: Date.now(), positionMs };
      commands.push(`play ${positionMs}`);
      return json(route, { ...song, device });
    });
    await page.route(/\/v1\/integrations\/spotify\/player\/pause$/, (route) => {
      commands.push("pause");
      return route.fulfill({ status: 204 });
    });
    await page.route(/\/v1\/integrations\/spotify\/player$/, (route) =>
      json(route, {
        device,
        isPlaying: true,
        progressMs: started.positionMs + Date.now() - started.at,
        item: {
          ...song,
          title: STREAMED,
          artist: "RUFUS DU SOL",
          album: null,
          durationMs: 300_000,
          artworkUrl: null,
        },
      }),
    );

    await open([STREAMED, LOW.title]);
    // Longer than the window is wide, and zoomed into its middle. A cursor that
    // moves is brought into view.
    await ruler().focus();
    await press("ArrowRight");
    await press("Home");
    await expect(ruler()).toHaveAttribute("aria-valuenow", "0");
    await placeCursor(10);
    await press("s");
    await expect(clips()).toHaveCount(3);
    await savedCut();

    await placeCursor(7);
    await press("Space");
    await expect.poll(() => commands).toHaveLength(1);
    await playedPast(13);
    expect((await transport()).status).toBe("playing");
    expect(commands).toEqual([expect.stringMatching(/^play [67]\d{3}$/)]);
    await press("Space");
    await expect.poll(() => commands.at(-1)).toBe("pause");
  });
});
