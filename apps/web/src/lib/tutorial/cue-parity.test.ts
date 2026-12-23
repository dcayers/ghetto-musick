import { describe, expect, it } from "vitest";

import {
  RATINGS,
  SLIDER_RANGE,
  TICKS_PER_SECOND,
  createChase,
  createLoopTrack,
  createNudgeReader,
  deckControl,
  definePressLesson,
  matchNow,
  pickGoal,
  platterAfter,
  pressesOf,
  roleOf,
  scorePresses,
  scoreTempo,
  sliderPct,
  sliderPlace,
  summarise,
} from "./cue-engine.js";
import type * as CueEngine from "./cue-engine.js";
import type { CueButton, CueLesson, CueResult, DriftSample, Heard, Hit, Motor, PlatterReading, Press, PressEvent, PressLesson, TempoLesson } from "./cue-engine.js";
import { CUE_LESSONS, cueLessonById } from "./cue-lessons.js";
import { RANE_ONE } from "./decks/rane-one.js";

/**
 * The TypeScript cueing engine must give exactly the same scorecard as the
 * spike's, as `transition-parity.test.ts` holds the transition engine to.
 *
 * This file reaches out of the app into docs/spikes/midi-probe on purpose.
 * The spike stays the developer tool for trying lessons against a real deck,
 * so its JavaScript engine and this port must not drift apart. Every take
 * below is scored by both and compared as JSON, key order included.
 *
 * If the spike's scoring or lessons change on purpose, port the change into
 * `cue-engine.ts` and `cue-lessons.ts` so these pass again; do not loosen the
 * comparison.
 */

/** The spike's module, taken to have the port's shape: these tests are what check that it does. */
type Engine = typeof CueEngine;

// Worked out at run time, so neither TypeScript nor Vite tries to pull the spike into the app.
const spikeUrl = (name: string) => new URL(`../../../../../docs/spikes/midi-probe/${name}`, import.meta.url).href;
const spike = (await import(/* @vite-ignore */ spikeUrl("cue-engine.js"))) as Engine;
const spikeLessons = (await import(/* @vite-ignore */ spikeUrl("cue-lessons.js"))) as { CUE_LESSONS: readonly CueLesson[] };

function pressPair(id: string): { mine: PressLesson; theirs: PressLesson } {
  const mine = cueLessonById(id);
  const theirs = spikeLessons.CUE_LESSONS.find((l) => l.id === id);
  if (mine?.kind !== "presses" || theirs?.kind !== "presses") throw new Error(`No press lesson "${id}" in both`);
  return { mine, theirs };
}
function tempoPair(): { mine: TempoLesson; theirs: TempoLesson } {
  const mine = cueLessonById("tempo");
  const theirs = spikeLessons.CUE_LESSONS.find((l) => l.id === "tempo");
  if (mine?.kind !== "tempo" || theirs?.kind !== "tempo") throw new Error("No tempo lesson in both");
  return { mine, theirs };
}
const PRESS_LESSONS = ["start", "hot-cues", "loops"] as const;

/** Down and up at a beat, held for `hold` beats. */
const tap = (control: CueButton, beat: number, hold = 0.2): PressEvent[] => [
  { beat, control, on: true },
  { beat: beat + hold, control, on: false },
];
type Change = (hit: Hit, index: number, beat: number) => number | PressEvent[] | null;

/** A take that follows the lesson, late by `lateMs`; `change` spoils single hits (null misses one). */
function play(lesson: PressLesson, bpm: number, { lateMs = 0, change = (_hit, _index, beat) => beat }: { lateMs?: number; change?: Change } = {}): PressEvent[] {
  return lesson.hits.flatMap((hit, i) => {
    const got = change(hit, i, hit.beat + (lateMs * bpm) / 60000);
    return got === null ? [] : typeof got === "number" ? tap(hit.control, got) : got;
  });
}

const twice =
  (n: number): Change =>
  (hit, i, beat) =>
    i === n ? [...tap(hit.control, beat, 0.1), ...tap(hit.control, beat + 0.3, 0.1)] : beat;

/** Steady "random" numbers, so a failure can be run again. */
function seeded(seed: number): () => number {
  let x = seed;
  return () => {
    x = (x * 16807) % 2147483647;
    return x / 2147483647;
  };
}

