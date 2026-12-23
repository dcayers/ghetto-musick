import { describe, expect, it } from "vitest";

import { LESSONS, lessonById } from "./lessons.js";
import { scoreAttempt, summarise } from "./scratch-engine.js";
import type { FaderCal, FaderLesson, FaderResult, FaderSample, FaderStyle, Lesson, PlatterSample, ScoreResult, StatKey, Summary } from "./scratch-engine.js";

/**
 * The lesson maths against simulated takes with known mistakes.
 *
 * These are the checks of docs/spikes/midi-probe/check-engine.js, one `it`
 * per check with the same label and the same assertion. The spike's five
 * "same scorecard as the old engine" checks live in `spike-parity.test.ts`,
 * as a comparison with the spike's engine itself.
 */

const check = (ok: boolean, detail = ""): void => {
  expect(ok, detail).toBe(true);
};

function lessonOf(id: string): Lesson {
  const lesson = lessonById(id);
  if (!lesson) throw new Error(`No lesson "${id}"`);
  return lesson;
}
function faderLessonOf(id: string): FaderLesson {
  const lesson = lessonOf(id);
  if (!lesson.fader) throw new Error(`Lesson "${id}" has no fader lane`);
  return lesson;
}

const baby = lessonOf("baby");
const chirp = faderLessonOf("chirp");
const BPM = 90;
const beatMs = 60000 / BPM;
const STEP = 2 / beatMs; // a sample every 2 ms, as the platter sends about 500 a second

type Hand = (beat: number) => number;
interface PlayOptions {
  lateMs?: number;
  tempo?: number;
  stroke?: number;
  fader?: Hand | null;
  shape?: Hand | null;
}
interface Take {
  samples: PlatterSample[];
  faderSamples: FaderSample[];
}

/**
 * A take played by a simulated hand. lateMs shifts every move; tempo scales
 * the hand's speed; stroke scales its size. fader(beat) returns the
 * crossfader position 0..1 that the hand has at that beat, or omit it.
 */
function play(lesson: Lesson, { lateMs = 0, tempo = 1, stroke = 1, fader = null, shape = null }: PlayOptions = {}): Take {
  const samples: PlatterSample[] = [];
  const faderSamples: FaderSample[] = [];
  let lastValue: number | null = null;
  for (let beat = -0.1; beat <= lesson.beats + 0.3; beat += STEP) {
    const own = (beat - lateMs / beatMs) * tempo;
    const deg = own < 0 || own > lesson.beats ? 0 : (shape ? shape(own) : lesson.position(own)) * stroke;
    samples.push({ beat, deg: Math.round(deg * 10) / 10 }); // the platter counts tenths of a degree
    if (fader) {
      const value = Math.round(fader(own) * 127) / 127;
      if (value !== lastValue) faderSamples.push({ beat, value });
      lastValue = value;
    }
  }
  return { samples, faderSamples };
}

// Deck 1: silent at the right-hand end, sound from 5% in.
const cal: FaderCal = { closedEnd: 1, cutIn: 0.05 };
const OPEN = 0.8;
const SHUT = 1;
/** A fader hand that shuts `cut` beats from each turn and opens `reopen` beats after it. */
const chirpHand =
  ({ cut = -0.1, reopen = 0, neverReopen = false }: { cut?: number; reopen?: number; neverReopen?: boolean } = {}): Hand =>
  (beat) => {
    if (beat < 0) return OPEN;
    const turn = Math.round(beat * 2) / 2; // the nearest direction change
    const since = beat - turn;
    if (neverReopen && beat >= 0.5 + cut) return SHUT;
    return since >= cut && since < reopen ? SHUT : OPEN;
  };

function score(lesson: Lesson, take: Take): { result: ScoreResult; sum: Summary } {
  const result = scoreAttempt(take.samples, lesson, beatMs, lesson.fader ? { samples: take.faderSamples, cal } : null);
  return { result, sum: summarise(result) };
}
const stat = (sum: Summary, key: StatKey) => sum.stats.find((s) => s.key === key);

/** The result's fader section, which must be there and of this style. */
function faderOf<S extends FaderStyle>(result: ScoreResult, style: S): Extract<FaderResult, { style: S }> {
  const f = result.fader;
  if (!f || f.style !== style) throw new Error(`Expected a "${style}" fader result, got ${f ? String(f.style) : "none"}`);
  return f as Extract<FaderResult, { style: S }>;
}
const num = (value: number | null): number => {
  if (value === null) throw new Error("Expected a number, got null");
  return value;
};
const ratings = (sum: Summary) => sum.stats.map((s) => `${s.key}:${s.rating}`).join(" ");

