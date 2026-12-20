import { describe, expect, it } from "vitest";

import { LESSONS } from "./lessons.js";
import { scoreAttempt, summarise } from "./scratch-engine.js";
import type { FaderCal, FaderSample, Lesson, PlatterSample, ScoreResult } from "./scratch-engine.js";

/**
 * The TypeScript engine must give exactly the same scorecard as the spike's.
 *
 * This file reaches out of the app into docs/spikes/midi-probe on purpose.
 * The spike stays the developer tool for trying lessons against a real deck,
 * so its JavaScript engine and this port must not drift apart: a take scored
 * there and a take scored in the app have to read the same. Every take below
 * is scored by both and compared as JSON, key order included.
 *
 * If the spike's scoring changes on purpose, port the change into
 * `scratch-engine.ts` (and `lessons.ts`) so these pass again; do not loosen
 * the comparison.
 */

interface SpikeLesson {
  id: string;
  steps: readonly (string | { text: string })[];
  position(beat: number): number;
  velocity(beat: number): number;
  faderOpen(beat: number): boolean;
  turnarounds(): unknown;
  strokeExpect?: unknown;
  faderTargets?: unknown;
  faderTaps?: unknown;
}
interface SpikeEngine {
  scoreAttempt(samples: readonly PlatterSample[], lesson: SpikeLesson, beatMs: number, fader?: { samples: readonly FaderSample[]; cal: FaderCal } | null): unknown;
  summarise(result: unknown): unknown;
}
interface SpikeLessons {
  LESSONS: readonly SpikeLesson[];
}

// Worked out at run time, so neither TypeScript nor Vite tries to pull the spike into the app.
const spikeUrl = (name: string) => new URL(`../../../../../docs/spikes/midi-probe/${name}`, import.meta.url).href;
const engine = (await import(/* @vite-ignore */ spikeUrl("scratch-engine.js"))) as SpikeEngine;
const spike = (await import(/* @vite-ignore */ spikeUrl("lessons.js"))) as SpikeLessons;

function spikeLesson(id: string): SpikeLesson {
  const lesson = spike.LESSONS.find((l) => l.id === id);
  if (!lesson) throw new Error(`The spike has no lesson "${id}"`);
  return lesson;
}

const BPM = 90;
const beatMs = 60000 / BPM;
const STEP = 2 / beatMs; // a sample every 2 ms, as the platter sends about 500 a second

type Hand = (beat: number) => number;
interface PlayOptions {
  lateMs?: number;
  tempo?: number;
  stroke?: number;
  fader?: Hand | null;
}
interface Take {
  samples: PlatterSample[];
  faderSamples: FaderSample[];
}

/** A take played by a simulated hand, as in `scratch-engine.test.ts`. */
function play(lesson: Lesson, { lateMs = 0, tempo = 1, stroke = 1, fader = null }: PlayOptions = {}): Take {
  const samples: PlatterSample[] = [];
  const faderSamples: FaderSample[] = [];
  let lastValue: number | null = null;
  for (let beat = -0.1; beat <= lesson.beats + 0.3; beat += STEP) {
    const own = (beat - lateMs / beatMs) * tempo;
    const deg = own < 0 || own > lesson.beats ? 0 : lesson.position(own) * stroke;
    samples.push({ beat, deg: Math.round(deg * 10) / 10 });
    if (fader) {
      const value = Math.round(fader(own) * 127) / 127;
      if (value !== lastValue) faderSamples.push({ beat, value });
      lastValue = value;
    }
  }
  return { samples, faderSamples };
}

// Deck 1 is silent at the right-hand end; deck 2 at the left, with the same hand mirrored.
const DECK_1: FaderCal = { closedEnd: 1, cutIn: 0.05 };
const DECK_2: FaderCal = { closedEnd: 0, cutIn: 0.05 };
const OPEN = 0.8;
const SHUT = 1;
const mirrored =
  (hand: Hand): Hand =>
  (beat) =>
    1 - hand(beat);

/** The hand the lesson's own example has. */
const exampleHand =
  (lesson: Lesson): Hand =>
  (beat) =>
    lesson.faderOpen(beat) ? OPEN : SHUT;
/** A chirp hand: shut for a tenth of a beat before each half-beat turn. Right for the chirp, wrong for the rest. */
const chirpHand: Hand = (beat) => {
  if (beat < 0) return OPEN;
  const since = beat - Math.round(beat * 2) / 2;
  return since >= -0.1 && since < 0 ? SHUT : OPEN;
};
/** The example's hand, a fifth of a beat behind: every cut, tap and click lands late. */
const lateHand =
  (lesson: Lesson): Hand =>
  (beat) =>
    exampleHand(lesson)(beat - 0.2);
const neverMoved: Hand = () => OPEN;
const alwaysShut: Hand = () => SHUT;

const RECORD_TAKES: Record<string, PlayOptions> = {
  perfect: {},
  late80: { lateMs: 80 },
  fast: { tempo: 1.03 },
  short: { stroke: 0.8 },
  pushCentred: { lateMs: -beatMs / 4 },
};

function faderHands(lesson: Lesson): Record<string, Hand> {
  return {
    "the example's fader hand": exampleHand(lesson),
    "a chirp hand": chirpHand,
    "a late fader hand": lateHand(lesson),
    "the fader never moved": neverMoved,
    "the fader left shut": alwaysShut,
  };
}

