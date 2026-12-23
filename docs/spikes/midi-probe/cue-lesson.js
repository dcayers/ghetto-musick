/* global window, document, navigator, performance, fetch, localStorage, location, confirm, AudioContext, requestAnimationFrame, devicePixelRatio */
import { createDeckState, messageOf } from "./deck-state.js";
import { mountMirror } from "./deck-mirror.js";
import { PARTS } from "./layout.js";
import { makeLoop } from "./loops.js";
import {
  RATINGS,
  createChase,
  createLoopTrack,
  createNudgeReader,
  deckControl,
  matchNow,
  nearestBeat,
  pickGoal,
  platterAfter,
  roleOf,
  scorePresses,
  scoreTempo,
  sliderPct,
  sliderPlace,
  summarise,
} from "./cue-engine.js";
import { CUE_LESSONS, cueLessonById } from "./cue-lessons.js";

/**
 * The cueing and timing lessons: starting on the one, hot cues, loops and
 * matching a tempo by ear.
 *
 * "Watch the example" plays the lesson on the picture of the deck. "Your
 * turn" counts you in and records which buttons you press and when, or, in the
 * tempo lesson, what your slider and platter do to a track in this page. Each
 * take is scored against the example and kept in this browser.
 *
 * The lessons are data, in cue-lessons.js; the scoring is cue-engine.js.
 *
 * Read-only towards the hardware: it listens to MIDI and never sends any.
 */

let lesson = cueLessonById(location.hash.slice(1)) ?? CUE_LESSONS[0];
const COUNT_IN = 4;
const LOOP_BEATS = 4; // what Loop On/Off gives in this page
const SVG_NS = "http://www.w3.org/2000/svg";
const TAKES_KEY = "cue-lesson-takes-v1";
const MAX_TAKES = 40; // per lesson
const FLIP_KEY = "rane-one-live-flip-v1"; // the live check's record of parts drawn the other way round
const DEGREES_PER_SECOND = 200; // a record at 33 1/3
// The picture, cropped to one deck; to the buttons under the platter when a lesson uses only those.
const VIEWS = { 1: [92, 514], 2: [847, 519] };
const viewOf = (deck) => {
  const [x, width] = VIEWS[deck];
  return lesson.view === "buttons" ? `${x} 470 ${width} 222` : `${x} 92 ${width} 600`;
};

const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
const read = (key) => {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
};

const state = {
  mode: "idle", // idle | demo | take
  bpm: 100,
  deck: 1,
  beatSec: 0.6,
  startCtx: 0,
  nextClick: 0,
  nextHit: 0, // the example's next press to play
  events: [], // { beat, control, on } during a take
  stamps: new Map(), // the beat of a press -> when it arrived, to look the platter up by
  platterLog: [], // { ms, ticks } while a take runs
  unknownNotes: 0, // notes on the pads' channel that the map does not know
  goal: 0, // the tempo lesson: where the slider matches, in percent
  drift: [], // the tempo lesson: { beat, tempo, apart }
  aids: null, // the tempo lesson: what helped during the take, { see, guide, sameKick }
  live: null, // the score so far, for the graph
  result: null,
  shownId: null,
  compare: null, // the take before at this tempo, drawn faintly
  message: "", // something to say while idle
  waiting: null, // "Your turn" was pressed before the slider's place was known: { value, since }
  midi: "Connecting to MIDI…",
  mapNote: "",
};

let deckState = null;
let mirror = null;
const padMode = { 1: null, 2: null }; // the last pad-mode button pressed on each deck, in this visit
const flipped = new Set(read(FLIP_KEY) ?? []);
let takes = read(TAKES_KEY) ?? [];
const takesOf = (id) => takes.filter((t) => t.lesson === id);
const saveTakes = () => {
  try {
    localStorage.setItem(TAKES_KEY, JSON.stringify(takes));
  } catch {
    // Not saved; the takes stay in memory for this visit.
  }
};

const control = (role) => deckState?.byId.get(deckControl(role, state.deck)) ?? null;
const lengthOf = () => (state.mode === "demo" ? lesson.exampleBeats ?? lesson.beats : lesson.beats);

// ---------------------------------------------------------------- the clock

let ctx = null;

/** When a performance.now() time is heard, on the audio clock: a press and the music on one timeline. */
function heardTime(perfMs) {
  const ts = ctx.getOutputTimestamp?.();
  if (ts && ts.performanceTime > 0) return ts.contextTime + (perfMs - ts.performanceTime) / 1000;
  return ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0) + (perfMs - performance.now()) / 1000;
}
const beatHeardAt = (perfMs) => (heardTime(perfMs) - state.startCtx) / state.beatSec;
const ctxBeat = (t = ctx.currentTime) => (t - state.startCtx) / state.beatSec;

// ---------------------------------------------------------------- the platter

let nudges = createNudgeReader();
let platterStamp = 0; // when the last platter message arrived
let recent = []; // the last moments of the platter, to tell whether it is turning

let nudged = 0; // seconds of music the hand has moved the track by, waiting to be played

/**
 * Take a reading of the platter. Called for its messages, up to a hundred a
 * second, and on each frame once they have stopped, which is what a platter
 * at rest looks like.
 */
function readPlatter(ms) {
  const last = recent[recent.length - 1];
  if (last && ms < last.ms + 10) return;
  const p = { ms, ticks: control("deck.platter").pos };
  recent.push(p);
  while (recent.length > 2 && ms - recent[1].ms > 200) recent.shift();
  const slider = control("deck.tempo").now;
  nudged += nudges.update(p.ticks, ms, slider === null ? null : sliderPct(slider));
  if (state.mode === "take") state.platterLog.push(p);
}
function isTurning() {
  if (recent.length < 2) return false;
  const a = recent[0];
  const b = recent[recent.length - 1];
  return b.ms - a.ms > 100 && Math.abs(b.ticks - a.ticks) / (b.ms - a.ms) > 0.5; // a quarter of playing speed
}
function forgetPlatter() {
  nudges = createNudgeReader();
  recent = [];
  nudged = 0;
}

// ---------------------------------------------------------------- audio

let sound = null; // { master, music, mine, rig }

async function ensureAudio() {
  if (!ctx) ctx = new AudioContext({ latencyHint: "interactive" });
  await ctx.resume();
}