// ---------------------------------------------------------------- lessons as data

describe("lessons as data", () => {
  it("lessons defined in order", () => {
    check(LESSONS.map((l) => l.id).join() === "baby,chirp,forwards,transformer,flare,tear,two-click-flare,orbit,crab", LESSONS.map((l) => l.id).join());
  });
  it("baby record curve matches the original formula", () => {
    let worst = 0;
    for (let b = 0; b < 8; b += 0.001) {
      worst = Math.max(worst, Math.abs(baby.position(b) - (70 * (1 - Math.cos(2 * Math.PI * b))) / 2), Math.abs(baby.velocity(b) - 70 * Math.PI * Math.sin(2 * Math.PI * b)));
    }
    check(worst < 1e-9, `worst difference ${worst.toExponential(1)}`);
  });
  it("baby turnarounds: low on each beat, high halfway", () => {
    const turns = baby.turnarounds();
    check(turns.length === 16 && turns.every((t, i) => t.kind === (i % 2 ? "high" : "low") && t.beat === i / 2));
  });
  it("chirp fader: open at 0.2, shut at 0.45 and 0.95, open at 0.5", () => {
    check(chirp.faderOpen(0.2) && !chirp.faderOpen(0.45) && !chirp.faderOpen(0.95) && chirp.faderOpen(0.5) && chirp.faderOpen(3.0));
  });
  it("chirp example shuts 0.1 beat before each turn and opens on it", () => {
    const { cutBeats, reopenBeats } = chirp.faderTargets;
    check(Math.abs(num(cutBeats) + 0.1) < 0.006 && Math.abs(num(reopenBeats)) < 0.006, JSON.stringify(chirp.faderTargets));
  });
  it("baby has no fader lane", () => {
    check(baby.fader === null && baby.faderOpen(0.45));
  });
});

// ---------------------------------------------------------------- baby scratch, unchanged

describe("baby scratch", () => {
  const babyCases: Record<string, PlayOptions> = {
    perfect: {},
    late80: { lateMs: 80 },
    fast: { tempo: 1.03 },
    short: { stroke: 0.8 },
    pushCentred: { lateMs: -beatMs / 4 },
  };
  for (const [name, opts] of Object.entries(babyCases)) {
    it(`baby ${name}: no fader section`, () => {
      const { sum, result } = score(baby, play(baby, opts));
      check(result.fader === undefined && !stat(sum, "strokesRight"));
    });
  }
  it("baby perfect: complete, everything on target", () => {
    const { sum } = score(baby, play(baby));
    check(sum.complete && sum.stats.every((s) => s.rating === 0), sum.focus);
  });
  it("baby push centred on the click is reported as early", () => {
    const { sum } = score(baby, play(baby, { lateMs: -beatMs / 4 }));
    check(/a step ahead/.test(sum.focus), sum.focus);
  });
});

// ---------------------------------------------------------------- chirp

