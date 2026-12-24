import { describe, expect, it } from "vitest";

import type { SetEffect } from "./set-effects-api.js";
import type { EffectSong, PlacedEffect } from "./set-effects-layout.js";
import {
  boxBetween,
  copiesOf,
  duplicated,
  effectsTouching,
  groupDraggedBy,
  groupRoom,
  laidSentence,
  membersOf,
  movedToSong,
  nudgedBy,
  pasted,
  songsAt,
  stillHeld,
} from "./timeline-group.js";
import type { Snap } from "./song-grid.js";
import { editorLanes, stackLanes } from "./timeline-lanes.js";

/** Two songs at 120 BPM, where a beat is half a second. The second is mixed in for 10 seconds. */
const song = (over: Partial<EffectSong> & Pick<EffectSong, "itemId">): EffectSong => ({
  trackId: over.itemId,
  title: over.itemId,
  deck: "a",
  startSeconds: 0,
  inSeconds: 0,
  playedSeconds: 100,
  durationSeconds: 100,
  bpm: 120,
  ...over,
});
/** Trimmed at both ends: 20 to 80 of its 100 seconds. */
const OPUS = song({ itemId: "Opus", inSeconds: 20, playedSeconds: 60 });
const STROBE = song({ itemId: "Strobe", deck: "b", startSeconds: 50 });
const SONGS = [OPUS, STROBE];

const effect = (
  id: string,
  setItemId: string,
  startSeconds: number,
  durationSeconds: number,
): SetEffect => ({
  id,
  setId: "set",
  setItemId,
  kind: "echo",
  params: { beats: 0.5, feedback: 0.5, mix: 0.5 },
  startSeconds,
  durationSeconds,
  createdAt: "",
  updatedAt: "",
});

const nothingNear = () => [];

describe("a group", () => {
  it("is in the order of the set, whichever was picked first", () => {
    const members = membersOf(
      [effect("late", "Strobe", 5, 1), effect("gone", "Else", 0, 1), effect("early", "Opus", 60, 1)],
      SONGS,
    );
    // On the set's clock: 55 and 40.
    expect(members.map(({ effect: { id } }) => id)).toEqual(["early", "late"]);
  });
});

describe("what is in hand while the set changes", () => {
  const one = effect("one", "pending", 10, 4);
  const two = effect("two", "Opus", 30, 8);
  const idNow = (itemId: string) => (itemId === "pending" ? "Strobe" : itemId);

  it("goes on being held when its song gets the id of its row", () => {
    const now = [{ ...one, setItemId: "Strobe" }, two];
    expect(stillHeld([one, two], now, idNow)).toEqual(now);
    // Before the effects have heard of it, too.
    expect(stillHeld([one, two], [one, two], idNow)).toEqual([one, two]);
  });

  it("is as the set has it, in the order it was taken hold of", () => {
    const louder = { ...two, params: { beats: 1, feedback: 0.5, mix: 1 } } as SetEffect;
    expect(stillHeld([two, one], [one, louder], (id) => id)).toEqual([louder, one]);
  });

  it("is not what was taken hold of once one has been moved, stretched or taken off", () => {
    for (const change of [{ startSeconds: 12 }, { durationSeconds: 6 }, { setItemId: "Strobe" }]) {
      expect(stillHeld([one, two], [one, { ...two, ...change }], (id) => id)).toBeNull();
    }
    expect(stillHeld([one, two], [one], (id) => id)).toBeNull();
  });
});

