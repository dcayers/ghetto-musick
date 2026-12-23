import { ID3_HEADER_SIZE, parseGeob, parseId3Frames, parseId3Header } from "./id3.js";
import { parseBeatGrid, type SeratoBeatGridMarker } from "./beatgrid.js";
import { parseMarkers2, type SeratoCue, type SeratoLoop } from "./markers2.js";

/**
 * What Serato stored inside an audio file — ADR-0010 §2.
 *
 * Cue points and beat grids are not in `database V2`. Serato writes them into
 * the audio file itself, so the only way to know where a track's beats are is
 * to look inside the file. This module finds Serato's tags in a container and
 * assembles them into one answer per file.
 *
 * **Pure, and read-only by shape.** It is handed a `ByteReader` — "give me
 * these bytes" — and has no way to ask for anything else: no path, no file
 * handle, no write. The reader that goes to the disk is `read-audio.ts`; the
 * tests use one over an array.
 *
 * Containers, per ADR-0010's scope table: **MP3 and AIFF**, both of which hold
 * the tags as ID3v2 `GEOB` frames. FLAC and MP4 keep the same payloads in a
 * different wrapper and are not read yet; Ogg Vorbis is excluded. A file in a
 * container this does not read is reported as `unsupported`, which is a
 * different answer from "Serato has not analysed it".
 */

/** Random access to some bytes. Nothing on it can change them. */
export interface ByteReader {
  /** How many bytes there are. */
  readonly size: number;
  /** Up to `length` bytes from `offset`; fewer when the data ends first. */
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** A reader over bytes already in memory. */
export function bytesReader(bytes: Uint8Array): ByteReader {
  return {
    size: bytes.length,
    read: (offset, length) =>
      Promise.resolve(bytes.subarray(Math.min(offset, bytes.length), Math.min(offset + length, bytes.length))),
  };
}

export type AudioContainer = "mp3" | "aiff";

const CONTAINER_BY_EXTENSION: Readonly<Record<string, AudioContainer>> = {
  mp3: "mp3",
  aif: "aiff",
  aiff: "aiff",
  aifc: "aiff",
};

/**
 * The container a file is, going by its name — or null for one this package
 * does not read Serato's tags from.
 */
export function audioContainerForPath(path: string): AudioContainer | null {
  const extension = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase();
  return extension === undefined ? null : (CONTAINER_BY_EXTENSION[extension] ?? null);
}

/**
 * A tag larger than this is not read.
 *
 * Embedded artwork makes a real tag a few megabytes. The limit is there so a
 * corrupt size field cannot ask for the whole file, or more, in one read.
 */
const MAX_TAG_BYTES = 64 * 1024 * 1024;

/** Serato's tags in one file, by name: "Serato BeatGrid" to its payload. */
export type SeratoTags = ReadonlyMap<string, Uint8Array>;

const SERATO_PREFIX = "Serato ";

/** Reads the ID3v2 tag that starts at `offset` and keeps its Serato frames. */
async function readId3SeratoTags(
  reader: ByteReader,
  offset: number,
  available: number,
): Promise<SeratoTags | null> {
  const head = await reader.read(offset, ID3_HEADER_SIZE);
  const header = parseId3Header(head);
  // No tag at all is an ordinary file that Serato has not written to.
  if (header === null) return new Map();
  if (header.bodySize > MAX_TAG_BYTES) return null;

  const bodySize = Math.min(header.bodySize, Math.max(0, available - ID3_HEADER_SIZE));
  const body = await reader.read(offset + ID3_HEADER_SIZE, bodySize);

  const tags = new Map<string, Uint8Array>();
  for (const frame of parseId3Frames(header, body)) {
    if (frame.id !== "GEOB" && frame.id !== "GEO") continue;
    const geob = parseGeob(frame.data);
    if (geob === null || !geob.description.startsWith(SERATO_PREFIX)) continue;
    // The first frame of a name wins, as it would for any ID3 reader.
    if (!tags.has(geob.description)) tags.set(geob.description, geob.data);
  }
  return tags;
}

/**
 * Finds the `ID3 ` chunk of an AIFF file.
 *
 * AIFF is a list of chunks — `[4-char id][uint32 size][data, padded to even]`
 * — inside one `FORM`. The sound itself is one of them and is skipped over by
 * its size, so this reads eight bytes per chunk however long the audio is.
 */
async function readAiffSeratoTags(reader: ByteReader): Promise<SeratoTags | null> {
  const form = await reader.read(0, 12);
  if (form.length < 12) return null;
  const text = (bytes: Uint8Array, at: number) =>
    String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);
  if (text(form, 0) !== "FORM") return null;
  const formType = text(form, 8);
  if (formType !== "AIFF" && formType !== "AIFC") return null;

