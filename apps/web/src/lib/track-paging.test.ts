import { describe, expect, it, vi } from "vitest";

import {
  CursorLoopError,
  MAX_LIBRARY_TRACKS,
  TRACK_PAGE_SIZE,
  walkPages,
  type Page,
} from "./track-paging.js";

/**
 * A fake `/v1/tracks`: `total` rows, cursor = index of the next row.
 *
 * Honours `limit` the way the repository does, so a walk that asks for the
 * wrong page size gets the wrong rows rather than passing by accident.
 */
function library(total: number) {
  return vi.fn(async ({ limit, cursor }: { limit: number; cursor?: string }) => {
    const start = cursor ? Number(cursor) : 0;
    const end = Math.min(total, start + limit);
    const items = Array.from({ length: end - start }, (_, offset) => start + offset);
    return { items, nextCursor: end < total ? String(end) : null } satisfies Page<number>;
  });
}

describe("walkPages", () => {
  it("reads a 5,000-track library whole, the size the app is built for", async () => {
    const fetchPage = library(5000);

    const result = await walkPages(fetchPage);

    expect(result.truncated).toBe(false);
    expect(result.items).toHaveLength(5000);
    // In order and without gaps or repeats: each page continues the last.
    expect(result.items.every((value, index) => value === index)).toBe(true);
    expect(fetchPage).toHaveBeenCalledTimes(50);
  });

  it("asks for the contract's largest page and follows each cursor", async () => {
    const fetchPage = library(250);

    await walkPages(fetchPage);

    expect(fetchPage.mock.calls.map(([request]) => request)).toEqual([
      { limit: TRACK_PAGE_SIZE },
      { limit: TRACK_PAGE_SIZE, cursor: "100" },
      { limit: TRACK_PAGE_SIZE, cursor: "200" },
    ]);
  });

  it("returns an empty library as complete", async () => {
    const result = await walkPages(library(0));

    expect(result).toEqual({ items: [], truncated: false });
  });

  it("stops at the ceiling and says the library is longer", async () => {
    const fetchPage = library(1000);

    const result = await walkPages(fetchPage, { pageSize: 100, maxItems: 300 });

    expect(result.truncated).toBe(true);
    expect(result.items).toHaveLength(300);
    expect(fetchPage).toHaveBeenCalledTimes(3);
  });

  it("does not call a library that ends exactly at the ceiling truncated", async () => {
    // The last page fills the ceiling and carries no cursor: nothing is unread.
    const result = await walkPages(library(300), { pageSize: 100, maxItems: 300 });

    expect(result.truncated).toBe(false);
    expect(result.items).toHaveLength(300);
  });

  it("never asks for more rows than the ceiling leaves room for", async () => {
    const fetchPage = library(1000);

    const result = await walkPages(fetchPage, { pageSize: 100, maxItems: 250 });

    expect(fetchPage.mock.calls.at(-1)?.[0]).toEqual({ limit: 50, cursor: "200" });
    expect(result.items).toHaveLength(250);
    expect(result.truncated).toBe(true);
  });

  it("sits far above the 5,000-track target, so a real library never meets it", () => {
    expect(MAX_LIBRARY_TRACKS).toBeGreaterThanOrEqual(10 * 5000);
  });

  it("fails on a cursor the server has already given rather than looping", async () => {
    const fetchPage = vi.fn(
      async (): Promise<Page<number>> => ({ items: [1], nextCursor: "same" }),
    );

    await expect(walkPages(fetchPage)).rejects.toBeInstanceOf(CursorLoopError);
    // The second sighting is the one that stops it, long before the ceiling.
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it("passes a failed page through rather than returning a short library", async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce({ items: [0, 1], nextCursor: "2" })
      .mockRejectedValueOnce(new Error("Failed to load tracks"));

    await expect(walkPages(fetchPage)).rejects.toThrow("Failed to load tracks");
  });
});