/** One of the practice loops, repeated to last `bars` bars. */
function loopBuffer(which, bars = 2) {
  const two = makeLoop(ctx.sampleRate, state.bpm, which);
  const buffer = ctx.createBuffer(1, two.length * (bars / 2), ctx.sampleRate);
  for (let i = 0; i < bars / 2; i++) buffer.copyToChannel(two, 0, i * two.length);
  return buffer;
}
function playBuffer(buffer, out, { at, offset = 0, loop = true, loopStart = 0, loopEnd = 0, level = 0.4 }) {
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.loop = loop;
  source.loopStart = loopStart;
  source.loopEnd = loopEnd;
  const gain = ctx.createGain();
  // A few milliseconds up and down, so starting mid-sound does not click.
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(level, at + 0.004);
  source.connect(gain).connect(out);
  source.start(at, offset);
  return {
    source,
    stop(t) {
      gain.gain.setValueAtTime(level, t);
      gain.gain.linearRampToValueAtTime(0, t + 0.004);
      source.stop(t + 0.006);
    },
  };
}
const backing = (which) => playBuffer(loopBuffer(which), sound.music, { at: state.startCtx - COUNT_IN * state.beatSec });

/**
 * What each lesson sounds like. press(role, t, heard) acts on a press: `t` is
 * when the sound can start, on the audio clock, and `heard` the beat the press
 * belongs to. Where a track starts or loops it is placed as if it had acted at
 * `heard`, so what you hear afterwards is as early or late as you were.
 */
const RIGS = {
  start() {
    backing("out");
    const buffer = loopBuffer("in");
    let own = null;
    return {
      press(role, t, heard) {
        if (own) {
          own.stop(t);
          own = null;
        } else own = playBuffer(buffer, sound.mine, { at: t, offset: Math.max(0, ctxBeat(t) - heard) * state.beatSec });
      },
      playing: () => Boolean(own),
    };
  },
  "hot-cues"() {
    backing("out");
    const notes = [293.66, 369.99, 440, 587.33, 659.25, 739.99, 880, 987.77]; // a D chord and up
    return {
      press(role, t) {
        const hz = notes[Number(role.slice(-1)) - 1];
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0, t);
        gain.gain.linearRampToValueAtTime(0.3, t + 0.003);
        gain.gain.exponentialRampToValueAtTime(0.0005, t + 0.35);
        gain.connect(sound.mine);
        for (const [type, ratio] of [["triangle", 1], ["sine", 2]]) {
          const osc = ctx.createOscillator();
          osc.type = type;
          osc.frequency.value = hz * ratio;
          osc.connect(gain);
          osc.start(t);
          osc.stop(t + 0.36);
        }
      },
    };
  },
  loops() {
    const buffer = loopBuffer("in", 16);
    const track = createLoopTrack();
    let voice = playBuffer(buffer, sound.music, { at: state.startCtx - COUNT_IN * state.beatSec, loop: false });
    const place = (beat) => (beat + COUNT_IN) * state.beatSec;
    return {
      press(role, t, heard) {
        const now = ctxBeat(t);
        if (role === "deck.loop") track.toggle(heard, now, LOOP_BEATS);
        else if (track.loop()) track.halve(now);
        else return;
        const loop = track.loop();
        voice.stop(t);
        voice = playBuffer(buffer, sound.music, { at: t, offset: place(track.at(now)), loop: Boolean(loop), loopStart: loop ? place(loop.start) : 0, loopEnd: loop ? place(loop.start + loop.length) : 0 });
      },
      track,
    };
  },
  tempo() {
    backing("out");
    const demo = state.mode === "demo";
    const sliderNow = (beat) => (demo ? lesson.sliderAt(beat) : sliderPct(control("deck.tempo").now));
    const goal = demo ? lesson.example.goal : state.goal;
    const chase = createChase({ goal, slider: sliderNow(0) });
    const own = playBuffer(loopBuffer($("sameKick").checked ? "in" : "tick"), sound.music, { at: state.startCtx });
    own.source.playbackRate.value = 1 + chase.tempo() / 100;
    let last = 0;
    state.drift = [{ beat: 0, tempo: chase.tempo(), apart: 0 }];
    return {
      press() {},
      step(nudgedSec) {
        const t = ctx.currentTime;
        const beat = ctxBeat(t);
        if (beat <= last) return;
        const nudge = demo ? lesson.nudgedBy(beat) - lesson.nudgedBy(last) : nudgedSec / state.beatSec;
        const { rate, base } = chase.step(beat - last, sliderNow(beat), nudge);
        last = beat;
        // Catch up for a moment, then hold, so a late frame cannot make it run on.
        const p = own.source.playbackRate;
        p.cancelScheduledValues(t);
        p.setValueAtTime(rate, t);
        p.setValueAtTime(base, t + chase.catchBeats * state.beatSec);
        if (beat - state.drift[state.drift.length - 1].beat >= 0.12) state.drift.push({ beat, tempo: chase.tempo(), apart: chase.apart() });
      },
      chase,
    };
  },
};

function startSound() {
  stopSound();
  const master = ctx.createGain();
  master.connect(ctx.destination);
  const music = ctx.createGain();
  const mine = ctx.createGain();
  music.gain.value = $("music").checked ? 1 : 0;
  mine.gain.value = $("mine").checked ? 1 : 0;
  music.connect(master);
  mine.connect(master);
  sound = { master, music, mine, rig: null };
  sound.rig = RIGS[lesson.id]();
}
function stopSound() {
  if (!sound) return;
  sound.master.disconnect(); // everything playing goes quiet with it
  sound = null;
}
function followSoundOptions() {
  if (!sound) return;
  sound.music.gain.setTargetAtTime($("music").checked ? 1 : 0, ctx.currentTime, 0.02);
  sound.mine.gain.setTargetAtTime($("mine").checked ? 1 : 0, ctx.currentTime, 0.02);
}

function click(beatIndex) {
  const t = state.startCtx + beatIndex * state.beatSec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = ((beatIndex % 4) + 4) % 4 === 0 ? 1600 : 1100;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.25, t + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
  osc.connect(gain).connect(sound.master);
  osc.start(t);
  osc.stop(t + 0.06);
}

// ---------------------------------------------------------------- running a lesson

const SLIDER_REST = 600; // ms the slider has to be still before a waiting turn starts

async function start(mode) {
  state.waiting = null;
  try {
    await ensureAudio(); // even if the turn has to wait: only a click may turn the sound on
  } catch (err) {
    $("now").textContent = `Could not start audio: ${err}`;
    return;
  }
  if (mode === "take" && lesson.kind === "tempo" && control("deck.tempo").now === null) {
    // Its place is unknown until it moves, and this lesson plays a track with it.
    state.waiting = { value: null, since: 0 };
    renderControls();
    return;
  }
  state.mode = mode;
  state.message = "";
  state.beatSec = 60 / state.bpm;
  state.startCtx = ctx.currentTime + 0.2 + COUNT_IN * state.beatSec;
  state.nextClick = -COUNT_IN;
  state.nextHit = 0;
  state.events = [];
  state.stamps = new Map();
  state.platterLog = [];
  state.unknownNotes = 0;
  state.drift = [];
  state.aids = { see: false, guide: false, sameKick: $("sameKick").checked };
  state.live = null;
  if (mode === "take") {
    state.result = null;
    state.shownId = null;
    state.compare = previousAt(state.bpm);
    if (lesson.kind === "tempo") state.goal = pickGoal(sliderPct(control("deck.tempo").now));
    renderSummary();
    renderTakes();
  }
  startSound();
  applyTargets(null);
  renderControls();
  // The counter and the picture are what to watch from here on.
  document.querySelector(".controls").scrollIntoView({ block: "start" });
}

