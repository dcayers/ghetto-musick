import { describe, expect, it } from "vitest";

import { clipPlan } from "./audition.js";
import {
  carriedLoop,
  carriedPlace,
  cutToSet,
  firstInLoop,
  hasSpotify,
  isInLoop,
  isLoopHeard,
  loopRefusal,
  loopedPlan,
  playsAhead,
  restoredLoop,
  shortestLoop,
} from "./loop.js";
import { buildPlan, type PlaybackPlan } from "./plan.js";
import {
  TRACKS,
  type WorkspaceSetItem,
  type WorkspaceTrack,
  type WorkspaceTransition,
} from "../workspace-data.js";

const song = (id: string, over: Partial<WorkspaceTrack> = {}): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  title: id.toUpperCase(),
  bpm: 120,
  durationSeconds: 100,
  isDemo: false,
  source: "local",
  ...over,
});
const streamed = (id: string, over: Partial<WorkspaceTrack> = {}) =>
  song(id, { source: "streaming", streamingProvider: "spotify", ...over });
const silent = (id: string) => song(id, { source: "missing" });

type Place = string | [id: string, itemId: string, trim?: Partial<WorkspaceSetItem>];

/** A set of these songs. An item is named for its song unless it says otherwise. */
function planOf(
  songs: WorkspaceTrack[],
  places: Place[] = songs.map(({ id }) => id),
  transitions: WorkspaceTransition[] = [],
): PlaybackPlan {
  const items = places.map((place) => {
    const [trackId, id, trim] = typeof place === "string" ? [place, place] : place;
    return { id, trackId, notes: null, ...trim };
  });
  return buildPlan(
    { id: "set", name: "Friday", targetBpm: null, targetKey: null, items },
    songs,
    transitions,
    new Map(),
    "ready",
  );
}
const region = (startSeconds: number, endSeconds: number) => ({ startSeconds, endSeconds });

describe("which stretches can be looped", () => {
  const files = planOf([song("a"), song("b")]);
  const mixed = planOf([song("a"), streamed("s"), song("b")]);

  it("takes a beat and refuses less", () => {
    expect(loopRefusal(files, region(10, 10.5))).toBeNull();
    expect(loopRefusal(files, region(10, 10.4))).toMatch(/at least a beat long/);
    expect(loopRefusal(files, region(10, 10))).toMatch(/at least a beat long/);
  });

  it("goes by the tempo of the song it starts in", () => {
    const slow = planOf([song("a", { bpm: 60 }), song("b")]);
    expect(loopRefusal(slow, region(10, 10.6))).toMatch(/at least a beat long/);
    expect(loopRefusal(slow, region(110, 110.6))).toBeNull();
  });

  it("wants ten seconds where Spotify plays any of it", () => {
    expect(loopRefusal(mixed, region(120, 129))).toMatch(/at least 10 seconds long/);
    expect(loopRefusal(mixed, region(96, 101))).toMatch(/at least 10 seconds long/);
    expect(loopRefusal(mixed, region(120, 130))).toBeNull();
    // Up to where the song on Spotify comes in, and from where it is over.
    expect(loopRefusal(mixed, region(96, 100))).toBeNull();
    expect(loopRefusal(mixed, region(200, 204))).toBeNull();
    expect(hasSpotify(mixed, region(96, 100))).toBe(false);
    expect(hasSpotify(mixed, region(96, 101))).toBe(true);
  });

  /** This many songs on Spotify, all of them this long but for the last. */
  const inARow = (count: number, durationSeconds: number) =>
    planOf(
      Array.from({ length: count }, (_, at) =>
        streamed(`s${at}`, { durationSeconds: at === count - 1 ? 300 : durationSeconds }),
      ),
    );

  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    "wants ten seconds for each of %i songs on Spotify",
    (count) => {
      const plan = inARow(count, 10);
      expect(shortestLoop(plan, region(0, 10 * count))).toBe(10 * count);
      expect(loopRefusal(plan, region(0, 10 * count))).toBeNull();
      expect(loopRefusal(plan, region(0, 10 * count - 1))).toMatch(
        new RegExp(`at least ${10 * count} seconds long`),
      );
    },
  );

  it("wants more of songs that start close together, so that a minute has six at most", () => {
    // Four in the first three seconds. In a loop of 40 seconds a minute has eight.
    const four = inARow(4, 1);
    const shortest = shortestLoop(four, region(0, 40));
    expect(shortest).toBe(58);
    expect(loopRefusal(four, region(0, 57))).toMatch(/4 Spotify songs .* at least 58 seconds long/);
    expect(loopRefusal(four, region(0, 58))).toBeNull();
    // Two or three can be as close as they like.
    expect(shortestLoop(inARow(2, 1), region(0, 20))).toBe(20);
    expect(shortestLoop(inARow(3, 1), region(0, 30))).toBe(30);
  });

  it("does not go round more than six songs that start within a minute, however long it is", () => {
    const seven = inARow(7, 9);
    expect(loopRefusal(seven, region(0, 300))).toBe(
      "More than 6 of the 7 Spotify songs in this loop start within one minute, and Spotify is " +
        "not told to play more often than that. Loop fewer of them.",
    );
    expect(loopRefusal(seven, region(9, 300))).toBeNull();
  });

  it("goes no further than the set", () => {
    expect(cutToSet(files, region(-4, 260))).toEqual(region(0, 200));
  });

  it("knows when nothing of it would be heard", () => {
    const plan = planOf([song("a"), silent("gone"), song("b")]);
    expect(isLoopHeard(plan, region(120, 140))).toBe(false);
    expect(isLoopHeard(plan, region(90, 140))).toBe(true);
  });

  it("holds its start and not its end", () => {
    expect([9.9, 10, 19.9, 20].map((at) => isInLoop(region(10, 20), at))).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });
});

