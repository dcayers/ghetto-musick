import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "./api.js";
import * as setApi from "./set-api.js";
import {
  ACTIVE_SET_KEY,
  loadInitialSet,
  pickInitialSet,
  readRememberedSetId,
  rememberActiveSet,
} from "./active-set.js";

vi.mock("./set-api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof setApi>()),
  listSets: vi.fn(),
  getSet: vi.fn(),
}));

const sets = vi.mocked(setApi);

type Summary = Awaited<ReturnType<typeof setApi.listSets>>[number];
type Detail = Awaited<ReturnType<typeof setApi.getSet>>;

function summary(id: string, name = id): Summary {
  return {
    id,
    workspaceId: "w1",
    name,
    targetBpm: null,
    targetKey: null,
    version: 1,
    createdAt: "2026-12-19T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
    itemCount: 0,
  };
}

function detail(id: string): Detail {
  const { itemCount: _count, ...set } = summary(id);
  return { set, items: [] };
}

beforeEach(() => {
  vi.clearAllMocks();
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("pickInitialSet", () => {
  it("opens the remembered set when it is still in the workspace", () => {
    expect(pickInitialSet([summary("a"), summary("b")], "b")?.id).toBe("b");
  });

  it("falls back to the newest set when the remembered one is gone", () => {
    expect(pickInitialSet([summary("a"), summary("b")], "deleted")?.id).toBe("a");
  });

  it("opens the newest set when nothing is remembered", () => {
    expect(pickInitialSet([summary("a"), summary("b")], null)?.id).toBe("a");
  });

  it("opens nothing in a workspace with no sets", () => {
    expect(pickInitialSet([], "a")).toBeNull();
  });
});

describe("remembering the open set", () => {
  it("round-trips an id and forgets it on null", () => {
    rememberActiveSet("s1");
    expect(readRememberedSetId()).toBe("s1");
    rememberActiveSet(null);
    expect(readRememberedSetId()).toBeNull();
  });

  it("treats storage that throws as nothing remembered", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
    });
    expect(() => rememberActiveSet("s1")).not.toThrow();
    expect(readRememberedSetId()).toBeNull();
  });
});

describe("loadInitialSet", () => {
  it("loads the remembered set", async () => {
    localStorage.setItem(ACTIVE_SET_KEY, "b");
    sets.listSets.mockResolvedValueOnce([summary("a"), summary("b")]);
    sets.getSet.mockResolvedValueOnce(detail("b"));

    expect((await loadInitialSet())?.set.id).toBe("b");
    expect(sets.getSet).toHaveBeenCalledWith("b");
  });

  it("forgets a remembered id the workspace no longer has", async () => {
    localStorage.setItem(ACTIVE_SET_KEY, "deleted");
    sets.listSets.mockResolvedValueOnce([summary("a")]);
    sets.getSet.mockResolvedValueOnce(detail("a"));

    expect((await loadInitialSet())?.set.id).toBe("a");
    expect(readRememberedSetId()).toBeNull();
  });

  it("falls back once when the chosen set is deleted between the list and the read", async () => {
    localStorage.setItem(ACTIVE_SET_KEY, "b");
    sets.listSets.mockResolvedValueOnce([summary("a"), summary("b")]);
    sets.getSet.mockRejectedValueOnce(new ApiError("Set not found", 404));
    sets.getSet.mockResolvedValueOnce(detail("a"));

    expect((await loadInitialSet())?.set.id).toBe("a");
    expect(readRememberedSetId()).toBeNull();
  });

  it("returns null for a workspace with no sets", async () => {
    sets.listSets.mockResolvedValueOnce([]);
    expect(await loadInitialSet()).toBeNull();
    expect(sets.getSet).not.toHaveBeenCalled();
  });

  it("lets any other failure through to the error screen", async () => {
    sets.listSets.mockResolvedValueOnce([summary("a")]);
    sets.getSet.mockRejectedValueOnce(new ApiError("Boom", 500));
    await expect(loadInitialSet()).rejects.toThrow("Boom");
  });
});
