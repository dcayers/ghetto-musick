/**
 * Bytes shaped like an audio file Serato has analysed — for tests only.
 *
 * ADR-0010 keeps real audio out of the repository: it is someone's music, and
 * usually someone else's copyright. So the tests build what they need here —
 * an ID3v2 tag holding `Serato BeatGrid` and `Serato Markers2` frames, with a
 * few bytes after it where the sound would be. Nothing in the result plays.
 *
 * These are encoders, and they are **not a way to write a cue**: this module
 * returns byte arrays and imports no filesystem call, like every parser beside
 * it, and it is published only under `@flowgraph/serato/fixtures`, never from
 * the package entry. ADR-0010's invariant — FlowGraph never writes to an audio
 * file — is about the disk, and nothing here can reach it.
 *
 * The layouts are the ones `id3.ts`, `beatgrid.ts` and `markers2.ts` document.
 * A fixture written from the same reading of the format as the parser agrees
 * with the parser by construction, which is the trap ADR-0010 records. What
 * checks the reading is a real file: see the ADR's note on the one this was
 * run against.
 */

export interface FixtureGridMarker {
  readonly positionSeconds: number;
  /** For every marker but the last. */
  readonly beatsUntilNext?: number;
  /** For the last marker. */
  readonly bpm?: number;
}

export interface FixtureCue {
  readonly index: number;
  readonly positionMs: number;
  /** `#rrggbb`. Defaults to Serato's red. */
  readonly color?: string;
  readonly name?: string;
}

export interface FixtureLoop {
  readonly index: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly locked?: boolean;
  readonly name?: string;
}

/** One `Serato Markers2` entry, by name, with its data already encoded. */
export interface FixtureMarkers2Entry {
  readonly name: string;
  readonly data: Uint8Array;
}

function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

function uint32(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, false);
  return bytes;
}

function float32(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setFloat32(0, value, false);
  return bytes;
}

function syncSafe(value: number): Uint8Array {
  return Uint8Array.of((value >> 21) & 0x7f, (value >> 14) & 0x7f, (value >> 7) & 0x7f, value & 0x7f);
}

