import { describe, expect, it } from "vitest";

import { buildPlan, goOf } from "./playback/plan.js";
import { setClock } from "./set-clock.js";
import {
  effectsUncovered,
  isFollowedByItself,
  joinAt,
  joinSentence,
  joinWithNext,
  joinedItem,
  joinedSet,
  type Join,
  type JoinSet,
} from "./timeline-join.js";
import { cutAt, splitSongs } from "./timeline-split.js";
import {
  ACTIVE_SET,
  TRACKS,
  TRANSITIONS,
  type WorkspaceSetItem,
  type WorkspaceTrack,
} from "./workspace-data.js";

const song = (title: string, over: Partial<WorkspaceTrack> = {}): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id: title,
  title,
  bpm: 120,
  durationSeconds: 200,
  isDemo: false,
  source: "local",
  ...over,
});
const item = (
  id: string,
  trackId: string,
  inSeconds: number | null = null,
  outSeconds: number | null = null,
  notes: string | null = null,
): WorkspaceSetItem => ({ id, trackId, notes, inSeconds, outSeconds });
const mix = (from: string, to: string, bars: number) => ({
  ...TRANSITIONS[0]!,
  id: `${from}-${to}`,
  sourceTrackId: from,
  targetTrackId: to,
  bars,
});

const TITLES = ["Opus", "Strobe", "Animals"];
const setOf = (
  items: readonly WorkspaceSetItem[],
  { tracks = TITLES.map((title) => song(title)), transitions = [] as JoinSet["transitions"] } = {},
): JoinSet => ({ set: { ...ACTIVE_SET, items }, tracks, transitions });

/** What the DJ is told, or which two are joined. */
const told = (join: Join) =>
  "reason" in join ? join.reason : `${join.first.item.id} and ${join.second.item.id}`;

/** Opus split at 1:20 of itself, and then Strobe. */
const SPLIT = [item("a", "Opus", null, 80), item("b", "Opus", 80), item("s", "Strobe")];

describe("the next part, asked for on a clip", () => {
  it("is the one that comes in where this one goes out", () => {
    expect(told(joinWithNext(setOf(SPLIT), "a"))).toBe("a and b");
  });

  it("counts two times less than a rounding apart as one", () => {
    const items = [item("a", "Opus", null, 80.001), item("b", "Opus", 80)];
    expect(told(joinWithNext(setOf(items), "a"))).toBe("a and b");
  });

  it("says what to trim, and to where, when the parts do not meet", () => {
    const at = (inSeconds: number, outSeconds: number) =>
      told(
        joinWithNext(
          setOf([item("a", "Opus", null, outSeconds), item("b", "Opus", inSeconds)]),
          "a",
        ),
      );
    expect(at(130, 112)).toBe(
      "The second part comes in at 2:10, not where the first goes out. Trim it to 1:52 first.",
    );
    // It comes in before that as well, where some of the song is heard twice.
    expect(at(60, 112)).toBe(
      "The second part comes in at 1:00, not where the first goes out. Trim it to 1:52 first.",
    );
    // Cut on a beat at 122 BPM: tenths typed would leave the parts apart for good.
    expect(at(130, 112.131)).toMatch(/Trim it to 1:52\.131 first\.$/);
    expect(at(112.1, 112.131)).toBe(
      "The second part comes in at 1:52.1, not where the first goes out. Trim it to 1:52.131 first.",
    );
  });

  it("says so when the second part is over before the first is", () => {
    const items = [item("a", "Opus", null, 112), item("b", "Opus", 30, 60)];
    expect(told(joinWithNext(setOf(items), "a"))).toBe(
      "The second part is over at 1:00, before the first goes out at 1:52, so it cannot go on from there.",
    );
  });

  it("does not make one of a song that is in the set twice running", () => {
    const whole = [item("a", "Opus"), item("b", "Opus")];
    const reason =
      "The first part plays Opus to its end, so there is nothing of it to go on with.";
    expect(told(joinWithNext(setOf(whole), "a"))).toBe(reason);
    const tracks = [song("Opus", { durationSeconds: null })];
    expect(told(joinWithNext(setOf(whole, { tracks }), "a"))).toBe(reason);
  });

  it("names what is between two parts that would go on", () => {
    const apart = [item("a", "Opus", null, 80), item("s", "Strobe"), item("b", "Opus", 80)];
    expect(told(joinWithNext(setOf(apart), "a"))).toBe(
      "Strobe is between the two parts of Opus. Move or remove it first.",
    );
    const further = apart.toSpliced(2, 0, item("n", "Animals"));
    expect(told(joinWithNext(setOf(further), "a"))).toBe(
      "2 songs are between the two parts of Opus. Move or remove them first.",
    );
    // One the page does not have the song of is in the set all the same.
    const unknown = apart.with(1, item("x", "gone"));
    expect(told(joinWithNext(setOf(unknown), "a"))).toBe(
      "Another song is between the two parts of Opus. Move or remove it first.",
    );
  });

  it("does not take the same song later in the set for a part of this one", () => {
    const twice = [item("a", "Opus"), item("s", "Strobe"), item("b", "Opus")];
    const reason = "Opus has no other part after it to join it with.";
    expect(told(joinWithNext(setOf(twice), "a"))).toBe(reason);
    expect(told(joinWithNext(setOf(SPLIT), "b"))).toBe(reason);
    expect(told(joinWithNext(setOf(SPLIT), "zzz"))).toBe("That song is no longer in the set.");
  });

  it("is offered on a clip whose next song is the same one, and on no other", () => {
    const { set } = setOf(SPLIT);
    expect(set.items.map(({ id }) => isFollowedByItself(set, id))).toEqual([true, false, false]);
    expect(isFollowedByItself(set, "zzz")).toBe(false);
  });
});

