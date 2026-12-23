/* global console, process */
/**
 * Checks the "put it together" lessons against simulated takes with known
 * mistakes. Run from the repo root: node docs/spikes/midi-probe/check-combos.js
 */
import { scoreAttempt, summarise } from "./scratch-engine.js";
import { LESSONS, lessonById } from "./lessons.js";
import { EQ_CENTRE, scoreTransition, summariseTransition } from "./transition-engine.js";
import { TRANSITIONS, transitionById } from "./transitions.js";
import { defineChain, defineRoutine, durationText, lessonFromRecipe, ownPageNeeds, partProblems, readRecipe, recipeFromAddress, recipeToAddress, scoreChain, scoreRoutine, stretchProblems, stretchTransition, summariseChain, summariseRoutine } from "./combo-engine.js";
import { CHAINS, EXAMPLE_RECIPES, ROUTINES, SHORTEST, chainById, routineById } from "./combo-lessons.js";

let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? `  (${detail})` : ""}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const throws = (fn) => {
  try {
    fn();
    return "";
  } catch (err) {
    return err.message;
  }
};

// ================================================================ routines

const cal = { closedEnd: 1, cutIn: 0.05 }; // deck 1: silent at the right-hand end
const OPEN = 0.8;
const SHUT = 1;

/**
 * A routine played by a simulated hand: the example's movement, with `record`
 * (beat -> degrees), `open` (beat -> true or false) or `lateMs` to go wrong
 * with. Rounded and sent only on change, as the hardware does.
 */
function playRoutine(routine, { bpm = 90, lateMs = 0, record = null, open = null, seen = true } = {}) {
  const beatMs = 60000 / bpm;
  const samples = [];
  const fader = [];
  let last = null;
  for (let beat = -0.1; beat <= routine.beats + 0.3; beat += 2 / beatMs) {
    const own = beat - lateMs / beatMs;
    samples.push({ beat, deg: Math.round((record ? record(own) : routine.position(own)) * 10) / 10 });
    const value = Math.round(((open ? open(own) : routine.faderOpen(own)) || own >= routine.beats ? OPEN : SHUT) * 127) / 127;
    if (seen && value !== last) fader.push({ beat, value });
    last = value;
  }
  const result = scoreRoutine(samples, routine, beatMs, { samples: fader, cal });
  return { result, sum: summariseRoutine(result, routine), samples, fader, beatMs };
}

check("every routine is 4 to 8 bars and uses only lessons that exist", ROUTINES.every((r) => r.bars >= 4 && r.bars <= 8 && r.parts.every((p) => lessonById(p.id))), ROUTINES.map((r) => `${r.id} ${r.bars}`).join(", "));
check("every scratch lesson there is can be a one-bar part", LESSONS.every((l) => partProblems(l, 4).length === 0), LESSONS.map((l) => `${l.id}: ${partProblems(l, 4).join(", ") || "fits"}`).join("; "));
const first = routineById("first-four");
check("example: each part is that lesson's own movement", [["baby", 0.3, 0.3], ["baby", 5.8, 5.8], ["chirp", 9.3, 1.3], ["transformer", 13.2, 1.2]].every(([id, at, own]) => Math.abs(first.position(at) - lessonById(id).position(own)) < 1e-6));
check("example: the record does not jump where the parts join", ROUTINES.every((r) => r.parts.slice(1).every((p) => Math.abs(r.position(p.start - 1e-6) - r.position(p.start + 1e-6)) < 0.01)));
check("example: the fader follows each part", first.faderOpen(7.95) && first.faderOpen(8.2) && !first.faderOpen(8.45) && !first.faderOpen(12.3) && first.faderOpen(12.55) && first.faderOpen(-1));
check("example: the open stretches agree with the fader", ROUTINES.every((r) => {
  for (let b = 0.005; b < r.beats; b += 0.01) if (r.faderOpen(b) !== r.partAt(b).lesson.faderOpen(b - r.partAt(b).start)) return false;
  return true;
}));

