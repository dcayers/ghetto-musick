import { describe, expect, it } from "vitest";

import { resolveBlend } from "./deck-profile.js";
import { RANE_ONE } from "./decks/rane-one.js";
import { eqDb, faderGain, filterSetting, makeLoop } from "./loops.js";
import { EQ_CENTRE, RATINGS, laneRole, scoreTransition, summariseTransition } from "./transition-engine.js";
import type { LaneKey, LaneSample, Side, TakeLanes, Transition, TransitionResult } from "./transition-engine.js";
import { TRANSITIONS, transitionById } from "./transitions.js";

/**
 * The TypeScript transition engine must give exactly the same scorecard as
 * the spike's, as `spike-parity.test.ts` holds the scratch engine to.
 *
 * This file reaches out of the app into docs/spikes/midi-probe on purpose.
 * The spike stays the developer tool for trying lessons against a real
 * mixer, so its JavaScript engine and this port must not drift apart. Every
 * take below is scored by both and compared as JSON, key order included.
 *
 * If the spike's scoring or lessons change on purpose, port the change into
 * `transition-engine.ts` and `transitions.ts` so these pass again; do not
 * loosen the comparison.
 */

interface SpikeTarget {
  lane?: string;
  part?: string;
  at: number;
  within: number;
  hint: string;
}
interface SpikeLesson {
  id: string;
  beats: number;
  laneKeys: readonly string[];
  steps: readonly { text: string; targets?: readonly SpikeTarget[]; during?: readonly [number, number] }[];
  highlight: readonly string[];
  at(lane: string, beat: number): number;
  startAt(lane: string): number;
  stepAt(beat: number): number;
}
interface SpikeEngine {
  EQ_CENTRE: number;
  RATINGS: readonly string[];
  controlFor(lane: string, outChannel: number): string;
  scoreTransition(lanes: TakeLanes, lesson: SpikeLesson, bpm: number): unknown;
  summariseTransition(result: unknown, lesson: SpikeLesson): unknown;
}
interface SpikeLoops {
  makeLoop(sampleRate: number, bpm: number, which: string): Float32Array;
  faderGain(place: number): number;
  eqDb(place: number, centre: number): number;
  filterSetting(place: number, centre: number): { type: string; frequency: number };
}

// Worked out at run time, so neither TypeScript nor Vite tries to pull the spike into the app.
const spikeUrl = (name: string) => new URL(`../../../../../docs/spikes/midi-probe/${name}`, import.meta.url).href;
const engine = (await import(/* @vite-ignore */ spikeUrl("transition-engine.js"))) as SpikeEngine;
const spike = (await import(/* @vite-ignore */ spikeUrl("transitions.js"))) as { TRANSITIONS: readonly SpikeLesson[] };
const spikeLoops = (await import(/* @vite-ignore */ spikeUrl("loops.js"))) as SpikeLoops;

function spikeLesson(id: string): SpikeLesson {
  const lesson = spike.TRANSITIONS.find((l) => l.id === id);
  if (!lesson) throw new Error(`The spike has no transition lesson "${id}"`);
  return lesson;
}
function lessonOf(id: string): Transition {
  const lesson = transitionById(id);
  if (!lesson) throw new Error(`No transition lesson "${id}"`);
  return lesson;
}

type Hand = (beat: number) => number;
type Hands = Partial<Record<LaneKey, Hand>>;

/**
 * A take by a simulated hand, as the spike's own checks play one: each lane
 * is the example's, changed by `hands[lane]` if given, sampled every 5 ms and
 * sent only when its 7-bit value changes, as the mixer does. `twitch` adds
 * the resting faders' one-step wobble every couple of beats.
 */