describe("the parts at the cursor", () => {
  const at = (items: readonly WorkspaceSetItem[], seconds: number, selected?: string) =>
    told(joinAt(setOf(items), seconds, selected));

  it("are the same two from either of them, from where the first comes in, and where they meet", () => {
    for (const seconds of [0, 10, 79, 80, 81, 190]) expect(at(SPLIT, seconds)).toBe("a and b");
  });

  it("are the one it is in and the next, of three", () => {
    const three = [item("a", "Opus", null, 60), item("b", "Opus", 60, 120), item("c", "Opus", 120)];
    expect(at(three, 30)).toBe("a and b");
    expect(at(three, 90)).toBe("b and c");
    expect(at(three, 150)).toBe("b and c");
    // Where two meet it is those two.
    expect(at(three, 60)).toBe("a and b");
    expect(at(three, 120)).toBe("b and c");
  });

  it("are the ones that can be joined, where two meet that do not follow on", () => {
    const skips = [item("a", "Opus", null, 60), item("b", "Opus", 90, 120), item("c", "Opus", 120)];
    expect(at(skips, 60)).toBe("b and c");
    // When none can be, it is about the two that meet.
    const none = [item("a", "Opus", null, 60), item("b", "Opus", 90, 120), item("c", "Opus", 150)];
    expect(at(none, 60)).toMatch(/^The second part comes in at 1:30, /);
    expect(at(none, 90)).toMatch(/^The second part comes in at 2:30, /);
  });

  it("are the one before where the next does not go on", () => {
    const three = [item("a", "Opus", null, 60), item("b", "Opus", 60, 120), item("c", "Opus", 150)];
    expect(at(three, 90)).toBe("a and b");
    // Asked for by name it is the next, and why not.
    expect(told(joinWithNext(setOf(three), "b"))).toMatch(/^The second part comes in at 2:30/);
  });

  it("says why not where there are none", () => {
    expect(at([], 0)).toBe("There is no song to join.");
    expect(at(SPLIT.slice(0, 2), 200)).toMatch(/^The cursor is at the end of the set\./);
    for (const seconds of [200, 250]) {
      expect(at(SPLIT, seconds)).toBe("Strobe has no other part next to it to join it with.");
    }
    const apart = [item("a", "Opus", null, 80), item("s", "Strobe"), item("b", "Opus", 80)];
    for (const seconds of [40, 300]) {
      expect(at(apart, seconds)).toBe(
        "Strobe is between the two parts of Opus. Move or remove it first.",
      );
    }
  });

  it("are of the song that is in parts in a mix, or of the one that is selected", () => {
    const transitions = [mix("Opus", "Strobe", 8)];
    const both = [
      item("a", "Opus", null, 80),
      item("b", "Opus", 80),
      item("s", "Strobe", null, 90),
      item("t", "Strobe", 90),
    ];
    // Sixteen seconds of mix, from 3:04 to 3:20.
    const inMix = (items: readonly WorkspaceSetItem[], selected?: string) =>
      told(joinAt(setOf(items, { transitions }), 190, selected));
    expect(inMix(SPLIT)).toBe("a and b");
    expect(inMix(SPLIT, "s")).toBe("Strobe has no other part next to it to join it with.");
    expect(inMix(both)).toBe(
      "The cursor is in Opus and Strobe, where they are mixed. Select the one to join, or move the cursor out of the mix.",
    );
    expect(inMix(both, "b")).toBe("a and b");
    expect(inMix(both, "s")).toBe("s and t");
  });
});

