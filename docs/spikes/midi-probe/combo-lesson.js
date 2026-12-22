/* global window, document, navigator, performance, fetch, localStorage, location, history, confirm, AudioContext, AudioWorkletNode, requestAnimationFrame, devicePixelRatio */
import { createDeckState, messageOf } from "./deck-state.js";
import { mountMirror } from "./deck-mirror.js";
import { PARTS, bbox } from "./layout.js";
import { eqDb, faderGain, filterSetting, makeLoop } from "./loops.js";
import { makeAhh } from "./sample.js";
import { DEGREES_PER_SECOND_AT_33, RATINGS, TICKS_PER_DEGREE, createTickCounter, faderTimeline } from "./scratch-engine.js";
import { EQ_CENTRE, controlFor } from "./transition-engine.js";
import { TRANSITIONS, transitionById } from "./transitions.js";
import { defineChain, lessonFromRecipe, readRecipe, recipeFromAddress, recipeToAddress, scoreChain, scoreRoutine, summariseChain, summariseRoutine } from "./combo-engine.js";
import { CHAINS, EXAMPLE_RECIPES, ROUTINES, SHORTEST, chainById, routineById } from "./combo-lessons.js";

/**
 * Lesson group 5, "Put it together": three kinds of lesson on one page.
 *
 *   routine  scratches one after another (a deck, the crossfader)
 *   chain    two transitions in a row (the mixer), the channels swapping roles
 *   own      one transition made from a pasted FlowGraph recipe
 *
 * The first is played on the platter; the other two are both chains to the
 * engine, one of them with a single transition in it. The lessons are data in
 * combo-lessons.js and the maths is combo-engine.js.
 *
 * Read-only towards the hardware: it listens to MIDI and never sends any.
 */

const COUNT_IN = 4;
const SVG_NS = "http://www.w3.org/2000/svg";
const TAKES_KEY = "combo-lesson-takes-v1";
const MAX_TAKES = 20; // per lesson
const MAX_ALL = 120; // and for the page: lessons made from recipes have no end of names
const FLIP_KEY = "rane-one-live-flip-v1"; // the live check's record of parts drawn the other way round
const CAL_KEY = "scratch-lesson-fader-v1"; // where the sound starts on the crossfader, set on the scratch page; only read here
const GUIDE_WITHIN = { fader: 0.12 }; // how near the moving example counts as on it; knobs 0.08
const KINDS = [
  { id: "routine", name: "Scratch routines", items: ROUTINES },
  { id: "chain", name: "Two transitions in a row", items: CHAINS },
  { id: "own", name: "From your own set", items: [] },
];
const TEMPOS = { routine: [[60, "Slow · 60"], [75, "Medium · 75"], [90, "Fast · 90"]], chain: [[100, "Steady · 100"], [124, "Club · 124"]] };

const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
const svgEl = (tag, attrs, into) => {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  into?.appendChild(e);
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
  kind: "routine",
  run: ROUTINES[0], // the routine or chain on show; null while a recipe cannot be made into one
  key: "", // the lesson's name in the saved takes
  mode: "idle", // idle | demo | take
  bpm: 60,
  deck: 1, // the deck being scratched, or the one going out first
  beatSec: 1,
  startCtx: 0, // audio-clock time of beat 0
  nextClick: 0,
  nextStretch: 0, // the example's fader cuts are scheduled on the audio clock up to here
  zeroTicks: 0, // platter position that counts as where the record started
  record: [], // a routine's take: [{ beat, deg }]
  fader: [], // and its crossfader: [{ beat, value }]
  lanes: {}, // a chain's take: laneKey -> [{ beat, value }]
  shownId: null,
  midi: "Connecting to MIDI…",
  mapNote: "",
};
const isRoutine = () => state.run?.kind === "routine";
const idle = () => state.mode === "idle";

let deckState = null;
let mirror = null;
const flipped = new Set(read(FLIP_KEY) ?? []);
const counters = { 1: createTickCounter(), 2: createTickCounter() };
const platterMessages = { 1: "cc ch1 cc6", 2: "cc ch2 cc6" }; // rane-one-map.json overrides these when it loads

// ---------------------------------------------------------------- saved takes

let takes = read(TAKES_KEY);
if (!Array.isArray(takes)) takes = [];
let takesNote = "";
const takesOf = (key) => takes.filter((t) => t.lesson === key);
const previousOf = (take) => {
  const mine = takesOf(take.lesson);
  return mine.slice(0, mine.indexOf(take)).reverse().find((t) => t.bpm === take.bpm) ?? null;
};
const previousAt = (bpm) => takesOf(state.key).reverse().find((t) => t.bpm === bpm) ?? null;
const shownTake = () => takes.find((t) => t.id === state.shownId) ?? null;

function saveTakes() {
  try {
    localStorage.setItem(TAKES_KEY, JSON.stringify(takes));
    takesNote = "";
  } catch {
    takesNote = "This browser would not save the takes. They will be gone when the page closes.";
  }
}
function keepTake(take) {
  takes.push(take);
  const mine = takesOf(take.lesson);
  const drop = new Set(mine.slice(0, Math.max(0, mine.length - MAX_TAKES)));
  takes = takes.filter((t) => !drop.has(t)).slice(-MAX_ALL);
  saveTakes();
}
const round3 = (x) => Math.round(x * 1000) / 1000;
/** One point per twenty-fifth of a beat is enough to redraw a take; the scoring used them all. */
function thin(samples) {
  const out = [];
  let bucket = null;
  for (const s of samples) {
    const b = Math.floor(s.beat * 25);
    if (b !== bucket) out.push([round3(s.beat), Math.round(s.deg * 10) / 10]);
    bucket = b;
  }
  return out;
}
const pairs = (samples) => samples.map((s) => [round3(s.beat), round3(s.value)]);
const summaryOf = (take) => (isRoutine() ? summariseRoutine(take.result, state.run) : summariseChain(take.result, state.run));

// ---------------------------------------------------------------- the clock

let ctx = null;
let speakers = null; // everything this page plays goes through here, so one box silences it
let scratchNode = null;
let mixer = null;

/** When a performance.now() time is heard, on the audio clock: a hand and a click on one timeline. */
function heardTime(perfMs) {
  const ts = ctx.getOutputTimestamp?.();
  if (ts && ts.performanceTime > 0) return ts.contextTime + (perfMs - ts.performanceTime) / 1000;
  return ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0) + (perfMs - performance.now()) / 1000;
}
const beatHeardAt = (perfMs) => (heardTime(perfMs) - state.startCtx) / state.beatSec;
const beatDue = () => (ctx.currentTime - state.startCtx) / state.beatSec;

// ---------------------------------------------------------------- sound

async function ensureAudio() {
  if (!ctx) {
    const made = new AudioContext({ latencyHint: "interactive" });
    await made.audioWorklet.addModule("./scratch-worklet.js");
    ctx = made;
    speakers = ctx.createGain();
    speakers.connect(ctx.destination);
    scratchNode = new AudioWorkletNode(ctx, "scratch", { numberOfInputs: 0, outputChannelCount: [2] });
    scratchNode.connect(speakers);
    scratchNode.port.postMessage({ sample: makeAhh(ctx.sampleRate) });
  }
  speakers.gain.value = $("sound").checked ? 1 : 0;
  await ctx.resume();
}

