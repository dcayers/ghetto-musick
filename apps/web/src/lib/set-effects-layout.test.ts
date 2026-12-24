import { describe, expect, it } from "vitest";

import { DEFAULT_PARAMS, toMs } from "./set-effects.js";
import type { SetEffect } from "./set-effects-api.js";
import {
  MIN_EFFECT_WIDTH,
  addedSpan,
  cursorSpan,
  dragged,
  heldMoment,
  mixEffectSpan,
  newSpan,
  pasteStart,
  placeEffects,
  playedPart,
  trimNotes,
  type AtCursor,
  type EffectSong,
  type SnapsNear,
} from "./set-effects-layout.js";
import { songGrid, type Snap } from "./song-grid.js";
import { timeScale, type TimelineClip } from "./timeline-lanes.js";
import { pointsNear, type SnapPoint } from "./timeline-snap.js";

const cursorAt = (
  seconds: number,
  isRunning: boolean,
  snap: Snap = "beat",
  places: AtCursor["places"] = [],
): AtCursor => ({ seconds, isRunning, snap, places });

/** Two five-minute songs at 120 BPM, the second coming in half a minute early. */
const clip = (
  itemId: string,
  position: number,
  startSeconds: number,
  trim: Partial<TimelineClip> = {},
): TimelineClip & { title: string } => ({
  itemId,
  title: itemId,
  trackId: `track-${itemId}`,
  position,
  deck: position % 2 === 0 ? "a" : "b",
  startSeconds,
  durationSeconds: 300,
  inSeconds: 0,
  audioSeconds: 300,
  assumed: false,
  ...trim,
});
const clips = [clip("one", 0, 0), clip("two", 1, 270), clip("three", 2, 540)];
/** A clip as an effect sees it: a song as long as its audio, and what plays of it. */
const songOn = (song: ReturnType<typeof clip>): EffectSong => ({
  ...song,
  bpm: 120,
  durationSeconds: song.audioSeconds,
  playedSeconds: song.durationSeconds,
});
const songs: EffectSong[] = clips.map(songOn);

const effect = (
  id: string,
  setItemId: string,
  startSeconds: number,
  durationSeconds: number,
): SetEffect => ({
  id,
  setId: "s1",
  setItemId,
  kind: "echo",
  params: DEFAULT_PARAMS.echo,
  startSeconds,
  durationSeconds,
  createdAt: "",
  updatedAt: "",
});

describe("placing effects", () => {
  const scale = timeScale(4);

  it("puts one over the stretch of its song it covers, wherever the song is", () => {
    const { placed } = placeEffects([effect("e", "two", 60, 16)], clips, scale);
    expect(placed[0]).toMatchObject({
      box: { x: (270 + 60) * 4, width: 64 },
      span: { x: (270 + 60) * 4, width: 64 },
      row: 0,
      isCut: false,
    });
  });

  it("follows the song when it moves on the set's clock", () => {
    const later = [clip("two", 0, 1000)];
    const { placed } = placeEffects([effect("e", "two", 60, 16)], later, scale);
    expect(placed[0]!.box.x).toBe(1060 * 4);
    expect(placed[0]!.clip.deck).toBe("a");
  });

  it("stacks each deck on its own", () => {
    const { placed, rows } = placeEffects(
      [
        effect("a1", "one", 280, 16),
        effect("a2", "one", 284, 16),
        // At the same moment of the set, on the other deck.
        effect("b1", "two", 10, 16),
      ],
      clips,
      scale,
    );
    expect(rows).toEqual({ a: 2, b: 1 });
    expect(placed.map((entry) => entry.row)).toEqual([0, 1, 0]);
  });

  it("widens one too thin to press, and stacks by what is drawn", () => {
    const far = timeScale(0.2);
    const { placed, rows } = placeEffects(
      [effect("x", "one", 10, 16), effect("y", "one", 40, 16)],
      clips,
      far,
    );
    expect(placed[0]).toMatchObject({ box: { x: 2, width: MIN_EFFECT_WIDTH }, span: { width: 3 } });
    // They do not overlap in time. Drawn this wide they would on screen.
    expect(rows.a).toBe(2);
  });

  it("keeps a widened one inside the end of its song", () => {
    const { placed } = placeEffects([effect("x", "one", 299, 1)], clips, timeScale(1));
    expect(placed[0]!.box).toEqual({ x: 300 - MIN_EFFECT_WIDTH, width: MIN_EFFECT_WIDTH });
  });

  it("draws one that hangs past its song as far as the song goes", () => {
    const { placed } = placeEffects([effect("x", "one", 290, 60)], clips, scale);
    expect(placed[0]).toMatchObject({ isCut: true, box: { x: 1160, width: 40 } });
  });

  it("leaves out one whose song is not on the timeline", () => {
    expect(placeEffects([effect("x", "gone", 0, 8)], clips, scale).placed).toEqual([]);
  });
});