/** Start the turn that was asked for once the slider has moved and come to rest. */
function checkWaiting() {
  if (!state.waiting) return;
  const { now } = control("deck.tempo");
  if (now === null) return;
  const t = performance.now();
  if (now !== state.waiting.value) state.waiting = { value: now, since: t };
  else if (t - state.waiting.since > SLIDER_REST) start("take");
}

function stop() {
  state.waiting = null;
  state.mode = "idle";
  stopSound();
  applyTargets(null);
  renderControls();
}

const round3 = (x) => Math.round(x * 1000) / 1000;

function finishTake() {
  const take = { id: Date.now(), at: new Date().toISOString(), lesson: lesson.id, bpm: state.bpm, deck: state.deck };
  if (lesson.kind === "tempo") {
    take.result = scoreTempo(state.drift, lesson, state.bpm);
    take.goal = round3(state.goal);
    take.aids = state.aids;
    take.drift = state.drift.map((s) => [round3(s.beat), round3(s.tempo), round3(s.apart)]);
  } else {
    take.result = scorePresses(state.events, lesson, state.bpm, (press) => (lesson.id === "start" ? platterAfter(state.platterLog, state.stamps.get(press.beat)) : null));
    take.presses = state.events.map((e) => ({ ...e, beat: round3(e.beat) }));
    take.heard = { unknownNotes: state.unknownNotes };
  }
  state.result = take.result;
  takes.push(take);
  const mine = takesOf(lesson.id);
  if (mine.length > MAX_TAKES) {
    const drop = new Set(mine.slice(0, mine.length - MAX_TAKES));
    takes = takes.filter((t) => !drop.has(t));
  }
  saveTakes();
  state.shownId = take.id;
  stop();
  renderSummary();
  renderTakes();
}

/** A button went down or up: keep it if a take is running and the lesson listens for it, and let the page's sound act on it. */
function record(role, on, stamp) {
  if (state.mode !== "take" || !ctx || !lesson.listen.includes(role)) return;
  const beat = beatHeardAt(stamp);
  state.events.push({ beat, control: role, on });
  if (!on) return;
  state.stamps.set(beat, stamp);
  state.live = scorePresses(state.events, lesson, state.bpm);
  sound.rig.press(role, ctx.currentTime + 0.003, beat);
}

/** Bar and beat, counting from 1, and what comes next. */
function whereIn(beat) {
  const beats = lengthOf();
  if (beat < 0) return { text: `Count-in ${Math.max(1, Math.floor(beat) + COUNT_IN + 1)}`, doing: "" };
  if (beat >= beats) return { text: "Done", doing: "" };
  const at = `Bar ${Math.floor(beat / 4) + 1} of ${beats / 4} · beat ${Math.floor(beat % 4) + 1}`;
  if (lesson.kind === "tempo") return { text: at, doing: state.mode === "demo" ? lesson.example.says.find((s) => beat >= s.from && beat < s.to)?.text ?? "" : "listen, move the slider, then nudge" };
  const next = state.mode === "demo" || $("guide").checked ? lesson.nextAt(beat) : null;
  if (!next) return { text: at, doing: "" };
  const left = Math.ceil(next.beat - beat);
  return { text: at, doing: left <= 0 ? `${next.name}: now` : `${next.name} in ${left}` };
}