function click(beatIndex) {
  const t = state.startCtx + beatIndex * state.beatSec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = ((beatIndex % 4) + 4) % 4 === 0 ? 1600 : 1100;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.27, t + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
  osc.connect(gain).connect(speakers);
  osc.start(t);
  osc.stop(t + 0.06);
}
function clickWanted(beatIndex) {
  if (beatIndex >= state.run.beats) return false;
  if (isRoutine()) return $("metronome").checked;
  return beatIndex < 0 ? $("countClicks").checked : $("clickThrough").checked;
}

/** Tell the scratch sound where the record is, in degrees, and how fast it is moving, in degrees a second. */
function setRecord(degrees, speed, gain) {
  scratchNode?.port.postMessage({ position: (degrees / DEGREES_PER_SECOND_AT_33) * ctx.sampleRate, velocity: speed / DEGREES_PER_SECOND_AT_33, gain });
}
const setGate = (open) => scratchNode?.port.postMessage({ fader: open ? 1 : 0, clearFaderEvents: true });

/** The example's sound, its fader cuts scheduled a little ahead so they land where the lesson puts them. */
function playExampleScratch() {
  const beat = beatDue();
  const events = [];
  const stretches = state.run.faderStretches;
  while (state.nextStretch < stretches.length && stretches[state.nextStretch][0] * state.beatSec < beat * state.beatSec + 0.3) {
    const [from, to] = stretches[state.nextStretch++];
    events.push([state.startCtx + from * state.beatSec, 1], [state.startCtx + to * state.beatSec, 0]);
  }
  if (events.length) scratchNode.port.postMessage({ faderEvents: events });
  const on = $("demoSound").checked && beat >= 0 && beat < state.run.beats;
  setRecord(state.run.position(beat), state.run.velocity(beat) / state.beatSec, on ? 1 : 0);
}

/**
 * Two tracks, each through a bass shelf, a treble shelf, a filter and a
 * channel gain. Each belongs to a channel, not to a role: in a chain the
 * track that came in is the one that goes out next, and the first is played
 * again as the next one in.
 */
function startMusic() {
  const master = ctx.createGain();
  master.gain.value = $("music").checked ? 0.8 : 0;
  master.connect(speakers);
  const channels = {};
  for (const role of ["out", "in"]) {
    const data = makeLoop(ctx.sampleRate, state.bpm, role);
    const buffer = ctx.createBuffer(1, data.length, ctx.sampleRate);
    buffer.copyToChannel(data, 0);
    const source = new window.AudioBufferSourceNode(ctx, { buffer, loop: true });
    const low = new window.BiquadFilterNode(ctx, { type: "lowshelf", frequency: 220 });
    const high = new window.BiquadFilterNode(ctx, { type: "highshelf", frequency: 3000 });
    const filter = new window.BiquadFilterNode(ctx, { type: "lowpass", frequency: 20000, Q: 1 });
    const gain = new window.GainNode(ctx, { gain: 0 });
    source.connect(low).connect(high).connect(filter).connect(gain).connect(master);
    source.start(state.startCtx - COUNT_IN * state.beatSec);
    channels[role] = { source, low, high, filter, gain };
  }
  mixer = { master, channels };
}
function stopMusic() {
  if (!mixer) return;
  for (const c of Object.values(mixer.channels)) c.source.stop();
  mixer.master.disconnect();
  mixer = null;
}

/** Where a lane's control is now, from the mixer, or null when the page has not seen it. */
function livePlace(laneKey) {
  const c = deckState?.byId.get(controlFor(laneKey, state.deck));
  const v = c ? (c.now ?? c.remembered) : null;
  return v === null ? null : v / c.top;
}

/** Set the page's mixer to the example, or in a take to the real one. */
function mixTo(beat) {
  if (!mixer) return;
  const { run } = state;
  const now = ctx.currentTime;
  mixer.master.gain.setTargetAtTime($("music").checked ? 0.8 : 0, now, 0.02);
  for (const [role, ch] of Object.entries(mixer.channels)) {
    const place = (control) => {
      const key = `${role}.${control}`;
      const used = run.laneKeys.includes(key);
      if (state.mode === "demo") return used ? run.at(key, Math.max(0, beat)) : EQ_CENTRE;
      return livePlace(key) ?? (used ? run.startAt(key) : EQ_CENTRE);
    };
    ch.gain.gain.setTargetAtTime(faderGain(place("fader")), now, 0.015);
    ch.low.gain.setTargetAtTime(eqDb(place("low"), EQ_CENTRE), now, 0.015);
    ch.high.gain.setTargetAtTime(eqDb(place("high"), EQ_CENTRE), now, 0.015);
    const f = filterSetting(place("filter"), EQ_CENTRE);
    if (ch.filter.type !== f.type) {
      // Jump to the new type's frequency: gliding there from the old one's would cut the track out on the way.
      ch.filter.type = f.type;
      ch.filter.frequency.cancelScheduledValues(now);
      ch.filter.frequency.setValueAtTime(f.frequency, now);
    } else ch.filter.frequency.setTargetAtTime(f.frequency, now, 0.015);
  }
}

// ---------------------------------------------------------------- the crossfader

const crossfader = () => {
  const c = deckState?.byId.get("mixer.crossfader");
  return c?.now === null || !c ? null : c.now / c.top;
};
/** Where this deck's sound starts: what the player showed the scratch page, or the same guess it makes. */
const cal = () => read(CAL_KEY)?.[state.deck] ?? { closedEnd: state.deck === 1 ? 1 : 0, cutIn: 0.05, guess: true };
const cutAt = (c) => (c.closedEnd === 1 ? 1 - c.cutIn : c.cutIn);
const deckHeard = () => {
  const v = crossfader();
  return v === null || faderTimeline([{ beat: 0, value: v }], cal()).openAt(0);
};
/** Where the example's fader hand is: at the silent end, or a little inside the point where the sound starts. */
function exampleFaderAt(openness) {
  const c = cal();
  const open = c.closedEnd === 1 ? cutAt(c) - 0.12 : cutAt(c) + 0.12;
  return c.closedEnd + (open - c.closedEnd) * openness;
}
/** The crossfader as drawn: 0 is the left end unless the player turned it round on the mapping page. */
const drawn = (v) => (flipped.has("mixer.crossfader") ? 1 - v : v);

// ---------------------------------------------------------------- running a lesson

