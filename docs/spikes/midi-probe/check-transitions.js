/* global console, process */
/**
 * Checks the transition lessons that use presses, the crossfader or a record
 * against simulated takes with known mistakes, and that adding them left the
 * first three lessons' scores alone. (check-engine.js checks those three.)
 * Run from the repo root: node docs/spikes/midi-probe/check-transitions.js
 *
 * Pass a path to an older transition-engine.js as the first argument to also
 * compare the scores of the first three lessons with what it gives.
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { EQ_CENTRE, controlFor, defineTransition, otherSide, pulledBack, scoreTransition, spinExample, summariseTransition } from "./transition-engine.js";
import { TRANSITIONS, transitionById } from "./transitions.js";
import { crossfaderGain, makeRoom, newTrack, pressLoop, trackPlace } from "./loops.js";

let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? `  (${detail})` : ""}`);
};
const near = (a, b, by = 0.02) => a !== null && Math.abs(a - b) <= by;

/**
 * A take by a simulated hand. Lanes are the example's, changed by
 * `hands[lane](beat)`, sampled every 5 ms and sent only when the 7-bit value
 * changes, with the first as the page's seed. Presses are the example's,
 * shifted by `presses[key]` beats, or left out if that is null; `extra` adds
 * more. Records follow the example's pull, turned on by the motor until then,
 * changed by `records[control](beat)` in degrees.
 */
function play(lesson, { hands = {}, presses = {}, extra = [], records = {}, bpm = 120, twitch = false, cutIn } = {}) {
  const step = 5 / (60000 / bpm);
  const lanes = {};
  for (const key of lesson.laneKeys) {
    const hand = hands[key] ?? ((b) => lesson.at(key, b));
    const samples = [];
    let last = null;
    for (let beat = -4; beat <= lesson.beats + 0.3; beat += step) {
      let value = Math.round(Math.min(1, Math.max(0, hand(beat))) * 127) / 127;
      if (twitch && Math.floor(beat) % 3 === 0 && beat % 1 < 0.05) value = Math.min(1, value + 1 / 127);
      if (value !== last) samples.push(samples.length ? { beat, value } : { beat, value, seed: true });
      last = value;
    }
    lanes[key] = samples;
  }
  const made = (lesson.presses ?? []).filter((p) => presses[p.key] !== null).map((p) => ({ beat: p.at + (presses[p.key] ?? 0), control: p.control, on: p.on }));
  const events = [...made, ...extra].sort((a, b) => a.beat - b.beat);
  const platters = {};
  for (const spin of lesson.spins ?? []) {
    const perBeat = (200 * 60) / bpm;
    const record = records[spin.control] ?? ((b) => Math.min(b, spin.from) * perBeat - spinExample(spin, b));
    platters[spin.control] = [];
    for (let beat = 0; beat <= lesson.beats + 0.3; beat += step) platters[spin.control].push({ beat, deg: record(beat) });
  }
  return { lanes, also: { presses: events, platters, ...(cutIn ? { cutIn } : {}) }, bpm };
}
const score = (lesson, take) => {
  // Through JSON, as the page keeps a take and reads it back.
  const result = JSON.parse(JSON.stringify(scoreTransition(take.lanes, lesson, take.bpm, take.also)));
  return { result, sum: summariseTransition(result, lesson) };
};
const stat = (sum, key) => sum.stats.find((s) => s.key === key);
const shift = (lesson, key, by) => (b) => lesson.at(key, b - by);
const values = (sum) => sum.stats.map((s) => `${s.key}=${s.value}`).join(", ");
const TECHNIQUES = ["blend", "long-blend", "cut", "echo-out", "filter-sweep", "loop-build", "acapella-over", "genre-flip", "reverb-tail", "backspin", "custom"];

// ---------------------------------------------------------------- the first three lessons, as they were

