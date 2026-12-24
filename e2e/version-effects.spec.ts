import { test, expect, type BrowserContext, type Page } from "@playwright/test";

import { FIXTURE_TRACKS } from "./fixture-library.js";

/**
 * A published version keeps the effects its set had — ADR-0015.
 *
 * Nothing in the web app makes an effect yet, so the test makes them through
 * the API, signed in as its own account. Everything about versions is done the
 * way a DJ does it: publish, open the history, read what was published, export
 * it.
 */

const ACCOUNT = {
  name: "Effects Publisher",
  email: `e2e-version-effects-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

/** The browser's own line for the session probe before sign-in; see `workspace.spec.ts`. */
const UNAUTHORISED = /401 \(Unauthorized\)/;
/** And for the publish that is refused on purpose. */
const CONFLICT = /409 \(Conflict\)/;

/** 128 BPM, so fifteen seconds is eight bars. Played first, and again last. */
const TWICE = "Strobe";
/** Nothing is laid over this one. */
const PLAIN = "Innerbloom";

interface Effect {
  readonly id: string;
}

test.describe.configure({ mode: "serial" });

test.describe("effects in a published version", () => {
  let context: BrowserContext;
  let page: Page;
  let effectsPath: string;
  let sweep: Effect;
  const consoleErrors: string[] = [];

  const publish = (number: number) =>
    page.getByRole("button", { name: new RegExp(`^publish friday as version ${number}$`, "i") });
  const history = () => page.getByRole("dialog", { name: /^published versions of/i });
  const version = (number: number) => history().getByRole("article", { name: `Version ${number}` });
  const track = (number: number, position: number) =>
    version(number).getByRole("listitem").filter({ hasText: `Position ${position}: ` });
  const effectLines = (number: number, position: number) =>
    track(number, position).getByRole("list", { name: /^effects on/i }).getByRole("listitem");

  async function call<T>(method: "get" | "post" | "patch", path: string, data?: unknown): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }

  async function openVersion(number: number) {
    await page.getByRole("button", { name: /^published versions — \d/i }).click();
    await history()
      .getByRole("button", { name: new RegExp(`^version ${number},`, "i") })
      .click();
    await expect(version(number)).toBeVisible();
  }

  async function closeHistory() {
    await page.keyboard.press("Escape");
    await expect(history()).toHaveCount(0);
  }

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await context.newPage();
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => consoleErrors.push(error.message));
  });

  test.afterAll(async () => {
    await context.close();
  });

  test("a set that plays one track twice, published before it has any effects", async () => {
    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await expect(page.getByRole("button", { name: /create a graph/i })).toBeVisible();

    await call("post", "/v1/graphs", { name: "Friday's graph" });
    await call("post", "/v1/imports/serato", {});
    const { items: tracks } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    expect(tracks).toHaveLength(FIXTURE_TRACKS.length);

    const set = await call<{ id: string }>("post", "/v1/sets", { name: "Friday" });
    for (const title of [TWICE, PLAIN, TWICE]) {
      const trackId = tracks.find((entry) => entry.title === title)!.id;
      await call("post", `/v1/sets/${set.id}/items`, { trackId });
    }
    effectsPath = `/v1/sets/${set.id}/effects`;

    await page.reload();
    await publish(1).click();
    await expect(page.getByText(/published version 1 of friday — 3 tracks, /i).first()).toBeVisible();

    await openVersion(1);
    await expect(version(1).getByText(/^Published .* · 3 tracks · /)).not.toContainText("effect");
    await expect(version(1).getByRole("list", { name: /^effects on/i })).toHaveCount(0);
    await closeHistory();
  });

  test("effects alone are enough to publish again, and the version shows them", async () => {
    const setId = effectsPath.split("/")[3]!;
    const { items } = await call<{ items: { id: string }[] }>("get", `/v1/sets/${setId}`);
    const [first, , last] = items;

    sweep = await call<Effect>("post", effectsPath, {
      setItemId: first!.id,
      kind: "filter",
      startSeconds: 60,
      durationSeconds: 15,
      params: { mode: "highpass", from: 1, to: 0 },
    });
    await call("post", effectsPath, {
      setItemId: first!.id,
      kind: "eq",
      startSeconds: 240,
      durationSeconds: 30,
    });
    await call("post", effectsPath, {
      setItemId: last!.id,
      kind: "echo",
      startSeconds: 300,
      durationSeconds: 1.875,
    });

    await publish(2).click();
    await expect(
      page.getByText(/published version 2 of friday — 3 tracks, 3 effects, /i).first(),
    ).toBeVisible();

    await openVersion(2);
    await expect(version(2).getByText(/^Published .* · 3 tracks · 3 effects · /)).toBeVisible();
    await expect(effectLines(2, 1)).toHaveText([
      "High-pass, opening · 1:00 for 0:15 · 8 bars · 100% to 0%",
      "EQ · 4:00 for 0:30 · 16 bars · low killed",
    ]);
    await expect(effectLines(2, 2)).toHaveCount(0);
    // The same track, played again: its own effects and not the first play's.
    await expect(effectLines(2, 3)).toHaveText([
      "Echo · 5:00 for 0:01.9 · 1 bar · ½ beat, feedback 50%, mix 50%",
    ]);
  });

  test("exporting it says the crate will not hold the effects", async () => {
    const dialog = page.getByRole("dialog", { name: "Export to Serato" });
    const note = dialog.getByText("so this version’s 3 effects will not be in it", { exact: false });

    await history().getByRole("button", { name: "Export to Serato: version 2" }).click();
    await expect(dialog.getByRole("list", { name: "Crate contents" })).toBeVisible();
    await expect(note).toBeVisible();

    // Version 1 has none, so there is nothing to say about them.
    await dialog.getByRole("button", { name: /export from/i }).click();
    await page.getByRole("option", { name: /^version 1 /i }).click();
    await expect(dialog.getByText(/v1\.crate/)).toBeVisible();
    await expect(dialog.getByText(/effect/i)).toHaveCount(0);

    // Backing out returns to the version it was opened from.
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(version(2)).toBeVisible();
    await closeHistory();
  });

  test("changing one effect can be published, changing none cannot, and version 2 stays", async () => {
    await publish(3).click();
    await expect(
      page.getByText(/nothing has changed since version 2 was published/i).first(),
    ).toBeVisible();

    await call("patch", `${effectsPath}/${sweep.id}`, { startSeconds: 75 });
    await publish(3).click();
    await expect(page.getByText(/published version 3 of friday/i).first()).toBeVisible();

    // From a fresh page, so both are read from the server and not from memory.
    await page.reload();
    await openVersion(3);
    await expect(effectLines(3, 1).first()).toContainText("High-pass, opening · 1:15 for 0:15");
    await history().getByRole("button", { name: /^version 2,/i }).click();
    await expect(effectLines(2, 1).first()).toContainText("High-pass, opening · 1:00 for 0:15");
    await closeHistory();
  });

  test("exporting the set as it is says the same of its effects, and of its trims", async () => {
    const dialog = page.getByRole("dialog", { name: "Export to Serato" });
    const setPath = effectsPath.replace(/\/effects$/, "");
    const { items } = await call<{ items: { id: string }[] }>("get", setPath);
    // Of these two only the first is written: the other is streamed, and a trim
    // on a song that is not in the crate is not one the crate loses.
    await call("patch", `${setPath}/items/${items[0]!.id}`, { inSeconds: 30 });
    await call("patch", `${setPath}/items/${items[1]!.id}`, { inSeconds: 30 });
    await page.reload();

    await page.getByRole("button", { name: "Export set to Serato" }).click();
    // It opens on the newest version, which was published before the trims.
    await expect(dialog.getByText(/so this version’s 3 effects will not be in it/)).toBeVisible();
    await expect(dialog.getByText(/trim/i)).toHaveCount(0);

    await dialog.getByRole("button", { name: /export from/i }).click();
    await page.getByRole("option", { name: /^live set/i }).click();
    await expect(
      dialog.getByText(
        "A crate only lists tracks, so this set’s 3 effects and the trim on 1 track will not be in it. That track plays whole in Serato.",
      ),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
  });

  test("nothing on the way logged an error that was not expected", () => {
    expect(consoleErrors.filter((text) => !UNAUTHORISED.test(text) && !CONFLICT.test(text))).toEqual(
      [],
    );
    // One refused publish, and no more.
    expect(consoleErrors.filter((text) => CONFLICT.test(text))).toHaveLength(1);
  });
});
