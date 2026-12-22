/* global window, document, navigator, performance, fetch, localStorage, location, history, confirm, AudioContext, AudioWorkletNode, requestAnimationFrame, devicePixelRatio */
import { createDeckState, messageOf } from "./deck-state.js";
import { mountMirror } from "./deck-mirror.js";
import { PARTS, bbox, deckSvg } from "./layout.js";
import { LESSONS, lessonById } from "./lessons.js";
import { makeAhh } from "./sample.js";
import { DEGREES_PER_SECOND_AT_33, RATINGS, TICKS_PER_DEGREE, createTickCounter, faderTimeline, isFaderOpen, scoreAttempt, statKeys, statLabel, summarise } from "./scratch-engine.js";

/**
 * The scratch lessons.
 *
 * Pick a lesson. "Watch the example" plays the move on the picture of the
 * deck, with sound. "Your turn" counts you in, records what your hands do on
 * the real platter (and the crossfader, in a lesson that uses it), draws it
 * over the example, and shows the numbers for that take. Takes are kept in
 * this browser, per lesson, so they can be compared.
 *
 * The lessons themselves are data, in lessons.js.
 *
 * The picture of the decks is the mirror (deck-mirror.js): knobs, faders and
 * switches sit where the real ones are, and whatever is touched lights up.
 * A step can set a target for a control, shown on the picture and ticked off
 * beside the step once it is met. The lesson draws its own platter markers
 * and the example's crossfader on top.
 *
 * Read-only towards the hardware: it listens to MIDI and never sends any.
 */

let lesson = lessonById(location.hash.slice(1)) ?? LESSONS[0];
const COUNT_IN = 4;
const SVG_NS = "http://www.w3.org/2000/svg";
const $ = (id) => document.getElementById(id);

// What the mapping pass verified. rane-one-map.json overrides these when it loads.
const map = {
  platter: { 1: { channel: 1, number: 6 }, 2: { channel: 2, number: 6 } },
  crossfader: { channel: 16, number: 8 },
};

// The deck as the unit reports it, for the mirror. Built once the map has loaded.
let deckState = null;
let mirror = null;
/** Parts whose scale the player turned round on the mapping page's picture. */
let flipped = new Set();
try {
  flipped = new Set(JSON.parse(localStorage.getItem("rane-one-live-flip-v1")) ?? []);
} catch {
  flipped = new Set();
}
/** The crossfader as drawn: 0 is the left end unless the player turned it round. */
const xfDrawn = (v) => (flipped.has("mixer.crossfader") ? 1 - v : v);

const state = {
  mode: "idle", // idle | demo | take
  deck: 1,
  bpm: 60,
  beatSec: 1,
  startCtx: 0, // audio-clock time of beat 0
  nextClick: 0,
  nextEdgeCycle: 0, // the example's fader cuts are scheduled on the audio clock up to here
  zeroTicks: 0, // platter position that counts as "where the record started"
  samples: [], // the take on show: [{ beat, deg }]
  faderSamples: [], // its crossfader: [{ beat, value }], value 0..1 left to right
  faderCal: null, // the cut-in the take on show was judged with
  result: null,
  shownId: null, // which saved take is on show
  compare: null, // the take before it at the same tempo, drawn faintly: [[beat, deg]]
  crossfader: null, // 0..1, once it has been moved
  midi: "Connecting…",
};
const counters = { 1: createTickCounter(), 2: createTickCounter() };

let ctx = null;
let scratchNode = null;
let overlay = null;

// ---------------------------------------------------------------- where the crossfader lets sound through

/**
 * The mixer's contour knob decides where along the crossfader a deck's sound
 * starts, and MIDI does not report it. Until the player shows the page, it
 * guesses 5% in from the end where the deck is silent: deck 1 is silent at
 * the right-hand end, deck 2 at the left. The page's own scratch sound uses
 * the same point, so the guess is right for anyone listening to the page.
 */
const CAL_KEY = "scratch-lesson-fader-v1";
const GUESS_CUT_IN = 0.05;
let cals = {};
try {
  cals = JSON.parse(localStorage.getItem(CAL_KEY)) ?? {};
} catch {
  cals = {};
}
const calFor = (deck) => cals[deck] ?? { closedEnd: deck === 1 ? 1 : 0, cutIn: GUESS_CUT_IN, guess: true };
const saveCals = () => {
  try {
    localStorage.setItem(CAL_KEY, JSON.stringify(cals));
  } catch {
    // Kept for this visit only.
  }
};
/** Whether this deck can be heard through the crossfader right now: true, false, or null before it has moved. */
const liveFaderOpen = () => (state.crossfader === null ? null : isFaderOpen(state.crossfader, calFor(state.deck)));

// ---------------------------------------------------------------- saved takes

const TAKES_KEY = "scratch-lesson-takes-v1";
const MAX_TAKES = 40; // per lesson
let takes = [];
let takesNote = "";
try {
  const stored = JSON.parse(localStorage.getItem(TAKES_KEY));
  if (Array.isArray(stored)) takes = stored;
} catch {
  takesNote = "This browser would not open its saved takes, so the list starts empty.";
}
// Takes from before there was more than one lesson are all baby scratches.
for (const t of takes) t.lesson ??= "baby";

function saveTakes() {
  try {
    localStorage.setItem(TAKES_KEY, JSON.stringify(takes));
    takesNote = "";
  } catch {
    takesNote = "This browser would not save the takes. They will be gone when the page closes.";
  }
}