function play(lesson: Transition, hands: Hands = {}, { bpm = 120, twitch = false }: { bpm?: number; twitch?: boolean } = {}): Record<string, LaneSample[]> {
  const step = 5 / (60000 / bpm);
  const lanes: Record<string, LaneSample[]> = {};
  for (const key of lesson.laneKeys) {
    const hand = hands[key] ?? ((b: number) => lesson.at(key, b));
    const samples: LaneSample[] = [];
    let last: number | null = null;
    for (let beat = -4; beat <= lesson.beats + 0.3; beat += step) {
      let value = Math.round(Math.min(1, Math.max(0, hand(beat))) * 127) / 127;
      if (twitch && Math.floor(beat) % 3 === 0 && beat % 1 < 0.05) value = Math.min(1, value + 1 / 127);
      // The first is where the page last saw the control, as the page seeds a take.
      if (value !== last) samples.push(samples.length ? { beat, value } : { beat, value, seed: true });
      last = value;
    }
    lanes[key] = samples;
  }
  return lanes;
}

const shift =
  (lesson: Transition, key: LaneKey, by: number): Hand =>
  (b) =>
    lesson.at(key, b - by);

/** Score one take with both engines and hold them to the same JSON, raw result and scorecard. */
function expectSame(lesson: Transition, lanes: TakeLanes, bpm: number): TransitionResult {
  const theirLesson = spikeLesson(lesson.id);
  const ours = scoreTransition(lanes, lesson, bpm);
  const theirs = engine.scoreTransition(lanes, theirLesson, bpm);
  expect(JSON.stringify(ours)).toBe(JSON.stringify(theirs));
  expect(JSON.stringify(summariseTransition(ours, lesson))).toBe(JSON.stringify(engine.summariseTransition(theirs, theirLesson)));
  // And as the app reads a saved take back: through JSON.
  const saved = JSON.parse(JSON.stringify(ours)) as TransitionResult;
  expect(JSON.stringify(summariseTransition(saved, lesson))).toBe(
    JSON.stringify(engine.summariseTransition(JSON.parse(JSON.stringify(theirs)), theirLesson)),
  );
  return ours;
}

/** Hands that apply to any lesson: all have the faders. Those for the bass swap are left out where there is none. */
function commonTakes(lesson: Transition): Record<string, Hands> {
  const still: Hands = {};
  for (const key of lesson.laneKeys) still[key] = () => lesson.startAt(key);
  const lastQuarter = lesson.beats * 0.75;
  const takes: Record<string, Hands> = {
    "the example": {},
    "the swap 2 beats late": { "out.low": shift(lesson, "out.low", 2), "in.low": shift(lesson, "in.low", 2) },
    "the swap 1.5 beats late, on the edge of close": { "out.low": shift(lesson, "out.low", 1.5), "in.low": shift(lesson, "in.low", 1.5) },
    "the swap 1.09 beats early": { "out.low": shift(lesson, "out.low", -1.09), "in.low": shift(lesson, "in.low", -1.09) },
    "the swap half a beat late": { "out.low": shift(lesson, "out.low", 0.5), "in.low": shift(lesson, "in.low", 0.5) },
    "the incoming bass before the outgoing": { "out.low": shift(lesson, "out.low", 1), "in.low": shift(lesson, "in.low", -1) },
    "a gap with no bass": { "out.low": shift(lesson, "out.low", -1), "in.low": shift(lesson, "in.low", 1) },
    "only the outgoing bass swapped": { "in.low": () => lesson.startAt("in.low") },
    "the incoming fader left up from the start": { "in.fader": () => 1 },
    "the outgoing fader stopped halfway": { "out.fader": (b) => Math.max(0.5, lesson.at("out.fader", b)) },
    "the incoming fader rushed up in 2 beats": { "in.fader": (b) => Math.min(1, Math.max(0, (b - 7) / 2)) },
    "the incoming fader 3 beats late": { "in.fader": shift(lesson, "in.fader", 3) },
    "the incoming fader 7 beats late": { "in.fader": shift(lesson, "in.fader", 7) },
    "the outgoing fader 5 beats early": { "out.fader": shift(lesson, "out.fader", -5) },
    "the outgoing fader down in half the time": { "out.fader": (b) => Math.min(1, Math.max(0, 1 - (b - lastQuarter) / (lesson.beats / 8))) },
    "nothing moved": still,
  };
  return Object.fromEntries(Object.entries(takes).filter(([, hands]) => Object.keys(hands).every((key) => lesson.laneKeys.includes(key as LaneKey))));
}