const OLD = ["blend", "long-blend", "filter-sweep"];
for (const id of OLD) {
  const lesson = transitionById(id);
  const { result, sum } = score(lesson, play(lesson));
  check(`${id}: the result has no new fields, so the app's copy still matches`, Object.keys(result).join() === "lesson,bpm,moves,pairs" && !("presses" in lesson) && !("lead" in lesson) && !("quick" in lesson.moves[0]) && sum.complete);
}
if (process.argv[2]) {
  const old = await import(pathToFileURL(resolve(process.argv[2])).href);
  let same = 0;
  let all = 0;
  for (const id of OLD) {
    const lesson = transitionById(id);
    for (const key of [null, ...lesson.laneKeys]) {
      for (const by of [-9, -2, -1.09, 0.4, 1.6, 3, 7, "still", "half", "none"]) {
        const hand = by === "still" ? () => lesson.startAt(key ?? "in.fader") : by === "half" ? (b) => (lesson.at(key ?? "in.fader", b) + lesson.startAt(key ?? "in.fader")) / 2 : shift(lesson, key ?? "in.fader", by);
        const { lanes } = play(lesson, { hands: { [key ?? "in.fader"]: hand }, twitch: key === null });
        if (by === "none" && key) delete lanes[key];
        else if (by === "none") for (const k of lesson.laneKeys) delete lanes[k];
        const now = scoreTransition(lanes, lesson, 120);
        const then = old.scoreTransition(lanes, lesson, 120);
        all++;
        if (JSON.stringify(now) === JSON.stringify(then) && JSON.stringify(summariseTransition(now, lesson)) === JSON.stringify(old.summariseTransition(then, lesson))) same++;
      }
    }
  }
  check("the first three lessons score exactly as in the older engine", same === all, `${same} of ${all} takes`);
}

// ---------------------------------------------------------------- every new lesson

