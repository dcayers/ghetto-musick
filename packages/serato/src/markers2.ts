/**
 * `Serato Markers2` — cue points, saved loops and the track colour. ADR-0010 §2.
 *
 * The payload of the `GEOB` frame of that name is text inside binary:
 *
 *     01 01            version
 *     [base64 …]       with a line feed after every 72 characters
 *     00 00 00 …       zero fill, to at least 470 bytes
 *
 * and the base64 decodes to a list of named entries:
 *
 *     01 01                                   version, again
 *     [name, ASCII]00 [uint32 length] [data]  × n
 *     00                                      end of list
 *
 * Entry data, all big-endian:
 *
 *     CUE      00 [index] [uint32 position, ms] 00 [R G B] 00 00 [name, UTF-8]00
 *     LOOP     00 [index] [uint32 start, ms] [uint32 end, ms] FF FF FF FF
 *              [A R G B] 00 [locked] [name, UTF-8]00
 *     COLOR    00 [R G B]                      the track's colour in the library
 *     BPMLOCK  [0 | 1]                         whether the beat grid is locked
 *
 * The layout is the community's (Holzhaus, `serato-tags`). ADR-0010 records
 * that some of it is still unmapped, so an entry this module does not know —
 * `FLIP` is the documented one — is kept by name instead of dropped, and an
 * entry that is shorter than its layout is reported instead of guessed at.
 *
 * Pure: bytes in, data out, no filesystem.
 */

export interface SeratoCue {
  /** Serato's pad for the cue, from 0. Serato DJ Pro shows eight. */
  readonly index: number;
  /** Milliseconds from the start of the audio. A whole number: Serato stores it as one. */
  readonly positionMs: number;
  /**
   * `#rrggbb`, as stored.
   *
   * This is the stored colour, which is not always the one on screen: Serato
   * DJ Pro draws its own palette for these values.
   */
  readonly color: string;
  /** What the DJ called it, or null when they did not. */
  readonly name: string | null;
}

export interface SeratoLoop {
  readonly index: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly color: string;
  readonly locked: boolean;
  readonly name: string | null;
}

export interface SeratoMarkers2 {
  /** In pad order. One per pad: a later entry for the same pad replaces an earlier one. */
  readonly cues: readonly SeratoCue[];
  readonly loops: readonly SeratoLoop[];
  /** The track's colour in Serato's library, `#rrggbb`, when one is set. */
  readonly trackColor: string | null;
  readonly bpmLocked: boolean | null;
  /**
   * Entry names seen and not interpreted: an unknown type, or a known one
   * whose data was shorter than its layout.
   */
  readonly unparsed: readonly string[];
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_VALUES = new Map([...BASE64].map((char, index) => [char.charCodeAt(0), index]));

/**
 * Decodes Serato's base64.
 *
 * Unpadded, broken into lines, and sometimes one character longer than a
 * multiple of four — which is not valid base64 at all. The reference
 * implementation's repair is to append an `A`; the same thing happens here by
 * treating a lone trailing character as carrying six zero bits. Returns null
 * for a character outside the alphabet, since that means these bytes are not
 * what the tag's name says they are.
 */
function decodeBase64(text: Uint8Array): Uint8Array | null {
  const values: number[] = [];
  for (const byte of text) {
    if (byte === 0x0a || byte === 0x0d || byte === 0x20) continue; // line breaks
    if (byte === 0x3d) break; // "=": padding, if a writer ever adds it
    const value = BASE64_VALUES.get(byte);
    if (value === undefined) return null;
    values.push(value);
  }
  if (values.length % 4 === 1) values.push(0);

  const out = new Uint8Array(Math.floor((values.length * 6) / 8));
  let bits = 0;
  let held = 0;
  let length = 0;
  for (const value of values) {
    held = (held << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[length] = (held >> bits) & 0xff;
      length += 1;
    }
  }
  return out.subarray(0, length);
}

const hex = (byte: number): string => byte.toString(16).padStart(2, "0");
const rgb = (bytes: Uint8Array, offset: number): string =>
  `#${hex(bytes[offset]!)}${hex(bytes[offset + 1]!)}${hex(bytes[offset + 2]!)}`;

/** A zero-terminated UTF-8 string starting at `offset`; null when it is empty. */
function readName(bytes: Uint8Array, offset: number): string | null {
  let end = bytes.indexOf(0, offset);
  if (end === -1) end = bytes.length;
  const text = new TextDecoder("utf-8").decode(bytes.subarray(offset, end)).trim();
  return text === "" ? null : text;
}

const CUE_FIXED_BYTES = 12;
const LOOP_FIXED_BYTES = 20;

function parseCue(data: Uint8Array): SeratoCue | null {
  if (data.length < CUE_FIXED_BYTES) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    index: data[1]!,
    positionMs: view.getUint32(2, false),
    color: rgb(data, 7),
    name: readName(data, CUE_FIXED_BYTES),
  };
}

