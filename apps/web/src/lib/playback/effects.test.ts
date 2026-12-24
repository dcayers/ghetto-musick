import { describe, expect, it } from "vitest";
import {
  EFFECT_LEAD_SECONDS,
  FILTER_SHUT_HZ,
  NO_EFFECTS,
  combineSettings,
  echoTailSeconds,
  effectName,
  effectSettingsAt,
  filterHz,
  secondsPerBeat,
  type PlaybackEffect,
} from "./effects.js";

const HALF_SECOND = 0.5;

/** A clip from 10 s to 20 s of the song, unless said otherwise. */
function clip<K extends PlaybackEffect["kind"]>(
  kind: K,
  params: Extract<PlaybackEffect, { kind: K }>["params"],
  over: { id?: string; startSeconds?: number; durationSeconds?: number } = {},
): PlaybackEffect {
  return {
    id: kind,
    setItemId: "item",
    startSeconds: 10,
    durationSeconds: 10,
    ...over,
    kind,
    params,
  } as PlaybackEffect;
}

const at = (seconds: number, ...effects: PlaybackEffect[]) =>
  effectSettingsAt(effects, seconds, HALF_SECOND);

describe("filterHz", () => {
  it("moves a high-pass by the same interval for the same turn of the knob", () => {
    const step = filterHz("highpass", 0.5) / filterHz("highpass", 0.4);
    expect(filterHz("highpass", 0.2) / filterHz("highpass", 0.1)).toBeCloseTo(step, 6);
    // Near enough an octave for every tenth.
    expect(step).toBeCloseTo(2, 1);
  });

  it("lets everything through at 0 and nothing at 1", () => {
    expect(filterHz("highpass", 0)).toBe(20);
    expect(filterHz("lowpass", 0)).toBe(20_000);
    // Past hearing, so the hiss goes with the rest.
    expect(filterHz("highpass", 1)).toBe(FILTER_SHUT_HZ);
    expect(filterHz("lowpass", 1)).toBeCloseTo(20, 6);
  });

  it("meets in the middle", () => {
    expect(filterHz("highpass", 0.5)).toBeCloseTo(632.5, 1);
    expect(filterHz("lowpass", 0.5)).toBeCloseTo(632.5, 1);
  });

  it("holds an amount outside the knob at its end", () => {
    expect(filterHz("highpass", -1)).toBe(filterHz("highpass", 0));
    expect(filterHz("lowpass", 7)).toBe(filterHz("lowpass", 1));
  });
});

describe("secondsPerBeat", () => {
  it("is half a second when the tempo is not known", () => {
    expect(secondsPerBeat(null)).toBe(0.5);
    expect(secondsPerBeat(0)).toBe(0.5);
    expect(secondsPerBeat(150)).toBe(0.4);
  });
});

describe("effectSettingsAt", () => {
  it("does nothing to a song with no effects", () => {
    expect(at(15)).toBe(NO_EFFECTS);
  });

  it("moves a filter across its clip and takes it away at the end", () => {
    const sweep = clip("filter", { mode: "highpass", from: 0, to: 0.8 });
    expect(at(9.99, sweep).highpassHz).toBeNull();
    expect(at(10, sweep).highpassHz).toBe(20);
    expect(at(15, sweep).highpassHz).toBeCloseTo(filterHz("highpass", 0.4), 6);
    expect(at(19.99, sweep).highpassHz).toBeCloseTo(filterHz("highpass", 0.7992), 6);
    expect(at(20, sweep).highpassHz).toBeNull();
    // The other filter is not touched by it.
    expect(at(15, sweep).lowpassHz).toBeNull();
  });

  it("moves the level in a straight line, and back to the song's own after", () => {
    const fade = clip("gain", { from: 1.5, to: 0.5 });
    expect(at(10, fade).gain).toBe(1.5);
    expect(at(12.5, fade).gain).toBeCloseTo(1.25, 10);
    expect(at(17.5, fade).gain).toBeCloseTo(0.75, 10);
    expect(at(20, fade).gain).toBe(1);
  });

  it("holds an EQ for the whole clip, and kills a band at the bottom of its range", () => {
    const eq = clip("eq", { lowDb: -26, midDb: -25.9, highDb: 6 });
    for (const second of [10, 19.9]) {
      expect(at(second, eq).low).toEqual({ db: -26, killed: true });
      expect(at(second, eq).mid).toEqual({ db: -25.9, killed: false });
      expect(at(second, eq).high).toEqual({ db: 6, killed: false });
    }
    expect(at(20, eq)).toBe(NO_EFFECTS);
  });

  it("times an echo in beats of the song", () => {
    const echo = clip("echo", { beats: 0.75, feedback: 0.5, mix: 0.6 });
    expect(effectSettingsAt([echo], 15, 60 / 150).echoes).toEqual([
      { id: "echo", send: 1, delaySeconds: expect.closeTo(0.3, 10), feedback: 0.5, wet: 0.6 },
    ]);
  });

  it("stops feeding an echo at the end of its clip and lets it ring", () => {
    const echo = clip("echo", { beats: 1, feedback: 0.5, mix: 0.6 });
    const tail = echoTailSeconds(HALF_SECOND, 0.5);
    // Half as loud each time, half a second apart: ten halvings to -60 dB.
    expect(tail).toBeCloseTo(5.48, 2);

    expect(at(19.99, echo).echoes[0]).toMatchObject({ send: 1, wet: 0.6 });
    expect(at(20, echo).echoes[0]).toMatchObject({ send: 0, wet: 0.6, feedback: 0.5 });
    expect(at(20 + tail - 0.01, echo).echoes).toHaveLength(1);
    expect(at(20 + tail, echo)).toBe(NO_EFFECTS);
  });

  it("lets an echo with no feedback repeat once", () => {
    expect(echoTailSeconds(0.4, 0)).toBe(0.4);
  });

  it("keeps a reverb for as long as it takes to die away", () => {
    const reverb = clip("reverb", { mix: 0.3, decaySeconds: 4 });
    expect(at(15, reverb).reverbs).toEqual([
      { id: "reverb", send: 1, decaySeconds: 4, wet: 0.3 },
    ]);
    expect(at(23.9, reverb).reverbs[0]).toMatchObject({ send: 0 });
    expect(at(24, reverb)).toBe(NO_EFFECTS);
  });

  it("sets up an echo and a reverb just before they are due, with nothing in them", () => {
    const echo = clip("echo", { beats: 1, feedback: 0.5, mix: 0.6 });
    const reverb = clip("reverb", { mix: 0.3, decaySeconds: 4 });
    const early = 10 - EFFECT_LEAD_SECONDS;
    expect(at(early - 0.01, echo, reverb)).toBe(NO_EFFECTS);
    expect(at(early, echo, reverb).echoes[0]).toMatchObject({ send: 0 });
    expect(at(early, echo, reverb).reverbs[0]).toMatchObject({ send: 0 });
  });

  it("gives the same answer whatever came before", () => {
    const effects = [
      clip("filter", { mode: "lowpass", from: 0.2, to: 0.9 }),
      clip("gain", { from: 1, to: 0 }),
    ];
    const seeked = at(17, ...effects);
    for (let second = 0; second < 17; second += 0.05) at(second, ...effects);
    expect(at(17, ...effects)).toEqual(seeked);
  });
});