function expectSamePresses(id: string, events: readonly PressEvent[], bpm: number, motor?: (press: Press) => Motor, heard?: Heard): void {
  const { mine, theirs } = pressPair(id);
  const a = scorePresses(events, mine, bpm, motor);
  const b = spike.scorePresses(events, theirs, bpm, motor);
  expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  expect(JSON.stringify(summarise(a, mine, heard))).toBe(JSON.stringify(spike.summarise(b, theirs, heard)));
  // And as a take comes back from storage.
  const stored = JSON.parse(JSON.stringify(a)) as CueResult;
  expect(JSON.stringify(summarise(stored, mine, heard))).toBe(JSON.stringify(spike.summarise(stored, theirs, heard)));
}

describe("the lessons", () => {
  it("are the spike's, word for word and beat for beat", () => {
    // JSON leaves the functions out; the next test compares those.
    expect(JSON.stringify(CUE_LESSONS)).toBe(JSON.stringify(spikeLessons.CUE_LESSONS));
    expect(CUE_LESSONS.map((l) => l.id)).toEqual(["start", "hot-cues", "loops", "tempo"]);
    expect(RATINGS).toEqual(spike.RATINGS);
    expect([SLIDER_RANGE, TICKS_PER_SECOND]).toEqual([spike.SLIDER_RANGE, spike.TICKS_PER_SECOND]);
  });

  it("light the same step and name the same next press at every beat", () => {
    CUE_LESSONS.forEach((mine, i) => {
      const theirs = spikeLessons.CUE_LESSONS[i];
      for (let beat = -4; beat <= mine.beats + 1; beat += 0.25) {
        expect(mine.stepAt(beat)).toBe(theirs?.stepAt(beat));
        if (mine.kind === "presses" && theirs?.kind === "presses") expect(mine.nextAt(beat)).toEqual(theirs.nextAt(beat));
        if (mine.kind === "tempo" && theirs?.kind === "tempo") {
          expect(mine.sliderAt(beat)).toBe(theirs.sliderAt(beat));
          expect(mine.nudgedBy(beat)).toBe(theirs.nudgedBy(beat));
        }
      }
    });
  });

  it("name only controls that both decks have", () => {
    const ids = new Set(RANE_ONE.map.controls.map((c) => c.id));
    for (const lesson of CUE_LESSONS) {
      for (const role of [...lesson.listen, ...lesson.steps.flatMap((s) => (s.checks ?? []).map((c) => c.control))]) {
        for (const deck of ["1", "2"]) expect(ids).toContain(deckControl(role, deck));
      }
    }
    for (const [id, deck] of [["deck2.pad3", 2], ["deck1.pad3", 2], ["mixer.crossfader", 1]] as const) expect(roleOf(id, deck)).toBe(spike.roleOf(id, deck));
  });

  it("refuse the same bad data", () => {
    const { mine } = pressPair("loops");
    const bad: Partial<PressLesson>[] = [
      { hits: [{ beat: 0, control: "deck.nothing" as CueButton, name: "", reach: 1, toggle: false, free: false }] },
      { hits: [{ beat: 99, control: "deck.loop", name: "", reach: 1, toggle: false, free: false }] },
      { hits: [...mine.hits].reverse() },
      { need: 5 },
    ];
    for (const patch of bad) {
      expect(() => definePressLesson({ ...mine, ...patch })).toThrow();
      expect(() => spike.definePressLesson({ ...mine, ...patch })).toThrow();
    }
  });
});

