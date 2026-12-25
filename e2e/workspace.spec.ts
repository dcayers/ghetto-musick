import { test, expect, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { readCrate } from "@flowgraph/serato";

import { FIXTURE_TRACKS } from "./fixture-library.js";

/**
 * The journey plan §21.1 names for the E2E layer: onboarding, import, graph
 * edit, set build.
 *
 * One spec, run in order, against one account. Each step depends on the last —
 * you cannot place a track you have not imported, or order a set with no
 * tracks in it — so splitting them into independent tests would mean either
 * re-running the whole journey per assertion or seeding through the API, which
 * would stop testing the thing the layer exists for: that the product works
 * when a person drives it.
 *
 * Assertions favour what the user can see. Where a step is only meaningful if
 * it *persisted*, the page is reloaded and the assertion repeated — that is the
 * bug class this layer catches and the unit and integration layers cannot.
 */

const ACCOUNT = {
  name: "E2E Planner",
  // Unique per run so a re-run against a warm database does not collide on the
  // unique email, which would fail as "account exists" rather than as whatever
  // the test was actually checking.
  email: `e2e-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const LOCAL_TRACK = FIXTURE_TRACKS.find((entry) => entry.local)!;
const STREAMING_TRACK = FIXTURE_TRACKS.find((entry) => !entry.local)!;

test.describe.configure({ mode: "serial" });

/**
 * The console errors this app produces on purpose.
 *
 * Both are the browser's own "failed to load resource" line, which it writes
 * for every non-2xx response whatever the app then does with it — so neither
 * says anything about whether the failure was handled.
 *
 * - **401**: there is no `/v1/me` endpoint, so `main.tsx` probes the session by
 *   making a real request and reading 401 as "signed out". Every load before
 *   sign-in emits one.
 * - **409**: the conflict step provokes one deliberately. That it was handled —
 *   surfaced to the user and rolled back — is asserted there, which is where
 *   that claim belongs; here it would only ever be asserted by accident.
 *
 * Filtering them is the difference between a check that catches React key
 * warnings and unhandled rejections, and one that is switched off within a
 * week for crying wolf.
 */
const EXPECTED_CONSOLE_NOISE = [/401 \(Unauthorized\)/, /409 \(Conflict\)/];

/**
 * Collects console errors so the journey can assert it produced none.
 *
 * Takes the list to append to, so a second tab opened mid-journey reports
 * into the same one the last step checks.
 */
function collectConsoleErrors(page: Page, errors: string[] = []): string[] {
  const record = (text: string) => {
    if (!EXPECTED_CONSOLE_NOISE.some((pattern) => pattern.test(text))) errors.push(text);
  };
  page.on("console", (message) => {
    if (message.type() === "error") record(message.text());
  });
  page.on("pageerror", (error) => record(error.message));
  return errors;
}

/**
 * Resolves when a write matching `method` and `path` comes back from the API.
 *
 * Undo and redo are optimistic: the canvas changes on the keypress, and the
 * request that makes it true follows. Waiting on the request itself, rather
 * than on a "Saved" label the page may not have repainted away from yet, is
 * what lets the next assertion speak for the server.
 */
function writeLanded(page: Page, method: string, path: RegExp) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === method &&
      path.test(new URL(response.url()).pathname) &&
      response.ok(),
  );
}

/**
 * Fails unless focus is somewhere Cmd/Ctrl-Z belongs to the plan.
 *
 * The history shortcut stands down inside a text field, a dialog or a menu,
 * so a keypress sent from one would pass or fail for a reason that has
 * nothing to do with undo. Mirrors `isTextEntryTarget` in history-shortcuts.
 */
async function expectFocusOutsideTextEntry(page: Page) {
  const owner = await page.evaluate(() => {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement)) return null;
    if (el.isContentEditable) return "contenteditable";
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return el.tagName;
    if (el instanceof HTMLInputElement && !["button", "checkbox", "radio", "range"].includes(el.type))
      return `input[type=${el.type}]`;
    return el.closest('[role="textbox"],[role="combobox"],[role="dialog"],[role="menu"]')
      ?.getAttribute("role") ?? null;
  });
  expect(owner, "focus is in a place that keeps Cmd/Ctrl-Z for itself").toBeNull();
}

/**
 * Runs `check` against the workspace loaded in a second tab of the session.
 *
 * As far as the server is concerned this is a reload — the tab is built from
 * the database and nothing else — but it leaves the first tab's history
 * alone. A real `page.reload()` empties both stacks, so "undo, reload, redo"
 * would have nothing left to redo.
 */
async function inFreshTab(page: Page, errors: string[], check: (fresh: Page) => Promise<void>) {
  const fresh = await page.context().newPage();
  collectConsoleErrors(fresh, errors);
  try {
    await fresh.goto("/");
    await check(fresh);
  } finally {
    await fresh.close();
  }
}

/**
 * Asserts each node is wholly on the canvas and under none of its chrome.
 *
 * The minimap, the tool rail, the zoom cluster, the framing buttons and the
 * legend all float over the canvas; a track placed under one of them can be
 * neither seen nor clicked. Polled, because a placement that had to go off
 * screen brings itself into view with a short animation.
 */
async function expectClearOfChrome(page: Page, nodes: Locator[]) {
  await expect
    .poll(async () => {
      const canvas = await page.locator(".react-flow").boundingBox();
      const chrome = await page
        .locator(".react-flow__minimap, .canvas-chrome")
        .evaluateAll((elements) =>
          elements.map((element) => {
            const box = element.getBoundingClientRect();
            const name =
              element.getAttribute("aria-label") ??
              (element.classList.contains("react-flow__minimap") ? "minimap" : element.className);
            return { name, x: box.x, y: box.y, width: box.width, height: box.height };
          }),
        );
      const problems: string[] = [];
      for (const node of nodes) {
        const box = await node.boundingBox();
        const label = (await node.textContent())?.slice(0, 24) ?? "a node";
        if (box === null || canvas === null) {
          problems.push(`${label} has no box`);
          continue;
        }
        if (
          box.x < canvas.x ||
          box.y < canvas.y ||
          box.x + box.width > canvas.x + canvas.width ||
          box.y + box.height > canvas.y + canvas.height
        ) {
          problems.push(`${label} is not wholly on the canvas`);
        }
        for (const piece of chrome) {
          if (
            box.x < piece.x + piece.width &&
            box.x + box.width > piece.x &&
            box.y < piece.y + piece.height &&
            box.y + box.height > piece.y
          ) {
            problems.push(`${label} is under ${piece.name}`);
          }
        }
      }
      return problems;
    })
    .toEqual([]);
}

const UNDO = "ControlOrMeta+z";
const REDO = "ControlOrMeta+Shift+z";

test.describe("planning a set from a Serato library", () => {
  let page: Page;
  let consoleErrors: string[];

  let context: BrowserContext;

  test.beforeAll(async ({ browser }) => {
    // One page for the journey: signing in again per test would test the
    // session gate four times and the journey zero times. An explicit context
    // rather than `browser.newPage()`, whose context refuses a second page —
    // and the undo steps need one, signed in as the same account.
    context = await browser.newContext();
    page = await context.newPage();
    consoleErrors = collectConsoleErrors(page);
  });

  test.afterAll(async () => {
    await context.close();
  });

  test("a new account gets a workspace and is offered a starting point", async () => {
    await page.goto("/");

    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();

    // Provisioning is implicit in signing up (README): there is no seed step,
    // so reaching this screen proves the workspace exists.
    await expect(page.getByText(/this workspace has no graphs yet/i)).toBeVisible();
  });

  test("creating a graph opens an empty workspace", async () => {
    await page.getByRole("button", { name: /create a graph/i }).click();

    await expect(page.getByText(/no tracks on the canvas/i)).toBeVisible();
    await expect(page.getByText(/the library is empty/i)).toBeVisible();
  });

  test("importing reads the Serato library into the workspace", async () => {
    await page.getByRole("button", { name: /^import from serato$/i }).first().click();

    // Every fixture entry should arrive, streaming ones included — most of a
    // real library is streaming, and dropping them was the first bug the
    // import had.
    for (const entry of FIXTURE_TRACKS) {
      await expect(page.getByText(entry.title, { exact: false }).first()).toBeVisible();
    }
  });

  test("a key Serato holds as a musical key is shown as its Camelot code", async () => {
    // The library labels every key "Camelot", and sorts and filters on it as
    // one. The fixture's local file carries a musical key, as a file tagged
    // outside Serato does; shown as written it would read "Camelot Am".
    for (const entry of FIXTURE_TRACKS) {
      const row = page.getByRole("row", { name: new RegExp(`^${entry.title} by `) });
      await expect(row).toHaveAccessibleName(new RegExp(`Camelot key ${entry.camelot}(,|$)`));
      await expect(row.getByText(entry.camelot, { exact: true })).toBeVisible();
    }
  });

  test("a streaming track is shown as streaming, not as a missing file", async () => {
    // ADR-0010's correction, asserted where a user would see it. A regression
    // here puts a file-missing warning on most of a real library.
    await page.getByText(STREAMING_TRACK.title, { exact: false }).first().click();

    const inspector = page.getByText(/streaming/i).first();
    await expect(inspector).toBeVisible();
  });

  test("importing again does not duplicate the library", async () => {
    // §12.4's acceptance gate, from the outside: press the button twice and
    // count what the user ends up with.
    await page.getByRole("button", { name: /^import from serato$/i }).first().click();

    // `.first()` rather than a bare match: the count is rendered twice, once
    // visibly and once in a live region for screen readers. Both saying the
    // same number is correct — the ambiguity is the locator's, not the page's.
    await expect(
      page.getByText(`${FIXTURE_TRACKS.length} tracks`, { exact: true }).first(),
    ).toBeVisible();
  });

  test("a track placed on the canvas survives a reload", async () => {
    await page.getByRole("button", { name: `Add ${LOCAL_TRACK.title} to canvas` }).click();
    await page
      .getByRole("button", { name: `Add ${STREAMING_TRACK.title} to canvas` })
      .click();

    const canvasNodes = page.locator(".react-flow__node");
    await expect(canvasNodes).toHaveCount(2);
    // In view and out from under the minimap and the controls.
    await expectClearOfChrome(page, [
      canvasNodes.filter({ hasText: LOCAL_TRACK.title }),
      canvasNodes.filter({ hasText: STREAMING_TRACK.title }),
    ]);

    await page.reload();
    // The assertion that matters: the canvas was rebuilt from the database,
    // not from anything the page was still holding.
    await expect(page.locator(".react-flow__node")).toHaveCount(2);
  });

  test("a track's energy is rated from the inspector, drawn on the canvas, and survives a reload", async () => {
    // Serato has no energy field, so an imported track arrives unrated and the
    // rating is the first thing about a track the user writes rather than
    // imports. End to end because it crosses every seam a rating has: an
    // optimistic store write, a PATCH, a column, and a reload that rebuilds
    // the dots from the database.
    const trackPath = /^\/v1\/tracks\/[^/]+$/;
    const select = () =>
      page
        .getByRole("grid", { name: "Tracks" })
        .getByRole("row", { name: new RegExp(`^${LOCAL_TRACK.title} by`) })
        .click();
    const node = page.locator(".react-flow__node").filter({ hasText: LOCAL_TRACK.title });
    // What the canvas draws, and what it says. A node is a button, so its dots
    // are not in the accessibility tree and the rating has to be in its name
    // as well — two claims, and each can be wrong without the other.
    const dots = (name: string) => node.locator(`[aria-label="${name}"]`);
    const energy = page.getByRole("radiogroup", { name: "Energy" });
    const step = (level: number) => energy.getByRole("radio", { name: `Energy ${level} of 5` });
    // The dot a person presses. The radio itself is a visually hidden input
    // under it, which is what a screen reader and the keyboard reach.
    const dot = (level: number) =>
      energy
        .locator("label")
        .filter({ has: page.getByRole("radio", { name: `Energy ${level} of 5` }) });
    const clear = page.getByRole("button", { name: "Clear the energy rating" });

    await select();
    await expect(energy.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(clear).toBeDisabled();
    await expect(dots("Energy unknown")).toBeVisible();
    await expect(node).not.toHaveAttribute("aria-label", /energy/);

    const rated = writeLanded(page, "PATCH", trackPath);
    await dot(4).click();
    await expect(step(4)).toBeChecked();
    // The canvas answers the click, not the server: the node is a second
    // surface reading the same track, and it has the rating already.
    await expect(dots("Energy 4 of 5")).toBeVisible();
    await expect(node).toHaveAttribute("aria-label", /, energy 4 of 5$/);
    await expect(clear).toBeEnabled();
    await rated;

    await page.reload();
    await select();
    await expect(step(4)).toBeChecked();
    await expect(dots("Energy 4 of 5")).toBeVisible();
    await expect(node).toHaveAttribute("aria-label", /, energy 4 of 5$/);

    // From the keyboard: the group is one tab stop and the arrows step it.
    const stepped = writeLanded(page, "PATCH", trackPath);
    await step(4).focus();
    await page.keyboard.press("ArrowRight");
    await expect(step(5)).toBeChecked();
    await expect(dots("Energy 5 of 5")).toBeVisible();
    await stepped;

    // And back to unrated, which a radio alone cannot do. Left that way, so
    // the steps after this one see the library as the import left it.
    const cleared = writeLanded(page, "PATCH", trackPath);
    await clear.click();
    await expect(energy.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(dots("Energy unknown")).toBeVisible();
    await expect(node).not.toHaveAttribute("aria-label", /energy/);
    await cleared;
  });

  test("several selected tracks are placed together, and one undo takes them all back", async () => {
    const [, , OPUS, LOSING_IT] = FIXTURE_TRACKS;
    const tracks = page.getByRole("grid", { name: "Tracks" });
    const row = (title: string) => tracks.getByRole("row", { name: new RegExp(`^${title} by`) });

    // Click, then Shift-click to extend: a range rather than Cmd/Ctrl-click,
    // because the Desktop Chrome profile reports Windows (so React Aria
    // wants Ctrl) and Chromium on a Mac host turns Ctrl-click into a context
    // click. The library sorts by BPM by default, so Losing It (125) to
    // Strobe (128) spans three rows, one of them already on the canvas from
    // the step above.
    await row(LOSING_IT.title).click();
    await row(LOCAL_TRACK.title).click({ modifiers: ["Shift"] });
    await expect(tracks.locator('[aria-selected="true"]')).toHaveCount(3);

    const selected = page.getByRole("group", { name: "Selected tracks" });
    await expect(selected).toContainText("3 selected · 1 on canvas");
    await selected.getByRole("button", { name: "Place 2 on canvas" }).click();

    // Placed in one request, laid out side by side rather than stacked, and
    // the one already there is named as skipped rather than silently dropped.
    // The placed pair is checked where it landed, before anything moves the
    // camera. Where the view has no room the block lands off screen and the
    // camera follows it, and the canvas only renders the nodes in view, so the
    // two already there may not be drawn until the graph is framed.
    const nodes = page.locator(".react-flow__node");
    for (const entry of [OPUS, LOSING_IT]) {
      await expect(nodes.filter({ hasText: entry.title })).toHaveCount(1);
    }
    await expect(
      page.getByText(`Skipped ${LOCAL_TRACK.title}, which is already there.`, { exact: false }).first(),
    ).toBeVisible();
    const boxes = await Promise.all(
      [OPUS, LOSING_IT].map((entry) => nodes.filter({ hasText: entry.title }).boundingBox()),
    );
    expect(boxes[0]!.x === boxes[1]!.x && boxes[0]!.y === boxes[1]!.y).toBe(false);
    await expectClearOfChrome(
      page,
      [OPUS, LOSING_IT].map((entry) => nodes.filter({ hasText: entry.title })),
    );
    await page.getByRole("button", { name: "Fit graph to view" }).click();
    await expect(nodes).toHaveCount(4);

    const saved = page.getByText("Saved", { exact: true }).first();
    await expect(saved).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: "Undo Place 2 tracks" }).click();
    // Framed first: with no visible room beside the two already there, the
    // block landed off screen and the camera moved to it, and the canvas only
    // renders the nodes in view.
    await page.getByRole("button", { name: "Fit graph to view" }).click();
    await expect(nodes).toHaveCount(2);
    await expect(saved).toBeVisible({ timeout: 15_000 });

    // The undo reached the server: a fresh load shows the two from before.
    await page.reload();
    await expect(page.locator(".react-flow__node")).toHaveCount(2);
  });

  test("a track added beside others lands clear of the minimap and the controls", async () => {
    // The Desktop Chrome profile is 1280x720, and with the set timeline open
    // that leaves a canvas about 400px tall: short enough that a row below
    // its middle is under the minimap, which is where a place used to step
    // when the middle was taken.
    const [, , OPUS] = FIXTURE_TRACKS;
    const nodes = page.locator(".react-flow__node");
    const saved = page.getByText("Saved", { exact: true }).first();
    const fit = page.getByRole("button", { name: "Fit graph to view" });
    await expect(nodes).toHaveCount(2);
    // Framed, so the two already there sit in the middle and the new one has
    // to find somewhere else.
    await fit.click();

    await page.getByRole("button", { name: `Add ${OPUS.title} to canvas` }).click();
    await expect(nodes.filter({ hasText: OPUS.title })).toHaveCount(1);
    await expectClearOfChrome(page, [nodes.filter({ hasText: OPUS.title })]);

    await expect(saved).toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: `Undo Place ${OPUS.title}` }).click();
    await fit.click();
    await expect(nodes).toHaveCount(2);
    await expect(saved).toBeVisible({ timeout: 15_000 });
  });

  test("connecting two tracks creates a transition that survives a reload", async () => {
    await page.getByText(LOCAL_TRACK.title, { exact: false }).first().click();
    await page.getByRole("button", { name: /connect tracks/i }).click();

    await page
      .locator(".react-flow__node")
      .filter({ hasText: STREAMING_TRACK.title })
      .click();

    await expect(page.locator(".react-flow__edge")).toHaveCount(1);

    await page.reload();
    await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  });

  test("refining a transition persists technique, length, and notes", async () => {
    // The step the API had no endpoint for until now: a transition is
    // quick-created with a default technique (§10.1) and refined afterwards.
    // Worth an end-to-end assertion because the refinement crosses every seam
    // at once — a debounced store queue, a PATCH whose absent fields must not
    // clear the ones it omits, and a reload that rebuilds from the database.

    // The edge's own label, not the path underneath it: the label sits on top
    // and takes the pointer events, and it is also the control a keyboard user
    // reaches, so clicking it is what a person actually does.
    const edgeLabel = page.locator(".react-flow__edgelabel-renderer button").first();

    // An unrefined transition has no length, and the label has to leave it out
    // rather than interpolate the null — this read "…, null bars" aloud until
    // this test caught it. Asserted on the whole page because the edge carries
    // *two* accessible names, built independently in two files, and fixing one
    // is exactly the mistake this catches.
    expect(await page.locator('[aria-label*="null bars"]').count()).toBe(0);
    await edgeLabel.click();

    await page.getByRole("button", { name: /transition technique/i }).click();
    await page.getByRole("option", { name: "Cut" }).click();

    await page.getByRole("button", { name: /edit transition notes/i }).click();
    const notes = page.getByRole("textbox", { name: /transition notes/i });
    await notes.fill("Slam it on the one.");
    await notes.press("Enter");

    // Enter, not just a fill: the number field commits on blur or Enter rather
    // than per keystroke, so typing alone never reaches the store.
    const bars = page.getByRole("textbox", { name: /mix duration in bars/i });
    await bars.fill("16");
    await bars.press("Enter");

    // The store debounces edits into one request, so the reload waits for the
    // save rather than for the keystroke — otherwise this passes on a fast
    // machine and fails on a slow one, which is worse than just failing.
    await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible({
      timeout: 15_000,
    });

    await page.reload();

    // Read off the canvas before opening anything: the edge label is rebuilt
    // from the database, so a length there is proof the round trip landed.
    await expect(page.locator(".react-flow__edgelabel-renderer button").first()).toHaveAttribute(
      "aria-label",
      /16 bars/,
    );

    await page.locator(".react-flow__edgelabel-renderer button").first().click();

    // All three together: a patch that saved the technique but silently blanked
    // the note would satisfy either assertion alone.
    await expect(page.getByText("Slam it on the one.")).toBeVisible();
    await expect(page.getByRole("button", { name: /transition technique/i })).toContainText(
      "Cut",
    );
    await expect(page.getByRole("textbox", { name: /mix duration in bars/i })).toHaveValue(
      "16",
    );
  });

  test("a technique already used on the pair is refused, and the edit rolls back", async () => {
    // Technique is half the uniqueness key, so renaming an edge onto a
    // technique its neighbour already uses is a server-side conflict. The
    // branch matters because getting it wrong loses the user's edit silently:
    // the change shows on screen, the write fails, and nothing says so.
    //
    // The picker does not offer what this window knows the pair to have, so the
    // one that is clashed with is drawn from outside it, as another window would.
    //
    // A second route between the same pair, which is legal precisely because
    // technique is part of the key. The technique here is whatever the scorer
    // proposes — deliberately not asserted, since it is a scoring detail and
    // all this step needs is that it differs from the "Cut" above.
    await page.getByText(LOCAL_TRACK.title, { exact: false }).first().click();
    await page.getByRole("button", { name: /connect tracks/i }).click();
    await page
      .locator(".react-flow__node")
      .filter({ hasText: STREAMING_TRACK.title })
      .click();
    await expect(page.locator(".react-flow__edge")).toHaveCount(2);

    const second = page.getByRole("button", { name: /transition technique/i });
    const before = await second.textContent();
    expect(before).not.toBe("Cut");
    expect(before).not.toBe("Backspin");

    const read = async <T>(path: string): Promise<T> => {
      const response = await page.request.get(path);
      expect(response.ok(), path).toBe(true);
      return (await response.json()) as T;
    };
    const graphs = await read<{ items: { id: string }[] }>("/v1/graphs");
    const { transitions } = await read<{
      transitions: { fromTrackId: string; toTrackId: string }[];
    }>(`/v1/graphs/${graphs.items[0]!.id}`);
    const { fromTrackId, toTrackId } = transitions[0]!;
    const drawn = await page.request.post("/v1/transitions", {
      data: { fromTrackId, toTrackId, technique: "backspin", tags: [] },
    });
    expect(drawn.ok()).toBe(true);

    await second.click();
    await expect(page.getByRole("option", { name: /^Cut/ })).toBeDisabled();
    await page.getByRole("option", { name: "Backspin" }).click();

    // Said out loud, not just coloured — the server refused and the user has
    // to know before they walk away believing it saved.
    await expect(page.getByText(/Failed:.*already connected with that technique/i)).toBeVisible({
      timeout: 15_000,
    });

    // And the optimistic edit is undone, so the inspector is not left showing
    // a technique that exists nowhere but this tab.
    await expect(second).toHaveText(before!);

    const { id } = (await drawn.json()) as { id: string };
    expect((await page.request.delete(`/v1/transitions/${id}`)).ok()).toBe(true);
  });

  test("removing a track is undone and redone from the keyboard, and the server follows", async () => {
    // Undo is a write like any other (EditOp in state/workspace.ts), so the
    // claim worth an end-to-end step is that the server ends up where the
    // canvas says. Each direction is checked from a freshly loaded tab.
    const nodes = page.locator(".react-flow__node");
    const edges = page.locator(".react-flow__edge");
    const nodePath = /^\/v1\/graphs\/[^/]+\/nodes(\/[^/]+)?$/;
    await expect(nodes).toHaveCount(2);
    await expect(edges).toHaveCount(2);

    // Removed with the canvas's own key rather than the inspector, so focus is
    // on the canvas — the surface the shortcut is pressed from.
    await nodes.filter({ hasText: LOCAL_TRACK.title }).click();
    const removed = writeLanded(page, "DELETE", nodePath);
    await page.keyboard.press("Delete");
    await removed;
    await expect(nodes).toHaveCount(1);

    await expectFocusOutsideTextEntry(page);
    const replaced = writeLanded(page, "POST", nodePath);
    await page.keyboard.press(UNDO);
    await replaced;
    await expect(nodes).toHaveCount(2);
    // The toolbar names what the next redo would do — proof the keypress went
    // through the history rather than through the toast's one-shot Undo.
    await expect(
      page.getByRole("button", { name: `Redo Remove ${LOCAL_TRACK.title}` }),
    ).toBeVisible();

    // Transitions outlive a node's removal on the server, so putting the node
    // back is the whole recovery: both routes are drawn again from the database.
    await inFreshTab(page, consoleErrors, async (fresh) => {
      await expect(fresh.locator(".react-flow__node")).toHaveCount(2);
      await expect(
        fresh.locator(".react-flow__node").filter({ hasText: LOCAL_TRACK.title }),
      ).toHaveCount(1);
      await expect(fresh.locator(".react-flow__edge")).toHaveCount(2);
    });

    await expectFocusOutsideTextEntry(page);
    const removedAgain = writeLanded(page, "DELETE", nodePath);
    await page.keyboard.press(REDO);
    await removedAgain;
    await expect(nodes).toHaveCount(1);

    await inFreshTab(page, consoleErrors, async (fresh) => {
      // The count first: "no Strobe" is also true of a page still loading.
      await expect(fresh.locator(".react-flow__node")).toHaveCount(1);
      await expect(
        fresh.locator(".react-flow__node").filter({ hasText: STREAMING_TRACK.title }),
      ).toHaveCount(1);
      await expect(fresh.locator(".react-flow__edge")).toHaveCount(0);
    });

    // Put back as found — later steps add both tracks to the set and expect
    // the "Cut" route between them — and checked across a real reload.
    await expectFocusOutsideTextEntry(page);
    const restored = writeLanded(page, "POST", nodePath);
    await page.keyboard.press(UNDO);
    await restored;

    await page.reload();
    await expect(page.locator(".react-flow__node")).toHaveCount(2);
    await expect(page.locator(".react-flow__edge")).toHaveCount(2);
  });

  test("tracks can be added to the set and reordered, and the order persists", async () => {
    // Added through the keyboard-reachable control rather than by dragging:
    // a drag is the documented gesture but the one an automated run models
    // least faithfully, and this path exercises the same store action.
    for (const entry of [LOCAL_TRACK, STREAMING_TRACK]) {
      await page.getByText(entry.title, { exact: false }).first().click();
      await page.getByRole("button", { name: new RegExp(`add ${entry.title}.*to the set`, "i") }).click();
    }

    // The timeline renders its count as "N tracks · duration". The separator
    // is what distinguishes it from the library's own count, and the panel
    // carries no landmark role to scope to.
    const timelineCount = page.getByText(/^2 tracks ·/);
    await expect(timelineCount).toBeVisible();

    await page.reload();
    await expect(page.getByText(/^2 tracks ·/)).toBeVisible();
  });

  test("undoing a set reorder from the keyboard restores the earlier order on the server", async () => {
    // Each timeline card's accessible name starts with its position, so the
    // order is read the way a screen reader would say it.
    const card = (target: Page, position: number, title: string) =>
      target.getByRole("button", { name: new RegExp(`^Position ${position} of 2, ${title} by`) });
    const reorderPath = /^\/v1\/sets\/[^/]+\/items\/reorder$/;

    await expect(card(page, 1, LOCAL_TRACK.title)).toBeVisible();
    await expect(card(page, 2, STREAMING_TRACK.title)).toBeVisible();

    // Alt+Right is the timeline's keyboard reorder, the same store action as
    // the drag.
    await card(page, 1, LOCAL_TRACK.title).focus();
    const moved = writeLanded(page, "PATCH", reorderPath);
    await page.keyboard.press("Alt+ArrowRight");
    await moved;
    await expect(card(page, 1, STREAMING_TRACK.title)).toBeVisible();

    // Without this the undo below could pass by never having had anything to
    // undo on the server.
    await inFreshTab(page, consoleErrors, async (fresh) => {
      await expect(card(fresh, 1, STREAMING_TRACK.title)).toBeVisible();
      await expect(card(fresh, 2, LOCAL_TRACK.title)).toBeVisible();
    });

    // Pressed with focus still on a timeline card: the timeline is a listbox,
    // which is exactly where the shortcut must keep working.
    await expectFocusOutsideTextEntry(page);
    const movedBack = writeLanded(page, "PATCH", reorderPath);
    await page.keyboard.press(UNDO);
    await movedBack;
    await expect(card(page, 1, LOCAL_TRACK.title)).toBeVisible();
    await expect(
      page.getByRole("button", { name: `Redo Move ${LOCAL_TRACK.title} in the set` }),
    ).toBeVisible();

    // Back as it was, so the export and publish steps see the set they expect.
    await page.reload();
    await expect(card(page, 1, LOCAL_TRACK.title)).toBeVisible();
    await expect(card(page, 2, STREAMING_TRACK.title)).toBeVisible();
  });

  test("exporting the set writes a new crate the reader parses back, and never overwrites it", async () => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    expect(root, "global setup exports the fixture library's location").toBeDefined();
    const subcrates = join(root!, "Subcrates");
    const crates = () => readdirSync(subcrates).filter((name) => name.endsWith(".crate"));
    expect(crates()).toEqual([]);

    await page.getByRole("button", { name: "Export set to Serato" }).click();
    const dialog = page.getByRole("dialog", { name: "Export to Serato" });

    // The preview: both set items listed, the streaming one left out with a
    // reason, and nothing on disk yet.
    const contents = dialog.getByRole("list", { name: "Crate contents" });
    await expect(contents.getByRole("listitem")).toHaveCount(2);
    await expect(contents.getByText("Streaming — left out")).toBeVisible();
    expect(crates()).toEqual([]);

    await dialog.getByRole("button", { name: "Write crate" }).click();
    await expect(dialog.getByRole("status")).toContainText("verified by reading it back");

    // Parsed with the same reader the import uses: the crate holds the local
    // track's path exactly as Serato stored it, and nothing else.
    const written = crates();
    expect(written).toHaveLength(1);
    const crate = readCrate(join(subcrates, written[0]!));
    expect(crate.trackPaths).toEqual([`Users/dj/Music/${LOCAL_TRACK.title}.mp3`]);
    expect(crate.trailingBytes).toBe(0);

    await dialog.getByRole("button", { name: "Done" }).click();

    // A second export under the same name is refused before any write.
    await page.getByRole("button", { name: "Export set to Serato" }).click();
    await expect(dialog.getByText(/already exists/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Write crate" })).toBeDisabled();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(crates()).toEqual(written);
  });

  test("publishing freezes the set, and later edits leave the published version alone", async () => {
    // §26: "publishing creates an immutable snapshot". The claim is only worth
    // anything across an edit and a reload, so the step makes both: publish,
    // change the live set, publish again, then read version 1 back from a
    // freshly loaded page and find it as it was.
    const saved = page.getByText("Saved", { exact: true }).first();
    await expect(saved).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: /^publish .* as version 1$/i }).click();
    await expect(page.getByText(/published version 1 of/i).first()).toBeVisible();

    // Publishing an unchanged set is refused, and said as news, not failure.
    // The 409 behind it is one of the expected console lines above.
    await expect(page.getByRole("button", { name: /^publish .* as version 2$/i })).toBeEnabled();
    await page.getByRole("button", { name: /^publish .* as version 2$/i }).click();
    await expect(
      page.getByText(/nothing has changed since version 1 was published/i).first(),
    ).toBeVisible();

    // Edit the live set: drop the first track.
    await page.getByRole("button", { name: `Remove ${LOCAL_TRACK.title} from the set` }).click();
    await expect(page.getByText(/^1 track ·/)).toBeVisible();
    await expect(saved).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: /^publish .* as version 2$/i }).click();
    await expect(page.getByText(/published version 2 of/i).first()).toBeVisible();

    await page.reload();
    await page.getByRole("button", { name: /^published versions — 2/i }).click();

    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: /^version 1,/i }).click();

    // Both tracks, with the transition chosen then — the live set now holds
    // one track and no transition at all. `.first()` because a title can also
    // appear in a validation message under the same heading.
    const v1 = dialog.getByRole("article", { name: "Version 1" });
    await expect(v1.getByText(LOCAL_TRACK.title, { exact: false }).first()).toBeVisible();
    await expect(v1.getByText(STREAMING_TRACK.title, { exact: false }).first()).toBeVisible();
    await expect(v1.getByText("Cut", { exact: true })).toBeVisible();

    await dialog.getByRole("button", { name: /^version 2,/i }).click();
    const v2 = dialog.getByRole("article", { name: "Version 2" });
    await expect(v2.getByText(STREAMING_TRACK.title, { exact: false }).first()).toBeVisible();
    await expect(v2.getByText(LOCAL_TRACK.title, { exact: false })).toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("a published version exports its frozen order, not the live set's", async () => {
    // Version 1 still holds the local track the live set has since dropped,
    // so a crate with that track in it can only have come from the snapshot.
    const subcrates = join(process.env.FLOWGRAPH_E2E_SERATO_ROOT!, "Subcrates");
    const crates = () => readdirSync(subcrates).filter((name) => name.endsWith(".crate"));
    const before = crates();
    expect(before).toHaveLength(1); // the live export from the earlier step

    // The top bar opens on the latest version by default. Version 2 has only
    // the streaming track, so there is nothing it could write.
    await page.getByRole("button", { name: "Export set to Serato" }).click();
    const exportDialog = page.getByRole("dialog", { name: "Export to Serato" });
    await expect(exportDialog.getByRole("button", { name: /export from/i })).toContainText(
      "Version 2 (latest)",
    );
    await expect(exportDialog.getByText(/edits made since are not included/i)).toBeVisible();
    await expect(exportDialog.getByRole("button", { name: "Write crate" })).toBeDisabled();
    await exportDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(exportDialog).toHaveCount(0);

    // From the history: read version 1, export it from there.
    await page.getByRole("button", { name: /^published versions — 2/i }).click();
    const history = page.getByRole("dialog");
    await history.getByRole("button", { name: /^version 1,/i }).click();
    await history.getByRole("button", { name: "Export to Serato: version 1" }).click();

    await expect(exportDialog.getByRole("button", { name: /export from/i })).toContainText(
      "Version 1",
    );
    // Named for the version, so it does not collide with the live set's crate.
    await expect(exportDialog.getByText(/v1\.crate/)).toBeVisible();
    const contents = exportDialog.getByRole("list", { name: "Crate contents" });
    await expect(contents.getByRole("listitem")).toHaveCount(2);
    await expect(contents.getByText("Streaming — left out")).toBeVisible();
    expect(crates()).toEqual(before);

    await exportDialog.getByRole("button", { name: "Write crate" }).click();
    await expect(exportDialog.getByRole("status")).toContainText(
      /from version 1 .*verified by reading it back/,
    );

    const added = crates().filter((name) => !before.includes(name));
    expect(added).toHaveLength(1);
    expect(added[0]).toMatch(/ v1\.crate$/);
    const crate = readCrate(join(subcrates, added[0]!));
    expect(crate.trackPaths).toEqual([`Users/dj/Music/${LOCAL_TRACK.title}.mp3`]);
    expect(crate.trailingBytes).toBe(0);

    await exportDialog.getByRole("button", { name: "Done" }).click();
    await expect(exportDialog).toHaveCount(0);
  });

  test("a second set can be created, switched to and renamed, and the open set survives a reload", async () => {
    // The critique's heuristic 7: there was no way to have more than one set.
    // Driven through the top bar's set menu, which is the only place it lives.
    const switcher = (name: string) =>
      page.getByRole("button", { name: new RegExp(`^${name} — switch set$`) });
    const original = await page
      .getByRole("button", { name: / — switch set$/ })
      .getAttribute("aria-label");
    const originalName = original!.replace(/ — switch set$/, "");

    await switcher(originalName).click();
    await page.getByRole("menuitem", { name: /new set/i }).click();
    const create = page.getByRole("dialog", { name: "New set" });
    await create.getByRole("textbox", { name: "Set name" }).fill("Second set");
    await create.getByRole("button", { name: "Create set" }).click();

    // Opened as soon as it exists, and empty — the first set's track is not
    // carried across.
    await expect(switcher("Second set")).toBeVisible();
    await expect(page.getByText("No tracks in this set")).toBeVisible();

    // Remembered: a reload comes back to the set that was open, not to
    // whichever one the API happens to list first.
    await page.reload();
    await expect(switcher("Second set")).toBeVisible();

    // Both sets listed; the open one is the checked radio item.
    await switcher("Second set").click();
    // React Aria names the menu after its trigger, so it is found by role;
    // the sets are the group inside it.
    const menu = page.getByRole("menu").getByRole("group", { name: "Sets" });
    await expect(menu.getByRole("menuitemradio", { name: /^Second set/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    const first = menu.getByRole("menuitemradio", { name: new RegExp(`^${originalName}`) });
    await expect(first).toContainText("1 track");
    await first.click();
    await expect(switcher(originalName)).toBeVisible();
    await expect(page.getByText(/^1 track ·/)).toBeVisible();

    await switcher(originalName).click();
    await page.getByRole("menuitem", { name: /rename set/i }).click();
    const rename = page.getByRole("dialog", { name: "Rename set" });
    await rename.getByRole("textbox", { name: "Set name" }).fill("Rooftop");
    await rename.getByRole("button", { name: "Rename" }).click();
    await expect(switcher("Rooftop")).toBeVisible();

    await page.reload();
    await expect(switcher("Rooftop")).toBeVisible();
    await expect(page.getByText(/^1 track ·/)).toBeVisible();
  });

  test("the command palette opens on ⌘K or Ctrl+K and runs commands from the keyboard", async () => {
    // ⌘K on Apple platforms, Ctrl+K elsewhere — decided by the platform the
    // *page* reports, as the app decides it. Not Playwright's ControlOrMeta,
    // which follows the host: the Desktop Chrome profile reports Windows even
    // when the run is on a Mac.
    const chord = await page.evaluate(() => {
      const hinted = (navigator as Navigator & { userAgentData?: { platform?: string } })
        .userAgentData?.platform;
      return /mac|iphone|ipad|ipod/i.test(hinted ?? navigator.platform) ? "Meta+k" : "Control+k";
    });
    await page.keyboard.press(chord);
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await expect(palette).toBeVisible();
    const field = palette.getByRole("searchbox", { name: /search commands/i });
    await expect(field).toBeFocused();

    // A track on the canvas, found by its title and shown from the keyboard.
    // The first match takes the highlight, so Enter runs it.
    await page.keyboard.type(LOCAL_TRACK.title);
    const onCanvas = palette.getByRole("menuitem", {
      name: `Show ${LOCAL_TRACK.title} by ${LOCAL_TRACK.artist} on the canvas`,
    });
    await expect(field).toHaveAttribute(
      "aria-activedescendant",
      (await onCanvas.getAttribute("id"))!,
    );
    await page.keyboard.press("Enter");
    await expect(palette).toHaveCount(0);
    await expect(
      page.locator(".react-flow__node").filter({ hasText: LOCAL_TRACK.title }),
    ).toBeFocused();

    // A command that moves focus somewhere else entirely.
    await page.keyboard.press(chord);
    await page.keyboard.type("search the library");
    await page.keyboard.press("Enter");
    const librarySearch = page.getByRole("searchbox", { name: /search tracks/i });
    await expect(librarySearch).toBeFocused();

    // A track shown in the library: its row is selected and takes focus, so
    // the arrow keys carry on from it.
    await page.keyboard.press(chord);
    await page.keyboard.type(LOCAL_TRACK.title);
    await palette
      .getByRole("menuitem", {
        name: `Show ${LOCAL_TRACK.title} by ${LOCAL_TRACK.artist} in the library`,
      })
      .click();
    await expect(palette).toHaveCount(0);
    const shownRow = page
      .getByRole("grid", { name: "Tracks" })
      .getByRole("row", { name: new RegExp(`^${LOCAL_TRACK.title} by`) });
    await expect(shownRow).toBeFocused();
    await expect(shownRow).toHaveAttribute("aria-selected", "true");

    // The chord works from inside a text field — and closes the palette from
    // inside its own.
    await page.keyboard.press(chord);
    await expect(palette).toBeVisible();
    await page.keyboard.press(chord);
    await expect(palette).toHaveCount(0);

    // "Switch set…" opens the top bar's own set menu rather than a second
    // list, so the two can never disagree about which set is open.
    await page.keyboard.press(chord);
    await page.keyboard.type("switch set");
    await page.keyboard.press("Enter");
    await expect(palette).toHaveCount(0);
    const sets = page.getByRole("menu").getByRole("group", { name: "Sets" });
    await expect(sets.getByRole("menuitemradio", { name: /^Rooftop/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);

    // Publish is the palette's own, not the bottom panel's: listed once while
    // the panel is open, and still there — and still publishing — once it is
    // collapsed and its button is gone.
    const publishCommand = palette.getByRole("menuitem", { name: /^Publish the set/ });
    await page.keyboard.press(chord);
    await page.keyboard.type("publish");
    await expect(publishCommand).toHaveCount(1);
    // The chord, not Escape: Escape in the field clears the query first.
    await page.keyboard.press(chord);
    await expect(palette).toHaveCount(0);

    await page.getByRole("button", { name: "Collapse set timeline" }).click();
    await expect(page.getByRole("button", { name: /^publish /i })).toHaveCount(0);
    await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible({
      timeout: 15_000,
    });
    await page.keyboard.press(chord);
    await page.keyboard.type("publish");
    await expect(publishCommand).toBeEnabled();
    // The command names the version it will make, as the button does.
    const next = Number((await publishCommand.textContent())?.match(/as version (\d+)/)?.[1]);
    expect(next).toBeGreaterThan(0);
    await publishCommand.click();
    await expect(palette).toHaveCount(0);
    await expect(
      page.getByText(new RegExp(`published version ${next} of rooftop`, "i")).first(),
    ).toBeVisible();

    // Back as it was for the steps after: the panel open, its button counting on.
    await page.getByRole("button", { name: "Show set timeline" }).click();
    await expect(
      page.getByRole("button", { name: new RegExp(`^publish .* as version ${next + 1}$`, "i") }),
    ).toBeVisible();
  });

  test("the list view shows the open set as a table, and reorders and removes from the keyboard", async () => {
    // The set is "Rooftop" with the streaming track alone in it. The local
    // track goes in and comes back out, so the steps after this one see the
    // set they were left.
    const setItemPath = /^\/v1\/sets\/[^/]+\/items$/;
    const reorderPath = /^\/v1\/sets\/[^/]+\/items\/reorder$/;
    const editsPath = /^\/v1\/sets\/[^/]+\/edits$/;

    await page.getByRole("radio", { name: "List" }).click();
    const table = page.getByRole("grid", { name: "Set list, Rooftop" });
    await expect(table).toBeVisible();
    const rows = table.locator("tbody tr");
    // Columns by position: #, start, title, artist, BPM, key, energy, length,
    // into next, warnings.
    const start = (index: number) => rows.nth(index).getByRole("gridcell").nth(1);
    // The row or one of its cells: a click lands focus on the cell under it.
    const holdsFocus = (index: number) =>
      rows.nth(index).evaluate((row) => row.contains(document.activeElement));

    await expect(rows).toHaveCount(1);
    await expect(rows.nth(0).getByRole("rowheader")).toHaveText(STREAMING_TRACK.title);
    await expect(start(0)).toHaveText("0:00");
    await expect(rows.nth(0)).toContainText("End of set");
    // The fixture's streamed songs are listed by their Spotify ids, and no
    // Spotify account is connected here, so the row names the service and
    // says what Play will do about it.
    await expect(rows.nth(0)).toContainText("Spotify · skipped");

    // A second track, through the same keyboard-reachable control as the set
    // step, so there is an order to change.
    await page
      .getByRole("grid", { name: "Tracks" })
      .getByRole("row", { name: new RegExp(`^${LOCAL_TRACK.title} by`) })
      .click();
    const added = writeLanded(page, "POST", setItemPath);
    await page.getByRole("button", { name: `Add ${LOCAL_TRACK.title} to the set` }).click();
    await added;

    await expect(rows).toHaveCount(2);
    await expect(rows.nth(1).getByRole("rowheader")).toHaveText(LOCAL_TRACK.title);
    // The routes run local → streaming, so this order has no transition, and
    // nothing overlaps: the second track starts when the first one ends.
    await expect(
      rows.nth(0).getByRole("button", {
        name: `No transition from ${STREAMING_TRACK.title} to ${LOCAL_TRACK.title}`,
      }),
    ).toBeVisible();
    await expect(start(1)).toHaveText("5:08");

    // Selecting a row selects the track everywhere — the timeline marks the
    // same occurrence as current. The local track is still selected from the
    // library, so the other row is chosen first; then the local one again,
    // which also leaves focus on it for the keys below.
    const timelineCard = (position: number, title: string) =>
      page.getByRole("button", { name: new RegExp(`^Position ${position} of 2, ${title} by`) });
    await rows.nth(0).getByRole("rowheader").click();
    await expect(rows.nth(0)).toHaveAttribute("aria-selected", "true");
    await expect(rows.nth(1)).toHaveAttribute("aria-selected", "false");
    await expect(timelineCard(1, STREAMING_TRACK.title)).toHaveAttribute("aria-current", "true");

    await rows.nth(1).getByRole("rowheader").click();
    await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(timelineCard(2, LOCAL_TRACK.title)).toHaveAttribute("aria-current", "true");

    // Alt+Up, with focus still on the row, moves it through the store's own
    // reorder — the timeline's action and the timeline's write.
    const moved = writeLanded(page, "PATCH", reorderPath);
    await page.keyboard.press("Alt+ArrowUp");
    await moved;
    await expect(rows.nth(0).getByRole("rowheader")).toHaveText(LOCAL_TRACK.title);
    expect(await holdsFocus(0)).toBe(true);
    await expect(rows.nth(0)).toHaveAttribute("aria-selected", "true");
    await expect(start(0)).toHaveText("0:00");
    // Now the pair runs the way the graph's routes do. The technique is not
    // asserted: the pair has two routes, and which one the set uses is not
    // what this step is about.
    await expect(
      rows
        .nth(0)
        .getByRole("button", { name: new RegExp(` from ${LOCAL_TRACK.title} to ${STREAMING_TRACK.title}`) }),
    ).toBeVisible();

    // Delete on the focused row removes it, and focus stays in the table.
    const removed = writeLanded(page, "POST", editsPath);
    await page.keyboard.press("Delete");
    await removed;
    await expect(rows).toHaveCount(1);
    await expect(rows.nth(0).getByRole("rowheader")).toHaveText(STREAMING_TRACK.title);
    expect(await holdsFocus(0)).toBe(true);

    // Clicking the selected row keeps it selected, so Escape is the way out —
    // but not while something over the list has an Escape of its own. The
    // palette, opened from the row, takes the first one and gives focus back.
    await rows.nth(0).getByRole("rowheader").click();
    await expect(rows.nth(0)).toHaveAttribute("aria-selected", "true");
    const onlyCard = page.getByRole("button", {
      name: new RegExp(`^Position 1 of 1, ${STREAMING_TRACK.title} by`),
    });
    await expect(onlyCard).toHaveAttribute("aria-current", "true");
    const paletteChord = await page.evaluate(() => {
      const hinted = (navigator as Navigator & { userAgentData?: { platform?: string } })
        .userAgentData?.platform;
      return /mac|iphone|ipad|ipod/i.test(hinted ?? navigator.platform) ? "Meta+k" : "Control+k";
    });
    await page.keyboard.press(paletteChord);
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await expect(palette).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);
    await expect(rows.nth(0)).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => holdsFocus(0)).toBe(true);
    // The second clears the store's selection, so the timeline lets go too.
    await page.keyboard.press("Escape");
    await expect(rows.nth(0)).toHaveAttribute("aria-selected", "false");
    await expect(onlyCard).not.toHaveAttribute("aria-current", "true");
    expect(await holdsFocus(0)).toBe(true);

    await page.getByRole("radio", { name: "Graph" }).click();
    await expect(table).toHaveCount(0);
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
    await expect(page.getByText(/^1 track ·/)).toBeVisible();
  });

  test("the Timeline view lays the set out against the clock and edits it like the panel", async () => {
    // Rooftop holds one track, the streaming one, by now. The local track
    // joins it after, which is the one order the graph has no edge for.
    await page.getByRole("radio", { name: "Timeline" }).click();
    const order = page.getByRole("list", { name: "Running order" });
    await expect(order).toBeVisible();
    await expect(page.getByTestId("time-ruler")).toContainText("0:00");
    // The bottom panel steps aside, so the set is not drawn twice.
    await expect(page.getByRole("button", { name: "Collapse set timeline" })).toHaveCount(0);

    await page
      .getByRole("grid", { name: "Tracks" })
      .getByRole("row", { name: new RegExp(`^${LOCAL_TRACK.title} by`) })
      .click();
    await page.getByRole("button", { name: `Add ${LOCAL_TRACK.title} to the set` }).click();

    const card = (position: number, title: string) =>
      order.getByRole("button", { name: new RegExp(`^Position ${position} of 2, ${title} by`) });
    await expect(card(1, STREAMING_TRACK.title)).toBeVisible();
    await expect(card(2, LOCAL_TRACK.title)).toBeVisible();
    // Each card says when it comes in; the first at the top of the set.
    await expect(card(1, STREAMING_TRACK.title)).toHaveAccessibleName(/comes in at 0:00/);
    // And that Play will pass it over: it is on Spotify, and none is connected.
    await expect(card(1, STREAMING_TRACK.title)).toHaveAccessibleName(
      /on Spotify, which Play will skip/,
    );
    await expect(
      card(1, STREAMING_TRACK.title).locator('[data-spotify-mark="skipped"]'),
    ).toBeVisible();
    await expect(
      order.getByRole("button", {
        name: `No transition from ${STREAMING_TRACK.title} to ${LOCAL_TRACK.title}`,
      }),
    ).toBeVisible();
    // The gap is one of the domain's own checks, listed behind the issue count.
    await page
      .getByRole("group", { name: "Set checks" })
      .getByRole("button", { name: /issues? — show the list$/ })
      .click();
    await expect(page.getByRole("dialog")).toContainText(
      `No transition planned from ${STREAMING_TRACK.title} to ${LOCAL_TRACK.title}`,
    );
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Alt+Left, the panel's own keyboard reorder, through the same action.
    await card(2, LOCAL_TRACK.title).focus();
    const moved = writeLanded(page, "PATCH", /^\/v1\/sets\/[^/]+\/items\/reorder$/);
    await page.keyboard.press("Alt+ArrowLeft");
    await moved;
    await expect(card(1, LOCAL_TRACK.title)).toBeFocused();
    const chip = order.getByRole("button", {
      name: new RegExp(`^Cut from ${LOCAL_TRACK.title} to ${STREAMING_TRACK.title}`),
    });
    await expect(chip).toBeVisible();

    // Selecting a chip and then a card drives the inspector, as the panel does.
    const inspector = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Inspector", exact: true }) });
    await chip.click();
    await expect(chip).toHaveAttribute("aria-current", "true");
    await expect(inspector.getByRole("button", { name: /^Detail/ })).toBeVisible();

    await card(2, STREAMING_TRACK.title).click();
    await expect(card(2, STREAMING_TRACK.title)).toHaveAttribute("aria-current", "true");
    await expect(inspector.getByText(STREAMING_TRACK.title).first()).toBeVisible();
    await expect(inspector.getByRole("button", { name: /^Metadata/ })).toBeVisible();

    // And back: the graph, with the bottom panel holding the same order.
    await page.getByRole("radio", { name: "Graph" }).click();
    await expect(order).toHaveCount(0);
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
    await expect(page.getByText(/^2 tracks ·/)).toBeVisible();
    await expect(
      page.getByRole("button", { name: new RegExp(`^Position 1 of 2, ${LOCAL_TRACK.title} by`) }),
    ).toBeVisible();
  });

  test("signing out ends the session and returns to the sign-in form", async () => {
    // Last, because it ends the account this journey has been building. It
    // goes through the real browser rather than a request with a hand-set
    // header, because sign-out is the one auth route here that CSRF protection
    // guards: the browser's own Origin has to be one AUTH_TRUSTED_ORIGINS
    // accepts, and only a person-driven click proves that it is.
    const sessionCookie = async () =>
      (await page.context().cookies()).find((cookie) =>
        cookie.name.endsWith("better-auth.session_token"),
      );
    expect(await sessionCookie()).toBeDefined();

    await page.getByRole("button", { name: "Account" }).click();
    // The menu says who is signed in before offering the way out — the
    // address is what someone at a shared laptop checks first.
    await expect(page.getByRole("menu", { name: "Account" })).toContainText(ACCOUNT.email);
    await page.getByRole("menuitem", { name: /sign out/i }).click();

    await page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }).click();

    await expect(page.getByRole("button", { name: /^sign in$/i })).toBeVisible();
    expect(await sessionCookie()).toBeUndefined();

    // And the server agrees: a reload re-runs the session probe from nothing
    // the page was holding, and still lands on the form.
    await page.reload();
    await expect(page.getByRole("textbox", { name: "Email" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^sign in$/i })).toBeVisible();
  });

  test("the journey produced no unexpected console errors", () => {
    // Collected across every step above. A React key warning or an unhandled
    // rejection is a real defect that no individual assertion would catch —
    // the duplicate-key bug the set work introduced was exactly this shape.
    expect(consoleErrors).toEqual([]);
  });
});