const NEW = TRANSITIONS.filter((t) => !OLD.includes(t.id));
check("numbers run 1 upwards and ids are FlowGraph's techniques", TRANSITIONS.every((t, i) => t.number === i + 1 && t.title.startsWith(`Transition ${i + 1} — `) && t.id === t.technique && TECHNIQUES.includes(t.id)));
for (const lesson of TRANSITIONS) {
  // On fast, a channel fader moved just right still sounds like a cut, and nothing in the score would show it.
  const fades = lesson.laneKeys.some((k) => k.endsWith(".fader"));
  const contour = lesson.steps.filter((s) => s.targets?.some((t) => t.part === "front.deckContour" && t.at === 0.5));
  check(`${lesson.id}: ${fades ? "moves the channel faders, so its setup asks for Deck Contour in the middle" : "leaves the channel faders alone, so it does not ask for Deck Contour"}`, contour.length === (fades ? 1 : 0) && contour.every((s) => !s.during));
}
{
  const turning = transitionById("genre-flip").steps.flatMap((s) => s.targets ?? []).filter((t) => t.turning);
  check("genre flip: asks for both records to be turning first, and rings each one's Start/Stop", turning.map((t) => `${t.lane} ${t.turning}`).join() === "out.startStop out.platter,in.startStop in.platter" && turning.every((t) => /press its Start\/Stop/.test(t.hint)));
}
for (const lesson of NEW) {
  const own = { presses: lesson.presses ?? [], cuts: lesson.cuts ?? [], spins: lesson.spins ?? [] };
  const drawn = lesson.plot.flatMap((row) => (row.presses ?? []).map(([control]) => control));
  const records = lesson.plot.filter((row) => row.record).map((row) => row.record);
  check(`${lesson.id}: every press and record is drawn once, and lit on the picture`, [...new Set(own.presses.map((p) => p.control))].every((c) => drawn.filter((d) => d === c).length === 1 && lesson.highlight.includes(c)) && own.spins.every((s) => records.includes(s.control) && lesson.highlight.includes(s.control)) && lesson.laneKeys.every((k) => lesson.highlight.includes(k === "crossfader" ? "mixer.crossfader" : k)));
  check(`${lesson.id}: advice for each way a press, cut or spin can go wrong`, own.presses.every((p) => p.advice.missing && p.advice.late && p.advice.early) && own.cuts.every((c) => ["alreadyOver", "notMoved", "notFinished", "late", "early", "slow"].every((k) => c.advice[k])) && own.spins.every((s) => ["missing", "small", "late", "early"].every((k) => s.advice[k])));
  check(`${lesson.id}: a step is on screen as each thing is due`, [...own.presses, ...own.cuts, ...own.spins.map((s) => ({ at: s.from })), ...lesson.moves.map((m) => ({ at: m.mid }))].every(({ at }) => {
    const i = lesson.stepAt(at);
    return i !== -1 && at >= lesson.steps[i].during[0] - 0.5 && at <= lesson.steps[i].during[1] + 0.5;
  }));
  for (const bpm of [100, 124]) {
    const { sum } = score(lesson, play(lesson, { bpm, twitch: true }));
    check(`${lesson.id} as the example at ${bpm}, with twitching faders: complete, all on target`, sum.complete && sum.stats.every((s) => s.rating === 0) && sum.focus === lesson.nextStep, `${sum.headline} ${values(sum)}`);
  }
  {
    // Everything late by nearly a beat, which is slow but close enough.
    const hands = Object.fromEntries(lesson.laneKeys.map((k) => [k, shift(lesson, k, 0.9)]));
    const presses = Object.fromEntries(own.presses.map((p) => [p.key, 0.9]));
    const records = Object.fromEntries(own.spins.map((s) => [s.control, (b) => Math.min(b, s.from + 0.9) * 100 - spinExample(s, b - 0.9)]));
    const { sum } = score(lesson, play(lesson, { hands, presses, records }));
    check(`${lesson.id}, all of it 0.9 beats late: close enough, complete, with something to work on`, sum.complete && sum.focus !== lesson.nextStep && sum.stats.some((s) => s.rating === 1) && sum.stats.filter((s) => s.counts !== false).every((s) => s.rating < 2), values(sum));
  }
  {
    const hands = Object.fromEntries(lesson.laneKeys.map((k) => [k, () => lesson.startAt(k)]));
    const presses = Object.fromEntries(own.presses.map((p) => [p.key, null]));
    const { sum } = score(lesson, play(lesson, { hands, presses, records: Object.fromEntries(own.spins.map((s) => [s.control, () => 0])) }));
    check(`${lesson.id}, nothing touched: not complete, says so`, !sum.complete && sum.headline === "Nothing moved on the mixer during that take." && /Nothing came through/.test(sum.focus) && sum.stats.every((s) => s.missing), `${sum.headline} ${values(sum)}`);
    const none = summariseTransition(scoreTransition({}, lesson, 120), lesson);
    check(`${lesson.id}, no messages at all: the same`, !none.complete && /Nothing came through/.test(none.focus) && none.stats.every((s) => s.missing), none.focus);
  }
  for (const p of own.presses) {
    const missed = score(lesson, play(lesson, { presses: { [p.key]: null } })).sum;
    check(`${lesson.id}, ${p.label.toLowerCase()} missing: not complete`, !missed.complete && missed.stats.some((s) => s.missing && s.counts !== false), values(missed));
    const b = p.bands ?? lesson.bands.press;
    for (const [way, by] of [["late", b[1] + 0.5], ["early", -b[1] - 0.5]]) {
      const { sum } = score(lesson, play(lesson, { presses: { [p.key]: by } }));
      const s = stat(sum, `${p.key}Timing`);
      check(`${lesson.id}, ${p.label.toLowerCase()} far too ${way}: to work on, not complete, told so`, s.rating === 2 && s.value.endsWith(way) && !sum.complete && sum.focus === p.advice[way], `${s.value}; ${sum.focus}`);
    }
  }
}

// ---------------------------------------------------------------- the pieces

check("shared and deck controls map both ways round", controlFor("crossfader", 2) === "mixer.crossfader" && controlFor("fx.depth", 1) === "fx.depth" && controlFor("out.paddle", 1) === "ch1.paddleLock" && controlFor("in.paddle", 1) === "ch2.paddleLock" && controlFor("out.loopHalve", 2) === "deck2.loopHalve" && controlFor("out.platter", 1) === "deck1.platter" && controlFor("in.pad1", 2) === "deck1.pad1" && otherSide("out.loop") === "in.loop" && otherSide("crossfader") === null);
for (const [what, extra] of [["an unknown button", { presses: [{ key: "x", control: "out.nothing", on: true, at: 0 }] }], ["a cut on a lane that is not there", { cuts: [{ key: "x", lane: "crossfader", at: 0 }] }]]) {
  let threw = false;
  try {
    defineTransition({ id: "x", bars: 1, lanes: { "in.fader": [[0, 0]] }, moves: [], steps: [], ...extra });
  } catch {
    threw = true;
  }
  check(`${what} is refused`, threw);
}
{
  const back = pulledBack([{ beat: 0, deg: 0 }, { beat: 1, deg: 100 }, { beat: 2, deg: 40 }, { beat: 3, deg: 120 }]);
  check("a record's pull back is measured from the furthest forward it got", back.map((s) => s.back).join() === "0,0,60,0");
}