describe("press takes", () => {
  for (const id of PRESS_LESSONS) {
    it(`${id}: on time, early, late, missed and silent takes`, () => {
      const { mine } = pressPair(id);
      for (const bpm of [100, 124]) {
        for (const lateMs of [0, 14, 40, 90, 140, 260, 600, -20, -90, -160]) expectSamePresses(id, play(mine, bpm, { lateMs }), bpm);
        for (const every of [2, 3, 5]) expectSamePresses(id, play(mine, bpm, { change: (_h, i, b) => (i % every === 0 ? null : b) }), bpm);
        expectSamePresses(id, play(mine, bpm, { change: (_h, i, b) => b + ((i % 2 ? 1 : -1) * 70 * bpm) / 60000 }), bpm);
        expectSamePresses(id, [], bpm);
      }
    });

    it(`${id}: double presses, held buttons and presses that do not belong`, () => {
      const { mine } = pressPair(id);
      mine.hits.forEach((_hit, n) => expectSamePresses(id, play(mine, 100, { change: twice(n) }), 100));
      expectSamePresses(id, play(mine, 100, { change: (h, _i, b) => tap(h.control, b, 0.95) }), 100);
      expectSamePresses(id, [{ beat: 0.5, control: "deck.loop", on: false }, ...mine.hits.map((h) => ({ beat: h.beat, control: h.control, on: true }))], 100);
      expectSamePresses(id, [...play(mine, 100), ...[1, 2, 3, 17.3, 29.2, 30.2, 31.2].flatMap((b) => tap(mine.controls[0] ?? "deck.loop", b))], 100);
    });

    it(`${id}: sixty scattered takes`, () => {
      const { mine } = pressPair(id);
      const rand = seeded(7 + id.length);
      for (let n = 0; n < 60; n++) {
        const spreadBeats = rand() * 3;
        const events = play(mine, 124, { change: (_h, _i, b) => (rand() < 0.15 ? null : b + (rand() - 0.5) * spreadBeats) });
        for (let k = 0; k < rand() * 12; k++) events.push(...tap(mine.listen[Math.floor(rand() * mine.listen.length)] ?? "deck.loop", rand() * mine.beats - 3, rand()));
        const went = rand();
        expectSamePresses(id, events, 124, (p) => (went < 0.4 ? null : p.beat % 3 < 1 ? { went: "down" } : { went: "up", ms: 400 + p.beat }));
      }
    });
  }

  it("hot-cues: a wrong pad, and pads in another mode", () => {
    const { mine } = pressPair("hot-cues");
    expectSamePresses("hot-cues", play(mine, 100, { change: (h, _i, b) => (h.control === "deck.pad3" ? tap("deck.pad4", b) : b) }), 100);
    expectSamePresses("hot-cues", [], 100, undefined, { unknownNotes: 12 });
    expectSamePresses("hot-cues", [...tap("deck.pad1", -3), ...tap("deck.pad5", -2), ...play(mine, 100)], 100);
  });

  it("presses pair up the same way", () => {
    const events: PressEvent[] = [{ beat: 3, control: "deck.loop", on: false }, { beat: 1, control: "deck.loop", on: true }, { beat: 1.5, control: "deck.loop", on: true }, ...tap("deck.pad2", 2)];
    expect(pressesOf(events)).toEqual(spike.pressesOf(events));
    expect(pressesOf(events)).toHaveLength(2);
  });
});

/** Ticks sampled every 16 ms from a speed (ticks a second) at a time in ms. */
function spin(speed: (ms: number) => number, from: number, to: number, every = 16): PlatterReading[] {
  const out: PlatterReading[] = [];
  let ticks = 0;
  for (let ms = from; ms <= to; ms += every) {
    ticks += (speed(ms) * every) / 1000;
    out.push({ ms, ticks: Math.round(ticks) });
  }
  return out;
}

describe("the platter", () => {
  it("is read the same way after a Start/Stop press", () => {
    const ramp = (ms: number) => Math.max(0, Math.min(1, ms / 400));
    const histories = [spin((ms) => 2000 * ramp(ms), -500, 2500), spin((ms) => 2000 * (1 - ramp(ms)), -500, 2500), spin(() => 0, -500, 2500), spin(() => 2000, -500, 2500), spin((ms) => 2000 * ramp(ms), -500, 900), []];
    for (const history of histories) for (const ms of [0, 3, 120]) expect(platterAfter(history, ms)).toEqual(spike.platterAfter(history, ms));
    expect(platterAfter(histories[0] ?? [], 0)?.went).toBe("up");
    expect(platterAfter(histories[1] ?? [], 0)?.went).toBe("down");
  });

  it("gives the same nudges: motor on or off, held back, pushed, stopped, and after the slider moves", () => {
    const hand = (ms: number, own: number) => (ms > 3000 && ms < 3400 ? own * 0.8 : ms > 5000 && ms < 5300 ? own * 1.2 + (own ? 0 : 300) : own);
    const cases: { speed: (ms: number) => number; slider: (ms: number) => number | null; disturb?: number }[] = [
      { speed: (ms) => hand(ms, 2000), slider: () => 0 },
      { speed: (ms) => hand(ms, 0), slider: () => null },
      { speed: (ms) => hand(ms, ms > 4000 ? 2100 : 2000), slider: (ms) => (ms > 4000 ? 5 : 0) },
      { speed: (ms) => hand(ms, 2000), slider: (ms) => (ms > 4000 ? 5 : 0) },
      { speed: (ms) => (ms > 4000 ? 0 : 2000), slider: () => 1 },
      { speed: (ms) => (ms > 2000 ? 2000 : 0), slider: () => 1, disturb: 2000 },
    ];
    for (const { speed, slider, disturb } of cases) {
      const a = createNudgeReader();
      const b = spike.createNudgeReader();
      let disturbed = false;
      for (const { ms, ticks } of spin(speed, 0, 9000, 12)) {
        if (disturb !== undefined && !disturbed && ms >= disturb) {
          disturbed = true;
          a.disturb(ms);
          b.disturb(ms);
        }
        expect(a.update(ticks, ms, slider(ms))).toBe(b.update(ticks, ms, slider(ms)));
        expect([a.own(), a.followsSlider]).toEqual([b.own(), b.followsSlider]);
      }
    }
  });
});