describe("dragging a clip", () => {
  const origin = effect("e", "one", 60, 16);
  // Held ten seconds in from its start.
  const body = { part: "body" as const, origin, offsetSeconds: 10 };

  it("keeps the point that was taken hold of under the pointer", () => {
    expect(dragged(body, { seconds: 110.1, deck: "a" }, songs, "one", "beat")).toEqual({
      setItemId: "one",
      startSeconds: 100,
      durationSeconds: 16,
    });
  });

  it("moves to the song under the pointer, and tells two at one moment apart by deck", () => {
    expect(dragged(body, { seconds: 290, deck: "b" }, songs, "one", "beat")).toMatchObject({
      setItemId: "two",
      startSeconds: 10,
    });
    expect(dragged(body, { seconds: 290, deck: "a" }, songs, "one", "beat")).toMatchObject({
      setItemId: "one",
      startSeconds: 280,
    });
  });

  it("stays on the song it was last on while it is between two", () => {
    expect(dragged(body, { seconds: 400, deck: "a" }, songs, "one", "beat")).toMatchObject({
      setItemId: "one",
      startSeconds: 284,
    });
    expect(dragged(body, { seconds: 400, deck: "a" }, songs, "three", "beat")).toMatchObject({
      setItemId: "three",
      startSeconds: 0,
    });
  });

  it("stretches the edge that is held, on its own song whatever the pointer is over", () => {
    const end = { part: "end" as const, origin, offsetSeconds: 0 };
    expect(dragged(end, { seconds: 90.1, deck: "b" }, songs, "one", "beat")).toEqual({
      setItemId: "one",
      startSeconds: 60,
      durationSeconds: 30,
    });
    const start = { part: "start" as const, origin, offsetSeconds: 0 };
    expect(dragged(start, { seconds: 50.13, deck: "a" }, songs, "one", "free")).toMatchObject({
      startSeconds: 50.13,
    });
  });

  it("holds a clip that runs past its song by the edge that is drawn", () => {
    const hanging = effect("e", "two", 290, 60);
    expect(heldMoment("end", hanging, songs[1]!)).toBe(570);
    expect(heldMoment("body", hanging, songs[1]!)).toBe(560);
  });
});