/** One screen refresh: clicks, the example's presses, the page's tracks, the end of a take, and the drawing. */
function step() {
  // The platter is read all the time, so its own speed is known before a take begins.
  if (deckState && performance.now() - platterStamp > 30) readPlatter(performance.now());
  checkWaiting();
  let beat = null;
  if (state.mode !== "idle") {
    beat = beatHeardAt(performance.now());
    const beats = lengthOf();
    const soon = ctx.currentTime + 0.15;
    while (state.startCtx + state.nextClick * state.beatSec < soon) {
      const inCountIn = state.nextClick < 0;
      if (state.nextClick < beats && ((inCountIn && $("metronome").checked) || (!inCountIn && $("clickThrough").checked))) click(state.nextClick);
      state.nextClick++;
    }
    if (state.mode === "demo" && lesson.kind === "presses") {
      while (state.nextHit < lesson.hits.length && state.startCtx + lesson.hits[state.nextHit].beat * state.beatSec < soon) {
        const hit = lesson.hits[state.nextHit++];
        sound.rig.press(hit.control, Math.max(ctx.currentTime, state.startCtx + hit.beat * state.beatSec), hit.beat);
      }
    }
    sound.rig.step?.(nudged);
    followSoundOptions();
    if (state.mode === "demo" && beat > beats + 0.5) stop();
    else if (state.mode === "take" && beat > beats + 0.35) finishTake();
    if (state.mode === "idle") beat = null;
  }
  nudged = 0; // used, or made while nothing was playing
  applyTargets(beat);
  // The motor would keep the platter lit all the time, so it only shows its marker turning.
  mirror?.draw((c) => c.cat !== "platter" && (c.held || performance.now() - c.lastAt < 350));
  drawExample(beat);
  renderClock(beat);
  drawMatch(beat);
  drawPlot(beat);
  renderStepStatus();
  $("matched").disabled = state.mode !== "take" || beat < 8;
}
function frame() {
  step();
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- the picture

const partOf = (role) => deckControl(role, state.deck);
const partEls = new Map();
let exampleMark = null;

function buildDeck() {
  if (!deckState) return;
  mirror = mountMirror($("deck"), deckState, { flipped });
  const svg = $("deck").querySelector("svg");
  svg.setAttribute("viewBox", viewOf(state.deck));
  const used = lesson.kind === "tempo" ? ["deck.tempo", "deck.platter"] : lesson.controls;
  const lit = new Set([...used, ...lesson.steps.flatMap((s) => (s.checks ?? []).map((c) => c.control))].map(partOf));
  partEls.clear();
  for (const g of svg.querySelectorAll(".part")) {
    g.classList.toggle("focus", lit.has(g.dataset.part));
    partEls.set(g.dataset.part, g);
  }
  // The example's record: a yellow mark that turns while the example's deck plays.
  const p = PARTS[partOf("deck.platter")];
  exampleMark = document.createElementNS(SVG_NS, "line");
  for (const [k, v] of Object.entries({ class: "exampleMark", x1: p.x, y1: p.y - p.r + 66, x2: p.x, y2: p.y - p.r + 110 })) exampleMark.setAttribute(k, v);
  partEls.get(partOf("deck.platter")).append(exampleMark);
  shownTargets = "";
  shownFlash = "";
  applyTargets(null);
}

/** How long the example's record has been turning at a beat, in beats, or null when it is stopped or the lesson has none. */
function exampleTurned(beat) {
  if (lesson.kind === "tempo") return beat + lesson.nudgedBy(beat);
  if (lesson.id !== "start") return null;
  let since = null;
  for (const h of lesson.hits) if (h.beat <= beat) since = h.free ? null : h.beat;
  return since === null ? null : beat - since;
}

let shownFlash = "";
/** The example's hands: a part lights yellow as the example presses it. */
function drawExample(beat) {
  if (!mirror) return;
  const demo = state.mode === "demo" && beat !== null;
  const pressed = demo && lesson.kind === "presses" ? lesson.hits.filter((h) => beat >= h.beat && beat < h.beat + 0.3).map((h) => partOf(h.control)) : [];
  const key = pressed.join();
  if (key !== shownFlash) {
    shownFlash = key;
    for (const [part, g] of partEls) g.classList.toggle("example", pressed.includes(part));
  }
  const turned = demo && beat >= 0 ? exampleTurned(beat) : null;
  exampleMark.style.visibility = turned === null ? "hidden" : "visible";
  const p = PARTS[partOf("deck.platter")];
  if (turned !== null) exampleMark.setAttribute("transform", `rotate(${(turned * state.beatSec * DEGREES_PER_SECOND) % 360} ${p.x} ${p.y})`);
}

/** How a step's check stands: [text, class], or null when there is nothing to say yet. */
function judge(c) {
  if (!deckState) return null;
  if (c.is === "still") {
    if (isTurning()) return [c.hint, "wanted"];
    return deckState.changes ? ["✓ Stopped.", "met"] : null;
  }
  if (c.is === "padMode") {
    const mode = padMode[state.deck];
    if (mode === c.control) return ["✓ Ready.", "met"];
    return [c.hint, mode === null ? "unknown" : "wanted"];
  }
  const now = control(c.control).now;
  if (now === null) return ["Move it a little so the page can see where it is.", "unknown"];
  return Math.abs(now / control(c.control).top - c.at) <= c.within ? ["✓ Ready.", "met"] : [c.hint, "wanted"];
}

let shownTargets = "";
/**
 * Idle: what the steps still need. In the example and (unless turned off) in a
 * take: the next press, from a bar before it, or the example's slider. In the
 * tempo lesson's take that would be the answer, so there it is off unless asked for.
 */
function applyTargets(beat) {
  if (!mirror) return;
  let targets = [];
  if (state.mode === "idle") {
    for (const c of lesson.steps.flatMap((s) => s.checks ?? [])) {
      if (typeof c.at === "number") targets.push({ part: partOf(c.control), at: c.at, within: c.within });
      else if (["wanted", "unknown"].includes(judge(c)?.[1])) targets.push({ part: partOf(c.show ?? c.control) });
    }
  } else if (beat !== null && (state.mode === "demo" || $("guide").checked)) {
    if (lesson.kind === "tempo") {
      const demo = state.mode === "demo";
      targets.push({ part: partOf("deck.tempo"), at: sliderPlace(demo ? lesson.sliderAt(beat) : state.goal), within: 0.025 });
      if (demo && lesson.example.nudges.some((n) => beat >= n.from - 0.5 && beat < n.to)) targets.push({ part: partOf("deck.platter") });
    } else {
      const next = lesson.nextAt(beat);
      // `beat` only makes the key new for each hit, so the same button twice running asks for a new press.
      if (next && next.beat - beat <= 4) targets.push({ part: partOf(next.control), beat: next.beat });
    }
  }
  const key = JSON.stringify(targets);
  if (key === shownTargets) return;
  shownTargets = key;
  mirror.setTargets(targets, performance.now());
}

let stepStatusKey = null;
function renderStepStatus() {
  const items = $("lessonSteps").children;
  const found = lesson.steps.map((s) => (state.mode === "idle" && s.checks ? judge(s.checks[0]) : null) ?? ["", ""]);
  const key = JSON.stringify(found);
  if (key === stepStatusKey) return;
  stepStatusKey = key;
  found.forEach(([text, cls], i) => {
    const span = items[i].querySelector(".stepStatus");
    span.textContent = text;
    span.className = `stepStatus ${cls}`;
  });
}

let clockKey = "";
function renderClock(beat) {
  const at = beat === null ? { text: "", doing: "" } : whereIn(beat);
  const key = at.text + at.doing;
  if (key !== clockKey) {
    clockKey = key;
    const box = $("clock");
    box.textContent = at.text;
    if (at.doing) box.appendChild(el("span", at.doing, "doing"));
  }
  const items = $("lessonSteps").children;
  const current = beat === null || beat < 0 || beat >= lengthOf() ? -1 : lesson.stepAt(beat);
  for (let i = 0; i < items.length; i++) items[i].classList.toggle("current", i === current);
}

// ---------------------------------------------------------------- the graph

const EXAMPLE = "#ffd24d";
const MINE = "#5fd0ff";
const BEFORE = "#8f98aa";
const PRESS_ROW = 46;
const TIMING_ROW = 130;
const TEMPO_ROW = 135;
const plotHeight = () => (lesson.kind === "tempo" ? TEMPO_ROW * 2 : lesson.plot.length * PRESS_ROW + TIMING_ROW) + 28;

function drawPlot(beat) {
  const canvas = $("plot");
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * devicePixelRatio) || canvas.height !== Math.round(h * devicePixelRatio)) {
    canvas.width = Math.round(w * devicePixelRatio);
    canvas.height = Math.round(h * devicePixelRatio);
  }
  const g = canvas.getContext("2d");
  g.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  g.clearRect(0, 0, w, h);
  g.font = "11px -apple-system, Helvetica, Arial, sans-serif";
  const shown = takes.find((t) => t.id === state.shownId) ?? null;
  const beats = lesson.kind === "tempo" && state.mode !== "take" && !shown ? lesson.exampleBeats : lesson.beats;
  const left = 14;
  const right = w - 10;
  const top = 6;
  const bottom = h - 22;
  const x = (b) => left + (b / beats) * (right - left);

  // Bars: a line at every bar, stronger every four (a phrase), numbered below.
  g.textAlign = "center";
  g.lineWidth = 1;
  const everyBar = beats <= 64;
  for (let bar = 0; bar <= beats / 4; bar++) {
    g.strokeStyle = bar % 4 === 0 ? "#3a3f4c" : "#20232b";
    g.beginPath();
    g.moveTo(x(bar * 4), top);
    g.lineTo(x(bar * 4), bottom);
    g.stroke();
    if (bar < beats / 4 && (everyBar || bar % 4 === 0)) {
      g.fillStyle = bar % 4 === 0 ? "#aab" : "#667";
      g.fillText(String(bar + 1), x(bar * 4 + 2), h - 6);
    }
  }
  const row = (y0, height, title) => {
    g.fillStyle = "#9aa";
    g.textAlign = "left";
    g.fillText(title, left + 4, y0 + 12);
    g.strokeStyle = "#2c2f38";
    g.beginPath();
    g.moveTo(left, y0 + height);
    g.lineTo(right, y0 + height);
    g.stroke();
  };
  const before = state.mode === "take" ? state.compare : shown ? previousOf(shown) : null;
  if (lesson.kind === "tempo") plotTempo(g, { x, row, top, left, right, shown, before });
  else plotPresses(g, { x, row, top, left, right, shown, before });

  if (beat !== null && beat >= 0 && beat <= beats) {
    g.strokeStyle = "#fff";
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(x(beat), top);
    g.lineTo(x(beat), bottom);
    g.stroke();
  }
}

