import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";

/**
 * A mix in the set between songs that are not on the canvas.
 *
 * A song dragged from the library to the Timeline joins the set and is not
 * placed on the graph. A mix into it used to be gone after a reload, because
 * the page only heard of the mixes between songs the canvas held. These steps
 * are the ones a DJ took to lose one, and then the two views agreeing about it.
 */

const ACCOUNT = {
  name: "Off Canvas",
  email: `e2e-off-canvas-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

/** On the canvas and in the set from the start. */
const STROBE = "Strobe";
const INNERBLOOM = "Innerbloom";
/** In the library only. */
const OPUS = "Opus";

const NODES = /^\/v1\/graphs\/[^/]+\/nodes\/batch$/;
const NODES_OFF = /^\/v1\/graphs\/[^/]+\/nodes\/batch-remove$/;
const SET_ITEMS = /^\/v1\/sets\/[^/]+\/items$/;
const TRANSITIONS = /^\/v1\/transitions$/;
const TRANSITION = /^\/v1\/transitions\/[^/]+$/;

const isTo = (request: Request, method: string, path: RegExp) =>
  request.method() === method && path.test(new URL(request.url()).pathname);

interface GraphDetail {
  readonly nodes: readonly { readonly id: string; readonly track: { readonly title: string } }[];
  readonly transitions: readonly { readonly id: string }[];
}

test.describe.configure({ mode: "serial" });

test.describe("a mix between songs that are not on the canvas", () => {
  let context: BrowserContext;
  let page: Page;
  let graphId: string;
  /** Errors, and anything React Flow has to say about what it was given. */
  const complaints: string[] = [];

  const order = () => page.getByRole("list", { name: "Running order" });
  const clip = (position: number, title: string) =>
    order().getByRole("button", { name: new RegExp(`^Position ${position} of \\d+, ${title} by`) });
  const mix = (from: string, to: string) =>
    order().getByRole("button", { name: new RegExp(`^Blend from ${from} to ${to}`) });
  const slot = (from: string, to: string) =>
    order().getByRole("button", { name: `No transition from ${from} to ${to}. Add one` });
  const libraryRow = (title: string) =>
    page
      .getByRole("grid", { name: "Tracks" })
      .getByRole("row", { name: new RegExp(`^${title} by`) });
  const node = (title: string) =>
    page.locator(".react-flow__node").filter({ hasText: title });
  const edges = () => page.locator(".react-flow__edge");
  const edgeLabel = (from: string, to: string) =>
    page
      .locator(".react-flow__edgelabel-renderer")
      .getByRole("button", { name: new RegExp(`^Blend from ${from} to ${to}, `) });
  const said = (text: string) => page.getByRole("status").filter({ hasText: text });
  const show = (view: "Graph" | "Timeline") => page.getByRole("radio", { name: view }).click();

  const landed = (method: string, path: RegExp) =>
    page.waitForResponse((response) => isTo(response.request(), method, path) && response.ok());

  async function call<T>(method: "get" | "post", path: string, data?: unknown): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }

  const stored = () => call<GraphDetail>("get", `/v1/graphs/${graphId}`);
  const storedNodes = async () => (await stored()).nodes.map(({ track }) => track.title).sort();

  /** On the canvas, and not under or over another song. */
  async function expectClear(title: string, others: readonly string[]) {
    const box = (await node(title).boundingBox())!;
    for (const other of others) {
      const at = (await node(other).boundingBox())!;
      const apart =
        box.x >= at.x + at.width ||
        box.x + box.width <= at.x ||
        box.y >= at.y + at.height ||
        box.y + box.height <= at.y;
      expect(apart, `${title} is drawn over ${other}`).toBe(true);
    }
  }

  async function expectOnCanvas(target: Locator) {
    await expect
      .poll(async () => {
        const [box, canvas] = await Promise.all([
          target.boundingBox(),
          page.locator(".react-flow").boundingBox(),
        ]);
        return (
          box !== null &&
          canvas !== null &&
          box.x >= canvas.x &&
          box.y >= canvas.y &&
          box.x + box.width <= canvas.x + canvas.width &&
          box.y + box.height <= canvas.y + canvas.height
        );
      })
      .toBe(true);
  }

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("console", (message) => {
      const text = message.text();
      // The browser's own line for the session probe before sign-in.
      if (/401 \(Unauthorized\)/.test(text)) return;
      if (message.type() === "error" || /React Flow/i.test(text)) complaints.push(text);
    });
    page.on("pageerror", (error) => complaints.push(error.message));

    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await expect(page.getByRole("button", { name: /create a graph/i })).toBeVisible();

    graphId = (await call<{ id: string }>("post", "/v1/graphs", { name: "Friday's graph" })).id;
    await call("post", "/v1/imports/serato", {});
    const { items } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    const idOf = (title: string) => items.find((track) => track.title === title)!.id;
    await call("post", `/v1/graphs/${graphId}/nodes/batch`, {
      nodes: [STROBE, INNERBLOOM].map((title, index) => ({
        trackId: idOf(title),
        x: index * 320,
        y: 0,
      })),
    });
    const set = await call<{ id: string }>("post", "/v1/sets", { name: "Friday" });
    for (const title of [STROBE, INNERBLOOM]) {
      await call("post", `/v1/sets/${set.id}/items`, { trackId: idOf(title) });
    }
    await page.reload();
    await show("Timeline");
    await expect(clip(2, INNERBLOOM)).toBeVisible();
  });

  test.afterAll(async () => {
    await context.close();
  });

  test("a mix into a song from the library puts that song on the canvas, and says so", async () => {
    const added = landed("POST", SET_ITEMS);
    await libraryRow(OPUS).dragTo(page.getByTestId("timeline-scroller"), {
      targetPosition: { x: 600, y: 300 },
    });
    await added;
    await expect(clip(3, OPUS)).toBeVisible();
    // In the set, and only there.
    expect(await storedNodes()).toEqual([INNERBLOOM, STROBE]);

    await slot(INNERBLOOM, OPUS).click();
    const made = Promise.all([landed("POST", TRANSITIONS), landed("POST", NODES)]);
    await page.getByRole("menuitem", { name: "Blend", exact: true }).click();
    await expect(
      said(
        `Blend added from ${INNERBLOOM} to ${OPUS}. Its length is not set yet. ${OPUS} is now on the canvas too.`,
      ),
    ).toHaveCount(1);
    await made;
    await expect(mix(INNERBLOOM, OPUS)).toBeVisible();
    expect(await storedNodes()).toEqual([INNERBLOOM, OPUS, STROBE]);
  });

  test("one undo takes both back, and one redo puts both there again", async () => {
    // Twice round: the server makes the mix again under the id it had.
    for (let round = 0; round < 2; round += 1) {
      const undone = Promise.all([landed("DELETE", TRANSITION), landed("POST", NODES_OFF)]);
      await page.getByRole("button", { name: /^Undo Draw Blend/ }).click();
      await undone;
      await expect(slot(INNERBLOOM, OPUS)).toBeVisible();
      expect(await storedNodes()).toEqual([INNERBLOOM, STROBE]);

      const redone = Promise.all([landed("POST", TRANSITIONS), landed("POST", NODES)]);
      await page.getByRole("button", { name: /^Redo Draw Blend/ }).click();
      await redone;
      await expect(mix(INNERBLOOM, OPUS)).toBeVisible();
      expect(await storedNodes()).toEqual([INNERBLOOM, OPUS, STROBE]);
    }
  });

  test("it is still on the Timeline after a reload, and the Graph shows the edge", async () => {
    await page.reload();
    await expect(clip(3, OPUS)).toBeVisible();
    await expect(mix(INNERBLOOM, OPUS)).toBeVisible();

    await show("Graph");
    await expect(edgeLabel(INNERBLOOM, OPUS)).toBeVisible();
    await expect(edges()).toHaveCount(1);
    await expect(page.locator(".react-flow__node")).toHaveCount(3);
    await expectClear(OPUS, [STROBE, INNERBLOOM]);
  });

  test("with a song taken off the canvas, the Timeline keeps the mix and the Graph draws no edge", async () => {
    await node(OPUS).click();
    await page.keyboard.press("Delete");
    await expect(said(`Removed ${OPUS}. Its 1 transition stay in the workspace.`)).toHaveCount(1);
    await expect(edges()).toHaveCount(0);
    await expect.poll(storedNodes).toEqual([INNERBLOOM, STROBE]);

    // The page now has a mix it cannot draw, from its first read on.
    await page.reload();
    await expect(node(INNERBLOOM)).toBeVisible();
    await expect(node(OPUS)).toHaveCount(0);
    await expect(edges()).toHaveCount(0);
    expect((await stored()).transitions).toHaveLength(1);

    await show("Timeline");
    await expect(mix(INNERBLOOM, OPUS)).toBeVisible();
    await expect(slot(INNERBLOOM, OPUS)).toHaveCount(0);
  });

  test("Show in graph puts the song on the canvas and goes to the edge", async () => {
    await mix(INNERBLOOM, OPUS).click();
    const added = landed("POST", NODES);
    await page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Inspector", exact: true }) })
      .getByRole("button", { name: "Show in graph" })
      .click();
    await added;

    await expect(
      said(`Blend from ${INNERBLOOM} to ${OPUS}, shown on the graph. ${OPUS} was not on it, and is now.`),
    ).toHaveCount(1);
    await expect(edgeLabel(INNERBLOOM, OPUS)).toHaveAccessibleName(/, selected$/);
    await expectOnCanvas(edgeLabel(INNERBLOOM, OPUS));
    await expect(edgeLabel(INNERBLOOM, OPUS)).toBeFocused();
    await expectClear(OPUS, [STROBE, INNERBLOOM]);
    expect(await storedNodes()).toEqual([INNERBLOOM, OPUS, STROBE]);

    // It is an edit like any other place, and takes back only itself.
    await page.getByRole("button", { name: `Undo Place ${OPUS}` }).click();
    await expect(node(OPUS)).toHaveCount(0);
    await show("Timeline");
    await expect(mix(INNERBLOOM, OPUS)).toBeVisible();
  });

  test("and the console has nothing to say about any of it", () => {
    expect(complaints).toEqual([]);
  });
});
