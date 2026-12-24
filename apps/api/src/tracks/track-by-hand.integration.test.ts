import { beforeEach, describe, expect, it } from "vitest";
import { rankBetween, scoreTransition } from "@flowgraph/domain";
import type { UpdateTrackInput } from "@flowgraph/contracts";
import type { SeratoTrackManifest } from "@flowgraph/serato";

import { seedTrack, seedWorkspace, useDatabase } from "../testing/harness.js";
import { GraphRepository } from "../graphs/graph.repository.js";
import { GraphService } from "../graphs/graph.service.js";
import { ImportRepository } from "../imports/import.repository.js";
import { ImportService } from "../imports/import.service.js";
import { ConnectedAccountRepository } from "../integrations/connected-account.repository.js";
import { InMemoryPendingAuthorizations } from "../integrations/spotify/pending-authorizations.js";
import { SpotifyConnectionService } from "../integrations/spotify/spotify-connection.service.js";
import { SpotifyImportRepository } from "../integrations/spotify/spotify-import.repository.js";
import { SpotifyImportService } from "../integrations/spotify/spotify-import.service.js";
import { FakeSpotifyApi, trackEntry } from "../integrations/spotify/testing/fake-spotify-api.js";
import { TokenCipher } from "../integrations/token-cipher.js";
import { SetRepository } from "../sets/set.repository.js";
import { SetVersionRepository } from "../sets/set-version.repository.js";
import { SetVersionService } from "../sets/set-version.service.js";
import { TrackRepository } from "./track.repository.js";
import { TrackService } from "./track.service.js";

/**
 * A tempo, key and first beat set by hand, against real Postgres — ADR-0019.
 *
 * The rule is about who may write what, so it is checked with the real
 * writers: a value is set through the service the PATCH calls, and the imports
 * run over it afterwards.
 */

const SPOTIFY_ID = "56GaYWGPrKJt6e6SGKKiUD";
const BY_HAND = { bpm: 128.25, keySignature: "4B", firstBeatSeconds: 0.422 } as const;

const listed = (over: Partial<SeratoTrackManifest> = {}): SeratoTrackManifest => ({
  filePath: null,
  location: "streaming",
  fileType: "streaming",
  title: "Awake",
  artist: "Solomun",
  album: null,
  genre: "Melodic House",
  bpm: 124,
  key: "6A",
  durationSeconds: 508,
  streamingProvider: "spotify",
  streamingId: SPOTIFY_ID,
  ...over,
});

const onDisk: Partial<SeratoTrackManifest> = {
  filePath: "Users/dj/Music/Awake.mp3",
  location: "file",
  fileType: "mp3",
  streamingProvider: null,
  streamingId: null,
};

