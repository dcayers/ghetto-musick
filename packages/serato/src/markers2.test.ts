import { describe, it, expect } from "vitest";
import { parseMarkers2 } from "./markers2.js";
import {
  bpmLockEntry,
  buildMarkers2Payload,
  cueEntry,
  encodeMarkers2Entries,
  loopEntry,
  trackColorEntry,
  wrapMarkers2Text,
} from "./audio-fixtures.js";

/**
 * `Serato Markers2` — ADR-0010 §2.
 *
 * Most fixtures come from the builders in `audio-fixtures.ts`. One does not:
 * `HAND_ENCODED` was assembled byte by byte and base64-encoded by Node, not by
 * the builder, so a fault shared by the builder and the parser — the trap
 * ADR-0010 records about fixtures written from the model under test — does
 * not hide in every test at once.
 */

/**
 * COLOR #99ff99 · CUE pad 0 at 0 ms, #cc0000, unnamed · CUE pad 2 at
 * 93 456 ms, #0000cc, "Drop" · LOOP pad 1, 60 000–62 086 ms, locked, "Outro"
 * · BPMLOCK on.
 */
const HAND_ENCODED =
  "AQFDT0xPUgAAAAAEAJn/mUNVRQAAAAANAAAAAAAAAMwAAAAAAENVRQAAAAARAAIAAW0QAAAAzAAARHJvcABMT09QAAAAABoAAQAA6mAAAPKG/////wAnquEAAU91dHJvAEJQTUxPQ0sAAAAAAQEA";

