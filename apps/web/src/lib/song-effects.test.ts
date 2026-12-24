import { describe, expect, it } from "vitest";

import type { EffectSettings } from "./set-effect-text.js";
import type { EffectKind, EffectParams, SetEffect } from "./set-effects-api.js";
import { spanText } from "./set-effects.js";
import {
  effectKinds,
  effectLine,
  effectName,
  effectsByItem,
  effectsByTrack,
  effectsCount,
  effectsSentence,
  isSameSongEffect,
  playedEffect,
  startAndLength,
  type SongEffect,
} from "./song-effects.js";
import { TRACKS, type WorkspaceSet, type WorkspaceTrack } from "./workspace-data.js";

function effect<K extends EffectKind>(
  id: string,
  setItemId: string,
  startSeconds: number,
  kind: K,
  params: EffectParams<K>,
  durationSeconds = 16,
): SetEffect {
  return {
    id,
    setId: "set-1",
    setItemId,
    startSeconds,
    durationSeconds,
    kind,
    params,
    createdAt: "",
    updatedAt: "",
  } as SetEffect;
}

const closing = (id: string, item: string, at: number) =>
  effect(id, item, at, "filter", { mode: "highpass", from: 0, to: 0.7 });
const echo = (id: string, item: string, at: number) =>
  effect(id, item, at, "echo", { beats: 0.5, feedback: 0.5, mix: 0.5 });

type Points = { readonly inSeconds?: number; readonly outSeconds?: number };
const setOf = (...items: [id: string, trackId: string, points?: Points][]): WorkspaceSet => ({
  id: "set-1",
  name: "Friday",
  items: items.map(([id, trackId, points]) => ({ id, trackId, notes: "", ...points })),
  targetBpm: null,
  targetKey: null,
});
const track = (id: string, title: string, durationSeconds: number | null): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  title,
  durationSeconds,
});
const LIBRARY = [track("a", "Low Road", 120), track("b", "High Road", 120)];

const byItem = (effects: readonly SetEffect[], set: WorkspaceSet, library = LIBRARY) =>
  effectsByItem(effects, set, library, []);
const byTrack = (effects: readonly SetEffect[], set: WorkspaceSet) =>
  effectsByTrack(effects, set, LIBRARY, []);
/** On a song that plays whole. */
const whole = (...effects: SetEffect[]): readonly SongEffect[] =>
  effects.map((own) => ({
    effect: own,
    ...playedEffect(own, "Low Road", {
      inSeconds: 0,
      outSeconds: 600,
      audioSeconds: 600,
    }),
  }));

const ids = (effects: readonly SongEffect[] | undefined) => effects?.map(({ effect: { id } }) => id);

describe("which song has which effects", () => {
  it("lists a song's effects in the order they are played, not the order they were made", () => {
    const found = byItem(
      [echo("late", "i1", 90), closing("early", "i1", 60)],
      setOf(["i1", "a"], ["i2", "b"]),
    );
    expect(ids(found.get("i1"))).toEqual(["early", "late"]);
    expect(found.get("i2")).toBeUndefined();
  });

  it("adds up a track the set plays twice, the first time's effects first", () => {
    const found = byTrack(
      [closing("second-time", "i3", 5), echo("first-time", "i1", 90), closing("other", "i2", 10)],
      setOf(["i1", "a"], ["i2", "b"], ["i3", "a"]),
    );
    expect(ids(found.get("a"))).toEqual(["first-time", "second-time"]);
    expect(ids(found.get("b"))).toEqual(["other"]);
  });

  it("has nothing for a track with none, or for an effect whose song has left the set", () => {
    expect(byTrack([closing("gone", "i9", 0)], setOf(["i1", "a"])).size).toBe(0);
  });

  it("has nothing for a set with none", () => {
    expect(byTrack([], setOf(["i1", "a"])).size).toBe(0);
  });
});

describe("what a trim leaves of them", () => {
  /** Low Road, comes in at 0:30 and goes out at 1:30 of its two minutes. */
  const TRIMMED = setOf(["i1", "a", { inSeconds: 30, outSeconds: 90 }]);
  const on = (at: number, set = TRIMMED, library = LIBRARY) =>
    byItem([closing("fx", "i1", at)], set, library).get("i1")![0]!;

  it("leaves one inside what plays as it was", () => {
    expect(on(60)).toMatchObject({
      isPlayed: true,
      notes: [],
      heard: { startSeconds: 60, durationSeconds: 16 },
    });
  });

  it("does not play one on either side of it, for the reason the timeline gives", () => {
    expect(on(10)).toMatchObject({
      isPlayed: false,
      notes: ["Not played: Low Road comes in at 0:30, after this ends"],
    });
    expect(on(100)).toMatchObject({
      isPlayed: false,
      notes: ["Not played: Low Road goes out at 1:30, before this starts"],
    });
  });

  it("plays the part of one that a point falls in", () => {
    expect(on(20)).toMatchObject({
      isPlayed: true,
      heard: { startSeconds: 30, durationSeconds: 6 },
      notes: ["Low Road comes in at 0:30, part of the way through this"],
    });
    expect(on(80)).toMatchObject({
      isPlayed: true,
      heard: { startSeconds: 80, durationSeconds: 10 },
      notes: ["Low Road goes out at 1:30, part of the way through this"],
    });
  });

  it("is about one place in the set, and not about the track", () => {
    const twice = setOf(["i1", "a", { outSeconds: 50 }], ["i2", "b"], ["i3", "a"]);
    const found = byTrack([closing("cut", "i1", 60), closing("kept", "i3", 60)], twice);
    expect(found.get("a")!.map(({ isPlayed }) => isPlayed)).toEqual([false, true]);
  });

  it("does not take a guessed length for the end of a song", () => {
    const unknown = [track("a", "Low Road", null), track("b", "High Road", 60)];
    // The clock counts Low Road at a minute, the only length there is.
    expect(on(200, setOf(["i1", "a"], ["i2", "b"]), unknown).isPlayed).toBe(true);
    // Where it was told to go out is no guess.
    const out = on(200, setOf(["i1", "a", { outSeconds: 100 }], ["i2", "b"]), unknown);
    expect(out.notes).toEqual(["Not played: Low Road goes out at 1:40, before this starts"]);
  });

  it("says so of one past the end of the audio, which no trim did", () => {
    expect(on(130, setOf(["i1", "a"]))).toMatchObject({ isPlayed: false, notes: ["Not played"] });
  });

  it("is a change to be drawn when a trim is moved over it, and not otherwise", () => {
    const own = closing("fx", "i1", 60);
    const at = (points: Points) => byItem([own], setOf(["i1", "a", points])).get("i1")![0]!;
    expect(isSameSongEffect(at({}), at({ outSeconds: 100 }))).toBe(true);
    expect(isSameSongEffect(at({}), at({ outSeconds: 50 }))).toBe(false);
  });
});

