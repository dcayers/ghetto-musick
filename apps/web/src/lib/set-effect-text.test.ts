import { describe, expect, it } from "vitest";

import { effectCountText, effectDetail, effectText, type EffectSettings } from "./set-effect-text.js";
import { DEFAULT_PARAMS } from "./set-effects.js";

type Effect = Parameters<typeof effectText>[0];

const filter = (over: Partial<{ startSeconds: number; durationSeconds: number }> = {}): Effect => ({
  kind: "filter",
  params: { mode: "highpass", from: 0, to: 0.7 },
  startSeconds: 60,
  durationSeconds: 15,
  ...over,
});

/** The line as the versions view writes it. */
const line = (effect: Effect, bpm: number | null) => {
  const { what, when, bars, settings } = effectText(effect, bpm);
  return [what, when, bars, settings].filter((part) => part !== null).join(" · ");
};

/** Just how one kind is worded, with the clip's place in the song left out. */
const worded = (settings: Pick<Effect, "kind" | "params">) => {
  const text = effectText({ startSeconds: 0, durationSeconds: 1, ...settings } as Effect, null);
  return `${text.what} · ${text.settings}`;
};

describe("effectText", () => {
  it("says what, where in the song, for how long, and how it is set", () => {
    expect(line(filter(), 128)).toBe("High-pass, closing · 1:00 for 0:15 · 8 bars · 0% to 70%");
  });

  it("leaves bars out when the tempo is not known, and never counts them at a guess", () => {
    expect(line(filter(), null)).toBe("High-pass, closing · 1:00 for 0:15 · 0% to 70%");
    expect(effectText(filter(), 0).bars).toBeNull();
  });

  it.each<[string, Pick<Effect, "kind" | "params">]>([
    // The amount is how far the filter is closed, so a falling one opens.
    [
      "High-pass, opening · 100% to 0%",
      { kind: "filter", params: { mode: "highpass", from: 1, to: 0 } },
    ],
    [
      "Low-pass, closing · 10% to 90%",
      { kind: "filter", params: { mode: "lowpass", from: 0.1, to: 0.9 } },
    ],
    ["Low-pass, held · 40%", { kind: "filter", params: { mode: "lowpass", from: 0.4, to: 0.4 } }],
    [
      "Echo · ¾ beat, feedback 50%, mix 35%",
      { kind: "echo", params: { beats: 0.75, feedback: 0.5, mix: 0.35 } },
    ],
    ["Reverb · mix 35%, 2.5 s tail", { kind: "reverb", params: { mix: 0.35, decaySeconds: 2.5 } }],
    ["EQ · low killed", { kind: "eq", params: { lowDb: -26, midDb: 0, highDb: 0 } }],
    ["EQ · mid −6 dB, high +1.5 dB", { kind: "eq", params: { lowDb: 0, midDb: -6, highDb: 1.5 } }],
    ["EQ · flat", { kind: "eq", params: { lowDb: 0, midDb: 0, highDb: 0 } }],
    ["Level, falling · 100% to 0%", { kind: "gain", params: { from: 1, to: 0 } }],
    ["Level, rising · 0% to 150%", { kind: "gain", params: { from: 0, to: 1.5 } }],
    ["Level, held · 80%", { kind: "gain", params: { from: 0.8, to: 0.8 } }],
  ])("%s", (expected, settings) => {
    expect(worded(settings)).toBe(expected);
  });

  it.each([
    [0, 8, "0:00 for 0:08"],
    [61.235, 0.468, "1:01.2 for 0:00.5"],
    // Rounding carries into the minute and never reads as 0:60.
    [59.96, 59.96, "1:00 for 1:00"],
    [3725.5, 3600, "1:02:05.5 for 1:00:00"],
    // The shortest clip there is. A length of 0:00 would say there is no clip.
    [10, 0.001, "0:10 for under 0:00.1"],
  ])("puts %s s for %s s as %s", (startSeconds, durationSeconds, expected) => {
    expect(effectText(filter({ startSeconds, durationSeconds }), 128).when).toBe(expected);
  });

  it.each([
    [15, 128, "8 bars"],
    [15, 124, "7.8 bars"],
    [2, 120, "1 bar"],
    // Shorter than a bar is counted in beats, where a DJ counts it.
    [0.5, 120, "1 beat"],
    [1.5, 120, "3 beats"],
    [0.25, 120, "0.5 beats"],
    // A hair under a bar is a bar and not "4 beats".
    [1.99, 120, "1 bar"],
    [0.001, 120, null],
  ])("%s s at %s BPM is %s", (durationSeconds, bpm, expected) => {
    expect(effectText(filter({ durationSeconds }), bpm).bars).toBe(expected);
  });
});

describe("effectDetail", () => {
  const filter = (mode: "highpass" | "lowpass", from: number, to: number): EffectSettings => ({
    kind: "filter",
    params: { mode, from, to },
  });
  const eq = (lowDb: number, midDb: number, highDb: number): EffectSettings => ({
    kind: "eq",
    params: { lowDb, midDb, highDb },
  });
  const level = (from: number, to: number): EffectSettings => ({
    kind: "gain",
    params: { from, to },
  });

  // Read beside the kind's own name, so none of them repeats it.
  it.each<[string, EffectSettings]>([
    ["High-pass closing", filter("highpass", 0, 0.7)],
    ["High-pass opening", filter("highpass", 1, 0)],
    ["Low-pass at 40%", filter("lowpass", 0.4, 0.4)],
    ["½ beat", { kind: "echo", params: DEFAULT_PARAMS.echo }],
    ["1 beat", { kind: "echo", params: { beats: 1, feedback: 0, mix: 1 } }],
    ["2.5 s tail", { kind: "reverb", params: DEFAULT_PARAMS.reverb }],
    ["Bass out", { kind: "eq", params: DEFAULT_PARAMS.eq }],
    ["Bass and mids out", eq(-26, -26, 0)],
    ["Bass out, highs +3 dB", eq(-26, 0, 3)],
    ["Mids −4.5 dB", eq(0, -4.5, 0)],
    ["Flat", eq(0, 0, 0)],
    ["Fade out", { kind: "gain", params: DEFAULT_PARAMS.gain }],
    ["Fade in", level(0, 1)],
    ["Down to 50%", level(1, 0.5)],
    ["Up to 120%", level(1, 1.2)],
    ["At 80%", level(0.8, 0.8)],
  ])("%s", (expected, settings) => {
    expect(effectDetail(settings)).toBe(expected);
  });
});

describe("effectCountText", () => {
  it("counts them, and says nothing when there are none or none were recorded", () => {
    expect(effectCountText(1)).toBe("1 effect");
    expect(effectCountText(3)).toBe("3 effects");
    expect(effectCountText(0)).toBeNull();
    // Not "0 effects": the version predates recording them.
    expect(effectCountText(null)).toBeNull();
  });
});
