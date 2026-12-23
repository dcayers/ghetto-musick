/* global console, process, URL */
/**
 * Checks the cueing and timing lessons against simulated takes with known
 * mistakes. Run from the repo root:
 * node docs/spikes/midi-probe/check-cue-lessons.js
 */
import { readFileSync } from "node:fs";
import {
  createChase,
  createLoopTrack,
  createNudgeReader,
  deckControl,
  definePressLesson,
  matchNow,
  nearestBeat,
  pickGoal,
  platterAfter,
  pressesOf,
  roleOf,
  scorePresses,
  scoreTempo,
  sliderPct,
  sliderPlace,
  summarise,
} from "./cue-engine.js";
import { CUE_LESSONS, cueLessonById } from "./cue-lessons.js";
import { PARTS } from "./layout.js";
import { makeLoop } from "./loops.js";

let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail !== "" ? `  (${detail})` : ""}`);
};
const near = (a, b, by) => Math.abs(a - b) <= by;

const start = cueLessonById("start");
const cues = cueLessonById("hot-cues");
const loops = cueLessonById("loops");
const tempo = cueLessonById("tempo");
const pressLessons = [start, cues, loops];

/** Down and up at a beat. `hold` is how long it is held, in beats. */
const tap = (control, beat, hold = 0.2) => [
  { beat, control, on: true },
  { beat: beat + hold, control, on: false },
];
/** A take that follows the lesson, late by lateMs, with `change(hit, i, beat)` to spoil single hits (return null to miss, or events). */
function play(lesson, bpm, { lateMs = 0, change = (_, __, beat) => beat } = {}) {
  return lesson.hits.flatMap((hit, i) => {
    const got = change(hit, i, hit.beat + (lateMs * bpm) / 60000);
    return got === null ? [] : typeof got === "number" ? tap(hit.control, got) : got;
  });
}
const mark = (lesson, bpm, events, motor, heard) => {
  const r = scorePresses(events, lesson, bpm, motor);
  return { r, s: summarise(JSON.parse(JSON.stringify(r)), lesson, heard) }; // as it comes back from storage
};
const stat = (s, key) => s.stats.find((x) => x.key === key);

// ---- the lessons themselves

check("the four lessons, in order", CUE_LESSONS.map((l) => l.id).join() === "start,hot-cues,loops,tempo");
const map = JSON.parse(readFileSync(new URL("./rane-one-map.json", import.meta.url)));
const ids = new Set(map.controls.map((c) => c.id));
for (const lesson of CUE_LESSONS) {
  const named = [...lesson.listen, ...lesson.steps.flatMap((s) => (s.checks ?? []).map((c) => c.control))];
  check(`${lesson.id}: every control is in the map and on the picture, on both decks`, [1, 2].every((d) => named.every((c) => ids.has(deckControl(c, d)) && PARTS[deckControl(c, d)])));
}
check("roles go to a deck and back", deckControl("deck.pad3", 2) === "deck2.pad3" && roleOf("deck2.pad3", 2) === "deck.pad3" && roleOf("deck1.pad3", 2) === null && roleOf("mixer.crossfader", 1) === null);
for (const lesson of pressLessons) {
  check(`${lesson.id}: every press is on the graph once`, lesson.controls.every((c) => lesson.plot.filter((row) => row.controls.includes(c)).length === 1));
}
let refused = 0;
for (const hits of [[{ beat: 0, control: "deck.nothing" }], [{ beat: 99, control: "deck.loop" }], [{ beat: 4, control: "deck.loop" }, { beat: 0, control: "deck.loop" }]]) {
  try {
    definePressLesson({ id: "x", bars: 4, steps: [], need: 0, hits });
  } catch {
    refused++;
  }
}
check("bad lesson data is refused", refused === 3);
check("hot cues build from 1 to 2 to 4 pads a bar", cues.parts.map((p) => cues.hits.filter((h) => h.beat >= p.from && h.beat < p.to).length / 4).join() === "1,2,4");
check("the next press: named ahead, and held until half a beat after", loops.nextAt(0).name === "Loop on" && loops.nextAt(16.4).name === "Loop on" && loops.nextAt(16.6).name === "First halving" && loops.nextAt(33) === null);
check("the step lights for each start", [8, 24, 40, 56].every((b) => start.stepAt(b) === 2) && start.stepAt(16) === 3 && start.stepAt(21) === 2);
check("a part's step stays lit to its end", cues.stepAt(15.5) === 1 && cues.stepAt(16) === 2 && cues.stepAt(47) === 3 && loops.stepAt(13) === 1 && loops.stepAt(40) === -1);

// ---- good, late and early takes

for (const lesson of pressLessons) {
  for (const bpm of [100, 124]) {
    const { r, s } = mark(lesson, bpm, play(lesson, bpm));
    check(`${lesson.id} at ${bpm}: the example itself is complete and on target`, s.complete && s.focus === lesson.nextStep && r.extras.length === 0 && s.stats.every((x) => x.rating === 0 || x.rating === null));
  }
  const [good, close] = lesson.bands.timing;
  const sides = [1, -1].map((side) => {
    const nearly = mark(lesson, 124, play(lesson, 124, { lateMs: side * (close - 10) })).s;
    const far = mark(lesson, 124, play(lesson, 124, { lateMs: side * (close + 40) })).s;
    const text = JSON.stringify(nearly.stats);
    const word = side > 0 ? "late" : "early";
    return nearly.complete && !far.complete && text.includes(`${close - 10} ms ${word}`) && nearly.focus.match(side > 0 ? /late|after/ : /early|before|ahead/) !== null;
  });
  check(`${lesson.id}: ${close - 10} ms late is complete and coached, ${close + 40} ms late is not`, sides[0]);
  check(`${lesson.id}: the same early`, sides[1]);
  check(`${lesson.id}: ${good - 5} ms late is on target`, mark(lesson, 100, play(lesson, 100, { lateMs: good - 5 })).s.focus === lesson.nextStep);
}
check("close never reaches the sixteenth next door at 124", pressLessons.every((l) => l.bands.timing[1] < 60000 / 124 / 4));

// ---- missed, extra and no input

for (const lesson of pressLessons) {
  const { r, s } = mark(lesson, 100, []);
  check(`${lesson.id}: no input says so, and is not complete`, !s.complete && s.focus === lesson.advice.nothing && r.hits.every((h) => h.state === "missed") && s.headline.startsWith("No presses"));
}
{
  const one = mark(start, 100, play(start, 100, { change: (h, i, b) => (i === 2 ? null : b) }));
  check("start: one start missed is still complete, 3 of 4", one.s.complete && stat(one.s, "right").value === "3 of 4");
  const two = mark(start, 100, play(start, 100, { change: (h, i, b) => (i === 2 || i === 4 ? null : b) }));
  check("start: two missed is not, and says which bars", !two.s.complete && two.s.focus === start.advice.missed);
  const noStops = mark(start, 100, play(start, 100, { change: (h, i, b) => (h.free ? null : b) }));
  check("start: stops are not scored", noStops.s.complete && stat(noStops.s, "right").value === "4 of 4");
  const lateStops = mark(start, 100, play(start, 100, { change: (h, i, b) => (h.free && i < 6 ? b + 6.5 : b) }));
  check("start: a stop 1.5 beats before the next start is a stop, not a double press", lateStops.s.complete && lateStops.r.extras.length === 0, lateStops.s.headline);
}
{
  const { s } = mark(cues, 100, play(cues, 100, { change: (h, i, b) => (i % 3 === 0 ? null : b) }));
  check("cues: a third missed is not complete", !s.complete && s.focus === cues.advice.missed, stat(s, "right").value);
  const easy = mark(cues, 100, play(cues, 100, { change: (h, i, b) => (h.beat >= 32 ? null : b) }));
  check("cues: the two easy parts alone do not complete it", !easy.s.complete && stat(easy.s, "part0").rating === 0 && stat(easy.s, "part32").value === "0 of 16");
  const swapped = mark(cues, 100, play(cues, 100, { change: (h, i, b) => (h.control === "deck.pad3" ? tap("deck.pad4", b) : b) }));
  check("cues: pad 4 for pad 3 is a wrong pad, not a miss and an extra", swapped.r.extras.length === 0 && stat(swapped.s, "wrong").value === "4" && swapped.s.focus === cues.advice.wrong);
  const spam = mark(cues, 100, [...Array(96).keys()].flatMap((i) => tap(`deck.pad${(i % 4) + 1}`, i / 2, 0.1)));
  check("cues: hitting pads all the time is not complete", !spam.s.complete && stat(spam.s, "extra").rating === 2, `${stat(spam.s, "right").value}, ${spam.r.extras.length} extra`);
  const beatOff = mark(cues, 100, play(cues, 100, { lateMs: 600 }));
  check("cues: a whole beat late reads as a beat, not as misses", stat(beatOff.s, "timing").value === "1 beat late" && !beatOff.s.complete);
  const uneven = mark(cues, 100, play(cues, 100, { change: (h, i, b) => b + ((i % 2 ? 1 : -1) * 70) / 600 }));
  check("cues: early and late by turns is uneven, not on target", stat(uneven.s, "timing").rating === 0 && stat(uneven.s, "even").rating === 2 && uneven.s.focus === cues.advice.uneven);
  const other = mark(cues, 100, [], undefined, { unknownNotes: 12 });
  check("cues: pads in another mode are named as the likely cause", other.s.focus === cues.advice.otherMode);
  const warm = mark(cues, 100, [...tap("deck.pad1", -3), ...tap("deck.pad5", -2), ...play(cues, 100)]);
  check("cues: trying the pads in the count-in costs nothing", warm.r.extras.length === 0 && warm.s.complete);
}
{
  const { s } = mark(loops, 100, play(loops, 100, { change: (h, i, b) => (i === 2 ? null : b) }));
  check("loops: a halving missed is not complete, and says which", !s.complete && s.focus === loops.hits[2].advice.missed && stat(s, "hit2").value === "not pressed");
  const late = mark(loops, 100, play(loops, 100, { change: (h, i, b) => (i === 0 ? b + 4 : b) }));
  check("loops: a loop on a bar late reads as 4 beats late", stat(late.s, "hit0").value === "4 beats late" && !late.s.complete);
  const once = mark(loops, 100, [...play(loops, 100), ...tap("deck.loopHalve", 30)]);
  check("loops: one halving too many is extra, close, still complete", once.s.complete && stat(once.s, "extra").rating === 1);
  const three = mark(loops, 100, [...play(loops, 100), ...tap("deck.loopHalve", 29.2), ...tap("deck.loopHalve", 30.2), ...tap("deck.loopHalve", 31.2)]);
  check("loops: three too many is not complete", !three.s.complete && three.s.focus === loops.advice.extra);
}

// ---- double presses and held buttons

{
  const twice = (n) => (h, i, b) => (i === n ? [...tap(h.control, b, 0.1), ...tap(h.control, b + 0.3, 0.1)] : b);
  const pad = mark(cues, 100, play(cues, 100, { change: twice(0) }));
  check("double press on a pad: the hit counts, the second is one extra", pad.s.complete && pad.r.extras.length === 1 && pad.r.extras[0].double && near(pad.r.hits[0].ms, 0, 0.01) && stat(pad.s, "right").value === "28 of 28");
  const deck = mark(start, 100, play(start, 100, { change: twice(0) }));
  check("double press on Start/Stop: the deck is off again, so that start does not count", deck.r.hits[0].state === "undone" && deck.r.hits[0].why === "twice" && stat(deck.s, "right").value === "3 of 4" && deck.s.focus === start.advice.twice);
  const loop = mark(loops, 100, play(loops, 100, { change: twice(0) }));
  check("double press on Loop: undone, not complete", stat(loop.s, "hit0").value === "pressed twice" && !loop.s.complete && loop.s.focus === loops.advice.twice);
  const fixed = mark(loops, 100, play(loops, 100, { change: (h, i, b) => (i === 0 ? [...tap(h.control, b - 1.5), ...tap(h.control, b - 1), ...tap(h.control, b)] : b) }));
  check("on by mistake, off, then on with the beat: timed from the press that stuck", fixed.r.hits[0].state === "hit" && near(fixed.r.hits[0].ms, 0, 0.01) && fixed.r.extras.length === 2);

  const held = mark(cues, 100, play(cues, 100, { change: (h, i, b) => tap(h.control, b, 0.95) }));
  check("held pads score the same as taps", held.s.complete && stat(held.s, "right").value === "28 of 28" && held.r.extras.length === 0);
  const repeats = pressesOf([{ beat: 1, control: "deck.loop", on: true }, { beat: 1.5, control: "deck.loop", on: true }, { beat: 3, control: "deck.loop", on: false }]);
  check("a held button that repeats 'down' is one press", repeats.length === 1 && repeats[0].up === 3);
  check("a button held since before the take is no press", pressesOf([{ beat: 0.5, control: "deck.loop", on: false }]).length === 0);
  const never = mark(loops, 100, loops.hits.slice(0, 1).map((h) => ({ beat: h.beat, control: h.control, on: true })));
  check("a button never let go is one press", never.r.hits[0].state === "hit" && never.r.extras.length === 0);
}

// ---- the platter after Start/Stop

/** Ticks sampled every 16 ms from a speed (ticks a second) at a time in ms. */
function spin(speed, from, to) {
  const out = [];
  let ticks = 0;
  for (let ms = from; ms <= to; ms += 16) {
    ticks += (speed(ms) * 16) / 1000;
    out.push({ ms, ticks: Math.round(ticks) });
  }
  return out;
}
{
  const up = platterAfter(spin((ms) => 2000 * Math.max(0, Math.min(1, ms / 400)), -500, 2500), 0);
  check("platter: a motor taking 0.4 s to start is measured", up?.went === "up" && near(up.ms, 370, 50), Math.round(up?.ms));
  check("platter: a press that stops it is seen", platterAfter(spin((ms) => 2000 * Math.max(0, Math.min(1, 1 - ms / 400)), -500, 2500), 0)?.went === "down");
  check("platter: nothing to go on is unknown", platterAfter([], 0) === null && platterAfter(spin(() => 0, -500, 2500), 0) === null);
  const stopped = mark(start, 100, play(start, 100), (p) => (p.beat < 10 ? { went: "down" } : { went: "up", ms: 400 }));
  check("start: a press that stopped a running deck is not a start", stopped.r.hits[0].why === "stopped" && stopped.s.focus === start.advice.stopped && stat(stopped.s, "motor").value.includes("0.40 s"));
  const turned = mark(start, 100, play(start, 100, { change: (h, i, b) => (i === 4 ? [...tap(h.control, b, 0.1), ...tap(h.control, b + 0.3, 0.1)] : b) }), (p) => (p.beat > 50 ? { went: "down" } : null));
  check("start: a double press that turns the next start round is the one coached", turned.r.hits[6].state === "undone" && turned.s.focus === start.advice.twice && !turned.s.complete);
  const slow = mark(start, 100, play(start, 100), () => ({ went: "up", ms: 900 }));
  check("start: a slow motor does not change the score", slow.s.complete && stat(slow.s, "timing").rating === 0 && stat(slow.s, "motor").rating === null);
}

// ---- the tempo slider and nudges

check("slider: 0 at the top is slowest, the centre is 0, the bottom fastest", near(sliderPct(0), -8, 0.01) && sliderPct(8192) === 0 && near(sliderPct(16383), 8, 0.001) && near(sliderPlace(3) * 16383, 8192 + (3 / 8) * 8191, 0.01));
{
  let ok = true;
  const seen = new Set();
  for (let from = -8; from <= 8; from += 0.5) for (let a = 0; a < 1; a += 0.09) for (let b = 0; b < 1; b += 0.3) {
    const turns = [a, b];
    const g = pickGoal(from, () => turns.shift());
    seen.add(Math.sign(g - from));
    if (!(Math.abs(g) <= 6.5 && Math.abs(g - from) >= 2.5 && Math.abs(g - from) <= 5)) ok = false;
  }
  check("the starting difference is 2.5 to 5%, either way, and always within reach", ok && seen.size === 2);
}
{
  /** Run the reader over a platter: speed(ms) in ticks a second, slider(ms) in percent. Returns the music it was moved by, in ms. */
  const run = (speed, slider = () => 0, to = 6000) => {
    const reader = createNudgeReader();
    let ticks = 0;
    let moved = 0;
    for (let ms = 0; ms <= to; ms += 16) {
      ticks += (speed(ms) * 16) / 1000;
      moved += reader.update(Math.round(ticks), ms, slider(ms)) * 1000;
    }
    return { moved, reader };
  };
  const between = (ms, a, b) => ms >= a && ms < b;
  check("nudge: a running platter left alone moves nothing", run(() => 1999).moved === 0);
  check("nudge: a still platter moves nothing", run(() => 0).moved === 0);
  const back = run((ms) => (between(ms, 2000, 2500) ? 1800 : 2000)).moved;
  check("nudge: held back 10% for half a second loses about 50 ms", near(back, -50, 8), Math.round(back));
  const on = run((ms) => (between(ms, 2000, 2200) ? 500 : 0)).moved;
  check("nudge: a stopped record pushed 10 degrees gains about 50 ms", near(on, 50, 8), Math.round(on));
  const slider = (ms) => (ms < 2000 ? 0 : Math.min(4, (ms - 2000) / 250));
  const follows = run((ms) => 2000 * (1 + slider(ms) / 100), slider);
  check("nudge: a motor that follows the slider is not taken for a nudge", follows.moved === 0 && follows.reader.followsSlider === true);
  const spunUp = run((ms) => 2000 * (1 - Math.exp(-ms / 150)), slider);
  check("nudge: the end of a spin-up is not taken for the motor following the slider", spunUp.reader.followsSlider === false);
  const steady = run((ms) => (between(ms, 5000, 5500) ? 1800 : 2000), slider);
  check("nudge: a motor that ignores the slider is found out, and nudges still count", steady.reader.followsSlider === false && near(steady.moved, -50, 8));
  const off = run((ms) => (ms < 2000 ? 2000 : 0), undefined, 8000);
  check("nudge: a motor stopped without the button is noticed within two seconds or so", off.reader.own() === 0);
  const started = run((ms) => (ms < 2000 ? 0 : 2000), undefined, 8000);
  check("nudge: a motor started without the button is noticed, and does not run on", near(started.reader.own(), 2000, 5) && started.moved < 500, Math.round(started.moved));
  const jitter = run((ms) => 2000 + 25 * Math.sin(ms / 7));
  check("nudge: small wobble is ignored", jitter.moved === 0);
}

// ---- matching the tempo

/** A take: slider(beat) in percent, nudge(beat) in beats per step, in uneven frames. */
function chase(goal, slider, { beats = 128, nudge = () => 0, frame = 0.03 } = {}) {
  const c = createChase({ goal, slider: slider(0) });
  const samples = [{ beat: 0, tempo: c.tempo(), apart: 0 }];
  let i = 0;
  for (let beat = 0; beat < beats; ) {
    const d = frame * (i++ % 5 === 0 ? 2 : 1);
    beat += d;
    c.step(d, slider(beat), nudge(beat, d));
    if (i % 8 === 0) samples.push({ beat, tempo: c.tempo(), apart: c.apart() });
  }
  return samples;
}
{
  const c = tempo.course;
  const end = c[c.length - 1];
  check("tempo: the example starts 3% fast and ends matched, beats together", near(c[0].tempo, 3.05, 0.01) && near(end.tempo, 0, 0.001) && near(end.apart, 0, 0.005));
  const r = scoreTempo(c, tempo, 124);
  const s = summarise(r, tempo);
  check("tempo: the example scores complete, all on target", s.complete && s.focus === tempo.nextStep && s.stats.every((x) => x.rating === 0), s.stats.map((x) => x.value).join("; "));
  check("tempo: the example's words cover each move", [6, 14, 20, 37, 45, 60].every((b) => tempo.example.says.some((x) => b >= x.from && b < x.to)));

  const still = scoreTempo(chase(3, () => 0), tempo, 124);
  const stillS = summarise(still, tempo);
  check("tempo: slider never touched: not matched, told to move it", !stillS.complete && !still.moved && stillS.focus === tempo.advice.nothing && still.settledSec === null && near(still.tempo, -2.91, 0.01));
  check("tempo: 3% slow for 128 beats drifts nearly four beats", near(still.worst, 3.73, 0.05), still.worst.toFixed(2));

  const good = (beat) => (beat < 20 ? 0 : Math.min(3, (beat - 20) / 4));
  const lagged = chase(3, good);
  const lag = nearestBeat(lagged[lagged.length - 1].apart);
  const pull = (beat, d) => (beat > 60 && beat <= 64 ? (-lag / 4) * d : 0);
  const matched = scoreTempo(chase(3, good, { nudge: pull }), tempo, 100);
  const ms = summarise(matched, tempo);
  check("tempo: slider home and nudged into line is complete", ms.complete && Math.abs(matched.apartMs) < 30 && near(matched.settledSec, 29 * 0.6, 1.5), `${Math.round(matched.apartMs)} ms, ${matched.settledSec?.toFixed(1)} s`);
  const apart = summarise(scoreTempo(lagged, tempo, 100), tempo);
  check("tempo: matched but never nudged into line is not complete, told which way", !apart.complete && [tempo.advice.ahead, tempo.advice.behind].includes(apart.focus) && apart.headline.includes("beats ended apart"), stat(apart, "apart").value);
  const over = summarise(scoreTempo(chase(3, (b) => (b < 10 ? 0 : 4.5)), tempo, 100), tempo);
  check("tempo: left too fast is told to slow down", !over.complete && over.focus === tempo.advice.fast && stat(over, "tempo").value.includes("fast"));
  const under = summarise(scoreTempo(chase(3, (b) => (b < 10 ? 0 : 1.5)), tempo, 100), tempo);
  check("tempo: left too slow is told to speed up", !under.complete && under.focus === tempo.advice.slow);
  const slow = scoreTempo(chase(3, (b) => (b < 115 ? 0 : 3)), tempo, 100);
  check("tempo: matched late is timed from when it stayed matched", near(slow.settledSec, 69, 1), slow.settledSec.toFixed(1));
  const passed = scoreTempo(chase(3, (b) => (b < 10 ? 0 : b < 20 ? 3 : b < 40 ? 6 : 3)), tempo, 100);
  check("tempo: passing through the match does not count as matching", near(passed.settledSec, 24, 1), passed.settledSec.toFixed(1));
  const now = (t, ms, bpm = 100) => matchNow({ tempo: t, apart: (ms * bpm) / 60000 }, tempo, bpm);
  check("live match: off tempo, says which way to slide, however the beats sit", now(3, 0).use === "deck.tempo" && /too fast.*tempo up, until/.test(now(3, 0).say) && /too slow.*tempo down, until/.test(now(-3, 200).say));
  check("live match: nearly there, says a touch", /up a touch/.test(now(0.5, 0).say) && /down a touch/.test(now(-0.5, 0).say) && now(0.5, 0).rating === 1 && now(3, 0).rating === 2);
  check("live match: tempo right, beats not, points at the platter and which way", now(0.1, 120).use === "deck.platter" && /ahead.*hold/.test(now(0.1, 120).say) && /behind.*push/.test(now(0, -120).say));
  check("live match: both right is matched, with nothing to reach for", now(0.2, 20).use === null && now(0.2, -20).rating === 0 && /^Matched/.test(now(0, 0).say));
  check("live match: says what the gap is doing, which is what the slider changes", now(3, 100).trend === "growing" && now(-3, -100).trend === "growing" && now(-3, 100).trend === "closing" && now(3, -100).trend === "closing" && now(0.1, 100).trend === "holding");
  {
    // The hunt seen on the deck: the slider pushed toward closing the gap, never left where the tempos match.
    const c = createChase({ goal: 3, slider: 0 });
    const samples = [{ beat: 0, tempo: c.tempo(), apart: 0 }];
    let slider = 0;
    for (let i = 1; i <= 128 * 8; i++) {
      slider = Math.max(-8, Math.min(8, slider - Math.sign(c.apart()) * 0.03));
      c.step(1 / 8, slider);
      samples.push({ beat: i / 8, tempo: c.tempo(), apart: c.apart() });
    }
    const hunted = scoreTempo(samples, tempo, 100);
    const h = summarise(hunted, tempo);
    check("tempo: chasing the gap with the slider goes past the match again and again, and is told why", hunted.passes >= 4 && !h.complete && h.focus === tempo.advice.hunting, `${hunted.passes} passes`);
    check("tempo: going a little too far and coming back is not hunting", scoreTempo(tempo.course, tempo, 124).passes <= 2);
  }
  check("live match: whole beats apart still line up, as they do to the ear", now(0, 600).rating === 0 && near(now(0, 1260).gapMs, 60, 0.001));
  {
    // The live picture and the score must not disagree: both use the same bands at the moment the take ends.
    const ends = [[0.1, 10], [0.5, 10], [0.1, 60], [2, 10], [0.1, 200], [-0.7, -70]];
    const agree = ends.every(([t, ms]) => {
      const samples = Array.from({ length: 60 }, (_, i) => ({ beat: i / 8, tempo: i < 5 ? 4 : t, apart: ms / 600 }));
      return summarise(scoreTempo(samples, tempo, 100), tempo).complete === (now(t, ms).rating <= 1);
    });
    check("live match: close enough on the picture is close enough in the score", agree);
  }
  {
    // Yours has to be told from the steady track by ear: a knock on every beat, and none of the low end the thump has.
    const rate = 48000;
    const low = (x) => { let y = 0; return Math.sqrt(x.reduce((sum, v) => sum + (y += (v - y) * (1 - Math.exp((-2 * Math.PI * 150) / rate))) ** 2, 0) / x.length); };
    for (const bpm of [100, 124]) {
      const steady = makeLoop(rate, bpm, "out");
      const mine = makeLoop(rate, bpm, "tick");
      const beat = Math.round((60 / bpm) * rate);
      const energy = (from, seconds) => mine.slice(Math.round(from), Math.round(from + seconds * rate)).reduce((sum, v) => sum + v * v, 0);
      const onBeats = Array.from({ length: 8 }, (_, b) => energy(b * beat, 0.05) > 20 * energy((b + 0.75) * beat, 0.05));
      check(`your track at ${bpm}: a knock on every beat, under a twentieth of the thump's low end, not clipping`, mine.length === steady.length && onBeats.every(Boolean) && low(mine) < low(steady) / 20 && mine.every((v) => Math.abs(v) < 1), `${(low(mine) / low(steady)).toFixed(3)} of the low end`);
    }
  }
  check("tempo: an empty take does not break", summarise(scoreTempo([], tempo, 100), tempo).complete === false);

  // The model against its own sum, whatever the frames: what is played is what the sliders and nudges asked for.
  const nudged = (beat, d) => (beat > 10 && beat <= 12 ? -0.05 * d : 0);
  const fine = chase(2, () => 0, { beats: 32, nudge: nudged, frame: 0.01 }).pop();
  const coarse = chase(2, () => 0, { beats: 32, nudge: nudged, frame: 0.7 }).pop();
  check("tempo: slow or uneven frames do not change where the track ends up", near(fine.apart - (1 / 1.02 - 1) * fine.beat, -0.1, 0.02) && near(coarse.apart - (1 / 1.02 - 1) * coarse.beat, -0.1, 0.08), `${fine.apart.toFixed(3)} at ${fine.beat.toFixed(1)}, ${coarse.apart.toFixed(3)} at ${coarse.beat.toFixed(1)}`);
  const c2 = createChase({ goal: 0, slider: 0 });
  c2.step(0.1, 0, -0.5);
  const held = c2.step(0.05, 0, -0.5);
  check("tempo: a record held still stops the track, never plays it backwards", held.rate === 0);
}

// ---- the loop on the page's own track

{
  const t = createLoopTrack();
  t.toggle(16, 16.05, 4); // heard on the beat, acted on a little later
  check("loop: starts where the press was heard", t.loop().start === 16 && near(t.at(20.5), 16.5, 1e-9) && near(t.at(27), 19, 1e-9));
  t.halve(24.05);
  check("loop: halved, two beats", t.loop().length === 2 && near(t.at(26.5), 16.5, 1e-9));
  t.halve(28.05);
  t.toggle(32, 32.05, 4);
  check("loop: let go, the track carries on in time from where it was", t.loop() === null && near(t.at(32.05), 16.05, 1e-9) && near(t.at(40), 24, 1e-9));
  const off = createLoopTrack();
  off.halve(4);
  check("loop: halving with no loop on does nothing", off.at(9) === 9);
}

console.log(failures ? `\n${failures} failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
