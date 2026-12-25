import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";

import { AUDIO_TRACKS, swapInAudioLibrary } from "./fixture-library.js";
import { zoomTo } from "./timeline-zoom.js";

/**
 * Several effects at once on the Timeline: selected with keys and with a box,
 * moved, copied, cut and pasted as one, and undone as one.
 *
 * How far a group goes, what a paste shortens and what it leaves out is
 * unit-tested in `apps/web/src/lib/timeline-group.test.ts`, and how the writes
 * of a group are saved and taken back in `state/set-edits.test.ts`. These steps
 * check that a gesture or a key reaches both: one edit, one step of undo, the
 * keyboard left somewhere useful and something said.
 *
 * Every step opens a set of its own. The songs are twenty seconds each at 120
 * BPM, where a beat is half a second and four pixels.
 */

const ACCOUNT = {
  name: "Several Effects",
  email: `e2e-timeline-multi-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const [LOW, HIGH] = AUDIO_TRACKS;
/** At 122 BPM, from a streaming library. */
const STREAMED = "Innerbloom";
const PX_PER_SECOND = 8;

const EFFECTS = /^\/v1\/sets\/[^/]+\/effects$/;
const EFFECT = /^\/v1\/sets\/[^/]+\/effects\/[^/]+$/;
const SET_ITEM = /^\/v1\/sets\/[^/]+\/items\/[^/]+$/;

const ACTIVE_SET = "/src/lib/active-set.ts";
const WORKSPACE = "/src/state/workspace.ts";
const PLAYBACK = "/src/state/playback.ts";

const pathOf = (request: Request) => new URL(request.url()).pathname;

/** What an effect is, in the few words these steps go by: kind, position of its song, start, length. */
type Placed = readonly [kind: string, position: number, start: number, length: number];

const PARAMS = {
  filter: { mode: "highpass", from: 0, to: 1 },
  echo: { beats: 0.5, feedback: 0.5, mix: 0.5 },
  reverb: { mix: 0.35, decaySeconds: 2.5 },
} as const;
type Kind = keyof typeof PARAMS;

test.describe("several effects on the Timeline", () => {
  let context: BrowserContext;
  let page: Page;
  let setId: string;
  let trackIds: ReadonlyMap<string, string>;
  let restoreLibrary: () => void = () => undefined;
  const consoleErrors: string[] = [];
  /** Every edit sent, by its method, so a gesture can be held to what it is. */
  const sent: string[] = [];

  const order = () => page.getByRole("list", { name: "Running order" });
  const clip = (position: number) =>
    order().getByRole("button", { name: new RegExp(`^Position ${position} of \\d+, `) });
  const itemAt = (position: number) => order().locator("li[data-item]").nth(position - 1);
  /** An effect's own button, by its kind and the position of its song. */
  const effect = (kind: Kind, position: number) =>
    itemAt(position).locator(`[data-kind="${kind}"] [data-effect-body]`);
  const selected = () => order().locator('[data-effect-body][aria-current="true"]');
  const lane = (deck: "a" | "b") => page.locator(`[data-lane="effects-${deck}"]`);
  const ruler = () => page.getByTestId("time-ruler");
  const readout = () => page.getByTestId("effect-readout");
  const box = () => page.getByTestId("selection-box");
  /** What a reader heard: every message there is, one of which is the last. */
  const said = (text: string | RegExp) => page.getByText(text).first();
  /** What a reader is told of the selection, which no message on screen repeats. */
  const heard = () => page.getByTestId("selection-status");
  const press = (keys: string) => page.keyboard.press(keys);
  const menuItem = (text: string) =>
    page.getByRole("menuitem", { name: new RegExp(`^${text}`) });
  const inspector = () =>
    page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Inspector", exact: true }) });

  async function call<T>(
    method: "get" | "post" | "patch",
    path: string,
    data?: unknown,
  ): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }

  interface Row {
    readonly kind: string;
    readonly setItemId: string;
    readonly startSeconds: number;
    readonly durationSeconds: number;
  }
  const itemIds = async () =>
    (await call<{ items: { id: string }[] }>("get", `/v1/sets/${setId}`)).items.map(
      ({ id }) => id,
    );
  const inOrder = (rows: readonly Row[], ids: readonly string[]): Placed[] =>
    rows
      .map(
        (row): Placed => [
          row.kind,
          ids.indexOf(row.setItemId) + 1,
          row.startSeconds,
          row.durationSeconds,
        ],
      )
      .toSorted((one, two) => one[1] - two[1] || one[2] - two[2] || one[0].localeCompare(two[0]));
  const onServer = async (): Promise<Placed[]> => {
    const answer = await call<Row[] | { items: Row[] }>("get", `/v1/sets/${setId}/effects`);
    return inOrder("items" in answer ? answer.items : answer, await itemIds());
  };
  /** The effects are these, on screen and on the server, and nothing is waiting. */
  const expectEffects = async (...expected: readonly Placed[]) => {
    const wanted = expected.toSorted(
      (one, two) => one[1] - two[1] || one[2] - two[2] || one[0].localeCompare(two[0]),
    );
    const ids = await itemIds();
    const shown = () =>
      page.evaluate(async (path) => {
        const { useSetEffects } = await import(path);
        return useSetEffects.getState().effects as Row[];
      }, "/src/state/set-effects.ts");
    await expect.poll(async () => inOrder(await shown(), ids)).toEqual(wanted);
    await expect.poll(onServer).toEqual(wanted);
  };

  const centreOf = async (target: Locator) => {
    const at = (await target.boundingBox())!;
    return { x: at.x + at.width / 2, y: at.y + at.height / 2 };
  };
  /** The point this many seconds into the set, halfway down something. */
  const pointAt = async (seconds: number, level: Locator) => {
    const across = (await ruler().boundingBox())!;
    const down = (await level.boundingBox())!;
    return { x: across.x + seconds * PX_PER_SECOND, y: down.y + down.height / 2 };
  };
  /** Takes hold here, carries it this many seconds along, and leaves it held. */
  const pull = async (target: Locator, seconds: number) => {
    const from = await centreOf(target);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + seconds * PX_PER_SECOND, from.y, { steps: 6 });
  };
  const placeCursor = async (seconds: number) => {
    const { x, y } = await pointAt(seconds, ruler());
    await page.mouse.click(x, y);
  };
  /** The library's text field, which is behind a button until it is wanted. */
  const openSearch = async () => {
    const field = page.getByRole("searchbox", { name: /^search tracks/i });
    if (!(await field.isVisible())) {
      await page.getByRole("button", { name: "Search tracks" }).click();
    }
    await expect(field).toBeVisible();
    return field;
  };
  const selectBoth = async (...targets: readonly Locator[]) => {
    await targets[0]!.click();
    for (const target of targets.slice(1)) await target.click({ modifiers: ["Shift"] });
    await expect(selected()).toHaveCount(targets.length);
  };

  const zoomIn = () => zoomTo(page, PX_PER_SECOND);
  const makeSet = async (
    name: string,
    titles: readonly string[],
    effects: readonly Placed[] = [],
  ) => {
    setId = (await call<{ id: string }>("post", "/v1/sets", { name })).id;
    const ids: string[] = [];
    for (const title of titles) {
      const item = await call<{ id: string }>("post", `/v1/sets/${setId}/items`, {
        trackId: trackIds.get(title),
      });
      ids.push(item.id);
    }
    for (const [kind, position, startSeconds, durationSeconds] of effects) {
      await call("post", `/v1/sets/${setId}/effects`, {
        setItemId: ids[position - 1],
        kind,
        startSeconds,
        durationSeconds,
        params: PARAMS[kind as Kind],
      });
    }
  };
  const openTimeline = async () => {
    await page.evaluate(
      async ([path, id]) => (await import(path)).rememberActiveSet(id),
      [ACTIVE_SET, setId] as const,
    );
    await page.reload();
    await page.getByRole("radio", { name: "Timeline" }).click();
    await expect(clip(1)).toBeVisible();
    await zoomIn();
    sent.length = 0;
  };
  const open = async (titles: readonly string[], effects: readonly Placed[]) => {
    await makeSet("Friday", titles, effects);
    await openTimeline();
    await expect(order().locator("[data-effect]")).toHaveCount(effects.length);
  };

  /** Two on the first song and one on the second, with room between them. */
  const THREE: readonly Placed[] = [
    ["filter", 1, 2, 3],
    ["echo", 1, 8, 4],
    ["reverb", 2, 4, 4],
  ];
  const openThree = () => open([LOW.title, HIGH.title], THREE);

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");

    // A context made by hand does not take the config's viewport.
    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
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
      if (request.method() === "GET") return;
      if (EFFECTS.test(pathOf(request)) || EFFECT.test(pathOf(request))) {
        sent.push(request.method());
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
    restoreLibrary = swapInAudioLibrary(root);
    await call("post", "/v1/imports/serato", {});
    const { items: tracks } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    trackIds = new Map(tracks.map((track) => [track.title, track.id]));
  });

  test.afterEach(async () => {
    // However a step ended, the next one starts with nothing in hand.
    await page.mouse.up();
    await page.unrouteAll({ behavior: "ignoreErrors" });
    expect(consoleErrors.splice(0)).toEqual([]);
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  /* ---------------------------------------------------------- selecting -- */

  test("Shift or Cmd/Ctrl with a click adds an effect to the selection and takes it out", async () => {
    await openThree();
    await effect("filter", 1).click();
    await expect(selected()).toHaveCount(1);
    await expect(inspector().getByRole("button", { name: "Remove effect" })).toBeVisible();

    await effect("reverb", 2).click({ modifiers: ["Shift"] });
    await expect(heard()).toHaveText("2 effects selected.");
    await effect("echo", 1).click({ modifiers: ["ControlOrMeta"] });
    await expect(heard()).toHaveText("3 effects selected.");
    await expect(page.getByText("3 effects selected.")).toHaveCount(1);
    await expect(selected()).toHaveCount(3);
    await expect(inspector().getByRole("heading", { name: "3 effects selected" })).toBeVisible();
    await expect(inspector()).toContainText(LOW.title);
    await expect(inspector()).toContainText(HIGH.title);

    await effect("filter", 1).click({ modifiers: ["Shift"] });
    await expect(selected()).toHaveCount(2);
    await expect(inspector().getByRole("heading", { name: "2 effects selected" })).toBeVisible();

    // A plain click is one again, and shows what it always did.
    await effect("echo", 1).click();
    await expect(selected()).toHaveCount(1);
    await expect(inspector().getByRole("button", { name: "Remove effect" })).toBeVisible();

    // With the keys: Shift+Enter on the one with the focus, and Escape for none.
    await effect("reverb", 2).focus();
    await press("Shift+Enter");
    await expect(selected()).toHaveCount(2);
    await press("Escape");
    await expect(selected()).toHaveCount(0);
    await expect(heard()).toHaveText("No effects selected.");
    expect(sent).toEqual([]);
  });

  test("a box over the empty part of an effects lane selects what it touches", async () => {
    await openThree();
    // Below deck A's effects and past its song, down over both decks' lanes.
    const from = await pointAt(26, lane("a"));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await expect(box()).toHaveCount(0);
    const to = await pointAt(9, lane("a"));
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await expect(box()).toBeVisible();
    // Lit as it is drawn, and only what it is over.
    await expect(selected()).toHaveCount(1);
    await expect(effect("echo", 1)).toHaveAttribute("aria-current", "true");
    const further = await pointAt(3, lane("b"));
    await page.mouse.move(further.x, further.y, { steps: 5 });
    await expect(selected()).toHaveCount(3);
    await page.mouse.up();
    await expect(box()).toHaveCount(0);
    await expect(heard()).toHaveText("3 effects selected.");
    await expect(selected()).toHaveCount(3);
    // The keyboard is with them, and no song has moved or been selected.
    await expect(order().locator("[data-effect-body]:focus")).toHaveCount(1);
    await expect(order().locator('[aria-current="true"]')).toHaveCount(3);

    // Escape with a box in hand leaves everything as it was.
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await expect(selected()).toHaveCount(1);
    await press("Escape");
    await expect(box()).toHaveCount(0);
    await expect(selected()).toHaveCount(3);
    await page.mouse.up();
    await expect(selected()).toHaveCount(3);

    // With Shift it adds to what is there, and over nothing it lets go.
    await effect("reverb", 2).click();
    await page.keyboard.down("Shift");
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await expect(selected()).toHaveCount(2);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 40, from.y, { steps: 3 });
    await page.mouse.up();
    await expect(selected()).toHaveCount(0);
    expect(sent).toEqual([]);
  });

  test("a box counts what is there when it is let go, and not what an undo took away", async () => {
    await openThree();
    await selectBoth(effect("filter", 1), effect("echo", 1));
    await press("ControlOrMeta+d");
    const onFirst = itemAt(1).locator("[data-effect-body]");
    await expect(onFirst).toHaveCount(4);

    const from = await pointAt(26, lane("a"));
    const to = await pointAt(1, lane("a"));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await expect(box()).toBeVisible();
    await expect(selected()).toHaveCount(4);
    await press("ControlOrMeta+z");
    await expect(onFirst).toHaveCount(2);
    await page.mouse.up();
    await expect(box()).toHaveCount(0);
    await expect(selected()).toHaveCount(2);
    await expect(heard()).toHaveText("2 effects selected.");
    await expectEffects(...THREE);
  });

  test("a press on a song, a mix or an effect never starts a box", async () => {
    await openThree();
    for (const target of [clip(1), effect("filter", 1)]) {
      await pull(target, 1.4);
      await expect(box()).toHaveCount(0);
      await press("Escape");
      await page.mouse.up();
    }
    await expectEffects(...THREE);
    expect(sent).toEqual([]);
  });

  test("Cmd/Ctrl+A is the selected song's effects, and then the whole set's", async () => {
    await openThree();
    await clip(1).click();
    await press("ControlOrMeta+a");
    await expect(heard()).toHaveText("2 effects selected.");
    await expect(selected()).toHaveCount(2);
    await expect(itemAt(1).locator('[data-effect-body][aria-current="true"]')).toHaveCount(2);
    await press("ControlOrMeta+a");
    await expect(selected()).toHaveCount(3);

    // With no song selected it is every one straight away.
    await press("Escape");
    await expect(selected()).toHaveCount(0);
    await press("ControlOrMeta+a");
    await expect(selected()).toHaveCount(3);

    // In a text field it is the text, and the effects are left alone.
    await press("Escape");
    const search = await openSearch();
    await search.fill("low");
    await press("ControlOrMeta+a");
    await expect(selected()).toHaveCount(0);
    expect(
      await search.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd]),
    ).toEqual([0, 3]);
    await search.fill("");
  });

  /* ------------------------------------------------------------- acting -- */

  test("one that is dragged takes the others with it, as one step to undo", async () => {
    await openThree();
    await selectBoth(effect("filter", 1), effect("echo", 1), effect("reverb", 2));
    // Off the beat by a tenth or so, to see the one in hand pulled on.
    await pull(effect("filter", 1), 3.1);
    await expect(readout()).toHaveText(/^0:05/);
    await expect(effect("echo", 1)).toHaveAccessibleName(/at 0:11/);
    await expect(effect("reverb", 2)).toHaveAccessibleName(/at 0:07/);
    expect(sent).toEqual([]);
    await page.mouse.up();
    await expectEffects(["filter", 1, 5, 3], ["echo", 1, 11, 4], ["reverb", 2, 7, 4]);
    expect(sent).toEqual(["PATCH", "PATCH", "PATCH"]);
    await expect(selected()).toHaveCount(3);
    await expect(said(/^3 effects moved\. Filter on Low Road: 0:05/)).toBeAttached();

    await press("ControlOrMeta+z");
    await expectEffects(...THREE);
    await press("ControlOrMeta+Shift+z");
    await expectEffects(["filter", 1, 5, 3], ["echo", 1, 11, 4], ["reverb", 2, 7, 4]);
    await press("ControlOrMeta+z");
    await expectEffects(...THREE);
  });

  test("they stop together where the first of them comes to the end of its song", async () => {
    await openThree();
    await selectBoth(effect("filter", 1), effect("echo", 1), effect("reverb", 2));
    // Echo is the one with the least room: it ends at 12 of 20 seconds.
    await pull(effect("reverb", 2), 11);
    await expect(readout()).toHaveText(/^0:12/);
    await page.mouse.up();
    await expectEffects(["filter", 1, 10, 3], ["echo", 1, 16, 4], ["reverb", 2, 12, 4]);

    // Alt places them between the beats.
    await pull(effect("reverb", 2), -2.2);
    await page.keyboard.down("Alt");
    const { x, y } = await pointAt(20 + 12 + 2 - 2.25, effect("reverb", 2));
    await page.mouse.move(x, y);
    await page.mouse.up();
    await page.keyboard.up("Alt");
    await expect
      .poll(async () => (await onServer()).map(([, , start]) => start % 0.5 === 0))
      .toEqual([false, false, false]);
    const [filter, echo, reverb] = (await onServer()).map(([, , start]) => start);
    expect(echo! - filter!).toBeCloseTo(6, 3);
    expect(reverb! - filter!).toBeCloseTo(2, 3);
  });

  test("Escape puts the whole group back where it was", async () => {
    await openThree();
    await selectBoth(effect("filter", 1), effect("echo", 1));
    await pull(effect("filter", 1), 2);
    await expect(effect("echo", 1)).toHaveAccessibleName(/at 0:10/);
    await press("Escape");
    await expect(effect("echo", 1)).toHaveAccessibleName(/at 0:08/);
    await page.mouse.up();
    await expectEffects(...THREE);
    expect(sent).toEqual([]);
    await expect(selected()).toHaveCount(2);
  });

  test("the arrow keys, Delete and Cmd/Ctrl+D are for all of them, a step each", async () => {
    await openThree();
    await selectBoth(effect("filter", 1), effect("echo", 1), effect("reverb", 2));
    await press("ArrowRight");
    await expectEffects(["filter", 1, 2.5, 3], ["echo", 1, 8.5, 4], ["reverb", 2, 4.5, 4]);
    await press("ControlOrMeta+z");
    await expectEffects(...THREE);

    // Straight after each song's own, with the same spaces between them.
    await press("ControlOrMeta+d");
    await expect(said("3 effects duplicated.")).toBeAttached();
    const copies: readonly Placed[] = [
      ["filter", 1, 12, 3],
      ["echo", 1, 18, 2],
      ["reverb", 2, 8, 4],
    ];
    await expectEffects(...THREE, ...copies);
    // The copies are what is selected, for what is done next.
    await expect(selected()).toHaveCount(3);
    await press("Delete");
    await expect(said("3 effects removed.")).toBeAttached();
    await expectEffects(...THREE);
    await expect(clip(1)).toBeFocused();

    await press("ControlOrMeta+z");
    await expectEffects(...THREE, ...copies);
    await press("ControlOrMeta+z");
    await expectEffects(...THREE);
  });

  test("the menu acts on all of them, and on one alone where it is not selected", async () => {
    await openThree();
    await selectBoth(effect("filter", 1), effect("echo", 1));
    await effect("echo", 1).click({ button: "right" });
    await expect(page.getByRole("menu", { name: "Actions for 2 effects" })).toBeVisible();
    for (const text of ["Copy 2 effects", "Cut 2 effects", "Duplicate 2 effects"]) {
      await expect(menuItem(text)).toBeVisible();
    }
    // There is no one length to change.
    await expect(menuItem("Make a beat longer")).toHaveCount(0);
    await menuItem(`Move to ${HIGH.title}`).click();
    await expectEffects(["filter", 2, 2, 3], ["echo", 2, 8, 4], ["reverb", 2, 4, 4]);
    await expect(said(`2 effects moved to ${HIGH.title}.`)).toBeAttached();
    await expect(effect("echo", 2)).toBeFocused();
    await press("ControlOrMeta+z");
    await expectEffects(...THREE);

    await effect("reverb", 2).click({ button: "right" });
    await expect(menuItem("Make a beat longer")).toBeVisible();
    await menuItem("Remove").click();
    await expectEffects(["filter", 1, 2, 3], ["echo", 1, 8, 4]);
  });

  test("the inspector does it to all of them, and hands the keyboard on", async () => {
    await openThree();
    await selectBoth(effect("filter", 1), effect("echo", 1));
    const button = (name: string) => inspector().getByRole("button", { name, exact: true });
    await button("Duplicate").click();
    await expectEffects(...THREE, ["filter", 1, 12, 3], ["echo", 1, 18, 2]);
    await press("ControlOrMeta+z");
    await expectEffects(...THREE);

    await selectBoth(effect("filter", 1), effect("echo", 1));
    await button("Remove 2 effects").focus();
    await press("Enter");
    await expectEffects(["reverb", 2, 4, 4]);
    // The panel has gone with them.
    await expect(clip(1)).toBeFocused();
    await press("ControlOrMeta+z");
    await expectEffects(...THREE);
  });

  test("one refused write takes the whole group back, and says so", async () => {
    await openThree();
    await selectBoth(effect("filter", 1), effect("echo", 1), effect("reverb", 2));
    let isRefused = false;
    await page.route(
      (url) => EFFECT.test(url.pathname),
      (route) => {
        if (isRefused || route.request().method() !== "PATCH") return route.fallback();
        isRefused = true;
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "INTERNAL", message: "The server said no." } }),
        });
      },
    );
    await press("ArrowRight");
    await expect(
      page.getByText(/^Could not move 3 effects, so all of them are back where they were\./).first(),
    ).toBeVisible();
    await expectEffects(...THREE);
  });

  /* ------------------------------------------------- copying and pasting -- */

  test("a copy is pasted at the cursor, on one song after another", async () => {
    await openThree();
    await selectBoth(effect("filter", 1), effect("echo", 1));
    await press("ControlOrMeta+c");
    await expect(said("2 effects copied.")).toBeAttached();
    expect(sent).toEqual([]);

    // The cursor's keys have the focus after a press on the ruler.
    await placeCursor(20 + 6);
    await press("ControlOrMeta+v");
    await expect(said(`2 effects pasted on ${HIGH.title} at 0:06.`)).toBeAttached();
    const first: readonly Placed[] = [
      ["filter", 2, 6, 3],
      ["echo", 2, 12, 4],
    ];
    await expectEffects(...THREE, ...first);
    await expect(selected()).toHaveCount(2);

    // Again, on the other song, where one is cut short and one is left out.
    await placeCursor(13);
    await press("ControlOrMeta+v");
    const second: readonly Placed[] = [
      ["filter", 1, 13, 3],
      ["echo", 1, 19, 1],
    ];
    await expect(said(/^2 effects pasted on Low Road at 0:13\. 1 cut short/)).toBeAttached();
    await expectEffects(...THREE, ...first, ...second);
    await placeCursor(18);
    await press("ControlOrMeta+v");
    await expect(said(/^1 of 2 effects pasted on Low Road at 0:18\./)).toBeAttached();
    await expect(said(/1 left out: the song has gone out by then\./)).toBeAttached();
    await expectEffects(...THREE, ...first, ...second, ["filter", 1, 18, 2]);

    // A step of undo for each paste.
    await press("ControlOrMeta+z");
    await expectEffects(...THREE, ...first, ...second);
    await press("ControlOrMeta+z");
    await expectEffects(...THREE, ...first);
    await press("ControlOrMeta+z");
    await expectEffects(...THREE);
  });

  test("a cut takes them away as one step, and they are pasted elsewhere", async () => {
    await openThree();
    await selectBoth(effect("filter", 1), effect("echo", 1));
    await press("ControlOrMeta+x");
    await expect(said(`2 effects cut from ${LOW.title}.`)).toBeAttached();
    await expectEffects(["reverb", 2, 4, 4]);
    await expect(clip(1)).toBeFocused();
    await placeCursor(28);
    await press("ControlOrMeta+v");
    await expectEffects(["reverb", 2, 4, 4], ["filter", 2, 8, 3], ["echo", 2, 14, 4]);
    await press("ControlOrMeta+z");
    await expectEffects(["reverb", 2, 4, 4]);
    await press("ControlOrMeta+z");
    await expectEffects(...THREE);
  });

  test("the clip's menu pastes them, once there is something to paste", async () => {
    await openThree();
    await clip(2).click({ button: "right" });
    await expect(menuItem("Add an effect")).toBeVisible();
    await expect(menuItem("Paste effects here")).toHaveCount(0);
    await press("Escape");

    // Nothing to paste is said, and is not an edit.
    await clip(1).click();
    await press("ControlOrMeta+v");
    await expect(said(/^There is nothing to paste yet/)).toBeAttached();
    await press("ControlOrMeta+c");
    await expect(said("Select an effect first, then copy it.")).toBeAttached();

    await effect("filter", 1).click();
    await press("ControlOrMeta+c");
    await expect(said("Filter copied.")).toBeAttached();
    // The cursor is on the first song, so the second has it where it comes in.
    await placeCursor(5);
    await clip(2).click({ button: "right" });
    await menuItem("Paste effects here").click();
    await expectEffects(...THREE, ["filter", 2, 0, 3]);
    await expect(selected()).toBeFocused();
  });

  test("what was copied is there in another set, and on a song that streams", async () => {
    await makeSet("Saturday", [HIGH.title, STREAMED]);
    const saturday = setId;
    await openThree();
    await selectBoth(effect("filter", 1), effect("echo", 1));
    await press("ControlOrMeta+c");

    // As the DJ does it, in the same visit: no page is loaded again.
    await page.getByRole("button", { name: "Friday — switch set" }).click();
    await page.getByRole("menuitemradio", { name: /^Saturday/ }).click();
    await expect(page.getByRole("button", { name: "Saturday — switch set" })).toBeVisible();
    setId = saturday;
    await expect(clip(2)).toHaveAccessibleName(new RegExp(STREAMED));
    await zoomIn();
    // Closer up it is the middle of the long song that is on screen.
    await page.getByTestId("timeline-scroller").evaluate((element) => (element.scrollLeft = 0));
    await placeCursor(25);
    await press("ControlOrMeta+v");
    // On the beat of a song at 122 BPM, as the cursor is.
    await expectEffects(["filter", 2, 4.918, 3], ["echo", 2, 10.918, 4]);
    await expect(said(/^2 effects pasted on Innerbloom at 0:04\.9\. Planned only/)).toBeAttached();
    await expect(itemAt(2).locator('[data-planned="true"]')).toHaveCount(2);
    await expect(inspector()).toContainText("All of them are planned only");
  });

  test("text is copied and pasted as text, in a field and on the page", async () => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openThree();
    await effect("filter", 1).click();
    await press("ControlOrMeta+c");
    // The browser's clipboard is never touched for an effect.
    await page.evaluate(() => navigator.clipboard.writeText("from another app"));
    await press("ControlOrMeta+c");
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
    expect(await clipboard()).toBe("from another app");

    const search = await openSearch();
    await search.click();
    await press("ControlOrMeta+v");
    await expect(search).toHaveValue("from another app");
    await press("ControlOrMeta+a");
    await press("ControlOrMeta+x");
    await expect(search).toHaveValue("");
    await expectEffects(...THREE);

    // Text selected on the page is the browser's to copy, also from here.
    await clip(1).focus();
    await page.evaluate(() => {
      const heading = [...document.querySelectorAll("h2, h3")].find(
        ({ textContent }) => textContent === "Inspector",
      )!;
      window.getSelection()!.selectAllChildren(heading);
    });
    await press("ControlOrMeta+c");
    expect((await clipboard()).toLowerCase()).toBe("inspector");
    // A press on an effect is about the effect again.
    await effect("reverb", 2).click();
    await press("ControlOrMeta+c");
    await expect(said("Reverb copied.")).toBeAttached();
    expect((await clipboard()).toLowerCase()).toBe("inspector");
  });

  /* -------------------------------------------------------- small faults -- */

  test("the ruler, the cursor and the transport name one time and one song", async () => {
    await open([LOW.title, HIGH.title], []);
    const { x, y } = await pointAt(19.8, ruler());
    await page.keyboard.down("Alt");
    await page.mouse.click(x, y);
    await page.keyboard.up("Alt");
    const text = (await ruler().getAttribute("aria-valuetext"))!;
    expect(text).toMatch(/^0:19\.\d, in Low Road$/);
    const [time] = text.split(",");
    await expect(page.getByTestId("timeline-cursor")).toHaveText(time!);
    await expect(page.getByRole("region", { name: "Playback" })).toContainText(time!);

    // At a join it is the song that comes in there, in all of them.
    await placeCursor(20);
    await expect(ruler()).toHaveAttribute("aria-valuetext", `0:20, in ${HIGH.title}`);
  });

  test("End puts the cursor at the length the set is said to have", async () => {
    await makeSet("Friday", [LOW.title, HIGH.title]);
    await openTimeline();
    // As songs are once they have been played: hardly ever a round length.
    await page.evaluate(async (path) => {
      const { useWorkspace } = await import(path);
      useWorkspace.setState(({ tracks }: { tracks: object[] }) => ({
        tracks: tracks.map((track) => ({ ...track, durationSeconds: 19.86 })),
      }));
    }, WORKSPACE);
    const total = page.getByTestId("set-total");
    await expect(total).toContainText("0:40");
    await ruler().focus();
    await press("End");
    await expect(page.getByTestId("timeline-cursor")).toHaveText("0:40");
    await expect(ruler()).toHaveAttribute("aria-valuetext", /^0:40/);
    const at = await page.evaluate(
      async (path) => (await import(path)).usePlayback.getState().cursorSeconds as number,
      PLAYBACK,
    );
    expect(at).toBeCloseTo(39.72, 2);
  });

  test("of two copies of a song only one that was picked is the current one", async () => {
    await open([LOW.title, HIGH.title, LOW.title], []);
    const current = order().locator('[data-clip-body] button[aria-current="true"]');
    await page
      .getByRole("grid", { name: "Tracks" })
      .getByRole("row", { name: new RegExp(`^${LOW.title} by`) })
      .click();
    await expect(inspector()).toContainText(LOW.title);
    await expect(current).toHaveCount(0);
    await clip(3).click();
    await expect(current).toHaveCount(1);
    await expect(clip(3)).toHaveAttribute("aria-current", "true");
    // The only copy of a song is the one that is meant.
    await page
      .getByRole("grid", { name: "Tracks" })
      .getByRole("row", { name: new RegExp(`^${HIGH.title} by`) })
      .click();
    await expect(clip(2)).toHaveAttribute("aria-current", "true");
  });

  test("Remove from the set in the inspector goes on to the next clip", async () => {
    await open([LOW.title, HIGH.title, LOW.title], []);
    const remove = inspector().getByRole("button", { name: "Remove from the set" });
    const removeWithKey = async () => {
      const gone = page.waitForResponse(
        (response) =>
          response.request().method() === "DELETE" &&
          SET_ITEM.test(pathOf(response.request())) &&
          response.ok(),
      );
      await remove.focus();
      await press("Enter");
      await gone;
    };
    // One of two copies of a song.
    await clip(1).click();
    await removeWithKey();
    await expect(clip(1)).toHaveAccessibleName(new RegExp(HIGH.title));
    await expect(clip(1)).toBeFocused();
    // The last clip has only the one before it.
    await clip(2).click();
    await removeWithKey();
    await expect(clip(1)).toBeFocused();
    await clip(1).click();
    await removeWithKey();
    await expect(page.getByRole("group", { name: "No tracks in this set" })).toBeFocused();
  });

  test("a click on a time field that has the focus selects the time in it", async () => {
    await open([LOW.title, HIGH.title], []);
    await clip(1).click();
    const comesIn = inspector().getByRole("textbox", { name: "Comes in at" });
    await comesIn.click();
    await page.keyboard.type("0:02");
    await press("Enter");
    await expect(comesIn).toHaveValue("0:02");
    // It has the focus still.
    await expect(comesIn).toBeFocused();
    await comesIn.click();
    await page.keyboard.type("0:04");
    await press("Enter");
    await expect(comesIn).toHaveValue("0:04");
    await expect(inspector().getByRole("alert")).toHaveCount(0);
  });
});
