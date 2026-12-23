import { describe, it, expect } from "vitest";
import {
  audioContainerForPath,
  bytesReader,
  readSeratoAnalysis,
  readSeratoTags,
  toFileAnalysis,
  type ByteReader,
} from "./audio-tags.js";
import {
  buildBeatGridPayload,
  buildGeobData,
  buildId3Frame,
  buildId3Tag,
  buildMarkers2Payload,
  buildSeratoAiff,
  buildSeratoMp3,
  buildUntaggedMp3,
  cueEntry,
  loopEntry,
} from "./audio-fixtures.js";

/**
 * A whole file's worth of Serato analysis — ADR-0010 §2.
 *
 * The files here are built in memory: a tag with Serato's frames and a few
 * bytes where the sound would be. No audio is committed.
 */

const GRID = [{ positionSeconds: 0.422036, bpm: 133.99 }];
const CUES = [
  cueEntry({ index: 0, positionMs: 419, color: "#cc0000" }),
  cueEntry({ index: 1, positionMs: 55_921, color: "#cc8800", name: "Break" }),
];

const titleFrame = (version: 3 | 4 = 4) =>
  buildId3Frame("TIT2", Uint8Array.from("\0A title", (char) => char.charCodeAt(0)), version);

/** Counts what was asked of a reader, to check the audio itself is not read. */
function countingReader(bytes: Uint8Array): ByteReader & { bytesRead: () => number } {
  const inner = bytesReader(bytes);
  let total = 0;
  return {
    size: inner.size,
    async read(offset, length) {
      const out = await inner.read(offset, length);
      total += out.length;
      return out;
    },
    bytesRead: () => total,
  };
}

describe("audioContainerForPath", () => {
  it.each([
    ["/music/a.mp3", "mp3"],
    ["/music/a.MP3", "mp3"],
    ["/music/a.aif", "aiff"],
    ["/music/a.aiff", "aiff"],
    ["/music/a.b.c.Aiff", "aiff"],
  ])("%s is %s", (path, container) => {
    expect(audioContainerForPath(path)).toBe(container);
  });

  it.each(["/music/a.flac", "/music/a.m4a", "/music/a.ogg", "/music/a.wav", "/music/noextension"])(
    "%s is a container this does not read",
    (path) => {
      expect(audioContainerForPath(path)).toBeNull();
    },
  );
});