describe("the tempo lesson", () => {
  it("reads the slider and picks a goal the same way", () => {
    for (const value of [0, 1, 4000, 8191, 8192, 8193, 12000, 16383]) expect(sliderPct(value)).toBe(spike.sliderPct(value));
    for (let pct = -8; pct <= 8; pct += 0.5) {
      expect(sliderPlace(pct)).toBe(spike.sliderPlace(pct));
      for (let seed = 1; seed < 20; seed++) {
        const goal = pickGoal(pct, seeded(seed * 991));
        expect(goal).toBe(spike.pickGoal(pct, seeded(seed * 991)));
        expect(Math.abs(goal - pct)).toBeGreaterThanOrEqual(2.5);
        expect(Math.abs(goal)).toBeLessThanOrEqual(6.5);
      }
    }
  });

  it("gives the same course, live words and scorecard for good, hunting, idle and random hands", () => {
    const { mine, theirs } = tempoPair();
    const rand = seeded(42);
    const hands: ((beat: number) => { slider: number; nudge: number })[] = [
      (b) => ({ slider: mine.sliderAt(b), nudge: mine.nudgedBy(b) - mine.nudgedBy(b - 0.03) }),
      () => ({ slider: 1.5, nudge: 0 }),
      (b) => ({ slider: Math.floor(b / 8) % 2 ? 1.5 : -4.5, nudge: 0 }),
      (b) => ({ slider: b < 6 ? 1.5 : -1.2, nudge: 0 }),
      (b) => ({ slider: b < 6 ? 1.5 : -1.5, nudge: 0.0004 }),
      () => ({ slider: (rand() - 0.5) * 8, nudge: (rand() - 0.5) * 0.05 }),
    ];
    for (const bpm of [100, 124]) {
      for (const hand of hands) {
        const a = createChase({ goal: -1.5, slider: 1.5 });
        const b = spike.createChase({ goal: -1.5, slider: 1.5 });
        const samples: DriftSample[] = [{ beat: 0, tempo: a.tempo(), apart: 0 }];
        for (let beat = 0.03; beat <= 64; beat += 0.03) {
          const { slider, nudge } = hand(beat);
          expect(a.step(0.03, slider, nudge)).toEqual(b.step(0.03, slider, nudge));
          const at = { tempo: a.tempo(), apart: a.apart() };
          expect(at).toEqual({ tempo: b.tempo(), apart: b.apart() });
          expect(JSON.stringify(matchNow(at, mine, bpm))).toBe(JSON.stringify(spike.matchNow(at, theirs, bpm)));
          samples.push({ beat, ...at });
        }
        const result = scoreTempo(samples, mine, bpm);
        const theirResult = spike.scoreTempo(samples, theirs, bpm);
        expect(JSON.stringify(result)).toBe(JSON.stringify(theirResult));
        expect(JSON.stringify(summarise(result, mine))).toBe(JSON.stringify(spike.summarise(theirResult, theirs)));
      }
    }
  });

  it("scores a take that ended before it began, and refuses a take of the other kind", () => {
    const { mine, theirs } = tempoPair();
    const empty = scoreTempo([], mine, 100);
    expect(JSON.stringify(empty)).toBe(JSON.stringify(spike.scoreTempo([], theirs, 100)));
    expect(JSON.stringify(summarise(empty, mine))).toBe(JSON.stringify(spike.summarise(empty, theirs)));
    expect(() => summarise(empty, pressPair("start").mine)).toThrow();
  });
});

describe("a looped track", () => {
  it("is in the same place whatever is pressed", () => {
    const rand = seeded(5);
    for (let n = 0; n < 20; n++) {
      const a = createLoopTrack();
      const b = spike.createLoopTrack();
      let time = 0;
      for (let k = 0; k < 30; k++) {
        time += rand() * 3;
        if (rand() < 0.5) {
          a.toggle(time - 0.05, time, 4);
          b.toggle(time - 0.05, time, 4);
        } else {
          a.halve(time);
          b.halve(time);
        }
        expect(a.loop()).toEqual(b.loop());
        expect(a.at(time + 0.7)).toBe(b.at(time + 0.7));
      }
    }
  });
});
