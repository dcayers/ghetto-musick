import { describe, expect, it } from "vitest";

import type { ScoreResult, Stat, Summary } from "./scratch-engine.js";
import {
  CUT_IN_KEY,
  DEFAULT_SOUND,
  MAX_TAKES,
  SOUND_KEY,
  TAKES_KEY,
  changeSince,
  loadCutIns,
  loadSound,
  loadTakes,
  previousOf,
  saveCutIns,
  saveSound,
  saveTakes,
  takesOf,
  thin,
  withTakes,
} from "./takes.js";
import type { StorageLike, Take } from "./takes.js";

function memory(initial: Record<string, string> = {}): StorageLike & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}
const full: StorageLike = {
  getItem: () => null,
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
  removeItem: () => {},
};

const result = { bpm: 60, made: [] } as unknown as ScoreResult;
const take = (id: number, bpm = 60): Take => ({ id, at: new Date(id).toISOString(), lesson: "baby", deck: "1", bpm, result, trace: [] });

describe("saved takes", () => {
  it("are filed by deck profile and then by lesson", () => {
    const storage = memory();
    let file = withTakes({}, "rane-one", "baby", [take(1)]);
    file = withTakes(file, "rane-one", "chirp", [take(2), take(3)]);
    file = withTakes(file, "another-deck", "baby", [take(4)]);
    expect(saveTakes(storage, file)).toBe("");
    const { file: back, note } = loadTakes(storage);
    expect(note).toBe("");
    expect(takesOf(back, "rane-one", "baby").map((t) => t.id)).toEqual([1]);
    expect(takesOf(back, "rane-one", "chirp").map((t) => t.id)).toEqual([2, 3]);
    expect(takesOf(back, "another-deck", "baby").map((t) => t.id)).toEqual([4]);
    expect(takesOf(back, "another-deck", "chirp")).toEqual([]);
  });

  it("keep the newest forty of a lesson", () => {
    const many = Array.from({ length: MAX_TAKES + 5 }, (_, i) => take(i + 1));
    const kept = takesOf(withTakes({}, "rane-one", "baby", many), "rane-one", "baby");
    expect(kept).toHaveLength(MAX_TAKES);
    expect(kept[0]?.id).toBe(6);
    expect(kept.at(-1)?.id).toBe(MAX_TAKES + 5);
  });

  it("start empty, with a note, when storage holds something unreadable", () => {
    const { file, note } = loadTakes(memory({ [TAKES_KEY]: "{not json" }));
    expect(file).toEqual({});
    expect(note).toMatch(/would not open/);
  });

  it("leave out anything in storage that is not a take", () => {
    const stored = { "rane-one": { baby: [take(1), { id: "x" }, null, 7], chirp: "nope" }, other: 3 };
    const { file } = loadTakes(memory({ [TAKES_KEY]: JSON.stringify(stored) }));
    expect(takesOf(file, "rane-one", "baby").map((t) => t.id)).toEqual([1]);
    expect(takesOf(file, "rane-one", "chirp")).toEqual([]);
  });

  it("say so when the browser will not save them", () => {
    expect(saveTakes(full, withTakes({}, "rane-one", "baby", [take(1)]))).toMatch(/would not save/);
    expect(saveTakes(null, {})).toMatch(/would not save/);
  });

  it("do not read the spike's own takes", () => {
    const storage = memory({ "scratch-lesson-takes-v1": JSON.stringify([take(1)]) });
    expect(loadTakes(storage).file).toEqual({});
  });
});

describe("comparing takes", () => {
  it("finds the take before at the same tempo", () => {
    const takes = [take(1, 60), take(2, 90), take(3, 60), take(4, 90)];
    expect(previousOf(takes, takes[2] as Take)?.id).toBe(1);
    expect(previousOf(takes, takes[3] as Take)?.id).toBe(2);
    expect(previousOf(takes, takes[0] as Take)).toBeNull();
  });

  const stat = (over: Partial<Stat>): Stat => ({ key: "timing", label: "Timing", value: "", target: "", distance: 0, unit: "ms", rating: 1, ...over });
  const before = (distance: number, over: Partial<Stat> = {}): Summary => ({ complete: true, headline: "", focus: "", stats: [stat({ distance, ...over })] });

  it("says how much nearer the target a number is", () => {
    expect(changeSince(stat({ distance: 20 }), before(56))).toBe("36 ms closer");
    expect(changeSince(stat({ distance: 56 }), before(20))).toBe("36 ms further");
    expect(changeSince(stat({ key: "stroke", unit: "°", distance: 4 }), before(12, { key: "stroke", unit: "°" }))).toBe("8° closer");
  });

  it("says nothing when the change is too small to mean anything, or there is nothing to compare", () => {
    expect(changeSince(stat({ distance: 20 }), before(25))).toBe("");
    expect(changeSince(stat({ distance: 20 }), null)).toBe("");
    expect(changeSince(stat({ key: "tempo", unit: "%", distance: 1 }), before(9, { key: "tempo", unit: "%" }))).toBe("");
  });
});

describe("thin", () => {
  it("keeps one point per hundredth of a beat", () => {
    const samples = Array.from({ length: 1000 }, (_, i) => ({ beat: i / 1000, deg: i / 10 }));
    const out = thin(samples);
    expect(out).toHaveLength(100);
    expect(out[0]).toEqual([0, 0]);
    expect(out[1]).toEqual([0.01, 1]);
  });
});

describe("where the sound starts, and what is heard", () => {
  it("keeps a cut-in per deck profile and deck", () => {
    const storage = memory();
    saveCutIns(storage, { "rane-one": { "1": { closedEnd: 1, cutIn: 0.2, at: "2026-01-01T00:00:00.000Z" } } });
    expect(storage.data.has(CUT_IN_KEY)).toBe(true);
    expect(loadCutIns(storage)["rane-one"]?.["1"]).toMatchObject({ closedEnd: 1, cutIn: 0.2 });
    expect(loadCutIns(memory({ [CUT_IN_KEY]: '{"rane-one":{"1":{"closedEnd":3}}}' }))["rane-one"]).toEqual({});
    expect(loadCutIns(null)).toEqual({});
  });

  it("remembers the sound options, and falls back to the defaults", () => {
    const storage = memory();
    expect(loadSound(storage)).toEqual(DEFAULT_SOUND);
    saveSound(storage, { ...DEFAULT_SOUND, clicks: false, exampleInTake: true });
    expect(loadSound(storage)).toMatchObject({ clicks: false, exampleInTake: true, exampleSound: true });
    expect(loadSound(memory({ [SOUND_KEY]: '{"clicks":"yes"}' }))).toEqual(DEFAULT_SOUND);
    expect(() => saveSound(full, DEFAULT_SOUND)).not.toThrow();
  });
});
