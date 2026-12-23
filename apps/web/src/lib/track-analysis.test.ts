import { describe, expect, it } from "vitest";

import {
  beatGridSummary,
  cueBeatLabel,
  cueSectionMessage,
  formatCueTime,
  formatGridBpm,
  inkOn,
} from "./track-analysis.js";

describe("formatCueTime", () => {
  it("keeps the milliseconds a cue is stored at", () => {
    expect(formatCueTime(419)).toBe("0:00.419");
    expect(formatCueTime(55_921)).toBe("0:55.921");
    expect(formatCueTime(0)).toBe("0:00.000");
  });

  it("carries into minutes and hours", () => {
    expect(formatCueTime(61_005)).toBe("1:01.005");
    expect(formatCueTime(3_723_040)).toBe("1:02:03.040");
  });

  it("rounds a fractional grid position to the millisecond", () => {
    expect(formatCueTime(422.036)).toBe("0:00.422");
    expect(formatCueTime(999.6)).toBe("0:01.000");
  });

  it("never renders a negative time", () => {
    expect(formatCueTime(-5)).toBe("0:00.000");
  });
});

describe("cueBeatLabel", () => {
  it("is null without a beat grid to count against", () => {
    expect(cueBeatLabel(null)).toBeNull();
  });

  it("names the beat a cue sits on", () => {
    expect(cueBeatLabel({ bar: 1, beat: 1, fraction: 0 })).toBe("Bar 1 · beat 1");
    expect(cueBeatLabel({ bar: 17, beat: 3, fraction: 0 })).toBe("Bar 17 · beat 3");
  });

  it("names the nearest beat for a cue set a few milliseconds late", () => {
    expect(cueBeatLabel({ bar: 19, beat: 3, fraction: 0.0227 })).toBe("Bar 19 · beat 3");
  });

  it("names the next beat for a cue set a few milliseconds early", () => {
    // 3 ms before the grid's first beat at 134 BPM: stored as the last beat of
    // bar 0, which is not where the DJ put it.
    expect(cueBeatLabel({ bar: 0, beat: 4, fraction: 0.993 })).toBe("Bar 1 · beat 1");
    expect(cueBeatLabel({ bar: 8, beat: 4, fraction: 0.95 })).toBe("Bar 9 · beat 1");
  });

  it("says so when a cue is deliberately between beats", () => {
    expect(cueBeatLabel({ bar: 5, beat: 2, fraction: 0.5 })).toBe("Bar 5 · beat 2.5");
    expect(cueBeatLabel({ bar: 5, beat: 2, fraction: 0.25 })).toBe("Bar 5 · beat 2.3");
  });

  it("treats exactly an eighth of a beat as on the beat", () => {
    expect(cueBeatLabel({ bar: 2, beat: 1, fraction: 0.125 })).toBe("Bar 2 · beat 1");
    expect(cueBeatLabel({ bar: 2, beat: 1, fraction: 0.875 })).toBe("Bar 2 · beat 2");
  });

  it("does not name a bar before the grid starts", () => {
    expect(cueBeatLabel({ bar: 0, beat: 2, fraction: 0 })).toBe("Before bar 1");
    expect(cueBeatLabel({ bar: -3, beat: 1, fraction: 0.4 })).toBe("Before bar 1");
  });

  it("counts in the bar length it is given", () => {
    expect(cueBeatLabel({ bar: 2, beat: 3, fraction: 0.99 }, 3)).toBe("Bar 3 · beat 1");
  });
});

describe("formatGridBpm", () => {
  it("drops the float32 tail Serato stores", () => {
    expect(formatGridBpm(133.99000549316406)).toBe("133.99");
    expect(formatGridBpm(128)).toBe("128");
    expect(formatGridBpm(87.5)).toBe("87.5");
  });
});

describe("beatGridSummary", () => {
  it("is null for a file with no grid", () => {
    expect(beatGridSummary([])).toBeNull();
  });

  it("states the tempo and the first beat of a steady grid", () => {
    expect(
      beatGridSummary([{ positionMs: 422.036, bpm: 133.99000549316406, beatsUntilNext: null }]),
    ).toBe("Beat grid at 133.99 BPM, first beat at 0:00.422.");
  });

  it("gives the range of a grid whose tempo moves", () => {
    expect(
      beatGridSummary([
        { positionMs: 100, bpm: 120, beatsUntilNext: 64 },
        { positionMs: 32_100, bpm: 126.5, beatsUntilNext: 32 },
        { positionMs: 47_278, bpm: 124, beatsUntilNext: null },
      ]),
    ).toBe("Beat grid in 3 sections, 120 to 126.5 BPM, first beat at 0:00.100.");
  });

  it("does not call two markers at one tempo a tempo change", () => {
    expect(
      beatGridSummary([
        { positionMs: 0, bpm: 128, beatsUntilNext: 16 },
        { positionMs: 7500, bpm: 128.001, beatsUntilNext: null },
      ]),
    ).toBe("Beat grid at 128 BPM, first beat at 0:00.000.");
  });
});

describe("cueSectionMessage", () => {
  const cue = {
    id: "c1",
    slot: 0,
    positionMs: 419,
    musicalPosition: null,
    name: null,
    color: null,
    source: "serato" as const,
  };

  it("names Serato as the origin when cues were read", () => {
    expect(cueSectionMessage({ status: "analysed", cues: [cue] }, "local")).toBe(
      "Read from this file's Serato tags.",
    );
  });

  it("separates an analysed file with no cues from one never analysed", () => {
    const none = cueSectionMessage({ status: "analysed", cues: [] }, "local");
    const never = cueSectionMessage({ status: "not_analysed", cues: [] }, "local");
    expect(none).toContain("no hot cues set");
    expect(never).toContain("has not analysed");
    expect(none).not.toBe(never);
  });

  it("says which formats are read when the file is another one", () => {
    expect(cueSectionMessage({ status: "unsupported", cues: [] }, "local")).toContain(
      "MP3 and AIFF",
    );
  });

  it("reports a file it could not read", () => {
    expect(cueSectionMessage({ status: "unreadable", cues: [] }, "local")).toBe(
      "FlowGraph could not read this file's tags.",
    );
  });

  it("explains an unread track by what kind of track it is", () => {
    const unread = { status: "not_read" as const, cues: [] };
    expect(cueSectionMessage(unread, "local")).toContain("Import from Serato");
    expect(cueSectionMessage(unread, "streaming")).toContain("streaming track has no file");
    expect(cueSectionMessage(unread, "missing")).toContain("file is missing");
    expect(cueSectionMessage(unread, null)).toContain("no file record");
  });
});

describe("inkOn", () => {
  it("puts light ink on Serato's dark pad colours", () => {
    expect(inkOn("#cc0000")).toBe("light");
    expect(inkOn("#0000cc")).toBe("light");
    expect(inkOn("#8800cc")).toBe("light");
  });

  it("puts dark ink on Serato's bright pad colours", () => {
    expect(inkOn("#cccc00")).toBe("dark");
    expect(inkOn("#00cc00")).toBe("dark");
    expect(inkOn("#00cccc")).toBe("dark");
    expect(inkOn("#ffffff")).toBe("dark");
  });
});
