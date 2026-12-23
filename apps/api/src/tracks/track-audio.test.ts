import { describe, expect, it } from "vitest";
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import {
  AudioRangeError,
  LocalAudioFiles,
  TrackAudioService,
  TrackAudioUnavailableError,
  audioContentType,
  parseByteRange,
  type AudioFile,
  type AudioFiles,
} from "./track-audio.js";
import type { TrackRepository } from "./track.repository.js";
import { TrackNotFoundError } from "./track.service.js";

async function text(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}

describe("parseByteRange", () => {
  it("serves the whole file when there is no header", () => {
    expect(parseByteRange(undefined, 100)).toBeNull();
  });

  it("reads a closed range, both ends inclusive", () => {
    expect(parseByteRange("bytes=10-19", 100)).toEqual({ start: 10, end: 19 });
  });

  it("reads an open range to the end of the file", () => {
    // What a media element sends first, and again after every seek.
    expect(parseByteRange("bytes=0-", 100)).toEqual({ start: 0, end: 99 });
    expect(parseByteRange("bytes=40-", 100)).toEqual({ start: 40, end: 99 });
  });

  it("reads a suffix range as the last bytes", () => {
    expect(parseByteRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    // Longer than the file: all of it.
    expect(parseByteRange("bytes=-500", 100)).toEqual({ start: 0, end: 99 });
  });

  it("clamps an end past the file to its last byte", () => {
    expect(parseByteRange("bytes=90-500", 100)).toEqual({ start: 90, end: 99 });
  });

  it("refuses a range that starts at or past the end", () => {
    expect(parseByteRange("bytes=100-", 100)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=250-300", 100)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=-0", 100)).toBe("unsatisfiable");
  });

  it.each([
    ["another unit", "items=0-5"],
    ["several ranges", "bytes=0-5,10-15"],
    ["no numbers", "bytes=-"],
    ["an end before the start", "bytes=20-10"],
    ["letters", "bytes=a-b"],
    ["a number too large to be a byte offset", "bytes=99999999999999999999-"],
  ])("ignores %s and serves the whole file", (_, header) => {
    expect(parseByteRange(header, 100)).toBeNull();
  });
});

describe("audioContentType", () => {
  it("names the type by the file's extension, whatever its case", () => {
    expect(audioContentType("/music/a.mp3")).toBe("audio/mpeg");
    expect(audioContentType("/music/a.M4A")).toBe("audio/mp4");
    expect(audioContentType("/music/a.aiff")).toBe("audio/aiff");
    expect(audioContentType("/music/a.flac")).toBe("audio/flac");
  });

  it("has no type for a file that is not audio by name", () => {
    expect(audioContentType("/home/me/.ssh/id_ed25519")).toBeNull();
    expect(audioContentType("/music/notes.txt")).toBeNull();
    expect(audioContentType("/music/mp3")).toBeNull();
  });
});

/** A repository that knows one track, and whose arguments can be read back. */
function repositoryWith(path: string | null | undefined) {
  const calls: Array<[workspaceId: string, trackId: string]> = [];
  const repository = {
    findAudioFile: async (workspaceId: string, trackId: string) => {
      calls.push([workspaceId, trackId]);
      return path === undefined ? null : { canonicalPath: path };
    },
  } as unknown as TrackRepository;
  return { repository, calls };
}

/** In-memory files: path → where it really is, and what is in it. */
function filesWith(entries: Record<string, { realPath?: string; content: string }>): AudioFiles {
  return {
    locate(absolutePath) {
      const entry = entries[absolutePath];
      if (!entry) return null;
      return {
        realPath: entry.realPath ?? absolutePath,
        sizeBytes: Buffer.byteLength(entry.content),
        modifiedAt: new Date("2026-01-02T03:04:05Z"),
      };
    },
    read(file: AudioFile, start: number, end: number) {
      const entry = Object.entries(entries).find(
        ([path, value]) => (value.realPath ?? path) === file.realPath,
      );
      return Readable.from([Buffer.from(entry![1].content).subarray(start, end + 1)]);
    },
  };
}

