import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { CUED_TRACKS, SHAPED_TRACKS, swapInAudioLibrary } from "./fixture-library.js";
import { zoomOf, zoomTo } from "./timeline-zoom.js";
import {
  ACROSS_CLIP,
  BUTTONS_CLIP,
  ENERGY_CLIP,
  HEADER_CLIP,
  LENGTH_CLIP,
  MENU_CLIP,
  READINGS_CLIP,
  WHOLE_LENGTH_CLIP,
  WRAPPED_CLIP,
  bottomRow,
} from "../apps/web/src/lib/timeline-clip-face.js";

/**
 * Zooming a long set far out and back in, and what is on the lanes meanwhile.
 *
 * To be quick enough, a step of a zoom does not draw the words and the buttons
 * on a clip or a mix again unless there is room for others by then
 * (`as-it-was.tsx`). These steps hold it to that word: what is in the window in
 * the middle of a zoom is what is drawn there in full once it is over, and that
 * is what is drawn by a view that has never been zoomed.
 *
 * The songs are as wide as the window at one end of it and a number and a title
 * at the other, so everything a clip has room for comes and goes on the way.
 */

const ACCOUNT = {
  name: "Far out",
  email: `e2e-far-zoom-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const [MARKED, PLAIN] = CUED_TRACKS;
const [SHAPED] = SHAPED_TRACKS;
const UNKNOWN = {
  title: "No Length",
  artist: "Cloud",
  bpm: "120.00",
  key: "10A",
  seconds: 60,
  streaming: true,
  lengthMissing: true,
} as const;
const SONGS = [MARKED, SHAPED!, PLAIN, UNKNOWN] as const;
/** How many times over, for a set of three quarters of an hour. */
const TIMES = 7;

/** From here a clip of the longest songs is nearly as wide as the window. */
const NEAR = 8;
/** Under each of these, a clip has no more room for something. */
const WIDTHS = [
  WHOLE_LENGTH_CLIP,
  BUTTONS_CLIP,
  LENGTH_CLIP,
  HEADER_CLIP,
  ENERGY_CLIP,
  MENU_CLIP,
  ACROSS_CLIP,
  WRAPPED_CLIP,
  READINGS_CLIP,
];
/** The same for a song on Spotify, whose mark takes some of the bottom row. */
const rowAt = (width: number) => JSON.stringify(bottomRow(width, true));
const SPOTIFY_WIDTHS = Array.from({ length: 400 }, (_, at) => at + 1).filter(
  (width) => rowAt(width) !== rowAt(width - 1),
);
/**
 * Where to look on the way out: a pixel under each of those widths, of the long
 * songs and of the short ones. A look in between could miss that one thing went
 * late, because the next that goes has all of the clip drawn again. The one on
 * Spotify is drawn as long as the long ones are.
 */
const LOOKS = [MARKED.seconds, PLAIN.seconds]
  .flatMap((seconds) => WIDTHS.map((width) => (width - 1) / seconds))
  .concat(SPOTIFY_WIDTHS.map((width) => (width - 1) / MARKED.seconds))
  .concat(6.5, 5.3, 4.4)
  // It goes no further out than a little less than this.
  .filter((scale) => scale > 0.5)
  .toSorted((one, other) => other - one);
/** What one step of the wheel is on the way back. */
const STEP = 1.06;

/** What is in the window, as text, and where its hot cues are. */
interface Look {
  /** Read before the zoom can have been taken to be over. */
  readonly isInZoom: boolean;
  readonly toolbar: string;
  /** By the song's place in the set, each with its mix and its effects. */
  readonly songs: Readonly<Record<string, string>>;
  readonly cues: Readonly<Record<string, number>>;
}

test.describe.configure({ mode: "serial" });

test.describe("zooming a long set far out", () => {
  let context: BrowserContext;
  let page: Page;
  let restoreLibrary: () => void = () => undefined;
  const consoleErrors: string[] = [];

  const bodies = () => page.locator("[data-clip-body]");

  async function call<T>(method: "get" | "post" | "patch", path: string, data?: unknown): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }

  /**
   * Turns the wheel this many steps, one a frame, about the middle of the
   * lanes, and looks at them there and then; and again once the zoom is over.
   */
  const turn = (steps: number, factor: number): Promise<{ during: Look; after: Look; widths: number[] }> =>
    page.evaluate(
      async ([count, by]) => {
        const scroller = document.querySelector<HTMLElement>('[data-testid="timeline-scroller"]')!;
        const view = scroller.getBoundingClientRect();
        const frame = () => new Promise(requestAnimationFrame);
        let turned = 0;
        const look = () => {
          const songs: Record<string, string> = {};
          const cues: Record<string, number> = {};
          document.querySelectorAll<HTMLElement>("li[data-item]").forEach((item, at) => {
            const inView = [...item.querySelectorAll("[data-clip-body], [data-mix]")].some((part) => {
              const box = part.getBoundingClientRect();
              return box.right > view.left && box.left < view.right;
            });
            // One that is out of sight is left as it was, in a box of no width.
            if (!inView || item.clientWidth === 0) return;
            for (const cue of item.querySelectorAll<HTMLElement>("[data-cue]")) {
              cues[`${at + 1}: ${cue.dataset.cue}`] = cue.getBoundingClientRect().left;
            }
            const copy = item.cloneNode(true) as HTMLElement;
            // Where it is has just been read. How that is written down differs.
            for (const cue of copy.querySelectorAll<HTMLElement>("[data-cue]")) cue.style.left = "";
            songs[at + 1] = copy.outerHTML;
          });
          return {
            isInZoom: performance.now() - turned < 150,
            toolbar: document.querySelector("[data-timeline-editor]")!.firstElementChild!.outerHTML,
            songs,
            cues,
          };
        };
        for (let step = 0; step < count; step += 1) {
          turned = performance.now();
          scroller.dispatchEvent(
            new WheelEvent("wheel", {
              bubbles: true,
              cancelable: true,
              ctrlKey: true,
              deltaY: -100 * Math.log(by),
              clientX: view.left + view.width / 2,
              clientY: view.top + view.height / 2,
            }),
          );
          await frame();
        }
        const during = look();
        await new Promise((resolve) => setTimeout(resolve, 200));
        await frame();
        await frame();
        const widths = [...document.querySelectorAll("[data-clip-body]")].map(
          (body) => body.getBoundingClientRect().width,
        );
        return { during, after: look(), widths };
      },
      [steps, factor] as const,
    );

  /** The same words, buttons, shapes and lines, and the cues within a pixel. */
  const expectSame = (one: Look, other: Look, when: string) => {
    // Tag by tag, so that what is said of a difference is only the difference.
    const tags = (html: string) => html.split(/(?=<)/);
    expect(tags(one.toolbar), `the toolbar, ${when}`).toEqual(tags(other.toolbar));
    expect(Object.keys(one.songs), when).toEqual(Object.keys(other.songs));
    for (const [at, song] of Object.entries(one.songs)) {
      expect(tags(song), `song ${at}, ${when}`).toEqual(tags(other.songs[at]!));
    }
    expect(Object.keys(one.cues), when).toEqual(Object.keys(other.cues));
    for (const [cue, left] of Object.entries(one.cues)) {
      expect(Math.abs(left - other.cues[cue]!), `cue ${cue}, ${when}`).toBeLessThan(1.1);
    }
  };

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");

    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("console", (message) => {
      // The browser's own line for the session probe before sign-in.
      if (message.type() === "error" && !/401 \(Unauthorized\)/.test(message.text())) {
        consoleErrors.push(message.text());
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

    restoreLibrary = swapInAudioLibrary(root, SONGS);
    await call("post", "/v1/graphs", { name: "Friday's graph" });
    await call("post", "/v1/imports/serato", {});
    const { items: tracks } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    const ids = SONGS.map(({ title }) => tracks.find((track) => track.title === title)!.id);
    const { id: setId } = await call<{ id: string }>("post", "/v1/sets", { name: "Friday" });
    for (let time = 0; time < TIMES; time += 1) {
      for (const [at, trackId] of ids.entries()) {
        const { id: setItemId } = await call<{ id: string }>("post", `/v1/sets/${setId}/items`, {
          trackId,
        });
        // A long one and a short one, on the first of every four songs.
        if (at > 0) continue;
        for (const [startSeconds, durationSeconds] of [
          [2, 40],
          [60.3, 4],
        ]) {
          await call("post", `/v1/sets/${setId}/effects`, {
            setItemId,
            kind: "filter",
            startSeconds,
            durationSeconds,
            params: { mode: "highpass", from: 0, to: 1 },
          });
        }
      }
    }
    // One with a length, one without, and between the other two none at all.
    const { id: mixId } = await call<{ id: string }>("post", "/v1/transitions", {
      fromTrackId: ids[0],
      toTrackId: ids[1],
      technique: "blend",
    });
    await call("patch", `/v1/transitions/${mixId}`, { bars: 16 });
    await call("post", "/v1/transitions", {
      fromTrackId: ids[1],
      toTrackId: ids[2],
      technique: "blend",
    });

    await page.reload();
    await page.getByRole("radio", { name: "Timeline" }).click();
    await expect(bodies()).toHaveCount(SONGS.length * TIMES);
    // Every song's shape has been read that has one, or it would come in later on.
    await zoomTo(page, 2);
    for (const at of [0, 1, 2]) {
      await expect(bodies().nth(at).locator('svg[data-peaks="real"]')).toBeVisible();
    }
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  /** Turns the wheel, and holds what is seen to what is drawn once it is over. */
  const zoomBy = async (steps: number, factor: number) => {
    const { during, after, widths } = await turn(steps, factor);
    expectSame(during, after, `with the first song ${Math.round(widths[0]!)}px wide`);
    return { isInZoom: during.isInZoom, first: widths[0]!, narrowest: Math.min(...widths) };
  };

  test("what is seen on the way out is what is drawn when it is over", async () => {
    // Some thirty zooms, each looked at twice: a slow machine needs its time.
    test.slow();
    // One song is selected, and looks it.
    await zoomTo(page, NEAR);
    const scroller = page.getByTestId("timeline-scroller");
    await scroller.evaluate((element) => (element.scrollLeft = element.scrollWidth / 2));
    await bodies().nth(13).locator("button").first().click();
    await page.mouse.move(5, 5);

    const seen: Awaited<ReturnType<typeof zoomBy>>[] = [];
    for (const scale of LOOKS) {
      const factor = scale / (await zoomOf(page))!;
      seen.push(await zoomBy(3, factor ** (1 / 3)));
      expect(Math.abs(seen.at(-1)!.first - scale * MARKED.seconds)).toBeLessThanOrEqual(1);
    }
    // And as far out as it goes, which the toolbar says.
    seen.push(await zoomBy(3, 0.8));
    expect(seen.at(-1)!.first).toBeGreaterThan(0.5 * 0.8 ** 3 * MARKED.seconds);
    // A slow machine can take until the zoom is over to draw a step of it, but
    // not every time, or this would have compared nothing.
    expect(seen.some(({ isInZoom }) => isInZoom)).toBe(true);
  });

  test("and on the way back in, and all the way out in one go", async () => {
    while ((await zoomBy(8, STEP)).first < NEAR * MARKED.seconds) continue;
    // To clips of a number and a title.
    expect((await zoomBy(60, 1 / STEP)).narrowest).toBeLessThan(40);
  });

  test("and that is what is drawn by a view that has never been zoomed", async () => {
    // Which element is named by which, which has the keyboard, and what order
    // attributes were given and emptied in, are another matter in another view.
    const plain = ({ toolbar, songs, ...rest }: Look): Look => {
      const strip = (html: string) =>
        html
          .replace(/ (id|aria-(labelledby|describedby|controls)|data-focus\w*)="[^"]*"| style=""/g, "")
          .replace(/( [\w:-]+="[^"]*")+/g, (all) => all.match(/ [\w:-]+="[^"]*"/g)!.toSorted().join(""));
      return {
        ...rest,
        toolbar: strip(toolbar),
        songs: Object.fromEntries(Object.entries(songs).map(([at, song]) => [at, strip(song)])),
      };
    };
    // At the last one, in to four clips across the window, and to one.
    for (const steps of [1, 25, 30]) {
      const { after, widths } = await turn(steps, STEP);
      await page.getByRole("radio", { name: "Graph" }).click();
      await expect(bodies()).toHaveCount(0);
      await page.getByRole("radio", { name: "Timeline" }).click();
      await expect(bodies()).toHaveCount(SONGS.length * TIMES);
      await page.mouse.move(5, 5);
      const { after: afresh } = await turn(0, 1);
      expectSame(plain(after), plain(afresh), `with the first song ${Math.round(widths[0]!)}px wide`);
    }
  });

  test("a press in the middle of a zoom ends it, and works with what there is by then", async () => {
    await zoomTo(page, NEAR);
    const pressed = await page.evaluate(async () => {
      const { useWorkspace } = await import("/src/state/workspace.ts" as string);
      const { useTimelineEditor } = await import("/src/state/timeline-editor.ts" as string);
      const scale = (): number =>
        useTimelineEditor.getState().zooms[useWorkspace.getState().setId];
      const scroller = document.querySelector<HTMLElement>('[data-testid="timeline-scroller"]')!;
      const frame = () => new Promise(requestAnimationFrame);
      // While it goes on, a cue is placed by a share of its clip, and then by the pixel.
      const isOver = () =>
        [...document.querySelectorAll<HTMLElement>("[data-cue]")].every(
          (cue) => !cue.style.left.includes("%"),
        );
      // A little out or in, by turns, and again where a slow machine took until
      // the end of the zoom to draw it.
      let turned = 1;
      const zoom = async () => {
        for (let time = 0; time < 20; time += 1) {
          turned = -turned;
          for (let step = 0; step < 3; step += 1) {
            scroller.dispatchEvent(
              new WheelEvent("wheel", {
                bubbles: true,
                cancelable: true,
                ctrlKey: true,
                deltaY: 10 * turned,
              }),
            );
            await frame();
          }
          if (!isOver()) return;
        }
        throw new Error("the zoom was over each time before it was seen");
      };
      const ended: Record<string, boolean> = {};
      for (const press of [
        new KeyboardEvent("keydown", { key: "Control", bubbles: true }),
        new KeyboardEvent("keydown", { key: "F8", bubbles: true }),
        new PointerEvent("pointerdown", { bubbles: true }),
        new PointerEvent("pointerup", { bubbles: true }),
        new MouseEvent("contextmenu", { bubbles: true }),
        new MouseEvent("click", { bubbles: true }),
      ]) {
        await zoom();
        document.body.dispatchEvent(press);
        ended[press instanceof KeyboardEvent ? press.key : press.type] = isOver();
      }
      // The button was drawn at the first step, and is to start from the last.
      await zoom();
      const drawnAt = scale();
      document
        .querySelector<HTMLElement>('[aria-label="Timeline zoom"] button[aria-label^="Zoom in"]')!
        .click();
      return { ended, zoomedIn: scale() / drawnAt };
    });
    expect(pressed.zoomedIn).toBeCloseTo(1.5, 3);
    expect(pressed.ended).toEqual({
      // Held for the wheel to zoom, so it is part of it.
      Control: false,
      F8: true,
      pointerdown: true,
      pointerup: true,
      contextmenu: true,
      click: true,
    });
  });

  test("nothing went wrong on the page", () => {
    expect(consoleErrors).toEqual([]);
  });
});
