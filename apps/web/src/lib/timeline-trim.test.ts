import { describe, expect, it } from "vitest";

import {
  isTrimmed,
  movedPoints,
  notToCueSentence,
  nudgeTrim,
  parseTime,
  playsText,
  pointsOf,
  samePoints,
  shortestStretch,
  snapTrim,
  trimLimit,
  trimReadout,
  trimSentence,
  trimTo,
  typedPoint,
  type Stretch,
  type TrimSong,
} from "./timeline-trim.js";

/** Five minutes and 0.3 seconds at 120 BPM: a beat is half a second. */
const song: TrimSong = { audioSeconds: 300.3, bpm: 120 };
const untimed: TrimSong = { audioSeconds: 300.3, bpm: null };
const whole: Stretch = { inSeconds: 0, outSeconds: 300.3 };
const NONE = { inSeconds: null, outSeconds: null };

describe("an edge near something to snap to", () => {
  const cursor = { seconds: 32.3, text: "at the cursor" };

  it("goes there and not to the beat", () => {
    expect(snapTrim(whole, "in", 32, song, [cursor])).toEqual({
      stretch: { inSeconds: 32.3, outSeconds: 300.3 },
      snap: cursor,
    });
    expect(snapTrim(whole, "out", 32, song, [cursor])).toEqual({
      stretch: { inSeconds: 0, outSeconds: 32.3 },
      snap: cursor,
    });
  });

  it("goes to the beat where there is nothing it can reach", () => {
    expect(snapTrim(whole, "in", 32.1, song, [])).toEqual({
      stretch: { inSeconds: 32, outSeconds: 300.3 },
      snap: null,
    });
    // Too near the other edge: a bar of the song has to be left.
    const short: Stretch = { inSeconds: 0, outSeconds: 33 };
    expect(snapTrim(short, "in", 32.1, song, [cursor])).toEqual({
      stretch: { inSeconds: 31, outSeconds: 33 },
      snap: null,
    });
  });

  it("goes anywhere when it is free", () => {
    expect(snapTrim(whole, "in", 32.123, song, [], "free").stretch.inSeconds).toBe(32.123);
  });
});

describe("where an edge may go", () => {
  it("snaps to the beat, counted from the start of the song", () => {
    expect(trimTo(whole, "in", 32.2, song)).toEqual({ inSeconds: 32, outSeconds: 300.3 });
    expect(trimTo(whole, "out", 200.3, song)).toEqual({ inSeconds: 0, outSeconds: 200.5 });
    // At 128 BPM a beat is 0.46875s, kept to the millisecond.
    expect(trimTo(whole, "in", 10, { ...song, bpm: 128 }).inSeconds).toBe(9.844);
  });

  it("snaps to half seconds when the tempo is not known", () => {
    expect(trimTo(whole, "in", 32.3, untimed).inSeconds).toBe(32.5);
    expect(trimTo(whole, "in", 32.3, { ...untimed, bpm: 0 }).inSeconds).toBe(32.5);
  });

  it("goes anywhere at all when it is free", () => {
    expect(trimTo(whole, "in", 32.2468, song, "free").inSeconds).toBe(32.247);
    expect(trimTo(whole, "out", 300.1, song, "free").outSeconds).toBe(300.1);
  });

  it("snaps to the end of the song, which is not on a beat", () => {
    expect(trimTo(whole, "out", 300.1, song).outSeconds).toBe(300.3);
    expect(trimTo({ inSeconds: 0, outSeconds: 200 }, "out", 299.9, song).outSeconds).toBe(300);
  });

  it("stays inside the audio", () => {
    expect(trimTo(whole, "in", -40, song).inSeconds).toBe(0);
    expect(trimTo(whole, "out", 4000, song).outSeconds).toBe(300.3);
    expect(trimTo(whole, "out", 4000, song, "free").outSeconds).toBe(300.3);
  });

  it("stops one bar short of the other edge, and two seconds without a tempo", () => {
    const middle = { inSeconds: 100, outSeconds: 200 };
    expect(shortestStretch({ ...song, bpm: 60 })).toBe(4);
    expect(trimTo(middle, "in", 250, { ...song, bpm: 60 }).inSeconds).toBe(196);
    expect(trimTo(middle, "out", 20, { ...song, bpm: 60 }).outSeconds).toBe(104);
    expect(trimTo(middle, "in", 250, untimed, "free").inSeconds).toBe(198);
  });

  it("asks no more of a song than there is of it", () => {
    const sting: TrimSong = { audioSeconds: 0.8, bpm: 120 };
    expect(shortestStretch(sting)).toBe(0.8);
    expect(trimTo({ inSeconds: 0, outSeconds: 0.8 }, "in", 0.5, sting).inSeconds).toBe(0);
    expect(trimTo({ inSeconds: 0, outSeconds: 0.8 }, "out", 0.2, sting).outSeconds).toBe(0.8);
  });
});