describe("the transition lessons agree with the spike's", () => {
  it("the same lessons in the same order", () => {
    expect(TRANSITIONS.map((l) => l.id)).toEqual(spike.TRANSITIONS.map((l) => l.id));
  });

  it("the same centre for an EQ and the same words for a rating", () => {
    expect(EQ_CENTRE).toBe(engine.EQ_CENTRE);
    expect([...RATINGS]).toEqual([...engine.RATINGS]);
  });

  for (const lesson of TRANSITIONS) {
    it(`${lesson.id}: every lane follows the same example`, () => {
      const theirs = spikeLesson(lesson.id);
      expect(lesson.laneKeys).toEqual(theirs.laneKeys);
      for (const key of lesson.laneKeys) {
        expect(lesson.startAt(key)).toBe(theirs.startAt(key));
        for (let i = -40; i <= (lesson.beats + 2) * 16; i++) {
          const beat = i / 16;
          expect(lesson.at(key, beat), `${key} at beat ${beat}`).toBe(theirs.at(key, beat));
        }
      }
      for (let beat = -8; beat <= lesson.beats + 4; beat += 0.5) {
        expect(lesson.stepAt(beat), `step at beat ${beat}`).toBe(theirs.stepAt(beat));
      }
    });

    it(`${lesson.id}: the same moves, bands and words`, () => {
      const theirs = spikeLesson(lesson.id);
      // Everything but what the lesson points at: the port names roles where the spike names its picture's parts.
      const words = (l: object) => {
        const { steps: _steps, highlight: _highlight, ...rest } = l as Record<string, unknown>;
        return JSON.stringify(rest);
      };
      expect(words(lesson)).toBe(words(theirs));
      // The spike's "mixer.crossfader" is a part of its picture; here it is the crossfader's role.
      const control = (name: string | undefined) => (name === "mixer.crossfader" ? "crossfader" : name);
      expect(lesson.steps.map((s) => ({ text: s.text, during: s.during, targets: s.targets }))).toEqual(
        theirs.steps.map((s) => ({
          text: s.text,
          during: s.during,
          targets: s.targets?.map((t) => ({ control: control(t.lane ?? t.part), at: t.at, within: t.within, hint: t.hint })),
        })),
      );
      expect(lesson.highlight).toEqual(theirs.highlight.map(control));
    });

    it(`${lesson.id}: each lane's role resolves to the control the spike reads`, () => {
      // The spike says which channel a lane is on; the deck profile says which control plays the role.
      for (const outDeck of ["1", "2"]) {
        const blend = resolveBlend(RANE_ONE, outDeck);
        for (const key of lesson.laneKeys) {
          const { side, role } = laneRole(key);
          expect(blend[side][role].controlId, `${key} with deck ${outDeck} going out`).toBe(engine.controlFor(key, Number(outDeck)));
        }
      }
    });
  }
});