function parseLoop(data: Uint8Array): SeratoLoop | null {
  if (data.length < LOOP_FIXED_BYTES) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    index: data[1]!,
    startMs: view.getUint32(2, false),
    endMs: view.getUint32(6, false),
    color: rgb(data, 15), // after the alpha byte of A R G B
    locked: data[19] !== 0,
    name: readName(data, LOOP_FIXED_BYTES),
  };
}

/**
 * Parses a `Serato Markers2` payload.
 *
 * Returns null when the bytes are not a Markers2 tag this parser understands:
 * an unknown version, or a body that is not base64. A tag that parses and
 * holds no cues is an empty list, not null — a track with no cue points is
 * ordinary, and is not the same as one that could not be read.
 */
export function parseMarkers2(payload: Uint8Array): SeratoMarkers2 | null {
  if (payload.length < 2 || payload[0] !== 0x01 || payload[1] !== 0x01) return null;

  // The base64 runs to the zero fill, or to the end when there is none.
  let end = payload.indexOf(0, 2);
  if (end === -1) end = payload.length;

  const decoded = decodeBase64(payload.subarray(2, end));
  if (decoded === null) return null;
  // Nothing encoded at all is a tag with no entries.
  if (decoded.length === 0) {
    return { cues: [], loops: [], trackColor: null, bpmLocked: null, unparsed: [] };
  }
  if (decoded.length < 2 || decoded[0] !== 0x01 || decoded[1] !== 0x01) return null;

  const cues = new Map<number, SeratoCue>();
  const loops = new Map<number, SeratoLoop>();
  const unparsed: string[] = [];
  let trackColor: string | null = null;
  let bpmLocked: boolean | null = null;

  const view = new DataView(decoded.buffer, decoded.byteOffset, decoded.byteLength);
  let offset = 2;

  while (offset < decoded.length) {
    const nameEnd = decoded.indexOf(0, offset);
    // An empty name is the end of the list; no terminator is a cut-off entry.
    if (nameEnd === -1 || nameEnd === offset) break;

    let name = "";
    for (let i = offset; i < nameEnd; i += 1) name += String.fromCharCode(decoded[i]!);

    const lengthAt = nameEnd + 1;
    if (lengthAt + 4 > decoded.length) {
      unparsed.push(name);
      break;
    }
    const length = view.getUint32(lengthAt, false);
    const start = lengthAt + 4;
    if (start + length > decoded.length) {
      unparsed.push(name);
      break;
    }
    const data = decoded.subarray(start, start + length);
    offset = start + length;

    switch (name) {
      case "CUE": {
        const cue = parseCue(data);
        if (cue === null) unparsed.push(name);
        else cues.set(cue.index, cue);
        break;
      }
      case "LOOP": {
        const loop = parseLoop(data);
        if (loop === null) unparsed.push(name);
        else loops.set(loop.index, loop);
        break;
      }
      case "COLOR":
        if (data.length >= 4) trackColor = rgb(data, 1);
        else unparsed.push(name);
        break;
      case "BPMLOCK":
        if (data.length >= 1) bpmLocked = data[0] !== 0;
        else unparsed.push(name);
        break;
      default:
        unparsed.push(name);
    }
  }

  const byIndex = <T extends { index: number }>(a: T, b: T): number => a.index - b.index;
  return {
    cues: [...cues.values()].sort(byIndex),
    loops: [...loops.values()].sort(byIndex),
    trackColor,
    bpmLocked,
    unparsed,
  };
}