/** Score one take with both engines and hold them to the same JSON, raw result and scorecard. */
function expectSame(lesson: Lesson, take: Take, cal: FaderCal | null): void {
  const fader = cal ? { samples: take.faderSamples, cal } : null;
  const ours = scoreAttempt(take.samples, lesson, beatMs, fader);
  const theirs = engine.scoreAttempt(take.samples, spikeLesson(lesson.id), beatMs, fader);
  expect(JSON.stringify(ours)).toBe(JSON.stringify(theirs));
  expect(JSON.stringify(summarise(ours))).toBe(JSON.stringify(engine.summarise(theirs)));
  // And as the app reads a saved take back: through JSON.
  const saved = JSON.parse(JSON.stringify(ours)) as ScoreResult;
  expect(JSON.stringify(summarise(saved))).toBe(JSON.stringify(engine.summarise(JSON.parse(JSON.stringify(theirs)))));
}

describe("the lessons agree with the spike's", () => {
  it("the same lessons in the same order", () => {
    expect(LESSONS.map((l) => l.id)).toEqual(spike.LESSONS.map((l) => l.id));
  });

  for (const lesson of LESSONS) {
    it(`${lesson.id}: the record and the fader lane follow the same curve`, () => {
      const theirs = spikeLesson(lesson.id);
      for (let i = -50; i <= (lesson.beats + 1) * 400; i++) {
        const beat = i / 400;
        expect(lesson.position(beat), `position at beat ${beat}`).toBe(theirs.position(beat));
        expect(lesson.velocity(beat), `velocity at beat ${beat}`).toBe(theirs.velocity(beat));
        expect(lesson.faderOpen(beat), `fader at beat ${beat}`).toBe(theirs.faderOpen(beat));
      }
      expect(JSON.stringify(lesson.turnarounds())).toBe(JSON.stringify(theirs.turnarounds()));
    });

    it(`${lesson.id}: the same plan for the fader and the same words`, () => {
      const theirs = spikeLesson(lesson.id);
      expect(JSON.stringify(lesson.strokeExpect)).toBe(JSON.stringify(theirs.strokeExpect));
      expect(JSON.stringify(lesson.faderTargets)).toBe(JSON.stringify(theirs.faderTargets));
      expect(JSON.stringify(lesson.faderTaps)).toBe(JSON.stringify(theirs.faderTaps));
      // Everything but what the lesson points at: the port names roles where the spike names its picture's parts.
      const words = (l: object) => {
        const { steps: _steps, highlight: _highlight, ...rest } = l as Record<string, unknown>;
        return JSON.stringify(rest);
      };
      expect(words(lesson)).toBe(words(theirs));
      expect(lesson.steps.map((s) => s.text)).toEqual(theirs.steps.map((s) => (typeof s === "string" ? s : s.text)));
    });
  }
});

describe("the same scorecard as the spike's engine", () => {
  for (const lesson of LESSONS) {
    describe(lesson.name, () => {
      if (!lesson.fader) {
        for (const [name, opts] of Object.entries(RECORD_TAKES)) {
          it(`${lesson.id} ${name}: same scorecard as the spike's engine`, () => {
            expectSame(lesson, play(lesson, opts), null);
          });
        }
        it(`${lesson.id} with a fader recorded anyway: same scorecard as the spike's engine`, () => {
          // The page records the crossfader in every lesson; one without a lane must ignore it.
          expectSame(lesson, play(lesson, { fader: chirpHand }), DECK_1);
        });
        return;
      }
      for (const [name, opts] of Object.entries(RECORD_TAKES)) {
        it(`${lesson.id} ${name}, the example's fader hand: same scorecard as the spike's engine`, () => {
          expectSame(lesson, play(lesson, { ...opts, fader: exampleHand(lesson) }), DECK_1);
        });
      }
      for (const [name, hand] of Object.entries(faderHands(lesson))) {
        it(`${lesson.id}, ${name}, deck 1: same scorecard as the spike's engine`, () => {
          expectSame(lesson, play(lesson, { fader: hand }), DECK_1);
        });
        it(`${lesson.id}, ${name}, deck 2 mirrored: same scorecard as the spike's engine`, () => {
          expectSame(lesson, play(lesson, { fader: mirrored(hand) }), DECK_2);
        });
      }
      it(`${lesson.id} with no fader recorded: same scorecard as the spike's engine`, () => {
        expectSame(lesson, play(lesson), null);
      });
      it(`${lesson.id} with a guessed cut-in past where the hand opens: same scorecard as the spike's engine`, () => {
        expectSame(lesson, play(lesson, { fader: exampleHand(lesson) }), { closedEnd: 1, cutIn: 0.25, guess: true });
      });
    });
  }

  it("no scratch at all: same scorecard as the spike's engine", () => {
    const lesson = LESSONS[0]!;
    const still: PlatterSample[] = [];
    for (let beat = -0.1; beat <= lesson.beats + 0.3; beat += STEP) still.push({ beat, deg: 0 });
    expectSame(lesson, { samples: still, faderSamples: [] }, null);
  });

  it("pulled back first: same scorecard as the spike's engine", () => {
    const lesson = LESSONS[0]!;
    const take = play(lesson);
    expectSame(lesson, { samples: take.samples.map((s) => ({ beat: s.beat, deg: -s.deg })), faderSamples: [] }, null);
  });

  it("an old-shape chirp result: same scorecard as the spike's engine", () => {
    // A chirp take saved before the fader styles existed: { chirps, heard, shut, ... } and no style.
    const lesson = LESSONS.find((l) => l.id === "chirp")!;
    const take = play(lesson, { fader: chirpHand });
    const result = scoreAttempt(take.samples, lesson, beatMs, { samples: take.faderSamples, cal: DECK_1 });
    const old: ScoreResult = {
      ...result,
      fader: { cal: DECK_1, expected: 16, strokes: 16, heard: 16, shut: 12, chirps: 12, stayedShut: 0, cutMs: -60, reopenMs: 5, idealCutMs: -66, idealReopenMs: 0, moved: true },
    };
    expect(JSON.stringify(summarise(old))).toBe(JSON.stringify(engine.summarise(old)));
  });
});