describe("parseMarkers2", () => {
  it("reads a hand-encoded tag: colour, cues, a loop and the grid lock", () => {
    expect(parseMarkers2(wrapMarkers2Text(HAND_ENCODED))).toEqual({
      cues: [
        { index: 0, positionMs: 0, color: "#cc0000", name: null },
        { index: 2, positionMs: 93_456, color: "#0000cc", name: "Drop" },
      ],
      loops: [
        { index: 1, startMs: 60_000, endMs: 62_086, color: "#27aae1", locked: true, name: "Outro" },
      ],
      trackColor: "#99ff99",
      bpmLocked: true,
      unparsed: [],
    });
  });

  it("joins base64 that Serato broke into 72-character lines", () => {
    const payload = wrapMarkers2Text(HAND_ENCODED);
    // The fixture is long enough to have been broken, and was.
    expect(new TextDecoder().decode(payload)).toContain("\n");
    expect(parseMarkers2(payload)?.cues).toHaveLength(2);
  });

  it("stops at the zero fill after the base64", () => {
    const payload = buildMarkers2Payload([cueEntry({ index: 0, positionMs: 1000 })]);
    // Serato pads the tag to at least 470 bytes.
    expect(payload.length).toBe(470);
    expect(parseMarkers2(payload)?.cues).toEqual([
      { index: 0, positionMs: 1000, color: "#cc0000", name: null },
    ]);
  });

  it("reads a tag with no zero fill at all", () => {
    const payload = wrapMarkers2Text(HAND_ENCODED, { minimumSize: 0 });
    const exact = payload.subarray(0, payload.length - 1);
    expect(parseMarkers2(exact)?.cues).toHaveLength(2);
  });

  it("returns cues in pad order whatever order the file lists them in", () => {
    const payload = buildMarkers2Payload([
      cueEntry({ index: 5, positionMs: 50_000 }),
      cueEntry({ index: 1, positionMs: 10_000 }),
      cueEntry({ index: 3, positionMs: 30_000 }),
    ]);

    expect(parseMarkers2(payload)?.cues.map((cue) => cue.index)).toEqual([1, 3, 5]);
  });

  it("keeps one cue per pad, the later entry winning", () => {
    const payload = buildMarkers2Payload([
      cueEntry({ index: 0, positionMs: 1000, name: "first" }),
      cueEntry({ index: 0, positionMs: 2000, name: "second" }),
    ]);

    expect(parseMarkers2(payload)?.cues).toEqual([
      { index: 0, positionMs: 2000, color: "#cc0000", name: "second" },
    ]);
  });

  it("reads a cue name that is not ASCII", () => {
    const payload = buildMarkers2Payload([cueEntry({ index: 0, positionMs: 0, name: "ドロップ ↓" })]);
    expect(parseMarkers2(payload)?.cues[0]?.name).toBe("ドロップ ↓");
  });

  it("reads a position past what a 16-bit or signed field would hold", () => {
    // 40 minutes in: a long mix, or a recorded set.
    const payload = buildMarkers2Payload([cueEntry({ index: 0, positionMs: 2_400_000 })]);
    expect(parseMarkers2(payload)?.cues[0]?.positionMs).toBe(2_400_000);
  });

  it("keeps an entry it does not know by name, and reads the ones around it", () => {
    // FLIP is documented and not interpreted here; anything newer is unknown.
    const payload = buildMarkers2Payload([
      cueEntry({ index: 0, positionMs: 1000 }),
      { name: "FLIP", data: Uint8Array.of(0, 0, 1, 0, 0, 0, 0, 0, 0) },
      trackColorEntry("#ff8800"),
      bpmLockEntry(false),
    ]);

    expect(parseMarkers2(payload)).toMatchObject({
      cues: [{ index: 0, positionMs: 1000 }],
      trackColor: "#ff8800",
      bpmLocked: false,
      unparsed: ["FLIP"],
    });
  });

  it("reports a cue shorter than its layout instead of guessing at it", () => {
    const payload = buildMarkers2Payload([
      { name: "CUE", data: Uint8Array.of(0, 1, 0, 0) },
      cueEntry({ index: 2, positionMs: 5000 }),
    ]);

    expect(parseMarkers2(payload)).toMatchObject({
      cues: [{ index: 2, positionMs: 5000 }],
      unparsed: ["CUE"],
    });
  });

  it("keeps what it read when the last entry is cut off", () => {
    const whole = encodeMarkers2Entries([
      cueEntry({ index: 0, positionMs: 1000 }),
      loopEntry({ index: 0, startMs: 2000, endMs: 4000 }),
    ]);
    // Cut inside the loop's data.
    const cut = Buffer.from(whole.subarray(0, whole.length - 10)).toString("base64").replace(/=+$/, "");

    expect(parseMarkers2(wrapMarkers2Text(cut))).toMatchObject({
      cues: [{ index: 0, positionMs: 1000 }],
      loops: [],
      unparsed: ["LOOP"],
    });
  });

  it("repairs base64 one character longer than a multiple of four", () => {
    // Serato writes this; it is not valid base64. The reference repair is to
    // append an "A", which is what a trailing lone character is read as.
    const text = Buffer.from(encodeMarkers2Entries([cueEntry({ index: 0, positionMs: 1000 })]))
      .toString("base64")
      .replace(/=+$/, "");
    const padded = text.length % 4 === 0 ? `${text}A` : text;
    expect(padded.length % 4).toBe(1);

    expect(parseMarkers2(wrapMarkers2Text(padded))?.cues).toEqual([
      { index: 0, positionMs: 1000, color: "#cc0000", name: null },
    ]);
  });

  it("returns an empty tag for one with no entries", () => {
    expect(parseMarkers2(buildMarkers2Payload([]))).toEqual({
      cues: [],
      loops: [],
      trackColor: null,
      bpmLocked: null,
      unparsed: [],
    });
  });

  it("returns an empty tag for a version header followed only by zero fill", () => {
    const payload = new Uint8Array(470);
    payload[0] = 0x01;
    payload[1] = 0x01;
    expect(parseMarkers2(payload)?.cues).toEqual([]);
  });

  describe("refuses what is not a Markers2 tag", () => {
    it("an unknown outer version", () => {
      const payload = buildMarkers2Payload([cueEntry({ index: 0, positionMs: 0 })]);
      payload[1] = 0x02;
      expect(parseMarkers2(payload)).toBeNull();
    });

    it("a body that is not base64", () => {
      expect(parseMarkers2(wrapMarkers2Text("not*base64!"))).toBeNull();
    });

    it("an unknown inner version", () => {
      const inner = Buffer.from(Uint8Array.of(0x02, 0x00, 0x00)).toString("base64");
      expect(parseMarkers2(wrapMarkers2Text(inner))).toBeNull();
    });

    it("an empty payload", () => {
      expect(parseMarkers2(new Uint8Array(0))).toBeNull();
    });
  });
});
