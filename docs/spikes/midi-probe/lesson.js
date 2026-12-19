/* global window, document, navigator, performance, fetch, localStorage, confirm, AudioContext, AudioWorkletNode, requestAnimationFrame, devicePixelRatio */
import { PARTS, bbox, deckSvg } from "./layout.js";
import { makeAhh } from "./sample.js";
import { DEGREES_PER_SECOND_AT_33, RATINGS, TICKS_PER_DEGREE, babyScratch, createTickCounter, scoreAttempt, summarise } from "./scratch-engine.js";

/**
 * Lesson 1: the baby scratch.
 *
 * "Watch the example" plays the move on the picture of the deck, with sound.
 * "Your turn" counts you in, records what your hands do on the real platter,
 * draws it over the example, and shows the numbers for that take. Takes are
 * kept in this browser so they can be compared.
 *
 * Read-only towards the hardware: it listens to MIDI and never sends any.
 */

const lesson = babyScratch;
const COUNT_IN = 4;
const SVG_NS = "http://www.w3.org/2000/svg";
const $ = (id) => document.getElementById(id);

// What the mapping pass verified. rane-one-map.json overrides these when it loads.
const map = {
  platter: { 1: { channel: 1, number: 6 }, 2: { channel: 2, number: 6 } },
  crossfader: { channel: 16, number: 8 },
};

const state = {
  mode: "idle", // idle | demo | take
  deck: 1,
  bpm: 60,
  beatSec: 1,
  startCtx: 0, // audio-clock time of beat 0
  nextClick: 0,
  zeroTicks: 0, // platter position that counts as "where the record started"
  samples: [], // the take on show: [{ beat, deg }]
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

// ---------------------------------------------------------------- saved takes

const TAKES_KEY = "scratch-lesson-takes-v1";
const MAX_TAKES = 40;
let takes = [];
let takesNote = "";
try {
  const stored = JSON.parse(localStorage.getItem(TAKES_KEY));
  if (Array.isArray(stored)) takes = stored;
} catch {
  takesNote = "This browser would not open its saved takes, so the list starts empty.";
}

function saveTakes() {
  try {
    localStorage.setItem(TAKES_KEY, JSON.stringify(takes));
    takesNote = "";
  } catch {
    takesNote = "This browser would not save the takes. They will be gone when the page closes.";
  }
}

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
  state.result = take.result;
  state.compare = previousOf(take)?.trace ?? null;
  renderSummary();
  renderTakes();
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
  if (mode === "take") {
    state.samples = [];
    state.result = null;
    state.shownId = null;
    // Keep the last take at this tempo on the graph, faintly, to play against.
    state.compare = [...takes].reverse().find((t) => t.lesson === lesson.id && t.bpm === state.bpm)?.trace ?? null;
    state.zeroTicks = counters[state.deck].position;
    renderSummary();
    renderTakes();
  }
  renderControls();
}

function stop() {
  state.mode = "idle";
  if (scratchNode) setRecord(0, 0, 0);
  renderControls();
}

function finishTake() {
  const result = scoreAttempt(state.samples, lesson, state.beatSec * 1000);
  state.result = result;
  if (result.made.length >= 2) {
    const take = { id: Date.now(), at: new Date().toISOString(), lesson: lesson.id, deck: state.deck, bpm: state.bpm, result, trace: thin(state.samples) };
    takes.push(take);
    if (takes.length > MAX_TAKES) takes = takes.slice(-MAX_TAKES);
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
      // The engine renders what is due now; it reaches the speakers one output delay later, as the clicks do.
      const b = loopBeat((ctx.currentTime - state.startCtx) / state.beatSec);
      const playing = b >= 0 && b < lesson.beats;
      setRecord(playing ? lesson.position(b) : 0, playing ? lesson.velocity(b) / state.beatSec : 0, 1);
    } else if (!$("handsSound").checked) {
      setRecord(0, 0, 0);
    }
    if (state.mode === "take" && beat > lesson.beats + 0.35) finishTake();
  }
  drawDeck(beat);
  drawPlot(beat);
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- the deck picture

function buildDeck() {
  $("deck").innerHTML = deckSvg();
  const svg = $("deck").querySelector("svg");
  svg.setAttribute("viewBox", state.deck === 1 ? "88 84 768 612" : "596 84 774 612"); // one deck plus the mixer
  const platter = PARTS[`deck${state.deck}.platter`];
  for (const g of svg.querySelectorAll(".part")) {
    g.classList.toggle("focus", g.dataset.part === `deck${state.deck}.platter` || g.dataset.part === "mixer.crossfader");
  }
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
    fader: make("rect", { class: "faderNow", x: 0, y: xf.y - 2, width: 10, height: xf.h + 4, rx: 2, visibility: "hidden" }),
  };
}