const takesOf = (id) => takes.filter((t) => t.lesson === id);

/** One point per hundredth of a beat is plenty to redraw a take. */
function thin(samples) {
  const out = [];
  let bucket = null;
  for (const s of samples) {
    const b = Math.floor(s.beat * 100);
    if (b === bucket) continue;
    bucket = b;
    out.push([Math.round(s.beat * 1000) / 1000, Math.round(s.deg * 10) / 10]);
  }
  return out;
}

/** The take before this one in the same lesson at the same tempo. */
function previousOf(take) {
  const index = takes.indexOf(take);
  for (let i = index - 1; i >= 0; i--) {
    if (takes[i].lesson === take.lesson && takes[i].bpm === take.bpm) return takes[i];
  }
  return null;
}

function showTake(id) {
  const take = takes.find((t) => t.id === id);
  if (!take || state.mode !== "idle") return;
  state.shownId = id;
  state.samples = (take.trace ?? []).map(([beat, deg]) => ({ beat, deg }));
  state.faderSamples = (take.faderTrace ?? []).map(([beat, value]) => ({ beat, value }));
  state.faderCal = take.result.fader?.cal ?? null;
  state.result = take.result;
  state.compare = previousOf(take)?.trace ?? null;
  renderSummary();
  renderTakes();
}

function clearShown() {
  state.samples = [];
  state.faderSamples = [];
  state.faderCal = null;
  state.result = null;
  state.shownId = null;
  state.compare = null;
}

// ---------------------------------------------------------------- clock

/**
 * The audio-clock time of the sound leaving the speakers at a given moment.
 * Clicks are scheduled on the audio clock, so this is what puts a hand
 * movement and a click on the same timeline.
 */
function heardTime(perfMs) {
  const ts = ctx.getOutputTimestamp?.();
  if (ts && ts.performanceTime > 0) return ts.contextTime + (perfMs - ts.performanceTime) / 1000;
  return ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0) + (perfMs - performance.now()) / 1000;
}
const beatHeardAt = (perfMs) => (heardTime(perfMs) - state.startCtx) / state.beatSec;
const loopBeat = (beat) => (beat < 0 || state.mode !== "demo" ? beat : beat % lesson.beats);

// ---------------------------------------------------------------- audio

async function ensureAudio() {
  if (ctx) {
    await ctx.resume();
    return;
  }
  ctx = new AudioContext({ latencyHint: "interactive" });
  await ctx.audioWorklet.addModule("./scratch-worklet.js");
  scratchNode = new AudioWorkletNode(ctx, "scratch", { numberOfInputs: 0, outputChannelCount: [2] });
  scratchNode.connect(ctx.destination);
  scratchNode.port.postMessage({ sample: makeAhh(ctx.sampleRate) });
}

/** Tell the sound engine where the record is, in degrees from its start, and how fast it is moving. */
function setRecord(degrees, degreesPerSecond, gain) {
  scratchNode?.port.postMessage({
    position: (degrees / DEGREES_PER_SECOND_AT_33) * ctx.sampleRate,
    velocity: degreesPerSecond / DEGREES_PER_SECOND_AT_33,
    gain,
  });
}

/** Open (1) or shut (0) the sound engine's crossfader now, dropping any cuts scheduled for the example. */
function setGate(open) {
  scratchNode?.port.postMessage({ fader: open ? 1 : 0, clearFaderEvents: true });
}

/** The gate for the sound made from the player's hands: the real crossfader, in a lesson that uses it. */
const handsGate = () => !lesson.fader || liveFaderOpen() !== false;

/**
 * Schedule the example's fader cuts on the audio clock, a little ahead, so
 * they land exactly where the lesson puts them rather than on the next
 * screen refresh.
 */
function scheduleExampleFader() {
  if (!lesson.fader) return;
  const ahead = (ctx.currentTime + 0.3 - state.startCtx) / state.beatSec;
  const events = [];
  while (state.nextEdgeCycle * lesson.fader.cycle < ahead) {
    const c = state.nextEdgeCycle * lesson.fader.cycle;
    const inTake = state.mode !== "take" || c < lesson.beats;
    if (c >= 0 && inTake) {
      for (const [from, to] of lesson.fader.open) {
        events.push([state.startCtx + (c + from) * state.beatSec, 1], [state.startCtx + (c + to) * state.beatSec, 0]);
      }
    }
    state.nextEdgeCycle++;
  }
  if (events.length) scratchNode.port.postMessage({ faderEvents: events });
}

function click(beatIndex) {
  const t = state.startCtx + beatIndex * state.beatSec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = ((beatIndex % 4) + 4) % 4 === 0 ? 1600 : 1100;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.3, t + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + 0.06);
}

// ---------------------------------------------------------------- running a lesson

let exampleSounding = false;

async function start(mode) {
  try {
    await ensureAudio();
  } catch (err) {
    $("now").textContent = `Could not start audio: ${err}`;
    return;
  }
  state.mode = mode;
  state.beatSec = 60 / state.bpm;
  state.startCtx = ctx.currentTime + 0.15 + COUNT_IN * state.beatSec;
  state.nextClick = -COUNT_IN;
  state.nextEdgeCycle = 0;
  exampleSounding = false;
  if (mode === "take") {
    clearShown();
    // Keep the last take at this tempo on the graph, faintly, to play against.
    state.compare = [...takes].reverse().find((t) => t.lesson === lesson.id && t.bpm === state.bpm)?.trace ?? null;
    state.zeroTicks = counters[state.deck].position;
    if (lesson.fader) {
      state.faderCal = calFor(state.deck);
      // The crossfader only reports when it moves, so the take starts from wherever it was last seen.
      if (state.crossfader !== null) state.faderSamples.push({ beat: -COUNT_IN, value: state.crossfader });
    }
    renderSummary();
    renderTakes();
  }
  applyTargets();
  renderControls();
}

