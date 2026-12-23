/**
 * ID3v2 — enough of it to find the frames Serato writes. ADR-0010 §2.
 *
 * Serato keeps a track's beat grid and cue points inside the audio file, as
 * `GEOB` ("general encapsulated object") frames in the file's ID3v2 tag. This
 * module turns a tag's bytes into frames and a `GEOB` frame into its named
 * payload. What a payload means is `beatgrid.ts` and `markers2.ts`.
 *
 * **It takes bytes and returns data, and never touches the filesystem**, for
 * the reason `tlv.ts` gives: with no file handle there is nothing to write
 * to. Reading the bytes off the disk is `read-audio.ts`.
 *
 * Every parse is fallible by design. A tag written by software we do not
 * control stops the parse at the first frame that does not fit instead of
 * throwing; the frames before it are still returned.
 *
 * Handled: ID3v2.2, v2.3 and v2.4; tag- and frame-level unsynchronisation;
 * an extended header; frames with a group byte or a data-length indicator;
 * v2.4 frame sizes written as plain integers instead of sync-safe ones (an
 * old iTunes fault that is still in people's libraries). A compressed or
 * encrypted frame is skipped, since nothing here can open one.
 */

export const ID3_HEADER_SIZE = 10;

export interface Id3Header {
  /** 2, 3 or 4 — the `x` in ID3v2.x. */
  readonly majorVersion: number;
  readonly flags: number;
  /** Length of the tag after its 10-byte header, footer not included. */
  readonly bodySize: number;
}

export interface Id3Frame {
  /** Four characters, or three in ID3v2.2: "GEOB", "TIT2", "GEO". */
  readonly id: string;
  readonly data: Uint8Array;
}

/** A `GEOB` frame: an opaque payload with a name. */
export interface GeobFrame {
  readonly mimeType: string;
  readonly fileName: string;
  /** What Serato keys on: "Serato BeatGrid", "Serato Markers2". */
  readonly description: string;
  readonly data: Uint8Array;
}

const TAG_UNSYNCHRONISED = 0x80;
const TAG_EXTENDED_HEADER = 0x40;

function uint32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0
  );
}

/** A 28-bit integer in four bytes of seven bits each, or null if a high bit is set. */
function syncSafe(bytes: Uint8Array, offset: number): number | null {
  let value = 0;
  for (let i = 0; i < 4; i += 1) {
    const byte = bytes[offset + i];
    if (byte === undefined || byte >= 0x80) return null;
    value = (value << 7) | byte;
  }
  return value;
}

/**
 * Reads the 10-byte tag header, or returns null when these bytes are not one.
 *
 * Null is the ordinary answer for an MP3 with no tag: the file simply starts
 * with audio.
 */
export function parseId3Header(bytes: Uint8Array): Id3Header | null {
  if (bytes.length < ID3_HEADER_SIZE) return null;
  if (bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return null; // "ID3"

  const majorVersion = bytes[3]!;
  if (majorVersion < 2 || majorVersion > 4) return null;
  if (bytes[4] === 0xff) return null;

  const bodySize = syncSafe(bytes, 6);
  if (bodySize === null) return null;

  return { majorVersion, flags: bytes[5]!, bodySize };
}

/**
 * Undoes unsynchronisation: every `FF 00` was written for an `FF`.
 *
 * The scheme exists so that no byte pair in a tag looks like the start of an
 * MPEG audio frame to an old player.
 */
function removeUnsynchronisation(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length);
  let length = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i]!;
    out[length] = byte;
    length += 1;
    if (byte === 0xff && bytes[i + 1] === 0x00) i += 1;
  }
  return out.subarray(0, length);
}

function isFrameId(bytes: Uint8Array, offset: number, length: number): boolean {
  for (let i = 0; i < length; i += 1) {
    const byte = bytes[offset + i];
    if (byte === undefined) return false;
    const upper = byte >= 0x41 && byte <= 0x5a;
    const digit = byte >= 0x30 && byte <= 0x39;
    if (!upper && !digit) return false;
  }
  return true;
}

/** True when `offset` is where a frame, the padding, or the end of the tag would be. */
function landsCleanly(body: Uint8Array, offset: number): boolean {
  if (offset === body.length) return true;
  if (offset > body.length) return false;
  return body[offset] === 0 || isFrameId(body, offset, 4);
}

/**
 * The size of a v2.4 frame.
 *
 * The standard says sync-safe. Some writers stored a plain 32-bit integer
 * instead, and the two readings agree below 128 bytes and disagree above it —
 * so a frame is read the standard way unless only the plain reading leaves the
 * next frame where a frame can be.
 */
function frameSizeV4(body: Uint8Array, offset: number): number {
  const plain = uint32(body, offset + 4);
  const safe = syncSafe(body, offset + 4);
  if (safe === null || safe === plain) return plain;

  const next = offset + 10;
  if (landsCleanly(body, next + safe)) return safe;
  if (landsCleanly(body, next + plain)) return plain;
  return safe;
}

/**
 * Splits a tag body into frames.
 *
 * `body` is everything after the 10-byte header, `header.bodySize` bytes of
 * it. A shorter buffer is parsed as far as it goes.
 */