describe("chirp", () => {
  describe("perfect", () => {
    const { sum, result } = score(chirp, play(chirp, { fader: chirpHand() }));
    const f = faderOf(result, "cuts");
    it("chirp perfect: 16 of 16 chirps, complete", () => {
      check(f.right === 16 && f.expected === 16 && sum.complete, `${f.right} of ${f.expected}, ${sum.headline}`);
    });
    it("chirp perfect: shut about 67 ms before the turn", () => {
      check(Math.abs(num(f.cutMs) - num(f.idealCutMs)) < 10, `cut ${Math.round(num(f.cutMs))} ms, ideal ${Math.round(num(f.idealCutMs))} ms`);
    });
    it("chirp perfect: opens on the turn", () => {
      check(Math.abs(num(f.reopenMs)) < 10, `reopen ${Math.round(num(f.reopenMs))} ms`);
    });
    it("chirp perfect: every stat on target", () => {
      check(sum.stats.every((s) => s.rating === 0), ratings(sum));
    });
  });
  describe("shut late", () => {
    const { sum, result } = score(chirp, play(chirp, { fader: chirpHand({ cut: 0.05, reopen: 0.15 }) }));
    const f = faderOf(result, "cuts");
    it("chirp shut late (after the turn): still counted, cut reported late", () => {
      check(f.right >= 14 && num(f.cutMs) > 20, `${f.right} chirps, cut ${Math.round(num(f.cutMs))} ms`);
    });
    it("chirp shut late: focus is to shut sooner", () => {
      check(/sooner/.test(sum.focus), sum.focus);
    });
  });
  it("chirp shut early: cut reported early, focus is to shut later", () => {
    const { sum, result } = score(chirp, play(chirp, { fader: chirpHand({ cut: -0.3 }) }));
    const f = faderOf(result, "cuts");
    check(num(f.cutMs) < -150 && /later/.test(sum.focus), `cut ${Math.round(num(f.cutMs))} ms; ${sum.focus}`);
  });
  describe("fader left open", () => {
    const { sum, result } = score(chirp, play(chirp, { fader: () => OPEN }));
    const f = faderOf(result, "cuts");
    it("chirp with the fader left open: no chirps, not complete", () => {
      check(f.right === 0 && !sum.complete && !f.moved);
    });
    it("chirp with the fader left open: focus says it never crossed", () => {
      check(/never crossed/.test(sum.focus), sum.focus);
    });
  });
  it("chirp with the fader shut after the first push: 1 chirp, focus on opening", () => {
    const { sum, result } = score(chirp, play(chirp, { fader: chirpHand({ neverReopen: true }) }));
    const f = faderOf(result, "cuts");
    check(f.right <= 1 && /silent|open/.test(sum.focus), `${f.right} chirps; ${sum.focus}`);
  });
  it("chirp slow to reopen: reopen reported about 133 ms late, focus is to flick it", () => {
    const { sum, result } = score(chirp, play(chirp, { fader: chirpHand({ reopen: 0.2 }) }));
    const f = faderOf(result, "cuts");
    check(num(f.reopenMs) > 100 && /flick/.test(sum.focus), `reopen ${Math.round(num(f.reopenMs))} ms; ${sum.focus}`);
  });
  it("chirp early on the clicks: chirps all there, timing is the thing to work on", () => {
    // The fader is judged against the hand's own turns: a take 150 ms early with a perfect fader hand still chirps.
    const { sum, result } = score(chirp, play(chirp, { lateMs: -150, fader: chirpHand() }));
    const f = faderOf(result, "cuts");
    check(f.right >= 15 && /Timing/.test(sum.focus), `${f.right} chirps; ${sum.focus}`);
  });
  it("chirp on deck 2 (silent at the left): 16 chirps", () => {
    // Deck 2, silent at the left-hand end; the same hand mirrored.
    const take = play(chirp, { fader: (b) => 1 - chirpHand()(b) });
    const result = scoreAttempt(take.samples, chirp, beatMs, { samples: take.faderSamples, cal: { closedEnd: 0, cutIn: 0.05 } });
    const f = faderOf(result, "cuts");
    check(f.right === 16, `${f.right}`);
  });
  it("cut-in set past where the hand opens: every stroke heard as shut, no chirps", () => {
    // A guessed cut-in further in than the hand travels: the fader never counts as shut.
    const take = play(chirp, { fader: chirpHand() });
    const result = scoreAttempt(take.samples, chirp, beatMs, { samples: take.faderSamples, cal: { closedEnd: 1, cutIn: 0.25 } });
    const f = faderOf(result, "cuts");
    check(f.right === 0 && f.silentWrong === 16, `${f.silentWrong} silent`);
  });
  it("a saved chirp result survives JSON", () => {
    const { result } = score(chirp, play(chirp, { fader: chirpHand() }));
    const saved = JSON.parse(JSON.stringify(result)) as ScoreResult;
    check(summarise(saved).headline === summarise(result).headline);
  });
  it("an old-shape chirp result still summarises", () => {
    // A chirp take saved before the fader styles existed: { chirps, heard, shut, ... } and no style.
    const old: FaderResult = { cal, expected: 16, strokes: 16, heard: 16, shut: 12, chirps: 12, stayedShut: 0, cutMs: -60, reopenMs: 5, idealCutMs: -66, idealReopenMs: 0, moved: true };
    const { result } = score(chirp, play(chirp, { fader: chirpHand() }));
    const sum = summarise({ ...result, fader: old });
    const main = stat(sum, "strokesRight");
    check(main?.value === "12 of 16" && main.label === "Chirps" && sum.complete, `${main?.value}; ${sum.headline}`);
  });
});

// ---------------------------------------------------------------- forwards

