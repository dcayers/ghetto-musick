import { describe, expect, it } from "vitest";

import { LESSONS } from "./lessons.js";
import { hand, messyLanes, messyScratch } from "./messy-hands.js";
import type { Hand } from "./messy-hands.js";
import { DEGREES_PER_SECOND_AT_33, scoreAttempt, summarise } from "./scratch-engine.js";
import type { ScoreResult } from "./scratch-engine.js";
import { otherSide, scoreTransition, spinExample, summariseTransition } from "./transition-engine.js";
import type { ButtonKey, PlatterKey, PressSample, TakeEvents, TakeLanes, Transition, TurnSample } from "./transition-engine.js";
import { TRANSITIONS } from "./transitions.js";

/**
 * Messy takes, scored by the app's engines and the spike's.
 *
 * `spike-parity.test.ts` and `transition-parity.test.ts` play a handful of
 * named mistakes. The advice has many branches (a short pull, clicks that run
 * together, the wrong deck's button), so here each lesson is also played by a
 * careless hand whose mistakes come from a seeded random number: the same
 * takes every run. Both engines must give the same result and the same words.
 */

// Worked out at run time, so neither TypeScript nor Vite tries to pull the spike into the app.
const spikeUrl = (name: string) => new URL(`../../../../../docs/spikes/midi-probe/${name}`, import.meta.url).href;
const load = async <T>(name: string): Promise<T> => (await import(/* @vite-ignore */ spikeUrl(name))) as T;

type Scored = (...args: unknown[]) => unknown;
const scratch = await load<{ scoreAttempt: Scored; summarise: Scored }>("scratch-engine.js");
const { LESSONS: spikeLessons } = await load<{ LESSONS: readonly { id: string }[] }>("lessons.js");
const blend = await load<{ scoreTransition: Scored; summariseTransition: Scored }>("transition-engine.js");
const { TRANSITIONS: spikeTransitions } = await load<{ TRANSITIONS: readonly { id: string }[] }>("transitions.js");

const TAKES = 60;

const byId = (lessons: readonly { id: string }[], id: string) => {
  const found = lessons.find((l) => l.id === id);
  if (!found) throw new Error(`The spike has no lesson "${id}"`);
  return found;
};

/* ---------------------------------------------------------- the scratches -- */

describe("messy scratches score the same as in the spike", () => {
  LESSONS.forEach((lesson, n) => {
    it(`${lesson.name}: ${TAKES} careless takes`, () => {
      const focuses = new Set<string>();
      for (let i = 0; i < TAKES; i++) {
        const h = hand(n * 1000 + i);
        const beatMs = 60000 / [60, 75, 90][i % 3]!;
        const { samples, faderSamples, cal } = messyScratch(lesson, h, beatMs);
        const fader = lesson.fader ? { samples: faderSamples, cal } : null;
        const ours = scoreAttempt(samples, lesson, beatMs, fader);
        const theirs = scratch.scoreAttempt(samples, byId(spikeLessons, lesson.id), beatMs, fader);
        expect(JSON.stringify(ours), `take ${i}`).toBe(JSON.stringify(theirs));
        const read = summarise(JSON.parse(JSON.stringify(ours)) as ScoreResult);
        expect(JSON.stringify(read), `take ${i}`).toBe(JSON.stringify(scratch.summarise(theirs)));
        focuses.add(read.focus);
      }
      // The takes are only worth playing if they go wrong in different ways.
      expect(focuses.size).toBeGreaterThan(4);
    });
  });
});

/* -------------------------------------------------------- the transitions -- */

function messyTransition(lesson: Transition, h: Hand, bpm: number): { lanes: TakeLanes; events: TakeEvents } {
  const lanes = messyLanes(lesson, h);

  const presses: PressSample[] = [];
  for (const p of lesson.presses ?? []) {
    if (h.chance(0.15)) continue;
    const control: ButtonKey = h.chance(0.12) ? otherSide(p.control) : p.control;
    const beat = p.at + h.between(-3, 3) * h.next();
    const lit = control.endsWith(".paddle") && p.on ? { lit: h.chance(0.3) ? [] : h.chance(0.2) ? null : [2] } : {};
    presses.push({ beat, control, on: p.on, ...lit });
    if (!control.endsWith(".paddle")) presses.push({ beat: beat + 0.1, control, on: false });
    if (h.chance(0.15)) presses.push({ beat: beat + 0.5, control, on: true }, { beat: beat + 0.6, control, on: false });
  }
  const first = lesson.presses?.[0];
  if (first && h.chance(0.15)) presses.push({ beat: -4, control: first.control, on: true, seed: true });
  presses.sort((a, b) => a.beat - b.beat);

  const platters: Partial<Record<PlatterKey, TurnSample[]>> = {};
  for (const spin of lesson.spins ?? []) {
    const late = h.between(-1.5, 1.5) * h.next();
    const pull = h.chance(0.15) ? 0 : h.between(0.1, 1.6);
    const turning = h.chance(0.7);
    const samples: TurnSample[] = [];
    for (let b = 0; b <= lesson.beats; b += 0.01) {
      const forward = turning ? Math.min(b, spin.from + late) * (60 / bpm) * DEGREES_PER_SECOND_AT_33 : 0;
      samples.push({ beat: b, deg: Math.round((forward - spinExample(spin, b - late) * pull) * 10) / 10 });
    }
    platters[spin.control] = samples;
  }
  return { lanes, events: { presses, platters, cutIn: { out: h.between(0.02, 0.2), in: h.between(0.02, 0.2) } } };
}

describe("messy transitions score the same as in the spike", () => {
  TRANSITIONS.forEach((lesson, n) => {
    it(`${lesson.name}: ${TAKES} careless takes`, () => {
      const focuses = new Set<string>();
      for (let i = 0; i < TAKES; i++) {
        const bpm = i % 2 ? 124 : 100;
        const { lanes, events } = messyTransition(lesson, hand(n * 1000 + i), bpm);
        const theirLesson = byId(spikeTransitions, lesson.id);
        const ours = scoreTransition(lanes, lesson, bpm, events);
        const theirs = blend.scoreTransition(lanes, theirLesson, bpm, events);
        expect(JSON.stringify(ours), `take ${i}`).toBe(JSON.stringify(theirs));
        const read = summariseTransition(ours, lesson);
        expect(JSON.stringify(read), `take ${i}`).toBe(JSON.stringify(blend.summariseTransition(theirs, theirLesson)));
        focuses.add(read.focus);
      }
      expect(focuses.size).toBeGreaterThan(4);
    });
  });
});