function colorBytes(color: string): Uint8Array {
  const value = Number.parseInt(color.replace(/^#/, ""), 16);
  return Uint8Array.of((value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff);
}

/* --------------------------------------------------------------- payloads -- */

/** A `Serato BeatGrid` payload. */
export function buildBeatGridPayload(markers: readonly FixtureGridMarker[]): Uint8Array {
  const parts: Uint8Array[] = [Uint8Array.of(0x01, 0x00), uint32(markers.length)];
  markers.forEach((marker, index) => {
    parts.push(float32(marker.positionSeconds));
    parts.push(
      index === markers.length - 1
        ? float32(marker.bpm ?? 120)
        : uint32(marker.beatsUntilNext ?? 4),
    );
  });
  parts.push(Uint8Array.of(0x37)); // the footer; Serato's is "apparently random"
  return concat(...parts);
}

export function cueEntry(cue: FixtureCue): FixtureMarkers2Entry {
  return {
    name: "CUE",
    data: concat(
      Uint8Array.of(0x00, cue.index),
      uint32(cue.positionMs),
      Uint8Array.of(0x00),
      colorBytes(cue.color ?? "#cc0000"),
      Uint8Array.of(0x00, 0x00),
      utf8(cue.name ?? ""),
      Uint8Array.of(0x00),
    ),
  };
}

export function loopEntry(loop: FixtureLoop): FixtureMarkers2Entry {
  return {
    name: "LOOP",
    data: concat(
      Uint8Array.of(0x00, loop.index),
      uint32(loop.startMs),
      uint32(loop.endMs),
      Uint8Array.of(0xff, 0xff, 0xff, 0xff),
      Uint8Array.of(0x00, 0x27, 0xaa, 0xe1), // A R G B — Serato's loop blue
      Uint8Array.of(0x00, loop.locked === true ? 1 : 0),
      utf8(loop.name ?? ""),
      Uint8Array.of(0x00),
    ),
  };
}

export const trackColorEntry = (color: string): FixtureMarkers2Entry => ({
  name: "COLOR",
  data: concat(Uint8Array.of(0x00), colorBytes(color)),
});

export const bpmLockEntry = (locked: boolean): FixtureMarkers2Entry => ({
  name: "BPMLOCK",
  data: Uint8Array.of(locked ? 1 : 0),
});

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Base64 the way Serato writes it: no padding. */
function base64(bytes: Uint8Array): string {
  let out = "";
  let held = 0;
  let bits = 0;
  for (const byte of bytes) {
    held = (held << 8) | byte;
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      out += BASE64[(held >> bits) & 0x3f];
    }
  }
  if (bits > 0) out += BASE64[(held << (6 - bits)) & 0x3f];
  return out;
}

export interface Markers2Options {
  /** Pad with zero bytes to this length. Serato's minimum is 470. */
  readonly minimumSize?: number;
  /** Characters per line. Serato breaks at 72. */
  readonly lineLength?: number;
}

/** The entry list, before it is base64-encoded and wrapped. */
export function encodeMarkers2Entries(entries: readonly FixtureMarkers2Entry[]): Uint8Array {
  return concat(
    Uint8Array.of(0x01, 0x01),
    ...entries.flatMap((entry) => [ascii(entry.name), Uint8Array.of(0x00), uint32(entry.data.length), entry.data]),
    Uint8Array.of(0x00),
  );
}

/** Wraps already-encoded base64 text as a `Serato Markers2` payload. */
export function wrapMarkers2Text(text: string, options: Markers2Options = {}): Uint8Array {
  const lineLength = options.lineLength ?? 72;
  const lines: string[] = [];
  for (let i = 0; i < text.length; i += lineLength) lines.push(text.slice(i, i + lineLength));

  const body = concat(Uint8Array.of(0x01, 0x01), ascii(lines.join("\n")));
  const size = Math.max(body.length + 1, options.minimumSize ?? 470);
  const out = new Uint8Array(size);
  out.set(body);
  return out;
}

/** A `Serato Markers2` payload. */
export function buildMarkers2Payload(
  entries: readonly FixtureMarkers2Entry[],
  options: Markers2Options = {},
): Uint8Array {
  return wrapMarkers2Text(base64(encodeMarkers2Entries(entries)), options);
}

/* ------------------------------------------------------------------- ID3 -- */

export type Id3Version = 3 | 4;

/** The inside of a `GEOB` frame, the way Serato fills one in. */
export function buildGeobData(description: string, payload: Uint8Array): Uint8Array {
  return concat(
    Uint8Array.of(0x00), // Latin-1
    ascii("application/octet-stream"),
    Uint8Array.of(0x00),
    Uint8Array.of(0x00), // an empty file name
    ascii(description),
    Uint8Array.of(0x00),
    payload,
  );
}

/** A whole frame: header and data. */
export function buildId3Frame(id: string, data: Uint8Array, version: Id3Version = 4): Uint8Array {
  const size = version === 4 ? syncSafe(data.length) : uint32(data.length);
  return concat(ascii(id), size, Uint8Array.of(0x00, 0x00), data);
}

export function buildId3Tag(
  frames: readonly Uint8Array[],
  options: { readonly version?: Id3Version; readonly padding?: number } = {},
): Uint8Array {
  const body = concat(...frames, new Uint8Array(options.padding ?? 0));
  return concat(ascii("ID3"), Uint8Array.of(options.version ?? 4, 0x00, 0x00), syncSafe(body.length), body);
}

/* ------------------------------------------------------------------ files -- */

export interface SeratoFileFixture {
  /** Omit for a file with no `Serato BeatGrid` tag. */
  readonly beatGrid?: readonly FixtureGridMarker[];
  /** Omit for a file with no `Serato Markers2` tag. */
  readonly markers2?: readonly FixtureMarkers2Entry[];
  /** The `Serato Analysis` version, as [major, minor]. Omit to leave the tag out. */
  readonly analysisVersion?: readonly [number, number];
  /** Frames to put ahead of Serato's, as a tagged file would have. */
  readonly otherFrames?: readonly Uint8Array[];
  readonly version?: Id3Version;
}

/**
 * Stands in for the sound. Starts like an MPEG audio frame so the file is not
 * mistaken for a second tag; it is not decodable and is not meant to be.
 */
const NOT_AUDIO = Uint8Array.of(0xff, 0xfb, 0x90, 0x00, 0x00, 0x00, 0x00, 0x00);

function seratoFrames(fixture: SeratoFileFixture): Uint8Array[] {
  const version = fixture.version ?? 4;
  const frame = (description: string, payload: Uint8Array) =>
    buildId3Frame("GEOB", buildGeobData(description, payload), version);

  const frames: Uint8Array[] = [...(fixture.otherFrames ?? [])];
  if (fixture.analysisVersion !== undefined) {
    frames.push(frame("Serato Analysis", Uint8Array.from(fixture.analysisVersion)));
  }
  if (fixture.markers2 !== undefined) {
    frames.push(frame("Serato Markers2", buildMarkers2Payload(fixture.markers2)));
  }
  if (fixture.beatGrid !== undefined) {
    frames.push(frame("Serato BeatGrid", buildBeatGridPayload(fixture.beatGrid)));
  }
  return frames;
}

/** An MP3-shaped file: an ID3v2 tag with Serato's frames, then filler. */
export function buildSeratoMp3(fixture: SeratoFileFixture = {}): Uint8Array {
  const tag = buildId3Tag(seratoFrames(fixture), {
    version: fixture.version ?? 4,
    padding: 64,
  });
  return concat(tag, NOT_AUDIO);
}

/** An MP3-shaped file with no tag at all: Serato has never written to it. */
export function buildUntaggedMp3(): Uint8Array {
  return concat(NOT_AUDIO, NOT_AUDIO);
}

function aiffChunk(id: string, data: Uint8Array): Uint8Array {
  return concat(ascii(id), uint32(data.length), data, new Uint8Array(data.length % 2));
}

/**
 * An AIFF-shaped file: `FORM`, a `COMM` and an `SSND` chunk, then the tag in
 * an `ID3 ` chunk — after the sound, which is where Serato puts it.
 */
export function buildSeratoAiff(fixture: SeratoFileFixture = {}): Uint8Array {
  const tag = buildId3Tag(seratoFrames(fixture), { version: fixture.version ?? 4 });
  const chunks = concat(
    aiffChunk("COMM", new Uint8Array(18)),
    // An odd length, so the walk has to honour the pad byte to find the tag.
    aiffChunk("SSND", new Uint8Array(33)),
    aiffChunk("ID3 ", tag),
  );
  return concat(ascii("FORM"), uint32(chunks.length + 4), ascii("AIFF"), chunks);
}
