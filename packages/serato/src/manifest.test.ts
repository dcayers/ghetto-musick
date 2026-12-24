import { describe, expect, it } from "vitest";

import {
  mergeStreamingCache,
  normalizeSeratoPath,
  parseBpm,
  parseDurationSeconds,
  streamingCacheToManifests,
  toManifest,
} from "./manifest.js";
import type { SeratoTrackEntry } from "./library.js";
import type { SeratoStreamingCacheEntry } from "./streaming-metadata.js";

const entry = (over: Partial<SeratoTrackEntry> = {}): SeratoTrackEntry => ({
  filePath: "Users/dj/Music/Awake.mp3",
  fileType: "mp3",
  title: "Awake",
  artist: "Solomun",
  album: "Nobody Is Not Loved",
  genre: "Melodic House",
  bpm: "124.00",
  key: "6A",
  length: "8:28",
  records: [],
  ...over,
});

describe("parseBpm", () => {
  it("reads Serato's decimal string", () => {
    expect(parseBpm("124.00")).toBe(124);
    expect(parseBpm("128.53")).toBe(128.53);
  });

  it("rejects zero, which is what an unanalysed track stores", () => {
    // A tempo of zero would sort and filter as though it had been measured.
    expect(parseBpm("0")).toBeNull();
    expect(parseBpm("0.00")).toBeNull();
  });

  it("rejects absent and unparseable values", () => {
    expect(parseBpm(undefined)).toBeNull();
    expect(parseBpm("")).toBeNull();
    expect(parseBpm("   ")).toBeNull();
    expect(parseBpm("not a tempo")).toBeNull();
  });
});

describe("parseDurationSeconds", () => {
  it("reads minutes and seconds", () => {
    expect(parseDurationSeconds("5:08")).toBe(308);
  });

  it("reads the fractional form Serato displays", () => {
    expect(parseDurationSeconds("5:08.00")).toBe(308);
    expect(parseDurationSeconds("5:08.60")).toBe(309);
  });

  it("reads hours for a long recording", () => {
    expect(parseDurationSeconds("1:02:33")).toBe(3753);
  });

  it("reads a bare seconds count", () => {
    expect(parseDurationSeconds("95")).toBe(95);
  });

  it("rejects a zero or negative length", () => {
    // A zero-length track would make a set's total duration quietly wrong.
    expect(parseDurationSeconds("0:00")).toBeNull();
    expect(parseDurationSeconds("-1:00")).toBeNull();
  });

  it("rejects shapes it does not understand rather than guessing", () => {
    expect(parseDurationSeconds("1:2:3:4")).toBeNull();
    expect(parseDurationSeconds("about five minutes")).toBeNull();
    expect(parseDurationSeconds(undefined)).toBeNull();
  });
});

describe("normalizeSeratoPath", () => {
  it("strips the leading separator Serato omits inconsistently", () => {
    expect(normalizeSeratoPath("/Users/dj/Music/Awake.mp3")).toBe("Users/dj/Music/Awake.mp3");
    expect(normalizeSeratoPath("Users/dj/Music/Awake.mp3")).toBe("Users/dj/Music/Awake.mp3");
  });

  it("returns null for an absent path", () => {
    expect(normalizeSeratoPath(undefined)).toBeNull();
    expect(normalizeSeratoPath("")).toBeNull();
  });
});

