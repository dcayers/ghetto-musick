import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The layout the store keeps in `localStorage`, across a reload.
 *
 * The store reads it once, as the module loads, so each "reload" here is a
 * fresh import of the module over the same storage.
 */

const KEY = "flowgraph.workspace.v4";

function stubStorage(initial: Record<string, string> = {}): Map<string, string> {
  const data = new Map(Object.entries(initial));
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  });
  return data;
}

async function reload() {
  vi.resetModules();
  return (await import("./workspace.js")).useWorkspace;
}

describe("the view across reloads", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("opens on the graph when nothing is stored", async () => {
    stubStorage();
    expect((await reload()).getState().view).toBe("graph");
  });

  it("reopens on the view that was showing", async () => {
    const data = stubStorage();

    (await reload()).getState().setView("list");
    expect(JSON.parse(data.get(KEY)!)).toMatchObject({ view: "list" });

    expect((await reload()).getState().view).toBe("list");
  });

  it("keeps the view when another layout preference is saved after it", async () => {
    stubStorage();

    const store = await reload();
    store.getState().setView("timeline");
    store.getState().setOverlayMetric("bpm");

    const next = (await reload()).getState();
    expect(next.view).toBe("timeline");
    expect(next.overlayMetric).toBe("bpm");
  });

  it("falls back to the graph for a view this build does not have", async () => {
    stubStorage({ [KEY]: JSON.stringify({ view: "kanban" }) });
    expect((await reload()).getState().view).toBe("graph");
  });
});