describe("one beat at a time", () => {
  it("moves either end to the next beat, from between two as well", () => {
    expect(nudgeTrim(whole, "in", 1, song)?.inSeconds).toBe(0.5);
    expect(nudgeTrim({ ...whole, inSeconds: 10.2 }, "in", -1, song)?.inSeconds).toBe(10);
    expect(nudgeTrim(whole, "out", -1, song)?.outSeconds).toBe(300);
    expect(nudgeTrim({ ...whole, outSeconds: 300 }, "out", 1, song)?.outSeconds).toBe(300.3);
  });

  it("has nowhere to go at the ends of the song and at the shortest it can be", () => {
    expect(nudgeTrim(whole, "in", -1, song)).toBeNull();
    expect(nudgeTrim(whole, "out", 1, song)).toBeNull();
    const bar = { inSeconds: 10, outSeconds: 12 };
    expect(nudgeTrim(bar, "in", 1, song)).toBeNull();
    expect(nudgeTrim(bar, "out", -1, song)).toBeNull();
  });

  it("comes back to where it started after as many beats the other way", () => {
    const odd: TrimSong = { audioSeconds: 300, bpm: 127 };
    let stretch: Stretch = { inSeconds: 0, outSeconds: 300 };
    for (let beat = 0; beat < 40; beat += 1) stretch = nudgeTrim(stretch, "in", 1, odd)!;
    for (let beat = 0; beat < 40; beat += 1) stretch = nudgeTrim(stretch, "in", -1, odd)!;
    expect(stretch.inSeconds).toBe(0);
  });
});

describe("the points that are kept", () => {
  it("keeps the song's own ends as no point at all", () => {
    const cut = { inSeconds: 32, outSeconds: 200 };
    expect(movedPoints(NONE, whole, cut, song)).toEqual(cut);
    expect(movedPoints(cut, cut, whole, song)).toEqual(NONE);
  });

  it("leaves an out point that was not moved as it was stored", () => {
    // Set for a longer file than the one there now: only an edit may change it.
    const stored = { inSeconds: null, outSeconds: 420 };
    expect(movedPoints(stored, whole, { ...whole, inSeconds: 8 }, song)).toEqual({
      inSeconds: 8,
      outSeconds: 420,
    });
  });

  it("does not send back an in point the song no longer reaches", () => {
    // The file was replaced by a shorter one, so the song plays from its start.
    const stored = { inSeconds: 400, outSeconds: null };
    expect(movedPoints(stored, whole, { ...whole, outSeconds: 90 }, song)).toEqual({
      inSeconds: null,
      outSeconds: 90,
    });
  });

  it("takes no time for the end of a song whose length is not known", () => {
    const unknown: TrimSong = { audioSeconds: Infinity, bpm: 120 };
    expect(movedPoints(NONE, whole, { ...whole, outSeconds: 900 }, unknown).outSeconds).toBe(900);
    expect(movedPoints(NONE, whole, { ...whole, inSeconds: 9 }, unknown).outSeconds).toBeNull();
  });

  it("knows a trim by either point", () => {
    expect(isTrimmed({})).toBe(false);
    expect(isTrimmed(NONE)).toBe(false);
    expect(isTrimmed({ inSeconds: 4 })).toBe(true);
    expect(isTrimmed({ outSeconds: 4 })).toBe(true);
  });
});