describe("snapping to what is there", () => {
  const origin = effect("e1", "one", 60, 16);
  const body = { part: "body" as const, origin, offsetSeconds: 0 };
  /** These points, two seconds either way. */
  const with2s =
    (...points: SnapPoint[]): SnapsNear =>
    (_, seconds) =>
      pointsNear(points, seconds, 2);
  const cursor = { seconds: 101.3, text: "at the cursor" };

  it("takes the start of a moved clip there, off the beat", () => {
    const at = (seconds: number, snap: Snap = "beat") =>
      dragged(body, { seconds, deck: "a" }, songs, "one", snap, with2s(cursor));
    expect(at(100)).toEqual({
      setItemId: "one",
      startSeconds: 101.3,
      durationSeconds: 16,
      snap: cursor,
    });
    // Out of reach there is the beat, and Alt is neither.
    expect(at(98.1)).toEqual({ setItemId: "one", startSeconds: 98, durationSeconds: 16 });
    expect(at(100.123, "free")).toMatchObject({ startSeconds: 100.123 });
    expect(at(100.123, "free")).not.toHaveProperty("snap");
  });

  it("takes its end there when that is nearer", () => {
    const near = with2s(cursor, { seconds: 116.8, text: "start of the mix" });
    // The start is 1.3 away from the cursor and the end 0.8 from the mix.
    expect(dragged(body, { seconds: 100, deck: "a" }, songs, "one", "beat", near)).toEqual({
      setItemId: "one",
      startSeconds: 100.8,
      durationSeconds: 16,
      snap: { seconds: 116.8, text: "start of the mix" },
    });
  });

  it("passes over a point the clip cannot be put at", () => {
    const near = with2s({ seconds: 299, text: "end of Echo" }, { seconds: 300, text: "the end" });
    // Starting at 299 it would run past the end of the song. Ending at 300 it fits.
    expect(dragged(body, { seconds: 283, deck: "a" }, songs, "one", "beat", near)).toMatchObject({
      startSeconds: 283,
      snap: { text: "end of Echo" },
    });
    const past = with2s({ seconds: 301, text: "past it" });
    expect(dragged(body, { seconds: 285, deck: "a" }, songs, "one", "beat", past)).toEqual({
      setItemId: "one",
      startSeconds: 284,
      durationSeconds: 16,
    });
  });

  it("stretches an edge there, and not onto the clip's other one", () => {
    const end = { part: "end" as const, origin, offsetSeconds: 0 };
    expect(
      dragged(end, { seconds: 100, deck: "a" }, songs, "one", "beat", with2s(cursor)),
    ).toMatchObject({ startSeconds: 60, durationSeconds: 41.3, snap: cursor });
    const own = with2s({ seconds: 60.1, text: "start of EQ" });
    expect(dragged(end, { seconds: 60.3, deck: "a" }, songs, "one", "beat", own)).toEqual({
      setItemId: "one",
      startSeconds: 60,
      durationSeconds: 0.5,
    });
  });

  it("starts a new clip there, inside what is played", () => {
    expect(newSpan(songs[0]!, 100, "beat", with2s(cursor))).toEqual({
      startSeconds: 101.3,
      durationSeconds: 16,
      snap: cursor,
    });
    const late = songOn(clip("late", 0, 0, { inSeconds: 50, durationSeconds: 200 }));
    // Fifty seconds in on the clock is a hundred into the song.
    expect(newSpan(late, 50, "beat", with2s(cursor))).toMatchObject({ startSeconds: 101.3 });
    const before = with2s({ seconds: 49, text: "end of Echo" });
    expect(newSpan(late, 0, "beat", before)).toEqual({ startSeconds: 50, durationSeconds: 16 });
  });
});

describe("adding at the cursor", () => {
  it("puts it exactly there", () => {
    expect(cursorSpan(songs[0]!, 100.123)).toEqual({
      startSeconds: 100.123,
      durationSeconds: 16,
    });
    expect(cursorSpan(songs[1]!, 300)).toEqual({ startSeconds: 30, durationSeconds: 16 });
  });

  it("goes back to a beat with room for it at the very end", () => {
    expect(cursorSpan(songs[0]!, 299.8)).toEqual({ startSeconds: 299.5, durationSeconds: 0.5 });
  });
});