describe("the plan with a loop on", () => {
  it("is over at the loop's end and goes back to its start", () => {
    const plan = loopedPlan(planOf([song("a"), song("b")]), region(90, 110));
    expect(plan).toMatchObject({ totalSeconds: 110, repeatFromSeconds: 90, isRegion: true });
    expect(plan.entries.map((entry) => entry.soundUntilSeconds)).toEqual([100, 110]);
  });

  it("knows what the loop starts over with", () => {
    const set = planOf([song("a"), silent("gone"), streamed("s")]);
    expect(firstInLoop(loopedPlan(set, region(90, 220)))?.trackId).toBe("a");
    expect(firstInLoop(loopedPlan(set, region(150, 220)))?.trackId).toBe("s");
    // A mix that is heard on its own, again and again.
    const window = { startSeconds: 90, endSeconds: 220 };
    const mix = { ...clipPlan(set, window), repeatFromSeconds: 90 };
    expect(firstInLoop(mix)?.trackId).toBe("a");
    expect(firstInLoop(set)).toBeNull();
  });
});

describe("when Spotify will be told to play by itself", () => {
  const plan = planOf([
    song("a", { durationSeconds: 20 }),
    streamed("s", { durationSeconds: 15 }),
    streamed("t", { durationSeconds: 45 }),
    silent("m"),
    streamed("u"),
  ]);

  it("is at the start of each song of the next minute that is still to come", () => {
    expect(playsAhead(plan, 0)).toEqual([20, 35]);
    // What has no audio is passed over.
    expect(playsAhead(plan, 25)).toEqual([10, 55]);
    expect(playsAhead(plan, 40)).toEqual([40]);
  });

  it("is at every pass of a loop", () => {
    const looped = loopedPlan(plan, region(25, 45));
    expect(playsAhead(looped, 30)).toEqual([5, 15, 25, 35, 45, 55]);
    expect(playsAhead(loopedPlan(plan, region(0, 10)), 5)).toEqual([]);
  });
});