function stop() {
  state.mode = "idle";
  if (scratchNode) {
    setRecord(0, 0, 0);
    setGate(handsGate());
  }
  exampleSounding = false;
  applyTargets();
  renderControls();
}

function finishTake() {
  const fader = lesson.fader ? { samples: state.faderSamples, cal: state.faderCal } : null;
  const result = scoreAttempt(state.samples, lesson, state.beatSec * 1000, fader);
  state.result = result;
  if (result.made.length >= 2) {
    const take = { id: Date.now(), at: new Date().toISOString(), lesson: lesson.id, deck: state.deck, bpm: state.bpm, result, trace: thin(state.samples) };
    if (fader) take.faderTrace = state.faderSamples.map((s) => [Math.round(s.beat * 1000) / 1000, Math.round(s.value * 127) / 127]);
    takes.push(take);
    const mine = takesOf(lesson.id);
    if (mine.length > MAX_TAKES) {
      const drop = new Set(mine.slice(0, mine.length - MAX_TAKES));
      takes = takes.filter((t) => !drop.has(t));
    }
    saveTakes();
    state.shownId = take.id;
  }
  stop();
  renderSummary();
  renderTakes();
}

function onPlatter(ticks, stamp) {
  if (state.mode === "take" && ctx) {
    const beat = beatHeardAt(stamp);
    // Until the count-in ends, wherever the record rests is the starting point.
    if (beat < -0.1) state.zeroTicks = ticks;
    else if (beat <= lesson.beats + 0.3) state.samples.push({ beat, deg: (ticks - state.zeroTicks) / TICKS_PER_DEGREE });
  }
  if ($("handsSound").checked && scratchNode && !demoSoundOn()) setRecord((ticks - state.zeroTicks) / TICKS_PER_DEGREE, 0, 1);
}

function onCrossfader(value, stamp) {
  const wasOpen = liveFaderOpen();
  state.crossfader = value;
  if (state.mode === "take" && ctx && lesson.fader) {
    const beat = beatHeardAt(stamp);
    if (beat <= lesson.beats + 0.3) state.faderSamples.push({ beat, value });
  }
  if ($("handsSound").checked && scratchNode && !demoSoundOn() && wasOpen !== liveFaderOpen()) setGate(handsGate());
  renderFaderLive();
}

const demoSoundOn = () => (state.mode === "demo" && $("demoSound").checked) || (state.mode === "take" && $("exampleInTake").checked);

