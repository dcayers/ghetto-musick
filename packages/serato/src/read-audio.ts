import { createReadStream, statSync } from "node:fs";
import {
  audioContainerForPath,
  readSeratoAnalysis,
  type ByteReader,
  type SeratoFileRead,
} from "./audio-tags.js";

/**
 * Reads Serato's analysis out of an audio file on disk — ADR-0010 §2.
 *
 * **This is the one module that opens the DJ's music, and it can only read
 * it.** Its whole filesystem surface is `statSync` and `createReadStream`: a
 * stream that is given a byte range and yields those bytes. There is no write
 * call to reach for, and `read-only.test.ts` pins that import list, so adding
 * one fails the suite. `createReadStream` is used instead of `readFileSync`
 * because the tags are a few hundred kilobytes at the front of a file that can
 * be a hundred megabytes, and instead of `openSync` because that takes a flag
 * that can mean "write".
 *
 * Nothing here throws for a file it cannot make sense of. A drive that was
 * unplugged, a file that is not what its name says, a tag cut short: each is
 * an answer (`unreadable`), because this runs once per track across a whole
 * library and one odd file must not end the import.
 */

/** A reader over one file. Each read opens the file, takes its range, and closes it. */
function fileReader(path: string, size: number): ByteReader {
  return {
    size,
    async read(offset, length) {
      const end = Math.min(offset + length, size);
      if (length <= 0 || offset >= end) return new Uint8Array(0);

      const chunks: Uint8Array[] = [];
      let total = 0;
      // `end` is inclusive for a stream, hence the `- 1`.
      for await (const chunk of createReadStream(path, { start: offset, end: end - 1 })) {
        const bytes = chunk as Uint8Array;
        chunks.push(bytes);
        total += bytes.length;
      }

      const out = new Uint8Array(total);
      let at = 0;
      for (const chunk of chunks) {
        out.set(chunk, at);
        at += chunk.length;
      }
      return out;
    },
  };
}

/**
 * What Serato stored inside the audio file at `path`.
 *
 * The container is taken from the file's name. That is how Serato decides
 * too, and a file that is not what its name says reads as `unreadable`
 * instead of being guessed at.
 */
export async function readSeratoFileAnalysis(path: string): Promise<SeratoFileRead> {
  const container = audioContainerForPath(path);
  if (container === null) return { status: "unsupported" };

  try {
    const stats = statSync(path);
    if (!stats.isFile()) return { status: "unreadable" };
    return await readSeratoAnalysis(fileReader(path, stats.size), container);
  } catch {
    // Absent, unreadable, or gone between the stat and the read.
    return { status: "unreadable" };
  }
}