describe("a loop when the set changes", () => {
  const [a, b, c] = [song("a"), song("b"), song("c")];
  const before = planOf([a, b, c]);

  it("goes with its song when one before it is taken out, and comes back with it", () => {
    const after = planOf([b, c]);
    expect(carriedLoop(before, after, region(120, 136))).toEqual(region(20, 36));
    expect(carriedLoop(after, before, region(20, 36))).toEqual(region(120, 136));
  });

  it("stays on the music when its song comes in later", () => {
    const after = planOf([a, b, c], ["a", ["b", "b", { inSeconds: 10 }], "c"]);
    expect(carriedLoop(before, after, region(120, 136))).toEqual(region(110, 126));
  });

  it("starts where its song now does when its first bars were trimmed off", () => {
    const after = planOf([a, b, c], ["a", ["b", "b", { inSeconds: 30 }], "c"]);
    expect(carriedLoop(before, after, region(120, 136))).toEqual(region(100, 106));
  });

  it("is still round the same music when its song is split inside it", () => {
    const after = planOf(
      [a, b, c],
      ["a", ["b", "b", { outSeconds: 28 }], ["b", "b2", { inSeconds: 28 }], "c"],
    );
    expect(carriedLoop(before, after, region(120, 136))).toEqual(region(120, 136));
    expect(carriedPlace(before, after, 134)).toBe(134);
  });

  it("is still round the same music when two parts of a song are joined", () => {
    const parts = planOf(
      [a, b, c],
      ["a", ["b", "b", { outSeconds: 28 }], ["b", "b2", { inSeconds: 28 }], "c"],
    );
    const joined = planOf([a, b, c]);
    // In the second part, over where the two meet, up to there and from there, and in the first.
    for (const [start, end] of [
      [140, 156],
      [120, 136],
      [112, 128],
      [128, 144],
      [104, 120],
    ] as const) {
      expect(carriedLoop(parts, joined, region(start, end))).toEqual(region(start, end));
    }
    expect(carriedPlace(parts, joined, 150)).toBe(150);
  });

  it.each<[string, Place[]]>([
    ["alone", []],
    ["after a copy of the song", [["b", "whole"]]],
    ["after a copy that ends where it was split", [["b", "first", { outSeconds: 28 }]]],
    ["after one that starts there", [["b", "last", { inSeconds: 28 }]]],
  ])("stays where it is, wherever it is, when a split song is joined: %s", (_, first) => {
    const split: Place[] = [
      ["b", "b", { outSeconds: 28 }],
      ["b", "b2", { inSeconds: 28 }],
    ];
    const parts = planOf([a, b, c], [...first, "a", ...split, "c", ["b", "again"]]);
    const joined = planOf([a, b, c], [...first, "a", "b", "c", ["b", "again"]]);
    expect(joined.totalSeconds).toBe(parts.totalSeconds);
    const moved: string[] = [];
    for (let start = 0; start < parts.totalSeconds; start += 4) {
      for (const length of [4, 12, 28, 60, 150]) {
        const end = Math.min(start + length, parts.totalSeconds);
        // Joined, and split again.
        for (const [before, after] of [
          [parts, joined],
          [joined, parts],
        ] as const) {
          const is = carriedLoop(before, after, region(start, end));
          if (is?.startSeconds === start && is.endSeconds === end) continue;
          moved.push(`${start} to ${end}: ${is?.startSeconds} to ${is?.endSeconds}`);
        }
      }
    }
    expect(moved).toEqual([]);
  });

  it("does not take a copy of its song for the part it was joined to", () => {
    const parts = planOf(
      [a, b],
      [["b", "whole"], "a", ["b", "b", { outSeconds: 28 }], ["b", "b2", { inSeconds: 28 }]],
    );
    const joined = planOf([a, b], [["b", "whole"], "a", ["b", "b"]]);
    expect(carriedPlace(parts, joined, 250)).toBe(250);
    // The very end, which the first copy has too.
    expect(carriedPlace(parts, joined, parts.totalSeconds)).toBe(joined.totalSeconds);
    // Taken out and not joined, its music is not in the first copy either.
    const without = planOf([a, b], [["b", "whole"], "a", ["b", "b", { outSeconds: 28 }]]);
    expect(carriedPlace(parts, without, 250)).toBe(without.totalSeconds);
  });

  it("is round what is left when a song in it is taken out", () => {
    const after = planOf([a, c]);
    // Its end was in the song that has gone, which is where the next one starts.
    expect(carriedLoop(before, after, region(90, 110))).toEqual(region(90, 100));
  });

  it("ends with its song, whatever comes after that now", () => {
    const n = song("n");
    // The last bars of a song, up to where it goes out.
    for (const after of [planOf([a, b, n, c]), planOf([a, b, n]), planOf([a, b])]) {
      expect(carriedLoop(before, after, region(184, 200))).toEqual(region(184, 200));
      expect(restoredLoop(before, after, region(184, 200))).toEqual(region(184, 200));
    }
    // And all of it.
    expect(carriedLoop(before, planOf([n, a, b, n, c].slice(0, 4)), region(100, 200))).toEqual(
      region(200, 300),
    );
  });

  it("ends with its song in the middle of a mix too", () => {
    const n = song("n");
    const mixes = [
      { id: "b>c", sourceTrackId: "b", targetTrackId: "c", technique: "blend", bars: 8 },
    ] as unknown as WorkspaceTransition[];
    // The next one has come in at 184, and both are heard until 200.
    const mixed = planOf([a, b, c], undefined, mixes);
    expect(carriedLoop(mixed, planOf([a, b, n, c]), region(180, 196))).toEqual(region(180, 196));
  });

  it("is gone with its song, and not round the next one", () => {
    const after = planOf([a, c]);
    expect(carriedLoop(before, after, region(120, 136))).toBeNull();
    // Its last bars, up to where the next song comes in.
    expect(carriedLoop(before, after, region(184, 200))).toBeNull();
    expect(carriedLoop(before, after, region(100, 200))).toBeNull();
    // What was trimmed off is as gone as what was taken out.
    const trimmed = planOf([a, b, c], ["a", ["b", "b", { inSeconds: 60 }], "c"]);
    expect(carriedLoop(before, trimmed, region(120, 136))).toBeNull();
  });

  describe("over a change of songs", () => {
    const [d, n] = [song("d"), song("n")];
    const four = planOf([a, b, c, d]);
    /** The last ten seconds of C, and twelve of D. */
    const change = region(290, 312);

    it.each<[string, WorkspaceTrack[], ReturnType<typeof region>]>([
      ["the first is moved to the front", [c, a, b, d], region(90, 100)],
      ["the second is moved to the front", [d, a, b, c], region(390, 400)],
      ["the two change places", [a, b, d, c], region(390, 400)],
      ["another is put between them", [a, b, c, n, d], region(290, 300)],
      ["another is moved between them", [a, c, b, d], region(190, 200)],
    ])("is round the song it starts in when %s", (_what, songs, is) => {
      const after = planOf(songs);
      expect(carriedLoop(four, after, change)).toEqual(is);
      // No longer than it was, and not on other music when it is.
      expect(restoredLoop(four, after, change)).toBeNull();
    });

    it("goes along with both when they stay together", () => {
      expect(carriedLoop(four, planOf([a, c, d, b]), change)).toEqual(region(190, 212));
      expect(carriedLoop(four, planOf([n, a, b, c, d]), change)).toEqual(region(390, 412));
    });

    it("does not go round a song that has taken the place of one as long", () => {
      const three = region(190, 310);
      expect(restoredLoop(four, planOf([a, b, d, c]), three)).toBeNull();
      expect(restoredLoop(four, planOf([a, b, n, d]), three)).toBeNull();
      expect(carriedLoop(four, planOf([a, b, n, d]), three)).toEqual(region(190, 200));
    });
  });

  it("is round what is left of the other song when one of a mix is taken out", () => {
    const d = song("d");
    const mixes = [
      { id: "b>c", sourceTrackId: "b", targetTrackId: "c", technique: "blend", bars: 8 },
    ] as unknown as WorkspaceTransition[];
    // C comes in at 184, and B goes out at 200.
    const mixed = planOf([a, b, c, d], undefined, mixes);
    const without = { b: planOf([a, c, d], undefined, mixes), c: planOf([a, b, d], undefined, mixes) };
    // Its end is where B goes out, in the middle of the mix, and behind it.
    expect(carriedLoop(mixed, without.b, region(180, 200))).toEqual(region(100, 116));
    expect(carriedLoop(mixed, without.b, region(180, 196))).toEqual(region(100, 112));
    expect(carriedLoop(mixed, without.b, region(180, 202))).toEqual(region(100, 118));
    expect(carriedLoop(mixed, without.b, region(184, 200))).toEqual(region(100, 116));
    expect(carriedLoop(mixed, without.c, region(180, 200))).toEqual(region(180, 200));
    expect(carriedLoop(mixed, without.c, region(184, 200))).toEqual(region(184, 200));
    // The same when the looped bars of the one that goes out are trimmed off.
    const trimmed = planOf([a, b, c, d], ["a", ["b", "b", { outSeconds: 75 }], "c", "d"], mixes);
    expect(carriedLoop(mixed, trimmed, region(180, 200))).toEqual(region(159, 175));
  });

  it("is gone with the end of the set", () => {
    expect(carriedLoop(before, planOf([a, b]), region(250, 266))).toBeNull();
  });

  it("is round the song that is heard where a mix is a cut", () => {
    const mix = [
      { id: "a>s", sourceTrackId: "a", targetTrackId: "s", technique: "blend", bars: 8 },
    ] as unknown as WorkspaceTransition[];
    const s = streamed("s");
    const cut = planOf([a, s], undefined, mix);
    const [first, second] = cut.entries;
    // Both have started and only the first is heard: up to the cut.
    expect(second!.startSeconds).toBeLessThan(first!.soundUntilSeconds);
    const at = first!.soundUntilSeconds - 1;
    // The second is trimmed, which moves nothing of the first.
    const after = planOf([a, s], ["a", ["s", "s", { inSeconds: 30 }]], mix);
    expect(carriedPlace(cut, after, at)).toBeCloseTo(at, 6);
  });

  it("does not move to another copy of its song", () => {
    const twice = planOf([a, b], ["a", ["b", "b1"], ["b", "b2"]]);
    const after = planOf([a, b], ["a", ["b", "b2"]]);
    // The second copy is where the first was, and is not the first.
    expect(carriedPlace(twice, after, 120)).toBe(100);
  });
});