let starting = false;
async function start(mode) {
  if (!idle() || !state.run || starting) return;
  starting = true;
  try {
    await ensureAudio();
  } catch (err) {
    $("now").textContent = `Could not start audio: ${err}`;
    return;
  } finally {
    starting = false;
  }
  state.mode = mode;
  state.beatSec = 60 / state.bpm;
  state.startCtx = ctx.currentTime + 0.2 + COUNT_IN * state.beatSec;
  state.nextClick = -COUNT_IN;
  state.nextStretch = 0;
  if (mode === "take") {
    state.shownId = null;
    state.record = [];
    state.zeroTicks = counters[state.deck].position;
    // A control only reports when it moves, so each starts from where it was last seen.
    const v = crossfader();
    state.fader = v === null ? [] : [{ beat: -COUNT_IN, value: v }];
    state.lanes = {};
    if (!isRoutine()) {
      for (const key of state.run.laneKeys) {
        const at = livePlace(key);
        state.lanes[key] = at === null ? [] : [{ beat: -COUNT_IN, value: at, seed: true }];
      }
    }
    renderSummary();
    renderTakes();
  }
  if (isRoutine()) setGate(mode === "demo" ? state.run.faderOpen(-1) : deckHeard());
  else startMusic();
  $("deck").classList.add("running");
  render();
  $("run").querySelector(".controls").scrollIntoView({ block: "start" }); // the steps can be long: bring the counter and the picture up
}

function stop() {
  state.mode = "idle";
  stopMusic();
  if (ctx) {
    setRecord(0, 0, 0);
    setGate(true);
  }
  $("deck").classList.remove("running");
  render();
}

function finishTake() {
  const { run } = state;
  const take = { id: Date.now(), at: new Date().toISOString(), lesson: state.key, bpm: state.bpm, deck: state.deck };
  if (isRoutine()) {
    take.result = scoreRoutine(state.record, run, state.beatSec * 1000, { samples: state.fader, cal: cal() });
    Object.assign(take, { cal: cal(), trace: thin(state.record), faderTrace: pairs(state.fader) });
  } else {
    take.result = scoreChain(state.lanes, run, state.bpm);
    take.lanes = Object.fromEntries(Object.entries(state.lanes).map(([k, s]) => [k, pairs(s)]));
  }
  keepTake(take);
  state.shownId = take.id;
  stop();
  renderSummary();
  renderTakes();
}

function onPlatter(deck, value, stamp) {
  const ticks = counters[deck].push(value);
  if (deck !== state.deck || state.mode !== "take" || !isRoutine()) return;
  const beat = beatHeardAt(stamp);
  // Until the count-in ends, wherever the record rests is the starting point.
  if (beat < -0.1) state.zeroTicks = ticks;
  else if (beat <= state.run.beats + 0.3) state.record.push({ beat, deg: (ticks - state.zeroTicks) / TICKS_PER_DEGREE });
  if ($("handsSound").checked) setRecord((ticks - state.zeroTicks) / TICKS_PER_DEGREE, 0, 1);
}

/** A control moved: keep it if this take is about it. */
function recordControl(id, stamp) {
  if (state.mode !== "take") return;
  const beat = beatHeardAt(stamp);
  if (beat > state.run.beats + 0.3) return;
  const c = deckState.byId.get(id);
  if (isRoutine()) {
    if (id !== "mixer.crossfader") return;
    state.fader.push({ beat, value: c.now / c.top });
    setGate(deckHeard());
  } else for (const key of state.run.laneKeys) if (controlFor(key, state.deck) === id) state.lanes[key].push({ beat, value: c.now / c.top });
}