// ---------------------------------------------------------------- echo out

{
  const echo = transitionById("echo-out");
  const run = (opts) => score(echo, play(echo, opts));
  check("echo out example: 8 bars, paddle on at bar 4, faders swap at bar 5, paddle off at bar 7", echo.beats === 32 && echo.presses.map((p) => `${p.on}${p.at}`).join() === "true12,false24" && echo.at("out.fader", 15) === 1 && echo.at("in.fader", 15) === 0 && echo.at("out.fader", 17) === 0 && echo.at("in.fader", 17) === 1);
  const swapLate = run({ hands: { "out.fader": shift(echo, "out.fader", 2), "in.fader": shift(echo, "in.fader", 2) } }).sum;
  check("echo out, faders swapped 2 beats late: not complete, told to swap sooner", !swapLate.complete && stat(swapLate, "swapTiming").value === "2 beats late" && /sooner/.test(swapLate.focus), swapLate.focus);
  const gap = run({ hands: { "in.fader": shift(echo, "in.fader", 2) } }).sum;
  check("echo out, incoming fader 2 beats behind: a gap with only the echo", stat(gap, "swapOverlap").value === "neither in for 2 beats" && /only the echo/.test(gap.focus), gap.focus);
  const both = run({ hands: { "out.fader": () => 1 } }).sum;
  check("echo out, outgoing fader left up: not complete, told to pull it down", !both.complete && /outgoing channel fader all the way down/.test(both.focus), both.focus);
  const seeded = run({ presses: { echoOn: null, echoOff: null }, extra: [{ beat: -4, control: "out.paddle", on: true, seed: true }] }).sum;
  check("echo out, paddle locked on from the start: says so", stat(seeded, "echoOnTiming").value === "on from the start" && /Start with the paddle off/.test(seeded.focus), seeded.focus);
  const other = run({ presses: { echoOn: null, echoOff: null }, extra: [{ beat: 12, control: "in.paddle", on: true }, { beat: 24, control: "in.paddle", on: false }] }).sum;
  check("echo out, the other deck's paddle: says so", stat(other, "echoOnTiming").value === "pressed on the other deck" && /other deck/.test(other.focus), other.focus);
  const settled = run({ extra: [{ beat: -3, control: "out.paddle", on: true }, { beat: -2, control: "out.paddle", on: false }] });
  check("echo out, paddle flicked in the count-in: not counted against the take", settled.sum.complete && settled.sum.stats.every((s) => s.rating === 0) && near(settled.result.presses[1].offset, 0), values(settled.sum));
  const twice = run({ extra: [{ beat: 13, control: "out.paddle", on: false }, { beat: 13.5, control: "out.paddle", on: true }] }).sum;
  check("echo out, paddle worked twice: complete, with the extra one shown", twice.complete && stat(twice, "echoOnExtra")?.value === "1 extra", values(twice));
  const lit = (list) => score(echo, { ...play(echo), also: { presses: [{ beat: 12, control: "out.paddle", on: true, lit: list }, { beat: 24, control: "out.paddle", on: false }] } }).sum;
  check("echo out, FX 2 lit: shown", stat(lit([2]), "echoOnLit").value === "FX 2" && lit([2]).focus === echo.nextStep);
  check("echo out, no FX button lit: still complete, but the thing to work on", lit([]).complete && /No FX button was lit/.test(lit([]).focus), lit([]).focus);
  const held = run({ presses: { echoOff: -6 } }).sum;
  check("echo out, paddle held down and let go at bar 5: told to leave it on", !held.complete && /push it up instead/.test(held.focus), held.focus);
}

