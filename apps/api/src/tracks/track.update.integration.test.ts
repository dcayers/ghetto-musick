import { describe, expect, it, beforeEach } from "vitest";
import { newId, updateTrackSchema } from "@flowgraph/contracts";
import { scoreTransition } from "@flowgraph/domain";

import { useDatabase, seedTrack, seedWorkspace } from "../testing/harness.js";
import { GraphRepository } from "../graphs/graph.repository.js";
import { GraphService } from "../graphs/graph.service.js";
import { TrackRepository } from "./track.repository.js";
import { TrackNotFoundError, TrackService } from "./track.service.js";

/**
 * Rating a track's energy, against real Postgres.
 *
 * Energy is the first field on a track that the user writes and Serato does
 * not, so what matters is that the write lands on exactly one row, in the
 * caller's workspace, and that every other writer of the row leaves it alone.
 * The re-import half of that is asserted beside the import's other
 * "leaves the user's own work alone" cases; isolation is in
 * `tenant-isolation.integration.test.ts`, and the values Serato writes as well
 * are in `track-by-hand.integration.test.ts`.
 */
describe("rating a track's energy", () => {
  const db = useDatabase();

  let workspaceId: string;
  let service: TrackService;

  beforeEach(async () => {
    workspaceId = (await seedWorkspace(db())).workspaceId;
    service = new TrackService(new TrackRepository(db()));
  });

  it("starts unrated, not at a default", async () => {
    const trackId = await seedTrack(db(), workspaceId);
    expect((await service.getById(workspaceId, trackId)).energy).toBeNull();
  });

  it("stores the rating and returns the whole track", async () => {
    const trackId = await seedTrack(db(), workspaceId, { title: "Strobe" });
    const before = await service.getById(workspaceId, trackId);

    const rated = await service.update(workspaceId, trackId, { energy: 4 });

    expect(rated.energy).toBe(4);
    expect(rated.title).toBe("Strobe");
    // The concurrency token moves with every write to the row (plan §6.3).
    expect(rated.version).toBe(before.version + 1);
    expect((await service.getById(workspaceId, trackId)).energy).toBe(4);
    // And it is in the page the library loads, not only in the single read.
    const page = await service.list(workspaceId, { limit: 50 });
    expect(page.items.find((track) => track.id === trackId)?.energy).toBe(4);
  });

  it("clears the rating with an explicit null", async () => {
    const trackId = await seedTrack(db(), workspaceId);
    await service.update(workspaceId, trackId, { energy: 2 });

    const cleared = await service.update(workspaceId, trackId, { energy: null });

    expect(cleared.energy).toBeNull();
  });

  it("changes only the track it was asked to", async () => {
    const rated = await seedTrack(db(), workspaceId, { title: "Rated" });
    const other = await seedTrack(db(), workspaceId, { title: "Other" });

    await service.update(workspaceId, rated, { energy: 5 });

    expect((await service.getById(workspaceId, other)).energy).toBeNull();
  });

  it("reports a track that does not exist, or was deleted, as not found", async () => {
    await expect(service.update(workspaceId, newId(), { energy: 3 })).rejects.toBeInstanceOf(
      TrackNotFoundError,
    );

    const trackId = await seedTrack(db(), workspaceId);
    await db().track.update({ where: { id: trackId }, data: { deletedAt: new Date() } });
    await expect(service.update(workspaceId, trackId, { energy: 3 })).rejects.toBeInstanceOf(
      TrackNotFoundError,
    );
    expect((await db().track.findUniqueOrThrow({ where: { id: trackId } })).energy).toBeNull();
  });

  it("accepts only whole steps from 1 to 5, or null, at the contract", () => {
    for (const energy of [1, 3, 5, null]) {
      expect(updateTrackSchema.safeParse({ energy }).success, `energy ${energy}`).toBe(true);
    }
    for (const energy of [0, 6, -1, 2.5, "3"]) {
      expect(updateTrackSchema.safeParse({ energy }).success, `energy ${energy}`).toBe(false);
    }
    // An empty or misspelled body is a 400, not a 200 that changed nothing.
    expect(updateTrackSchema.safeParse({}).success).toBe(false);
    expect(updateTrackSchema.safeParse({ enrgy: 3 }).success).toBe(false);
  });

  it("refuses an out-of-range rating in the database too", async () => {
    // The check constraint, for every writer that is not the HTTP API.
    const trackId = await seedTrack(db(), workspaceId);
    for (const energy of [0, 6]) {
      await expect(
        db().track.update({ where: { id: trackId }, data: { energy } }),
      ).rejects.toThrow();
    }
    expect((await db().track.findUniqueOrThrow({ where: { id: trackId } })).energy).toBeNull();
  });

  describe("and transition scores", () => {
    let graphs: GraphService;

    beforeEach(() => {
      graphs = new GraphService(new GraphRepository(db()));
    });

    it("counts the energy step between two rated tracks, and nothing for an unrated one", async () => {
      // Same tempo and key, so harmonic and tempo both score 1 and the
      // overall moves only with energy.
      const from = await seedTrack(db(), workspaceId, { title: "From" });
      const to = await seedTrack(db(), workspaceId, { title: "To" });
      const input = (technique: "blend" | "cut" | "echo-out") => ({
        fromTrackId: from,
        toTrackId: to,
        technique,
        tags: [],
      });

      const unrated = await graphs.createTransition(workspaceId, input("blend"));

      // One side rated is still unknown: a step needs two ends.
      await service.update(workspaceId, from, { energy: 1 });
      const halfRated = await graphs.createTransition(workspaceId, input("cut"));
      expect(halfRated.score).toBe(unrated.score);

      // A jump from 1 to 5 is as far as the scale goes, so the score drops.
      await service.update(workspaceId, to, { energy: 5 });
      const jump = await graphs.createTransition(workspaceId, input("echo-out"));
      // The scorer's own answer for the same pair, so this stays a test of
      // "the rating reaches the scorer" and not a second copy of its weights.
      const pair = { bpm: 124, keySignature: "8A", tags: [] };
      const expected = scoreTransition(
        { ...pair, id: from, energy: 1 },
        { ...pair, id: to, energy: 5 },
      ).overall;
      expect(jump.score).toBeCloseTo(expected, 3);
      expect(expected).toBeLessThan(unrated.score ?? 0);
    });

    it("leaves a transition's stored score alone when its tracks are rated later", async () => {
      const from = await seedTrack(db(), workspaceId, { title: "From" });
      const to = await seedTrack(db(), workspaceId, { title: "To" });
      const drawn = await graphs.createTransition(workspaceId, {
        fromTrackId: from,
        toTrackId: to,
        technique: "blend",
        tags: [],
      });

      await service.update(workspaceId, from, { energy: 1 });
      await service.update(workspaceId, to, { energy: 5 });

      const stored = await db().transition.findUniqueOrThrow({ where: { id: drawn.id } });
      expect(Number(stored.score)).toBe(drawn.score);
    });
  });
});