describe("forwards", () => {
  const forwards = faderLessonOf("forwards");
  /** A forwards hand: open from `reopen` after each click until `cut` from the top turn; optionally open again late in the pull. */
  const forwardHand =
    ({ cut = -0.05, reopen = 0, openInPull = false, skipEvery = 0 }: { cut?: number; reopen?: number; openInPull?: boolean; skipEvery?: number } = {}): Hand =>
    (beat) => {
      if (beat < 0) return OPEN;
      const k = Math.floor(beat);
      const u = beat - k;
      if (skipEvery && k % skipEvery === 1) return SHUT;
      if (u >= reopen && u < 0.5 + cut) return OPEN;
      if (openInPull && u >= 0.7) return OPEN;
      return SHUT;
    };

  it("forwards plan: push heard and shut at its end, pull silent", () => {
    const e = forwards.strokeExpect;
    const { high, low } = e;
    if (!high || !low) throw new Error("The forwards plan has no push or no pull");
    check(high.heard && high.shutAtEnd && !low.heard && low.shutAtEnd && Math.abs(num(high.cutBeats) + 0.05) < 0.002 && low.reopenBeats === 0 && high.reopenBeats === null, JSON.stringify(e));
  });
  describe("perfect", () => {
    const { sum, result } = score(forwards, play(forwards, { fader: forwardHand() }));
    const f = faderOf(result, "cuts");
    it("forwards perfect: 16 of 16, complete, every stat on target", () => {
      check(f.right === 16 && sum.complete && sum.stats.every((x) => x.rating === 0), `${f.right}; ${ratings(sum)}`);
    });
    it("forwards: the main number is labelled Forwards", () => {
      check(stat(sum, "strokesRight")?.label === "Forwards");
    });
    it("forwards perfect: shut about 33 ms before the top, open on the click", () => {
      check(Math.abs(num(f.cutMs) - num(f.idealCutMs)) < 10 && Math.abs(num(f.reopenMs)) < 10, `cut ${Math.round(num(f.cutMs))} / ${Math.round(num(f.idealCutMs))}, reopen ${Math.round(num(f.reopenMs))}`);
    });
  });
  it("forwards with the fader opened halfway through each pull: pulls heard, focus says keep the pull silent", () => {
    const { sum, result } = score(forwards, play(forwards, { fader: forwardHand({ openInPull: true }) }));
    const f = faderOf(result, "cuts");
    check(f.heardWrong >= 6 && /pull back should be silent/.test(sum.focus), `${f.heardWrong} pulls heard; ${sum.focus}`);
  });
  it("chirp hand on forwards: not complete, pulls reported heard", () => {
    // A chirp hand on the forwards lesson: the pulls are heard.
    const { sum, result } = score(forwards, play(forwards, { fader: chirpHand() }));
    const f = faderOf(result, "cuts");
    check(!sum.complete && f.heardWrong >= 6 && /silent/.test(sum.focus), `${f.right} right; ${sum.focus}`);
  });
  it("forwards shut late (after the top): counted, focus is to shut sooner", () => {
    const { sum, result } = score(forwards, play(forwards, { fader: forwardHand({ cut: 0.04 }) }));
    const f = faderOf(result, "cuts");
    check(f.right >= 14 && num(f.cutMs) > 20 && /sooner/.test(sum.focus), `${f.right}; cut ${Math.round(num(f.cutMs))}; ${sum.focus}`);
  });
  it("forwards with every other push left shut: silent pushes reported", () => {
    const { sum, result } = score(forwards, play(forwards, { fader: forwardHand({ skipEvery: 2 }) }));
    const f = faderOf(result, "cuts");
    check(f.silentWrong >= 3 && /silent all the way/.test(sum.focus), `${f.silentWrong} silent; ${sum.focus}`);
  });
  it("forwards opened late on the push: reopen reported late", () => {
    const { sum, result } = score(forwards, play(forwards, { fader: forwardHand({ reopen: 0.15 }) }));
    const f = faderOf(result, "cuts");
    check(num(f.reopenMs) > 60 && (stat(sum, "reopen")?.rating ?? 0) > 0, `reopen ${Math.round(num(f.reopenMs))} ms`);
  });
  it("forwards as releases at 90 a minute: complete, 16 forwards", () => {
    // A release at 90 a minute: let go on the click, the record runs at normal speed (200° a second) until caught
    // at 70°, which takes 0.525 of a beat, then is pulled back over the rest of the beat. Linear, not eased.
    const runBeats = 70 / 200 / (beatMs / 1000);
    const release: Hand = (beat) => {
      const u = beat - Math.floor(beat);
      return u < runBeats ? (70 * u) / runBeats : 70 * (1 - (1 - Math.cos((Math.PI * (u - runBeats)) / (1 - runBeats))) / 2);
    };
    const hand: Hand = (beat) => (beat < 0 ? OPEN : beat - Math.floor(beat) < runBeats - 0.05 ? OPEN : SHUT);
    const { sum, result } = score(forwards, play(forwards, { shape: release, fader: hand }));
    const f = faderOf(result, "cuts");
    check(sum.complete && f.right >= 15, `${f.right}; ${sum.headline} ${sum.focus}`);
  });
});