// ---------------------------------------------------------------- loop build

{
  const build = transitionById("loop-build");
  const run = (opts) => score(build, play(build, opts));
  check("loop build example: 16 bars, loop at bar 5, halved at bars 9, 11 and 12, drop at bar 13, loop off at bar 14", build.beats === 64 && build.presses.map((p) => p.at).join() === "16,32,40,44,52" && build.at("in.fader", 26) === 0.5 && build.at("out.fader", 47) === 1 && build.at("out.fader", 49) === 0 && build.at("in.low", 49) === EQ_CENTRE);
  const late = run({ presses: { halve1: 1, halve2: 1, halve3: 1 } });
  check("loop build, all three halvings a beat late: three late presses, not one missed", late.sum.complete && ["halve1", "halve2", "halve3"].every((k) => stat(late.sum, `${k}Timing`).value === "1 beat late") && !stat(late.sum, "halve3Extra"), values(late.sum));
  const two = run({ presses: { halve2: null } }).sum;
  check("loop build, the middle halving missed: that one, and only that one", !two.complete && stat(two, "halve2Timing").value === "not pressed" && stat(two, "halve1Timing").rating === 0 && stat(two, "halve3Timing").rating === 0 && /bar 11/.test(two.focus), two.focus);
  const four = run({ extra: [{ beat: 45, control: "out.loopHalve", on: true }] }).sum;
  check("loop build, halved once too often: complete, says one too many", four.complete && stat(four, "halve3Extra").value === "1 extra" && stat(four, "halve3Extra").label === "Loop halve: extra presses" && /1 press more/.test(four.focus) && /three times in all/.test(four.focus), four.focus);
  const undone = run({ extra: [{ beat: 16.5, control: "out.loop", on: true }] }).sum;
  check("loop build, loop pressed twice at bar 5: it is off again, so not complete", !undone.complete && stat(undone, "loopOffExtra").value === "1 extra" && /turns the loop on or off/.test(undone.focus), undone.focus);
  const redone = run({ extra: [{ beat: 16.5, control: "out.loop", on: true }, { beat: 16.9, control: "out.loop", on: true }] }).sum;
  check("loop build, loop pressed three times at bar 5: on after all, complete", redone.complete && stat(redone, "loopOffExtra").value === "2 extra", redone.focus);
  const stuck = run({ presses: { loopOff: null } }).sum;
  check("loop build, loop left on: told to let it go", !stuck.complete && /not left looping/.test(stuck.focus), stuck.focus);
  const never = run({ presses: { loopOn: null } }).sum;
  check("loop build, loop never started: the first press is the missing one", stat(never, "loopOnTiming").value === "not pressed" && stat(never, "loopOffTiming").rating === 0 && /first beat of bar 5/.test(never.focus), values(never));
  const letGo = run({ extra: [16.2, 32.2, 40.2, 44.2, 52.2].map((beat, i) => ({ beat, control: i % 4 ? "out.loopHalve" : "out.loop", on: false })) }).sum;
  check("loop build, buttons let go after each press: makes no difference", letGo.complete && letGo.stats.every((s) => s.rating === 0), values(letGo));
  const bassIn = run({ hands: { "in.low": () => EQ_CENTRE } }).sum;
  check("loop build, incoming bass in from the start: told to hold it for the drop", !bassIn.complete && /bass EQ stays all the way left/.test(bassIn.focus), bassIn.focus);
}

// ---------------------------------------------------------------- cut