describe("a tempo, key and first beat set by hand", () => {
  const db = useDatabase();

  let workspaceId: string;
  let userId: string;
  let tracks: TrackService;

  beforeEach(async () => {
    ({ workspaceId, userId } = await seedWorkspace(db()));
    tracks = new TrackService(new TrackRepository(db()));
  });

  /** One Serato import of these entries, no file of which is on this computer. */
  const importSerato = (...manifests: SeratoTrackManifest[]) =>
    new ImportService(
      new ImportRepository(db()),
      { discoverRoots: () => [], scan: () => ({ root: "/x", tracks: [] }) },
      ["/nonexistent"],
    ).applyManifests(workspaceId, manifests);

  const onlyTrack = async () => {
    const { items } = await tracks.list(workspaceId, { limit: 50 });
    expect(items).toHaveLength(1);
    return items[0]!;
  };

  const set = async (input: UpdateTrackInput) =>
    tracks.update(workspaceId, (await onlyTrack()).id, input);

  describe("on a track", () => {
    it("are kept, returned and marked, one track read or a page of them", async () => {
      const trackId = await seedTrack(db(), workspaceId, { bpm: 124, keySignature: "8A" });
      const before = await tracks.getById(workspaceId, trackId);
      expect(before).toMatchObject({
        setByHand: { bpm: false, keySignature: false },
        firstBeatSeconds: null,
      });

      const after = await tracks.update(workspaceId, trackId, BY_HAND);

      expect(after).toEqual({
        ...before,
        ...BY_HAND,
        setByHand: { bpm: true, keySignature: true },
        // One write, one step, as for a rating.
        version: before.version + 1,
        updatedAt: after.updatedAt,
      });
      expect(await tracks.getById(workspaceId, trackId)).toEqual(after);
      expect(await onlyTrack()).toEqual(after);
    });

    it("are each changed alone, with the rating or without it", async () => {
      await seedTrack(db(), workspaceId, { bpm: 124, keySignature: "8A" });
      await set({ ...BY_HAND, energy: 4 });

      expect(await set({ energy: 5 })).toMatchObject({ ...BY_HAND, energy: 5 });
      expect(await set({ bpm: 90 })).toMatchObject({ ...BY_HAND, energy: 5, bpm: 90 });
      expect(await set({ firstBeatSeconds: null })).toMatchObject({
        bpm: 90,
        keySignature: BY_HAND.keySignature,
        energy: 5,
        firstBeatSeconds: null,
      });
    });

    it("come back as they are stored: the first beat to the millisecond", async () => {
      await seedTrack(db(), workspaceId);
      expect((await set({ firstBeatSeconds: 0.42236 })).firstBeatSeconds).toBe(0.422);
      expect((await set({ firstBeatSeconds: 0 })).firstBeatSeconds).toBe(0);
    });

    it("are marked on a track that was typed in whole", async () => {
      const typed = { title: "Awake", artist: "Solomun", tags: [] };

      expect(await tracks.create(workspaceId, { ...typed, bpm: 128 })).toMatchObject({
        bpm: 128,
        keySignature: null,
        setByHand: { bpm: true, keySignature: false },
      });

      // The Serato entry for the same song finds it by title and artist.
      await importSerato(listed());
      expect(await onlyTrack()).toMatchObject({ bpm: 128, keySignature: "6A" });
    });

    it("are held to their ranges by the database too", async () => {
      const id = await seedTrack(db(), workspaceId);
      for (const data of [
        { bpmByHand: 39.99 },
        { bpmByHand: 250.01 },
        { keySignatureByHand: "Am" },
        { keySignatureByHand: "13A" },
        { firstBeatSeconds: -0.001 },
      ]) {
        await expect(
          db().track.update({ where: { id }, data }),
          JSON.stringify(data),
        ).rejects.toThrow();
      }
    });

    it("are what the tempo filter looks at", async () => {
      const doubled = await seedTrack(db(), workspaceId, { title: "Doubled", bpm: 64 });
      const slowed = await seedTrack(db(), workspaceId, { title: "Slowed", bpm: 126 });
      await seedTrack(db(), workspaceId, { title: "Left alone", bpm: 127 });
      await tracks.update(workspaceId, doubled, { bpm: 128 });
      await tracks.update(workspaceId, slowed, { bpm: 90 });

      const titles = async (query: { query?: string } = {}) =>
        (await tracks.list(workspaceId, { limit: 50, bpmMin: 120, bpmMax: 130, ...query })).items
          .map((track) => track.title)
          .sort();

      expect(await titles()).toEqual(["Doubled", "Left alone"]);
      // With a search as well, both have to hold.
      expect(await titles({ query: "left" })).toEqual(["Left alone"]);
      expect(await titles({ query: "slowed" })).toEqual([]);
    });
  });

  describe.each([
    ["streaming", {}],
    ["on disk", onDisk],
  ])("after another Serato import, for a track that is %s", (_where, kind) => {
    const entry = (over: Partial<SeratoTrackManifest> = {}) => listed({ ...kind, ...over });

    it("stay, while everything else is refreshed", async () => {
      await importSerato(entry());
      await set(BY_HAND);

      const counts = await importSerato(entry({ bpm: 126, key: "7A", genre: "Techno" }));

      expect(counts).toMatchObject({ tracksCreated: 0, tracksUpdated: 1 });
      expect(await onlyTrack()).toMatchObject({
        ...BY_HAND,
        setByHand: { bpm: true, keySignature: true },
        genre: "Techno",
      });
    });

    it("do not keep the import from filling the ones that are not set", async () => {
      await importSerato(entry({ bpm: null, key: null }));
      await set({ bpm: 128 });

      await importSerato(entry({ bpm: 124, key: "6A" }));

      expect(await onlyTrack()).toMatchObject({
        bpm: 128,
        keySignature: "6A",
        setByHand: { bpm: true, keySignature: false },
      });
    });

    it("give way to what the last import said when they are cleared", async () => {
      await importSerato(entry({ bpm: 124, key: "6A" }));
      await set(BY_HAND);
      // Serato changed its mind in the meantime.
      await importSerato(entry({ bpm: 126, key: "7A" }));

      const cleared = await set({ bpm: null, keySignature: null });

      expect(cleared).toMatchObject({
        bpm: 126,
        keySignature: "7A",
        setByHand: { bpm: false, keySignature: false },
        // Not asked for, so not cleared.
        firstBeatSeconds: BY_HAND.firstBeatSeconds,
      });
      // And the next import has the say again.
      await importSerato(entry({ bpm: 127, key: "8A" }));
      expect(await onlyTrack()).toMatchObject({ bpm: 127, keySignature: "8A" });
    });
  });

  it("leave nothing behind when cleared on a track no import had a value for", async () => {
    await importSerato(listed({ bpm: null, key: null }));
    await set(BY_HAND);

    expect(await set({ bpm: null, keySignature: null, firstBeatSeconds: null })).toMatchObject({
      bpm: null,
      keySignature: null,
      firstBeatSeconds: null,
      setByHand: { bpm: false, keySignature: false },
    });
  });

  it("cannot clear what an import said", async () => {
    await importSerato(listed());
    expect(await set({ bpm: null, keySignature: null })).toMatchObject({
      bpm: 124,
      keySignature: "6A",
    });
  });

  describe("after a Spotify import", () => {
    let spotify: FakeSpotifyApi;
    let imports: SpotifyImportService;

    beforeEach(async () => {
      spotify = new FakeSpotifyApi();
      const connection = new SpotifyConnectionService(
        new ConnectedAccountRepository(db()),
        spotify,
        new TokenCipher("a-test-secret-that-is-at-least-32-characters"),
        new InMemoryPendingAuthorizations(),
        {
          clientId: "client-id",
          redirectUri: "http://127.0.0.1:4000/v1/integrations/spotify/callback",
          webAppUrl: "http://localhost:3000",
        },
      );
      const { authorizeUrl } = connection.beginAuthorization(workspaceId, userId);
      const state = new URL(authorizeUrl).searchParams.get("state") ?? "";
      await connection.completeAuthorization({ state, code: spotify.code });
      imports = new SpotifyImportService(connection, spotify, new SpotifyImportRepository(db()));
    });

    it.each([
      [
        "a playlist",
        (entry: ReturnType<typeof trackEntry>) => spotify.playlistEntries.set("pl1", [entry]),
        () => imports.importPlaylist(workspaceId, "pl1"),
      ],
      [
        "the saved tracks",
        (entry: ReturnType<typeof trackEntry>) => (spotify.saved = [entry]),
        () => imports.importSavedTracks(workspaceId),
      ],
    ])("of %s, stay on the track it retitles", async (_what, offer, run) => {
      offer(trackEntry(SPOTIFY_ID, { title: "Awake" }));
      await run();
      await set(BY_HAND);
      offer(trackEntry(SPOTIFY_ID, { title: "Awake - Remastered" }));

      expect((await run()).run).toMatchObject({ tracksCreated: 0, tracksUpdated: 1 });

      expect(await onlyTrack()).toMatchObject({
        ...BY_HAND,
        title: "Awake - Remastered",
        setByHand: { bpm: true, keySignature: true },
      });
    });
  });

  it("are what a transition drawn from then on is scored with", async () => {
    const graphs = new GraphService(new GraphRepository(db()));
    const from = await seedTrack(db(), workspaceId, { title: "From", bpm: 124, keySignature: "8A" });
    const to = await seedTrack(db(), workspaceId, { title: "To", bpm: 150, keySignature: "2A" });
    await tracks.update(workspaceId, to, { bpm: 125, keySignature: "9A" });

    const drawn = await graphs.createTransition(workspaceId, {
      fromTrackId: from,
      toTrackId: to,
      technique: "blend",
      tags: [],
    });

    const scorable = { tags: [], energy: null };
    expect(drawn.score).toBeCloseTo(
      scoreTransition(
        { ...scorable, id: from, bpm: 124, keySignature: "8A" },
        { ...scorable, id: to, bpm: 125, keySignature: "9A" },
      ).overall,
      3,
    );
  });

  it("are what a published set keeps, whatever is said later", async () => {
    const sets = new SetRepository(db());
    const versions = new SetVersionService(new SetVersionRepository(db()));
    const setId = (await sets.createSet(workspaceId, { name: "Friday" })).id;
    const trackId = await seedTrack(db(), workspaceId, { bpm: 124, keySignature: "8A" });
    await sets.addItem(workspaceId, setId, { trackId }, () => rankBetween(null, null));
    await tracks.update(workspaceId, trackId, BY_HAND);

    await versions.publish(workspaceId, setId);
    await tracks.update(workspaceId, trackId, { bpm: null, keySignature: "1A" });

    expect((await versions.getVersion(workspaceId, setId, 1)).items).toEqual([
      expect.objectContaining({ bpm: BY_HAND.bpm, keySignature: BY_HAND.keySignature }),
    ]);
  });
});
