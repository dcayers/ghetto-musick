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
 * Making one song of two parts of it again, and what is seen, saved and heard
 * where they met.
 *
 * Which parts can be joined, and what each refusal says, is unit-tested in
 * `apps/web/src/lib/timeline-join.test.ts`, and how a join is saved, undone and
 * taken back in `state/set-edits.test.ts`. These steps check that the key, the
 * menu and the inspector reach both, and that Play goes through a join as it
 * went through the parts: the page's own sound is measured across it.
 *
 * Every step opens a set of its own. The songs are twenty seconds each at 120
 * BPM, where a beat is half a second, and there is a mix of one bar, two
 * seconds, from the first into the second. **No request here reaches Spotify**:
 * its player routes are answered by the test.
 */

const ACCOUNT = {
  name: "Join Songs",
  email: `e2e-timeline-join-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const [LOW, HIGH] = AUDIO_TRACKS;
/** From a streaming library. */
const STREAMED = "Innerbloom";
const PX_PER_SECOND = 8;

const ACTIVE_SET = "/src/lib/active-set.ts";
const PLAYBACK = "/src/state/playback.ts";
const WORKSPACE = "/src/state/workspace.ts";
const WRITES = /^\/v1\/sets\/[^/]+\/(edits|(items|effects)(\/[^/]+)?)$/;
const EDITS = /^\/v1\/sets\/[^/]+\/edits$/;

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

test.describe("joining a split song on the Timeline", () => {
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

  /** Where the clips on screen come in and go out, by their place in the set. */
  const partsOnScreen = () =>
    page.evaluate(async (path) => {
      const { useWorkspace } = await import(path);
      const items: { inSeconds?: number | null; outSeconds?: number | null }[] =
        useWorkspace.getState().set.items;
      return items.map(({ inSeconds, outSeconds }) => [inSeconds ?? null, outSeconds ?? null]);
    }, WORKSPACE);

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
  const open = async (parts: readonly Part[], effects: readonly Placed[] = []) => {
    setId = (await call<{ id: string }>("post", "/v1/sets", { name: "Friday" })).id;
    const ids: string[] = [];
    for (const [title, inSeconds, outSeconds] of parts) {
      const added = await call<{ id: string }>("post", `/v1/sets/${setId}/items`, {
        trackId: trackIds.get(title),
        ...(inSeconds === null ? {} : { inSeconds }),
        ...(outSeconds === null ? {} : { outSeconds }),
      });
      ids.push(added.id);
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
      // the writes that these steps make fail.
      if (
        message.type() === "error" &&
        !/401 \(Unauthorized\)|409 \(Conflict|422 \(Unprocessable|502 \(Bad Gateway/.test(
          message.text(),
        )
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

  /* ------------------------------------------------------------ joining -- */

  const WHOLE: readonly Part[] = [
    [LOW.title, null, null],
    [HIGH.title, null, null],
  ];
  const SPLIT: readonly Part[] = [
    [LOW.title, null, 10],
    [LOW.title, 10, null],
    [HIGH.title, null, null],
  ];
  /** As a split at 0:10 leaves them: the filter was one, over the cut. */
  const ON_PARTS: readonly Placed[] = [
    ["echo", 1, 2, 3],
    ["filter", 1, 8, 2],
    ["filter", 2, 10, 2],
    ["reverb", 2, 14, 2],
  ];
  const ON_WHOLE = ON_PARTS.map(([kind, , start, length]): Placed => [kind, 1, start, length]);
  const JOINED = `${LOW.title} is one clip again, joined at 0:10. It is at position 1 of the set.`;
  const joinButton = () => inspector().getByRole("button", { name: "Join with the next part" });

  test("J makes one song of its parts, with the effects of both on their music", async () => {
    await open(SPLIT, ON_PARTS);
    const total = page.getByTestId("set-total");
    await expect(total).toHaveText("3 tracks · 0:38");
    const [first, second, last] = [
      (await clip(1).boundingBox())!,
      (await clip(2).boundingBox())!,
      (await clip(3).boundingBox())!,
    ];
    await placeCursor(13);
    await press("j");
    await expect(said(JOINED)).toBeVisible();
    await expectSaved(WHOLE, ON_WHOLE);
    expect(sent).toEqual(["POST"]);

    // One clip where there were two, and the next song where it was.
    const whole = (await clip(1).boundingBox())!;
    expect(whole.x).toBeCloseTo(first.x, 0);
    expect(whole.x + whole.width).toBeCloseTo(second.x + second.width, 0);
    expect((await clip(2).boundingBox())!.x).toBeCloseTo(last.x, 0);
    await expect(total).toHaveText("2 tracks · 0:38");
    await expect(order().locator("[data-mix]")).toHaveCount(1);
    await expect(clips().nth(0).locator("[data-mix]")).toHaveCount(1);

    await press("ControlOrMeta+z");
    await expectSaved(SPLIT, ON_PARTS);
    await press("ControlOrMeta+Shift+z");
    await expectSaved(WHOLE, ON_WHOLE);
    // Each step is one request, with everything that belongs to it.
    expect(sent).toEqual(["POST", "POST", "POST"]);
  });

  test("J undoes what S did, with the cursor where that left it", async () => {
    await open(WHOLE);
    await placeCursor(10);
    await press("s");
    await expectSaved(SPLIT);
    await press("j");
    await expect(said(JOINED)).toBeVisible();
    await expectSaved(WHOLE);
  });

  test("a J, or an Undo, pressed while the step before it is saved waits for that", async () => {
    await open(WHOLE);
    await placeCursor(10);
    await press("s");
    await press("j");
    await expect(said(JOINED)).toBeVisible();
    await expectSaved(WHOLE);
    expect(sent).toEqual(["POST", "POST"]);
    await press("ControlOrMeta+z");
    await press("ControlOrMeta+z");
    await expectSaved(WHOLE);
    await expect(page.getByText(/^Could not|still being saved/)).toHaveCount(0);
    expect(sent).toHaveLength(4);
  });

  test("it says why where there is nothing to join, and sends nothing", async () => {
    await open(WHOLE);
    await placeCursor(5);
    await press("j");
    await expect(
      said(`${LOW.title} has no other part next to it to join it with.`),
    ).toBeVisible();

    await open([
      [LOW.title, null, 10],
      [HIGH.title, null, null],
      [LOW.title, 10, null],
    ]);
    await placeCursor(5);
    await press("j");
    await expect(
      said(`${HIGH.title} is between the two parts of ${LOW.title}. Move or remove it first.`),
    ).toBeVisible();

    await open([
      [LOW.title, null, 10],
      [LOW.title, 12, null],
      [HIGH.title, null, null],
    ]);
    await placeCursor(5);
    await press("j");
    await expect(
      said("The second part comes in at 0:12, not where the first goes out. Trim it to 0:10 first."),
    ).toBeVisible();
    await expect(clips()).toHaveCount(3);
    expect(sent).toEqual([]);
  });

  test("two parts that do not meet can be joined once that is done", async () => {
    // Cut between two tenths, as one on a beat at most tempos is.
    await open([
      [LOW.title, null, 10.123],
      [LOW.title, 12, null],
      [HIGH.title, null, null],
    ]);
    await placeCursor(5);
    await press("j");
    await expect(said("Trim it to 0:10.123 first.")).toBeVisible();
    await clip(2).click();
    const comesIn = inspector().getByRole("textbox", { name: "Comes in at" });
    await comesIn.fill("0:10.123");
    await comesIn.press("Enter");
    await placeCursor(5);
    await press("j");
    await expectSaved(WHOLE);
  });

  test("the menu and the inspector have it on the first of two parts alone", async () => {
    await open(SPLIT);
    for (const [position, isThere] of [
      [1, true],
      [2, false],
      [3, false],
    ] as const) {
      await clip(position).click();
      await expect(joinButton()).toHaveCount(isThere ? 1 : 0);
      await openMenu(clip(position));
      await expect(menuItem("Split at the cursor")).toBeVisible();
      await expect(menuItem("Join with the next part")).toHaveCount(isThere ? 1 : 0);
      await press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
    }
    if (process.env.SHOTS !== undefined) {
      await clip(1).click();
      await openMenu(clip(1));
      await page.screenshot({ path: `${process.env.SHOTS}/join-menu.png` });
      await press("Escape");
    }
    expect(sent).toEqual([]);
  });

  test("the menu joins them by keyboard, and the focus stays on the clip", async () => {
    await open(SPLIT);
    await openMenu(clip(1));
    // By its first letter, which with a menu open is not the key.
    await press("j");
    await expect(menuItem("Join with the next part")).toBeFocused();
    await expect(clips()).toHaveCount(3);
    await press("Enter");
    await expect(said(JOINED)).toBeVisible();
    await expectSaved(WHOLE);
    await expect(clip(1)).toBeFocused();
  });

  test("the inspector's button joins them, and is gone with the second part", async () => {
    await open(SPLIT);
    await clip(1).click();
    await joinButton().focus();
    await press("Enter");
    await expectSaved(WHOLE);
    await expect(joinButton()).toHaveCount(0);
    await expect(clip(1)).toHaveAttribute("aria-current", "true");
    await expect(inspector().getByRole("textbox", { name: "Goes out at" })).toHaveValue("0:20");
    // Not on nothing, which is where it is when a button goes away under it.
    await expect(clip(1)).toBeFocused();
  });

  test("what was selected and had the focus on the second part goes to the clip", async () => {
    await open(SPLIT);
    await clip(2).click();
    await clip(2).focus();
    await press("j");
    await expectSaved(WHOLE);
    await expect(clip(1)).toBeFocused();
    await expect(clip(1)).toHaveAttribute("aria-current", "true");
  });

  test("a J that is typed is a letter", async () => {
    await open(SPLIT);
    await placeCursor(5);
    const field = page.getByRole("searchbox", { name: /^search tracks/i });
    if (!(await field.isVisible())) {
      await page.getByRole("button", { name: "Search tracks" }).click();
    }
    await field.focus();
    await press("j");
    await expect(field).toHaveValue("j");
    await field.fill("");
    await expect(clips()).toHaveCount(3);
    expect(sent).toEqual([]);
  });

  test("a join the server refuses is taken back whole, and says so", async () => {
    await open(SPLIT, ON_PARTS);
    await page.route(
      (url) => EDITS.test(url.pathname),
      (route) =>
        route.fulfill({
          status: 422,
          contentType: "application/json",
          body: JSON.stringify({ message: "The server said no" }),
        }),
    );
    await placeCursor(5);
    await press("j");
    await expect(
      said(
        `Could not join ${LOW.title}, so it is still in two parts. The server said no. Press J again to join.`,
      ),
    ).toBeVisible();
    await expectSaved(SPLIT, ON_PARTS);
  });

  test("a join that is done without an answer stays, and is saved when the server is back", async () => {
    await open(SPLIT, ON_PARTS);
    let isJoined = false;
    let isAway = false;
    await page.route(/\/v1\/sets\/[^/]+(\/(edits|(items|effects)(\/[^/]+)?))?$/, async (route) => {
      // It joins them, and that is the last that is heard of it.
      if (!isJoined && EDITS.test(pathOf(route.request()))) {
        await route.fetch();
        [isJoined, isAway] = [true, true];
      }
      if (!isAway) return route.continue();
      return route.fulfill({
        status: 502,
        contentType: "application/json",
        body: JSON.stringify({ message: "The server is away" }),
      });
    });
    await placeCursor(5);
    await press("j");
    await expect.poll(() => isAway).toBe(true);
    await expect(page.getByRole("status").getByText("Unsaved", { exact: true })).toBeVisible();
    // As it is to be, and tried again until it is known to be so.
    expect(await partsOnScreen()).toEqual(WHOLE.map(([, ...points]) => points));
    if (process.env.SHOTS !== undefined) {
      await page.screenshot({ path: `${process.env.SHOTS}/join-server-away.png` });
    }

    isAway = false;
    // Exactly: "Unsaved" has it in it as well.
    await expect(page.getByRole("status").getByText("Saved", { exact: true })).toBeVisible({
      timeout: 45_000,
    });
    await expectSaved(WHOLE, ON_WHOLE);
    await expect(page.getByText(/^Could not/)).toHaveCount(0);
    if (process.env.SHOTS !== undefined) {
      await page.screenshot({ path: `${process.env.SHOTS}/join-server-back.png` });
    }
  });

  test("what another window has done to the first part is shown, and J joins it then", async () => {
    await open(SPLIT, ON_PARTS);
    const [first] = await itemsOnServer();
    await call("patch", `/v1/sets/${setId}/items/${first!.id}`, { notes: "Bass out first" });
    await placeCursor(5);
    await press("j");
    await expect(
      said(
        `Could not join ${LOW.title}: another window has changed the notes on the first part of ${LOW.title} since. The set is shown as it is there now. Press J again to join.`,
      ),
    ).toBeVisible();
    await expectSaved(SPLIT, ON_PARTS);
    if (process.env.SHOTS !== undefined) {
      await page.screenshot({ path: `${process.env.SHOTS}/join-first-changed.png` });
    }

    await press("j");
    await expect(said(JOINED)).toBeVisible();
    // The card that asked for it has gone with it.
    await expect(page.getByText(/^Could not join/)).toHaveCount(0);
    await expectSaved(WHOLE, ON_WHOLE);
    const [joined] = await call<{ items: { notes: string | null }[] }>(
      "get",
      `/v1/sets/${setId}`,
    ).then(({ items }) => items);
    expect(joined!.notes).toBe("Bass out first");
  });

  test("what another window has put on the second part is shown, and J joins it then", async () => {
    await open(SPLIT, ON_PARTS);
    const second = (await itemsOnServer())[1]!.id;
    await call("post", `/v1/sets/${setId}/effects`, {
      setItemId: second,
      kind: "echo",
      startSeconds: 17,
      durationSeconds: 2,
      params: PARAMS.echo,
    });
    await expect(order().locator("[data-effect]")).toHaveCount(ON_PARTS.length);
    await placeCursor(5);
    await press("j");
    await expect(
      said(
        `Could not join ${LOW.title}: another window has put an effect on the second part of ${LOW.title} since. The set is shown as it is there now. Press J again to join.`,
      ),
    ).toBeVisible();
    await expectSaved(SPLIT, [...ON_PARTS, ["echo", 2, 17, 2]]);
    await expect(order().locator("[data-effect]")).toHaveCount(ON_PARTS.length + 1);
    if (process.env.SHOTS !== undefined) {
      await page.screenshot({ path: `${process.env.SHOTS}/join-changed-elsewhere.png` });
    }

    await press("j");
    await expect(said(JOINED)).toBeVisible();
    await expectSaved(WHOLE, [...ON_WHOLE, ["echo", 1, 17, 2]]);
  });

  /* ----------------------------------------------------------- playback -- */

  test("Play goes through a join without a gap, and the deck is told nothing", async () => {
    await open(SPLIT);
    await placeCursor(7);
    await press("j");
    await expectSaved(WHOLE);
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

  test("a song goes on playing while its parts are joined, on either side", async () => {
    for (const from of [6, 11]) {
      await open(SPLIT);
      await placeCursor(from);
      await press("Space");
      await playedPast(from + 1);
      await startMeter(LOW.title);
      await press("j");
      await expect(clips()).toHaveCount(2);
      // From the first part, past where the second came in.
      await playedPast(from + 5);
      const { quietest, told } = await readMeter(LOW.title);
      expect(quietest).toBeGreaterThan(0.8);
      expect(told).toEqual([]);
      await press("Space");
      await expectSaved(WHOLE);
    }
  });

  test("a loop in the second part stays where it is", async () => {
    await open(SPLIT);
    const ends = () =>
      page.evaluate(async (path) => {
        const { usePlayback } = await import(path);
        const { loop } = usePlayback.getState();
        return [loop?.startSeconds, loop?.endSeconds] as [number, number];
      }, PLAYBACK);
    await placeCursor(12);
    await press("i");
    await placeCursor(16);
    await press("o");
    await expect.poll(ends).toEqual([12, 16]);
    await press("j");
    await expectSaved(WHOLE);
    expect(await ends()).toEqual([12, 16]);
  });

  test("Spotify is told nothing when the parts of what it plays are joined", async () => {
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

    await open([
      [STREAMED, null, 10],
      [STREAMED, 10, null],
      [LOW.title, null, null],
    ]);
    // Longer than the window is wide, and zoomed into its middle. A cursor that
    // moves is brought into view.
    await ruler().focus();
    await press("ArrowRight");
    await press("Home");
    await expect(ruler()).toHaveAttribute("aria-valuenow", "0");
    await placeCursor(7);
    await press("Space");
    await expect.poll(() => commands).toHaveLength(1);
    await playedPast(8);
    await press("j");
    await expect(clips()).toHaveCount(2);
    await playedPast(13);
    expect((await transport()).status).toBe("playing");
    expect(commands).toEqual([expect.stringMatching(/^play [67]\d{3}$/)]);
    await press("Space");
    await expect.poll(() => commands.at(-1)).toBe("pause");
  });
});