describe("adding an effect to a song that comes in or goes out near a beat", () => {
  /** A song as Serato counted it: 133.99 BPM, with its first beat at 0:00.422. */
  const grid = songGrid([{ positionMs: 422, bpm: 133.99, beatsUntilNext: null }], null);
  const beat = 60 / 133.99;
  const trimmed = (inSeconds: number, outSeconds: number, over: Partial<EffectSong> = {}) => ({
    ...songOn(clip("late", 1, 100, { inSeconds, durationSeconds: outSeconds - inSeconds })),
    ...over,
  });

  it("starts it where the song comes in, with the cursor on another song", () => {
    // At a cue 10 ms after beat 74, which is as near to one as a cue often is.
    const song = trimmed(33.569, 200, { grid });
    expect(addedSpan(song, cursorAt(10, false))).toEqual({
      startSeconds: 33.569,
      durationSeconds: toMs(32 * beat),
    });
    expect(addedSpan(song, cursorAt(10, true)).startSeconds).toBe(33.569);
    // The same as with the cursor standing there.
    expect(addedSpan(song, cursorAt(100, false)).startSeconds).toBe(33.569);
  });

  it("starts it where the song comes in, between two beats as well", () => {
    expect(addedSpan(trimmed(30.2, 200), cursorAt(10, false)).startSeconds).toBe(30.2);
  });

  it("starts it there with the playhead a moment after it", () => {
    // Nearest to the beat the song comes in on, not to the one after it.
    expect(addedSpan(trimmed(33.569, 200, { grid }), cursorAt(100.05, true)).startSeconds).toBe(33.569);
    // 7.96875 is beat 17 at 128 BPM, and 7.969 is what is stored for it.
    expect(addedSpan(trimmed(7.969, 200, { bpm: 128 }), cursorAt(100.05, true)).startSeconds).toBe(7.969);
    // Half a second later it is the next beat's.
    expect(addedSpan(trimmed(7.969, 200, { bpm: 128 }), cursorAt(100.4, true)).startSeconds).toBe(8.438);
  });

  it("puts it on a bar line with bars, but for a cursor that stands on something", () => {
    const bars = songGrid([{ positionMs: 400, bpm: 120, beatsUntilNext: null }], 120);
    const song = trimmed(10, 200, { grid: bars });
    const start = (cursor: AtCursor) => {
      expect(addedSpan(song, cursor).startSeconds).toBeCloseTo(pasteStart(song, cursor), 6);
      return pasteStart(song, cursor);
    };
    // The song comes in at 100 on the set's clock, and has a bar line at 20.4.
    for (const isRunning of [false, true]) {
      expect(start(cursorAt(110.9, isRunning, "bar"))).toBe(20.4);
      expect(start(cursorAt(110.9, isRunning, "free"))).toBeCloseTo(20.9, 6);
    }
    expect(start(cursorAt(110.95, true))).toBe(20.9);
    expect(start(cursorAt(110.95, false))).toBeCloseTo(20.95, 6);
    // On a cue, and where the song comes in.
    const places = [
      { seconds: 21.13, text: "at cue 2" },
      { seconds: 10, text: "where late comes in" },
    ];
    expect(start(cursorAt(111.13, false, "bar", places))).toBeCloseTo(21.13, 6);
    expect(start(cursorAt(100, false, "bar", places))).toBe(10);
    // Without a grid nobody knows where its bars are.
    expect(pasteStart({ ...song, grid: null }, cursorAt(110.9, false, "bar"))).toBeCloseTo(20.9, 6);
  });

  it("never starts one before the song comes in", () => {
    for (let at = 60; at < 200; at += 1) {
      const inSeconds = toMs(0.422 + at * beat);
      const song = trimmed(inSeconds, inSeconds + 60, { grid });
      expect(addedSpan(song, cursorAt(0, false)).startSeconds).toBe(inSeconds);
      expect(newSpan(song, song.startSeconds).startSeconds).toBe(inSeconds);
    }
  });

  it("has the last beat of a song whose out point was rounded down", () => {
    // Beat 32 at 128 BPM is 15 exactly; beat 29 is 13.59375, kept as 13.594, and
    // 27 is 12.65625, kept as 12.656.
    for (const beats of [27, 29, 32]) {
      const out = toMs((beats * 60) / 128);
      const song = trimmed(0, out, { bpm: 128 });
      const last = newSpan(song, song.startSeconds + out);
      expect(last.startSeconds).toBe(toMs(((beats - 1) * 60) / 128));
      expect(last.startSeconds + last.durationSeconds).toBeCloseTo(out, 6);
    }
  });
});

describe("an effect over a mix", () => {
  /** The first song's last thirty seconds, which are the second's first. */
  const mix = { startSeconds: 270, endSeconds: 300 };

  it("covers the end of the song going out", () => {
    expect(mixEffectSpan(mix, songs[0]!)).toEqual({ startSeconds: 270, durationSeconds: 30 });
  });

  it("covers the start of the song coming in", () => {
    expect(mixEffectSpan(mix, songs[1]!)).toEqual({ startSeconds: 0, durationSeconds: 30 });
  });

  it("is in each song's own time when they are trimmed, and never moved to a beat", () => {
    const out = songOn(clip("out", 0, 0, { inSeconds: 12, durationSeconds: 200 }));
    const into = songOn(clip("into", 1, 184.123, { inSeconds: 20, durationSeconds: 200 }));
    const over = { startSeconds: 184.123, endSeconds: 200 };
    expect(mixEffectSpan(over, out)).toEqual({ startSeconds: 196.123, durationSeconds: 15.877 });
    expect(mixEffectSpan(over, into)).toEqual({ startSeconds: 20, durationSeconds: 15.877 });
  });

  it("is nothing over a mix with no length", () => {
    expect(mixEffectSpan({ startSeconds: 300, endSeconds: 300 }, songs[0]!)).toBeNull();
  });
});