describe("how far a group goes", () => {
  const near = effect("near", "Opus", 25, 10);
  const far = effect("far", "Strobe", 85, 12);

  it("is until the first of them comes to where its own song comes in or goes out", () => {
    const room = groupRoom(membersOf([near, far], SONGS));
    expect(room).toMatchObject({ back: -5, on: 3 });
    expect(room.stopsBack?.effect.id).toBe("near");
    expect(room.stopsOn?.effect.id).toBe("far");
  });

  it("is nothing past an end that one of them is over already, and back is still open", () => {
    const over = effect("over", "Opus", 75, 10);
    expect(groupRoom(membersOf([over, far], SONGS))).toMatchObject({ back: -55, on: 0 });
  });

  it("is a beat for a key, and what is left where that is less", () => {
    const members = membersOf([near, far], SONGS);
    expect(nudgedBy(members[0]!, 1, members)).toBe(0.5);
    const close = membersOf([near, effect("close", "Strobe", 87.7, 12)], SONGS);
    expect(nudgedBy(close[0]!, 1, close)).toBe(0.3);
    const stopped = membersOf([near, effect("stopped", "Strobe", 88, 12)], SONGS);
    expect(nudgedBy(stopped[0]!, 1, stopped)).toBe(0);
    expect(nudgedBy(stopped[0]!, -1, stopped)).toBe(-0.5);
  });

  it("goes by the beat of the one in hand, and stops for all of them", () => {
    const members = membersOf([near, far], SONGS);
    const [held] = members;
    // The one in hand starts at 5 on the set's clock.
    const by = (seconds: number, snap: Snap = "beat") =>
      groupDraggedBy(held!, seconds, members, snap, nothingNear).seconds;
    expect(by(6.1)).toBe(1);
    expect(by(6.1, "free")).toBe(1.1);
    expect(by(40)).toBe(3);
    expect(by(-40)).toBe(-5);
  });

  it("takes what is near either end of the one in hand, where all of them can go", () => {
    const members = membersOf([near, far], SONGS);
    const cue = (seconds: number) => () => [{ seconds, text: "at cue 1" }];
    // Its end, at 35, to a cue at 36.7.
    expect(groupDraggedBy(members[0]!, 6.6, members, "beat", cue(36.7))).toEqual({
      seconds: 1.7,
      snap: { seconds: 36.7, text: "at cue 1" },
    });
    // Past what the other has room for it is no place to be, and the beat has it.
    const past = groupDraggedBy(members[0]!, 8.4, members, "beat", cue(38.4));
    expect(past).toEqual({ seconds: 3 });
    // Alt frees it of both.
    expect(groupDraggedBy(members[0]!, 6.6, members, "free", cue(36.7))).toEqual({ seconds: 1.6 });
  });
});

describe("a group moved to another song", () => {
  const first = effect("first", "Opus", 30.2, 4);
  const second = effect("second", "Opus", 41, 6);

  it("is at the same place in it, on the beat and as far apart", () => {
    const spans = movedToSong(membersOf([first, second], SONGS), STROBE);
    expect(spans.map((span) => span.startSeconds)).toEqual([30, 40.8]);
    expect(spans.map((span) => span.durationSeconds)).toEqual([4, 6]);
  });

  it("goes back together where the song is over before the last of them", () => {
    const short = song({ itemId: "Short", durationSeconds: 40, playedSeconds: 40 });
    const spans = movedToSong(membersOf([first, second], [...SONGS, short]), short);
    expect(spans.map((span) => span.startSeconds)).toEqual([23.2, 34]);
  });

  it("is held to the song one by one where it is longer than the song", () => {
    const tiny = song({ itemId: "Tiny", durationSeconds: 10, playedSeconds: 10 });
    const spans = movedToSong(membersOf([first, second], [...SONGS, tiny]), tiny);
    for (const span of spans) {
      expect(span.startSeconds).toBeGreaterThanOrEqual(0);
      expect(span.startSeconds + span.durationSeconds).toBeLessThanOrEqual(10);
    }
  });
});

