import { describe, expect, it } from "vitest";

import { LESSON_ROLES, resolveBlend } from "./deck-profile.js";
import type { DeckProfile } from "./deck-profile.js";
import { createDeckState, hasPlace } from "./deck-state.js";
import { DECK_PROFILES } from "./decks/index.js";
import { RANE_ONE } from "./decks/rane-one.js";
import { LESSONS } from "./lessons.js";
import { EQ_CENTRE, LANE_ROLES, defineTransition, laneRole } from "./transition-engine.js";
import type { LaneKey, TransitionControl, TransitionSpec } from "./transition-engine.js";
import { TRANSITIONS, transitionById } from "./transitions.js";

const LANES: readonly string[] = ["out", "in"].flatMap((side) => Object.keys(LANE_ROLES).map((control) => `${side}.${control}`));
const isControl = (name: string): boolean => name === "crossfader" || LANES.includes(name);

describe("the transition lessons, as data", () => {
  it("are the blend, the long blend and the filter sweep, each one of FlowGraph's recipes", () => {
    expect(TRANSITIONS.map((t) => [t.id, t.technique, t.bars, t.beats])).toEqual([
      ["blend", "blend", 16, 64],
      ["long-blend", "long-blend", 32, 128],
      ["filter-sweep", "filter-sweep", 16, 64],
    ]);
    expect(transitionById("long-blend")?.name).toBe("Long blend");
    expect(transitionById("baby")).toBeNull();
  });

  it("have ids of their own, since each is an address and a shelf of saved takes", () => {
    const ids = [...LESSONS.map((l) => l.id), ...TRANSITIONS.map((t) => t.id)];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("name sides and roles only, never a channel, a picture part or a MIDI number", () => {
    for (const lesson of TRANSITIONS) {
      for (const key of lesson.laneKeys) expect(LANES, `${lesson.id} has lane "${key}"`).toContain(key);
      for (const control of lesson.highlight) expect(isControl(control), `${lesson.id} highlights "${control}"`).toBe(true);
      for (const move of lesson.moves) expect(lesson.laneKeys, `${lesson.id}: move ${move.key}`).toContain(move.lane);
      for (const step of lesson.steps) {
        for (const target of step.targets ?? []) {
          expect(isControl(target.control), `${lesson.id} targets "${target.control}"`).toBe(true);
          expect(Object.keys(target).sort()).toEqual(["at", "control", "hint", "within"]);
        }
      }
      // Nothing in the data, read as text, names the Rane One's own controls or a MIDI message.
      const text = JSON.stringify(lesson);
      expect(text).not.toMatch(/\bch\d|\bcc\d|\bdeck\d|mixer\./);
    }
  });

  it("every lane's control is a role the deck profile knows", () => {
    for (const control of Object.values(LANE_ROLES)) expect(LESSON_ROLES).toContain(control);
    expect(laneRole("out.fader")).toEqual({ side: "out", control: "fader", role: "channelFader" });
    expect(laneRole("in.low")).toEqual({ side: "in", control: "low", role: "bassEq" });
    expect(laneRole("out.high")).toEqual({ side: "out", control: "high", role: "highEq" });
    expect(laneRole("in.filter")).toEqual({ side: "in", control: "filter", role: "filter" });
  });

  it("draw each lane once on the graph, and light every control a lane or a target uses", () => {
    for (const lesson of TRANSITIONS) {
      const drawn = lesson.plot.flatMap((row) => row.lanes.map(([key]) => key));
      expect([...drawn].sort()).toEqual([...lesson.laneKeys].sort());
      const lit = new Set<TransitionControl>(lesson.highlight);
      for (const key of lesson.laneKeys) expect(lit.has(key), `${lesson.id} lights ${key}`).toBe(true);
      for (const step of lesson.steps) for (const target of step.targets ?? []) expect(lit.has(target.control)).toBe(true);
    }
  });

  it("set every control where the example starts it, before a take", () => {
    for (const lesson of TRANSITIONS) {
      const targets = lesson.steps.flatMap((step) => step.targets ?? []);
      for (const key of lesson.laneKeys) {
        const target = targets.find((t) => t.control === key);
        expect(target, `${lesson.id} has a resting target for ${key}`).toBeDefined();
        expect(target?.at).toBe(lesson.startAt(key));
      }
      expect(targets.find((t) => t.control === "crossfader")).toMatchObject({ at: 0.5 });
    }
  });

  it("have a step on screen for every move, and words for each way a move can go wrong", () => {
    for (const lesson of TRANSITIONS) {
      for (const move of lesson.moves) {
        expect(lesson.stepAt(move.mid), `${lesson.id}: ${move.key}`).toBeGreaterThanOrEqual(0);
        expect(move.advice.alreadyThere && move.advice.notMoved && move.advice.notFinished).toBeTruthy();
        const paired = lesson.pairs.some((p) => p.out === move.key || p.in === move.key);
        if (!paired) for (const kind of ["late", "early", "slow", "quick"] as const) expect(lesson.advice[move.key]?.[kind], `${lesson.id}: ${move.key} ${kind}`).toBeTruthy();
      }
      for (const pair of lesson.pairs) {
        expect(lesson.moves.some((m) => m.key === pair.out) && lesson.moves.some((m) => m.key === pair.in)).toBe(true);
        for (const kind of ["late", "early", "together", "gap"] as const) expect(lesson.advice[pair.key]?.[kind], `${lesson.id}: ${pair.key} ${kind}`).toBeTruthy();
      }
    }
  });

  it("swap the basses on the first beat of the middle bar, and nowhere else", () => {
    const blend = transitionById("blend");
    const long = transitionById("long-blend");
    if (!blend || !long) throw new Error("lessons missing");
    expect(blend.at("in.fader", 8)).toBe(0.5);
    expect([blend.at("out.low", 31), blend.at("out.low", 33), blend.at("in.low", 31), blend.at("in.low", 33)]).toEqual([EQ_CENTRE, 0, 0, EQ_CENTRE]);
    expect(blend.at("out.fader", 56)).toBe(0.5);
    expect([long.at("out.low", 63), long.at("out.low", 65), long.at("in.low", 65)]).toEqual([EQ_CENTRE, 0, EQ_CENTRE]);
    expect(long.at("in.high", 40)).toBeCloseTo(EQ_CENTRE / 2, 10);
    expect(long.at("out.high", 88)).toBeCloseTo(EQ_CENTRE / 2, 10);
    expect([10, 40, 62, 90, 120, 56].map((beat) => long.stepAt(beat))).toEqual([3, 4, 5, 6, 7, -1]);
  });

  it("cross the two filters over bars 5 to 12, so the tracks are never both in full", () => {
    const sweep = transitionById("filter-sweep");
    if (!sweep) throw new Error("lesson missing");
    expect([sweep.at("out.filter", 16), sweep.at("in.filter", 16)]).toEqual([EQ_CENTRE, 1]);
    expect(sweep.at("out.filter", 32)).toBeCloseTo(sweep.at("in.filter", 32), 10);
    expect([sweep.at("out.filter", 48), sweep.at("in.filter", 48)]).toEqual([1, EQ_CENTRE]);
    expect([8, 30, 56].map((beat) => sweep.stepAt(beat))).toEqual([3, 4, 5]);
  });

  it("count a swap as close within a beat and a half, in every lesson with one", () => {
    // Loosened from 1 beat after the first real take: 1.09 beats early, knobs together, is a blend worth moving on from.
    for (const lesson of TRANSITIONS) expect(lesson.bands.swap).toEqual(lesson.pairs.length > 0 ? [0.5, 1.5] : undefined);
  });
});

describe("defineTransition", () => {
  const base = TRANSITIONS[0] as TransitionSpec;

  it("refuses a lane that is not a side and a control it knows", () => {
    const lanes = { "side.fader": [[0, 0]] } as unknown as TransitionSpec["lanes"];
    expect(() => defineTransition({ ...base, lanes, moves: [], pairs: [] })).toThrow(/Unknown lane "side\.fader"/);
    const knob = { "out.toString": [[0, 0]] } as unknown as TransitionSpec["lanes"];
    expect(() => defineTransition({ ...base, lanes: knob, moves: [], pairs: [] })).toThrow(/Unknown lane/);
  });

  it("refuses a lane that goes back in time, and a move that hardly moves or has no lane", () => {
    const back: TransitionSpec["lanes"] = { "in.fader": [[0, 0], [8, 1], [4, 1]] };
    expect(() => defineTransition({ ...base, lanes: back, moves: [], pairs: [] })).toThrow(/goes back in time/);
    const flat: TransitionSpec["lanes"] = { "in.fader": [[0, 0.5], [16, 0.55]] };
    const move = { ...(base.moves[0] as TransitionSpec["moves"][number]), lane: "in.fader" as LaneKey, from: 0, to: 16 };
    expect(() => defineTransition({ ...base, lanes: flat, moves: [move], pairs: [] })).toThrow(/hardly moves/);
    expect(() => defineTransition({ ...base, lanes: {}, moves: [move], pairs: [] })).toThrow(/lane the lesson does not have/);
  });
});

describe("a pair of moves", () => {
  it("is refused without a band to time it by", () => {
    const base = TRANSITIONS[0] as TransitionSpec;
    const { swap: _swap, ...bands } = base.bands;
    expect(() => defineTransition({ ...base, bands })).toThrow(/no band to time it by/);
    expect(() => defineTransition({ ...base, bands, pairs: [] })).not.toThrow();
  });
});

describe("a transition's roles, resolved through the deck profile", () => {
  for (const profile of DECK_PROFILES) {
    describe(profile.name, () => {
      it("resolves every lane and target of every lesson, either deck going out, to a control that rests somewhere on the picture", () => {
        const state = createDeckState(profile.map);
        expect(profile.decks.length).toBeGreaterThanOrEqual(2);
        for (const deck of profile.decks) {
          const blend = resolveBlend(profile, deck.id);
          expect(blend.out.deck.id).toBe(deck.id);
          expect(blend.in.deck.id).not.toBe(deck.id);
          for (const lesson of TRANSITIONS) {
            for (const key of lesson.laneKeys) {
              const { side, role } = laneRole(key);
              const address = blend[side][role];
              expect(profile.layout.parts, `${lesson.id}: ${key}`).toHaveProperty([address.part]);
              const control = state.byId.get(address.controlId);
              expect(control && hasPlace(control), `${lesson.id}: ${key} is ${address.controlId}`).toBe(true);
            }
            const crossfader = state.byPart.get(blend.out.crossfader.part) ?? [];
            expect(crossfader.some(hasPlace)).toBe(true);
          }
        }
      });

      it("gives the two sides different controls for every lane", () => {
        for (const deck of profile.decks) {
          const blend = resolveBlend(profile, deck.id);
          for (const role of Object.values(LANE_ROLES)) expect(blend.out[role].controlId).not.toBe(blend.in[role].controlId);
        }
      });

      it("shows the mixer for a transition, inside the picture", () => {
        const view = profile.mixerView ?? profile.layout.view;
        expect(view.x).toBeGreaterThanOrEqual(profile.layout.view.x);
        expect(view.x + view.w).toBeLessThanOrEqual(profile.layout.view.x + profile.layout.view.w);
        for (const deck of profile.decks) {
          const blend = resolveBlend(profile, deck.id);
          for (const role of Object.values(LANE_ROLES)) {
            const part = profile.layout.parts[blend.out[role].part];
            expect(part && part.x > view.x && part.x < view.x + view.w && part.y > view.y && part.y < view.y + view.h, `${role} of deck ${deck.id}`).toBe(true);
          }
        }
      });
    });
  }

  it("on the Rane One, deck 1 going out puts the outgoing track on channel 1 and the incoming on channel 2, and the reverse", () => {
    const oneOut = resolveBlend(RANE_ONE, "1");
    expect([oneOut.out.channelFader.controlId, oneOut.out.bassEq.controlId, oneOut.out.highEq.controlId, oneOut.out.filter.controlId]).toEqual(["ch1.fader", "ch1.low", "ch1.high", "ch1.filter"]);
    expect([oneOut.in.channelFader.controlId, oneOut.in.bassEq.controlId, oneOut.in.highEq.controlId, oneOut.in.filter.controlId]).toEqual(["ch2.fader", "ch2.low", "ch2.high", "ch2.filter"]);
    const twoOut = resolveBlend(RANE_ONE, "2");
    expect([twoOut.out.channelFader.controlId, twoOut.in.channelFader.controlId]).toEqual(["ch2.fader", "ch1.fader"]);
    expect(twoOut.out.crossfader.controlId).toBe("mixer.crossfader");
  });

  it("says so when a deck is missing, or there is no second deck to bring a track in on", () => {
    expect(() => resolveBlend(RANE_ONE, "9")).toThrow(/no deck "9"/);
    const first = RANE_ONE.decks[0];
    if (!first) throw new Error("no deck");
    const single: DeckProfile = { ...RANE_ONE, decks: [first] };
    expect(() => resolveBlend(single, first.id)).toThrow(/one deck/);
  });

  it("fails loudly for an EQ role that names no control", () => {
    const first = RANE_ONE.decks[0];
    const second = RANE_ONE.decks[1];
    if (!first || !second) throw new Error("no decks");
    const broken: DeckProfile = { ...RANE_ONE, decks: [{ ...first, roles: { ...first.roles, bassEq: "ch1.bass" } }, second] };
    expect(() => resolveBlend(broken, first.id)).toThrow(/ch1\.bass/);
  });
});