{
  const cut = transitionById("cut");
  const run = (hand, opts = {}) => score(cut, play(cut, { hands: hand ? { crossfader: hand } : {}, ...opts }));
  const thrown = (from, beats) => (b) => (b - from) / beats;
  check("cut example: 8 bars, the crossfader across on the first beat of bar 5", cut.beats === 32 && cut.at("crossfader", 15.9) === 0 && cut.at("crossfader", 16.1) === 1 && near(run().result.cuts[0].offset, 0, 0.05));
  const hands = run(thrown(15.95, 0.2)).sum;
  check("cut, a real hand's throw of a tenth of a second: on time and clean", hands.complete && hands.stats.every((s) => s.rating === 0), values(hands));
  const late = run(shift(cut, "crossfader", 0.6)).sum;
  check("cut, half a beat late: close, complete, told to cut sooner", late.complete && stat(late, "cutTiming").rating === 1 && stat(late, "cutTiming").value === "0.5 beats late" && /sooner/.test(late.focus), `${stat(late, "cutTiming").value}; ${late.focus}`);
  const later = run(shift(cut, "crossfader", 1.5)).sum;
  check("cut, 1.5 beats late: to work on, not complete", !later.complete && stat(later, "cutTiming").value === "1.5 beats late", later.headline);
  const early = run(shift(cut, "crossfader", -4)).sum;
  check("cut, a bar early: not complete, told to hold", !early.complete && stat(early, "cutTiming").value === "4 beats early" && /Hold the crossfader/.test(early.focus), early.focus);
  const slow = run(thrown(16, 3)).sum;
  check("cut, slid across over 3 beats: on time, both heard, told to throw it faster", slow.complete && stat(slow, "cutTiming").rating === 0 && stat(slow, "cutClean").value === "both heard for 2.75 beats" && /faster/.test(slow.focus), values(slow));
  const half = run((b) => (b < 16 ? 0 : 0.5)).sum;
  check("cut, stopped halfway: not complete, told to go all the way", !half.complete && half.headline.startsWith("0 of 1 moves made") && stat(half, "cutTiming").value === "stopped part of the way" && /all the way across/.test(half.focus), half.focus);
  const over = run(() => 1).sum;
  check("cut, crossfader on the wrong side from the start: says so", !over.complete && stat(over, "cutTiming").value === "already over at the start" && /outgoing track's side/.test(over.focus), over.focus);
  const nudge = run((b) => (b < 16 && b > 6 && b < 7 ? 0.04 : cut.at("crossfader", b))).sum;
  check("cut, the fader leaned on but short of where the sound starts: not a cut", nudge.complete && stat(nudge, "cutTiming").rating === 0, values(nudge));
  const leak = run((b) => (b > 6 && b < 7 ? 0.2 : cut.at("crossfader", b))).result;
  check("cut, let in for a moment earlier: the cut is still the one nearest the beat", near(leak.cuts[0].offset, 0, 0.05), JSON.stringify(leak.cuts[0]));
  // The same slow throw, on a mixer where the sound starts a third of the way in.
  const wide = run(thrown(16, 3), { cutIn: { out: 0.33, in: 0.33 } });
  check("cut, timed by where each track is heard, not by the fader's place", near(wide.result.cuts[0].offset, 1, 0.05) && near(wide.result.cuts[0].both, 1, 0.1), JSON.stringify(wide.result.cuts[0]));
  // Nothing known before the throw: its first message is already part of the way.
  const unseen = summariseTransition(scoreTransition({ crossfader: [{ beat: 16.02, value: 0.4 }, { beat: 16.06, value: 1 }] }, cut, 120), cut);
  check("cut, crossfader never seen before the throw: still counted", unseen.complete && stat(unseen, "cutTiming").value === "on time", values(unseen));
}

// ---------------------------------------------------------------- reverb tail

{
  const tail = transitionById("reverb-tail");
  const run = (opts) => score(tail, play(tail, opts));
  check("reverb tail example: 32 bars, paddle on at bar 17, depth up to bar 25, fader down, paddle off at bar 29", tail.beats === 128 && tail.presses.map((p) => `${p.on}${p.at}`).join() === "true64,false112" && tail.at("fx.depth", 64) === 0 && tail.at("fx.depth", 80) === 0.5 && tail.at("fx.depth", 95) > 0.95 && tail.at("out.fader", 95) === 1 && tail.at("out.fader", 97) === 0);
  const late = run({ hands: { "out.fader": shift(tail, "out.fader", 2) } }).sum;
  check("reverb tail, outgoing fader 2 beats late: timed as one quick move, not complete", !late.complete && stat(late, "outFaderTiming").value === "2 beats late" && !stat(late, "outFaderLength") && /first beat of bar 25/.test(late.focus), late.focus);
  const depthLate = run({ hands: { "fx.depth": shift(tail, "fx.depth", 5) } }).sum;
  check("reverb tail, depth 5 beats late: close, complete, told when to start", depthLate.complete && stat(depthLate, "depthTiming").rating === 1 && /as bar 17 begins/.test(depthLate.focus), depthLate.focus);
  const jump = run({ hands: { "fx.depth": (b) => (b < 80 ? 0 : 1) } }).sum;
  check("reverb tail, depth jumped halfway through: complete, told to spread it", jump.complete && /more slowly/.test(jump.focus), jump.focus);
  const dry = run({ hands: { "fx.depth": () => 0 } }).sum;
  check("reverb tail, depth never turned: not complete, told to turn it", !dry.complete && stat(dry, "depthTiming").value === "not moved" && /FX Depth from all the way left/.test(dry.focus), dry.focus);
  const up = run({ hands: { "fx.depth": () => 1 } }).sum;
  check("reverb tail, depth already up: told to start at the left", !up.complete || /FX Depth/.test(up.focus), up.focus);
  const wrongEnd = run({ presses: { reverbOn: null, reverbOff: null }, extra: [{ beat: 64, control: "in.paddle", on: true }, { beat: 112, control: "in.paddle", on: false }] }).sum;
  check("reverb tail, the other deck's paddle: says so", /other deck/.test(wrongEnd.focus), wrongEnd.focus);
}

// ---------------------------------------------------------------- backspin

{
  const back = transitionById("backspin");
  const run = (opts) => score(back, play(back, opts));
  const perBeat = 100; // degrees a beat at 120 bpm
  const pull = (from, degrees, beats = 1) => ({ "out.platter": (b) => Math.min(b, from) * perBeat - spinExample({ from, to: from + beats, degrees }, b) });
  check("backspin example: 4 bars, pulled back on beat 4 of bar 2, cut on bar 3", back.beats === 16 && back.spins[0].from === 7 && near(run().result.spins[0].offset, 0, 0.1) && near(run().result.spins[0].degrees, 450, 2) && near(run().result.cuts[0].offset, 0, 0.05));
  const motor = run({ records: { "out.platter": (b) => (b < 8 ? Math.min(b, 7) * perBeat - spinExample(back.spins[0], b) : 7 * perBeat - 450 + (b - 8) * perBeat) } }).sum;
  check("backspin, the motor picks the record up again after the pull: makes no difference", motor.complete && motor.stats.every((s) => s.rating === 0), values(motor));
  const held = run({ records: { "out.platter": (b) => (b < 4 ? b : 4) * perBeat - spinExample(back.spins[0], b) } }).sum;
  check("backspin, the record held still first: timed from when it goes back", held.complete && stat(held, "spinTiming").rating === 0, values(held));
  const late = run({ records: pull(8, 450) }).sum;
  check("backspin, pulled a beat late: close, told to pull sooner", late.complete && stat(late, "spinTiming").value === "1 beat late" && /sooner/.test(late.focus), late.focus);
  const early = run({ records: pull(3, 450) }).sum;
  check("backspin, pulled a bar early: not complete, told to wait", !early.complete && stat(early, "spinTiming").value === "4 beats early" && /Let the record play/.test(early.focus), early.focus);
  const nudge = run({ records: pull(7, 50) }).sum;
  check("backspin, only nudged: not a spin, told to pull further", !nudge.complete && stat(nudge, "spinTiming").value === "only 50° back" && /further/.test(nudge.focus), nudge.focus);
  const short = run({ records: pull(7, 200) }).sum;
  check("backspin, half a turn: complete, told to pull further", short.complete && stat(short, "spinSize").value === "0.5 turns back" && stat(short, "spinSize").rating === 1 && /further/.test(short.focus), values(short));
  const far = run({ records: pull(7, 1200) }).sum;
  check("backspin, three turns: further than the example is no fault", far.complete && stat(far, "spinSize").rating === 0, values(far));
  const noCut = run({ hands: { crossfader: () => 0 } }).sum;
  check("backspin, crossfader never thrown: not complete, told to throw it", !noCut.complete && /throw the crossfader all the way across/.test(noCut.focus), noCut.focus);
  const noSpin = run({ records: { "out.platter": (b) => b * perBeat } }).sum;
  check("backspin, record left turning: not complete, told to pull it back", !noSpin.complete && stat(noSpin, "spinTiming").value === "not pulled back" && /pull the outgoing record back/.test(noSpin.focus), noSpin.focus);
}

// ---------------------------------------------------------------- genre flip

{
  const flip = transitionById("genre-flip");
  const run = (opts) => score(flip, play(flip, opts));
  check("genre flip example: 8 bars, old track stopped at bar 4, new one dropped and cut in at bar 5", flip.beats === 32 && flip.presses.map((p) => `${p.control} ${p.at}`).join() === "out.startStop 12,in.pad1 16" && near(run().result.cuts[0].offset, 0, 0.05));
  const late = run({ hands: { crossfader: shift(flip, "crossfader", 0.6) }, presses: { drop: 0.6 } }).sum;
  check("genre flip, drop half a beat late with both hands: close, complete, told to count", late.complete && stat(late, "dropTiming").rating === 1 && stat(late, "cutTiming").rating === 1 && /counting/.test(late.focus), late.focus);
  const again = run({ extra: [{ beat: 13, control: "out.startStop", on: true }] }).sum;
  check("genre flip, Start/Stop pressed twice: not complete, says a second press starts it again", !again.complete && stat(again, "brakeExtra").value === "1 extra" && /starts the old track again/.test(again.focus), again.focus);
  const wrong = run({ presses: { brake: null }, extra: [{ beat: 12, control: "in.startStop", on: true }] }).sum;
  check("genre flip, the other deck stopped: says so", !wrong.complete && stat(wrong, "brakeTiming").value === "pressed on the other deck", wrong.focus);
  const noCut = run({ hands: { crossfader: () => 0 } }).sum;
  check("genre flip, crossfader never thrown: not complete, told to throw it", !noCut.complete && /throw the crossfader all the way across/.test(noCut.focus), noCut.focus);
}

// ---------------------------------------------------------------- the page's own sound, as numbers

{
  const across = [0, 0.04, 0.05, 0.09, 0.5, 0.91, 0.95, 1];
  check("crossfader: each track silent at the far end, both full on between", across.map((p) => crossfaderGain(p, "in", 0.05).toFixed(2)).join() === "0.00,0.00,0.00,1.00,1.00,1.00,1.00,1.00" && across.every((p) => Math.abs(crossfaderGain(p, "out", 0.05) - crossfaderGain(1 - p, "in", 0.05)) < 1e-9));
  let t = newTrack(-4);
  check("a track plays on", trackPlace(t, 0) === 4 && trackPlace(t, 16) === 20);
  t = pressLoop(t, "loop", 16.1);
  check("loop on: four beats from the nearest beat, without a jump", t.loop.start === 20 && t.loop.length === 4 && near(trackPlace(t, 16.1), 20.1, 1e-9) && near(trackPlace(t, 20), 20, 1e-9) && near(trackPlace(t, 27), 23, 1e-9));
  t = pressLoop(t, "loopHalve", 32.05);
  t = pressLoop(t, "loopHalve", 40);
  t = pressLoop(t, "loopHalve", 44);
  check("halved three times: half a beat, still in time", t.loop.length === 0.5 && near(trackPlace(t, 44.25), 20.25, 1e-9) && near(trackPlace(t, 44.75), 20.25, 1e-9));
  t = pressLoop(t, "loop", 52);
  check("loop off: plays on from where it is", t.loop === null && near(trackPlace(t, 53), 21, 1e-9));
  const early = pressLoop(newTrack(-4), "loop", 15.9);
  check("loop pressed a little early: starts on the beat ahead", early.loop.start === 20 && near(trackPlace(early, 16), 20, 1e-9));
  const room = makeRoom(44100, 3);
  const loud = (from, to) => Math.sqrt(room.slice(from * 44100, to * 44100).reduce((sum, v) => sum + v * v, 0) / ((to - from) * 44100));
  check("reverb: dies away and is the same each time", room.every(Number.isFinite) && loud(0, 0.5) > 10 * loud(1.5, 2) && makeRoom(44100, 3).every((v, i) => v === room[i]));
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