function frame() {
  let beat = null;
  if (state.mode !== "idle") {
    beat = beatHeardAt(performance.now());
    const last = state.mode === "take" ? lesson.beats : Infinity;
    while (state.startCtx + state.nextClick * state.beatSec < ctx.currentTime + 0.15) {
      if ($("metronome").checked && state.nextClick < last) click(state.nextClick);
      state.nextClick++;
    }
    if (demoSoundOn()) {
      if (!exampleSounding) {
        // Take over the gate from the hands: start from the example's fader and schedule its cuts.
        exampleSounding = true;
        scratchNode.port.postMessage({ fader: 1, clearFaderEvents: true });
        state.nextEdgeCycle = Math.max(0, Math.floor((ctx.currentTime - state.startCtx) / state.beatSec / (lesson.fader?.cycle ?? 1)));
      }
      scheduleExampleFader();
      // The engine renders what is due now; it reaches the speakers one output delay later, as the clicks do.
      const b = loopBeat((ctx.currentTime - state.startCtx) / state.beatSec);
      const playing = b >= 0 && b < lesson.beats;
      setRecord(playing ? lesson.position(b) : 0, playing ? lesson.velocity(b) / state.beatSec : 0, 1);
    } else {
      if (exampleSounding) {
        exampleSounding = false;
        setGate(handsGate());
      }
      if (!$("handsSound").checked) setRecord(0, 0, 0);
    }
    if (state.mode === "take" && beat > lesson.beats + 0.35) finishTake();
  }
  // The platters are shown by the lesson's own markers, so they are not lit as well.
  mirror?.draw((c) => c.cat !== "platter" && (c.held || performance.now() - c.lastAt < 350));
  drawDeck(beat);
  drawPlot(beat);
  renderStepStatus();
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- the deck picture

const partId = (name) => (name === "platter" ? `deck${state.deck}.platter` : name === "channelFader" ? `ch${state.deck}.fader` : name);

function buildDeck() {
  if (deckState) {
    mirror = mountMirror($("deck"), deckState, { flipped, platterMarks: false });
  } else {
    // Until the map has loaded: the plain picture, with the lesson's own live crossfader.
    $("deck").innerHTML = deckSvg();
  }
  $("xfZoom").hidden = true;
  const svg = $("deck").querySelector("svg");
  svg.setAttribute("viewBox", state.deck === 1 ? "88 84 768 612" : "596 84 774 612"); // one deck plus the mixer
  const platter = PARTS[`deck${state.deck}.platter`];
  const lit = new Set(lesson.highlight.map(partId));
  for (const g of svg.querySelectorAll(".part")) g.classList.toggle("focus", lit.has(g.dataset.part));
  const make = (tag, attrs) => {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.appendChild(el);
    return el;
  };
  // The arc the example sweeps, measured clockwise from 12 o'clock.
  const r = platter.r - 8;
  const a = (lesson.strokeDegrees * Math.PI) / 180;
  const marker = (cls) => make("line", { class: cls, x1: platter.x, y1: platter.y - 46, x2: platter.x, y2: platter.y - platter.r + 22 });
  const xf = bbox(PARTS["mixer.crossfader"]);
  overlay = {
    platter,
    xf,
    arc: make("path", { class: "sweep", d: `M ${platter.x} ${platter.y - r} A ${r} ${r} 0 0 1 ${platter.x + r * Math.sin(a)} ${platter.y - r * Math.cos(a)}` }),
    example: marker("marker example"),
    mine: marker("marker mine"),
    cutIn: lesson.fader ? make("line", { class: "cutIn", x1: 0, x2: 0, y1: xf.y - 6, y2: xf.y + xf.h + 6 }) : null,
    faderExample: lesson.fader ? make("rect", { class: "faderExample", x: 0, y: xf.y - 4, width: 10, height: xf.h + 8, rx: 2, opacity: 0.85 }) : null,
    fader: mirror ? null : make("rect", { class: "faderNow", x: 0, y: xf.y - 2, width: 10, height: xf.h + 4, rx: 2, visibility: "hidden" }),
    zoom: lesson.fader ? buildZoom() : null,
  };
  $("cutInKey").hidden = !lesson.fader;
  applyTargets();
}

// ---------------------------------------------------------------- step targets

/** The steps' targets for this lesson and deck, as the mirror takes them. */
function stepTargets() {
  const out = [];
  lesson.steps.forEach((step, index) => {
    for (const t of step.targets ?? []) {
      // "faderRest": open, just inside where the sound starts; "faderShut": at the silent end, inside the silent stretch.
      const cal = calFor(state.deck);
      const at = t.at === "faderRest" ? exampleFaderAt(1) : t.at === "faderShut" ? cal.closedEnd : t.at;
      // Shut is met anywhere in the silent stretch, the same rule as "Crossfader now: shut"; a hair less, so its edge does not count.
      const within = t.at === "faderShut" ? cal.cutIn * 0.99 : t.within;
      out.push({ index, part: partId(t.part), at, within, hint: t.hint });
    }
  });
  return out;
}

/** Show the targets on the picture while idle; hide them during the example and a take, where they would only flicker. */
function applyTargets() {
  if (!mirror) return;
  mirror.setTargets(state.mode === "idle" ? stepTargets().map(({ part, at, within }) => ({ part, at, within })) : [], performance.now());
  stepStatusKey = null;
}

let stepStatusKey = null;
/** Beside each step with a target: done, not yet (with what to do), or move it so the page can see it. */
function renderStepStatus() {
  const items = $("lessonSteps").children;
  const checks = mirror && state.mode === "idle" ? mirror.check() : [];
  const texts = lesson.steps.map(() => "");
  const classes = lesson.steps.map(() => "");
  for (const t of mirror && state.mode === "idle" ? stepTargets() : []) {
    const c = checks.find((x) => x.part === t.part);
    if (!c) continue;
    const [text, cls] = !c.known ? ["Move it a little so the page can see where it is.", "unknown"] : c.met ? ["✓ Ready.", "met"] : [t.hint, "wanted"];
    texts[t.index] = texts[t.index] ? `${texts[t.index]} ${text}` : text;
    classes[t.index] = classes[t.index] === "wanted" || cls === "wanted" ? "wanted" : classes[t.index] === "unknown" || cls === "unknown" ? "unknown" : "met";
  }
  const key = texts.join("|") + classes.join("|");
  if (key === stepStatusKey) return;
  stepStatusKey = key;
  texts.forEach((text, i) => {
    const span = items[i]?.querySelector(".stepStatus");
    if (!span) return;
    span.textContent = text;
    span.className = `stepStatus ${classes[i]}`;
  });
}

/**
 * The crossfader drawn large under the deck: the fader hand moves only a
 * little way, too little to follow on the whole picture.
 */
const ZOOM = { left: 30, right: 470, y: 38 };
const zoomX = (v) => ZOOM.left + v * (ZOOM.right - ZOOM.left);
function buildZoom() {
  const box = $("xfZoom");
  const cal = calFor(state.deck);
  const cut = xfDrawn(cal.closedEnd === 1 ? 1 - cal.cutIn : cal.cutIn);
  const silentEnd = xfDrawn(cal.closedEnd);
  const silentFrom = Math.min(zoomX(cut), zoomX(silentEnd));
  const silentTo = Math.max(zoomX(cut), zoomX(silentEnd));
  box.innerHTML =
    `<svg viewBox="0 0 500 70" role="img" aria-label="The crossfader, close up: where deck ${state.deck} is silent, where its sound starts, the example's fader and yours">` +
    `<text x="${ZOOM.left}" y="14">CROSSFADER, CLOSE UP</text>` +
    `<rect class="silent" x="${silentFrom}" y="${ZOOM.y - 14}" width="${silentTo - silentFrom}" height="28" rx="3"/>` +
    `<line class="slot" x1="${ZOOM.left}" y1="${ZOOM.y}" x2="${ZOOM.right}" y2="${ZOOM.y}"/>` +
    `<line class="cutIn" x1="${zoomX(cut)}" y1="${ZOOM.y - 18}" x2="${zoomX(cut)}" y2="${ZOOM.y + 18}"/>` +
    `<text x="${zoomX(cut)}" y="66" text-anchor="${silentEnd === 1 ? "end" : "start"}">deck ${state.deck} silent past here</text>` +
    `<rect class="faderExample" id="zoomExample" x="0" y="${ZOOM.y - 14}" width="12" height="28" rx="2" opacity="0.85"/>` +
    `<rect class="faderNow" id="zoomMine" x="0" y="${ZOOM.y - 11}" width="8" height="22" rx="2" visibility="hidden"/>` +
    `</svg>`;
  box.hidden = false;
  return { example: box.querySelector("#zoomExample"), mine: box.querySelector("#zoomMine") };
}

/** Where the example's fader hand rests when open: a little inside the point where the sound starts. */
function exampleFaderAt(openness) {
  const cal = calFor(state.deck);
  const open = cal.closedEnd === 1 ? 1 - cal.cutIn - 0.12 : cal.cutIn + 0.12;
  return cal.closedEnd + (open - cal.closedEnd) * openness;
}

/**
 * Where the deck picture draws crossfader value `v`. With the mirror, its own
 * cap travels the slot less the cap's length, so ask the mirror (it also turns
 * the value round); without it, the lesson's own cap uses the whole slot.
 */
function xfX(v) {
  const spot = mirror?.spot?.("mixer.crossfader", v);
  return spot ? spot.x : overlay.xf.x + xfDrawn(v) * overlay.xf.w;
}

function drawDeck(beat) {
  const { platter, xf } = overlay;
  const b = beat === null ? null : loopBeat(beat);
  const exampleDeg = b === null || b >= lesson.beats ? 0 : lesson.position(b);
  overlay.example.setAttribute("transform", `rotate(${exampleDeg} ${platter.x} ${platter.y})`);
  const mineDeg = (counters[state.deck].position - state.zeroTicks) / TICKS_PER_DEGREE;
  overlay.mine.setAttribute("transform", `rotate(${mineDeg} ${platter.x} ${platter.y})`);
  if (overlay.faderExample) {
    // A quick slide rather than a jump, so the eye can follow it.
    let openness = lesson.faderOpen(-1) ? 1 : 0; // where the fader rests before the first click
    if (b !== null && b >= 0 && b < lesson.beats) {
      openness = 0;
      for (let i = 0; i < 5; i++) openness += lesson.faderOpen(b - i * 0.01) ? 0.2 : 0;
    }
    overlay.faderExample.setAttribute("x", xfX(exampleFaderAt(openness)) - 5);
    overlay.zoom.example.setAttribute("x", zoomX(xfDrawn(exampleFaderAt(openness))) - 6);
    const cal = calFor(state.deck);
    const cx = xfX(cal.closedEnd === 1 ? 1 - cal.cutIn : cal.cutIn);
    overlay.cutIn.setAttribute("x1", cx);
    overlay.cutIn.setAttribute("x2", cx);
  }
  if (state.crossfader !== null) {
    overlay.fader?.setAttribute("x", xf.x + xfDrawn(state.crossfader) * xf.w - 5);
    overlay.fader?.setAttribute("visibility", "visible");
    if (overlay.zoom) {
      overlay.zoom.mine.setAttribute("x", zoomX(xfDrawn(state.crossfader)) - 4);
      overlay.zoom.mine.setAttribute("visibility", "visible");
    }
  }
}

// ---------------------------------------------------------------- the notation

const plot = { lo: -25, hi: 95, padL: 46, padR: 12, padT: 14, padB: 22 };
const laneHeight = () => (lesson.fader ? 50 : 34);

function drawPlot(beat) {
  const canvas = $("plot");
  const dpr = devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const g = canvas.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const top = plot.padT;
  const bottom = h - plot.padB - laneHeight();
  const x = (b) => plot.padL + (b / lesson.beats) * (w - plot.padL - plot.padR);
  const y = (deg) => bottom - ((deg - plot.lo) / (plot.hi - plot.lo)) * (bottom - top);
  g.font = "11px ui-monospace, Menlo, monospace";
  g.lineJoin = "round";

  // Beat grid: a click on every line.
  for (let b = 0; b <= lesson.beats; b++) {
    g.strokeStyle = b % 4 === 0 ? "#4a4f5c" : "#2a2d36";
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(x(b), top);
    g.lineTo(x(b), h - plot.padB);
    g.stroke();
    if (b < lesson.beats) {
      g.fillStyle = "#7d8494";
      g.textAlign = "center";
      g.fillText(String((b % 4) + 1), x(b), h - 7);
    }
  }
  g.textAlign = "right";
  for (const [deg, label] of [[0, "start"], [lesson.strokeDegrees, `${lesson.strokeDegrees}°`]]) {
    g.strokeStyle = "#2a2d36";
    g.beginPath();
    g.moveTo(plot.padL, y(deg));
    g.lineTo(w - plot.padR, y(deg));
    g.stroke();
    g.fillStyle = "#7d8494";
    g.fillText(label, plot.padL - 6, y(deg) + 4);
  }

  // The example.
  g.strokeStyle = "#ffd24d";
  g.lineWidth = 2;
  g.beginPath();
  for (let b = 0; b <= lesson.beats; b += 0.01) g[b === 0 ? "moveTo" : "lineTo"](x(b), y(lesson.position(b)));
  g.stroke();

  // The take before, faintly.
  if (state.compare?.length) {
    g.strokeStyle = "rgba(160, 170, 190, 0.45)";
    g.lineWidth = 1.5;
    g.beginPath();
    let pen = false;
    for (const [b, deg] of state.compare) {
      if (b < 0 || b > lesson.beats) continue;
      g[pen ? "lineTo" : "moveTo"](x(b), y(Math.max(plot.lo, Math.min(plot.hi, deg))));
      pen = true;
    }
    g.stroke();
  }

  // The take on show.
  if (state.samples.length) {
    g.strokeStyle = "#5fd0ff";
    g.lineWidth = 2;
    g.beginPath();
    let pen = false;
    for (const s of state.samples) {
      if (s.beat < 0 || s.beat > lesson.beats) continue;
      g[pen ? "lineTo" : "moveTo"](x(s.beat), y(Math.max(plot.lo, Math.min(plot.hi, s.deg))));
      pen = true;
    }
    g.stroke();
  }
  if (state.result) {
    g.fillStyle = "#5fd0ff";
    for (const t of state.result.made) {
      if (t.beat < 0 || t.beat > lesson.beats) continue;
      g.beginPath();
      g.arc(x(t.beat), y(Math.max(plot.lo, Math.min(plot.hi, t.deg))), 3.5, 0, Math.PI * 2);
      g.fill();
    }
    // Where a stroke broke into parts: a ring, so it is not taken for a turn.
    g.strokeStyle = "#5fd0ff";
    g.lineWidth = 1.5;
    for (const t of state.result.parts?.breaks ?? []) {
      if (t.beat < 0 || t.beat > lesson.beats) continue;
      g.beginPath();
      g.arc(x(t.beat), y(Math.max(plot.lo, Math.min(plot.hi, t.deg))), 5, 0, Math.PI * 2);
      g.stroke();
    }
  }

  // Fader lane.
  const laneY = h - plot.padB - laneHeight() + 10;
  g.fillStyle = "#7d8494";
  g.textAlign = "right";
  g.fillText("fader", plot.padL - 6, laneY + 12);
  if (!lesson.fader) {
    g.fillStyle = "rgba(255, 210, 77, 0.35)";
    g.fillRect(x(0), laneY, x(lesson.beats) - x(0), 16);
    g.fillStyle = "#ffd24d";
    g.textAlign = "left";
    g.fillText("open the whole time", x(0) + 6, laneY + 12);
  } else {
    // The example: solid where the fader is open, a gap where it is shut.
    g.fillStyle = "rgba(255, 210, 77, 0.55)";
    for (let c = 0; c < lesson.beats; c += lesson.fader.cycle) {
      for (const [from, to] of lesson.fader.open) g.fillRect(x(c + from), laneY, x(Math.min(lesson.beats, c + to)) - x(c + from), 14);
    }
    // The player's crossfader, the same way, judged with the cut-in the take used.
    const youY = laneY + 18;
    g.fillStyle = "#7d8494";
    g.fillText("you", plot.padL - 6, youY + 11);
    if (state.faderSamples.length) {
      const tl = faderTimeline(state.faderSamples, state.faderCal ?? calFor(state.deck));
      const end = state.mode === "take" && beat !== null ? Math.min(lesson.beats, beat) : lesson.beats;
      const edges = [0, ...tl.changes.map((c) => c.beat).filter((b) => b > 0 && b < end), end];
      g.fillStyle = "rgba(95, 208, 255, 0.75)";
      for (let i = 0; i + 1 < edges.length; i++) {
        if (tl.openAt((edges[i] + edges[i + 1]) / 2)) g.fillRect(x(edges[i]), youY, x(edges[i + 1]) - x(edges[i]), 14);
      }
    } else if (state.result || state.mode === "take") {
      g.fillStyle = "#7d8494";
      g.textAlign = "left";
      g.fillText(state.mode === "take" ? "move the crossfader and it shows here" : "no crossfader recorded", x(0) + 6, youY + 11);
    }
  }

  // Playhead and count-in.
  if (beat !== null) {
    if (beat < 0) {
      g.fillStyle = "#fff";
      g.font = "64px ui-monospace, Menlo, monospace";
      g.textAlign = "center";
      g.fillText(String(Math.min(COUNT_IN, Math.ceil(-beat))), w / 2, (top + bottom) / 2 + 22);
    } else {
      const b = loopBeat(beat);
      if (b <= lesson.beats) {
        g.strokeStyle = "#fff";
        g.lineWidth = 1.5;
        g.beginPath();
        g.moveTo(x(b), top);
        g.lineTo(x(b), h - plot.padB);
        g.stroke();
      }
    }
  }
}

// ---------------------------------------------------------------- text

const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};

