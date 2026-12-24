import { describe, expect, it, beforeEach } from "vitest";
import { listTracksQuerySchema, newId } from "@flowgraph/contracts";

import { useDatabase, seedWorkspace } from "../testing/harness.js";
import { TrackRepository } from "./track.repository.js";
import { TrackService } from "./track.service.js";

/**
 * A 5,000-track library, walked page by page the way the web app does.
 *
 * The library sorts and filters client-side over every track, so the web app
 * follows `nextCursor` from the first page to the last. Two things can make
 * that walk silently short or long, and neither shows up with the handful of
 * rows the other tests seed:
 *
 * - **Ties on `createdAt`.** An import inserts in bulk, and every row of one
 *   statement gets the same `now()`. The cursor then rests entirely on the id
 *   half of the (createdAt DESC, id DESC) order; if that were not a total
 *   order, pages would overlap or skip.
 * - **Scale.** 5,000 is the library size the app is sized for. The walk has
 *   to reach the end at the contract's 100-row page, not stop at some page
 *   count that happened to suffice for a test fixture.
 *
 * Queries are parsed with the contract's own schema, as the controller does,
 * so a limit the contract would refuse cannot pass here.
 */

const LIBRARY_SIZE = 5000;
const PAGE = "100";

describe("listing a 5,000-track library", () => {
  const db = useDatabase();

  let workspaceId: string;
  let service: TrackService;

  beforeEach(async () => {
    workspaceId = (await seedWorkspace(db())).workspaceId;
    service = new TrackService(new TrackRepository(db()));

    // One statement, so every row shares one `createdAt` — the bulk-import case.
    await db().track.createMany({
      data: Array.from({ length: LIBRARY_SIZE }, (_, index) => ({
        id: newId(),
        workspaceId,
        title: `Track ${index}`,
        artist: `Artist ${index % 400}`,
        importedBpm: 118 + (index % 14),
        importedKeySignature: `${(index % 12) + 1}A`,
        tags: [],
      })),
    });
  });

  it("reaches every track exactly once by following the cursor", async () => {
    const seen = new Set<string>();
    let pages = 0;
    let cursor: string | null = null;

    const started = performance.now();
    do {
      const query = listTracksQuerySchema.parse({ limit: PAGE, ...(cursor ? { cursor } : {}) });
      const page = await service.list(workspaceId, query);
      pages += 1;
      for (const track of page.items) {
        expect(seen.has(track.id), `track ${track.id} returned twice`).toBe(false);
        seen.add(track.id);
      }
      cursor = page.nextCursor;
      // A loop guard for the test itself: a repeating cursor would otherwise
      // run until the timeout and report as slowness.
      expect(pages).toBeLessThanOrEqual(LIBRARY_SIZE / 100 + 1);
    } while (cursor);
    const elapsed = performance.now() - started;

    expect(seen.size).toBe(LIBRARY_SIZE);
    expect(pages).toBe(LIBRARY_SIZE / 100);
    // Recorded rather than asserted tightly: the budget that matters is the
    // browser's, measured by `pnpm perf:library`. This catches an order of
    // magnitude — a missing index turns 50 pages into seconds each.
    console.info(`walked ${seen.size} tracks in ${pages} pages, ${Math.round(elapsed)} ms`);
    expect(elapsed).toBeLessThan(10_000);
  });

  it("refuses a page larger than the contract allows", () => {
    expect(() => listTracksQuerySchema.parse({ limit: "101" })).toThrow();
  });
});
