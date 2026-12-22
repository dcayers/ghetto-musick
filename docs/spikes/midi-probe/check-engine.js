/* global console, process */
/**
 * Checks the lesson maths against simulated takes with known mistakes.
 * Run from the repo root: node docs/spikes/midi-probe/check-engine.js
 *
 * Pass a path to an older scratch-engine.js as the first argument to also
 * check that the baby scratch scores exactly as it did before.
 */
import { scoreAttempt, summarise } from "./scratch-engine.js";
import { LESSONS, lessonById } from "./lessons.js";
import { EQ_CENTRE, controlFor, defineTransition, scoreTransition, summariseTransition } from "./transition-engine.js";
import { TRANSITIONS, transitionById } from "./transitions.js";
import { eqDb, faderGain, filterSetting, makeLoop } from "./loops.js";

let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? `  (${detail})` : ""}`);
};

const baby = lessonById("baby");
const chirp = lessonById("chirp");
const BPM = 90;
const beatMs = 60000 / BPM;
const STEP = 2 / beatMs; // a sample every 2 ms, as the platter sends about 500 a second

/**
 * A take played by a simulated hand. lateMs shifts every move; tempo scales
 * the hand's speed; stroke scales its size. fader(beat) returns the
 * crossfader position 0..1 that the hand has at that beat, or omit it.
 */
function play(lesson, { lateMs = 0, tempo = 1, stroke = 1, fader = null, shape = null } = {}) {
  const samples = [];
  const faderSamples = [];
  let lastValue = null;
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
const cal = { closedEnd: 1, cutIn: 0.05 };
const OPEN = 0.8;
const SHUT = 1;
/** A fader hand that shuts `cut` beats from each turn and opens `reopen` beats after it. */
const chirpHand = ({ cut = -0.1, reopen = 0, neverReopen = false } = {}) => (beat) => {
  if (beat < 0) return OPEN;
  const turn = Math.round(beat * 2) / 2; // the nearest direction change
  const since = beat - turn;
  if (neverReopen && beat >= 0.5 + cut) return SHUT;
  return since >= cut && since < reopen ? SHUT : OPEN;
};

function score(lesson, take) {
  const result = scoreAttempt(take.samples, lesson, beatMs, lesson.fader ? { samples: take.faderSamples, cal } : null);
  return { result, sum: summarise(result) };
}
const stat = (sum, key) => sum.stats.find((s) => s.key === key);

// ---------------------------------------------------------------- lessons as data

check("lessons defined in order", LESSONS.map((l) => l.id).join() === "baby,chirp,forwards,transformer,flare,tear,two-click-flare,orbit,crab", LESSONS.map((l) => l.id).join());
let worst = 0;
for (let b = 0; b < 8; b += 0.001) {
  worst = Math.max(worst, Math.abs(baby.position(b) - (70 * (1 - Math.cos(2 * Math.PI * b))) / 2), Math.abs(baby.velocity(b) - 70 * Math.PI * Math.sin(2 * Math.PI * b)));
}
check("baby record curve matches the original formula", worst < 1e-9, `worst difference ${worst.toExponential(1)}`);
const turns = baby.turnarounds();
check("baby turnarounds: low on each beat, high halfway", turns.length === 16 && turns.every((t, i) => t.kind === (i % 2 ? "high" : "low") && t.beat === i / 2));
check("chirp fader: open at 0.2, shut at 0.45 and 0.95, open at 0.5", chirp.faderOpen(0.2) && !chirp.faderOpen(0.45) && !chirp.faderOpen(0.95) && chirp.faderOpen(0.5) && chirp.faderOpen(3.0));
check("chirp example shuts 0.1 beat before each turn and opens on it", Math.abs(chirp.faderTargets.cutBeats + 0.1) < 0.006 && Math.abs(chirp.faderTargets.reopenBeats) < 0.006, JSON.stringify(chirp.faderTargets));
check("baby has no fader lane", baby.fader === null && baby.faderOpen(0.45));

// ---------------------------------------------------------------- baby scratch, unchanged

const babyCases = {
  perfect: {},
  late80: { lateMs: 80 },
  fast: { tempo: 1.03 },
  short: { stroke: 0.8 },
  pushCentred: { lateMs: -beatMs / 4 },
};
for (const [name, opts] of Object.entries(babyCases)) {
  const { sum, result } = score(baby, play(baby, opts));
  check(`baby ${name}: no fader section`, result.fader === undefined && !stat(sum, "strokesRight"));
}
{
  const { sum } = score(baby, play(baby));
  check("baby perfect: complete, everything on target", sum.complete && sum.stats.every((s) => s.rating === 0), sum.focus);
}
{
  const { sum } = score(baby, play(baby, { lateMs: -beatMs / 4 }));
  check("baby push centred on the click is reported as early", /a step ahead/.test(sum.focus), sum.focus);
}

const oldEngine = process.argv[2];
if (oldEngine) {
  const old = await import(oldEngine);
  for (const [name, opts] of Object.entries(babyCases)) {
    const take = play(baby, opts);
    const before = old.summarise(old.scoreAttempt(take.samples, old.babyScratch, beatMs));
    const after = summarise(scoreAttempt(take.samples, baby, beatMs));
    check(`baby ${name}: same scorecard as the old engine`, JSON.stringify(before) === JSON.stringify(after));
  }
}

// ---------------------------------------------------------------- chirp

{
  const { sum, result } = score(chirp, play(chirp, { fader: chirpHand() }));
  const f = result.fader;
  check("chirp perfect: 16 of 16 chirps, complete", f.right === 16 && f.expected === 16 && sum.complete, `${f.right} of ${f.expected}, ${sum.headline}`);
  check("chirp perfect: shut about 67 ms before the turn", Math.abs(f.cutMs - f.idealCutMs) < 10, `cut ${Math.round(f.cutMs)} ms, ideal ${Math.round(f.idealCutMs)} ms`);
  check("chirp perfect: opens on the turn", Math.abs(f.reopenMs) < 10, `reopen ${Math.round(f.reopenMs)} ms`);
  check("chirp perfect: every stat on target", sum.stats.every((s) => s.rating === 0), sum.stats.map((s) => `${s.key}:${s.rating}`).join(" "));
}
{
  const { sum, result } = score(chirp, play(chirp, { fader: chirpHand({ cut: 0.05, reopen: 0.15 }) }));
  check("chirp shut late (after the turn): still counted, cut reported late", result.fader.right >= 14 && result.fader.cutMs > 20, `${result.fader.right} chirps, cut ${Math.round(result.fader.cutMs)} ms`);
  check("chirp shut late: focus is to shut sooner", /sooner/.test(sum.focus), sum.focus);
}
{
  const { sum, result } = score(chirp, play(chirp, { fader: chirpHand({ cut: -0.3 }) }));
  check("chirp shut early: cut reported early, focus is to shut later", result.fader.cutMs < -150 && /later/.test(sum.focus), `cut ${Math.round(result.fader.cutMs)} ms; ${sum.focus}`);
}
{
  const { sum, result } = score(chirp, play(chirp, { fader: () => OPEN }));
  check("chirp with the fader left open: no chirps, not complete", result.fader.right === 0 && !sum.complete && !result.fader.moved);
  check("chirp with the fader left open: focus says it never crossed", /never crossed/.test(sum.focus), sum.focus);
}
{
  const { sum, result } = score(chirp, play(chirp, { fader: chirpHand({ neverReopen: true }) }));
  check("chirp with the fader shut after the first push: 1 chirp, focus on opening", result.fader.right <= 1 && /silent|open/.test(sum.focus), `${result.fader.right} chirps; ${sum.focus}`);
}
{
  const { sum, result } = score(chirp, play(chirp, { fader: chirpHand({ reopen: 0.2 }) }));
  check("chirp slow to reopen: reopen reported about 133 ms late, focus is to flick it", result.fader.reopenMs > 100 && /flick/.test(sum.focus), `reopen ${Math.round(result.fader.reopenMs)} ms; ${sum.focus}`);
}
{
  // The fader is judged against the hand's own turns: a take 150 ms early with a perfect fader hand still chirps.
  const { sum, result } = score(chirp, play(chirp, { lateMs: -150, fader: chirpHand() }));
  check("chirp early on the clicks: chirps all there, timing is the thing to work on", result.fader.right >= 15 && /Timing/.test(sum.focus), `${result.fader.right} chirps; ${sum.focus}`);
}
{
  // Deck 2, silent at the left-hand end; the same hand mirrored.
  const take = play(chirp, { fader: (b) => 1 - chirpHand()(b) });
  const result = scoreAttempt(take.samples, chirp, beatMs, { samples: take.faderSamples, cal: { closedEnd: 0, cutIn: 0.05 } });
  check("chirp on deck 2 (silent at the left): 16 chirps", result.fader.right === 16, `${result.fader.right}`);
}
{
  // A guessed cut-in further in than the hand travels: the fader never counts as shut.
  const take = play(chirp, { fader: chirpHand() });
  const result = scoreAttempt(take.samples, chirp, beatMs, { samples: take.faderSamples, cal: { closedEnd: 1, cutIn: 0.25 } });
  check("cut-in set past where the hand opens: every stroke heard as shut, no chirps", result.fader.right === 0 && result.fader.silentWrong === 16, `${result.fader.silentWrong} silent`);
}
{
  const { result } = score(chirp, play(chirp, { fader: chirpHand() }));
  check("a saved chirp result survives JSON", summarise(JSON.parse(JSON.stringify(result))).headline === summarise(result).headline);
}

{
  // A chirp take saved before the fader styles existed: { chirps, heard, shut, ... } and no style.
  const old = { cal, expected: 16, strokes: 16, heard: 16, shut: 12, chirps: 12, stayedShut: 0, cutMs: -60, reopenMs: 5, idealCutMs: -66, idealReopenMs: 0, moved: true };
  const { result } = score(chirp, play(chirp, { fader: chirpHand() }));
  const sum = summarise({ ...result, fader: old });
  check("an old-shape chirp result still summarises", stat(sum, "strokesRight")?.value === "12 of 16" && stat(sum, "strokesRight").label === "Chirps" && sum.complete, `${stat(sum, "strokesRight")?.value}; ${sum.headline}`);
}

// ---------------------------------------------------------------- forwards

const forwards = lessonById("forwards");
/** A forwards hand: open from `reopen` after each click until `cut` from the top turn; optionally open again late in the pull. */
const forwardHand = ({ cut = -0.05, reopen = 0, openInPull = false, skipEvery = 0 } = {}) => (beat) => {
  if (beat < 0) return OPEN;
  const k = Math.floor(beat);
  const u = beat - k;
  if (skipEvery && k % skipEvery === 1) return SHUT;
  if (u >= reopen && u < 0.5 + cut) return OPEN;
  if (openInPull && u >= 0.7) return OPEN;
  return SHUT;
};
{
  const e = forwards.strokeExpect;
  check("forwards plan: push heard and shut at its end, pull silent", e.high.heard && e.high.shutAtEnd && !e.low.heard && e.low.shutAtEnd && Math.abs(e.high.cutBeats + 0.05) < 0.002 && e.low.reopenBeats === 0 && e.high.reopenBeats === null, JSON.stringify(e));
}
{
  const { sum, result } = score(forwards, play(forwards, { fader: forwardHand() }));
  const f = result.fader;
  check("forwards perfect: 16 of 16, complete, every stat on target", f.right === 16 && sum.complete && sum.stats.every((x) => x.rating === 0), `${f.right}; ${sum.stats.map((x) => `${x.key}:${x.rating}`).join(" ")}`);
  check("forwards: the main number is labelled Forwards", stat(sum, "strokesRight")?.label === "Forwards");
  check("forwards perfect: shut about 33 ms before the top, open on the click", Math.abs(f.cutMs - f.idealCutMs) < 10 && Math.abs(f.reopenMs) < 10, `cut ${Math.round(f.cutMs)} / ${Math.round(f.idealCutMs)}, reopen ${Math.round(f.reopenMs)}`);
}
{
  const { sum, result } = score(forwards, play(forwards, { fader: forwardHand({ openInPull: true }) }));
  check("forwards with the fader opened halfway through each pull: pulls heard, focus says keep the pull silent", result.fader.heardWrong >= 6 && /pull back should be silent/.test(sum.focus), `${result.fader.heardWrong} pulls heard; ${sum.focus}`);
}
{
  // A chirp hand on the forwards lesson: the pulls are heard.
  const { sum, result } = score(forwards, play(forwards, { fader: chirpHand() }));
  check("chirp hand on forwards: not complete, pulls reported heard", !sum.complete && result.fader.heardWrong >= 6 && /silent/.test(sum.focus), `${result.fader.right} right; ${sum.focus}`);
}
{
  const { sum, result } = score(forwards, play(forwards, { fader: forwardHand({ cut: 0.04 }) }));
  check("forwards shut late (after the top): counted, focus is to shut sooner", result.fader.right >= 14 && result.fader.cutMs > 20 && /sooner/.test(sum.focus), `${result.fader.right}; cut ${Math.round(result.fader.cutMs)}; ${sum.focus}`);
}
{
  const { sum, result } = score(forwards, play(forwards, { fader: forwardHand({ skipEvery: 2 }) }));
  check("forwards with every other push left shut: silent pushes reported", result.fader.silentWrong >= 3 && /silent all the way/.test(sum.focus), `${result.fader.silentWrong} silent; ${sum.focus}`);
}
{
  const { sum, result } = score(forwards, play(forwards, { fader: forwardHand({ reopen: 0.15 }) }));
  check("forwards opened late on the push: reopen reported late", result.fader.reopenMs > 60 && stat(sum, "reopen").rating > 0, `reopen ${Math.round(result.fader.reopenMs)} ms`);
}

{
  // A release at 90 a minute: let go on the click, the record runs at normal speed (200° a second) until caught
  // at 70°, which takes 0.525 of a beat, then is pulled back over the rest of the beat. Linear, not eased.
  const runBeats = 70 / 200 / (beatMs / 1000);
  const release = (beat) => {
    const u = beat - Math.floor(beat);
    return u < runBeats ? (70 * u) / runBeats : 70 * (1 - (1 - Math.cos((Math.PI * (u - runBeats)) / (1 - runBeats))) / 2);
  };
  const hand = (beat) => (beat < 0 ? OPEN : beat - Math.floor(beat) < runBeats - 0.05 ? OPEN : SHUT);
  const { sum, result } = score(forwards, play(forwards, { shape: release, fader: hand }));
  check("forwards as releases at 90 a minute: complete, 16 forwards", sum.complete && result.fader.right >= 15, `${result.fader.right}; ${sum.headline} ${sum.focus}`);
}

// ---------------------------------------------------------------- transformer

const transformer = lessonById("transformer");
/** A transformer hand: shut, tapped open for `length` beats every half beat, `late` beats after the grid. */
const tapHand = ({ length = 0.15, late = 0, every = 0.5, restOpen = false } = {}) => (beat) => {
  if (restOpen) return OPEN;
  if (beat < 0) return SHUT;
  const u = beat - late - Math.floor((beat - late) / every) * every;
  return beat - late >= 0 && u < length ? OPEN : SHUT;
};
{
  check("transformer plan: 16 taps of 0.15 beat, on the beat and half beat, fader resting shut", transformer.faderTaps.length === 16 && transformer.faderTaps.every((t, i) => Math.abs(t.at - i / 2) < 1e-9 && Math.abs(t.length - 0.15) < 1e-9) && !transformer.faderOpen(-1), `${transformer.faderTaps.length} taps`);
  check("transformer record: 8 turns, a beat apart", transformer.turnarounds().length === 8 && transformer.turnarounds()[1].beat === 1);
}
{
  const { sum, result } = score(transformer, play(transformer, { fader: tapHand() }));
  const f = result.fader;
  check("transformer perfect: 16 of 16 taps, complete, every stat on target", f.right === 16 && f.extra === 0 && sum.complete && sum.stats.every((x) => x.rating === 0), `${f.right}, ${f.extra} extra; ${sum.stats.map((x) => `${x.key}:${x.rating}`).join(" ")}`);
  check("transformer perfect: taps on the beat, about 100 ms long", Math.abs(f.tapMs) < 10 && Math.abs(f.tapLengthMs - 100) < 10, `${Math.round(f.tapMs)} ms, ${Math.round(f.tapLengthMs)} ms long`);
}
{
  const { sum, result } = score(transformer, play(transformer, { fader: tapHand({ late: 0.12 }) }));
  check("transformer taps 80 ms late: counted, focus is to tap sooner", result.fader.right >= 15 && result.fader.tapMs > 60 && /sooner/.test(sum.focus), `${Math.round(result.fader.tapMs)} ms; ${sum.focus}`);
}
{
  const { sum, result } = score(transformer, play(transformer, { fader: tapHand({ length: 0.4 }) }));
  check("transformer long taps: tap length to work on, focus is shorter taps", stat(sum, "tapLength").rating === 2 && /shorter/.test(sum.focus), `${Math.round(result.fader.tapLengthMs)} ms; ${sum.focus}`);
}
{
  const { sum, result } = score(transformer, play(transformer, { fader: tapHand({ restOpen: true }) }));
  check("transformer with the fader left open: no taps, focus is to rest it shut", result.fader.right === 0 && !sum.complete && /Rest the fader shut/.test(sum.focus), sum.focus);
}
{
  const { sum, result } = score(transformer, play(transformer, { fader: tapHand({ every: 1 }) }));
  check("transformer tapping only on the beat: 8 of 16, not complete", result.fader.right === 8 && !sum.complete && /every beat and every half beat/.test(sum.focus), `${result.fader.right}; ${sum.focus}`);
}
{
  const { sum, result } = score(transformer, play(transformer, { fader: tapHand({ every: 0.25, length: 0.1 }) }));
  check("transformer tapping on every quarter: extra taps reported", result.fader.extra >= 14 && !sum.complete && /taps in between/.test(sum.focus), `${result.fader.extra} extra; ${sum.focus}`);
}
{
  const { sum } = score(transformer, play(transformer, { fader: tapHand(), tempo: 1.04 }));
  check("transformer record rushing: drift advice speaks of a full beat", !/half beat/.test(sum.focus), sum.focus);
}

// ---------------------------------------------------------------- flare

const flare = lessonById("flare");
/** A flare hand: open, clicked shut for `length` beats centred `places` of the way through each half-beat stroke. */
const flareHand = ({ places = [0.5], length = 0.1, skipEvery = 0 } = {}) => (beat) => {
  if (beat < 0) return OPEN;
  const stroke = Math.floor(beat * 2);
  if (skipEvery && stroke % skipEvery === 1) return OPEN;
  const u = (beat * 2 - stroke) / 2; // beats into this stroke
  return places.some((p) => Math.abs(u - p * 0.5) < length / 2) ? SHUT : OPEN;
};
{
  const e = flare.strokeExpect;
  check("flare plan: one click in the middle of each stroke, turns open, heard", e.high.clicks === 1 && e.low.clicks === 1 && Math.abs(e.high.clickPlace - 0.5) < 0.01 && e.high.openAtTurn && e.low.openAtTurn && flare.faderOpen(-1), JSON.stringify(e));
}
{
  const { sum, result } = score(flare, play(flare, { fader: flareHand() }));
  const f = result.fader;
  check("flare perfect: 16 of 16 flares, complete, every stat on target", f.right === 16 && sum.complete && sum.stats.every((x) => x.rating === 0), `${f.right}; ${sum.stats.map((x) => `${x.key}:${x.rating}`).join(" ")}`);
  check("flare perfect: clicks in the middle, every turn heard", Math.abs(f.clickPlace - 0.5) < 0.03 && f.turnsOpen === 16, `place ${f.clickPlace.toFixed(2)}, turns ${f.turnsOpen}`);
  check("flare: the main number is labelled Flares", stat(sum, "flares")?.label === "Flares");
}
{
  const { sum, result } = score(flare, play(flare, { fader: flareHand({ places: [0.25] }) }));
  check("flare clicks early in the stroke: place reported, focus is to click later", result.fader.clickPlace < 0.35 && /later/.test(sum.focus), `place ${result.fader.clickPlace.toFixed(2)}; ${sum.focus}`);
}
{
  const { sum, result } = score(flare, play(flare, { fader: flareHand({ places: [0.3, 0.7], length: 0.06 }) }));
  check("flare with two clicks per stroke: not counted, focus is one click", result.fader.right <= 1 && result.fader.extraClicks >= 14 && /One click per stroke/.test(sum.focus), `${result.fader.extraClicks} with extra; ${sum.focus}`);
}
{
  const { sum, result } = score(flare, play(flare, { fader: () => OPEN }));
  check("flare with the fader never moved: no flares, focus says it never crossed", result.fader.right === 0 && /never crossed/.test(sum.focus), sum.focus);
}
{
  // A chirp hand on the flare: shut at the turns, no clicks in the middle.
  const { sum, result } = score(flare, play(flare, { fader: chirpHand() }));
  check("chirp hand on flare: turns shut, focus says keep the turns open", result.fader.right <= 1 && result.fader.turnsOpen <= 6 && /open as the record turns/.test(sum.focus), `${result.fader.turnsOpen} turns open; ${sum.focus}`);
}
{
  const { sum, result } = score(flare, play(flare, { fader: flareHand({ skipEvery: 2 }) }));
  check("flare missing every other click: 8 of 16, not complete, focus is to click every stroke", result.fader.right === 8 && !sum.complete && /every stroke/.test(sum.focus), `${result.fader.right}; ${sum.focus}`);
}
{
  // Deck 2, silent at the left: the same hand mirrored.
  const take = play(flare, { fader: (b) => 1 - flareHand()(b) });
  const result = scoreAttempt(take.samples, flare, beatMs, { samples: take.faderSamples, cal: { closedEnd: 0, cutIn: 0.05 } });
  check("flare on deck 2: 16 flares", result.fader.right === 16, `${result.fader.right}`);
}

// ---------------------------------------------------------------- transition lessons

const blend = transitionById("blend");
check("transition lessons defined", TRANSITIONS.map((t) => t.id).join() === "blend,long-blend,filter-sweep,echo-out,loop-build,cut,reverb-tail,backspin,genre-flip" && blend.technique === "blend" && blend.beats === 64);
check("every transition lesson draws each of its lanes once on the graph", TRANSITIONS.every((t) => {
  const drawn = t.plot.flatMap((row) => row.lanes.map(([key]) => key));
  return drawn.length === t.laneKeys.length && t.laneKeys.every((k) => drawn.includes(k));
}));
check("every transition lesson's moves have advice for each way they can go wrong", TRANSITIONS.every((t) => t.moves.every((m) => m.advice.alreadyThere && m.advice.notMoved && m.advice.notFinished && (t.pairs.some((p) => p.out === m.key || p.in === m.key) || ["late", "early", "slow", "quick"].every((k) => t.advice[m.key]?.[k]))) && t.pairs.every((p) => ["late", "early", "together", "gap"].every((k) => t.advice[p.key]?.[k]))));
check("roles map to channels both ways", controlFor("out.fader", 1) === "ch1.fader" && controlFor("in.low", 1) === "ch2.low" && controlFor("out.fader", 2) === "ch2.fader" && controlFor("in.low", 2) === "ch1.low");
check("blend example: bass swaps on bar 9, faders ramp", blend.at("in.fader", 8) === 0.5 && blend.at("out.low", 31) === EQ_CENTRE && blend.at("out.low", 33) === 0 && blend.at("in.low", 33) === EQ_CENTRE && blend.at("out.fader", 56) === 0.5);
{
  let threw = false;
  try {
    defineTransition({ id: "x", bars: 1, lanes: { "side.fader": [[0, 0]] }, moves: [] });
  } catch {
    threw = true;
  }
  check("an unknown lane is refused", threw);
}

/**
 * A take of a transition by a simulated hand: each lane is the example's,
 * changed by `hands[lane](beat)` if given, sampled every 5 ms and sent only
 * when its 7-bit value changes, as the mixer does. `twitch` adds the resting
 * faders' one-step wobble every couple of beats.
 */
function blendTake(hands = {}, { bpm = 120, twitch = false, of = blend } = {}) {
  const step = 5 / (60000 / bpm);
  const lanes = {};
  for (const key of of.laneKeys) {
    const hand = hands[key] ?? ((b) => of.at(key, b));
    const samples = [];
    let last = null;
    for (let beat = -4; beat <= of.beats + 0.3; beat += step) {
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
const scoreBlend = (lanes) => {
  const result = scoreTransition(lanes, blend, 120);
  return { result, sum: summariseTransition(result, blend) };
};
const tstat = (sum, key) => sum.stats.find((s) => s.key === key);
const shift = (key, by) => (b) => blend.at(key, b - by);

{
  const { result, sum } = scoreBlend(blendTake());
  check("blend as the example: complete, all on target, next step offered", sum.complete && sum.stats.every((s) => s.rating === 0) && sum.focus === blend.nextStep, `${sum.headline} ${sum.stats.map((s) => `${s.key}=${s.value}`).join(", ")}`);
  check("blend as the example: swap halves on the beat, no overlap", Math.abs(result.pairs[0].offset) < 0.05 && Math.abs(result.pairs[0].overlap) < 0.05, JSON.stringify(result.pairs[0]));
  const fade = result.moves.find((m) => m.key === "inFader");
  check("blend as the example: fader length matches the example", Math.abs(fade.length - fade.idealLength) < 0.5, `${fade.length} vs ${fade.idealLength}`);
}
{
  const { sum } = scoreBlend(blendTake({}, { twitch: true }));
  check("resting faders twitching a step: still complete", sum.complete, sum.headline);
}
{
  const { sum } = scoreBlend(blendTake({ "out.low": shift("out.low", 2), "in.low": shift("in.low", 2) }));
  const s = tstat(sum, "swapTiming");
  check("swap 2 beats late: to work on, not complete, focus is to swap sooner", s.rating === 2 && s.value === "2 beats late" && !sum.complete && /sooner/.test(sum.focus), `${s.value}; ${sum.focus}`);
}
{
  // The first take played on the real mixer: fades about a beat out, the swap 1.09 beats early with the knobs together.
  const { sum } = scoreBlend(blendTake({ "in.fader": shift("in.fader", 0.97), "out.low": shift("out.low", -1.09), "in.low": shift("in.low", -1.09), "out.fader": shift("out.fader", -0.77) }));
  const s = tstat(sum, "swapTiming");
  check("swap 1.09 beats early, the rest close: complete, still reads 1 beat early, and the swap is the thing to work on", sum.complete && s.rating === 1 && s.value === "1 beat early" && /Wait for the first beat of bar 9/.test(sum.focus), `${sum.headline} ${s.value}; ${sum.focus}`);
}
{
  const { sum } = scoreBlend(blendTake({ "out.low": shift("out.low", 1), "in.low": shift("in.low", -1) }));
  const s = tstat(sum, "swapOverlap");
  check("incoming bass 2 beats before outgoing: both in, coached, but still complete", s.value === "both in for 2 beats" && s.rating === 2 && sum.complete && /both played at once/.test(sum.focus), `${s.value}; ${sum.focus}`);
}
{
  const { sum } = scoreBlend(blendTake({ "out.low": shift("out.low", -1), "in.low": shift("in.low", 1) }));
  check("outgoing bass 2 beats before incoming: a gap with no bass", tstat(sum, "swapOverlap").value === "neither in for 2 beats" && /gap with no bass/.test(sum.focus), sum.focus);
}
{
  const { result, sum } = scoreBlend(blendTake({ "in.fader": () => 1 }));
  check("incoming fader left up from the start: not complete, focus is to start it down", result.moves[0].alreadyThere && !sum.complete && /all the way down/.test(sum.focus), sum.focus);
}
{
  const { result, sum } = scoreBlend(blendTake({ "out.fader": (b) => Math.max(0.5, blend.at("out.fader", b)) }));
  const fade = result.moves.find((m) => m.key === "outFader");
  check("outgoing fader stopped halfway: not done, says how far, focus is to finish it", !fade.done && tstat(sum, "outFaderTiming").value === "got 50% of the way" && !sum.complete && /all the way down by the end/.test(sum.focus), `${tstat(sum, "outFaderTiming").value}; ${sum.focus}`);
}
{
  // Up in two beats around beat 8: on time at its halfway point, far too quick.
  const { sum } = scoreBlend(blendTake({ "in.fader": (b) => Math.min(1, Math.max(0, (b - 7) / 2)) }));
  check("incoming fader rushed up in 2 beats: on time, length to work on, focus is to go slower", tstat(sum, "inFaderTiming").rating === 0 && tstat(sum, "inFaderLength").rating === 2 && sum.complete && /more slowly/.test(sum.focus), `${tstat(sum, "inFaderLength").value}; ${sum.focus}`);
}
{
  const { sum } = scoreBlend(blendTake({ "in.fader": shift("in.fader", 3) }));
  check("incoming fader 3 beats late: close, still complete", tstat(sum, "inFaderTiming").rating === 1 && tstat(sum, "inFaderTiming").value === "3 beats late" && sum.complete, tstat(sum, "inFaderTiming").value);
}
{
  const still = {};
  for (const key of blend.laneKeys) still[key] = () => blend.startAt(key);
  const { sum } = scoreBlend(blendTake(still));
  check("nothing moved: says so, not complete", !sum.complete && sum.headline === "Nothing moved on the mixer during that take.", sum.headline);
  check("nothing moved, with the page knowing where each control rested: every move reads not moved", sum.stats.filter((s) => s.missing && s.key.endsWith("Timing") && !s.key.startsWith("swap")).every((s) => s.value === "not moved") && /Nothing came through/.test(sum.focus), `${sum.stats.map((s) => s.value).join(", ")}; ${sum.focus}`);
  check("blend as the example: lengths read as 4 bars", tstat(scoreBlend(blendTake()).sum, "inFaderLength").value === "4 bars, about right", tstat(scoreBlend(blendTake()).sum, "inFaderLength").value);
}
{
  // Nothing ever reported: the take has no samples at all.
  const { result, sum } = scoreBlend({});
  check("no messages at all: every move not moved", result.moves.every((m) => !m.touched && !m.done) && !sum.complete && /Nothing came through/.test(sum.focus), sum.focus);
}

// The long blend: the blend's moves over 32 bars, with the high EQs added.
const long = transitionById("long-blend");
const longTake = (hands = {}, opts = {}) => blendTake(hands, { ...opts, of: long });
const scoreLong = (lanes) => {
  const result = scoreTransition(lanes, long, 124);
  return { result, sum: summariseTransition(result, long) };
};
const longShift = (key, by) => (b) => long.at(key, b - by);
check("long blend example: 32 bars, fader up over 8, highs in over bars 9-12, swap on bar 17, highs out over bars 21-24, fader down over 8", long.technique === "long-blend" && long.beats === 128 && long.at("in.fader", 16) === 0.5 && Math.abs(long.at("in.high", 40) - EQ_CENTRE / 2) < 1e-9 && long.at("out.low", 63) === EQ_CENTRE && long.at("in.low", 65) === EQ_CENTRE && long.at("out.low", 65) === 0 && Math.abs(long.at("out.high", 88) - EQ_CENTRE / 2) < 1e-9 && long.at("out.fader", 112) === 0.5);
check("long blend: the step on screen follows the bars", long.stepAt(10) === 3 && long.stepAt(40) === 4 && long.stepAt(62) === 5 && long.stepAt(90) === 6 && long.stepAt(120) === 7 && long.stepAt(56) === -1);
{
  const { sum } = scoreLong(longTake({}, { bpm: 124, twitch: true }));
  check("long blend as the example: complete, all on target, lengths in bars", sum.complete && sum.stats.every((s) => s.rating === 0) && tstat(sum, "inFaderLength").value === "8 bars, about right" && tstat(sum, "inHighLength").value === "4 bars, about right", `${sum.headline} ${sum.stats.map((s) => `${s.key}=${s.value}`).join(", ")}`);
}
{
  const { sum } = scoreLong(longTake({ "in.high": () => long.startAt("in.high") }));
  check("long blend, incoming highs never brought in: not complete, focus is the highs", !sum.complete && tstat(sum, "inHighTiming").value === "not moved" && /high EQ up to the middle/.test(sum.focus), sum.focus);
}
{
  const { result, sum } = scoreLong(longTake({ "in.high": () => EQ_CENTRE }));
  check("long blend, incoming highs left in from the start: already there, focus is to start them left", result.moves.find((m) => m.key === "inHigh").alreadyThere && !sum.complete && /all the way left/.test(sum.focus), sum.focus);
}
{
  const { sum } = scoreLong(longTake({ "out.high": longShift("out.high", 5) }));
  check("long blend, outgoing highs 5 beats late: close, still complete", tstat(sum, "outHighTiming").rating === 1 && tstat(sum, "outHighTiming").value === "5 beats late" && sum.complete, tstat(sum, "outHighTiming").value);
}
{
  const { sum } = scoreLong(longTake({ "out.low": longShift("out.low", 2), "in.low": longShift("in.low", 2) }));
  check("long blend, swap 2 beats late: not complete, names bar 17", tstat(sum, "swapTiming").value === "2 beats late" && !sum.complete && /bar 17/.test(sum.focus), sum.focus);
}
{
  const { sum } = scoreLong(longTake({ "out.low": longShift("out.low", -1.09), "in.low": longShift("in.low", -1.09) }));
  check("long blend, swap 1.09 beats early: close, complete", tstat(sum, "swapTiming").rating === 1 && tstat(sum, "swapTiming").value === "1 beat early" && sum.complete, tstat(sum, "swapTiming").value);
}
{
  // Down in 4 bars instead of 8, on time at its halfway point.
  const { sum } = scoreLong(longTake({ "out.fader": (b) => Math.min(1, Math.max(0, 1 - (b - 104) / 16)) }));
  check("long blend, outgoing fader down in 4 bars: quick, focus is all eight bars", tstat(sum, "outFaderLength").value === "4 bars, quick" && /all eight bars/.test(sum.focus), `${tstat(sum, "outFaderLength").value}; ${sum.focus}`);
}
{
  // A blend take played into the long blend: everything a bar 17 move needs is missing.
  const { sum } = scoreLong(blendTake());
  check("a 16-bar blend played into the long blend: not complete", !sum.complete, sum.headline);
}

{
// The filter sweep: the blend's faders, with the two filters crossing over bars 5 to 12 instead of a bass swap.
const sweep = transitionById("filter-sweep");
const sweepTake = (hands = {}, opts = {}) => blendTake(hands, { ...opts, of: sweep });
const scoreSweep = (lanes, bpm = 120) => {
  const result = scoreTransition(lanes, sweep, bpm);
  return { result, sum: summariseTransition(result, sweep) };
};
const sweepShift = (key, by) => (b) => sweep.at(key, b - by);
const half = (EQ_CENTRE + 1) / 2;
check("filter sweep example: 16 bars, fader up over 4, filters cross over bars 5-12, fader down over 4", sweep.technique === "filter-sweep" && sweep.beats === 64 && sweep.at("in.fader", 8) === 0.5 && sweep.at("in.filter", 16) === 1 && sweep.at("out.filter", 16) === EQ_CENTRE && Math.abs(sweep.at("out.filter", 32) - half) < 1e-9 && Math.abs(sweep.at("in.filter", 32) - half) < 1e-9 && sweep.at("out.filter", 48) === 1 && sweep.at("in.filter", 48) === EQ_CENTRE && sweep.at("out.fader", 56) === 0.5);
check("filter sweep: the step on screen follows the bars", sweep.stepAt(8) === 3 && sweep.stepAt(30) === 4 && sweep.stepAt(56) === 5 && sweep.stepAt(-6) === -1);
for (const bpm of [120, 126]) {
  const { sum } = scoreSweep(sweepTake({}, { bpm, twitch: true }), bpm);
  check(`filter sweep as the example at ${bpm}: complete, all on target, the sweeps read 8 bars`, sum.complete && sum.stats.every((s) => s.rating === 0) && tstat(sum, "outFilterLength").value === "8 bars, about right" && tstat(sum, "inFilterLength").value === "8 bars, about right" && sum.focus === sweep.nextStep, `${sum.headline} ${sum.stats.map((s) => `${s.key}=${s.value}`).join(", ")}`);
}
{
  const { sum } = scoreSweep(sweepTake({ "out.filter": () => EQ_CENTRE }));
  check("filter sweep, outgoing filter never turned: not complete, focus is to turn it right", !sum.complete && tstat(sum, "outFilterTiming").value === "not moved" && /outgoing filter from the middle all the way right/.test(sum.focus), sum.focus);
}
{
  const { result, sum } = scoreSweep(sweepTake({ "in.filter": () => EQ_CENTRE }));
  check("filter sweep, incoming filter left at the middle from the start: already there, focus is to start it right", result.moves.find((m) => m.key === "inFilter").alreadyThere && !sum.complete && /incoming filter all the way right/.test(sum.focus), sum.focus);
}
{
  const { sum } = scoreSweep(sweepTake({ "in.filter": sweepShift("in.filter", 5) }));
  check("filter sweep, incoming filter 5 beats behind: close, still complete, focus is to start with the outgoing one", tstat(sum, "inFilterTiming").rating === 1 && tstat(sum, "inFilterTiming").value === "5 beats late" && sum.complete && /same moment as the outgoing one/.test(sum.focus), `${tstat(sum, "inFilterTiming").value}; ${sum.focus}`);
}
{
  const { sum } = scoreSweep(sweepTake({ "out.filter": sweepShift("out.filter", 7) }));
  check("filter sweep, outgoing filter 7 beats late: to work on, not complete", tstat(sum, "outFilterTiming").rating === 2 && !sum.complete && /outgoing filter right as bar 5 begins/.test(sum.focus), `${tstat(sum, "outFilterTiming").value}; ${sum.focus}`);
}
{
  // Swept over bars 7 to 10: halfway on time, in half the time.
  const { sum } = scoreSweep(sweepTake({ "out.filter": (b) => EQ_CENTRE + (1 - EQ_CENTRE) * Math.min(1, Math.max(0, (b - 24) / 16)) }));
  const len = tstat(sum, "outFilterLength");
  check("filter sweep, outgoing filter swept in 4 bars: on time, quick, focus is all eight bars", tstat(sum, "outFilterTiming").rating === 0 && len.value === "4 bars, quick" && /all eight bars/.test(sum.focus), `${len.value}; ${sum.focus}`);
}
{
  const { sum } = scoreSweep(sweepTake({ "out.filter": (b) => Math.min(sweep.at("out.filter", b), 0.76) }));
  check("filter sweep, outgoing filter stopped halfway: not done, says how far, focus is to finish it", /^got \d+% of the way$/.test(tstat(sum, "outFilterTiming").value) && !sum.complete && /all the way right by the end of bar 12/.test(sum.focus), `${tstat(sum, "outFilterTiming").value}; ${sum.focus}`);
}
{
  // The low-pass way, the other common filter move, is not this lesson's.
  const { sum } = scoreSweep(sweepTake({ "out.filter": (b) => EQ_CENTRE * (1 - Math.min(1, Math.max(0, (b - 16) / 32))) }));
  check("filter sweep, outgoing filter turned left instead: got 0% of the way, focus says right", tstat(sum, "outFilterTiming").value === "got 0% of the way" && !sum.complete && /all the way right/.test(sum.focus), `${tstat(sum, "outFilterTiming").value}; ${sum.focus}`);
}
{
  const { sum } = scoreSweep(blendTake());
  check("a blend played into the filter sweep: not complete, the filters not moved", !sum.complete && tstat(sum, "outFilterTiming").value === "not moved" && tstat(sum, "inFilterTiming").value === "not moved", sum.headline);
}
}

{
  const a = makeLoop(48000, 120, "out");
  const b = makeLoop(48000, 120, "in");
  const peak = (x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  check("loops: two bars long, finite, not clipping, the same each time", a.length === 192000 && b.length === 192000 && a.every(Number.isFinite) && b.every(Number.isFinite) && peak(a) < 1 && peak(b) < 1 && makeLoop(48000, 120, "in").every((v, i) => v === b[i]), `peaks ${peak(a).toFixed(2)}, ${peak(b).toFixed(2)}`);
  check("mixer law: fader silent at the bottom, EQ flat at the centre and cut at the left", faderGain(0) === 0 && faderGain(1) === 1 && eqDb(EQ_CENTRE, EQ_CENTRE) === 0 && eqDb(0, EQ_CENTRE) === -30 && Math.abs(eqDb(1, EQ_CENTRE) - 6) < 1e-9);
  const f = (p) => filterSetting(p, EQ_CENTRE);
  const lows = [0, 0.1, 0.2, 0.3, 0.4].map((p) => f(p).frequency);
  const highs = [0.6, 0.7, 0.8, 0.9, 1].map((p) => f(p).frequency);
  check("filter law: off at the centre, low-pass closing to the left, high-pass opening to the right", f(EQ_CENTRE).type === "lowpass" && f(EQ_CENTRE).frequency === 20000 && f(EQ_CENTRE + 0.02).frequency === 20000 && f(0).type === "lowpass" && Math.abs(f(0).frequency - 80) < 1e-6 && f(1).type === "highpass" && Math.abs(f(1).frequency - 6000) < 1e-6 && lows.every((v, i) => i === 0 || v > lows[i - 1]) && highs.every((v, i) => i === 0 || v > highs[i - 1]), `${lows.map(Math.round)} / ${highs.map(Math.round)}`);
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