describe("the points of an item", () => {
  const items = [{ id: "one", inSeconds: 8 }, { id: "two", inSeconds: null, outSeconds: 90 }];

  it("are none where it has none, or is not there", () => {
    expect(pointsOf(items, "one")).toEqual({ inSeconds: 8, outSeconds: null });
    expect(pointsOf(items, "two")).toEqual({ inSeconds: null, outSeconds: 90 });
    expect(pointsOf(items, "gone")).toEqual(NONE);
  });

  it("are the same only while neither has changed", () => {
    const held = pointsOf(items, "two");
    expect(samePoints(held, pointsOf(items, "two"))).toBe(true);
    // What an undo of either end does, under an edge that is held.
    expect(samePoints(held, NONE)).toBe(false);
    expect(samePoints(held, { ...held, inSeconds: 8 })).toBe(false);
  });
});

describe("what is said", () => {
  const cut = { inSeconds: 32, outSeconds: 222 };

  it("says why an end was not put on a cue", () => {
    expect(notToCueSentence("Opus", "cue 1, Way in", "it goes out before this")).toBe(
      "Opus was not trimmed to cue 1, Way in: it goes out before this.",
    );
  });

  it("gives the edge in hand, and how long is left", () => {
    expect(trimReadout("in", cut)).toBe("in 0:32 · plays 3:10");
    expect(trimReadout("out", cut)).toBe("out 3:42 · plays 3:10");
    expect(trimSentence("Opus", "in", cut)).toBe("Opus comes in at 0:32 and plays 3:10.");
    expect(trimSentence("Opus", "out", cut)).toBe("Opus goes out at 3:42 and plays 3:10.");
    expect(playsText(cut, 242)).toBe("plays 3:10 of 4:02");
  });

  it("says why an edge will not move any further", () => {
    expect(trimLimit("Opus", "in", -1, song)).toBe("Opus already plays from its start.");
    expect(trimLimit("Opus", "out", 1, song)).toBe("Opus already plays to its end.");
    expect(trimLimit("Opus", "in", 1, song)).toBe("Opus is as short as it can be: one bar.");
    expect(trimLimit("Opus", "out", -1, untimed)).toBe(
      "Opus is as short as it can be: two seconds.",
    );
  });
});

describe("a time typed for a song of a known length", () => {
  it("is the song's end when that is how its length is shown, however it was rounded", () => {
    // Both are 4:05 on the page: one is a little longer than that, one shorter.
    expect(typedPoint(245, 245.04)).toBe(245.04);
    expect(typedPoint(245, 244.96)).toBe(244.96);
    expect(typedPoint(245, 245)).toBe(245);
    // And so it is kept as no out point at all.
    const long = { audioSeconds: 245.04, bpm: 120 };
    const cut = { inSeconds: 0, outSeconds: 180 };
    const to = { inSeconds: 0, outSeconds: typedPoint(245, 245.04)! };
    expect(movedPoints({ inSeconds: null, outSeconds: 180 }, cut, to, long)).toEqual(NONE);
  });

  it("is itself anywhere before that, and nowhere after it", () => {
    expect(typedPoint(244.9, 245.04)).toBe(244.9);
    expect(typedPoint(245.1, 245.04)).toBeNull();
    expect(typedPoint(900, 245.04)).toBeNull();
  });

  it("is itself where the length is not known", () => {
    expect(typedPoint(900, null)).toBe(900);
  });
});

describe("a typed time", () => {
  it("is read as minutes and seconds, or as seconds", () => {
    expect(parseTime("1:30")).toBe(90);
    expect(parseTime(" 1:30.5 ")).toBe(90.5);
    expect(parseTime("1:02:03")).toBe(3723);
    expect(parseTime("90")).toBe(90);
    expect(parseTime("0:07,25")).toBe(7.25);
    expect(parseTime(".5")).toBe(0.5);
  });

  it("is nothing when it is not one", () => {
    for (const text of ["", "abc", "1:", ":30", "1:75", "-3", "1:2:3:4", "1e3", "1.5:20"]) {
      expect(parseTime(text), text).toBeNull();
    }
  });
});