describe("the same scorecard as the spike's transition engine", () => {
  for (const lesson of TRANSITIONS) {
    describe(lesson.name, () => {
      for (const [name, hands] of Object.entries(commonTakes(lesson))) {
        for (const bpm of [100, 124]) {
          it(`${lesson.id}, ${name}, at ${bpm}: same scorecard as the spike's engine`, () => {
            expectSame(lesson, play(lesson, hands, { bpm }), bpm);
          });
        }
      }
      it(`${lesson.id}, resting faders twitching a step: same scorecard as the spike's engine`, () => {
        expectSame(lesson, play(lesson, {}, { bpm: 124, twitch: true }), 124);
      });
      it(`${lesson.id}, no messages at all: same scorecard as the spike's engine`, () => {
        expectSame(lesson, {}, 100);
      });
      it(`${lesson.id}, only one lane ever reported: same scorecard as the spike's engine`, () => {
        const { "in.fader": only = [] } = play(lesson);
        expectSame(lesson, { "in.fader": only }, 100);
      });
      it(`${lesson.id}, no seeds, as when no control had moved before the take: same scorecard as the spike's engine`, () => {
        const lanes = play(lesson);
        const unseeded = Object.fromEntries(Object.entries(lanes).map(([key, samples]) => [key, samples.slice(1)]));
        expectSame(lesson, unseeded, 100);
      });
    });
  }

  describe("the long blend's high EQs", () => {
    const long = lessonOf("long-blend");
    const takes: Record<string, Hands> = {
      "incoming highs never brought in": { "in.high": () => long.startAt("in.high") },
      "incoming highs left in from the start": { "in.high": () => EQ_CENTRE },
      "outgoing highs 5 beats late": { "out.high": shift(long, "out.high", 5) },
      "outgoing highs 8 beats late": { "out.high": shift(long, "out.high", 8) },
      "outgoing highs turned past the middle and back": { "out.high": (b) => (b < 70 ? Math.min(1, EQ_CENTRE + b / 140) : long.at("out.high", b)) },
    };
    for (const [name, hands] of Object.entries(takes)) {
      it(`${name}: same scorecard as the spike's engine`, () => {
        expectSame(long, play(long, hands, { bpm: 124 }), 124);
      });
    }
    it("a 16-bar blend played into the long blend: same scorecard as the spike's engine", () => {
      const result = expectSame(long, play(lessonOf("blend")), 120);
      expect(summariseTransition(result, long).complete).toBe(false);
    });
  });

  describe("the filter sweep's filters", () => {
    const sweep = lessonOf("filter-sweep");
    const swept = (from: number, beats: number, to: number): Hand => (b) => EQ_CENTRE + (to - EQ_CENTRE) * Math.min(1, Math.max(0, (b - from) / beats));
    const takes: Record<string, { hands: Hands; complete: boolean; focus: RegExp }> = {
      "outgoing filter never turned": { hands: { "out.filter": () => EQ_CENTRE }, complete: false, focus: /outgoing filter from the middle all the way right/ },
      "incoming filter left at the middle from the start": { hands: { "in.filter": () => EQ_CENTRE }, complete: false, focus: /Start with the incoming filter all the way right/ },
      "incoming filter 5 beats behind": { hands: { "in.filter": shift(sweep, "in.filter", 5) }, complete: true, focus: /same moment as the outgoing one/ },
      "outgoing filter 7 beats late": { hands: { "out.filter": shift(sweep, "out.filter", 7) }, complete: false, focus: /outgoing filter right as bar 5 begins/ },
      "outgoing filter swept in 4 bars": { hands: { "out.filter": swept(24, 16, 1) }, complete: true, focus: /all eight bars/ },
      "outgoing filter stopped halfway": { hands: { "out.filter": (b) => Math.min(0.76, sweep.at("out.filter", b)) }, complete: false, focus: /all the way right by the end of bar 12/ },
      "outgoing filter turned left instead": { hands: { "out.filter": swept(16, 32, 0) }, complete: false, focus: /all the way right/ },
    };
    for (const [name, { hands, complete, focus }] of Object.entries(takes)) {
      it(`${name}: same scorecard as the spike's engine, and the advice that fits`, () => {
        const summary = summariseTransition(expectSame(sweep, play(sweep, hands, { bpm: 124 }), 124), sweep);
        expect(summary.complete).toBe(complete);
        expect(summary.focus).toMatch(focus);
      });
    }
    it("a blend played into the filter sweep: same scorecard as the spike's engine", () => {
      const result = expectSame(sweep, play(lessonOf("blend")), 120);
      expect(summariseTransition(result, sweep).complete).toBe(false);
    });
  });
});

