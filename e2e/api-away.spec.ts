import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

/**
 * Opening the app while the API is away.
 *
 * The app asks again by itself until it has an answer, and then goes on as if
 * it had been answered the first time. When it asks is unit-tested in
 * `apps/web/src/api-wait.test.ts`; these steps check that the page follows it.
 *
 * The API itself is left running, because every other file here uses it. What
 * this page asks of it is answered the way the web server does when there is
 * nothing behind it. The page's clock is put forward, so no wait is waited out.
 */

const ACCOUNT = {
  name: "Early Riser",
  email: `e2e-away-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

/** The question that says whether the API is there, and who is signed in. */
const PROBE = "/v1/tracks?limit=1";

const connecting = (page: Page) => page.getByText("Connecting to the FlowGraph API…");
const failure = (page: Page) => page.getByText("Can't reach the FlowGraph API.");
const nextTry = (page: Page) => page.getByText(/^Still trying\. The next try is in/);
const spoken = (page: Page) => page.locator("#root > [role=status]");
const workspace = (page: Page) => page.getByRole("radio", { name: "Timeline" });

/** Matches every question. */
const EVERYTHING = /^/;

/** Opens the app with nothing behind the web server for the questions that match `away`. */
async function openWhileAway(context: BrowserContext, away: RegExp | null = EVERYTHING) {
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const api = { away, asked: [] as string[] };
  await page.clock.install();
  await page.route(
    (url) => url.pathname.startsWith("/v1/"),
    async (route) => {
      const url = new URL(route.request().url());
      const question = url.pathname + url.search;
      api.asked.push(question);
      if (api.away?.test(question)) await route.fulfill({ status: 502, contentType: "text/plain", body: "" });
      else await route.continue();
    },
  );
  await page.goto("/");
  return { page, api };
}

/** Puts the page's clock forward, a second at a time, until `see` passes. */
const passTimeUntil = (page: Page, see: () => Promise<void>) =>
  expect(async () => {
    await page.clock.runFor(1_000);
    await see();
  }).toPass({ intervals: [50], timeout: 10_000 });

const waitForFailure = (page: Page) =>
  passTimeUntil(page, () => expect(failure(page)).toBeVisible({ timeout: 50 }));

const setVisibility = (page: Page, state: "hidden" | "visible") =>
  page.evaluate((next) => {
    Object.defineProperty(document, "visibilityState", { value: next, configurable: true });
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  }, state);

test.describe.configure({ mode: "serial" });

test.describe("opening the app while the API is away", () => {
  let signedIn: BrowserContext;

  const signUp = async (browser: Browser) => {
    signedIn = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await signedIn.newPage();
    page.setDefaultTimeout(10_000);
    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await page.getByRole("button", { name: /create a graph/i }).click();
    await expect(workspace(page)).toBeVisible();
    await page.close();
  };

  test.beforeAll(({ browser }) => signUp(browser));
  test.afterAll(() => signedIn.close());

  test("says that it is connecting, and goes to the sign-in when the API answers", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const { page, api } = await openWhileAway(context);
    await expect(connecting(page)).toBeVisible();
    await expect(spoken(page)).toHaveText(
      "The FlowGraph API is not answering. Trying until it does.",
    );
    await page.clock.runFor(4_500);
    await expect(connecting(page)).toBeVisible();
    await expect(failure(page)).toBeHidden();

    api.away = null;
    await page.clock.runFor(4_000);
    await expect(page.getByRole("textbox", { name: "Email" })).toBeVisible();
    await expect(spoken(page)).toHaveText("The FlowGraph API is answering.");

    const { length } = api.asked;
    await page.clock.runFor(60_000);
    await expect(spoken(page)).toHaveText("");
    expect(api.asked).toHaveLength(length);
    await context.close();
  });

  test("says that it cannot be reached after a while, and when it tries again", async () => {
    const { page, api } = await openWhileAway(signedIn);
    await waitForFailure(page);
    const tryAgain = page.getByRole("button", { name: "Try again" });

    // With the next try still some seconds off, so that it is not mistaken for
    // the one that the press makes.
    await passTimeUntil(page, () =>
      expect(nextTry(page)).toHaveText(/in (8|9|10) seconds\.$/, { timeout: 50 }),
    );
    const { length } = api.asked;
    await tryAgain.click();
    await expect.poll(() => api.asked.length, { timeout: 5_000 }).toBe(length + 1);
    await expect(nextTry(page)).toBeVisible();
    await expect(failure(page)).toBeVisible();
    await expect(tryAgain).toBeFocused();

    api.away = null;
    await tryAgain.click();
    await expect(workspace(page)).toBeVisible();
    await page.close();
  });

  test("asks nothing while the tab is hidden, and at once when it is shown", async () => {
    const { page, api } = await openWhileAway(signedIn);
    await waitForFailure(page);
    await expect(nextTry(page)).toBeVisible();
    await setVisibility(page, "hidden");
    const { length } = api.asked;
    await page.clock.runFor(60_000);

    api.away = null;
    await setVisibility(page, "visible");
    await expect(workspace(page)).toBeVisible();
    expect(api.asked.slice(length).filter((question) => question === PROBE)).toHaveLength(1);
    await page.close();
  });

  // It answers the first question, and is gone for one of the reads after it.
  for (const [read, away] of [
    ["the list of graphs", /^\/v1\/graphs$/],
    ["the graph", /^\/v1\/graphs\/[^/]+$/],
    ["the library", /^\/v1\/tracks\?limit=100/],
    ["the set", /^\/v1\/sets$/],
  ] as const) {
    test(`opens the workspace by itself when the API was away for ${read}`, async () => {
      const { page, api } = await openWhileAway(signedIn, away);
      await expect(connecting(page)).toBeVisible();
      await waitForFailure(page);
      api.away = null;
      await page.clock.runFor(10_000);
      await expect(workspace(page)).toBeVisible();
      expect(api.asked.filter((question) => question === PROBE)).toHaveLength(1);
      await page.close();
    });
  }

  test("leaves an open workspace alone, whatever it is asked for next", async () => {
    const { page, api } = await openWhileAway(signedIn, null);
    await expect(workspace(page)).toBeVisible();

    // A graph made in another window is one that this page has never read.
    const made = await page.request.post("/v1/graphs", { data: { name: "Saturday's graph" } });
    expect(made.ok()).toBe(true);
    const { id } = (await made.json()) as { id: string };
    api.away = new RegExp(`^/v1/graphs/${id}$`);
    await page.clock.runFor(31_000);
    await setVisibility(page, "visible");
    await expect.poll(() => api.asked).toContain(`/v1/graphs/${id}`);
    await page.clock.runFor(10_000);
    await expect(workspace(page)).toBeVisible();
    await expect(connecting(page)).toBeHidden();
    await expect(spoken(page)).toHaveText("");
    await page.close();
  });

  test("stops asking when the demo is opened instead", async () => {
    const { page, api } = await openWhileAway(signedIn);
    await waitForFailure(page);
    await page.getByRole("button", { name: "Open the demo" }).click();
    await expect(workspace(page)).toBeVisible();
    await expect(spoken(page)).toHaveText("");
    const probes = () => api.asked.filter((question) => question === PROBE).length;
    const before = probes();
    await page.clock.runFor(60_000);
    await setVisibility(page, "visible");
    await page.clock.runFor(60_000);
    expect(probes()).toBe(before);
    await page.close();
  });
});