for (const routine of ROUTINES) {
  for (const bpm of [60, 75, 90]) {
    const { sum } = playRoutine(routine, { bpm });
    check(`${routine.id} as the example at ${bpm}: complete, every number on target`, sum.complete && sum.sections.every((s) => s.complete && s.stats.every((x) => x.rating === 0)) && sum.focus === routine.nextStep, `${sum.headline} ${sum.sections.flatMap((s) => s.stats).filter((x) => x.rating).map((x) => `${x.label} ${x.value}`).join(", ")}`);
  }
}
for (const lesson of LESSONS) {
  // One part, the lesson's own length: the routine must be the lesson.
  const alone = defineRoutine({ id: "alone", parts: [{ lesson: lesson.id, bars: lesson.beats / 4 }], nextStep: "" }, lessonById);
  for (const lateMs of [0, 70, -90]) {
    const take = playRoutine(alone, { lateMs });
    const own = scoreAttempt(take.samples, lesson, take.beatMs, { samples: take.fader, cal });
    check(`a routine of only the ${lesson.id}, ${lateMs} ms late: scores exactly as the lesson does`, same(take.result.parts[0].result, own) && same(take.sum.sections[0].stats, summarise(own).stats) && take.sum.complete === summarise(own).complete);
  }
}
for (const lesson of LESSONS) {
  // The example at other lengths: what is asked of one stroke must not grow or shrink with the part.
  for (const bars of [1, 2, 4]) {
    const { sum } = playRoutine(defineRoutine({ id: "alone", parts: [{ lesson: lesson.id, bars }], nextStep: "Next." }, lessonById));
    check(`the ${lesson.id} as a part of ${bars} bar${bars === 1 ? "" : "s"}, as the example: complete, on target`, sum.complete && sum.sections[0].stats.every((s) => s.rating === 0), sum.focus);
  }
}
{
  const hands = (id) => defineRoutine({ id: "alone", parts: [{ lesson: id, bars: 2 }], nextStep: "" }, lessonById).steps.at(-1).text;
  check("the steps say what the hands do in each scratch, not just the first five", /pull back in two equal parts/.test(hands("tear")) && /shut once in the middle/.test(hands("flare")) && /shut two times/.test(hands("two-click-flare")) && /without letting the record stop/.test(hands("orbit")) && /roll your fingers/.test(hands("crab")), hands("two-click-flare"));
  // Two bars of an orbit is half its lesson; the run named in the advice has to be the one that was played.
  const two = defineRoutine({ id: "alone", parts: [{ lesson: "orbit", bars: 2 }], nextStep: "" }, lessonById);
  const { sum, result } = playRoutine(two, { open: (b) => (Math.floor(b) % 3 === 2 ? true : two.faderOpen(b)) });
  const said = sum.focus.match(/longest run was (\d+)\. When/)?.[1];
  check("a count named in a short part's advice is the take's own", said === String(result.parts[0].result.fader.longestRun), sum.focus);
}
{
  const { sum } = playRoutine(first, { lateMs: 60 });
  check("60 ms late all the way: complete, and not blamed on a change", sum.complete && sum.worst?.kind === "part", `${sum.focus}`);
  const early = playRoutine(first, { lateMs: -60 }).sum;
  check("60 ms early all the way: complete, the parts do not leak into each other", early.complete, `${early.headline} ${early.focus}`);
}
{
  // The chirp bar with the fader left open: the record is right, the fader hand never joined in.
  const { sum } = playRoutine(first, { open: (b) => (b >= 8 && b < 12 ? true : first.faderOpen(b)) });
  check("weak part among good ones: chirps with no fader; the chirp part is the one to work on", !sum.complete && sum.headline === "2 of 3 parts there." && sum.worst.kind === "part" && sum.worst.index === 1 && /^The chirp part \(bar 3\)\. Chirps:/.test(sum.focus), `${sum.headline} ${sum.focus}`);
  check("weak part: the parts either side still read complete", sum.sections[0].complete && !sum.sections[1].complete && sum.sections[2].complete);
}
{
  // A baby scratch played right through the transformer bar, with its taps right.
  const { sum } = playRoutine(first, { record: (b) => (b >= 12 && b < 16 ? lessonById("baby").position(b - 12) : first.position(b)) });
  check("the record never slowed down for the transformer: that part is the one to work on", !sum.complete && sum.worst.kind === "part" && sum.worst.index === 2, sum.focus);
}
{
  // The transformer's taps start two beats late: right once settled in.
  const five = routineById("all-five");
  const { sum, result } = playRoutine(five, { open: (b) => (b >= 24 && b < 28 ? true : five.faderOpen(b)) });
  const change = result.changes[3];
  check("taps start a bar late in a two-bar transformer: opening bad", change.opening < 0.75, `opening ${change.opening}, after ${change.after}`);
  const two = playRoutine(five, { open: (b) => (b >= 24 && b < 26 ? true : five.faderOpen(b)) });
  check("taps start two beats late: the change is the thing to work on, not the transformer", two.sum.focus.startsWith("The change from flare to transformer (bar 7)") && /tap it open/.test(two.sum.focus), two.sum.focus);
  check("one part wrong: not complete", !sum.complete, sum.headline);
}
{
  const call = routineById("call-and-answer");
  // Back to the baby scratch with the fader left shut for its first two beats.
  const { sum } = playRoutine(call, { open: (b) => (b >= 8 && b < 10 ? false : call.faderOpen(b)) });
  check("the fader left shut going back into the baby scratch: the change, and open the fader", !sum.complete && /^The change from flare to baby scratch \(bar 3\)/.test(sum.focus) && /leave the crossfader open/.test(sum.focus), sum.focus);
}
{
  // A quarter-beat rest before the chirp, then on from there and caught up by the end of the bar.
  const shift = (b) => (b < 8 ? b : b < 8.25 ? 8 : b < 12 ? 8 + ((b - 8.25) * 4) / 3.75 : b);
  const { result, sum } = playRoutine(first, { record: (b) => first.position(shift(b)), open: (b) => first.faderOpen(shift(b)) });
  check("a pause at the change reads as a late change", result.changes[0].offsetMs > 50 && sum.sections[3].stats[0].value.includes("late"), sum.sections[3].stats[0].value);
}
{
  const still = playRoutine(first, { record: () => 0, seen: false });
  check("no input: says no scratch came through, not complete", !still.sum.complete && still.sum.headline === "No scratch came through." && /deck picker/.test(still.sum.focus), still.sum.focus);
  const none = summariseRoutine(scoreRoutine([], first, 667, { samples: [], cal }), first);
  check("no messages at all: the same", !none.complete && none.headline === "No scratch came through.", none.focus);
  const half = playRoutine(first, { record: (b) => (b < 8 ? first.position(b) : 0) }).sum;
  check("stopped after the first part: that part counts, the next is the one to work on", !half.complete && half.headline === "1 of 3 parts there." && half.worst.index === 1 && /hardly moved|could be lined up/.test(half.focus), half.focus);
  const unseen = playRoutine(first, { seen: false }).sum;
  check("a crossfader that never reported: the baby part still counts, the fader parts do not", unseen.sections[0].complete && !unseen.sections[1].complete && !unseen.sections[2].complete, unseen.focus);
}
{
  // Drift: every baby pull stops 2 degrees short, so the record is 16 degrees forward when the chirps start.
  const { result } = playRoutine(first, { record: (b) => first.position(b) + 2 * Math.min(8, Math.max(0, b)) });
  check("the record creeping forward in one part is not blamed on the next", Math.abs(result.parts[1].result.meanReturnDegrees) < 3, `chirp returns ${result.parts[1].result.meanReturnDegrees.toFixed(1)}`);
}
{
  const eight = playRoutine(first, { open: (b) => (b >= 8 && b < 10 ? true : first.faderOpen(b)) });
  const s = eight.sum.sections[1].stats[0];
  // By the full lesson's bands alone, four missed would read "close".
  const plain = summarise(eight.result.parts[1].result).stats[0];
  check("a short part's counts are rated for its length: half of them missed is not close", s.value === "4 of 8" && s.rating === 2 && plain.rating === 1, `${s.value} rated ${s.rating}, ${plain.rating} without`);
}
check("a part that does not exist, or does not fit, is refused with a reason", /no lesson with that id/.test(throws(() => defineRoutine({ id: "x", parts: [{ lesson: "nope", bars: 1 }] }, lessonById))) && /does not fit/.test(throws(() => defineRoutine({ id: "x", parts: [{ lesson: "odd", bars: 1 }] }, () => ({ ...lessonById("baby"), record: { cycle: 3, keys: [[0, 0], [1.5, 1], [3, 0]] } })))));