function renderLesson() {
  document.title = lesson.title;
  $("lessonName").textContent = lesson.name;
  $("lessonBlurb").textContent = lesson.blurb;
  $("lessonSteps").replaceChildren(
    ...lesson.steps.map((s) => {
      const li = el("li", typeof s === "string" ? s : s.text);
      if (typeof s !== "string" && s.targets?.length) li.append(" ", el("span", "", "stepStatus"));
      return li;
    }),
  );
  stepStatusKey = null;
  const pick = $("lessonPick");
  pick.replaceChildren(
    ...LESSONS.map((l) => {
      const b = el("button", `${l.number} · ${l.name}`);
      b.setAttribute("aria-pressed", String(l === lesson));
      b.onclick = () => pickLesson(l.id);
      return b;
    }),
  );
  $("faderSetup").hidden = !lesson.fader;
  $("breakKey").hidden = !lesson.strokeParts;
  renderCal();
}

function pickLesson(id) {
  const next = lessonById(id);
  if (!next || state.mode !== "idle") return;
  lesson = next;
  if (location.hash.slice(1) !== id) history.replaceState(null, "", `#${id}`);
  clearShown();
  renderLesson();
  buildDeck();
  renderSummary();
  renderTakes();
  const mine = takesOf(lesson.id);
  if (mine.length) showTake(mine[mine.length - 1].id);
  if (scratchNode) setGate(handsGate());
  renderControls();
}