// ---------------------------------------------------------------- transformer

describe("transformer", () => {
  const transformer = faderLessonOf("transformer");
  /** A transformer hand: shut, tapped open for `length` beats every half beat, `late` beats after the grid. */
  const tapHand =
    ({ length = 0.15, late = 0, every = 0.5, restOpen = false }: { length?: number; late?: number; every?: number; restOpen?: boolean } = {}): Hand =>
    (beat) => {
      if (restOpen) return OPEN;
      if (beat < 0) return SHUT;
      const u = beat - late - Math.floor((beat - late) / every) * every;
      return beat - late >= 0 && u < length ? OPEN : SHUT;
    };

  it("transformer plan: 16 taps of 0.15 beat, on the beat and half beat, fader resting shut", () => {
    check(
      transformer.faderTaps.length === 16 && transformer.faderTaps.every((t, i) => Math.abs(t.at - i / 2) < 1e-9 && Math.abs(t.length - 0.15) < 1e-9) && !transformer.faderOpen(-1),
      `${transformer.faderTaps.length} taps`,
    );
  });
  it("transformer record: 8 turns, a beat apart", () => {
    check(transformer.turnarounds().length === 8 && transformer.turnarounds()[1]?.beat === 1);
  });
  describe("perfect", () => {
    const { sum, result } = score(transformer, play(transformer, { fader: tapHand() }));
    const f = faderOf(result, "taps");
    it("transformer perfect: 16 of 16 taps, complete, every stat on target", () => {
      check(f.right === 16 && f.extra === 0 && sum.complete && sum.stats.every((x) => x.rating === 0), `${f.right}, ${f.extra} extra; ${ratings(sum)}`);
    });
    it("transformer perfect: taps on the beat, about 100 ms long", () => {
      check(Math.abs(num(f.tapMs)) < 10 && Math.abs(num(f.tapLengthMs) - 100) < 10, `${Math.round(num(f.tapMs))} ms, ${Math.round(num(f.tapLengthMs))} ms long`);
    });
  });
  it("transformer taps 80 ms late: counted, focus is to tap sooner", () => {
    const { sum, result } = score(transformer, play(transformer, { fader: tapHand({ late: 0.12 }) }));
    const f = faderOf(result, "taps");
    check(f.right >= 15 && num(f.tapMs) > 60 && /sooner/.test(sum.focus), `${Math.round(num(f.tapMs))} ms; ${sum.focus}`);
  });
  it("transformer long taps: tap length to work on, focus is shorter taps", () => {
    const { sum, result } = score(transformer, play(transformer, { fader: tapHand({ length: 0.4 }) }));
    const f = faderOf(result, "taps");
    check(stat(sum, "tapLength")?.rating === 2 && /shorter/.test(sum.focus), `${Math.round(num(f.tapLengthMs))} ms; ${sum.focus}`);
  });
  it("transformer with the fader left open: no taps, focus is to rest it shut", () => {
    const { sum, result } = score(transformer, play(transformer, { fader: tapHand({ restOpen: true }) }));
    const f = faderOf(result, "taps");
    check(f.right === 0 && !sum.complete && /Rest the fader shut/.test(sum.focus), sum.focus);
  });
  it("transformer tapping only on the beat: 8 of 16, not complete", () => {
    const { sum, result } = score(transformer, play(transformer, { fader: tapHand({ every: 1 }) }));
    const f = faderOf(result, "taps");
    check(f.right === 8 && !sum.complete && /every beat and every half beat/.test(sum.focus), `${f.right}; ${sum.focus}`);
  });
  it("transformer tapping on every quarter: extra taps reported", () => {
    const { sum, result } = score(transformer, play(transformer, { fader: tapHand({ every: 0.25, length: 0.1 }) }));
    const f = faderOf(result, "taps");
    check(f.extra >= 14 && !sum.complete && /taps in between/.test(sum.focus), `${f.extra} extra; ${sum.focus}`);
  });
  it("transformer record rushing: drift advice speaks of a full beat", () => {
    const { sum } = score(transformer, play(transformer, { fader: tapHand(), tempo: 1.04 }));
    check(!/half beat/.test(sum.focus), sum.focus);
  });
});