/** One screen refresh: clicks, sound, the end of a take, and the drawing. */
function step() {
  let beat = null;
  if (!idle()) {
    beat = beatHeardAt(performance.now());
    while (state.startCtx + state.nextClick * state.beatSec < ctx.currentTime + 0.15) {
      if (clickWanted(state.nextClick)) click(state.nextClick);
      state.nextClick++;
    }
    if (!isRoutine()) mixTo(beatDue());
    else if (state.mode === "demo") playExampleScratch();
    if (state.mode === "demo" && beat > state.run.beats + 0.7) stop();
    else if (state.mode === "take" && beat > state.run.beats + 0.35) finishTake();
    if (idle()) beat = null;
  }
  draw(beat);
}
function draw(beat) {
  if (!state.run) return;
  applyTargets(beat);
  mirror?.draw((c) => c.cat !== "platter" && (c.held || performance.now() - c.lastAt < 350));
  if (isRoutine()) drawRecord(beat);
  else drawRoles(beat);
  renderClock(beat);
  renderStepStatus(beat);
  if (isRoutine()) plotRoutine(beat);
  else plotChain(beat);
}
function frame() {
  step();
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- where the lesson is

const bars = (b) => Math.floor(b / 4) + 1;
const countIn = (b) => Math.max(1, Math.floor(b) + COUNT_IN + 1); // 1, 2, 3, 4, as it is counted aloud
/** What to show at a beat: the counter, what is moving, which step, and which lanes to move. */
function whereIn(beat) {
  const { run } = state;
  if (beat < 0) return { text: `Count-in ${countIn(beat)}`, doing: isRoutine() ? `first: ${run.parts[0].name.toLowerCase()}` : "", step: -1, lanes: [] };
  if (beat >= run.beats) return { text: "Done", doing: "", step: -1, lanes: [] };
  const count = (b) => `beat ${Math.floor(b % 4) + 1}`;
  if (isRoutine()) {
    const part = run.partAt(beat);
    const next = run.parts[part.index + 1];
    const left = Math.ceil(part.end - beat);
    return { text: `Bar ${bars(beat)} of ${run.bars} · ${count(beat)}`, doing: `${part.name}${next ? (left <= 4 ? ` · ${next.name.toLowerCase()} in ${left}` : ` · then ${next.name.toLowerCase()}`) : ""}`, step: run.steps.findIndex((s) => s.part === part.index), lanes: [] };
  }
  const at = run.whereAt(beat);
  let current = -1;
  run.steps.forEach((s, i) => {
    if (s.during && beat >= s.during[0] - s.lead && beat < s.during[1] + (s.lead ? 1 : 0)) current = i;
  });
  if (at.gap) {
    const left = Math.ceil((at.gap.to - beat) / 4);
    const { resets } = at.gap;
    // In the example, the one it is turning. In a take, whatever is still to do.
    const todo = state.mode === "demo" ? resets.filter((r) => beat >= r.during[0] - 1 && beat <= r.during[1] + 1) : resets.filter((r) => { const v = livePlace(r.lane); return v === null || Math.abs(v - r.at) > r.within; });
    return { text: `In between · ${left} bar${left === 1 ? "" : "s"} to go · ${count(at.beat)}`, doing: !resets.length ? "nothing to turn back" : todo.length ? `get ready: ${todo.map((r) => laneName(r.own)).join(", ")}` : state.mode === "demo" ? "" : "ready", step: current, lanes: todo.map((r) => r.lane) };
  }
  const { leg } = at;
  const moving = leg.lesson.moves.filter((m) => at.beat >= m.from - 1 && at.beat <= m.to + 0.5);
  const name = run.legs.length > 1 ? `${leg.index ? "Second" : "First"} · ` : "";
  return { text: `${name}Bar ${bars(at.beat)} of ${leg.lesson.bars} · ${count(at.beat)}`, doing: moving.length ? `now: ${[...new Set(moving.map((m) => m.label.toLowerCase()))].join(", ")}` : "", step: current, lanes: moving.map((m) => leg.key(m.lane)) };
}
const laneName = (own) => `${own.startsWith("out.") ? "outgoing" : "incoming"} ${{ fader: "fader", low: "bass EQ", mid: "mid EQ", high: "high EQ", filter: "filter" }[own.split(".")[1]]}`;

let clockKey = "";
function renderClock(beat) {
  const at = beat === null ? { text: "", doing: "", step: -1, lanes: [] } : whereIn(beat);
  const key = JSON.stringify(at);
  if (key === clockKey) return;
  clockKey = key;
  $("clock").replaceChildren(at.text, ...(at.doing ? [el("span", at.doing, "doing")] : []));
  stepItems().forEach((li, i) => li.classList.toggle("current", i === at.step));
  const lit = new Set(at.lanes.map(partOf));
  // In a routine the platter and the crossfader are the lesson from start to end.
  if (beat !== null && isRoutine()) for (const p of ["platter", "mixer.crossfader"]) lit.add(partOf(p));
  for (const g of $("deck").querySelectorAll(".part")) g.classList.toggle("moveNow", lit.has(g.dataset.part));
}

// ---------------------------------------------------------------- the picture

/** A part named in a lesson as the picture's part id. */
function partOf(name) {
  if (/^(out|in)\./.test(name)) return controlFor(name, state.deck);
  return name === "platter" ? `deck${state.deck}.platter` : name === "channelFader" ? `ch${state.deck}.fader` : name;
}

let overlay = null;
function buildDeck() {
  $("xfZoom").hidden = true;
  overlay = null;
  mirror = null;
  shownTargets = "";
  clockKey = "";
  if (!deckState || !state.run) return;
  mirror = mountMirror($("deck"), deckState, { flipped, platterMarks: false });
  const { svg } = mirror;
  const highlight = isRoutine() ? ["platter", "mixer.crossfader", "channelFader"] : [...state.run.laneKeys, "mixer.crossfader"];
  const lit = new Set(highlight.map(partOf));
  for (const g of svg.querySelectorAll(".part")) g.classList.toggle("focus", lit.has(g.dataset.part));
  if (isRoutine()) {
    svg.setAttribute("viewBox", state.deck === 1 ? "88 84 768 612" : "596 84 774 612"); // one deck and the mixer
    const p = PARTS[partOf("platter")];
    const xf = bbox(PARTS["mixer.crossfader"]);
    const r = p.r - 8;
    const a = (state.run.parts[0].lesson.strokeDegrees * Math.PI) / 180;
    svgEl("path", { class: "sweep", d: `M ${p.x} ${p.y - r} A ${r} ${r} 0 0 1 ${p.x + r * Math.sin(a)} ${p.y - r * Math.cos(a)}` }, svg);
    const marker = (cls) => svgEl("line", { class: `marker ${cls}`, x1: p.x, y1: p.y - 46, x2: p.x, y2: p.y - p.r + 22 }, svg);
    overlay = { p, example: marker("example"), mine: marker("mine") };
    overlay.cut = svgEl("line", { class: "cutIn", y1: xf.y - 6, y2: xf.y + xf.h + 6 }, svg);
    overlay.fader = svgEl("rect", { class: "faderExample", y: xf.y - 4, width: 10, height: xf.h + 8, rx: 2, opacity: 0.85 }, svg);
    if (state.run.usesFader) overlay.zoom = buildZoom();
    else for (const x of [overlay.cut, overlay.fader]) x.remove();
  } else {
    svg.setAttribute("viewBox", "596 92 262 708"); // the mixer, and the front panel under it for the setup steps
    overlay = { tags: ["out", "in"].map((lane) => ({ lane, text: svgEl("text", { class: "roleTag", x: PARTS[partOf(`${lane}.fader`)].x, y: 108 }, svg) })) };
  }
}

/** The crossfader drawn large: the fader hand moves only a few millimetres, too little to follow on the whole picture. */
const zoomX = (v) => 30 + drawn(v) * 440;
function buildZoom() {
  const box = $("xfZoom");
  const c = cal();
  const ends = [zoomX(cutAt(c)), zoomX(c.closedEnd)].sort((a, b) => a - b);
  box.innerHTML =
    `<svg viewBox="0 0 500 70" role="img" aria-label="The crossfader, close up: where deck ${state.deck} is silent, the example's fader and yours">` +
    `<text x="30" y="14">CROSSFADER, CLOSE UP</text>` +
    `<rect class="silent" x="${ends[0]}" y="24" width="${ends[1] - ends[0]}" height="28" rx="3"/>` +
    `<line class="slot" x1="30" y1="38" x2="470" y2="38"/>` +
    `<line class="cutIn" x1="${zoomX(cutAt(c))}" y1="20" x2="${zoomX(cutAt(c))}" y2="56"/>` +
    `<text x="${zoomX(cutAt(c))}" y="66" text-anchor="${drawn(c.closedEnd) === 1 ? "end" : "start"}">deck ${state.deck} silent past here</text>` +
    `<rect class="faderExample" y="24" width="12" height="28" rx="2" opacity="0.85"/>` +
    `<rect class="faderNow" y="27" width="8" height="22" rx="2" visibility="hidden"/></svg>`;
  box.hidden = false;
  return { example: box.querySelector(".faderExample"), mine: box.querySelector(".faderNow") };
}

function drawRecord(beat) {
  if (!overlay) return;
  const { p } = overlay;
  const turn = (line, deg) => line.setAttribute("transform", `rotate(${deg} ${p.x} ${p.y})`);
  turn(overlay.example, beat === null ? 0 : state.run.position(beat));
  turn(overlay.mine, (counters[state.deck].position - state.zeroTicks) / TICKS_PER_DEGREE);
  if (!overlay.zoom) return;
  // A quick slide rather than a jump, so the eye can follow it.
  let openness = 0;
  for (let i = 0; i < 5; i++) openness += (beat === null || beat >= state.run.beats ? state.run.faderOpen(-1) : state.run.faderOpen(beat - i * 0.01)) ? 0.2 : 0;
  const at = exampleFaderAt(openness);
  overlay.fader.setAttribute("x", mirror.spot("mixer.crossfader", at).x - 5);
  const cut = mirror.spot("mixer.crossfader", cutAt(cal())).x;
  overlay.cut.setAttribute("x1", cut);
  overlay.cut.setAttribute("x2", cut);
  overlay.zoom.example.setAttribute("x", zoomX(at) - 6);
  const v = crossfader();
  if (v !== null) {
    overlay.zoom.mine.setAttribute("x", zoomX(v) - 4);
    overlay.zoom.mine.setAttribute("visibility", "visible");
  }
}

/** Name the two channels on the picture: which goes out and which comes in, for the transition being played or the one coming up. */
function drawRoles(beat) {
  if (!overlay) return;
  const at = state.run.whereAt(Math.min(state.run.beats - 0.01, Math.max(0, beat ?? 0)));
  const leg = at.leg ?? at.gap.next;
  for (const { lane, text } of overlay.tags) {
    const role = leg.key(`${lane}.fader`).split(".")[0];
    const words = at.gap ? (role === "out" ? "OUT NEXT" : "IN NEXT") : role === "out" ? "GOING OUT" : "COMING IN";
    if (text.textContent !== words) text.textContent = words;
    text.setAttribute("class", `roleTag ${role}`);
  }
}

// ---------------------------------------------------------------- the steps and their targets

const stepItems = () => [...$("lessonSteps").querySelectorAll("li")];

/** The step targets that apply now: the setup ones before starting, the ones for getting ready while in between. */
function liveTargets(beat) {
  const { run } = state;
  const at = beat === null || isRoutine() || beat < 0 ? null : run.whereAt(beat);
  const out = [];
  run.steps.forEach((s, index) => {
    if (idle() ? s.during || s.gap !== undefined : state.mode !== "take" || !at?.gap || s.gap !== at.gap.index) return;
    for (const t of s.targets ?? []) {
      const c = cal();
      const place = t.at === "faderRest" ? exampleFaderAt(1) : t.at === "faderShut" ? c.closedEnd : t.at;
      out.push({ index, part: partOf(t.lane ?? t.part), at: place, within: t.at === "faderShut" ? c.cutIn * 0.99 : t.within, hint: t.hint });
    }
  });
  return out;
}

let shownTargets = "";
function applyTargets(beat) {
  if (!mirror) return;
  const { run } = state;
  let targets = liveTargets(beat).map(({ part, at, within }) => ({ part, at, within }));
  if (!targets.length && !idle() && beat !== null && !isRoutine() && (state.mode === "demo" || $("guide").checked)) {
    const b = Math.min(run.beats, Math.max(0, beat));
    targets = run.laneKeys.map((key) => ({ part: partOf(key), at: run.at(key, b), within: GUIDE_WITHIN[key.split(".")[1]] ?? 0.08 }));
  }
  const key = JSON.stringify(targets);
  if (key === shownTargets) return;
  shownTargets = key;
  mirror.setTargets(targets, performance.now());
}

let stepStatusKey = "";
/** Beside each step with a target: ready, what is left to do, or move it so the page can see it. */
function renderStepStatus(beat) {
  if (!mirror) return;
  const checks = mirror.check();
  const left = new Map(); // step -> what is left; empty once all of it is done
  for (const t of liveTargets(beat)) {
    const c = checks.find((x) => x.part === t.part);
    if (!left.has(t.index)) left.set(t.index, []);
    if (c && !c.known) left.get(t.index).push(["Move it a little so the page can see where it is.", "unknown"]);
    else if (c && !c.met) left.get(t.index).push([t.hint, "wanted"]);
  }
  const items = state.run.steps.map((s, i) => {
    const todo = left.get(i);
    if (!todo) return ["", ""];
    if (!todo.length) return ["✓ Ready.", "met"];
    return [[...new Set(todo.map(([text]) => text))].join(" "), todo.some(([, cls]) => cls === "wanted") ? "wanted" : "unknown"];
  });
  const key = JSON.stringify(items);
  if (key === stepStatusKey) return;
  stepStatusKey = key;
  stepItems().forEach((li, i) => {
    const span = li.querySelector(".stepStatus");
    [span.textContent] = items[i];
    span.className = `stepStatus ${items[i][1]}`;
  });
}

// ---------------------------------------------------------------- the graphs

function canvas() {
  const c = $("plot");
  const w = c.clientWidth;
  const h = c.clientHeight;
  const W = Math.round(w * devicePixelRatio);
  const H = Math.round(h * devicePixelRatio);
  if (c.width !== W || c.height !== H) Object.assign(c, { width: W, height: H });
  const g = c.getContext("2d");
  g.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  g.clearRect(0, 0, w, h);
  g.font = "11px -apple-system, Helvetica, Arial, sans-serif";
  g.lineJoin = "round";
  const line = (x0, y0, x1, y1, colour, width = 1) => {
    g.strokeStyle = colour;
    g.lineWidth = width;
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
  };
  const curve = (points, colour, width) => {
    g.strokeStyle = colour;
    g.lineWidth = width;
    g.beginPath();
    points.forEach(([x, y], i) => g[i ? "lineTo" : "moveTo"](x, y));
    g.stroke();
  };
  const text = (words, x, y, colour, align = "left") => {
    g.fillStyle = colour;
    g.textAlign = align;
    g.fillText(words, x, y);
  };
  return { g, w, h, line, curve, text };
}
const EXAMPLE = "#ffd24d";
const MINE = "#5fd0ff";
const BEFORE = "#8f98aa";
/** The take on show or being played, and the one before it. */
function onShow() {
  const take = shownTake();
  if (state.mode === "take") return { mine: null, before: previousAt(state.bpm), live: true };
  return { mine: take, before: take ? previousOf(take) : null, live: false };
}

function plotRoutine(beat) {
  const { run } = state;
  const { g, w, h, line, curve, text } = canvas();
  const left = 44;
  const right = w - 10;
  const top = 34;
  const lanes = h - 22 - 46;
  const bottom = lanes - 6;
  const x = (b) => left + (b / run.beats) * (right - left);
  const y = (deg) => bottom - ((Math.max(-25, Math.min(95, deg)) + 25) / 120) * (bottom - top);
  const sum = onShow().mine ? summaryOf(onShow().mine) : null;
  for (const p of run.parts) {
    if (p.index % 2) {
      g.fillStyle = "#15171d";
      g.fillRect(x(p.start), 4, x(p.end) - x(p.start), h - 26);
    }
    // The part, or the change into it, that the summary says to work on.
    const work = sum?.worst?.index === p.index;
    g.save();
    g.beginPath();
    g.rect(x(p.start), 4, x(p.end) - x(p.start), 30);
    g.clip();
    const room = x(p.end) - x(p.start) - 8;
    const label = [p.name, p.name.split(" ")[0]].find((n) => g.measureText(n).width <= room) ?? String(p.index + 1);
    text(label, x(p.start) + 6, 18, beat !== null && beat >= p.start && beat < p.end ? EXAMPLE : "#cdd");
    if (work) text(sum.worst.kind === "change" ? "work on the change" : "work on this", x(p.start) + 6, 31, "#fff");
    g.restore();
  }
  for (let b = 0; b <= run.beats; b++) {
    line(x(b), top, x(b), h - 22, b % 4 === 0 ? "#4a4f5c" : "#23262e");
    if (b % 4 === 0 && b < run.beats) text(`bar ${b / 4 + 1}`, x(b) + 3, h - 7, "#7d8494");
  }
  text("start", left - 6, y(0) + 4, "#7d8494", "right");
  const wave = [];
  for (let b = 0; b <= run.beats; b += 0.02) wave.push([x(b), y(run.position(b))]);
  curve(wave, EXAMPLE, 2);

  const { mine, before, live } = onShow();
  const trace = (points, colour, width) => curve(points.filter(([b]) => b >= 0 && b <= run.beats).map(([b, deg]) => [x(b), y(deg)]), colour, width);
  if (before?.trace) trace(before.trace, BEFORE, 1.2);
  const record = live ? state.record.map((s) => [s.beat, s.deg]) : mine?.trace;
  if (record) trace(record, MINE, 2);

  text("fader", left - 6, lanes + 13, "#7d8494", "right");
  text("you", left - 6, lanes + 32, "#7d8494", "right");
  g.fillStyle = "rgba(255, 210, 77, 0.55)";
  for (const [from, to] of run.faderStretches) g.fillRect(x(from), lanes + 2, x(to) - x(from), 14);
  const fader = live ? state.fader : (mine?.faderTrace ?? []).map(([b, value]) => ({ beat: b, value }));
  if (fader.length) {
    const timeline = faderTimeline(fader, mine?.cal ?? cal());
    const end = live ? Math.min(run.beats, Math.max(0, beat ?? 0)) : run.beats;
    const edges = [0, ...timeline.changes.map((c) => c.beat).filter((b) => b > 0 && b < end), end];
    g.fillStyle = "rgba(95, 208, 255, 0.75)";
    for (let i = 0; i + 1 < edges.length; i++) if (timeline.openAt((edges[i] + edges[i + 1]) / 2)) g.fillRect(x(edges[i]), lanes + 21, x(edges[i + 1]) - x(edges[i]), 14);
  } else if (live || mine) text(live ? "move the crossfader and it shows here" : "no crossfader recorded", left + 6, lanes + 32, "#7d8494");
  playhead(beat, x, top, h - 22, { g, w, line, text });
}

function playhead(beat, x, top, bottom, { g, w, line, text }) {
  if (beat === null) return;
  if (beat < 0) {
    g.font = "64px -apple-system, Helvetica, Arial, sans-serif";
    text(String(countIn(beat)), w / 2, (top + bottom) / 2 + 22, "#fff", "center");
  } else if (beat <= state.run.beats) line(x(beat), top, x(beat), bottom, "#fff", 1.5);
}

const ROW = 92;
const DASH = [5, 4];
/** One transition has its lesson's own rows. Two in a row have one for each kind of control, both channels in it. */
function rowsOf(run) {
  if (run.legs.length === 1) return run.legs[0].lesson.plot;
  const titles = { fader: "Channel faders", high: "High EQs", mid: "Mid EQs", low: "Bass EQs", filter: "Filters" };
  return Object.keys(titles).filter((c) => run.laneKeys.some((k) => k.endsWith(`.${c}`))).map((c) => ({ title: titles[c], lanes: [[`out.${c}`, []], [`in.${c}`, DASH]].filter(([k]) => run.laneKeys.includes(k)) }));
}

function plotChain(beat) {
  const { run } = state;
  const { g, w, h, line, curve, text } = canvas();
  const several = run.legs.length > 1;
  const left = 8;
  const right = w - 8;
  const top = several ? 24 : 6;
  const bottom = h - 22;
  const rows = rowsOf(run);
  const rowH = (bottom - top) / rows.length;
  const x = (b) => left + (b / run.beats) * (right - left);
  for (const gap of run.gaps) {
    g.fillStyle = "#181b22";
    g.fillRect(x(gap.from), 4, x(gap.to) - x(gap.from), bottom - 4);
    text("In between", (x(gap.from) + x(gap.to)) / 2, 18, "#9ab", "center");
  }
  // Bars are numbered from the start of each transition, as the steps count them.
  for (const { lesson, start, end, index } of run.legs) {
    if (several) text(`${index ? "Second" : "First"}: ${lesson.name.toLowerCase()}`, (x(start) + x(end)) / 2, 18, "#cdd", "center");
    const every = (x(4) - x(0)) < 17 ? 4 : 1;
    for (let bar = 0; bar <= lesson.bars; bar++) {
      line(x(start + bar * 4), top, x(start + bar * 4), bottom, bar % 4 === 0 ? "#3a3f4c" : "#1d2027");
      if (bar < lesson.bars && bar % every === 0) text(String(bar + 1), every === 1 ? x(start + bar * 4 + 2) : x(start + bar * 4) + 3, h - 6, bar % 4 === 0 ? "#aab" : "#667", every === 1 ? "center" : "left");
    }
  }
  const { mine, before, live } = onShow();
  const mineLanes = live ? Object.fromEntries(Object.entries(state.lanes).map(([k, s]) => [k, s.map((p) => [p.beat, p.value])])) : mine?.lanes;
  rows.forEach((row, r) => {
    const y0 = top + r * rowH;
    const y = (v) => y0 + rowH - 8 - v * (rowH - 30); // clear of the row's title
    text(row.title, left + 4, y0 + 12, "#9aa");
    line(left, y0 + rowH, right, y0 + rowH, "#2c2f38");
    for (const [key, dash] of row.lanes) {
      g.setLineDash(dash);
      const example = [];
      for (let b = 0; b <= run.beats; b += 0.125) example.push([x(b), y(run.at(key, b))]);
      curve(example, EXAMPLE, 2.5);
      // A take, held between messages as the mixer holds its place.
      const trace = (samples, colour, width, end) => {
        if (!samples?.length) return;
        const points = [];
        let last = null;
        for (const [b, v] of samples) {
          const px = x(Math.max(0, Math.min(run.beats, b)));
          if (last !== null) points.push([px, y(last)]);
          points.push([px, y(v)]);
          last = v;
        }
        curve([...points, [x(end), y(last)]], colour, width);
      };
      trace(before?.lanes?.[key], BEFORE, 1.2, run.beats);
      trace(mineLanes?.[key], MINE, 2, live ? Math.min(run.beats, Math.max(0, beat ?? 0)) : run.beats);
    }
    g.setLineDash([]);
  });
  playhead(beat, x, top, bottom, { g, w, line, text });
}

// ---------------------------------------------------------------- results and takes

function renderSummary() {
  const box = $("summary");
  box.innerHTML = "";
  const take = shownTake();
  if (!take || !state.run) return;
  const sum = summaryOf(take);
  box.append(el("p", `Take ${takesOf(state.key).indexOf(take) + 1}: ${sum.headline}`, `headline ${sum.complete ? "complete" : ""}`));
  box.append(el("p", `${!sum.complete ? "To finish a take" : sum.worst ? "Work on next" : "Next"}: ${sum.focus}`, "focus"));
  for (const s of sum.sections) {
    if (s.title) {
      const head = el("h3", s.title);
      if (s.title !== "Changes") head.append(" ", el("span", s.complete ? "✓" : "not yet", s.complete ? "r0" : "r1"));
      box.append(head);
    }
    if (!s.stats.length) box.append(el("p", "Not played.", "note"));
    const table = el("table", undefined, "stats");
    for (const st of s.stats) {
      const rating = st.missing ? 2 : st.rating;
      const row = el("tr");
      row.append(el("th", st.label), el("td", st.value), el("td", `target: ${st.target}`, "dim"), el("td", st.missing ? "not done" : RATINGS[rating], `rating r${rating}`));
      table.append(row);
    }
    box.append(table);
  }
  if (sum.unseen?.length) box.append(el("p", `Not seen: ${sum.unseen.join(", ")}. A control only reports when it moves, so nudge it before a take and the page can check it.`, "note"));
  if (take.cal?.guess && state.run.usesFader) box.append(el("p", `The fader numbers assume the sound starts ${Math.round(take.cal.cutIn * 100)}% in from the end. If you listen through the mixer, show the scratch lessons page where it really starts.`, "note"));
}

/** How much nearer its target a number is than in the take before. */
function change(cell, before) {
  const was = before?.columns.find((c) => c.key === cell.key);
  const gained = was ? was.distance - cell.distance : NaN;
  if (!Number.isFinite(gained)) return "";
  const least = { ms: 8, beats: 0.25, "%": 3 }[cell.unit];
  if (!least || Math.abs(gained) < least) return "";
  const size = Math.abs(gained);
  const amount = cell.unit === "beats" ? `${Math.round(size * 4) / 4} beat${Math.round(size * 4) === 4 ? "" : "s"}` : cell.unit === "%" ? `${Math.round(size)}%` : `${Math.round(size)} ms`;
  return cell.unit === "%" ? `${amount} ${gained > 0 ? "more" : "less"} of it there` : `${amount} ${gained > 0 ? "closer" : "further"}`;
}

function renderTakes() {
  const mine = state.run ? takesOf(state.key) : [];
  $("takesEmpty").hidden = mine.length > 0;
  $("takesTable").hidden = mine.length === 0;
  $("forget").hidden = mine.length === 0;
  $("takesNote").textContent = takesNote;
  const body = $("takesBody");
  body.innerHTML = "";
  if (!mine.length) return;
  const sums = new Map(mine.map((t) => [t, summaryOf(t)]));
  // A take that missed a move has fewer numbers, so the columns come from every take.
  const cols = new Map(mine.flatMap((t) => sums.get(t).columns.map((c) => [c.key, c.label])));
  $("takesHead").replaceChildren(...["Take", "Tempo", isRoutine() ? "Deck" : "Decks", "Result", ...cols.values()].map((t) => el("th", t)));
  for (const take of [...mine].reverse()) {
    const sum = sums.get(take);
    const before = sums.get(previousOf(take));
    const row = el("tr", undefined, take.id === state.shownId ? "shown" : "");
    const pick = el("button", `Take ${mine.indexOf(take) + 1}`);
    pick.onclick = () => showTake(take.id);
    pick.disabled = !idle();
    const first = el("td");
    first.append(pick, el("div", new Date(take.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), "dim small"));
    row.append(first, el("td", `${take.bpm}`), el("td", isRoutine() ? `${take.deck}` : `${take.deck} → ${3 - take.deck}`), el("td", sum.complete ? "complete" : "not yet", sum.complete ? "r0" : "dim"));
    for (const key of cols.keys()) {
      const c = sum.columns.find((x) => x.key === key);
      const cell = el("td", c ? undefined : "–");
      if (c) {
        cell.append(el("div", c.value, `r${c.rating}`));
        const moved = change(c, before);
        if (moved) cell.append(el("div", moved, `small ${/closer|more/.test(moved) ? "better" : "worse"}`));
      }
      row.append(cell);
    }
    body.append(row);
  }
}
function showTake(id) {
  if (!idle()) return;
  state.shownId = id;
  renderSummary();
  renderTakes();
}

// ---------------------------------------------------------------- text and pickers

function render() {
  const busy = !idle();
  $("watch").disabled = busy;
  $("take").disabled = busy || !deckState;
  $("stop").disabled = !busy;
  for (const id of ["deckPick", "examplePick", "recipeText", "makeLesson"]) $(id).disabled = busy;
  $("tempo").disabled = busy || state.kind === "own";
  for (const b of document.querySelectorAll(".pick button, #takesTable button, #forget")) b.disabled = busy;
  const unseen = state.mode === "take" && isRoutine() && state.run.usesFader && crossfader() === null;
  const texts = isRoutine()
    ? { idle: "Watch the example, or take your turn.", demo: "Playing the example. The yellow marker is the record and the yellow block is the crossfader.", take: `Your turn: wait for the count-in, then play the parts one after another without stopping.${unseen ? " Move the crossfader once before the count-in ends, so the page can see it." : ""}` }
    : { idle: "Set the mixer as the steps say, then watch the example or take your turn.", demo: "Playing the example. The yellow marks move the faders and turn the knobs as the example does.", take: "Your turn. After the count-in, follow the yellow marks with your own faders and knobs." };
  $("now").textContent = texts[state.mode];
  $("midi").textContent = state.midi + state.mapNote;
}

const buttons = (box, items, current, go) => {
  box.replaceChildren(
    ...items.map(({ id, name }) => {
      const b = el("button", name);
      b.setAttribute("aria-pressed", String(id === current));
      b.onclick = () => go(id);
      return b;
    }),
  );
};
const options = (select, items, value) => {
  select.replaceChildren(...items.map(([v, text]) => Object.assign(el("option", text), { value: v })));
  select.value = value;
};

/** Everything on the page that changes with the lesson. */
function renderLesson() {
  const { run, kind } = state;
  const items = KINDS.find((k) => k.id === kind).items;
  buttons($("kindPick"), KINDS, kind, (id) => open(id));
  buttons($("lessonPick"), items.map((r) => ({ id: r.id, name: `${r.number} · ${r.name}` })), run?.id, (id) => open(kind, id));
  for (const e of document.querySelectorAll("[data-kind]")) e.hidden = !e.dataset.kind.split(" ").includes(kind);
  $("recipe").hidden = kind !== "own";
  $("run").hidden = !run;
  $("layout").classList.toggle("mixer", kind !== "routine");
  const title = run?.name ?? "From your own set";
  $("lessonName").textContent = title;
  document.title = `${title} · Put it together`;
  $("lessonBlurb").textContent = run?.blurb ?? "Practise a transition at the length and tempo you planned it.";
  if (!run) return;
  $("lessonNote").textContent = run.legs?.[0].lesson.note ?? "";
  $("deckLabel").textContent = isRoutine() ? "Deck" : "Decks";
  const first = run.legs?.length > 1 ? " first" : "";
  options($("deckPick"), isRoutine() ? [[1, "1 (left)"], [2, "2 (right)"]] : [[1, `1 goes out${first}, 2 comes in`], [2, `2 goes out${first}, 1 comes in`]], state.deck);
  options($("tempo"), kind === "own" ? [[state.bpm, `From the recipe · ${state.bpm}`]] : TEMPOS[kind], state.bpm);
  $("plot").style.height = `${isRoutine() ? 320 : rowsOf(run).length * ROW + (run.legs.length > 1 ? 46 : 28)}px`;
  const box = $("lessonSteps");
  box.innerHTML = "";
  let group = null;
  let list = null;
  for (const s of run.steps) {
    if (!list || (s.group ?? "") !== group) {
      group = s.group ?? "";
      if (group) box.append(el("h3", group));
      list = el("ol");
      box.append(list);
    }
    const li = el("li", s.text);
    li.append(" ", el("span", "", "stepStatus"));
    list.append(li);
  }
  stepStatusKey = "";
}

function show(run, key) {
  state.run = run;
  state.key = key;
  const mine = run ? takesOf(key) : [];
  state.shownId = mine.length ? mine[mine.length - 1].id : null;
  renderLesson();
  buildDeck();
  renderSummary();
  renderTakes();
  render();
}

/** Go to a lesson: open("chain", "blend-sweep"), or open("own", "technique=blend&bars=32&bpm=124"). */
function open(kind, id = "") {
  if (!idle()) return;
  const was = state.kind;
  state.kind = KINDS.some((k) => k.id === kind) ? kind : "routine";
  if (state.kind === "own") {
    const query = id || recipeToAddress(EXAMPLE_RECIPES[0].recipe);
    if (!id || was !== "own" || !$("recipeText").value) {
      const example = EXAMPLE_RECIPES.findIndex((e) => recipeToAddress(e.recipe) === query);
      $("recipeText").value = JSON.stringify(example === -1 ? recipeFromAddress(query) : EXAMPLE_RECIPES[example].recipe, null, 2);
      $("examplePick").value = example === -1 ? "" : String(example);
    }
    makeLesson(recipeFromAddress(query));
    history.replaceState(null, "", `#own?${query}`);
    return;
  }
  const list = KINDS.find((k) => k.id === state.kind).items;
  const run = (state.kind === "chain" ? chainById(id) : routineById(id)) ?? list[0];
  if (!TEMPOS[state.kind].some(([bpm]) => bpm === state.bpm)) state.bpm = TEMPOS[state.kind][0][0];
  history.replaceState(null, "", `#${state.kind}/${run.id}`);
  show(run, `${state.kind}:${run.id}`);
}

function makeLesson(recipe) {
  const made = lessonFromRecipe(recipe, TRANSITIONS, SHORTEST);
  recipeSays(made.problem ?? made.note, Boolean(made.problem), made.elsewhere);
  if (!made.lesson) return show(null, "");
  const { lesson } = made;
  state.bpm = made.bpm;
  const run = defineChain({ id: lesson.id, name: `${lesson.name}, ${lesson.bars} bars at ${made.bpm}`, blurb: lesson.blurb, legs: [lesson] });
  return show(run, `own:${lesson.id}`);
}
/** What came of a recipe; `elsewhere` is the lesson on the transition page to play instead. */
function recipeSays(text, problem, elsewhere = null) {
  $("recipeSays").textContent = text;
  if (elsewhere) {
    const { name, bars } = transitionById(elsewhere.id);
    const link = el("a", `Open the ${name.toLowerCase()} lesson, ${bars} bars at ${elsewhere.bpm} →`);
    link.href = `./transition.html#${elsewhere.id}?bpm=${elsewhere.bpm}`;
    $("recipeSays").append(" ", link);
  }
  $("recipeSays").className = problem ? "problem" : "";
}

const fromAddress = () => {
  const [, kind = "", id = ""] = location.hash.match(/^#(\w+)(?:[/?](.*))?$/) ?? [];
  open(kind, id);
};

// ---------------------------------------------------------------- MIDI

function onMidi(data, stamp) {
  const msg = messageOf(data);
  const owners = deckState?.handle(msg, performance.now()) ?? [];
  for (const deck of [1, 2]) if (msg.key === platterMessages[deck]) return onPlatter(deck, msg.value, stamp);
  for (const c of owners) recordControl(c.id, stamp);
  return undefined;
}

async function connectMidi() {
  if (!("requestMIDIAccess" in navigator)) {
    state.midi = "This browser has no Web MIDI. Open the page in Chrome to use your decks. The example still plays.";
    return render();
  }
  try {
    const access = await navigator.requestMIDIAccess({ sysex: false });
    const listen = () => {
      const inputs = [...access.inputs.values()];
      for (const input of inputs) input.onmidimessage = (e) => onMidi(e.data, e.timeStamp);
      state.midi = inputs.length ? `Listening to ${inputs.map((i) => i.name).join(", ")}.` : "No MIDI device found. Plug in the Rane One. The example still plays.";
      render();
    };
    access.onstatechange = listen;
    listen();
  } catch (err) {
    state.midi = `No access to your decks (${err.name}). The example still plays; "Your turn" needs Chrome with MIDI allowed.`;
    render();
  }
  return undefined;
}

async function loadMap() {
  try {
    const doc = await (await fetch("./rane-one-map.json")).json();
    for (const deck of [1, 2]) {
      const m = doc.controls.find((c) => c.id === `deck${deck}.platter`)?.messages.find((x) => x.type === "cc");
      if (m) platterMessages[deck] = m.key;
    }
    deckState = createDeckState(doc);
    buildDeck();
  } catch (err) {
    state.mapNote = ` The control map did not load, so there is no picture and "Your turn" is off (${err.message}).`;
  }
  render();
}

// ---------------------------------------------------------------- wiring

$("watch").onclick = () => start("demo");
$("take").onclick = () => start("take");
$("stop").onclick = stop;
$("tempo").onchange = (e) => {
  state.bpm = Number(e.target.value);
};
$("deckPick").onchange = (e) => {
  state.deck = Number(e.target.value);
  state.zeroTicks = counters[state.deck].position;
  buildDeck();
};
$("sound").onchange = (e) => {
  if (speakers) speakers.gain.value = e.target.checked ? 1 : 0;
};
$("handsSound").onchange = (e) => {
  if (!e.target.checked && state.mode === "take") setRecord(0, 0, 0);
};
$("examplePick").replaceChildren(...[...EXAMPLE_RECIPES.map((e, i) => [String(i), e.label]), ["", "Your own"]].map(([v, text]) => Object.assign(el("option", text), { value: v })));
$("examplePick").onchange = (e) => {
  if (e.target.value === "") return;
  const { recipe } = EXAMPLE_RECIPES[Number(e.target.value)];
  $("recipeText").value = JSON.stringify(recipe, null, 2);
  open("own", recipeToAddress(recipe));
};
$("recipeText").oninput = () => {
  $("examplePick").value = "";
};
$("makeLesson").onclick = () => {
  const { recipe, problem } = readRecipe($("recipeText").value);
  if (problem) {
    recipeSays(problem, true);
    show(null, "");
    return;
  }
  // Made from the pasted text, not the address, which would turn "16" into 16.
  makeLesson(recipe);
  history.replaceState(null, "", `#own?${recipeToAddress(recipe)}`);
};
$("forget").onclick = () => {
  const mine = takesOf(state.key);
  if (!idle() || !confirm(`Forget all ${mine.length} saved takes of this lesson? This cannot be undone.`)) return;
  takes = takes.filter((t) => t.lesson !== state.key);
  saveTakes();
  showTake(null);
};
window.addEventListener("hashchange", fromAddress);

/** For checking the page without the decks: feed it MIDI bytes and read what it made of them. */
window.__combo = {
  state,
  open,
  inject: (bytes, stamp = performance.now()) => onMidi(Uint8Array.from(bytes), stamp),
  beat: () => (ctx && !idle() ? beatHeardAt(performance.now()) : null),
  /** The performance.now() time at which a beat is heard, to stamp a message with. */
  timeOf: (beat) => performance.now() + (beat - beatHeardAt(performance.now())) * state.beatSec * 1000,
  run: () => state.run,
  control: (laneKey) => deckState.byId.get(controlFor(laneKey, state.deck)),
  takes: () => takes,
  summary: () => (shownTake() ? summaryOf(shownTake()) : null),
  targets: () => mirror?.check() ?? null,
  silent: () => (speakers ? speakers.gain.value === 0 : true),
  mixer: () => mixer && Object.fromEntries(Object.entries(mixer.channels).map(([role, c]) => [role, { gain: c.gain.gain.value, low: c.low.gain.value, high: c.high.gain.value, filter: `${c.filter.type} ${Math.round(c.filter.frequency.value)}` }])),
  // A hidden page may get no animation frames; this runs one by hand.
  tick: step,
};

fromAddress();
await loadMap();
connectMidi();
requestAnimationFrame(frame);
