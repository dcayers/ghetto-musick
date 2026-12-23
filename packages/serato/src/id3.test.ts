import { describe, it, expect } from "vitest";
import { ID3_HEADER_SIZE, parseGeob, parseId3Frames, parseId3Header } from "./id3.js";
import { buildGeobData, buildId3Frame, buildId3Tag } from "./audio-fixtures.js";

/**
 * ID3v2 framing — the envelope Serato's tags travel in on MP3 and AIFF.
 *
 * The fixtures are built here rather than read from a file, so each test can
 * say which fault it is about. The faults are real ones: an unsynchronised
 * tag, a v2.4 tag whose sizes were written as plain integers, a size that
 * runs off the end.
 */

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));

function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Parses a whole tag the way a caller does: header, then the body after it. */
function frames(tag: Uint8Array) {
  const header = parseId3Header(tag);
  if (header === null) throw new Error("fixture is not a tag");
  return parseId3Frames(header, tag.subarray(ID3_HEADER_SIZE));
}

const payload = Uint8Array.of(1, 2, 3, 4, 5);

describe("parseId3Header", () => {
  it("reads the version and the sync-safe size", () => {
    const tag = buildId3Tag([buildId3Frame("TIT2", ascii("\0Title"))], { padding: 10 });

    expect(parseId3Header(tag)).toEqual({
      majorVersion: 4,
      flags: 0,
      bodySize: tag.length - ID3_HEADER_SIZE,
    });
  });

  it("returns null for a file that starts with audio", () => {
    expect(parseId3Header(Uint8Array.of(0xff, 0xfb, 0x90, 0, 0, 0, 0, 0, 0, 0))).toBeNull();
  });

  it("returns null for fewer than ten bytes", () => {
    expect(parseId3Header(ascii("ID3"))).toBeNull();
  });

  it("refuses a version it does not know", () => {
    const tag = buildId3Tag([]);
    tag[3] = 5;
    expect(parseId3Header(tag)).toBeNull();
  });

  it("refuses a size that is not sync-safe", () => {
    const tag = buildId3Tag([]);
    tag[6] = 0x80;
    expect(parseId3Header(tag)).toBeNull();
  });
});