export function parseId3Frames(header: Id3Header, body: Uint8Array): Id3Frame[] {
  const { majorVersion, flags } = header;
  const tagUnsynchronised = (flags & TAG_UNSYNCHRONISED) !== 0;

  // Before v2.4 unsynchronisation covers the whole tag; from v2.4 it is
  // applied frame by frame, so sizes are read before it is undone.
  let bytes = majorVersion < 4 && tagUnsynchronised ? removeUnsynchronisation(body) : body;
  if (bytes.length > header.bodySize) bytes = bytes.subarray(0, header.bodySize);

  let offset = 0;

  if ((flags & TAG_EXTENDED_HEADER) !== 0) {
    // In v2.2 this bit means "compressed", with no scheme ever defined.
    if (majorVersion === 2) return [];
    if (bytes.length < 4) return [];
    if (majorVersion === 3) {
      offset = 4 + uint32(bytes, 0); // the size excludes its own four bytes
    } else {
      const size = syncSafe(bytes, 0); // the size includes them
      if (size === null) return [];
      offset = size;
    }
  }

  const idLength = majorVersion === 2 ? 3 : 4;
  const frameHeaderSize = majorVersion === 2 ? 6 : 10;
  const frames: Id3Frame[] = [];

  while (offset + frameHeaderSize <= bytes.length) {
    // A zero byte where an id should be is the tag's padding.
    if (!isFrameId(bytes, offset, idLength)) break;

    let id = "";
    for (let i = 0; i < idLength; i += 1) id += String.fromCharCode(bytes[offset + i]!);

    let size: number;
    if (majorVersion === 2) {
      size = (bytes[offset + 3]! << 16) | (bytes[offset + 4]! << 8) | bytes[offset + 5]!;
    } else if (majorVersion === 3) {
      size = uint32(bytes, offset + 4);
    } else {
      size = frameSizeV4(bytes, offset);
    }

    const start = offset + frameHeaderSize;
    const end = start + size;
    // A size that overruns the tag is corruption or a misread: stop rather
    // than hand the following frames to a parser as payload.
    if (end > bytes.length) break;

    let data = bytes.subarray(start, end);
    let readable = true;

    if (majorVersion === 4) {
      const format = bytes[offset + 9]!;
      if ((format & 0x02) !== 0 || tagUnsynchronised) data = removeUnsynchronisation(data);
      if ((format & 0x0c) !== 0) readable = false; // compressed or encrypted
      if ((format & 0x40) !== 0) data = data.subarray(1); // group identifier
      if ((format & 0x01) !== 0) data = data.subarray(4); // data length indicator
    } else if (majorVersion === 3) {
      const format = bytes[offset + 9]!;
      if ((format & 0xc0) !== 0) readable = false; // compressed or encrypted
      if ((format & 0x20) !== 0) data = data.subarray(1); // group identifier
    }

    if (readable) frames.push({ id, data });
    offset = end;
  }

  return frames;
}

/* ------------------------------------------------------------------ GEOB -- */

const ENCODING_LATIN1 = 0;
const ENCODING_UTF16 = 1;
const ENCODING_UTF16BE = 2;
const ENCODING_UTF8 = 3;

function latin1(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += String.fromCharCode(byte);
  return out;
}

function decodeText(bytes: Uint8Array, encoding: number): string {
  switch (encoding) {
    case ENCODING_UTF16: {
      // A byte-order mark decides; without one the standard's default is
      // little-endian in practice, which is what every writer emits.
      const bigEndian = bytes[0] === 0xfe && bytes[1] === 0xff;
      const hasMark = bigEndian || (bytes[0] === 0xff && bytes[1] === 0xfe);
      return new TextDecoder(bigEndian ? "utf-16be" : "utf-16le").decode(
        hasMark ? bytes.subarray(2) : bytes,
      );
    }
    case ENCODING_UTF16BE:
      return new TextDecoder("utf-16be").decode(bytes);
    case ENCODING_UTF8:
      return new TextDecoder("utf-8").decode(bytes);
    default:
      return latin1(bytes);
  }
}

/**
 * Reads one terminated string starting at `offset`.
 *
 * The terminator is one zero byte, or two on a two-byte boundary for UTF-16.
 * Returns null when there is none: a string that runs off the end of the
 * frame means the frame is not what it claims to be.
 */
function readTerminated(
  bytes: Uint8Array,
  offset: number,
  encoding: number,
): { text: string; next: number } | null {
  const wide = encoding === ENCODING_UTF16 || encoding === ENCODING_UTF16BE;
  const step = wide ? 2 : 1;

  for (let i = offset; i + step <= bytes.length; i += step) {
    const terminated = wide ? bytes[i] === 0 && bytes[i + 1] === 0 : bytes[i] === 0;
    if (terminated) {
      return { text: decodeText(bytes.subarray(offset, i), encoding), next: i + step };
    }
  }
  return null;
}

/**
 * Reads a `GEOB` frame's payload (`GEO` in ID3v2.2 has the same layout):
 *
 *     [encoding][MIME type, Latin-1]00[file name]00[description]00[data…]
 *
 * Serato writes Latin-1, `application/octet-stream`, an empty file name, and
 * the tag's name as the description.
 */
export function parseGeob(data: Uint8Array): GeobFrame | null {
  if (data.length < 4) return null;
  const encoding = data[0]!;
  if (encoding > ENCODING_UTF8) return null;

  // The MIME type is Latin-1 whatever the frame's encoding says.
  const mime = readTerminated(data, 1, ENCODING_LATIN1);
  if (mime === null) return null;
  const fileName = readTerminated(data, mime.next, encoding);
  if (fileName === null) return null;
  const description = readTerminated(data, fileName.next, encoding);
  if (description === null) return null;

  return {
    mimeType: mime.text,
    fileName: fileName.text,
    description: description.text,
    data: data.subarray(description.next),
  };
}
