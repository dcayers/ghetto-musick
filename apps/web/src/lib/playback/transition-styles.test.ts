import { describe, expect, it } from "vitest";
import { TECHNIQUES } from "../workspace-data.js";
import { NO_EFFECTS, filterHz } from "./effects.js";
import {
  BACKSPIN_SLOWEST,
  ECHO_OUT_WET,
  REVERB_TAIL_WET,
  SWEEP_AMOUNT,
  TRANSITION_STYLES,
  transitionStyle,
  type OutgoingShape,
} from "./transition-styles.js";

/** A 20-second mix out of a song at 120 BPM. Its middle is at 10. */
const MIX = { mixSeconds: 20, beatSeconds: 0.5 };

function shape(technique: string, secondsIn: number, mix = MIX): OutgoingShape {
  return transitionStyle(technique)!.shape!({ ...mix, secondsIn });
}

const sounds = (technique: string, secondsIn: number, mix = MIX) =>
  transitionStyle(technique)!.sounds({ ...mix, secondsIn });

describe("transitionStyle", () => {
  it("plays a blend, and a technique with no sound of its own, as a crossfade", () => {
    for (const technique of [
      "blend",
      "long-blend",
      "loop-build",
      "genre-flip",
      "acapella-over",
      "custom",
      "a technique nobody has thought of",
      // Not a technique, but a name every object answers to.
      "constructor",
    ]) {
      expect(transitionStyle(technique), technique).toBeNull();
    }
    expect(transitionStyle(null)).toBeNull();
    expect(transitionStyle(undefined)).toBeNull();
  });

  it("names a technique as the rest of the app does", () => {
    for (const [technique, style] of Object.entries(TRANSITION_STYLES)) {
      expect(TECHNIQUES[technique]?.label).toBe(style.name);
    }
  });
});

describe("cut", () => {
  it("hands over at the middle and does nothing else", () => {
    expect(transitionStyle("cut")).toMatchObject({
      outgoing: "stop",
      incoming: "start",
      shape: null,
      needsGraph: false,
    });
    // An instant, so there is no stretch to name it over.
    expect(sounds("cut", 10)).toBe(false);
  });
});

describe("filter-sweep", () => {
  it("is a crossfade with a high-pass closing on the outgoing song", () => {
    expect(transitionStyle("filter-sweep")).toMatchObject({ outgoing: "fade", incoming: "fade" });
    expect(shape("filter-sweep", 0).effects.highpassHz).toBe(20);
    expect(shape("filter-sweep", 10).effects.highpassHz).toBeCloseTo(
      filterHz("highpass", SWEEP_AMOUNT / 2),
      6,
    );
    expect(shape("filter-sweep", 20).effects.highpassHz).toBeCloseTo(
      filterHz("highpass", SWEEP_AMOUNT),
      6,
    );
  });

  it("leaves the level to the crossfade, and the speed alone", () => {
    expect(shape("filter-sweep", 15)).toMatchObject({ rate: 1, lagSeconds: 0 });
    expect(shape("filter-sweep", 15).effects.gain).toBe(1);
  });

  it("sounds for the whole overlap", () => {
    expect([-0.1, 0, 19.9, 20].map((at) => sounds("filter-sweep", at))).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });
});

describe.each([
  { technique: "echo-out", branch: "echoes", wet: ECHO_OUT_WET },
  { technique: "reverb-tail", branch: "reverbs", wet: REVERB_TAIL_WET },
] as const)("$technique", ({ technique, branch, wet }) => {
  it("starts the incoming song at the middle, over what is still ringing", () => {
    expect(transitionStyle(technique)).toMatchObject({ outgoing: "ring", incoming: "start" });
  });

  it("brings the effect up towards the middle, with the song still playing", () => {
    expect(shape(technique, 0).effects[branch][0]).toMatchObject({ send: 1, wet: 0 });
    const halfway = shape(technique, 5).effects;
    expect(halfway.gain).toBe(1);
    expect(halfway[branch][0]).toMatchObject({ send: 1, wet: expect.closeTo(wet / 2, 10) });
  });

  it("stops the song dead at the middle and leaves the effect ringing", () => {
    for (const second of [10, 15, 19.9]) {
      const { effects } = shape(technique, second);
      expect(effects.gain).toBe(0);
      expect(effects[branch][0]).toMatchObject({ send: 0, wet });
    }
  });

  it("keeps one effect through the whole mix", () => {
    const ids = [0, 9.9, 10, 19].map((at) => shape(technique, at).effects[branch][0]!.id);
    expect(new Set(ids).size).toBe(1);
  });
});

describe("echo-out", () => {
  it("repeats in time with the outgoing song", () => {
    const slow = shape("echo-out", 5, { mixSeconds: 20, beatSeconds: 0.8 });
    expect(slow.effects.echoes[0]!.delaySeconds).toBeCloseTo(0.6, 10);
  });
});

describe("reverb-tail", () => {
  it("rings for what is left of the mix, within reason", () => {
    const decay = (mixSeconds: number) =>
      shape("reverb-tail", 0, { ...MIX, mixSeconds }).effects.reverbs[0]!.decaySeconds;
    expect(decay(8)).toBe(4);
    expect(decay(60)).toBe(6);
    expect(decay(0.5)).toBe(1);
  });
});

describe("backspin", () => {
  it("does nothing until the last two beats before the middle", () => {
    expect(shape("backspin", 8.99)).toEqual({ effects: NO_EFFECTS, rate: 1, lagSeconds: 0 });
    expect(sounds("backspin", 8.99)).toBe(false);
    expect(sounds("backspin", 9)).toBe(true);
    expect(sounds("backspin", 10)).toBe(false);
  });

  it("slows the song almost to a stop", () => {
    expect(shape("backspin", 9.5).rate).toBeCloseTo((1 + BACKSPIN_SLOWEST) / 2, 10);
    expect(shape("backspin", 10).rate).toBeCloseTo(BACKSPIN_SLOWEST, 10);
    // Browsers refuse a rate below a sixteenth.
    expect(BACKSPIN_SLOWEST).toBeGreaterThan(0.0625);
  });

  it("falls behind the clock by exactly what the slowing misses", () => {
    // Adds up the speed over the slow-down, a millisecond at a time.
    let played = 0;
    for (let ms = 0; ms < 1000; ms += 1) played += shape("backspin", 9 + (ms + 0.5) / 1000).rate / 1000;
    expect(shape("backspin", 10).lagSeconds).toBeCloseTo(1 - played, 6);
  });

  it("fits a mix too short for two beats of it", () => {
    const short = { mixSeconds: 1, beatSeconds: 0.5 };
    expect(shape("backspin", 0, short).rate).toBe(1);
    expect(shape("backspin", 0.5, short).rate).toBeCloseTo(BACKSPIN_SLOWEST, 10);
  });
});