// ================================================================ chains

/**
 * A take of a chain: the example on every lane, or `hands[lane](beat)`.
 * Sampled every 5 ms, sent when the 7-bit value changes, first one a seed.
 */
function playChain(chain, hands = {}, { bpm = 120, unseen = [] } = {}) {
  const step = 5 / (60000 / bpm);
  const lanes = {};
  for (const key of chain.laneKeys) {
    const hand = hands[key] ?? ((b) => chain.at(key, b));
    const samples = [];
    let last = null;
    for (let beat = -4; beat <= chain.beats + 0.3; beat += step) {
      const value = Math.round(Math.min(1, Math.max(0, hand(beat))) * 127) / 127;
      if (value !== last) samples.push(samples.length ? { beat, value } : { beat, value, seed: true });
      last = value;
    }
    lanes[key] = unseen.includes(key) ? [] : samples;
  }
  const result = scoreChain(lanes, chain, bpm);
  return { lanes, result, sum: summariseChain(result, chain) };
}
const legTake = (lesson, bpm = 120) => playChain(defineChain({ id: "one", legs: [lesson] }), {}, { bpm }).lanes;

check("chains: two transitions, a whole number of phrases in between", CHAINS.every((c) => c.legs.length === 2 && c.gapBars % 4 === 0 && c.gapBars >= 4), CHAINS.map((c) => `${c.id} ${c.bars} bars`).join(", "));
const bs = chainById("blend-sweep");
check("roles swap: the second transition's outgoing fader is the first's incoming one", bs.legs[1].key("in.fader") === "out.fader" && bs.legs[1].key("out.low") === "in.low" && bs.at("in.fader", 96 + 56) === 0.5 && bs.at("out.fader", 96 + 8) === 0.5);
check("blend to blend needs nothing turned back", chainById("blend-blend").gaps[0].resets.length === 0);
check("blend to sweep: bass back to the middle, filter right, on the empty channel", same(bs.gaps[0].resets.map((r) => [r.lane, r.at]), [["out.low", EQ_CENTRE], ["out.filter", 1]]), bs.gaps[0].resets.map((r) => `${r.lane} ${r.was.toFixed(2)} to ${r.at.toFixed(2)}`).join(", "));
check("long blend to sweep: highs, bass and filter", chainById("long-sweep").gaps[0].resets.map((r) => r.lane).sort().join() === "out.filter,out.high,out.low");
check("the example resets only while that channel's fader is down", CHAINS.every((c) => c.gaps.every((g) => g.resets.every((r) => c.at(`${r.lane.split(".")[0]}.fader`, r.during[0]) === 0 && c.at(`${r.lane.split(".")[0]}.fader`, r.during[1]) === 0))));
check("the example's lanes never jump or go off the scale", CHAINS.every((c) => c.laneKeys.every((k) => {
  for (let b = 0; b < c.beats; b += 0.5) if (!(c.at(k, b) >= 0 && c.at(k, b) <= 1)) return false;
  return true;
})));
check("a gap too short for its resets is refused", /too short/.test(throws(() => defineChain({ id: "x", legs: ["long-blend", "filter-sweep"], gapBars: 4 }, transitionById))));
check("steps: setup, first, in between, second, each playing step with its beats", CHAINS.every((c) => new Set(c.steps.map((s) => s.group)).size === 4 && c.steps.every((s) => s.group === "Before you start" || s.during)), bs.steps.map((s) => s.text).slice(-6).join(" | "));
check("steps: Deck Contour is asked for once, before starting", CHAINS.every((c) => c.steps.filter((s) => s.targets?.some((t) => t.part === "front.deckContour")).map((s) => s.group).join() === "Before you start"));
check("steps: a control only the second transition uses is set to the middle first", bs.steps.some((s) => /both filters at the middle/.test(s.text)) && chainById("sweep-blend").steps.some((s) => /both bass EQs at the middle/.test(s.text)));