const STEADY = "#cfd6e6";
const LINED_UP = "#5fbf6a";
const BEATS_SHOWN = 1.5; // either side of now

const GAUGE = 120; // the width of the tempo's part
const GAUGE_MOST = 6; // percent, at either end of it

/** How fast yours runs against the steady one. Up is slower, as on the slider, so the marker goes the way your hand does. */
function drawTempoMarker(g, { top, bottom, tempo, rating }) {
  const mid = (top + bottom) / 2;
  const y = (pct) => mid + (Math.max(-GAUGE_MOST, Math.min(GAUGE_MOST, pct)) / GAUGE_MOST) * ((bottom - top) / 2);
  const x0 = 4;
  const x1 = 64;
  const [good, close] = lesson.bands.tempo;
  g.font = "12px -apple-system, Helvetica, Arial, sans-serif";
  g.textAlign = "left";
  g.fillStyle = "#9aa";
  g.fillText("1. Tempo: slider", x0, 13);
  g.fillText("slower", x1 + 8, top + 8);
  g.fillText("faster", x1 + 8, bottom);
  g.fillStyle = "#1c1f27";
  g.fillRect(x0, top, x1 - x0, bottom - top);
  g.fillStyle = "rgba(255, 210, 77, 0.22)";
  g.fillRect(x0, y(-close), x1 - x0, y(close) - y(-close));
  g.fillStyle = LINED_UP;
  g.fillRect(x0, y(-good), x1 - x0, y(good) - y(-good));
  g.fillText("match", x1 + 8, mid + 4);
  if (tempo === null) return;
  g.fillStyle = rating === 0 ? "#fff" : MINE;
  g.fillRect(x0 - 4, y(tempo) - 2.5, x1 - x0 + 8, 5);
}

/**
 * The tempo lesson, live, one part for each control. Left, the slider's: a
 * marker for how fast yours runs, which moves with your hand, the same way.
 * Right, the platter's: both tracks' beats running toward a line where they
 * sound, the steady one's above and yours below; matched, each pair makes one
 * unbroken line. The beats alone are not enough: the slider only changes how
 * fast they slide apart, a few pixels a second, so it seems to do nothing.
 * Under it, how far off you are and what to reach for.
 */
function drawMatch(beat) {
  const tempo = lesson.kind === "tempo";
  const see = tempo && $("see").checked;
  $("matchBox").hidden = !see;
  const taking = state.mode === "take" && beat !== null;
  if (tempo && taking && beat >= 0) {
    if (see) state.aids.see = true;
    if ($("guide").checked) state.aids.guide = true;
  }
  const chase = beat !== null && beat >= 0 ? sound?.rig.chase : null;
  const at = chase ? { tempo: chase.tempo(), apart: chase.apart() } : null;
  const now = at && matchNow(at, lesson, state.bpm);
  for (const role of ["deck.tempo", "deck.platter"]) partEls.get(partOf(role))?.classList.toggle("use", Boolean(see && taking && now?.use === role));
  if (!see) return;

  const canvas = $("match");
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * devicePixelRatio) || canvas.height !== Math.round(h * devicePixelRatio)) {
    canvas.width = Math.round(w * devicePixelRatio);
    canvas.height = Math.round(h * devicePixelRatio);
  }
  const g = canvas.getContext("2d");
  g.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  g.clearRect(0, 0, w, h);
  const top = 38;
  const bottom = h - 20;
  const mid = (top + bottom) / 2;
  drawTempoMarker(g, { top, bottom, tempo: at?.tempo ?? null, rating: now?.tempoRating });
  const from = GAUGE + 16; // where the beats' part starts
  const half = (w - from) / 2;
  const centre = from + half;
  const x = (away) => centre + (away / BEATS_SHOWN) * half;
  const lined = now && Math.abs(now.gapMs) <= lesson.bands.apart[0];
  const marks = (place, y0, y1, colour) => {
    g.fillStyle = colour;
    for (let k = Math.ceil(place - BEATS_SHOWN); k <= place + BEATS_SHOWN; k++) if (x(k - place) - 3 >= from) g.fillRect(x(k - place) - 3, y0, 6, y1 - y0);
  };
  // Fainter until the tempo is right: the slider comes first.
  g.globalAlpha = beat === null ? 0.35 : now?.tempoRating ? 0.55 : 1;
  marks(beat ?? 0.5, top, mid, lined ? LINED_UP : STEADY);
  if (at || beat === null) marks((beat ?? 0.5) + (at?.apart ?? 0), mid, bottom, lined ? LINED_UP : MINE);
  g.globalAlpha = 1;
  g.fillStyle = "#fff";
  g.fillRect(centre - 0.5, top - 4, 1, bottom - top + 8);
  g.font = "12px -apple-system, Helvetica, Arial, sans-serif";
  g.textAlign = "left";
  g.fillStyle = STEADY;
  g.fillText("Steady: the thump", from, 30);
  g.fillStyle = MINE;
  g.fillText(`Yours: ${$("sameKick").checked ? "the plucked line" : "the wooden tick"}`, from, h - 6);
  g.fillStyle = "#9aa";
  g.fillText("2. Beats: use the platter", from, 13);
  g.textAlign = "right";
  g.fillText("heard at the white line", w - 4, 30);

  const say =
    beat === null
      ? "First bring the marker to the green with the slider. Then line the beats up with the platter."
      : !now
        ? "Yours joins after the count-in."
        : state.mode === "demo"
          ? now.rating === 0
            ? "Matched."
            : ""
          : now.say;
  const gap = now && Math.round(Math.abs(now.gapMs) / 10) * 10;
  const numbers = !now
    ? "If your mark reaches the white line first, yours is ahead."
    : [
        Math.abs(at.tempo) < 0.05 ? "Tempo: the same" : `Tempo: yours ${Math.abs(at.tempo).toFixed(1)}% ${at.tempo > 0 ? "fast" : "slow"}`,
        gap === 0 ? "Beats: together" : `Beats: yours ${gap} ms ${now.gapMs > 0 ? "ahead" : "behind"}, gap ${now.trend}`,
        now.rating === 1 ? "close enough to finish" : "",
      ]
        .filter(Boolean)
        .join(" · ");
  const cls = now?.rating === 0 ? "r0" : "";
  if ($("matchSay").textContent !== say) $("matchSay").textContent = say;
  if ($("matchSay").className !== cls) $("matchSay").className = cls;
  if ($("matchNumbers").textContent !== numbers) $("matchNumbers").textContent = numbers;
}