describe("toManifest", () => {
  it("carries the fields Serato stores", () => {
    expect(toManifest(entry())).toEqual({
      filePath: "Users/dj/Music/Awake.mp3",
      location: "file",
      fileType: "mp3",
      title: "Awake",
      artist: "Solomun",
      album: "Nobody Is Not Loved",
      genre: "Melodic House",
      bpm: 124,
      key: "6A",
      durationSeconds: 508,
      streamingProvider: null,
      streamingId: null,
    });
  });

  it("treats an entry with no path as streaming, not as broken", () => {
    // ADR-0010's S0 run: five of six entries had no `pfil` at all. An import
    // that rejected these would reject most of a real library.
    const manifest = toManifest(
      entry({ filePath: undefined, fileType: "streaming", length: "3:41" }),
    );

    expect(manifest.location).toBe("streaming");
    expect(manifest.filePath).toBeNull();
    expect(manifest.title).toBe("Awake");
    // Tempo and key survive, which is what makes a streaming entry worth having.
    expect(manifest.bpm).toBe(124);
    expect(manifest.key).toBe("6A");
    expect(manifest.durationSeconds).toBe(221);
  });

  it("believes the type label over the path", () => {
    // The correction ADR-0010 needed. A streaming entry does carry a `pfil` —
    // it holds a Spotify id, not a path — so trusting the path resolves that
    // id against the filesystem and reports the track as a missing file.
    const manifest = toManifest(
      entry({ filePath: "56GaYWGPrKJt6e6SGKKiUD.spotify", fileType: "streaming" }),
    );

    expect(manifest.location).toBe("streaming");
    expect(manifest.filePath).toBeNull();
    expect(manifest.streamingProvider).toBe("spotify");
    expect(manifest.streamingId).toBe("56GaYWGPrKJt6e6SGKKiUD");
  });

  it("recognises a provider id even when the type label does not say streaming", () => {
    const manifest = toManifest(
      entry({ filePath: "3kDO0ttXrVCWbKCS3sQeC1.spotify", fileType: undefined }),
    );

    expect(manifest.location).toBe("streaming");
    expect(manifest.streamingId).toBe("3kDO0ttXrVCWbKCS3sQeC1");
  });

  it("treats an entry with no path slot at all as streaming", () => {
    expect(toManifest(entry({ filePath: undefined, fileType: "mp3" })).location).toBe(
      "streaming",
    );
  });

  it("does not mistake a real file for a provider id", () => {
    // A closed provider list, and a bare `<id>.<ext>` shape. A genuine file in
    // a folder keeps its separator, so it never matches.
    const manifest = toManifest(entry({ filePath: "Users/dj/Music/mix.spotify" }));

    expect(manifest.location).toBe("file");
    expect(manifest.streamingId).toBeNull();

    const flac = toManifest(entry({ filePath: "Users/dj/Music/Awake.flac" }));
    expect(flac.location).toBe("file");
  });

  it("falls back to the filename when Serato stored no title", () => {
    expect(toManifest(entry({ title: undefined })).title).toBe("Awake");
  });

  it("falls back to a placeholder when there is neither title nor path", () => {
    const manifest = toManifest(entry({ title: undefined, filePath: undefined }));

    expect(manifest.title).toBe("Untitled");
    expect(manifest.artist).toBe("Solomun");
  });

  it("names a missing artist rather than leaving the row blank", () => {
    expect(toManifest(entry({ artist: undefined })).artist).toBe("Unknown artist");
  });

  it("nulls the optional fields it has no value for", () => {
    const manifest = toManifest(
      entry({ album: undefined, genre: undefined, bpm: undefined, key: undefined, length: undefined }),
    );

    expect(manifest.album).toBeNull();
    expect(manifest.genre).toBeNull();
    expect(manifest.streamingProvider).toBeNull();
    expect(manifest.bpm).toBeNull();
    expect(manifest.key).toBeNull();
    expect(manifest.durationSeconds).toBeNull();
  });

  it("is deterministic, so re-import compares equal", () => {
    // §12.4 requires re-import to be idempotent, which starts with the same
    // bytes producing the same manifest.
    expect(toManifest(entry())).toEqual(toManifest(entry()));
  });
});

const cached = (
  id: string,
  over: Partial<SeratoStreamingCacheEntry["metadata"]> = {},
): SeratoStreamingCacheEntry => ({
  provider: "spotify",
  id,
  metadata: {
    title: "Strobe",
    artist: "deadmau5",
    album: "For Lack of a Better Name",
    genre: "",
    bpm: "128.00",
    key: "8A",
    length: "03:07.60",
    unmappedElements: [],
    ...over,
  },
});