for (const chain of CHAINS) {
  for (const bpm of [100, 124]) {
    const { sum, result } = playChain(chain, {}, { bpm });
    check(`${chain.id} as the example at ${bpm}: complete, mixer ready, all on target`, sum.complete && sum.sections.every((s) => s.stats.every((x) => x.rating === 0)) && sum.focus === chain.nextStep, `${sum.headline} ${sum.sections[1].stats.map((s) => s.value).join(", ")}`);
    // Each transition scores as it would on its own page.
    // The two hands are sampled at slightly different moments, so numbers may differ by a sample or two.
    const alike = (a, b) => (typeof a === "number" ? Math.abs(a - b) < 0.03 : a && typeof a === "object" ? Object.keys(a).every((k) => alike(a[k], b[k])) : a === b);
    check(`${chain.id} at ${bpm}: each transition scores as it does alone`, chain.legs.every((leg, i) => alike(result.legs[i], scoreTransition(legTake(leg.lesson, bpm), leg.lesson, bpm))));
  }
}
{
  const never = playChain(bs, { "out.filter": (b) => (b < 112 ? EQ_CENTRE : bs.at("out.filter", b)), "out.low": (b) => (b > 32 ? 0 : bs.at("out.low", b)) }).sum;
  check("mixer not reset: not complete, says so, and names both controls", !never.complete && /not ready in time/.test(never.headline) && never.worst.kind === "gap" && /incoming bass EQ was never put back to the middle/.test(never.focus) && /filter/.test(never.focus), `${never.headline} ${never.focus}`);
  const bassOnly = playChain(bs, { "out.low": (b) => (b > 32 ? 0 : bs.at("out.low", b)) }).sum;
  check("a bass EQ left down, which the second transition does not use, still counts as not ready", !bassOnly.complete && bassOnly.sections[2].complete && /bass EQ/.test(bassOnly.focus), bassOnly.focus);
}
{
  const late = playChain(bs, { "out.filter": (b) => (b < 99 ? EQ_CENTRE : b < 112 ? 1 : bs.at("out.filter", b)) }).sum;
  const s = late.sections[1].stats.find((x) => x.key === "reset-out.filter");
  check("filter reset 3 beats into the second transition: 3 beats late, and the sweep itself still scores", s.value === "3 beats late" && !late.complete && late.sections[2].complete && /until 3 beats in/.test(late.focus), `${s.value}; ${late.focus}`);
  const just = playChain(bs, { "out.filter": (b) => (b < 94 ? EQ_CENTRE : bs.at("out.filter", b)) }).sum;
  check("ready 2 beats before: complete, close, coached", just.complete && just.sections[1].stats[0].rating === 1 && /only just ready/.test(just.focus), `${just.sections[1].stats[0].value}; ${just.focus}`);
}
{
  const early = playChain(bs, { "out.fader": (b) => (b > 80 ? bs.at("out.fader", b + 2) : bs.at("out.fader", b)) }).sum;
  check("second transition's fader started 2 beats early: the mixer still counts as ready", early.sections[1].complete && early.complete, `${early.headline} ${early.focus}`);
}
{
  const bad = playChain(bs, { "in.low": () => 0, "out.low": () => EQ_CENTRE }).sum;
  check("no bass swap in the first: first transition incomplete, second still scored on its own", !bad.sections[0].complete && bad.sections[2].complete && !bad.complete && bad.worst.kind === "leg" && bad.worst.index === 0, `${bad.headline} ${bad.focus}`);
  const second = playChain(bs, { "in.fader": (b) => (b > 64 ? 1 : bs.at("in.fader", b)) }).sum;
  check("the last fader never came down: the second transition is the one to work on", second.worst.kind === "leg" && second.worst.index === 1 && /^The second transition \(filter sweep\)\. .*bars 13 to 16/.test(second.focus), second.focus);
  const bb = chainById("blend-blend");
  const touched = playChain(bb, { "out.low": (b) => (b > 70 && b < 130 ? EQ_CENTRE : bb.at("out.low", b)) }).sum;
  check("blend to blend, a bass EQ turned back that should have been left: not ready", !touched.complete && /bass EQ was at the middle, and should have been all the way left/.test(touched.focus), touched.focus);
}
{
  const still = Object.fromEntries(bs.laneKeys.map((k) => [k, () => bs.startAt(k)]));
  for (const [label, sum] of [["nothing moved", playChain(bs, still).sum], ["no messages at all", playChain(bs, {}, { unseen: bs.laneKeys }).sum]]) check(`chain, ${label}: says so, not complete`, !sum.complete && /Nothing came through/.test(sum.focus) && sum.headline === "Nothing moved on the mixer during that take.", sum.headline);
  const quiet = playChain(bs, {}, { unseen: ["in.low"] });
  check("a control that never reported and needed no reset is not called wrong, only not seen", quiet.sum.sections[1].complete && quiet.sum.unseen.join() === "outgoing bass EQ", quiet.sum.unseen.join());
}