function drawDeck(beat) {
  const { platter } = overlay;
  const b = beat === null ? null : loopBeat(beat);
  const exampleDeg = b === null || b >= lesson.beats ? 0 : lesson.position(b);
  overlay.example.setAttribute("transform", `rotate(${exampleDeg} ${platter.x} ${platter.y})`);
  const mineDeg = (counters[state.deck].position - state.zeroTicks) / TICKS_PER_DEGREE;
  overlay.mine.setAttribute("transform", `rotate(${mineDeg} ${platter.x} ${platter.y})`);
  if (state.crossfader !== null) {
    overlay.fader.setAttribute("x", overlay.xf.x + state.crossfader * overlay.xf.w - 5);
    overlay.fader.setAttribute("visibility", "visible");
  }
}

// ---------------------------------------------------------------- the notation

const plot = { lo: -25, hi: 95, padL: 46, padR: 12, padT: 14, lane: 34, padB: 22 };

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
  const bottom = h - plot.padB - plot.lane;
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
  }

  // Fader lane: open the whole way through.
  const laneY = h - plot.padB - plot.lane + 10;
  g.fillStyle = "#7d8494";
  g.textAlign = "right";
  g.fillText("fader", plot.padL - 6, laneY + 12);
  g.fillStyle = "rgba(255, 210, 77, 0.35)";
  g.fillRect(x(0), laneY, x(lesson.beats) - x(0), 16);
  g.fillStyle = "#ffd24d";
  g.textAlign = "left";
  g.fillText("open the whole time", x(0) + 6, laneY + 12);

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

function renderControls() {
  const running = state.mode !== "idle";
  $("watch").disabled = running;
  $("take").disabled = running;
  $("stop").disabled = !running;
  $("deckPick").disabled = running;
  $("tempo").disabled = running;
  $("now").textContent =
    state.mode === "demo"
      ? "Playing the example. Watch the yellow marker on the record and the yellow line below."
      : state.mode === "take"
        ? "Your turn: wait for the count-in, then start a push as each click sounds and start the pull halfway to the next."
        : "";
  $("midi").textContent = state.midi;
}

const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};

function renderSummary() {
  const box = $("summary");
  box.innerHTML = "";
  if (!state.result) return;
  const sum = summarise(state.result);
  const shown = takes.find((t) => t.id === state.shownId);
  const number = shown ? takes.indexOf(shown) + 1 : null;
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
  const body = $("takesBody");
  body.innerHTML = "";
  $("takesEmpty").hidden = takes.length > 0;
  $("takesTable").hidden = takes.length === 0;
  $("forget").hidden = takes.length === 0;
  $("takesNote").textContent = takesNote;
  const keys = ["landed", "timing", "evenness", "tempo", "stroke", "return"];
  for (let i = takes.length - 1; i >= 0; i--) {
    const take = takes[i];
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
  if (channel === map.crossfader.channel && data[1] === map.crossfader.number) state.crossfader = data[2] / 127;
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
  } catch {
    // Keep the built-in values.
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
};
$("tempo").onchange = (e) => {
  state.bpm = Number(e.target.value);
};
$("handsSound").onchange = async (e) => {
  if (e.target.checked) {
    await ensureAudio();
    state.zeroTicks = counters[state.deck].position;
  } else if (!demoSoundOn()) {
    setRecord(0, 0, 0);
  }
};

/** Test hook: feed a MIDI message through the same path a real one takes. */
window.__lesson = {
  state,
  inject: (bytes, stamp = performance.now()) => onMidi(Uint8Array.from(bytes), stamp),
  beat: () => (ctx && state.mode !== "idle" ? beatHeardAt(performance.now()) : null),
};

$("forget").onclick = () => {
  if (state.mode !== "idle" || !confirm(`Forget all ${takes.length} saved takes? This cannot be undone.`)) return;
  takes = [];
  saveTakes();
  state.samples = [];
  state.result = null;
  state.shownId = null;
  state.compare = null;
  renderSummary();
  renderTakes();
};

buildDeck();
renderControls();
renderTakes();
if (takes.length) showTake(takes[takes.length - 1].id);
requestAnimationFrame(frame);
loadMap();
connectMidi().then(renderControls);