/** A row per button with the example's presses and yours, then how far each of yours was from its beat. */
function plotPresses(g, { x, row, top, left, right, shown, before }) {
  const events = state.mode === "take" ? state.events : shown?.presses ?? [];
  lesson.plot.forEach((r, i) => {
    const y0 = top + i * PRESS_ROW;
    row(y0, PRESS_ROW, r.title);
    for (const h of lesson.hits) {
      if (!r.controls.includes(h.control)) continue;
      g.globalAlpha = h.free ? 0.4 : 1;
      g.fillStyle = EXAMPLE;
      g.fillRect(x(h.beat) - 1.25, y0 + 17, 2.5, 13);
      g.globalAlpha = 1;
    }
    // Yours below: as wide as it was held.
    const downs = new Map();
    g.fillStyle = MINE;
    for (const e of events) {
      if (!r.controls.includes(e.control) || e.beat < -1) continue;
      if (e.on) {
        if (!downs.has(e.control)) g.fillRect(x(Math.max(0, e.beat)) - 1.25, y0 + 31, 2.5, 13);
        downs.set(e.control, e.beat);
      } else if (downs.has(e.control)) {
        const from = Math.max(0, downs.get(e.control));
        g.globalAlpha = 0.45;
        g.fillRect(x(from), y0 + 35, Math.max(0, x(Math.min(lesson.beats, e.beat)) - x(from)), 5);
        g.globalAlpha = 1;
        downs.delete(e.control);
      }
    }
  });

  const y0 = top + lesson.plot.length * PRESS_ROW;
  row(y0, TIMING_ROW, "How far from the beat: above the line is late, below is early");
  const mid = y0 + 20 + (TIMING_ROW - 24) / 2;
  const [good, close] = lesson.bands.timing;
  const most = close * 1.5;
  const y = (ms) => mid - (Math.max(-most, Math.min(most, ms)) / most) * ((TIMING_ROW - 32) / 2);
  g.fillStyle = "rgba(255, 210, 77, 0.08)";
  g.fillRect(left, y(close), right - left, y(-close) - y(close));
  g.fillStyle = "rgba(95, 191, 106, 0.16)";
  g.fillRect(left, y(good), right - left, y(-good) - y(good));
  g.strokeStyle = EXAMPLE;
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(left, mid);
  g.lineTo(right, mid);
  g.stroke();
  const dots = (result, colour, size) => {
    g.fillStyle = colour;
    g.strokeStyle = colour;
    for (const h of result?.hits ?? []) {
      if (h.free || h.ms === null) continue;
      g.beginPath();
      g.arc(x(h.beat), y(h.ms), size, 0, Math.PI * 2);
      // Hollow: the wrong pad, or a press that was undone.
      if (h.state === "hit") g.fill();
      else g.stroke();
    }
  };
  dots(before?.result, BEFORE, 2.5);
  dots(state.mode === "take" ? state.live : shown?.result, MINE, 4);
}

/** Two rows: how much faster or slower your track ran, and how far apart the beats were. */
function plotTempo(g, { x, row, top, left, right, shown, before }) {
  const blind = state.mode === "take" && !$("guide").checked && !$("see").checked;
  row(top, TEMPO_ROW, "Your tempo against the steady track: above the line is faster");
  row(top + TEMPO_ROW, TEMPO_ROW, "Your beats against the steady ones, to the nearest beat: above the line is ahead");
  const mids = [0, 1].map((i) => top + i * TEMPO_ROW + 20 + (TEMPO_ROW - 24) / 2);
  const half = (TEMPO_ROW - 32) / 2;
  const yTempo = (v) => mids[0] - (Math.max(-6, Math.min(6, v)) / 6) * half;
  const yApart = (v) => mids[1] - (v / 0.5) * half;
  const beatMs = 60000 / (shown?.bpm ?? state.bpm);
  const shade = (y, [good, close]) => {
    g.fillStyle = "rgba(255, 210, 77, 0.08)";
    g.fillRect(left, y(close), right - left, y(-close) - y(close));
    g.fillStyle = "rgba(95, 191, 106, 0.16)";
    g.fillRect(left, y(good), right - left, y(-good) - y(good));
  };
  shade(yTempo, lesson.bands.tempo);
  shade(yApart, lesson.bands.apart.map((ms) => ms / beatMs));
  const line = (samples, value, y, colour, width) => {
    g.strokeStyle = colour;
    g.lineWidth = width;
    g.beginPath();
    let last = null;
    for (const s of samples) {
      const v = value(s);
      // Passing half a beat, the nearest beat changes: a jump, not a line.
      if (last === null || Math.abs(v - last) > (y === yApart ? 0.5 : Infinity)) g.moveTo(x(s.beat), y(v));
      else g.lineTo(x(s.beat), y(v));
      last = v;
    }
    g.stroke();
  };
  const both = (samples, colour, width) => {
    line(samples, (s) => s.tempo, yTempo, colour, width);
    line(samples, (s) => nearestBeat(s.apart), yApart, colour, width);
  };
  const saved = (take) => take.drift.map(([beat, tempo, apart]) => ({ beat, tempo, apart }));
  if (blind) {
    g.fillStyle = "#9aa";
    g.textAlign = "center";
    g.fillText("By ear: your lines are drawn when the take ends.", (left + right) / 2, mids[0] - 8);
    return;
  }
  if (before?.drift) both(saved(before), BEFORE, 1.2);
  if (state.mode === "take") both(state.drift, MINE, 2);
  else if (shown) both(saved(shown), MINE, 2);
  else both(lesson.course, EXAMPLE, 2);
}