// ================================================================ recipes

const tstat = (sum, key) => sum.stats.find((s) => s.key === key);
const make = (technique, bars, bpm = 120) => lessonFromRecipe({ technique, bars, bpm }, TRANSITIONS, SHORTEST);

const HERE = TRANSITIONS.filter((t) => !ownPageNeeds(t).length);
const ELSEWHERE = TRANSITIONS.filter((t) => ownPageNeeds(t).length);
check("every transition lesson of faders, EQs and filters can be stretched", HERE.map((t) => t.id).join() === "blend,long-blend,filter-sweep" && HERE.every((t) => stretchProblems(t).length === 0), HERE.map((t) => `${t.id}: ${stretchProblems(t).join(", ") || "fits"}`).join("; "));
check("a lesson with anything timed that is not a mixer move is never stretched as if it had none", ELSEWHERE.every((t) => stretchProblems(t).length > 0), ELSEWHERE.map((t) => `${t.id}: ${ownPageNeeds(t).join(", ")}`).join("; "));
for (const t of ELSEWHERE) {
  const made = lessonFromRecipe({ technique: t.technique, bars: t.bars, bpm: 128 }, TRANSITIONS, SHORTEST);
  check(`${t.id} at its own ${t.bars} bars: sent to its own page at the recipe's tempo, not scored here`, !made.lesson && !made.problem && same(made.elsewhere, { id: t.id, bpm: 128 }), made.note);
  const longer = lessonFromRecipe({ technique: t.technique, bars: t.bars + 4, bpm: 128 }, TRANSITIONS, SHORTEST);
  check(`${t.id} at ${t.bars + 4} bars: says only its own length can be practised`, !longer.lesson && /own \d+ bars so far/.test(longer.problem) && longer.elsewhere.id === t.id, longer.problem);
  check(`${t.id} in a chain: refused with the reason`, /only its own page follows/.test(throws(() => defineChain({ id: "x", legs: ["blend", t.id], gapBars: 8 }, transitionById))));
}
/** Hands that go wrong in ways each lesson has a move for: nudged, rushed, stopped short, left alone. */
const mistakes = {
  "as the example": (at) => at,
  "3 beats late": (at) => (k, b) => at(k, b - 3),
  "1 beat early": (at) => (k, b) => at(k, b + 1),
  "stopping short": (at) => (k, b) => 0.3 + 0.4 * at(k, b),
  "outgoing side never touched": (at) => (k, b) => (k.startsWith("out.") ? at(k, 0) : at(k, b)),
};
for (const original of HERE) {
  const { lesson } = make(original.technique, original.bars);
  check(`${original.id} at its own ${original.bars} bars: the same lanes, moves, bands and words`, same(lesson.lanes, original.lanes) && same(lesson.moves, original.moves) && same(lesson.bands, original.bands) && same(lesson.steps, original.steps) && same(lesson.advice, original.advice));
  for (const [label, wrong] of Object.entries(mistakes)) {
    const lanes = {};
    const hand = wrong((k, b) => original.at(k, b));
    for (const k of original.laneKeys) {
      lanes[k] = [];
      for (let b = -4; b <= original.beats + 0.3; b += 0.01) lanes[k].push({ beat: b, value: Math.round(hand(k, b) * 127) / 127, ...(b === -4 ? { seed: true } : {}) });
    }
    const a = scoreTransition(lanes, original, 120);
    const b = scoreTransition(lanes, lesson, 120);
    const chain = scoreChain(lanes, defineChain({ id: "one", legs: [lesson] }), 120);
    check(`${original.id} at its own length, played ${label}: scores exactly as the original`, same([a.moves, a.pairs], [b.moves, b.pairs]) && same(summariseTransition(a, original), summariseTransition(b, lesson)) && same(b, chain.legs[0]), summariseTransition(b, lesson).headline);
  }
}
for (const [technique, lengths] of [["blend", [8, 12, 16, 20, 24, 32, 64, 128]], ["long-blend", [16, 20, 24, 28, 32, 48, 64, 128]], ["filter-sweep", [4, 8, 12, 16, 32, 64]]]) {
  for (const bars of lengths) {
    const made = make(technique, bars, 124);
    if (!made.lesson) {
      check(`${technique} at ${bars} bars can be made`, false, made.problem);
      continue;
    }
    const { lesson } = made;
    const fades = lesson.moves.filter((m) => m.length > 2);
    const swaps = lesson.moves.filter((m) => m.length <= 2);
    check(`${technique} at ${bars}: fades of a bar or more on bar lines, swaps a quarter beat long on a phrase, ending with the transition`, lesson.beats === bars * 4 && fades.every((m) => m.from % 4 === 0 && m.to % 4 === 0 && m.length >= 4) && swaps.every((m) => m.mid % 16 === 0 && m.mid > 0 && m.mid < lesson.beats && m.length === 0.25) && Math.max(...lesson.moves.map((m) => m.to)) === lesson.beats, lesson.moves.map((m) => `${m.key} ${m.from}-${m.to}`).join(", "));
    for (const bpm of [70, 100, 124, 174]) {
      const { sum } = playChain(defineChain({ id: "one", legs: [lesson] }), {}, { bpm });
      if (!(sum.complete && sum.stats.every((s) => s.rating === 0))) check(`${technique} at ${bars} bars and ${bpm}: as the example, complete`, false, sum.stats.map((s) => `${s.key}=${s.value}`).join(", "));
    }
    const words = JSON.stringify([lesson.steps, lesson.moves.map((m) => [m.target, m.advice]), lesson.advice, lesson.blurb]);
    const named = [...words.matchAll(/\bbars? (\d+)(?: to (\d+))?/g)].flatMap((m) => [Number(m[1]), Number(m[2] ?? 1)]);
    check(`${technique} at ${bars}, played at 70, 100, 124 and 174: complete each time; no word names a bar it does not have`, named.every((n) => n >= 1 && n <= bars), `highest bar named: ${Math.max(...named)}`);
  }
}
{
  const { lesson } = make("blend", 32);
  check("blend stretched to 32: fade up over 8 bars, swap on bar 17, fade down over the last 8", lesson.at("in.fader", 16) === 0.5 && lesson.at("out.low", 63) === EQ_CENTRE && lesson.at("out.low", 65) === 0 && lesson.at("out.fader", 112) === 0.5);
  const one = defineChain({ id: "one", legs: [lesson] });
  const late = playChain(one, { "out.low": (b) => lesson.at("out.low", b - 2), "in.low": (b) => lesson.at("in.low", b - 2) }).sum;
  check("stretched blend, swap 2 beats late: the swap is held to the beat as at 16 bars, and names bar 17", !late.complete && tstat(late, "swapTiming").value === "2 beats late" && /first beat of bar 17/.test(late.focus), late.focus);
  const fade = playChain(one, { "in.fader": (b) => lesson.at("in.fader", b - 5) }).sum;
  check("stretched blend, 5 beats late on a fade twice as long: close, complete", fade.complete && tstat(fade, "inFaderTiming").rating === 1, `${tstat(fade, "inFaderTiming").value}; bands ${lesson.bands.ramp}`);
  const none = playChain(one, { "out.fader": () => 1 }).sum;
  check("stretched blend, last fader never moved: says over which bars", /Over bars 25 to 32, slide the outgoing channel fader all the way down/.test(none.focus), none.focus);
  const short = make("blend", 8).lesson;
  const wrongBars = playChain(defineChain({ id: "one", legs: [short] }), { "in.fader": (b) => short.at("in.fader", b - 5) }).sum;
  check("blend squeezed to 8, fade 5 beats late: not complete, as a fade is only 8 beats", !wrongBars.complete, `${tstat(wrongBars, "inFaderTiming").value}; bands ${short.bands.ramp}`);
  const twelve = make("blend", 12).lesson;
  check("blend at 12: the swap goes to a phrase, not to the middle", twelve.moves.find((m) => m.key === "outBass").mid === 32, String(twelve.moves.find((m) => m.key === "outBass").mid));
  check("filter sweep at 8: both filters over bars 3 to 6", same(make("filter-sweep", 8).lesson.moves.slice(1, 3).map((m) => [m.from, m.to]), [[8, 24], [8, 24]]));
}
{
  const says = (recipe, re) => {
    const { problem = "", lesson } = lessonFromRecipe(recipe, TRANSITIONS, SHORTEST);
    return check(`refused plainly: ${JSON.stringify(recipe)}`, !lesson && re.test(problem), problem);
  };
  says({ technique: "acapella-over", bars: 8, bpm: 120 }, /no lesson for the acapella over yet/);
  says({ technique: "custom", bars: 8, bpm: 120 }, /marked custom/);
  says({ technique: "constructor", bars: 8, bpm: 120 }, /not one of FlowGraph's techniques/);
  says({ bars: 8, bpm: 120 }, /does not name a technique/);
  says({ technique: "blend", bars: null, bpm: 120 }, /no length yet/);
  says({ technique: "blend", bars: 16.5, bpm: 120 }, /whole number of bars/);
  says({ technique: "blend", bars: "16", bpm: 120 }, /whole number of bars/);
  says({ technique: "blend", bars: 200, bpm: 120 }, /from 1 to 128/);
  says({ technique: "blend", bars: 10, bpm: 120 }, /four-bar phrases.*Try 8 or 12 bars/);
  says({ technique: "blend", bars: 4, bpm: 120 }, /bass swap has to land on the first beat of a four-bar phrase.*Try 8 bars/);
  says({ technique: "long-blend", bars: 8, bpm: 120 }, /six moves.*Try 16 bars/);
  says({ technique: "filter-sweep", bars: 2, bpm: 120 }, /Try 4 bars/);
  says({ technique: "blend", bars: 16 }, /no tempo/);
  says({ technique: "blend", bars: 16, bpm: "fast" }, /has to be a number/);
  says({ technique: "blend", bars: 16, bpm: 48 }, /half or double/);
}
check("example recipes all make lessons, at three lengths other than the lesson's own", EXAMPLE_RECIPES.length === 3 && EXAMPLE_RECIPES.every(({ recipe }) => { const { lesson } = lessonFromRecipe(recipe, TRANSITIONS, SHORTEST); return lesson && lesson.bars !== transitionById(recipe.technique).bars; }), EXAMPLE_RECIPES.map(({ recipe }) => lessonFromRecipe(recipe, TRANSITIONS, SHORTEST).note).join(" | "));
check("a recipe comes back the same through JSON and through the address", EXAMPLE_RECIPES.every(({ recipe }) => same(readRecipe(JSON.stringify(recipe)).recipe, recipe) && ["technique", "bars", "bpm", "from", "to"].every((k) => recipeFromAddress(recipeToAddress(recipe))[k] === recipe[k])) && Boolean(readRecipe("{nope").problem) && Boolean(readRecipe("[1]").problem));
check("a transition whose lanes or fades cannot be fitted says why", stretchProblems({ laneKeys: ["mix.crossfader"], moves: [{ key: "a", from: 1, to: 9 }], steps: ["In bar 3, wait."] }).length === 3 && stretchTransition(transitionById("blend"), 4).problem !== undefined);
check("durations read as minutes and seconds", durationText(32, 124) === "1 min 2 s" && durationText(8, 100) === "19 s" && durationText(30, 120) === "1 min", durationText(32, 124));

console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