describe("the clip they become", () => {
  it("is the first, in where it came in and out where the second went out", () => {
    expect(joinedItem(item("a", "Opus", 5, 80), item("b", "Opus", 80, 150))).toEqual(
      item("a", "Opus", 5, 150),
    );
    // A song that was whole before it was split is whole again.
    expect(joinedItem(item("a", "Opus", null, 80), item("b", "Opus", 80))).toEqual(item("a", "Opus"));
  });

  it("has the notes of both, on lines of their own", () => {
    const notes = (one: string | null, two: string | null) =>
      joinedItem(item("a", "Opus", null, 80, one), item("b", "Opus", 80, null, two)).notes;
    expect(notes("Let it build", null)).toBe("Let it build");
    expect(notes(null, "Cut the bass")).toBe("Cut the bass");
    expect(notes("Let it build", "Cut the bass")).toBe("Let it build\nCut the bass");
    expect(notes(null, null)).toBeNull();
  });

  it("is not made where notes would be lost", () => {
    const long = (length: number) =>
      told(
        joinWithNext(
          setOf([
            item("a", "Opus", null, 80, "x".repeat(1000)),
            item("b", "Opus", 80, null, "x".repeat(length)),
          ]),
          "a",
        ),
      );
    expect(long(999)).toBe("a and b");
    expect(long(1000)).toBe("The notes on the two parts of Opus are too long to keep on one clip.");
  });

  it("is played in the same go as the parts were, so nothing is started again", () => {
    const goes = (inSet: JoinSet) => {
      const plan = buildPlan(inSet.set, inSet.tracks, inSet.transitions);
      return new Set(plan.entries.map((entry) => goOf(plan, entry)));
    };
    // Opus was in the set before, which is what a go is counted by.
    const parts = setOf([item("o", "Opus", null, 40), item("s", "Strobe"), ...SPLIT.slice(0, 2)]);
    const [, , first, second] = parts.set.items;
    const joined = { ...parts, set: joinedSet(parts.set, first!, second!) };
    expect(joined.set.items.map(({ id }) => id)).toEqual(["o", "s", "a"]);
    expect(goes(joined)).toEqual(goes(parts));
  });
});

