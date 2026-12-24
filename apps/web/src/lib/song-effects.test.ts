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
  effectsSentence,
  startAndLength,
} from "./song-effects.js";
import type { WorkspaceSet } from "./workspace-data.js";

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

const setOf = (...items: [id: string, trackId: string][]): WorkspaceSet => ({
  id: "set-1",
  name: "Friday",
  items: items.map(([id, trackId]) => ({ id, trackId, notes: "" })),
  targetBpm: null,
  targetKey: null,
});

const ids = (effects: readonly SetEffect[] | undefined) => effects?.map(({ id }) => id);

describe("which song has which effects", () => {
  it("lists a song's effects in the order they are played, not the order they were made", () => {
    const byItem = effectsByItem([echo("late", "i1", 90), closing("early", "i1", 60)]);
    expect(ids(byItem.get("i1"))).toEqual(["early", "late"]);
    expect(byItem.get("i2")).toBeUndefined();
  });

  it("adds up a track the set plays twice, the first time's effects first", () => {
    const set = setOf(["i1", "a"], ["i2", "b"], ["i3", "a"]);
    const byTrack = effectsByTrack(set, [
      closing("second-time", "i3", 5),
      echo("first-time", "i1", 90),
      closing("other", "i2", 10),
    ]);
    expect(ids(byTrack.get("a"))).toEqual(["first-time", "second-time"]);
    expect(ids(byTrack.get("b"))).toEqual(["other"]);
  });

  it("has nothing for a track with none, or for an effect whose song has left the set", () => {
    const byTrack = effectsByTrack(setOf(["i1", "a"]), [closing("gone", "i9", 0)]);
    expect(byTrack.size).toBe(0);
  });

  it("has nothing for a set with none", () => {
    expect(effectsByTrack(setOf(["i1", "a"]), []).size).toBe(0);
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
    expect(effectsSentence([closing("1", "i", 60), echo("2", "i", 90)])).toBe(
      "2 effects: High-pass closing at 1:00, Echo ½ beat at 1:30",
    );
    expect(effectsSentence([closing("1", "i", 60)])).toBe("1 effect: High-pass closing at 1:00");
  });

  it("says nothing of none", () => {
    expect(effectsSentence([])).toBeNull();
  });

  it("marks each kind once, in the palette's order", () => {
    expect(effectKinds([echo("1", "i", 0), closing("2", "i", 5), echo("3", "i", 9)])).toEqual([
      "filter",
      "echo",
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
