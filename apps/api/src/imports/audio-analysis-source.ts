import { readSeratoFileAnalysis, type SeratoFileRead } from "@flowgraph/serato";

/**
 * Where a local file's Serato analysis is read from — ADR-0010 §2.
 *
 * Serato keeps a track's beat grid and cue points inside the audio file, not
 * in `database V2`, so knowing them means opening the file. This is the port
 * for that, beside `SeratoSource` and for the same reason: today the API runs
 * on the DJ's own machine (decision 18) and reads the disk; with a desktop
 * bridge (ADR-0006) the bridge is what holds the files, and it implements this
 * by posting what it read.
 *
 * It answers; it does not throw. A file that is missing, unreadable or in a
 * container nobody reads yet is one of `SeratoFileRead`'s statuses, because
 * this is asked once per track across a whole library and one odd file must
 * not end the import.
 */
export interface AudioAnalysisSource {
  /** `absolutePath` is the file's resolved path on the importing machine. */
  read(absolutePath: string): Promise<SeratoFileRead>;
}

/**
 * Reads the file on this machine.
 *
 * Read-only by construction: `@flowgraph/serato`'s reader imports a stat and
 * a read stream and nothing else, and a test in that package fails if that
 * changes. This class adds no filesystem call of its own.
 */
export class LocalAudioAnalysisSource implements AudioAnalysisSource {
  read(absolutePath: string): Promise<SeratoFileRead> {
    return readSeratoFileAnalysis(absolutePath);
  }
}
