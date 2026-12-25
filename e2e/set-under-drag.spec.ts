import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";

/**
 * A set that changes while something is done to it.
 *
 * What an answer does to the edits that wait for it is unit-tested in
 * `apps/web/src/state/set-edits.test.ts`, and the cards that say so in
 * `state/taken-back.test.ts`. These steps check that a song that is held is the
 * one that is moved, however the order changes under the pointer, and that the
 * DJ can read which edits are gone. The server is the real one, with its answers
 * held back on the way, and another window is a request of the test's own.
 */

const ACCOUNT = {
  name: "Busy Hands",
  email: `e2e-under-drag-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const SONGS = ["Strobe", "Opus", "Innerbloom"] as const;
const [STROBE, OPUS, INNERBLOOM] = SONGS;
const EDITS = /\/v1\/sets\/[^/]+\/edits$/;

interface Item {
  readonly id: string;
  readonly trackId: string;
  readonly inSeconds: number | null;
}

test.describe.configure({ mode: "serial" });

test.describe("a set that changes under the DJ's hands", () => {
  let context: BrowserContext;
  let page: Page;
  let setId: string;
  const idOf = new Map<string, string>();

  const order = () => page.getByRole("list", { name: "Running order" });
  const clip = (position: number, title: string) =>
    order().getByRole("button", { name: new RegExp(`^Position ${position} of \\d+, ${title} by`) });
  const card = (position: number, title: string) =>
    page.getByRole("button", { name: new RegExp(`^Position ${position} of \\d+, ${title} by`) });
  const bar = (words: string) => page.getByRole("banner").getByText(words, { exact: true });

  async function call<T>(method: "get" | "post", path: string, data?: unknown): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }
  const items = async () => (await call<{ items: Item[] }>("get", `/v1/sets/${setId}`)).items;
  const onServer = async () => {
    const titles = new Map([...idOf].map(([title, id]) => [id, title]));
    return (await items()).map(({ trackId }) => titles.get(trackId));
  };

  /** Lets edits get to the server, and keeps the answers until the returned function is called. */
  const holdAnswers = async (): Promise<() => Promise<void>> => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route(EDITS, async (route) => {
      const response = await route.fetch();
      await released;
      await route.fulfill({ response });
    });
    return async () => {
      release();
      await page.unrouteAll({ behavior: "wait" });
    };
  };

  /** Opens a new set with the three songs, in this view. */
  const openSet = async (view: "Graph" | "Timeline") => {
    ({ id: setId } = await call<{ id: string }>("post", "/v1/sets", { name: "Friday" }));
    for (const title of SONGS) {
      await call("post", `/v1/sets/${setId}/items`, { trackId: idOf.get(title) });
    }
    await page.evaluate(
      async ([path, id]) => (await import(path!)).rememberActiveSet(id),
      ["/src/lib/active-set.ts", setId] as const,
    );
    await page.reload();
    await page.getByRole("radio", { name: view }).click();
    await expect(card(3, INNERBLOOM)).toBeVisible();
  };

  /**
   * Has the last song moved up one place, and that undone as soon as it is saved.
   * Meanwhile the song that is last now is taken up and carried to the start, and
   * put down after the undo has moved it.
   */
  const carryWhileTheOrderChanges = async (places: (position: number, title: string) => Locator) => {
    const release = await holdAnswers();
    await places(3, INNERBLOOM).focus();
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(places(2, INNERBLOOM)).toBeVisible();
    await page.keyboard.press("ControlOrMeta+z");

    const from = (await places(3, OPUS).boundingBox())!;
    await page.mouse.move(from.x + 30, from.y + 40);
    await page.mouse.down();
    await page.mouse.move(from.x + 10, from.y + 40, { steps: 4 });
    await release();
    await expect(places(2, OPUS)).toBeVisible();
    await expect(places(3, INNERBLOOM)).toBeVisible();
    await expect(bar("Saved")).toBeVisible();

    const first = (await places(1, STROBE).boundingBox())!;
    await page.mouse.move(first.x + 12, first.y + 40, { steps: 8 });
    await page.mouse.move(first.x + 13, first.y + 40);
    await page.mouse.up();
    await expect(places(1, OPUS)).toBeVisible();
    await expect(places(2, STROBE)).toBeVisible();
    await expect(places(3, INNERBLOOM)).toBeVisible();
    await expect(
      page.getByRole("status").filter({ hasText: "Opus moved to position 1 of 3." }),
    ).toBeAttached();
    await expect(bar("Saved")).toBeVisible();
    expect(await onServer()).toEqual([OPUS, STROBE, INNERBLOOM]);
  };

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await page.getByRole("button", { name: /create a graph/i }).click();
    await call("post", "/v1/imports/serato", {});
    const { items: tracks } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    for (const { id, title } of tracks) idOf.set(title, id);
    await page.reload();
    await expect(page.getByRole("radio", { name: "Timeline" })).toBeVisible();
  });

  test.afterAll(async () => {
    await context.close();
  });

  test("the clip that was picked up on the Timeline is the one that is moved", async () => {
    await openSet("Timeline");
    await carryWhileTheOrderChanges(clip);
  });

  test("and so is the card that was picked up under the graph", async () => {
    await openSet("Graph");
    await carryWhileTheOrderChanges(card);
  });

  test("the edits that no longer fit what another window did are named, and stay named", async () => {
    await openSet("Timeline");
    const opus = (await items())[1]!;
    const release = await holdAnswers();
    const comeInLater = async (title: string) => {
      await order().getByRole("button", { name: `Actions for ${title}` }).click();
      await page.getByRole("menuitem", { name: "Come in a beat later" }).click();
    };
    // Another window takes Opus out before any of these gets to the server.
    await call("post", `/v1/sets/${setId}/edits`, {
      key: crypto.randomUUID(),
      edits: [{ op: "removeItem", itemId: opus.id }],
    });
    await comeInLater(STROBE);
    await comeInLater(OPUS);
    await clip(2, OPUS).focus();
    await page.keyboard.press("Alt+ArrowRight");
    await expect(clip(3, OPUS)).toBeVisible();
    await release();

    const told = page.getByText(/^Could not make 2 of your changes: /).last();
    await expect(told).toHaveText(
      "Could not make 2 of your changes: trim Opus and move Opus in the set. Another window has changed the set too, so they no longer fit. The set is shown as it is there now.",
    );
    await expect(clip(2, INNERBLOOM)).toBeVisible();
    await expect(order().getByRole("button", { name: /^Position/ })).toHaveCount(2);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/taken-back.png` });
    // Longer than anything stands that is only told.
    await page.waitForTimeout(6_500);
    await expect(told).toBeVisible();
    await page.getByRole("button", { name: /^Dismiss/ }).first().click();
    await expect(told).toHaveCount(0);
  });

  test("whoever is signed out is told once, of everything that waited", async () => {
    await openSet("Timeline");
    let sent = 0;
    await page.route(EDITS, async (route) => {
      sent += 1;
      await page.waitForTimeout(1_000);
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ message: "Authentication required" }),
      });
    });
    for (const title of SONGS) {
      await order().getByRole("button", { name: `Actions for ${title}` }).click();
      await page.getByRole("menuitem", { name: "Come in a beat later" }).click();
    }
    await expect(page.getByText(/^Could not make 3 of your changes: /).last()).toHaveText(
      "Could not make 3 of your changes: trim Strobe, trim Opus and trim Innerbloom. You are signed out. Sign in again to go on.",
    );
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/signed-out.png` });
    expect(sent).toBe(1);
    await page.unrouteAll({ behavior: "wait" });
  });
});