// The end as the player sees it on the picture, which follows a crossfader turned round on the mapping page.
const endName = (cal) => (xfDrawn(cal.closedEnd) === 1 ? "right-hand" : "left-hand");

function renderCal() {
  if (!lesson.fader) return;
  const cal = calFor(state.deck);
  const pct = Math.round(cal.cutIn * 100);
  $("calStatus").textContent = cal.guess
    ? `Deck ${state.deck}: using a guess, that the sound starts ${pct}% in from the ${endName(cal)} end. This page's own scratch sound starts there too.`
    : `Deck ${state.deck}: you showed the page that the sound starts ${pct}% in from the ${endName(cal)} end${cal.at ? ` (${new Date(cal.at).toLocaleDateString()})` : ""}.`;
  $("guessCut").hidden = cal.guess;
  if (overlay?.zoom) overlay.zoom = buildZoom(); // the silent stretch follows the cut-in
  applyTargets(); // and so does where the crossfader should rest
  renderFaderLive();
}

function renderFaderLive() {
  if (!lesson.fader) return;
  const open = liveFaderOpen();
  $("faderLive").textContent = open === null ? "Move the crossfader once so the page can see it." : `Crossfader now: ${open ? "open" : "shut"} for deck ${state.deck}.`;
  $("setCut").disabled = state.crossfader === null || state.mode !== "idle";
}