describe("what is said of them", () => {
  it.each<[string, EffectSettings]>([
    ["High-pass closing", { kind: "filter", params: { mode: "highpass", from: 0, to: 0.7 } }],
    ["Low-pass at 40%", { kind: "filter", params: { mode: "lowpass", from: 0.4, to: 0.4 } }],
    ["Echo ½ beat", { kind: "echo", params: { beats: 0.5, feedback: 0.5, mix: 0.5 } }],
    ["Reverb 2.5 s tail", { kind: "reverb", params: { mix: 0.35, decaySeconds: 2.5 } }],
    ["Bass and mids out", { kind: "eq", params: { lowDb: -26, midDb: -26, highDb: 0 } }],
    ["EQ flat", { kind: "eq", params: { lowDb: 0, midDb: 0, highDb: 0 } }],
    ["Fade out", { kind: "gain", params: { from: 1, to: 0 } }],
    ["Level down to 50%", { kind: "gain", params: { from: 1, to: 0.5 } }],
    ["Level at 80%", { kind: "gain", params: { from: 0.8, to: 0.8 } }],
  ])("%s stands on its own, with no label beside it", (line, effect) => {
    expect(effectLine(effect)).toBe(line);
  });

  it("counts them and names each with where it starts", () => {
    expect(effectsSentence(whole(closing("1", "i", 60), echo("2", "i", 90)))).toBe(
      "2 effects: High-pass closing at 1:00, Echo ½ beat at 1:30",
    );
    expect(effectsSentence(whole(closing("1", "i", 60)))).toBe(
      "1 effect: High-pass closing at 1:00",
    );
  });

  it("counts one that is not played, and says that it is not", () => {
    const trimmed = (outSeconds: number, ...effects: SetEffect[]) =>
      byItem(effects, setOf(["i", "a", { outSeconds }])).get("i")!;
    const both = [closing("1", "i", 60), echo("2", "i", 20)];

    expect(effectsCount(trimmed(50, ...both))).toBe("2 effects, 1 not played");
    expect(effectsSentence(trimmed(50, ...both))).toBe(
      "2 effects, 1 not played: Echo ½ beat at 0:20, High-pass closing at 1:00 (not played)",
    );
    expect(effectsSentence(trimmed(10, ...both))).toBe(
      "2 effects, 2 not played: Echo ½ beat at 0:20, High-pass closing at 1:00",
    );
    expect(effectsSentence(trimmed(50, both[0]!))).toBe(
      "1 effect, not played: High-pass closing at 1:00",
    );
  });

  it("says nothing of none", () => {
    expect(effectsSentence([])).toBeNull();
  });

  it("marks each kind once, in the palette's order", () => {
    const kinds = effectKinds(whole(echo("1", "i", 0), closing("2", "i", 5), echo("3", "i", 9)));
    expect(kinds.map(({ kind }) => kind)).toEqual(["filter", "echo"]);
  });

  it("marks a kind as played while any effect of it is", () => {
    const effects = [echo("1", "i", 0), closing("2", "i", 60), echo("3", "i", 60)];
    const trimmed = byItem(effects, setOf(["i", "a", { outSeconds: 50 }])).get("i")!;
    expect(effectKinds(trimmed)).toEqual([
      { kind: "filter", isPlayed: false },
      { kind: "echo", isPlayed: true },
    ]);
  });

  it("calls a clip what the timeline does", () => {
    expect(effectName(closing("1", "i", 2), "Low Road", 120)).toBe(
      "Filter: High-pass closing, on Low Road at 0:02, 8 bars",
    );
  });

  it("gives a length in bars, and in time when the tempo is not known", () => {
    expect(startAndLength(closing("1", "i", 60), 120)).toEqual({ at: "1:00", length: "8 bars" });
    expect(startAndLength(closing("1", "i", 60), null)).toEqual({
      at: "1:00",
      length: "0:16 long",
    });
  });

  it("splits what the timeline says of the same clip, and does not reword it", () => {
    for (const bpm of [120, 118, null]) {
      for (const seconds of [0.5, 2, 15, 16]) {
        const clip = { ...closing("1", "i", 60.5), durationSeconds: seconds };
        const { at, length } = startAndLength(clip, bpm);
        expect(`${at}, ${length}`).toBe(spanText(clip, bpm));
      }
    }
  });
});