describe("copying", () => {
  it("keeps the spacing of the set, over two songs", () => {
    const copies = copiesOf(
      membersOf([effect("b", "Strobe", 2, 4), effect("a", "Opus", 60, 8)], SONGS),
    );
    // 40 and 52 on the set's clock.
    expect(copies.map(({ offsetSeconds }) => offsetSeconds)).toEqual([0, 12]);
    expect(copies.map(({ durationSeconds }) => durationSeconds)).toEqual([8, 4]);
  });

  const copies = copiesOf(
    membersOf([effect("a", "Opus", 30, 8), effect("b", "Opus", 40, 8), effect("c", "Opus", 60, 8)], SONGS),
  );

  it("puts the first at the moment given and the rest after it", () => {
    const { laid, shortened, leftOut } = pasted(copies, STROBE, 10);
    expect(laid.map(({ span }) => span.startSeconds)).toEqual([10, 20, 40]);
    expect({ shortened, leftOut }).toEqual({ shortened: 0, leftOut: 0 });
  });

  it("cuts short what runs past where the song goes out, and leaves out what starts after", () => {
    // Opus goes out at 80.
    const { laid, shortened, leftOut } = pasted(copies, OPUS, 65);
    expect(laid.map(({ span }) => span)).toEqual([
      { startSeconds: 65, durationSeconds: 8 },
      { startSeconds: 75, durationSeconds: 5 },
    ]);
    expect({ shortened, leftOut }).toEqual({ shortened: 1, leftOut: 1 });
  });

  it("leaves out one that would have next to nothing left of it", () => {
    expect(pasted(copies, OPUS, 79.97)).toMatchObject({ laid: [], leftOut: 3 });
  });

  it("duplicates a group to straight after it, on each song by itself", () => {
    const { laid } = duplicated(
      membersOf(
        [effect("a", "Opus", 30, 4), effect("b", "Opus", 36, 4), effect("c", "Strobe", 5, 2)],
        SONGS,
      ),
    );
    expect(laid.map(({ of, span }) => [of.id, span.startSeconds])).toEqual([
      ["a", 40],
      ["b", 46],
      ["c", 7],
    ]);
  });

  it("loses nothing to a time that was rounded to the millisecond", () => {
    const beat = 60 / 128;
    const ms = (seconds: number) => Math.round(seconds * 1000) / 1000;
    for (let at = 8; at < 40; at += 1) {
      // In on one beat and out on another, sixteen later: each rounded its own way.
      const inSeconds = ms(at * beat);
      const outSeconds = ms((at + 16) * beat);
      const trimmed = song({
        itemId: "Trimmed",
        bpm: 128,
        inSeconds,
        playedSeconds: outSeconds - inSeconds,
      });
      // The first eight beats of it, once copied over the whole and once after themselves.
      const first = effect("first", "Trimmed", inSeconds, ms((at + 8) * beat) - inSeconds);
      const members = membersOf([first], [trimmed]);
      const onto = pasted(copiesOf(members), trimmed, inSeconds);
      expect(onto).toMatchObject({ shortened: 0, leftOut: 0 });
      expect(onto.laid[0]!.span.startSeconds).toBe(inSeconds);
      const after = duplicated(members);
      expect(after).toMatchObject({ shortened: 0, leftOut: 0 });
      expect(after.laid[0]!.span.startSeconds).toBeCloseTo((at + 8) * beat, 2);
    }
  });

  it("says how many went in, how many were cut short and how many did not", () => {
    expect(laidSentence("pasted", pasted(copies, STROBE, 10), " on Strobe at 0:10")).toBe(
      "3 effects pasted on Strobe at 0:10.",
    );
    expect(laidSentence("pasted", pasted(copies, OPUS, 65), " on Opus at 1:05")).toBe(
      "2 of 3 effects pasted on Opus at 1:05. 1 cut short, where the song goes out. 1 left out: the song has gone out by then.",
    );
  });
});

describe("the songs at a moment", () => {
  it("are both of them in a mix, and the one coming in at a join", () => {
    const names = (seconds: number) => songsAt(SONGS, seconds).map(({ title }) => title);
    expect(names(10)).toEqual(["Opus"]);
    expect(names(55)).toEqual(["Opus", "Strobe"]);
    // A hair before the end of one, as a time that has been to the clock and back is.
    expect(names(59.9995)).toEqual(["Strobe"]);
    expect(names(200)).toEqual([]);
  });
});

describe("a box over the lanes", () => {
  const stack = stackLanes(editorLanes({ a: 2, b: 1 }));
  const placed = (id: string, deck: "a" | "b", row: number, x: number, width: number) =>
    ({
      effect: effect(id, "Opus", 0, 1),
      clip: { deck },
      row,
      box: { x, width },
      span: { x, width },
    }) as unknown as PlacedEffect;
  const all = [
    placed("later", "a", 0, 200, 50),
    placed("under", "a", 1, 60, 50),
    placed("first", "a", 0, 50, 40),
    placed("other deck", "b", 0, 60, 50),
  ];
  const laneTop = (id: string) => stack.lanes.find((lane) => lane.id === id)!.top;

  it("is the same from whichever corner it is drawn", () => {
    const box = { x: 10, y: 20, width: 30, height: 40 };
    expect(boxBetween({ x: 10, y: 20 }, { x: 40, y: 60 })).toEqual(box);
    expect(boxBetween({ x: 40, y: 20 }, { x: 10, y: 60 })).toEqual(box);
  });

  it("selects what it touches, in the order of the set", () => {
    const top = laneTop("effects-a");
    const touching = (box: Parameters<typeof effectsTouching>[2]) =>
      effectsTouching(all, stack, box);
    // A thin one along the top row, from the middle of one to the start of the next.
    expect(touching({ x: 80, y: top + 8, width: 120, height: 2 })).toEqual(["first", "later"]);
    expect(touching({ x: 95, y: top + 8, width: 60, height: 2 })).toEqual([]);
    expect(touching({ x: 0, y: top, width: 400, height: 1000 })).toEqual([
      "first",
      "under",
      "other deck",
      "later",
    ]);
  });
});