// ---------------------------------------------------------------- results and takes

const previousOf = (take) => {
  const mine = takesOf(take.lesson);
  const i = mine.indexOf(take);
  return [...mine.slice(0, i)].reverse().find((t) => t.bpm === take.bpm) ?? null;
};
const previousAt = (bpm) => [...takesOf(lesson.id)].reverse().find((t) => t.bpm === bpm) ?? null;
const summaryOf = (take) => summarise(take.result, lesson, take.heard);

function showTake(id) {
  if (state.mode !== "idle") return;
  const take = takes.find((t) => t.id === id);
  state.shownId = id;
  state.result = take?.result ?? null;
  renderSummary();
  renderTakes();
}

function renderSummary() {
  const box = $("summary");
  box.innerHTML = "";
  const shown = takes.find((t) => t.id === state.shownId);
  if (!shown) return;
  const sum = summaryOf(shown);
  box.appendChild(el("p", `Take ${takesOf(shown.lesson).indexOf(shown) + 1}: ${sum.headline}`, `headline ${sum.complete ? "complete" : ""}`));
  const table = el("table", undefined, "stats");
  for (const st of sum.stats) {
    const row = el("tr");
    const rating = st.rating === null ? "" : st.missing ? "not done" : RATINGS[st.rating];
    row.append(el("th", st.label), el("td", st.value), el("td", st.rating === null ? st.target : `target: ${st.target}`, "dim"), el("td", rating, st.rating === null ? "" : `rating r${st.rating}`));
    table.appendChild(row);
  }
  box.appendChild(table);
  box.appendChild(el("p", `${sum.complete ? "Work on next" : "To finish a take"}: ${sum.focus}`, "focus"));
}

/** How a number moved since the take before, in its own unit. */
function change(stat, before) {
  const was = before?.stats.find((s) => s.key === stat.key);
  if (!was || stat.missing || was.missing || stat.rating === null) return "";
  const gained = was.distance - stat.distance;
  const [least, text] = {
    ms: [5, (d) => `${Math.round(d)} ms`],
    count: [1, (d) => `${d}`],
    "%": [0.1, (d) => `${d.toFixed(1)}%`],
    beats: [0.25, (d) => `${Math.round(d * 4) / 4} beat`],
    s: [1, (d) => `${Math.round(d)} s`],
  }[stat.unit];
  if (Math.abs(gained) < least) return "";
  const [better, worse] = stat.unit === "count" ? ["better", "worse"] : stat.unit === "s" ? ["quicker", "slower"] : ["closer", "further"];
  return { better: gained > 0, text: `${text(Math.abs(gained))} ${gained > 0 ? better : worse}` };
}

/** The numbers a lesson reports, taken from how its own example scores. */
function columns() {
  const result = lesson.kind === "tempo" ? scoreTempo(lesson.course, lesson, 100) : scorePresses(lesson.hits.map((h) => ({ beat: h.beat, control: h.control, on: true })).flatMap((e) => [e, { ...e, beat: e.beat + 0.2, on: false }]), lesson, 100);
  return summarise(result, lesson).stats.map((s) => [s.key, s.label]);
}

function renderTakes() {
  const mine = takesOf(lesson.id);
  const cols = columns();
  $("takesHead").replaceChildren(...["Take", "Tempo", "Deck", "Result", ...cols.map(([, label]) => label)].map((t) => el("th", t)));
  const body = $("takesBody");
  body.innerHTML = "";
  $("takesEmpty").hidden = mine.length > 0;
  $("takesTable").hidden = mine.length === 0;
  $("forget").hidden = mine.length === 0;
  for (let i = mine.length - 1; i >= 0; i--) {
    const take = mine[i];
    const sum = summaryOf(take);
    const prev = previousOf(take);
    const before = prev ? summaryOf(prev) : null;
    const row = el("tr", undefined, take.id === state.shownId ? "shown" : "");
    const pick = el("button", `Take ${i + 1}`, "pick");
    pick.onclick = () => showTake(take.id);
    const first = el("td");
    first.append(pick, el("div", new Date(take.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), "dim small"));
    const speed = el("td", `${take.bpm}`);
    // What helped, so a take by ear is not read as the same thing as one with the picture.
    if (take.aids) speed.append(el("div", [take.aids.guide ? "with the answer" : take.aids.see ? "with the picture" : "by ear", take.aids.sameKick && "same kick"].filter(Boolean).join(", "), "dim small"));
    row.append(first, speed, el("td", `${take.deck}`), el("td", sum.complete ? "complete" : "not yet", sum.complete ? "rating r0" : "dim"));
    for (const [key] of cols) {
      const st = sum.stats.find((s) => s.key === key);
      const cell = el("td");
      if (st) {
        cell.append(el("div", st.value, `r${st.rating}`));
        const moved = change(st, before);
        if (moved) cell.append(el("div", moved.text, `small ${moved.better ? "better" : "worse"}`));
      } else cell.textContent = "–";
      row.appendChild(cell);
    }
    body.appendChild(row);
  }
}

function renderControls() {
  const busy = state.mode !== "idle" || state.waiting !== null;
  $("watch").disabled = busy || !deckState;
  $("take").disabled = busy || !deckState;
  $("stop").disabled = !busy;
  for (const id of ["deckPick", "lessonPick", "tempo", "sameKick"]) $(id).disabled = busy;
  $("matched").hidden = lesson.kind !== "tempo";
  $("now").classList.toggle("ask", state.waiting !== null);
  const tempo = lesson.kind === "tempo";
  $("now").textContent = state.waiting
    ? `Move deck ${state.deck}’s tempo slider a little, then let go. Your turn starts as soon as the page sees where it is.`
    : state.mode === "demo"
      ? tempo
        ? "Playing the example. The yellow mark on the tempo slider moves as the example’s hand does."
        : "Playing the example. Each button lights yellow as the example presses it."
      : state.mode === "take"
        ? tempo
          ? "Your turn. After the count-in your track joins in at the wrong tempo. Bring it into line."
          : "Your turn. After the count-in, press each button as its beat arrives."
        : state.message || "Do what the first step says, then watch the example or take your turn.";
  $("midi").textContent = state.midi + state.mapNote;
}