describe("the first take played on the real mixer", () => {
  // Read from the spike's page after one real blend on the Rane One, in beats
  // against the example: incoming fader halfway +0.97, the bass swap -1.09 with
  // the two knobs within 0.05 of each other, outgoing fader halfway -0.77.
  const blend = lessonOf("blend");
  const realTake: Hands = {
    "in.fader": shift(blend, "in.fader", 0.97),
    "out.low": shift(blend, "out.low", -1.115),
    "in.low": shift(blend, "in.low", -1.065),
    "out.fader": shift(blend, "out.fader", -0.77),
  };
  const stat = (result: TransitionResult, lesson: Transition, key: string) => summariseTransition(result, lesson).stats.find((s) => s.key === key);

  it("scores as the spike scores it, with the numbers the page showed", () => {
    const result = expectSame(blend, play(blend, realTake, { bpm: 100 }), 100);
    const move = (key: string) => result.moves.find((m) => m.key === key);
    expect(move("inFader")?.halfOffset).toBeCloseTo(0.97, 1);
    expect(move("outFader")?.halfOffset).toBeCloseTo(-0.77, 1);
    expect(result.pairs[0]?.offset).toBeCloseTo(-1.09, 1);
    expect(Math.abs(result.pairs[0]?.overlap ?? 1)).toBeLessThanOrEqual(0.06);
  });

  it("is complete: the swap a beat early is close enough, and every fade was close", () => {
    const result = scoreTransition(play(blend, realTake, { bpm: 100 }), blend, 100);
    const summary = summariseTransition(result, blend);
    expect(summary.complete).toBe(true);
    expect(summary.headline).toBe("Complete: every move landed close to the example.");
    expect(summary.stats.filter((s) => s.counts !== false).every((s) => !s.missing && s.rating <= 1)).toBe(true);
  });

  it("still reports the real offset, and the swap is the one thing to work on", () => {
    const result = scoreTransition(play(blend, realTake, { bpm: 100 }), blend, 100);
    const summary = summariseTransition(result, blend);
    expect(stat(result, blend, "swapTiming")).toMatchObject({ value: "1 beat early", rating: 1 });
    expect(stat(result, blend, "swapOverlap")).toMatchObject({ value: "together", rating: 0 });
    expect(stat(result, blend, "inFaderTiming")).toMatchObject({ value: "on time", rating: 0 });
    expect(summary.focus).toBe(blend.advice.swap?.early);
    expect(summary.focus).toMatch(/Wait for the first beat of bar 9/);
  });

  it("was held back only by the swap's old close band of 1 beat", () => {
    const tighter: Transition = { ...blend, bands: { ...blend.bands, swap: [0.5, 1] } };
    const result = scoreTransition(play(blend, realTake, { bpm: 100 }), tighter, 100);
    expect(summariseTransition(result, tighter).complete).toBe(false);
    expect(stat(result, tighter, "swapTiming")).toMatchObject({ value: "1 beat early", rating: 2 });
  });
});

describe("the practice tracks and the page's mixer agree with the spike's", () => {
  const sides: readonly Side[] = ["out", "in"];
  for (const side of sides) {
    for (const [sampleRate, bpm] of [
      [48000, 100],
      [44100, 124],
    ] as const) {
      it(`the "${side}" loop at ${bpm} and ${sampleRate} Hz is the same samples`, () => {
        const ours = makeLoop(sampleRate, bpm, side);
        const theirs = spikeLoops.makeLoop(sampleRate, bpm, side);
        expect(ours.length).toBe(theirs.length);
        let differing = 0;
        for (let i = 0; i < ours.length; i++) if (ours[i] !== theirs[i]) differing++;
        expect(differing).toBe(0);
      });
    }
  }

  it("the same fader curve, EQ shelf and filter", () => {
    for (let i = -10; i <= 137; i++) {
      const at = i / 127;
      expect(faderGain(at)).toBe(spikeLoops.faderGain(at));
      expect(eqDb(at, EQ_CENTRE)).toBe(spikeLoops.eqDb(at, EQ_CENTRE));
      expect(filterSetting(at, EQ_CENTRE)).toEqual(spikeLoops.filterSetting(at, EQ_CENTRE));
    }
  });
});
