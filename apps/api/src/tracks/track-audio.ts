import { createReadStream, realpathSync, statSync } from "node:fs";
import { extname } from "node:path";
import type { Readable } from "node:stream";
import type { TrackRepository } from "./track.repository.js";
import { TrackNotFoundError } from "./track.service.js";

/**
 * A track's audio, for the workspace's own player.
 *
 * Plan §15.1 keeps raw audio on the DJ's device, and this does not move it:
 * decision 18 runs the API on that same machine, so the bytes go from the
 * disk to the browser beside it and nowhere else. It is the read-side twin of
 * `SeratoSource` and `CrateTarget` — with a desktop bridge (ADR-0006) the
 * `AudioFiles` port is what the bridge implements, and a hosted API that has
 * no file simply answers "no audio here".
 *
 * Three things keep this from being a way to read arbitrary files:
 *
 *  1. The path is never taken from the request. It is the one the Serato
 *     import recorded against a track in the caller's own workspace.
 *  2. Symlinks are resolved first, and the file that would actually be read
 *     must carry an audio extension, so a library entry pointing at a key or a
 *     config file serves nothing.
 *  3. No path appears in any error (§12.2).
 */

/** Containers Serato plays, by the extension of the file on disk. */
const AUDIO_CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".aif": "audio/aiff",
  ".aiff": "audio/aiff",
};

/** The content type for a file, or null when it is not an audio file by name. */
export function audioContentType(path: string): string | null {
  return AUDIO_CONTENT_TYPES[extname(path).toLowerCase()] ?? null;
}

export interface ByteRange {
  /** First byte, inclusive. */
  readonly start: number;
  /** Last byte, inclusive. */
  readonly end: number;
}

/**
 * Reads a `Range` header against a file of `size` bytes.
 *
 * Null means "serve the whole file": no header, a unit other than bytes, a
 * malformed value, or several ranges at once — RFC 9110 §14.2 lets a server
 * ignore a Range it does not want to honour, and a media element never asks
 * for more than one. `"unsatisfiable"` is a well-formed range that starts
 * past the end, which is a 416.
 */
export function parseByteRange(
  header: string | undefined,
  size: number,
): ByteRange | "unsatisfiable" | null {
  if (header === undefined) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, first, last] = match;
  if (first === "" && last === "") return null;

  if (first === "") {
    // A suffix range: the final `last` bytes.
    const length = Number(last);
    if (!Number.isSafeInteger(length)) return null;
    if (length === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - length), end: size - 1 };
  }

  const start = Number(first);
  const end = last === "" ? size - 1 : Number(last);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
  if (last !== "" && end < start) return null;
  if (start >= size) return "unsatisfiable";
  return { start, end: Math.min(end, size - 1) };
}

/** A file that is on disk right now. */
export interface AudioFile {
  /** Where the bytes really are, with every symlink resolved. */
  readonly realPath: string;
  readonly sizeBytes: number;
  readonly modifiedAt: Date;
}

/** Where audio is read from. See the module comment for why it is a port. */
export interface AudioFiles {
  /** The file at this absolute path, or null when nothing readable is there. */
  locate(absolutePath: string): AudioFile | null;
  /** Bytes `start` to `end`, both inclusive. */
  read(file: AudioFile, start: number, end: number): Readable;
}

/** Reads audio from this machine's disk. Opens files for reading and nothing else. */
export class LocalAudioFiles implements AudioFiles {
  locate(absolutePath: string): AudioFile | null {
    try {
      const realPath = realpathSync(absolutePath);
      const stats = statSync(realPath);
      if (!stats.isFile()) return null;
      return { realPath, sizeBytes: stats.size, modifiedAt: stats.mtime };
    } catch {
      // Absent, unreadable, or on a drive that is not plugged in: the same
      // answer, as it is for the import's own `statFile`.
      return null;
    }
  }

  read(file: AudioFile, start: number, end: number): Readable {
    return createReadStream(file.realPath, { start, end });
  }
}

export type AudioUnavailableReason = "no-file" | "missing" | "unsupported";

const UNAVAILABLE_MESSAGE: Readonly<Record<AudioUnavailableReason, string>> = {
  "no-file": "This track has no local audio file",
  missing: "This track's audio file is not on this computer right now",
  unsupported: "This track's file is not an audio file FlowGraph can play",
};

/** The track is the caller's, and there is no audio to send for it. */
export class TrackAudioUnavailableError extends Error {
  constructor(readonly reason: AudioUnavailableReason) {
    super(UNAVAILABLE_MESSAGE[reason]);
    this.name = "TrackAudioUnavailableError";
  }
}

/** The request asked for bytes past the end of the file. */
export class AudioRangeError extends Error {
  constructor(readonly sizeBytes: number) {
    super("The requested range starts past the end of the file");
    this.name = "AudioRangeError";
  }
}

export interface TrackAudio {
  /** True when this is a slice of the file (206) rather than all of it. */
  readonly partial: boolean;
  readonly contentType: string;
  /** The whole file's length, whatever slice this is. */
  readonly sizeBytes: number;
  readonly start: number;
  readonly end: number;
  readonly modifiedAt: Date;
  readonly body: Readable;
}

export class TrackAudioService {
  constructor(
    private readonly repository: TrackRepository,
    private readonly files: AudioFiles,
  ) {}

  /**
   * Opens a track's audio for reading.
   *
   * The disk is asked each time rather than trusting the import's `missing`
   * flag: an external drive plugged in since the import makes the file
   * playable, and one unplugged since makes it not, and neither is a reason
   * to make the DJ re-import.
   */
  async open(
    workspaceId: string,
    trackId: string,
    rangeHeader?: string,
  ): Promise<TrackAudio> {
    const record = await this.repository.findAudioFile(workspaceId, trackId);
    if (record === null) throw new TrackNotFoundError(trackId);
    if (record.canonicalPath === null) throw new TrackAudioUnavailableError("no-file");

    const file = this.files.locate(record.canonicalPath);
    if (file === null) throw new TrackAudioUnavailableError("missing");

    const contentType = audioContentType(file.realPath);
    // An empty file has an audio name and nothing in it to play.
    if (contentType === null || file.sizeBytes === 0) {
      throw new TrackAudioUnavailableError("unsupported");
    }

    const range = parseByteRange(rangeHeader, file.sizeBytes);
    if (range === "unsatisfiable") throw new AudioRangeError(file.sizeBytes);

    const start = range?.start ?? 0;
    const end = range?.end ?? file.sizeBytes - 1;
    return {
      partial: range !== null,
      contentType,
      sizeBytes: file.sizeBytes,
      start,
      end,
      modifiedAt: file.modifiedAt,
      body: this.files.read(file, start, end),
    };
  }
}