function renderControls() {
  const running = state.mode !== "idle";
  $("watch").disabled = running;
  $("take").disabled = running;
  $("stop").disabled = !running;
  $("deckPick").disabled = running;
  $("tempo").disabled = running;
  for (const b of $("lessonPick").querySelectorAll("button")) b.disabled = running;
  let now = state.mode === "demo" ? lesson.demoText : state.mode === "take" ? lesson.takeText : "";
  if (state.mode === "take" && lesson.fader && state.crossfader === null) now += " Move the crossfader once before the count-in ends, so the page can see it.";
  $("now").textContent = now;
  $("midi").textContent = state.midi + (state.mapNote ?? "");
  renderFaderLive();
}

function renderSummary() {
  const box = $("summary");
  box.innerHTML = "";
  if (!state.result) return;
  const sum = summarise(state.result);
  const shown = takes.find((t) => t.id === state.shownId);
  const number = shown ? takesOf(shown.lesson).indexOf(shown) + 1 : null;
  box.appendChild(el("p", `${number ? `Take ${number}: ` : ""}${sum.headline}`, `headline ${sum.complete ? "complete" : ""}`));
  if (sum.stats.length) {
    const table = el("table", undefined, "stats");
    for (const st of sum.stats) {
      const row = el("tr");
      row.append(el("th", st.label), el("td", st.value), el("td", `target: ${st.target}`, "dim"), el("td", RATINGS[st.rating], `rating r${st.rating}`));
      table.appendChild(row);
    }
    box.appendChild(table);
  }
  box.appendChild(el("p", `${sum.complete ? "Work on next" : "To finish a take"}: ${sum.focus}`, "focus"));
  if (sum.note) box.appendChild(el("p", sum.note, "note"));
  const cal = state.result.fader?.cal;
  if (cal?.guess) box.appendChild(el("p", `The fader numbers assume the sound starts ${Math.round(cal.cutIn * 100)}% in from the end. If you listen through the mixer, show the page where it really starts (above).`, "note"));
}

/** How much nearer its target a number is than in the take before: "36 ms closer". */
function change(stat, before) {
  const was = before?.stats.find((x) => x.key === stat.key);
  if (!was || !stat.unit || stat.key === "tempo") return "";
  const gained = was.distance - stat.distance;
  if (Math.abs(gained) < (stat.unit === "ms" ? 8 : 3)) return "";
  return `${Math.round(Math.abs(gained))}${stat.unit === "°" ? "°" : ` ${stat.unit}`} ${gained > 0 ? "closer" : "further"}`;
}