describe("effects on a trimmed song", () => {
  const scale = timeScale(4);
  // Comes in at 1:00 and goes out at 3:20, so it plays for 2:20 from 270.
  const trimmed = clip("two", 1, 270, { inSeconds: 60, durationSeconds: 140 });
  const song = songOn(trimmed);
  const place = (startSeconds: number, seconds: number) =>
    placeEffects([effect("e", "two", startSeconds, seconds)], [trimmed], scale).placed[0]!;

  it("stay on the music they were laid on", () => {
    expect(place(100, 16)).toMatchObject({
      span: { x: (270 + 40) * 4, width: 64 },
      played: { unplayed: null, isCutIn: false, isCutOut: false },
      notes: [],
    });
  });

  it("are cut where the song comes in and where it goes out", () => {
    expect(place(50, 20)).toMatchObject({
      span: { x: 270 * 4, width: 40 },
      played: { isCutIn: true, isCutOut: false },
      notes: ["two comes in at 1:00, part of the way through this"],
    });
    expect(place(190, 20)).toMatchObject({
      span: { x: (270 + 130) * 4, width: 40 },
      played: { isCutIn: false, isCutOut: true },
      notes: ["two goes out at 3:20, part of the way through this"],
    });
  });

  it("are kept at the end they are off when none of them is played, with the reason", () => {
    expect(place(8, 16)).toMatchObject({
      box: { x: 270 * 4, width: MIN_EFFECT_WIDTH },
      played: { unplayed: "before" },
      notes: ["Not played: two comes in at 1:00, after this ends"],
    });
    expect(place(240, 16)).toMatchObject({
      box: { x: 410 * 4 - MIN_EFFECT_WIDTH, width: MIN_EFFECT_WIDTH },
      played: { unplayed: "after" },
      notes: ["Not played: two goes out at 3:20, before this starts"],
    });
    // Ending exactly where the song comes in is not being heard.
    expect(place(44, 16).played.unplayed).toBe("before");
    expect(place(200, 16).played.unplayed).toBe("after");
  });

  it("say nothing of a trim where the song's own end is what cuts them", () => {
    const whole = { inSeconds: 0, outSeconds: 300, audioSeconds: 300 };
    const over = playedPart(effect("e", "two", 290, 60), whole);
    expect(over).toMatchObject({ endSeconds: 300, isCutOut: false, unplayed: null });
    expect(trimNotes("Two", over, whole)).toEqual([]);
    // The library counts whole seconds, and the file goes on a little.
    expect(playedPart(effect("e", "two", 300.2, 0.5), whole).unplayed).toBeNull();
  });

  it("can be dragged back in from the end they are off", () => {
    const early = effect("e", "two", 8, 16);
    const held = heldMoment("body", early, song);
    expect(held).toBe(270);
    // Ten seconds to the right of where it is drawn is ten seconds into what plays.
    const grab = { part: "body" as const, origin: early, offsetSeconds: 0 };
    expect(dragged(grab, { seconds: held + 10, deck: "b" }, [song], "two", "beat")).toEqual({
      setItemId: "two",
      startSeconds: 70,
      durationSeconds: 16,
    });
    expect(heldMoment("body", effect("e", "two", 240, 16), song)).toBe(410);
  });

  it("are dragged by the edge that is drawn, in the song's own time", () => {
    const over = effect("e", "two", 190, 60);
    expect(heldMoment("end", over, song)).toBe(410);
    const grab = { part: "end" as const, origin: over, offsetSeconds: 0 };
    expect(dragged(grab, { seconds: 405, deck: "b" }, [song], "two", "beat")).toMatchObject({
      startSeconds: 190,
      durationSeconds: 5,
    });
  });
});
