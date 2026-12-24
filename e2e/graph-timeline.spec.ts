import { test, expect, type BrowserContext, type Locator, type Page } from "@playwright/test";

import { FIXTURE_TRACKS } from "./fixture-library.js";

/**
 * One transition, drawn twice: an edge on the graph and a block in the
 * timeline. This is the trip between the two, and what the edge says about
 * the plan before it is made.
 *
 * The workspace is seeded through the API rather than by hand. Importing,
 * placing and connecting are `workspace.spec.ts`'s journey, and repeating them
 * here would only add ways for this file to fail about something else.
 *
 * What the timeline does with the selection it is handed belongs to the
 * timeline. Here it is enough that it is the view showing, and that the
 * transition is still the one selected.
 */

const ACCOUNT = {
  name: "Graph Planner",
  email: `e2e-graph-timeline-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

/** The browser's own line for the session probe before sign-in; see `workspace.spec.ts`. */
const EXPECTED_CONSOLE_NOISE = [/401 \(Unauthorized\)/];

/**
 * Two routes through four tracks, laid out so they cross.
 *
 * The set plays Strobe, Innerbloom, Opus. Losing It is on the graph and not in
 * the set, so both of its edges are routes the set does not take.
 */
const POSITIONS = {
  Strobe: { x: 0, y: 0 },
  "Losing It": { x: 0, y: 260 },
  Innerbloom: { x: 420, y: 260 },
  Opus: { x: 840, y: 0 },
} as const;
type Title = keyof typeof POSITIONS;

const RUNNING_ORDER: readonly Title[] = ["Strobe", "Innerbloom", "Opus"];

const ROUTES = {
  /** On the path, with a length. */
  first: { from: "Strobe", to: "Innerbloom", technique: "long-blend", bars: 32 },
  /** On the path, and nobody has said how long it is. */
  second: { from: "Innerbloom", to: "Opus", technique: "echo-out", bars: null },
  /** Off the path, crossing it. */
  aside: { from: "Losing It", to: "Opus", technique: "loop-build", bars: 16 },
} as const satisfies Record<
  string,
  { from: Title; to: Title; technique: string; bars: number | null }
>;
type Route = keyof typeof ROUTES;

test.describe.configure({ mode: "serial" });

test.describe("a transition on the graph and in the timeline", () => {
  let context: BrowserContext;
  let page: Page;
  const consoleErrors: string[] = [];
  const transitionIds = {} as Record<Route, string>;

  /** Everything drawn for one edge's label: the word, and the button beside it. */
  const edge = (route: Route) =>
    page.locator(`.react-flow__edgelabel-renderer [data-id="${transitionIds[route]}"]`);
  /** The label itself. Named for the transition, so never the button beside it. */
  const label = (route: Route) =>
    edge(route).getByRole("button", {
      name: new RegExp(` from ${ROUTES[route].from} to ${ROUTES[route].to}, `),
    });
  const editOnEdge = (route: Route) => edge(route).getByRole("button", { name: "Edit in timeline" });

  const viewToggle = (name: "Graph" | "Timeline") => page.getByRole("radio", { name });
  const inspector = () =>
    page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Inspector", exact: true }) });
  const editInInspector = () => inspector().getByRole("button", { name: "Edit in timeline" });
  const showInGraph = () => inspector().getByRole("button", { name: "Show in graph" });

  /** The timeline is up, and the transition came with it. */
  async function expectInTimeline(route: Route) {
    await expect(viewToggle("Timeline")).toBeChecked();
    await expect(page.locator(".react-flow")).toHaveCount(0);
    await expect(inspector().getByText(ROUTES[route].from, { exact: true })).toBeVisible();
    await expect(inspector().getByText(ROUTES[route].to, { exact: true })).toBeVisible();
    await expect(showInGraph()).toBeVisible();
  }

  /** The graph is up, with the edge selected, on the canvas and holding focus. */
  async function expectOnGraph(route: Route) {
    await expect(viewToggle("Graph")).toBeChecked();
    await expect(label(route)).toHaveAccessibleName(/, selected$/);
    await expectOnCanvas(label(route));
    await expect(label(route)).toBeFocused();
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

  async function backToGraph(route: Route) {
    await showInGraph().click();
    await expectOnGraph(route);
  }

  async function call<T>(method: "get" | "post" | "patch", path: string, data?: unknown): Promise<T> {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return (await response.json()) as T;
  }

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await context.newPage();
    page.on("console", (message) => {
      const text = message.text();
      if (message.type() === "error" && !EXPECTED_CONSOLE_NOISE.some((p) => p.test(text))) {
        consoleErrors.push(text);
      }
    });
    page.on("pageerror", (error) => consoleErrors.push(error.message));
  });

  test.afterAll(async () => {
    await context.close();
  });

  test("a graph with two crossing routes and a set along one of them", async () => {
    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await expect(page.getByRole("button", { name: /create a graph/i })).toBeVisible();

    const graph = await call<{ id: string }>("post", "/v1/graphs", { name: "Crossing" });
    await call("post", "/v1/imports/serato", {});
    const { items: tracks } = await call<{ items: { id: string; title: string }[] }>(
      "get",
      "/v1/tracks?limit=100",
    );
    expect(tracks).toHaveLength(FIXTURE_TRACKS.length);
    const trackId = (title: Title) => tracks.find((track) => track.title === title)!.id;

    await call("post", `/v1/graphs/${graph.id}/nodes/batch`, {
      nodes: Object.entries(POSITIONS).map(([title, at]) => ({
        trackId: trackId(title as Title),
        ...at,
      })),
    });
    for (const [route, { from, to, technique, bars }] of Object.entries(ROUTES)) {
      const { id } = await call<{ id: string }>("post", "/v1/transitions", {
        fromTrackId: trackId(from),
        toTrackId: trackId(to),
        technique,
        tags: [],
      });
      transitionIds[route as Route] = id;
      if (bars !== null) await call("patch", `/v1/transitions/${id}`, { bars });
    }
    const set = await call<{ id: string }>("post", "/v1/sets", { name: "Friday" });
    for (const title of RUNNING_ORDER) {
      await call("post", `/v1/sets/${set.id}/items`, { trackId: trackId(title) });
    }

    await page.reload();
    await expect(label("first")).toBeVisible();
  });

  test("an edge says its technique, its length, and its place in the set", async () => {
    await expect(label("first")).toHaveText(/1 → 2\s*Long blend\s*32 bars/);
    await expect(label("first")).toHaveAccessibleName(
      "Long blend from Strobe to Innerbloom, 32 bars, 1 to 2 in the set",
    );

    // A length nobody has set is a dash, and said in words. Never a zero.
    await expect(label("second")).toHaveText(/2 → 3\s*Echo out\s*— bars/);
    await expect(label("second")).toHaveAccessibleName(
      "Echo out from Innerbloom to Opus, length not set, 2 to 3 in the set",
    );

    // Off the set's path: no numbers, and called what it is.
    await expect(label("aside")).toHaveText(/^\s*Loop build\s*16 bars\s*$/);
    await expect(label("aside")).toHaveAccessibleName(
      "Loop build from Losing It to Opus, 16 bars, alternative route",
    );
  });

  test("one click selects, and offers the timeline beside the label and in the inspector", async () => {
    await expect(editOnEdge("first")).toHaveCount(0);
    await label("first").click();

    await expect(viewToggle("Graph")).toBeChecked();
    await expect(label("first")).toHaveAccessibleName(/, selected$/);
    await expect(editInInspector()).toBeVisible();
    await expect(editOnEdge("first")).toBeVisible();

    // The button is on no label, its own included.
    const button = (await editOnEdge("first").boundingBox())!;
    for (const route of Object.keys(ROUTES) as Route[]) {
      const box = (await label(route).boundingBox())!;
      const apart =
        button.x >= box.x + box.width ||
        button.x + button.width <= box.x ||
        button.y >= box.y + box.height ||
        button.y + button.height <= box.y;
      expect(apart, `the button covers the ${route} label`).toBe(true);
    }
  });

  test("the button on the edge opens the timeline, and Show in graph comes back", async () => {
    await editOnEdge("first").click();
    await expectInTimeline("first");
    await backToGraph("first");
  });

  test("the button in the inspector does the same", async () => {
    await label("second").click();
    await editInInspector().click();
    await expectInTimeline("second");
    await backToGraph("second");
  });

  test("double-clicking an edge opens it, on its label or on its line", async () => {
    // A different edge from the selected one, so the first click has to select.
    await label("aside").dblclick();
    await expectInTimeline("aside");
    await backToGraph("aside");

    // A point on the line itself, a fifth of the way along: clear of the
    // label at the middle, of the node at the end, and of the crossing.
    const line = page.locator(
      `.react-flow__edge[data-id="${transitionIds.first}"] .react-flow__edge-path`,
    );
    const at = await line.evaluate((element) => {
      const path = element as SVGPathElement;
      const point = path
        .getPointAtLength(path.getTotalLength() * 0.2)
        .matrixTransform(path.getScreenCTM()!);
      return { x: point.x, y: point.y };
    });
    await page.mouse.dblclick(at.x, at.y);
    await expectInTimeline("first");
    await backToGraph("first");
  });

  test("E on the selected edge opens it, and the shortcut reference says so", async () => {
    await label("second").click();
    await page.keyboard.press("e");
    await expectInTimeline("second");
    await backToGraph("second");

    await page.keyboard.press("?");
    const reference = page.getByRole("dialog");
    await expect(reference).toContainText("Edit the selected transition in the timeline");
    await page.keyboard.press("Escape");
    await expect(reference).toHaveCount(0);
  });

  test("the command palette goes there and back", async () => {
    const chord = await page.evaluate(() =>
      /mac|iphone|ipad|ipod/i.test(
        (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
          ?.platform ?? navigator.platform,
      )
        ? "Meta+k"
        : "Control+k",
    );
    const palette = page.getByRole("dialog", { name: "Command palette" });
    const run = async (command: string) => {
      await page.keyboard.press(chord);
      const field = palette.getByRole("searchbox", { name: /search commands/i });
      await field.fill(command);
      const item = palette.getByRole("menuitem", { name: new RegExp(`^${command}`) });
      // The first match takes the highlight, and Enter runs what is highlighted.
      await expect(field).toHaveAttribute(
        "aria-activedescendant",
        (await item.getAttribute("id"))!,
      );
      await page.keyboard.press("Enter");
      await expect(palette).toHaveCount(0);
    };

    await label("first").click();
    await run("Edit transition in timeline");
    await expectInTimeline("first");
    await run("Show transition in graph");
    await expect(viewToggle("Graph")).toBeChecked();
    await expect(label("first")).toHaveAccessibleName(/, selected$/);
    await expectOnCanvas(label("first"));
  });

  test("a technique dragged from the legend onto an edge changes it, and is saved", async () => {
    await page.getByRole("button", { name: "Legend", exact: true }).click();
    const legend = page.getByRole("region", { name: "Transition legend" });
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        response.url().endsWith(`/v1/transitions/${transitionIds.second}`),
    );
    await legend.getByText("Filter sweep", { exact: true }).dragTo(label("second"));
    expect((await saved).ok()).toBe(true);
    await expect(label("second")).toHaveText(/2 → 3\s*Filter sweep\s*— bars/);

    await page.reload();
    await expect(label("second")).toHaveText(/2 → 3\s*Filter sweep\s*— bars/);
    // The others were flown over and left alone.
    await expect(label("first")).toHaveText(/Long blend/);
    await expect(label("aside")).toHaveText(/Loop build/);
  });

  test("nothing on the way logged an error", () => {
    expect(consoleErrors).toEqual([]);
  });
});
