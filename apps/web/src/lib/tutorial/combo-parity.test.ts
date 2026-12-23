import { describe, expect, it } from "vitest";

import * as combo from "./combo-engine.js";
import type { Chain, Recipe, Routine } from "./combo-engine.js";
import { CHAINS, EXAMPLE_RECIPES, ROUTINES, SHORTEST } from "./combo-lessons.js";
import { LESSONS, lessonById } from "./lessons.js";
import { hand, messyLanes, messyScratch } from "./messy-hands.js";
import type { LaneKey, LaneSample } from "./transition-engine.js";
import { TRANSITIONS } from "./transitions.js";

/**
 * Holds the "put it together" lessons to the spike's, as
 * `transition-parity.test.ts` holds the transitions: the same lessons, and for
 * the same take the same numbers and the same words.
 *
 * This file reaches out of the app into docs/spikes/midi-probe on purpose. If
 * the spike's scoring or lessons change on purpose, port the change into
 * `combo-engine.ts` and `combo-lessons.ts`; do not loosen this test.
 */

interface SpikeTarget {
  lane?: string;
  part?: string;
  at: number | string;
}
interface SpikeRun {
  id: string;
  steps: readonly { text: string; targets?: readonly SpikeTarget[] }[];
}
type Fn = (...args: unknown[]) => unknown;
interface SpikeEngine {
  scoreRoutine: Fn;
  summariseRoutine: Fn;
  scoreChain: Fn;
  summariseChain: Fn;
  defineRoutine: (...args: unknown[]) => SpikeRun;
  defineChain: (...args: unknown[]) => SpikeRun;
  lessonFromRecipe: (...args: unknown[]) => combo.RecipeLesson;
  recipeFromAddress: Fn;
  recipeToAddress: Fn;
  durationText: Fn;
}

// Worked out at run time, so neither TypeScript nor Vite tries to pull the spike into the app.
const spikeUrl = (name: string) => new URL(`../../../../../docs/spikes/midi-probe/${name}`, import.meta.url).href;
const load = async <T>(name: string): Promise<T> => (await import(/* @vite-ignore */ spikeUrl(name))) as T;
const engine = await load<SpikeEngine>("combo-engine.js");
const spike = await load<{ ROUTINES: readonly SpikeRun[]; CHAINS: readonly SpikeRun[]; SHORTEST: unknown; EXAMPLE_RECIPES: unknown }>("combo-lessons.js");
const spikeScratches = await load<{ lessonById: (id: string) => unknown }>("lessons.js");
const spikeBlends = await load<{ TRANSITIONS: readonly unknown[] }>("transitions.js");

const json = (x: unknown) => JSON.stringify(x);
const at = <T>(list: readonly T[], i: number): T => {
  const found = list[i];
  if (found === undefined) throw new Error(`The spike has nothing at ${i}`);
  return found;
};

/** The parts of a lesson that are data, with its targets named the way the app names them. */
const ROLES: Readonly<Record<string, string>> = { "mixer.crossfader": "crossfader" };
const nameOf = (t: object): unknown => {
  const { lane, part, role, control, ...rest } = t as Record<string, string>;
  const name = lane ?? part ?? role ?? control ?? "";
  return { name: ROLES[name] ?? name, ...rest };
};
const plain = (run: object): unknown =>
  JSON.parse(
    JSON.stringify(run, (key, value: unknown) => {
      if (key === "highlight") return undefined;
      // A step given as plain text is `{ text }` in the app.
      if (key === "steps" && Array.isArray(value)) return value.map((s: unknown) => (typeof s === "string" ? { text: s } : s));
      return key === "targets" && Array.isArray(value) ? value.map((t) => nameOf(t as object)) : value;
    }),
  );

/** What the page shows of a summary: the spike's one-transition summary also carries its lesson's own fields. */
const shown = (summary: unknown) => {
  const { complete, headline, focus, worst, sections, columns, unseen } = summary as combo.ComboSummary;
  return json({ complete, headline, focus, worst, sections, columns, unseen });
};

const TAKES = 80;