describe("streamingCacheToManifests", () => {
  it("makes a streaming manifest carrying the provider id from the filename", () => {
    expect(streamingCacheToManifests([cached("4uLU6hMCjMI75M1A2tKUQC")])).toEqual([
      {
        filePath: null,
        location: "streaming",
        fileType: "streaming",
        streamingProvider: "spotify",
        streamingId: "4uLU6hMCjMI75M1A2tKUQC",
        title: "Strobe",
        artist: "deadmau5",
        album: "For Lack of a Better Name",
        genre: null,
        bpm: 128,
        key: "8A",
        durationSeconds: 188,
      },
    ]);
  });

  it("reads the same values the way the database reader does", () => {
    // One track can be in both places. Given the same strings the two readers
    // must agree, or a track would change shape the day Serato moved it from
    // one to the other. (Serato's own values can differ: the one track seen in
    // both had a running time a second apart.)
    const fromDatabase = toManifest(
      entry({
        filePath: "4uLU6hMCjMI75M1A2tKUQC.spotify",
        fileType: "streaming",
        title: "Strobe",
        artist: "deadmau5",
        album: "For Lack of a Better Name",
        genre: undefined,
        bpm: "128.00",
        key: "8A",
        length: "03:07.60",
      }),
    );

    expect(streamingCacheToManifests([cached("4uLU6hMCjMI75M1A2tKUQC")])).toEqual([fromDatabase]);
  });

  it("nulls what Serato has not analysed yet", () => {
    const [manifest] = streamingCacheToManifests([
      cached("a1", { bpm: "", key: undefined, length: "", album: "  " }),
    ]);

    expect(manifest).toMatchObject({ bpm: null, key: null, durationSeconds: null, album: null });
  });

  it("names a missing artist rather than leaving the row blank", () => {
    expect(streamingCacheToManifests([cached("a1", { artist: "" })])[0]?.artist).toBe(
      "Unknown artist",
    );
  });

  it("leaves out a file with no title", () => {
    // Nobody could recognise it in a list, and a cache file is evidence of a
    // file, not of a track the DJ chose to keep.
    expect(
      streamingCacheToManifests([cached("a1", { title: undefined }), cached("a2", { title: "  " })]),
    ).toEqual([]);
  });
});

describe("mergeStreamingCache", () => {
  const fromLibrary = (id: string, title: string) =>
    toManifest(entry({ filePath: `${id}.spotify`, fileType: "streaming", title }));
  const fromCache = (id: string, title: string) =>
    streamingCacheToManifests([cached(id, { title })])[0]!;

  it("adds the cached tracks the library does not hold, after the library's own", () => {
    const merged = mergeStreamingCache(
      [toManifest(entry()), fromLibrary("aaa", "In the library")],
      [fromCache("bbb", "Only cached"), fromCache("ccc", "Also only cached")],
    );

    expect(merged.map((manifest) => manifest.title)).toEqual([
      "Awake",
      "In the library",
      "Only cached",
      "Also only cached",
    ]);
  });

  it("lets the library win for a track both know", () => {
    const merged = mergeStreamingCache(
      [fromLibrary("aaa", "Library title")],
      [fromCache("aaa", "Cache title")],
    );

    expect(merged.map((manifest) => manifest.title)).toEqual(["Library title"]);
  });

  it("keeps one of a track cached twice", () => {
    const merged = mergeStreamingCache([], [fromCache("aaa", "First"), fromCache("aaa", "Second")]);

    expect(merged.map((manifest) => manifest.title)).toEqual(["First"]);
  });

  it("leaves local files and unidentified streaming entries untouched", () => {
    const local = toManifest(entry());
    const unidentified = toManifest(entry({ filePath: undefined, fileType: "streaming" }));

    expect(mergeStreamingCache([local, unidentified], [])).toEqual([local, unidentified]);
  });

  it("returns the library unchanged when nothing is cached", () => {
    const library = [toManifest(entry()), fromLibrary("aaa", "A")];

    expect(mergeStreamingCache(library, [])).toEqual(library);
  });
});