describe("parseId3Frames", () => {
  it("returns each frame and stops at the padding", () => {
    const tag = buildId3Tag(
      [buildId3Frame("TIT2", ascii("\0Title")), buildId3Frame("GEOB", payload)],
      { padding: 32 },
    );

    expect(frames(tag).map((frame) => frame.id)).toEqual(["TIT2", "GEOB"]);
    expect(frames(tag)[1]!.data).toEqual(payload);
  });

  it("reads ID3v2.3, whose frame sizes are plain integers", () => {
    // 200 bytes: 0x000000C8 as a plain size, and not a legal sync-safe one.
    const large = new Uint8Array(200).fill(7);
    const tag = buildId3Tag([buildId3Frame("GEOB", large, 3), buildId3Frame("TIT2", payload, 3)], {
      version: 3,
    });

    const parsed = frames(tag);
    expect(parsed.map((frame) => frame.id)).toEqual(["GEOB", "TIT2"]);
    expect(parsed[0]!.data).toEqual(large);
  });

  it("reads a v2.4 tag whose sizes were written as plain integers", () => {
    // The old iTunes fault. 300 bytes is 0x0000012C: read as sync-safe that
    // is 172, which lands mid-frame; read plainly it lands on the next id.
    const large = new Uint8Array(300).fill(9);
    const broken = concat(ascii("GEOB"), Uint8Array.of(0, 0, 0x01, 0x2c, 0, 0), large);
    const tag = buildId3Tag([broken, buildId3Frame("TIT2", payload)]);

    const parsed = frames(tag);
    expect(parsed.map((frame) => frame.id)).toEqual(["GEOB", "TIT2"]);
    expect(parsed[0]!.data.length).toBe(300);
  });

  it("reads a correctly sync-safe v2.4 size above 127 bytes", () => {
    const large = new Uint8Array(300).fill(9);
    const tag = buildId3Tag([buildId3Frame("GEOB", large), buildId3Frame("TIT2", payload)]);

    expect(frames(tag)[0]!.data.length).toBe(300);
  });

  it("undoes unsynchronisation across a v2.3 tag", () => {
    // FF 00 on disk for every FF in the data.
    const data = Uint8Array.of(0x10, 0xff, 0xe0, 0x20);
    const stored = Uint8Array.of(0x10, 0xff, 0x00, 0xe0, 0x20);
    const tag = buildId3Tag([buildId3Frame("GEOB", data, 3)], { version: 3 });
    // Rebuild the body by hand: the size says 4, the bytes on disk are 5.
    const body = concat(ascii("GEOB"), Uint8Array.of(0, 0, 0, 4, 0, 0), stored);

    const parsed = parseId3Frames({ majorVersion: 3, flags: 0x80, bodySize: body.length }, body);
    expect(parsed[0]!.data).toEqual(data);
    // And the same tag without the flag is left alone.
    expect(frames(tag)[0]!.data).toEqual(data);
  });

  it("undoes unsynchronisation on a single v2.4 frame", () => {
    const stored = Uint8Array.of(0x10, 0xff, 0x00, 0xe0);
    const body = concat(ascii("GEOB"), Uint8Array.of(0, 0, 0, 4, 0, 0x02), stored);

    const parsed = parseId3Frames({ majorVersion: 4, flags: 0, bodySize: body.length }, body);
    expect(parsed[0]!.data).toEqual(Uint8Array.of(0x10, 0xff, 0xe0));
  });

  it("skips a v2.4 frame's data length indicator", () => {
    const body = concat(ascii("GEOB"), Uint8Array.of(0, 0, 0, 9, 0, 0x01), Uint8Array.of(0, 0, 0, 5), payload);

    const parsed = parseId3Frames({ majorVersion: 4, flags: 0, bodySize: body.length }, body);
    expect(parsed[0]!.data).toEqual(payload);
  });

  it("leaves out a compressed frame instead of returning its bytes as data", () => {
    const body = concat(
      ascii("GEOB"),
      Uint8Array.of(0, 0, 0, 5, 0, 0x08),
      payload,
      buildId3Frame("TIT2", payload),
    );

    const parsed = parseId3Frames({ majorVersion: 4, flags: 0, bodySize: body.length }, body);
    expect(parsed.map((frame) => frame.id)).toEqual(["TIT2"]);
  });

  it("skips a v2.4 extended header", () => {
    const extended = Uint8Array.of(0, 0, 0, 6, 1, 0); // six bytes, itself included
    const body = concat(extended, buildId3Frame("GEOB", payload));

    const parsed = parseId3Frames({ majorVersion: 4, flags: 0x40, bodySize: body.length }, body);
    expect(parsed.map((frame) => frame.id)).toEqual(["GEOB"]);
  });

  it("reads ID3v2.2's three-character frames", () => {
    const body = concat(ascii("GEO"), Uint8Array.of(0, 0, 5), payload, ascii("TT2"), Uint8Array.of(0, 0, 1, 0));

    const parsed = parseId3Frames({ majorVersion: 2, flags: 0, bodySize: body.length }, body);
    expect(parsed.map((frame) => frame.id)).toEqual(["GEO", "TT2"]);
    expect(parsed[0]!.data).toEqual(payload);
  });

  it("stops at a frame whose size runs past the tag, keeping the ones before it", () => {
    const body = concat(
      buildId3Frame("TIT2", payload),
      ascii("GEOB"),
      Uint8Array.of(0, 0, 0x7f, 0x7f, 0, 0),
      payload,
    );

    const parsed = parseId3Frames({ majorVersion: 4, flags: 0, bodySize: body.length }, body);
    expect(parsed.map((frame) => frame.id)).toEqual(["TIT2"]);
  });

  it("does not read past the size the header declared", () => {
    const first = buildId3Frame("TIT2", payload);
    const body = concat(first, buildId3Frame("GEOB", payload));

    const parsed = parseId3Frames({ majorVersion: 4, flags: 0, bodySize: first.length }, body);
    expect(parsed.map((frame) => frame.id)).toEqual(["TIT2"]);
  });

  it("returns nothing for an empty body", () => {
    expect(parseId3Frames({ majorVersion: 4, flags: 0, bodySize: 0 }, new Uint8Array(0))).toEqual([]);
  });
});

describe("parseGeob", () => {
  it("reads the frame the way Serato writes it", () => {
    expect(parseGeob(buildGeobData("Serato BeatGrid", payload))).toEqual({
      mimeType: "application/octet-stream",
      fileName: "",
      description: "Serato BeatGrid",
      data: payload,
    });
  });

  it("reads a UTF-16 description, with its two-byte terminators", () => {
    const utf16 = (text: string): Uint8Array =>
      concat(Uint8Array.of(0xff, 0xfe), ...[...text].map((char) => Uint8Array.of(char.charCodeAt(0), 0)));
    const data = concat(
      Uint8Array.of(0x01),
      ascii("application/octet-stream"),
      Uint8Array.of(0),
      utf16(""),
      Uint8Array.of(0, 0),
      utf16("Serato Markers2"),
      Uint8Array.of(0, 0),
      payload,
    );

    expect(parseGeob(data)).toMatchObject({ description: "Serato Markers2", data: payload });
  });

  it("keeps a payload that itself contains zero bytes", () => {
    const zeros = Uint8Array.of(0, 0, 1, 0);
    expect(parseGeob(buildGeobData("Serato Analysis", zeros))?.data).toEqual(zeros);
  });

  it("returns null when a string has no terminator", () => {
    expect(parseGeob(concat(Uint8Array.of(0), ascii("application/octet-stream")))).toBeNull();
  });

  it("returns null for an encoding byte that is not one", () => {
    const data = buildGeobData("Serato BeatGrid", payload);
    data[0] = 9;
    expect(parseGeob(data)).toBeNull();
  });
});
