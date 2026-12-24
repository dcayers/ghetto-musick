import { describe, expect, it } from "vitest";

import {
  CAMELOT_KEYS,
  editsBetween,
  firstBeatText,
  readFirstBeat,
  readTempo,
  tempoText,
} from "./tempo-entry.js";

describe("readTempo", () => {
  it.each([
    ["128", 128],
    [" 127.5 ", 127.5],
    ["127,55", 127.55],
    ["40", 40],
    ["250", 250],
    ["128.", 128],
    ["", null],
    ["  ", null],
  ])("reads %j as %s", (text, bpm) => {
    expect(readTempo(text)).toEqual({ value: bpm, problem: null });
  });

  it.each([
    ["39.99", /between 40 and 250/],
    ["250.01", /between 40 and 250/],
    ["127.555", /two decimal places/],
    ["fast", /as a number/],
    ["-128", /as a number/],
    ["1e2", /as a number/],
    ["1,280.5", /as a number/],
  ])("says what is wrong with %j", (text, problem) => {
    expect(readTempo(text).problem).toMatch(problem);
  });
});

describe("a tempo that came with the song", () => {
  it("can be changed, and not taken away", () => {
    expect(readTempo("", true).problem).toMatch(/Type another one/);
    expect(readTempo("127.5", true)).toEqual({ value: 127.5, problem: null });
    expect(readTempo("")).toEqual({ value: null, problem: null });
  });
});

describe("readFirstBeat", () => {
  it("reads a time as the inspector does, to the millisecond", () => {
    expect(readFirstBeat("0:00.42", 300)).toEqual({ value: 0.42, problem: null });
    expect(readFirstBeat("1:02,5", 300)).toEqual({ value: 62.5, problem: null });
    expect(readFirstBeat("0", 300)).toEqual({ value: 0, problem: null });
    expect(readFirstBeat("", 300)).toEqual({ value: null, problem: null });
  });

  it("says what is wrong", () => {
    expect(readFirstBeat("soon", 300).problem).toMatch(/minutes and seconds/);
    expect(readFirstBeat("5:00", 300).problem).toBe(
      "That is after the end of the song, which is 5:00 long.",
    );
  });

  it("takes any time in a song whose length is not known", () => {
    expect(readFirstBeat("5:00", null)).toEqual({ value: 300, problem: null });
  });
});

describe("the texts", () => {
  it("come back as what they were", () => {
    for (const bpm of [40, 127.5, 133.99, null]) {
      expect(readTempo(tempoText(bpm)).value).toBe(bpm);
    }
    for (const seconds of [0, 0.42, 62.005, null]) {
      expect(readFirstBeat(firstBeatText(seconds), 300).value).toBe(seconds);
    }
  });

  it("rounds an imported tempo to what can be saved", () => {
    expect(tempoText(123.456)).toBe("123.46");
  });
});

describe("CAMELOT_KEYS", () => {
  it("is the wheel, in order", () => {
    expect(CAMELOT_KEYS).toHaveLength(24);
    expect(CAMELOT_KEYS.slice(0, 3)).toEqual(["1A", "1B", "2A"]);
    expect(CAMELOT_KEYS.at(-1)).toBe("12B");
  });
});

describe("editsBetween", () => {
  const unknown = { bpm: null, keySignature: null, firstBeatSeconds: null };

  it("sends only what changed", () => {
    expect(editsBetween(unknown, { ...unknown, bpm: 128 })).toEqual({ bpm: 128 });
    expect(
      editsBetween({ bpm: 128, keySignature: "8A", firstBeatSeconds: 0.42 }, { ...unknown, bpm: 128 }),
    ).toEqual({ keySignature: null, firstBeatSeconds: null });
  });

  it("has nothing to send when nothing did", () => {
    expect(editsBetween(unknown, { ...unknown })).toBeNull();
  });
});