describe("the set's clock", () => {
  it("is left as it was by joining what was split, wherever that was", () => {
    // One of them of unknown length, drawn at the 2:30 between the other two.
    const tracks = [
      song("Opus"),
      song("Strobe", { durationSeconds: null }),
      song("Animals", { durationSeconds: 100 }),
    ];
    const transitions = [mix("Opus", "Strobe", 8), mix("Strobe", "Animals", 20)];
    let joins = 0;
    for (const inSeconds of [null, 20]) {
      const whole = setOf([item("o", "Opus"), item("it", "Strobe", inSeconds), item("n", "Animals")], {
        tracks,
        transitions,
      });
      const songs = splitSongs(whole.set, tracks, transitions, () => null);
      for (let seconds = 1; seconds < 400; seconds += 0.75) {
        const cut = cutAt(songs, seconds);
        if ("reason" in cut) continue;
        const { itemId } = cut.song;
        const items = whole.set.items.flatMap((held) =>
          held.id === itemId
            ? [
                { ...held, outSeconds: cut.atSeconds },
                { ...held, id: "rest", inSeconds: cut.atSeconds },
              ]
            : [held],
        );
        const parts = setOf(items, { tracks, transitions });
        const join = joinAt(parts, seconds);
        expect(join, `cut at ${seconds}`).toMatchObject({
          first: { item: { id: itemId } },
          second: { item: { id: "rest" } },
          longerMixes: [],
        });
        if ("reason" in join) return;
        const joined = joinedSet(parts.set, join.first.item, join.second.item);
        expect(joined.items).toEqual(whole.set.items);
        const [before, after] = [parts.set, joined].map((set) => setClock(set, tracks, transitions));
        expect(after!.totalSeconds).toBe(before!.totalSeconds);
        for (const [position, { id }] of joined.items.entries()) {
          const was = before!.slots[parts.set.items.findIndex((held) => held.id === id)]!;
          expect(after!.slots[position]!.startSeconds).toBeCloseTo(was.startSeconds, 3);
        }
        joins += 1;
      }
    }
    expect(joins).toBeGreaterThan(300);
  });

  it("is not moved by joining a song of unknown length that was guessed longer in two", () => {
    // Strobe is taken to be 2:30 long. Cut past the middle of that, which no
    // split does but a trim of both parts can, its end is guessed anew.
    const tracks = [song("Strobe", { durationSeconds: null }), song("Animals", { durationSeconds: 150 })];
    const parts = (at: number, outSeconds: number | null = null) =>
      setOf([item("a", "Strobe", null, at), item("b", "Strobe", at, outSeconds), item("n", "Animals")], {
        tracks,
      });
    expect(told(joinWithNext(parts(75), "a"))).toBe("a and b");
    expect(told(joinWithNext(parts(100), "a"))).toBe(
      "The library has no length for Strobe, so one clip would be drawn shorter than the two parts are, and every song after it would move. Set where the second part goes out first.",
    );
    // With that set there is nothing to guess.
    const known = parts(100, 170);
    const join = joinWithNext(known, "a");
    expect(told(join)).toBe("a and b");
    if ("reason" in join) return;
    const joined = joinedSet(known.set, join.first.item, join.second.item);
    expect(setClock(joined, tracks, []).totalSeconds).toBe(setClock(known.set, tracks, []).totalSeconds);
    expect(setClock(known.set, tracks, []).totalSeconds).toBe(320);
  });

  it("says which mixes get longer, where a part was too short for them", () => {
    const transitions = [mix("Strobe", "Opus", 16), mix("Opus", "Animals", 16)];
    const join = (one: number, two: number) =>
      joinWithNext(
        setOf(
          [item("s", "Strobe"), item("a", "Opus", one, 100), item("b", "Opus", 100, two), item("n", "Animals")],
          { transitions },
        ),
        "a",
      );
    expect(join(0, 200)).toMatchObject({ longerMixes: [] });
    expect(join(80, 200)).toMatchObject({ longerMixes: ["Strobe"] });
    expect(join(0, 120)).toMatchObject({ longerMixes: ["Animals"] });
    expect(join(80, 120)).toMatchObject({ longerMixes: ["Strobe", "Animals"] });
  });
});

describe("what is said", () => {
  const join = joinWithNext(setOf([item("s", "Strobe"), ...SPLIT.slice(0, 2)]), "a");
  if ("reason" in join) throw new Error(join.reason);

  it("counts the effects that are heard past the join, and no others", () => {
    const effect = (setItemId: string, startSeconds: number, durationSeconds: number) => ({
      setItemId,
      startSeconds,
      durationSeconds,
    });
    const uncovered = (...effects: ReturnType<typeof effect>[]) => effectsUncovered(effects, join);
    expect(uncovered(effect("a", 70, 10), effect("b", 80, 10), effect("s", 70, 20))).toBe(0);
    // Over the end of its own part, past it, and over the start of the second.
    expect(uncovered(effect("a", 70, 20))).toBe(1);
    expect(uncovered(effect("a", 90, 10), effect("b", 75, 10))).toBe(2);
    // Past the end of the song there is nothing to hear it on.
    expect(uncovered(effect("a", 210, 10))).toBe(0);
  });

  it("is where the parts were joined, and what else came of it", () => {
    expect(joinSentence(join, 1, 0)).toBe(
      "Opus is one clip again, joined at 1:20. It is at position 2 of the set.",
    );
    expect(joinSentence({ ...join, longerMixes: ["Strobe"] }, 1, 1)).toBe(
      "Opus is one clip again, joined at 1:20. It is at position 2 of the set. There is more of it to mix, so its mix with Strobe is longer now. 1 effect goes on past the join, and is heard there now.",
    );
    expect(joinSentence({ ...join, longerMixes: ["Strobe", "Animals"] }, 1, 2)).toMatch(
      /its mixes with Strobe and Animals are longer now\. 2 effects go on past the join, and are heard there now\.$/,
    );
  });
});