describe("effects at the same moment", () => {
  it("applies every one of them", () => {
    const settings = at(
      15,
      clip("filter", { mode: "highpass", from: 0.5, to: 0.5 }),
      clip("filter", { mode: "lowpass", from: 0.25, to: 0.25 }),
      clip("eq", { lowDb: -6, midDb: 0, highDb: 0 }),
      clip("gain", { from: 0.5, to: 0.5 }),
      clip("echo", { beats: 0.5, feedback: 0.4, mix: 0.5 }),
      clip("reverb", { mix: 0.3, decaySeconds: 2 }),
    );
    expect(settings.highpassHz).toBeCloseTo(filterHz("highpass", 0.5), 6);
    expect(settings.lowpassHz).toBeCloseTo(filterHz("lowpass", 0.25), 6);
    expect(settings.low.db).toBe(-6);
    expect(settings.gain).toBe(0.5);
    expect(settings.echoes).toHaveLength(1);
    expect(settings.reverbs).toHaveLength(1);
  });

  it("combines two of one kind as one after the other would", () => {
    const settings = at(
      15,
      clip("gain", { from: 0.5, to: 0.5 }),
      clip("gain", { from: 1.5, to: 1.5 }),
      clip("eq", { lowDb: -10, midDb: 3, highDb: 0 }),
      clip("eq", { lowDb: -26, midDb: 2, highDb: 0 }),
      clip("filter", { mode: "highpass", from: 0.6, to: 0.6 }),
      clip("filter", { mode: "highpass", from: 0.3, to: 0.3 }),
      clip("filter", { mode: "lowpass", from: 0.1, to: 0.1 }),
      clip("filter", { mode: "lowpass", from: 0.4, to: 0.4 }),
    );
    expect(settings.gain).toBeCloseTo(0.75, 10);
    // One kill is a kill, whatever else is done to the band.
    expect(settings.low.killed).toBe(true);
    expect(settings.mid).toEqual({ db: 5, killed: false });
    expect(settings.highpassHz).toBeCloseTo(filterHz("highpass", 0.6), 6);
    expect(settings.lowpassHz).toBeCloseTo(filterHz("lowpass", 0.4), 6);
  });

  it("keeps two echoes apart", () => {
    const settings = at(
      15,
      clip("echo", { beats: 0.5, feedback: 0.4, mix: 0.5 }, { id: "one" }),
      clip("echo", { beats: 0.75, feedback: 0.2, mix: 0.9 }, { id: "two" }),
    );
    expect(settings.echoes.map((echo) => [echo.id, echo.delaySeconds, echo.wet])).toEqual([
      ["one", 0.25, 0.5],
      ["two", 0.375, 0.9],
    ]);
  });

  it("changes nothing when nothing is combined", () => {
    expect(combineSettings([])).toEqual(NO_EFFECTS);
    expect(combineSettings([NO_EFFECTS, NO_EFFECTS])).toEqual(NO_EFFECTS);
  });
});

describe("effectName", () => {
  it("names each kind in a word", () => {
    expect(effectName(clip("filter", { mode: "highpass", from: 0, to: 1 }))).toBe("High-pass");
    expect(effectName(clip("filter", { mode: "lowpass", from: 0, to: 1 }))).toBe("Low-pass");
    expect(effectName(clip("echo", { beats: 1, feedback: 0, mix: 1 }))).toBe("Echo");
    expect(effectName(clip("reverb", { mix: 1, decaySeconds: 1 }))).toBe("Reverb");
    expect(effectName(clip("eq", { lowDb: 0, midDb: 0, highDb: 0 }))).toBe("EQ");
    expect(effectName(clip("gain", { from: 1, to: 1 }))).toBe("Level");
  });
});