describe("the put-it-together lessons agree with the spike's", () => {
  it("the same routines, chains and example recipes, with the same words", () => {
    expect(ROUTINES.map(plain)).toEqual(spike.ROUTINES.map(plain));
    expect(CHAINS.map(plain)).toEqual(spike.CHAINS.map(plain));
    expect(json(SHORTEST)).toBe(json(spike.SHORTEST));
    expect(json(EXAMPLE_RECIPES)).toBe(json(spike.EXAMPLE_RECIPES));
  });

  it("the same example at every moment", () => {
    const routines = spike.ROUTINES as unknown as readonly Routine[];
    ROUTINES.forEach((r, i) => {
      for (let b = -1; b <= r.beats + 1; b += 0.03) {
        expect([r.position(b), r.velocity(b), r.faderOpen(b)]).toEqual([at(routines, i).position(b), at(routines, i).velocity(b), at(routines, i).faderOpen(b)]);
      }
    });
    const chains = spike.CHAINS as unknown as readonly Chain[];
    CHAINS.forEach((c, i) => {
      for (let b = -4; b <= c.beats + 1; b += 0.25) {
        for (const lane of c.laneKeys) expect(c.at(lane, b)).toBe(at(chains, i).at(lane, b));
        if (b < 0) continue; // the count-in, which is in no piece
        expect(json(c.whereAt(b).gap ? ["gap", c.whereAt(b).beat] : ["leg", c.whereAt(b).beat])).toBe(
          json(at(chains, i).whereAt(b).gap ? ["gap", at(chains, i).whereAt(b).beat] : ["leg", at(chains, i).whereAt(b).beat]),
        );
      }
    });
  });

  // Every scratch as a part of a routine, the ones no lesson uses yet included.
  const everyScratch = LESSONS.map((l) => ({ id: `all-${l.id}`, number: 0, name: "All", blurb: "", nextStep: "Next.", parts: [{ lesson: "baby", bars: 1 }, { lesson: l.id, bars: 2 }, { lesson: "chirp", bars: 1 }] }));
  const routines: [Routine, SpikeRun][] = [
    ...ROUTINES.map((r, i): [Routine, SpikeRun] => [r, at(spike.ROUTINES, i)]),
    ...everyScratch.map((spec): [Routine, SpikeRun] => [combo.defineRoutine(spec, lessonById), engine.defineRoutine(spec, spikeScratches.lessonById)]),
  ];
  routines.forEach(([routine, theirs], n) => {
    it(`${routine.id}: ${TAKES} careless takes`, () => {
      expect(plain(routine)).toEqual(plain(theirs));
      const kinds = new Set<string>();
      for (let i = 0; i < TAKES; i++) {
        const h = hand(9000 + n * 100 + i);
        const beatMs = 60000 / [60, 75, 90][i % 3]!;
        const { samples, faderSamples, cal } = messyScratch({ ...routine, strokeDegrees: 90 }, h, beatMs);
        const taken = h.chance(0.05) ? [] : samples;
        const ours = combo.scoreRoutine(taken, routine, beatMs, { samples: faderSamples, cal });
        const spiked = engine.scoreRoutine(taken, theirs, beatMs, { samples: faderSamples, cal });
        expect(json(ours), `take ${i}`).toBe(json(spiked));
        const read = combo.summariseRoutine(ours, routine);
        expect(shown(read), `take ${i}`).toBe(shown(engine.summariseRoutine(spiked, theirs)));
        kinds.add(read.focus);
      }
      expect(kinds.size).toBeGreaterThan(4);
    });
  });

  CHAINS.forEach((chain, n) => {
    it(`${chain.id}: ${TAKES} careless takes`, () => {
      const theirs = at(spike.CHAINS, n);
      const kinds = new Set<string>();
      for (let i = 0; i < TAKES; i++) {
        const h = hand(20000 + n * 100 + i);
        const lanes: Partial<Record<LaneKey, LaneSample[]>> = messyLanes(chain, h);
        // Some takes only get one thing wrong, so the later advice is reached too.
        if (i % 2) for (const lane of chain.laneKeys) if (h.chance(0.8)) lanes[lane] = exampleLane(chain, lane, h.between(-0.4, 0.4));
        // A knob nudged between the two transitions, and left there.
        const nudged = at(chain.laneKeys, Math.floor(h.between(0, chain.laneKeys.length)));
        const gap = at(chain.gaps, 0);
        if (h.chance(0.3)) lanes[nudged] = [...(lanes[nudged] ?? []).filter((s) => s.beat < gap.from), { beat: gap.from + 2, value: h.next() }];
        if (h.chance(0.1)) lanes[at(chain.laneKeys, 0)] = [];
        const ours = combo.scoreChain(lanes, chain, 124);
        const spiked = engine.scoreChain(lanes, theirs, 124);
        expect(json(ours), `take ${i}`).toBe(json(spiked));
        const read = combo.summariseChain(ours, chain);
        expect(shown(read), `take ${i}`).toBe(shown(engine.summariseChain(spiked, theirs)));
        kinds.add(`${read.worst?.kind}`);
      }
      expect([...kinds]).toEqual(expect.arrayContaining(["leg", "gap"]));
    });
  });

  it("every technique at every length and some odd recipes: the same lesson, or the same reason for none", () => {
    const recipes: Recipe[] = [
      {},
      { technique: "nope", bars: 8, bpm: 120 },
      { technique: 7, bars: 8, bpm: 120 },
      { technique: "custom", bars: 8, bpm: 120 },
      { technique: "blend" },
      { technique: "blend", bars: "16", bpm: 120 },
      { technique: "blend", bars: 16 },
      { technique: "blend", bars: 16, bpm: "fast" },
      { technique: "blend", bars: 16, bpm: 20 },
      { technique: "blend", bars: 16, bpm: 120, from: "One", to: "Two" },
      ...EXAMPLE_RECIPES.map((e) => e.recipe),
      ...Object.keys(combo.TECHNIQUES).flatMap((technique) => Array.from({ length: 130 }, (_, bars) => ({ technique, bars, bpm: 100 + bars / 4 }))),
    ];
    let made = 0;
    for (const recipe of recipes) {
      const ours = combo.lessonFromRecipe(recipe, TRANSITIONS, SHORTEST);
      const theirs = engine.lessonFromRecipe(recipe, spikeBlends.TRANSITIONS, spike.SHORTEST);
      expect(plain(ours), json(recipe)).toEqual(plain(theirs));
      if (!ours.lesson || !theirs.lesson) continue;
      made++;
      const h = hand(made);
      const spec = { id: "own", name: "Own", blurb: "" };
      const chain = combo.defineChain({ ...spec, legs: [ours.lesson] });
      const theirChain = engine.defineChain({ ...spec, legs: [theirs.lesson] });
      const lanes = messyLanes(chain, h);
      const scored = combo.scoreChain(lanes, chain, 120);
      expect(shown(combo.summariseChain(scored, chain)), json(recipe)).toBe(shown(engine.summariseChain(engine.scoreChain(lanes, theirChain, 120), theirChain)));
    }
    expect(made).toBeGreaterThan(50);
  });

  it("recipes are read from addresses the same way", () => {
    for (const query of ["", "technique=blend&bars=16&bpm=124", "technique=cut&bars=x&bpm=&from=A%20B&to=C"]) {
      const recipe = combo.recipeFromAddress(query);
      expect(recipe).toEqual(engine.recipeFromAddress(query));
      expect(combo.recipeToAddress(recipe)).toBe(engine.recipeToAddress(recipe));
    }
    for (const bars of [1, 16, 31, 128]) expect(combo.durationText(bars, 124)).toBe(engine.durationText(bars, 124));
  });
});

/** One lane as the example has it, a little late. */
function exampleLane(chain: Chain, lane: LaneKey, late: number): LaneSample[] {
  const out: LaneSample[] = [{ beat: -4, value: chain.startAt(lane), seed: true }];
  for (let b = -3.9; b <= chain.beats + 0.2; b += 0.05) {
    const value = Math.round(chain.at(lane, b - late) * 127) / 127;
    if (value !== out[out.length - 1]?.value) out.push({ beat: b, value });
  }
  return out;
}