// ---------------------------------------------------------------- flare

describe("flare", () => {
  const flare = faderLessonOf("flare");
  /** A flare hand: open, clicked shut for `length` beats centred `places` of the way through each half-beat stroke. */
  const flareHand =
    ({ places = [0.5], length = 0.1, skipEvery = 0 }: { places?: number[]; length?: number; skipEvery?: number } = {}): Hand =>
    (beat) => {
      if (beat < 0) return OPEN;
      const stroke = Math.floor(beat * 2);
      if (skipEvery && stroke % skipEvery === 1) return OPEN;
      const u = (beat * 2 - stroke) / 2; // beats into this stroke
      return places.some((p) => Math.abs(u - p * 0.5) < length / 2) ? SHUT : OPEN;
    };

  it("flare plan: one click in the middle of each stroke, turns open, heard", () => {
    const e = flare.strokeExpect;
    const { high, low } = e;
    if (!high || !low) throw new Error("The flare plan has no push or no pull");
    check(high.clicks === 1 && low.clicks === 1 && Math.abs(num(high.clickPlace) - 0.5) < 0.01 && high.openAtTurn && low.openAtTurn && flare.faderOpen(-1), JSON.stringify(e));
  });
  describe("perfect", () => {
    const { sum, result } = score(flare, play(flare, { fader: flareHand() }));
    const f = faderOf(result, "clicks");
    it("flare perfect: 16 of 16 flares, complete, every stat on target", () => {
      check(f.right === 16 && sum.complete && sum.stats.every((x) => x.rating === 0), `${f.right}; ${ratings(sum)}`);
    });
    it("flare perfect: clicks in the middle, every turn heard", () => {
      check(Math.abs(num(f.clickPlace) - 0.5) < 0.03 && f.turnsOpen === 16, `place ${num(f.clickPlace).toFixed(2)}, turns ${f.turnsOpen}`);
    });
    it("flare: the main number is labelled Flares", () => {
      check(stat(sum, "flares")?.label === "Flares");
    });
  });
  it("flare clicks early in the stroke: place reported, focus is to click later", () => {
    const { sum, result } = score(flare, play(flare, { fader: flareHand({ places: [0.25] }) }));
    const f = faderOf(result, "clicks");
    check(num(f.clickPlace) < 0.35 && /later/.test(sum.focus), `place ${num(f.clickPlace).toFixed(2)}; ${sum.focus}`);
  });
  it("flare with two clicks per stroke: not counted, focus is one click", () => {
    const { sum, result } = score(flare, play(flare, { fader: flareHand({ places: [0.3, 0.7], length: 0.06 }) }));
    const f = faderOf(result, "clicks");
    check(f.right <= 1 && f.extraClicks >= 14 && /One click per stroke/.test(sum.focus), `${f.extraClicks} with extra; ${sum.focus}`);
  });
  it("flare with the fader never moved: no flares, focus says it never crossed", () => {
    const { sum, result } = score(flare, play(flare, { fader: () => OPEN }));
    const f = faderOf(result, "clicks");
    check(f.right === 0 && /never crossed/.test(sum.focus), sum.focus);
  });
  it("chirp hand on flare: turns shut, focus says keep the turns open", () => {
    // A chirp hand on the flare: shut at the turns, no clicks in the middle.
    const { sum, result } = score(flare, play(flare, { fader: chirpHand() }));
    const f = faderOf(result, "clicks");
    check(f.right <= 1 && f.turnsOpen <= 6 && /open as the record turns/.test(sum.focus), `${f.turnsOpen} turns open; ${sum.focus}`);
  });
  it("flare missing every other click: 8 of 16, not complete, focus is to click every stroke", () => {
    const { sum, result } = score(flare, play(flare, { fader: flareHand({ skipEvery: 2 }) }));
    const f = faderOf(result, "clicks");
    check(f.right === 8 && !sum.complete && /every stroke/.test(sum.focus), `${f.right}; ${sum.focus}`);
  });
  it("flare on deck 2: 16 flares", () => {
    // Deck 2, silent at the left: the same hand mirrored.
    const take = play(flare, { fader: (b) => 1 - flareHand()(b) });
    const result = scoreAttempt(take.samples, flare, beatMs, { samples: take.faderSamples, cal: { closedEnd: 0, cutIn: 0.05 } });
    const f = faderOf(result, "clicks");
    check(f.right === 16, `${f.right}`);
  });
});