describe("TrackAudioService", () => {
  const PATH = "/Volumes/Music/set/track.mp3";
  const files = filesWith({ [PATH]: { content: "0123456789" } });

  it("sends the whole file when no range is asked for", async () => {
    const { repository, calls } = repositoryWith(PATH);
    const audio = await new TrackAudioService(repository, files).open("ws", "trk");

    expect(calls).toEqual([["ws", "trk"]]);
    expect(audio).toMatchObject({
      partial: false,
      contentType: "audio/mpeg",
      sizeBytes: 10,
      start: 0,
      end: 9,
    });
    expect(await text(audio.body)).toBe("0123456789");
  });

  it("sends only the bytes a range asks for", async () => {
    const { repository } = repositoryWith(PATH);
    const audio = await new TrackAudioService(repository, files).open("ws", "trk", "bytes=2-5");

    expect(audio).toMatchObject({ partial: true, sizeBytes: 10, start: 2, end: 5 });
    expect(await text(audio.body)).toBe("2345");
  });

  it("refuses a range past the end, and says how long the file is", async () => {
    const { repository } = repositoryWith(PATH);
    const opening = new TrackAudioService(repository, files).open("ws", "trk", "bytes=10-");

    await expect(opening).rejects.toBeInstanceOf(AudioRangeError);
    await expect(opening).rejects.toMatchObject({ sizeBytes: 10 });
  });

  it("reports a track that is not in the workspace as not found", async () => {
    const { repository } = repositoryWith(undefined);
    await expect(new TrackAudioService(repository, files).open("ws", "trk")).rejects.toBeInstanceOf(
      TrackNotFoundError,
    );
  });

  it("has no audio for a track with no file record", async () => {
    const { repository } = repositoryWith(null);
    await expect(new TrackAudioService(repository, files).open("ws", "trk")).rejects.toMatchObject({
      name: "TrackAudioUnavailableError",
      reason: "no-file",
    });
  });

  it("has no audio when the file is not on disk now", async () => {
    const { repository } = repositoryWith("/Volumes/Unplugged/track.mp3");
    await expect(new TrackAudioService(repository, files).open("ws", "trk")).rejects.toMatchObject({
      reason: "missing",
    });
  });

  it("will not send a file that is not audio by name", async () => {
    const { repository } = repositoryWith("/home/me/.ssh/id_ed25519");
    const secrets = filesWith({ "/home/me/.ssh/id_ed25519": { content: "PRIVATE KEY" } });

    await expect(new TrackAudioService(repository, secrets).open("ws", "trk")).rejects.toMatchObject({
      reason: "unsupported",
    });
  });

  it("judges a symlink by the file it points at, not by its own name", async () => {
    // A library entry named like a song that resolves to something else.
    const { repository } = repositoryWith("/Volumes/Music/decoy.mp3");
    const decoy = filesWith({
      "/Volumes/Music/decoy.mp3": { realPath: "/home/me/.env", content: "SECRET=1" },
    });

    await expect(new TrackAudioService(repository, decoy).open("ws", "trk")).rejects.toMatchObject({
      reason: "unsupported",
    });
  });

  it("has no audio in an empty file", async () => {
    const { repository } = repositoryWith(PATH);
    const empty = filesWith({ [PATH]: { content: "" } });

    await expect(new TrackAudioService(repository, empty).open("ws", "trk")).rejects.toMatchObject({
      reason: "unsupported",
    });
  });

  it("never puts a path in an error message", async () => {
    for (const reason of ["no-file", "missing", "unsupported"] as const) {
      expect(new TrackAudioUnavailableError(reason).message).not.toMatch(/[\\/]/);
    }
    expect(new AudioRangeError(10).message).not.toMatch(/[\\/]/);
  });
});

describe("LocalAudioFiles", () => {
  const dir = mkdtempSync(join(tmpdir(), "flowgraph-audio-"));
  const real = join(dir, "real.mp3");
  writeFileSync(real, "abcdefghij");
  const link = join(dir, "link.mp3");
  symlinkSync(real, link);
  const local = new LocalAudioFiles();

  it("finds a file and reports its size", () => {
    const file = local.locate(real);
    expect(file?.sizeBytes).toBe(10);
    expect(file?.realPath.endsWith("real.mp3")).toBe(true);
  });

  it("resolves a symlink to the file behind it", () => {
    expect(local.locate(link)?.realPath.endsWith("real.mp3")).toBe(true);
  });

  it("finds nothing for a missing path or a directory", () => {
    expect(local.locate(join(dir, "gone.mp3"))).toBeNull();
    expect(local.locate(dir)).toBeNull();
  });

  it("reads an inclusive byte range", async () => {
    const file = local.locate(real)!;
    expect(await text(local.read(file, 2, 5))).toBe("cdef");
    expect(await text(local.read(file, 0, 9))).toBe("abcdefghij");
  });
});