function renderTakes() {
  const mine = takesOf(lesson.id);
  const keys = statKeys(lesson);
  const label = (k) => statLabel(lesson, k);
  $("takesHead").replaceChildren(...["Take", "Tempo", "Result", ...keys.map(label)].map((t) => el("th", t)));
  const body = $("takesBody");
  body.innerHTML = "";
  $("takesEmpty").hidden = mine.length > 0;
  $("takesTable").hidden = mine.length === 0;
  $("forget").hidden = mine.length === 0;
  $("takesNote").textContent = takesNote;
  for (let i = mine.length - 1; i >= 0; i--) {
    const take = mine[i];
    const sum = summarise(take.result);
    const prev = previousOf(take);
    const before = prev ? summarise(prev.result) : null;
    const row = el("tr", undefined, take.id === state.shownId ? "shown" : "");
    const pick = el("button", `Take ${i + 1}`, "pick");
    pick.onclick = () => showTake(take.id);
    const first = el("td");
    first.append(pick, el("div", take.at ? new Date(take.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "earlier", "dim small"));
    row.append(first, el("td", `${take.bpm}`), el("td", sum.complete ? "complete" : "not yet", sum.complete ? "rating r0" : "dim"));
    for (const key of keys) {
      const st = sum.stats.find((x) => x.key === key);
      const cell = el("td");
      if (st) {
        cell.append(el("div", st.value, `r${st.rating}`));
        const moved = change(st, before);
        if (moved) cell.append(el("div", moved, `small ${moved.endsWith("closer") ? "better" : "worse"}`));
      } else cell.textContent = "–";
      row.appendChild(cell);
    }
    body.appendChild(row);
  }
}

// ---------------------------------------------------------------- MIDI

function onMidi(data, stamp) {
  // Everything goes to the mirror first, buttons (notes) included.
  deckState?.handle(messageOf(data), performance.now());
  if ((data[0] & 0xf0) !== 0xb0) return;
  const channel = (data[0] & 0x0f) + 1;
  for (const deck of [1, 2]) {
    const m = map.platter[deck];
    if (channel === m.channel && data[1] === m.number) {
      const ticks = counters[deck].push(data[2]);
      if (deck === state.deck) onPlatter(ticks, stamp);
      return;
    }
  }
  if (channel === map.crossfader.channel && data[1] === map.crossfader.number) onCrossfader(data[2] / 127, stamp);
}

async function connectMidi() {
  if (!("requestMIDIAccess" in navigator)) {
    state.midi = "This browser has no Web MIDI. Open the page in Chrome to use your decks. The example still plays.";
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
    state.midi = `No access to your decks (${err.name}). The example still plays; "Your turn" needs Chrome with MIDI allowed.`;
  }
}

async function loadMap() {
  try {
    const doc = await (await fetch("./rane-one-map.json")).json();
    const cc = (id) => doc.controls.find((c) => c.id === id)?.messages.find((m) => m.type === "cc");
    for (const deck of [1, 2]) {
      const m = cc(`deck${deck}.platter`);
      if (m) map.platter[deck] = { channel: m.channel, number: m.number };
    }
    const xf = cc("mixer.crossfader");
    if (xf) map.crossfader = { channel: xf.channel, number: xf.number };
    deckState = createDeckState(doc);
    buildDeck();
  } catch (err) {
    // Keep the built-in values and the plain picture.
    state.mapNote = ` The control map did not load, so the picture does not follow the controls (${err.message}).`;
  }
}

// ---------------------------------------------------------------- wiring

$("watch").onclick = () => start("demo");
$("take").onclick = () => start("take");
$("stop").onclick = stop;
$("deckPick").onchange = (e) => {
  state.deck = Number(e.target.value);
  state.zeroTicks = counters[state.deck].position;
  buildDeck();
  renderCal();
  if (scratchNode) setGate(handsGate());
};
$("tempo").onchange = (e) => {
  state.bpm = Number(e.target.value);
};
$("handsSound").onchange = async (e) => {
  if (e.target.checked) {
    await ensureAudio();
    state.zeroTicks = counters[state.deck].position;
    if (!demoSoundOn()) setGate(handsGate());
  } else if (!demoSoundOn()) {
    setRecord(0, 0, 0);
  }
};
$("setCut").onclick = () => {
  if (state.crossfader === null || state.mode !== "idle") return;
  // With any contour the deck is silent only near one end, so the nearer end is the silent one.
  const closedEnd = state.crossfader >= 0.5 ? 1 : 0;
  cals[state.deck] = { closedEnd, cutIn: closedEnd === 1 ? 1 - state.crossfader : state.crossfader, at: new Date().toISOString() };
  saveCals();
  renderCal();
  if (scratchNode && !demoSoundOn()) setGate(handsGate());
};
$("guessCut").onclick = () => {
  delete cals[state.deck];
  saveCals();
  renderCal();
  if (scratchNode && !demoSoundOn()) setGate(handsGate());
};
window.addEventListener("hashchange", () => pickLesson(location.hash.slice(1)));

/** Test hook: feed a MIDI message through the same path a real one takes, and switch lessons. */
window.__lesson = {
  state,
  inject: (bytes, stamp = performance.now()) => onMidi(Uint8Array.from(bytes), stamp),
  beat: () => (ctx && state.mode !== "idle" ? beatHeardAt(performance.now()) : null),
  pick: (id) => pickLesson(id),
  lesson: () => lesson.id,
  cal: () => calFor(state.deck),
  takes: () => takes,
  targets: () => mirror?.check() ?? null,
};

$("forget").onclick = () => {
  const mine = takesOf(lesson.id);
  if (state.mode !== "idle" || !confirm(`Forget all ${mine.length} saved takes of the ${lesson.name.toLowerCase()}? This cannot be undone.`)) return;
  takes = takes.filter((t) => t.lesson !== lesson.id);
  saveTakes();
  clearShown();
  renderSummary();
  renderTakes();
};

renderLesson();
buildDeck();
renderControls();
renderTakes();
{
  const mine = takesOf(lesson.id);
  if (mine.length) showTake(mine[mine.length - 1].id);
}
requestAnimationFrame(frame);
loadMap();
connectMidi().then(renderControls);