describe("readSeratoAnalysis", () => {
  it("reads the grid and the cues from an MP3", async () => {
    const file = buildSeratoMp3({ beatGrid: GRID, markers2: CUES, analysisVersion: [2, 1] });

    expect(await readSeratoAnalysis(bytesReader(file), "mp3")).toEqual({
      status: "analysed",
      container: "mp3",
      analysis: {
        analysisVersion: "2.1",
        beatGrid: [{ positionMs: 422.036, bpm: Math.fround(133.99), beatsUntilNext: null }],
        cues: [
          { index: 0, positionMs: 419, color: "#cc0000", name: null },
          { index: 1, positionMs: 55_921, color: "#cc8800", name: "Break" },
        ],
        loops: [],
        trackColor: null,
        bpmLocked: null,
        unparsed: [],
      },
    });
  });

  it("finds Serato's frames among a file's ordinary ones, in ID3v2.3 too", async () => {
    const file = buildSeratoMp3({
      beatGrid: GRID,
      markers2: CUES,
      otherFrames: [titleFrame(3)],
      version: 3,
    });

    const result = await readSeratoAnalysis(bytesReader(file), "mp3");
    expect(result).toMatchObject({ status: "analysed", analysis: { cues: [{ index: 0 }, { index: 1 }] } });
  });

  it("reads the tag from an AIFF, where it comes after the sound", async () => {
    const file = buildSeratoAiff({ beatGrid: GRID, markers2: CUES });

    const result = await readSeratoAnalysis(bytesReader(file), "aiff");
    expect(result).toMatchObject({
      status: "analysed",
      container: "aiff",
      analysis: { beatGrid: [{ positionMs: 422.036 }], cues: [{ positionMs: 419 }, { positionMs: 55_921 }] },
    });
  });

  it("reports a file Serato has never written to as not analysed", async () => {
    // No tag at all.
    expect(await readSeratoAnalysis(bytesReader(buildUntaggedMp3()), "mp3")).toEqual({
      status: "not_analysed",
      container: "mp3",
    });
    // A tag, with nothing of Serato's in it.
    const tagged = buildSeratoMp3({ otherFrames: [titleFrame()] });
    expect(await readSeratoAnalysis(bytesReader(tagged), "mp3")).toEqual({
      status: "not_analysed",
      container: "mp3",
    });
    // An AIFF with no ID3 chunk worth reading.
    expect(await readSeratoAnalysis(bytesReader(buildSeratoAiff()), "aiff")).toEqual({
      status: "not_analysed",
      container: "aiff",
    });
  });

  it("reports a file with Serato tags and no grid or cues as analysed, and empty", async () => {
    // Loaded once in Serato, never gridded: a different fact from "never seen".
    const file = buildSeratoMp3({ analysisVersion: [2, 1], beatGrid: [], markers2: [] });

    expect(await readSeratoAnalysis(bytesReader(file), "mp3")).toMatchObject({
      status: "analysed",
      analysis: { beatGrid: [], cues: [], unparsed: [] },
    });
  });

  it("reports an AIFF that is not one as unreadable", async () => {
    expect(await readSeratoAnalysis(bytesReader(buildSeratoMp3({ beatGrid: GRID })), "aiff")).toEqual({
      status: "unreadable",
    });
    expect(await readSeratoAnalysis(bytesReader(new Uint8Array(4)), "aiff")).toEqual({
      status: "unreadable",
    });
  });

  it("reads an empty file as not analysed, not as a fault", async () => {
    expect(await readSeratoAnalysis(bytesReader(new Uint8Array(0)), "mp3")).toEqual({
      status: "not_analysed",
      container: "mp3",
    });
  });

  it("reads the tag and leaves the sound alone", async () => {
    // A megabyte of "audio" after the tag. Reading it to find a few hundred
    // bytes of tag is what would make a library import take minutes.
    const tagged = buildSeratoMp3({ beatGrid: GRID, markers2: CUES });
    const file = new Uint8Array(tagged.length + 1024 * 1024);
    file.set(tagged);
    const reader = countingReader(file);

    const result = await readSeratoAnalysis(reader, "mp3");

    expect(result.status).toBe("analysed");
    expect(reader.bytesRead()).toBeLessThan(tagged.length + 16);
  });

  it("does not read an AIFF's sound chunk to get past it", async () => {
    const file = buildSeratoAiff({ beatGrid: GRID, markers2: CUES });
    const reader = countingReader(file);

    await readSeratoAnalysis(reader, "aiff");

    // FORM header, three chunk headers, the tag: everything but COMM and SSND.
    expect(reader.bytesRead()).toBeLessThan(file.length - 40);
  });

  it("survives a truncated file by reading what is there", async () => {
    const file = buildSeratoMp3({ beatGrid: GRID, markers2: CUES });
    // Cut the file inside the last frame, as a failed copy would.
    const cut = file.subarray(0, file.length - 80);

    const result = await readSeratoAnalysis(bytesReader(cut), "mp3");
    // Markers2 comes first and is whole; the grid after it is lost.
    expect(result).toMatchObject({ status: "analysed", analysis: { beatGrid: [], cues: [{}, {}] } });
  });
});

describe("readSeratoTags", () => {
  it("keeps Serato's frames by name and ignores other encapsulated objects", async () => {
    const tag = buildId3Tag([
      buildId3Frame("GEOB", buildGeobData("Someone else's object", Uint8Array.of(1))),
      buildId3Frame("GEOB", buildGeobData("Serato Overview", Uint8Array.of(2, 3))),
    ]);

    const tags = await readSeratoTags(bytesReader(tag), "mp3");
    expect([...tags!.keys()]).toEqual(["Serato Overview"]);
  });

  it("refuses a tag that claims to be larger than any real one", async () => {
    const tag = buildId3Tag([]);
    tag.set([0x7f, 0x7f, 0x7f, 0x7f], 6); // 256 MB
    expect(await readSeratoTags(bytesReader(tag), "mp3")).toBeNull();
  });
});

describe("toFileAnalysis", () => {
  it("returns null for a file with no Serato tags", () => {
    expect(toFileAnalysis(new Map())).toBeNull();
  });

  it("names a tag it could not parse and keeps what it could", () => {
    const tags = new Map([
      ["Serato BeatGrid", Uint8Array.of(0x09, 0x09, 0, 0, 0, 1)],
      ["Serato Markers2", buildMarkers2Payload([cueEntry({ index: 0, positionMs: 100 })])],
    ]);

    expect(toFileAnalysis(tags)).toMatchObject({
      beatGrid: [],
      cues: [{ index: 0, positionMs: 100 }],
      unparsed: ["Serato BeatGrid"],
    });
  });

  it("carries loops and names entries it did not interpret", () => {
    const tags = new Map([
      [
        "Serato Markers2",
        buildMarkers2Payload([
          loopEntry({ index: 0, startMs: 55_948, endMs: 59_530 }),
          { name: "FLIP", data: Uint8Array.of(0, 0, 0) },
        ]),
      ],
      ["Serato BeatGrid", buildBeatGridPayload([{ positionSeconds: 1, bpm: 120 }])],
    ]);

    expect(toFileAnalysis(tags)).toMatchObject({
      analysisVersion: null,
      loops: [{ index: 0, startMs: 55_948, endMs: 59_530, locked: false }],
      unparsed: ["Serato Markers2/FLIP"],
    });
  });
});