function renderLesson() {
  const tempo = lesson.kind === "tempo";
  $("lessonName").textContent = lesson.title;
  document.title = `${lesson.name} · Cueing and timing lessons`;
  $("lessonBlurb").textContent = lesson.blurb;
  $("lessonNote").textContent = lesson.note;
  $("seratoText").textContent = lesson.serato;
  $("lessonPick").value = lesson.id;
  $("plot").style.height = `${plotHeight()}px`;
  $("plotKey").textContent = tempo ? "Left to right is the bars. Green is on target, yellow is close." : "Left to right is the bars. Yellow marks are the example’s presses, blue ones yours. A hollow dot is a wrong pad or a press that was undone.";
  $("musicLabel").textContent = tempo ? "Play both tracks in this page" : lesson.id === "loops" ? "Play the track in this page (your loop presses loop it)" : "Play the track that is already going";
  for (const id of ["seeRow", "sameKickRow"]) $(id).hidden = !tempo;
  $("mineRow").hidden = !["start", "hot-cues"].includes(lesson.id);
  $("mineLabel").textContent = lesson.id === "start" ? "Play my deck’s sound in this page (a second track, started by your press)" : "Play my deck’s sound in this page (each pad has its own note)";
  $("guideLabel").textContent = tempo ? "Show me the answer: where the slider should be" : "Show the next press on the picture during my turn";
  $("guide").checked = !tempo;
  $("lessonSteps").replaceChildren(
    ...lesson.steps.map((step) => {
      const li = el("li", step.text);
      li.append(" ", el("span", "", "stepStatus"));
      return li;
    }),
  );
  stepStatusKey = null;
  state.result = null;
  state.shownId = null;
  state.message = "";
  state.waiting = null;
  renderSummary();
  renderTakes();
  renderControls();
}

// ---------------------------------------------------------------- MIDI

function onMidi(data, stamp) {
  if (!deckState) return;
  const msg = messageOf(data);
  const wasHeld = (deckState.byKey.get(msg.key) ?? []).some((c) => c.held);
  const owners = deckState.handle(msg, stamp);
  if (!owners) {
    // Pads in another mode may send notes that were never recorded.
    const pads = control("deck.pad1").keys[0].match(/^note ch(\d+)/)[1];
    if (state.mode === "take" && msg.type === "note" && msg.value > 0 && msg.channel === Number(pads)) state.unknownNotes++;
    return;
  }
  for (const c of owners) {
    if (c.cat === "platter" && c.id === partOf("deck.platter") && msg.type === "cc") {
      platterStamp = stamp;
      readPlatter(stamp);
    }
    if (c.cat !== "button") continue;
    const deck = Number(c.id.match(/^deck(\d)\./)?.[1] ?? 0);
    if (deck && c.held && /\.mode/.test(c.id)) padMode[deck] = roleOf(c.id, deck);
    const role = roleOf(c.id, state.deck);
    if (!role || c.held === wasHeld) continue; // the other deck, or a button repeating itself
    if (role === "deck.startStop" && c.held) nudges.disturb(stamp);
    record(role, c.held, stamp);
  }
}

async function connectMidi() {
  if (!("requestMIDIAccess" in navigator)) {
    state.midi = "This browser has no Web MIDI. Open the page in Chrome to use your deck. The example still plays.";
    renderControls();
    return;
  }
  try {
    const access = await navigator.requestMIDIAccess({ sysex: false });
    const listen = () => {
      const inputs = [...access.inputs.values()];
      for (const input of inputs) input.onmidimessage = (e) => onMidi(e.data, e.timeStamp);
      state.midi = inputs.length ? `Listening to ${inputs.map((i) => i.name).join(", ")}.` : "No MIDI device found. Plug in the Rane One. The example still plays.";
      renderControls();
    };
    access.onstatechange = listen;
    listen();
  } catch (err) {
    state.midi = `No access to your deck (${err.name}). The example still plays; "Your turn" needs Chrome with MIDI allowed.`;
    renderControls();
  }
}

async function loadMap() {
  try {
    const doc = await (await fetch("./rane-one-map.json")).json();
    deckState = createDeckState(doc);
    buildDeck();
  } catch (err) {
    state.mapNote = ` The control map did not load, so the lessons cannot run (${err.message}).`;
  }
  renderControls();
}

// ---------------------------------------------------------------- wiring

$("lessonPick").replaceChildren(
  ...CUE_LESSONS.map((l) => {
    const o = el("option", `${l.number}. ${l.name}`);
    o.value = l.id;
    return o;
  }),
);
$("lessonPick").onchange = (e) => {
  location.hash = e.target.value;
};
$("watch").onclick = () => start("demo");
$("take").onclick = () => start("take");
$("stop").onclick = stop;
$("matched").onclick = () => {
  if (state.mode === "take") finishTake();
};
$("tempo").onchange = (e) => {
  state.bpm = Number(e.target.value);
};
$("deckPick").onchange = (e) => {
  state.deck = Number(e.target.value);
  state.message = "";
  forgetPlatter();
  buildDeck();
  renderControls();
};
$("forget").onclick = () => {
  const mine = takesOf(lesson.id);
  if (state.mode !== "idle" || !confirm(`Forget all ${mine.length} saved takes of "${lesson.name}"? This cannot be undone.`)) return;
  takes = takes.filter((t) => t.lesson !== lesson.id);
  saveTakes();
  state.result = null;
  state.shownId = null;
  renderSummary();
  renderTakes();
};
window.addEventListener("hashchange", () => {
  const next = cueLessonById(location.hash.slice(1));
  if (!next || next === lesson || state.mode !== "idle") return;
  lesson = next;
  renderLesson();
  buildDeck();
});

/** For checking the page without the deck: feed it MIDI bytes and read what it made of them. */
window.__cue = {
  state,
  inject: (bytes, stamp = performance.now()) => onMidi(Uint8Array.from(bytes), stamp),
  beat: () => (ctx && state.mode !== "idle" ? beatHeardAt(performance.now()) : null),
  /** The performance.now() at which a beat is heard, to send a press for it. */
  timeOf: (beat) => performance.now() + (beat - beatHeardAt(performance.now())) * state.beatSec * 1000,
  lesson: () => lesson,
  takes: () => takes,
  summary: () => {
    const take = takes.find((t) => t.id === state.shownId);
    return take ? summaryOf(take) : null;
  },
  targets: () => mirror?.check() ?? null,
  platter: () => ({ turning: isTurning(), own: nudges.own(), followsSlider: nudges.followsSlider }),
  sound: () => sound && { music: sound.music.gain.value, mine: sound.mine.gain.value, rig: sound.rig },
  // A hidden page may get no animation frames; this runs one by hand.
  tick: step,
};

renderLesson();
await loadMap();
connectMidi();
requestAnimationFrame(frame);