  let offset = 12;
  // A real file has a handful of chunks. The bound is against a size field
  // that loops the walk, not against a large file.
  for (let chunk = 0; chunk < 1024 && offset + 8 <= reader.size; chunk += 1) {
    const header = await reader.read(offset, 8);
    if (header.length < 8) break;
    const id = text(header, 0);
    const size = new DataView(header.buffer, header.byteOffset, 8).getUint32(4, false);
    const dataAt = offset + 8;

    if (id === "ID3 " || id === "id3 ") {
      return readId3SeratoTags(reader, dataAt, Math.min(size, reader.size - dataAt));
    }
    offset = dataAt + size + (size % 2);
  }
  return new Map();
}

/**
 * Serato's tags in a file, or null when the file could not be read as the
 * container it is named for.
 *
 * An empty map is a readable file with nothing of Serato's in it.
 */
export async function readSeratoTags(
  reader: ByteReader,
  container: AudioContainer,
): Promise<SeratoTags | null> {
  switch (container) {
    case "mp3":
      // The tag is at the very start of the file. One appended to the end
      // instead is legal ID3v2.4 and is not something Serato writes.
      return readId3SeratoTags(reader, 0, reader.size);
    case "aiff":
      return readAiffSeratoTags(reader);
  }
}

/* -------------------------------------------------------------- analysis -- */

export interface SeratoFileAnalysis {
  /**
   * The version in the file's `Serato Analysis` tag, as "major.minor", or
   * null when the file carries Serato tags and not that one.
   */
  readonly analysisVersion: string | null;
  /**
   * Beat grid markers in track order. Empty when the file has no grid, or has
   * one this parser could not read — `unparsed` says which.
   */
  readonly beatGrid: readonly SeratoBeatGridMarker[];
  /** Hot cues in pad order. */
  readonly cues: readonly SeratoCue[];
  readonly loops: readonly SeratoLoop[];
  readonly trackColor: string | null;
  readonly bpmLocked: boolean | null;
  /**
   * What was there and not understood: a tag whose payload did not parse, by
   * the tag's name, and entries inside `Serato Markers2` as
   * `Serato Markers2/<entry>`. Tags this package does not interpret at all —
   * the waveform overview, the auto-gain — are not listed: they are not read,
   * rather than misread.
   */
  readonly unparsed: readonly string[];
}

const BEATGRID_TAG = "Serato BeatGrid";
const MARKERS2_TAG = "Serato Markers2";
const ANALYSIS_TAG = "Serato Analysis";

/**
 * One file's Serato tags as an analysis, or null when it has none.
 *
 * Null means Serato has never written to the file. A file with tags and no
 * grid or cues — loaded once, never gridded — is still an analysis, with empty
 * lists: "Serato has seen this and there are no cues" is a fact worth keeping
 * apart from "Serato has not seen this".
 */
export function toFileAnalysis(tags: SeratoTags): SeratoFileAnalysis | null {
  if (tags.size === 0) return null;

  const unparsed: string[] = [];

  let beatGrid: readonly SeratoBeatGridMarker[] = [];
  const gridPayload = tags.get(BEATGRID_TAG);
  if (gridPayload !== undefined) {
    const parsed = parseBeatGrid(gridPayload);
    if (parsed === null) unparsed.push(BEATGRID_TAG);
    else beatGrid = parsed;
  }

  let cues: readonly SeratoCue[] = [];
  let loops: readonly SeratoLoop[] = [];
  let trackColor: string | null = null;
  let bpmLocked: boolean | null = null;
  const markersPayload = tags.get(MARKERS2_TAG);
  if (markersPayload !== undefined) {
    const parsed = parseMarkers2(markersPayload);
    if (parsed === null) {
      unparsed.push(MARKERS2_TAG);
    } else {
      ({ cues, loops, trackColor, bpmLocked } = parsed);
      for (const entry of parsed.unparsed) unparsed.push(`${MARKERS2_TAG}/${entry}`);
    }
  }

  const version = tags.get(ANALYSIS_TAG);
  const analysisVersion =
    version !== undefined && version.length >= 2 ? `${version[0]}.${version[1]}` : null;

  return { analysisVersion, beatGrid, cues, loops, trackColor, bpmLocked, unparsed };
}

/**
 * What looking inside one file found.
 *
 * Four answers, because they call for four different things from the person
 * reading them: `analysed` is data; `not_analysed` is "open it in Serato";
 * `unsupported` is "FlowGraph does not read this kind of file yet"; and
 * `unreadable` is "something is wrong with this file, or with reading it".
 * Only the last is a fault, and none of them is an error to throw.
 */
export type SeratoFileRead =
  | {
      readonly status: "analysed";
      readonly container: AudioContainer;
      readonly analysis: SeratoFileAnalysis;
    }
  | { readonly status: "not_analysed"; readonly container: AudioContainer }
  | { readonly status: "unsupported" }
  | { readonly status: "unreadable" };

/** Reads a file's Serato analysis through `reader`. Never throws on bad bytes. */
export async function readSeratoAnalysis(
  reader: ByteReader,
  container: AudioContainer,
): Promise<SeratoFileRead> {
  const tags = await readSeratoTags(reader, container);
  if (tags === null) return { status: "unreadable" };

  const analysis = toFileAnalysis(tags);
  return analysis === null
    ? { status: "not_analysed", container }
    : { status: "analysed", container, analysis };
}
