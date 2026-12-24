import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type Request,
  type Route,
} from "@playwright/test";

import { AUDIO_TRACKS, CUED_TRACKS, swapInAudioLibrary } from "./fixture-library.js";
import { listenIn } from "./listening.js";

/**
 * What the Timeline snaps to, a loop round a stretch of it, and Delete with a
 * mix selected.
 *
 * Where a drag lands and where a loop goes when the set changes are
 * unit-tested (`lib/timeline-grid-cues.test.ts`, `lib/playback/loop.test.ts`),
 * and so is what is played on every pass (`state/playback-loop.test.ts`). These
 * steps check that the controls, the keys and the ruler reach all of it, and
 * that a loop of files keeps time to the sample, by recording what the page
 * plays.
 *
 * The songs are twenty seconds each at 120 BPM, where a beat is half a second
 * and a bar is two, and there is a mix of one bar from the first into the
 * second. **No request here reaches Spotify**: its player routes are answered
 * by the test.
 */

const ACCOUNT = {
  name: "Round Again",
  email: `e2e-timeline-loop-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const [LOW, HIGH] = AUDIO_TRACKS;
/** Two minutes long, with a grid of its own whose first bar is 0.3 seconds in. */
const [GRIDDED] = CUED_TRACKS;
/** From a streaming library. */
const STREAMED = "Innerbloom";
const PX_PER_SECOND = 8;

const ACTIVE_SET = "/src/lib/active-set.ts";
const PLAYBACK = "/src/state/playback.ts";

const pathOf = (request: Request) => new URL(request.url()).pathname;
const json = (route: Route, body: unknown) =>
  route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

/** What a recording is kept in on the page. */
interface Recorded {
  __heard: { tap: AnalyserNode | null };
  __recorded?: Float32Array[];
  /** How many times a song has been started from memory. */
  __laid: number;
}

/** Counts them. Runs in the page, before any of its scripts. */
function countLaid(): void {
  const recorded = window as unknown as Recorded;
  recorded.__laid = 0;
  const { start } = AudioBufferSourceNode.prototype;
  AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode, ...args) {
    recorded.__laid += 1;
    return start.apply(this, args);
  } as typeof start;
}

test.describe("snapping and looping on the Timeline", () => {
  let context: BrowserContext;
  let page: Page;
  let setId: string;
  let trackIds: ReadonlyMap<string, string>;
  let mixId: string;
  let restoreLibrary: () => void = () => undefined;
  const consoleErrors: string[] = [];
  /** Every edit sent to the server. */
  const sent: string[] = [];

  const order = () => page.getByRole("list", { name: "Running order" });
  const clip = (position: number) =>
    order().getByRole("button", { name: new RegExp(`^Position ${position} of \\d+, `) });
  const ruler = () => page.getByTestId("time-ruler");
  const band = () => page.getByTestId("loop-band");
  const handle = (edge: "start" | "end") => page.getByRole("slider", { name: `Loop ${edge}` });
  const control = () => page.getByRole("group", { name: "Loop" });
  const said = (text: string | RegExp) => page.getByText(text).first();
  const press = (keys: string) => page.keyboard.press(keys);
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

  const xOf = async (seconds: number) =>
    (await ruler().boundingBox())!.x + seconds * PX_PER_SECOND;
  const rulerY = async () => {
    const { y } = (await ruler().boundingBox())!;
    return y + 6;
  };
  const placeCursor = async (seconds: number) =>
    page.mouse.click(await xOf(seconds), await rulerY());
  /** Shift and a drag along the ruler. */
  const drawLoop = async (from: number, until: number, during?: () => Promise<void>) => {
    const y = await rulerY();
    await page.keyboard.down("Shift");
    await page.mouse.move(await xOf(from), y);
    await page.mouse.down();
    await page.mouse.move(await xOf((from + until) / 2), y, { steps: 3 });
    await page.mouse.move(await xOf(until), y, { steps: 3 });
    await during?.();
    await page.mouse.up();
    await page.keyboard.up("Shift");
  };
  const loop = () =>
    page.evaluate(async (path) => {
      const { loop: now } = (await import(path)).usePlayback.getState();
      return now === null
        ? null
        : ([now.startSeconds, now.endSeconds, now.isOn] as [number, number, boolean]);
    }, PLAYBACK);
  const transport = () =>
    page.evaluate(async (path) => {
      const { status, positionSeconds, cursorSeconds } = (
        await import(path)
      ).usePlayback.getState();
      return {
        status: status as string,
        at: positionSeconds as number,
        cursor: cursorSeconds as number,
      };
    }, PLAYBACK);

  const zoomIn = async () => {
    const closer = page.getByRole("button", { name: "Zoom in (+)" });
    await expect(async () => {
      if (await closer.isEnabled()) await closer.click();
      await expect(closer).toBeDisabled({ timeout: 100 });
    }).toPass();
  };
  /** Puts this moment at the left of the view. */
  const scrollTo = (seconds: number) =>
    page.getByTestId("timeline-scroller").evaluate((scroller, x) => {
      scroller.scrollLeft = x;
    }, seconds * PX_PER_SECOND);
  const open = async (titles: readonly string[]) => {
    setId = (await call<{ id: string }>("post", "/v1/sets", { name: "Friday" })).id;
    for (const title of titles) {
      await call("post", `/v1/sets/${setId}/items`, { trackId: trackIds.get(title) });
    }
    await page.evaluate(
      async ([path, id]) => (await import(path)).rememberActiveSet(id),
      [ACTIVE_SET, setId] as const,
    );
    await page.reload();
    await view("Timeline").click();
    await expect(clip(1)).toBeVisible();
    await zoomIn();
    await scrollTo(0);
    sent.length = 0;
  };

  /**
   * Waits until the loop is heard from memory. The first pass or so is the
   * deck's, while its songs are decoded. A pass is laid out while the one
   * before it is on, so with one song more than it has, one of them is.
   */
  const heardFromMemory = (songsInLoop: number) =>
    expect
      .poll(() => page.evaluate(() => (window as unknown as Recorded).__laid), { timeout: 30_000 })
      .toBeGreaterThan(songsInLoop);
  /** Records everything the page plays from now on, sample by sample. */
  const startRecording = () =>
    page.evaluate(async () => {
      const recorded = window as unknown as Recorded;
      const { tap } = recorded.__heard;
      const code = `registerProcessor("recorder", class extends AudioWorkletProcessor {
        process([[left]]) {
          this.port.postMessage(left ? left.slice() : new Float32Array(128));
          return true;
        }
      });`;
      const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
      await tap!.context.audioWorklet.addModule(url);
      const node = new AudioWorkletNode(tap!.context, "recorder", { numberOfOutputs: 0 });
      // One after the other as they come, and not by the worklet's own
      // `currentFrame`: while the page changes the nodes, Chromium can give one
      // block the number of the block before it.
      const kept: Float32Array[] = [];
      recorded.__recorded = kept;
      let isHearing = false;
      node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        if (isHearing) kept.push(data);
        // It is run before it is connected, and that is not the music.
        else isHearing = data.some((sample) => sample !== 0);
      };
      tap!.connect(node);
    });
  /**
   * How far each pass is from the one before it: the largest difference between
   * a sample and the one exactly one loop later, beside the loudest there is.
   * And how quiet it ever got, over 10 ms.
   */
  const readRecording = (loopSeconds: number, passes: number) =>
    page.evaluate(
      ([seconds, count]) => {
        const recorded = window as unknown as Recorded;
        const { sampleRate } = recorded.__heard.tap!.context;
        const blocks = recorded.__recorded!;
        const all = new Float32Array(blocks.length * 128);
        blocks.forEach((block, index) => all.set(block, index * 128));
        const lag = Math.round(seconds! * sampleRate);
        const loudest = all.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0);
        const window10 = Math.round(sampleRate / 100);
        let quietest = 1;
        for (let from = 0; from + window10 <= all.length; from += window10) {
          let peak = 0;
          for (let at = from; at < from + window10; at += 1) peak = Math.max(peak, Math.abs(all[at]!));
          quietest = Math.min(quietest, peak / loudest);
        }
        const differences = Array.from({ length: count! }, (_, pass) => {
          let most = 0;
          for (let at = pass * lag; at < (pass + 1) * lag; at += 1) {
            most = Math.max(most, Math.abs(all[at]! - all[at + lag]!));
          }
          return most / loudest;
        });
        return { quietest, differences };
      },
      [loopSeconds, passes] as const,
    );

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");

    // A context made by hand does not take the config's viewport.
    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await context.addInitScript(listenIn);
    await context.addInitScript(countLaid);
    await context.route(
      /^https:\/\/[a-z0-9.-]*(spotify\.com|scdn\.co|spotifycdn\.com)\//,
      (route) => route.abort(),
    );
    page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("console", (message) => {
      // The browser's own line for the session probe before sign-in.
      if (
        message.type() === "error" &&
        !/401 \(Unauthorized\)/.test(message.text())
      ) {
        consoleErrors.push(message.text());
      }
    });
    page.on("pageerror", (error) => consoleErrors.push(error.message));
    page.on("request", (request) => {
      const path = pathOf(request);
      if (request.method() !== "GET" && /^\/v1\/(sets|transitions)/.test(path)) {
        sent.push(`${request.method()} ${path}`);
      }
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
    restoreLibrary = swapInAudioLibrary(root, [...AUDIO_TRACKS, GRIDDED]);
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
    mixId = mix.id;
    await call("patch", `/v1/transitions/${mixId}`, { bars: 1 });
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

  /** Pictures of what was drawn, for whoever asks for them. */
  const shot = async (name: string) => {
    const folder = process.env["SHOTS"];
    if (folder) await page.screenshot({ path: `${folder}/${name}.png` });
  };

  /* ----------------------------------------------------------- snapping -- */

  const magnet = () => page.getByRole("button", { name: /^Snap to (bars|beats) \(N\)$/ });
  const snapMenu = () => page.getByRole("button", { name: /, what to snap to$/ });
  const cursorAt = async () => (await transport()).cursor;

  test("the magnet snaps to bars, to beats, or to nothing, and keeps to it", async () => {
    await open([GRIDDED.title]);
    await expect(magnet()).toHaveAttribute("aria-pressed", "true");
    await expect(snapMenu()).toHaveAccessibleName("Beats, what to snap to");
    // On the song's own beats, once its grid has been read.
    await expect(async () => {
      await placeCursor(7);
      expect(await cursorAt()).toBeCloseTo(6.8, 3);
    }).toPass();

    await snapMenu().click();
    const choice = (name: string) => page.getByRole("menuitemradio", { name: new RegExp(`^${name}`) });
    await expect(choice("Beats")).toHaveAttribute("aria-checked", "true");
    await choice("Bars").click();
    await expect(said("Snap to bars.")).toBeVisible();
    await expect(snapMenu()).toHaveAccessibleName("Bars, what to snap to");
    await placeCursor(7);
    expect(await cursorAt()).toBeCloseTo(6.3, 3);
    await ruler().focus();
    await press("ArrowRight");
    expect(await cursorAt()).toBeCloseTo(8.3, 3);

    await press("n");
    await expect(said("Snap off.")).toBeVisible();
    await expect(magnet()).toHaveAttribute("aria-pressed", "false");
    await placeCursor(7);
    expect(await cursorAt()).toBeCloseTo(7, 1);
    // With it off the key that frees a drag snaps one.
    await page.keyboard.down("Alt");
    await placeCursor(7);
    await page.keyboard.up("Alt");
    expect(await cursorAt()).toBeCloseTo(6.3, 3);
    await ruler().focus();
    await press("ArrowRight");
    expect(await cursorAt()).toBeCloseTo(6.8, 3);

    // Space plays after a choice made with the pointer, and does not open the menu again.
    await snapMenu().click();
    await choice("Off").click();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await press("Space");
    await expect.poll(async () => (await transport()).status).toBe("playing");
    await press("Space");

    // It is there after a reload, and N goes back to bars.
    await page.reload();
    await view("Timeline").click();
    await expect(magnet()).toHaveAttribute("aria-pressed", "false");
    await clip(1).focus();
    await press("n");
    await expect(said("Snap to bars.")).toBeVisible();
    await expect(magnet()).toHaveAttribute("aria-pressed", "true");
    await snapMenu().click();
    await choice("Beats").click();
    expect(sent).toEqual([]);
  });

  test("a trim lands on a bar, or where it is let go with snapping off", async () => {
    await open([LOW.title, GRIDDED.title]);
    const trimmedTo = async () =>
      (await call<{ items: { outSeconds: number | null }[] }>("get", `/v1/sets/${setId}`)).items[1]!
        .outSeconds;
    const dragEnd = async (seconds: number) => {
      const edge = order().locator("li[data-item]").nth(1).locator('[data-trim-edge="out"]');
      const { x, y, width, height } = (await edge.boundingBox())!;
      const from = x + width / 2;
      await page.mouse.move(from, y + height / 2);
      await page.mouse.down();
      await page.mouse.move(from + seconds * PX_PER_SECOND, y + height / 2, { steps: 5 });
      await page.mouse.up();
    };
    await snapMenu().click();
    await page.getByRole("menuitemradio", { name: /^Bars/ }).click();
    await scrollTo(80);
    // Two minutes, less a little more than two and a half bars.
    await dragEnd(-5.3);
    await expect.poll(trimmedTo).toBeCloseTo(114.3, 3);
    await magnet().click();
    await dragEnd(-1.3);
    await expect.poll(trimmedTo).toBeLessThan(114);
    // A pixel is an eighth of a second, and it is where the pixel was.
    expect(await trimmedTo()).toBeCloseTo(113, 0);
    expect(((await trimmedTo())! - 0.3) % 0.5).not.toBeCloseTo(0, 2);
    await snapMenu().click();
    await page.getByRole("menuitemradio", { name: /^Beats/ }).click();
  });

  /* ------------------------------------------------------ setting a loop -- */

  test("Shift and a drag along the ruler sets a loop, and its handles move it", async () => {
    await open([LOW.title, HIGH.title]);
    await drawLoop(8.1, 14.2, async () => {
      await expect(page.getByTestId("loop-readout")).toHaveText("0:08 to 0:14, 3 bars");
      await shot("drawing");
    });
    expect(await loop()).toEqual([8, 14, true]);
    await expect(said("Loop on, 0:08 to 0:14, 3 bars.")).toBeVisible();
    await expect(control()).toContainText("Loop 0:08 to 0:14");
    await expect(band()).toHaveAttribute("data-on", "true");
    await shot("on");
    // The cursor is left alone, and so is the server.
    expect(await cursorAt()).toBe(0);

    await expect(handle("start")).toHaveAttribute("aria-valuetext", /^0:08/);
    await handle("end").focus();
    await press("ArrowRight");
    await press("ArrowRight");
    expect(await loop()).toEqual([8, 15, true]);
    await expect(handle("end")).toHaveAttribute("aria-valuetext", /^0:15/);
    await shot("focused");
    // The cursor's keys are not what these do.
    expect(await cursorAt()).toBe(0);

    const y = (await handle("start").boundingBox())!;
    await page.mouse.move(y.x + 8, y.y + 8);
    await page.mouse.down();
    await page.mouse.move(y.x + 8 - 3 * PX_PER_SECOND, y.y + 8, { steps: 4 });
    await expect(page.getByTestId("loop-readout")).toContainText("0:05 to 0:15");
    await page.mouse.up();
    expect(await loop()).toEqual([5, 15, true]);

    // Let go of too close to the other end, it is where it was, and says why.
    const end = (await handle("end").boundingBox())!;
    await page.mouse.move(end.x + 4, end.y + 8);
    await page.mouse.down();
    await page.mouse.move(end.x + 4 - 10 * PX_PER_SECOND, end.y + 8, { steps: 4 });
    await expect(page.getByTestId("loop-readout")).toContainText("too short");
    await page.mouse.up();
    await expect(said(/A loop has to be at least a beat long/)).toBeVisible();
    expect(await loop()).toEqual([5, 15, true]);

    // Escape while it is held lets go of it, and on a handle clears the loop.
    await page.mouse.move(end.x + 4, end.y + 8);
    await page.mouse.down();
    await page.mouse.move(end.x + 4 + 5 * PX_PER_SECOND, end.y + 8, { steps: 4 });
    await press("Escape");
    await page.mouse.up();
    expect(await loop()).toEqual([5, 15, true]);
    await handle("start").focus();
    await press("Escape");
    expect(await loop()).toBeNull();
    await expect(band()).toHaveCount(0);
    await expect(control()).toHaveCount(0);
    await expect(ruler()).toBeFocused();
    expect(sent).toEqual([]);
  });

  test("a press with Shift that goes nowhere places the cursor", async () => {
    await open([LOW.title, HIGH.title]);
    await page.keyboard.down("Shift");
    await placeCursor(12);
    await page.keyboard.up("Shift");
    expect(await cursorAt()).toBe(12);
    expect(await loop()).toBeNull();
  });

  test("I and O set it at the cursor, and L turns it on and off", async () => {
    await open([LOW.title, HIGH.title]);
    await ruler().focus();
    await press("l");
    await expect(said(/^There is no loop yet\./)).toBeVisible();
    await placeCursor(10);
    await press("i");
    await expect(said("Loop start at 0:10. Press O where it ends, or choose Loop to here.")).toBeVisible();
    await expect(page.getByTestId("loop-mark")).toBeVisible();
    await shot("mark");
    expect(await loop()).toBeNull();
    await placeCursor(18);
    await press("o");
    expect(await loop()).toEqual([10, 18, true]);
    await expect(page.getByTestId("loop-mark")).toHaveCount(0);

    await press("l");
    await expect(said("Loop off.")).toBeVisible();
    expect(await loop()).toEqual([10, 18, false]);
    await expect(control()).toContainText("Loop 0:10 to 0:18, off");
    await expect(band()).toHaveAttribute("data-on", "false");
    await shot("off");
    // Moved while it is off, it stays off.
    await placeCursor(12);
    await press("i");
    expect(await loop()).toEqual([12, 18, false]);
    // An end that would be before its start is the end of another.
    await placeCursor(4);
    await press("o");
    await expect(said(/^Loop end at 0:04\./)).toBeVisible();
    expect(await loop()).toBeNull();
    await ruler().focus();
    await press("Escape");
    await expect(page.getByTestId("loop-mark")).toHaveCount(0);

    await drawLoop(2, 6);
    await control().getByRole("button", { name: "Clear the loop" }).click();
    expect(await loop()).toBeNull();
    expect(sent).toEqual([]);
  });

  test("clearing it by key in the transport leaves the focus somewhere", async () => {
    const clear = control().getByRole("button", { name: "Clear the loop" });
    await open([LOW.title, HIGH.title]);
    await drawLoop(2, 6);
    await clear.focus();
    await press("Enter");
    await expect(control()).toHaveCount(0);
    await expect(ruler()).toBeFocused();

    // In another view there is no ruler, and the transport is only there to play.
    await drawLoop(2, 6);
    await press("Space");
    await view("Graph").click();
    await clear.focus();
    await press("Enter");
    await expect(control()).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeFocused();
    await page.getByRole("button", { name: "Stop playback" }).click();
    await view("Timeline").click();
  });

  test("one end that is marked goes when the music under it does, and says so", async () => {
    await open([LOW.title, HIGH.title]);
    const mark = page.getByTestId("loop-mark");
    await placeCursor(24);
    await press("i");
    await expect(mark).toBeVisible();
    // An edit after it leaves it on its music.
    await clip(2).focus();
    await press("Shift+ArrowLeft");
    await expect.poll(() => sent.length).toBe(1);
    await expect(mark).toBeVisible();
    // Said a moment after the press, and it would take the place of what the next edit says.
    await expect(said(/^High Road goes out at /)).toBeVisible();
    // One before it does not.
    await clip(1).click();
    await press("Delete");
    await expect(mark).toHaveCount(0);
    await expect(
      said("The loop start is gone, because the music it was on has moved. Set it again."),
    ).toBeVisible();
    await placeCursor(10);
    await press("o");
    expect(await loop()).toBeNull();
    await press("Escape");
  });

  test("it can be set with a finger, from the loop menu", async () => {
    await open([LOW.title, HIGH.title]);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("tab", { name: "Timeline" }).click();
    const finger = await context.newCDPSession(page);
    const tapAt = async (x: number, y: number) => {
      await finger.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await finger.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    const tap = async (target: Locator) => {
      const { x, y, width, height } = (await target.boundingBox())!;
      await tapAt(x + width / 2, y + height / 2);
    };
    const menu = page.getByRole("button", { name: "Loop from or to the cursor" });
    const choose = async (name: string) => {
      await tap(menu);
      // It grows as it opens, and a finger lands where it was aimed.
      const item = page.getByRole("menuitem", { name });
      await item.click({ trial: true });
      await shot(`loop-menu-${name.replaceAll(" ", "-").toLowerCase()}`);
      await tap(item);
      await expect(page.getByRole("menu")).toHaveCount(0);
    };
    const mark = page.getByTestId("loop-mark");

    await tapAt(await xOf(4), await rulerY());
    await choose("Loop from here");
    await expect(said(/^Loop start at 0:04\./)).toBeVisible();
    await expect(mark).toBeVisible();
    await tapAt(await xOf(12), await rulerY());
    await choose("Loop to here");
    expect(await loop()).toEqual([4, 12, true]);
    // Space is for playing, and not for the menu again.
    await press("Space");
    await expect.poll(async () => (await transport()).status).toBe("playing");
    await press("Space");

    // Half a loop can be taken back as well, which is Escape by key.
    await tap(control().getByRole("button", { name: "Clear the loop" }));
    await expect(control()).toHaveCount(0);
    await choose("Loop to here");
    await expect(mark).toBeVisible();
    await choose("Take the loop end away");
    await expect(mark).toHaveCount(0);
    expect(await loop()).toBeNull();

    await finger.detach();
    await page.setViewportSize({ width: 1400, height: 900 });
    expect(sent).toEqual([]);
  });

  test("it goes with the music when the set is edited, and stays with its set", async () => {
    await open([LOW.title, HIGH.title]);
    await drawLoop(22, 26);
    await clip(1).click();
    await press("Delete");
    await expect.poll(loop).toEqual([4, 8, true]);
    await press("ControlOrMeta+z");
    await expect.poll(loop).toEqual([22, 26, true]);
    // Play goes round it from any view, and the strip that comes with it says so.
    await view("Graph").click();
    await expect(control()).toHaveCount(0);
    await page.getByRole("button", { name: "Play set" }).click();
    await expect(control()).toContainText("Loop 0:22 to 0:26");
    await expect.poll(async () => (await transport()).at).toBeGreaterThan(22);
    await page.getByRole("button", { name: "Stop playback" }).click();
    await view("Timeline").click();
    await expect(band()).toBeVisible();
  });

  /* ---------------------------------------------------------- hearing it -- */

  test("a loop of files keeps time to the sample, pass after pass", async () => {
    await open([LOW.title, HIGH.title]);
    await drawLoop(10, 12);
    await ruler().focus();
    await press("Space");
    await expect.poll(async () => (await transport()).at).toBeGreaterThan(10);
    await heardFromMemory(1);
    await startRecording();
    await page.waitForTimeout(12_500);
    const { quietest, differences } = await readRecording(2, 5);
    // Two passes are the same sound two seconds apart, to the sample: one that
    // came round a millisecond late would differ by most of the loudest there is.
    expect(quietest).toBeGreaterThan(0.5);
    for (const difference of differences) expect(difference).toBeLessThan(0.001);
    const { status, at } = await transport();
    expect(status).toBe("playing");
    expect(at).toBeGreaterThanOrEqual(10);
    expect(at).toBeLessThanOrEqual(12);
    await press("Space");
  });

  test("a mix is heard whole on every pass, while the loop is changed under it", async () => {
    await open([LOW.title, HIGH.title]);
    await drawLoop(17.5, 20.5);
    await ruler().focus();
    await press("Space");
    await expect.poll(async () => (await transport()).at).toBeGreaterThan(17.5);
    await heardFromMemory(2);
    await startRecording();
    await page.waitForTimeout(9_300);
    // Off, and it plays on to the end of the set without a gap.
    await press("l");
    await expect.poll(async () => (await transport()).at, { timeout: 10_000 }).toBeGreaterThan(24);
    const { quietest, differences } = await readRecording(3, 2);
    expect(quietest).toBeGreaterThan(0.25);
    // The mix is worked out afresh every 50 ms, and not at the same moments in
    // each pass, so its levels are a little apart. Its songs are not.
    for (const difference of differences) expect(difference).toBeLessThan(0.05);
    await press("Space");
  });

  /* ---------------------------------------------------- Delete on a mix -- */

  const mixBlock = () => order().locator("[data-mix-body]");
  const confirm = () => inspector().getByRole("button", { name: "Confirm remove" });
  const cancel = () => inspector().getByRole("button", { name: "Cancel" });

  test("Delete with a mix selected asks in the inspector, and takes it only after that", async () => {
    await open([LOW.title, HIGH.title]);
    // Reached by keyboard and not selected yet, it says how to.
    await mixBlock().focus();
    await press("Delete");
    await expect(said(/^This mix is not selected\./)).toBeVisible();
    await expect(confirm()).toHaveCount(0);

    await press("Enter");
    await press("Delete");
    await expect(confirm()).toBeVisible();
    await expect(cancel()).toBeFocused();
    await shot("delete");
    // Enter, pressed in a hurry, is Cancel. The focus goes back to the mix.
    await press("Enter");
    await expect(confirm()).toHaveCount(0);
    await expect(mixBlock()).toBeFocused();
    expect(sent).toEqual([]);

    // With the inspector put away it comes back to ask.
    await inspector().getByRole("button", { name: "Hide inspector" }).click();
    await expect(inspector()).toHaveCount(0);
    await mixBlock().click();
    await press("Backspace");
    await expect(cancel()).toBeFocused();
    await press("Tab");
    await expect(confirm()).toBeFocused();
    await press("Enter");
    await expect(said(`Removed the transition from ${LOW.title} to ${HIGH.title}.`)).toBeVisible();
    await expect(page.getByRole("button", { name: /^No transition/ })).toBeFocused();
    await expect.poll(() => sent).toEqual([`DELETE /v1/transitions/${mixId}`]);

    await press("ControlOrMeta+z");
    await expect(mixBlock()).toHaveAccessibleName(/1 bar\b/);
    await expect.poll(() => sent.length).toBeGreaterThan(1);
  });

  test("in a narrow window the answer gives the focus back to the mix, and shows it", async () => {
    await open([LOW.title, HIGH.title]);
    const tab = page.getByRole("tab", { name: "Timeline" });
    for (const width of [390, 900]) {
      // Another width is another layout, with a timeline of its own to wait for.
      await page.setViewportSize({ width, height: 900 });
      if (width === 390) await tab.click();
      else await expect(tab).toHaveCount(0);
      await mixBlock().scrollIntoViewIfNeeded();
      await mixBlock().focus();
      await press("Enter");
      await press("Delete");
      await expect(cancel()).toBeFocused();
      await press("Enter");
      await expect(confirm()).toHaveCount(0);
      await expect(mixBlock()).toBeFocused();
      await expect(mixBlock()).toBeInViewport();
      await shot(`narrow-answer-${width}`);
    }
    await page.setViewportSize({ width: 1400, height: 900 });
    expect(sent).toEqual([]);
  });

  test("Spotify is told to play once a pass, and nothing else", async () => {
    const commands: string[] = [];
    let started = { at: 0, positionMs: 0 };
    const device = { name: "Ada's MacBook", type: "Computer", isActive: true };
    const song = { spotifyId: "e2eInnerbloom", url: "https://open.spotify.com/track/e2eInnerbloom" };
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
    await page.route(/\/v1\/integrations\/spotify\/player\/devices$/, (route) =>
      json(route, { devices: [], defaultRef: null }),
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
        item: { ...song, title: STREAMED, artist: "RUFUS DU SOL", album: null, durationMs: 300_000, artworkUrl: null },
      }),
    );
    await open([STREAMED]);
    await drawLoop(20, 26);
    await expect(said(/has to be at least 10 seconds long, because Spotify/)).toBeVisible();
    expect(await loop()).toBeNull();
    await drawLoop(20, 31);
    await expect(control()).toContainText("Approximate: Spotify takes a moment to jump back.");
    await shot("spotify");
    const [from, until] = (await loop())!;
    await ruler().focus();
    await press("Space");
    await expect.poll(() => commands.length, { timeout: 30_000 }).toBe(3);
    // Each from the loop's start, give or take the step of the clock it was seen
    // in, which the clock has already gone past it by.
    for (const command of commands) {
      const [name, positionMs] = command.split(" ");
      expect(name).toBe("play");
      expect(Number(positionMs) - from * 1000).toBeGreaterThanOrEqual(-1);
      expect(Number(positionMs) - from * 1000).toBeLessThan(250);
    }
    expect((await transport()).at).toBeLessThan(until);
    // Nothing of its own for the loop to say when it is cleared.
    await press("Space");
    await expect.poll(() => commands.length).toBe(4);
    expect(commands[3]).toBe("pause");
  });
});
