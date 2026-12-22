/* global window, document, navigator, performance, fetch, localStorage, location, confirm, AudioContext, requestAnimationFrame, devicePixelRatio */
import { createDeckState, messageOf } from "./deck-state.js";
import { mountMirror } from "./deck-mirror.js";
import { PARTS } from "./layout.js";
import { eqDb, faderGain, filterSetting, makeLoop } from "./loops.js";
import { EQ_CENTRE, RATINGS, controlFor, scoreTransition, summariseTransition } from "./transition-engine.js";
import { TRANSITIONS, transitionById } from "./transitions.js";

/**
 * The transition lessons: one per FlowGraph transition recipe.
 *
 * "Watch the example" plays two tracks made in this page and does the
 * recipe's moves on the picture of the mixer, bar by bar. "Your turn" counts
 * you in and records what your channel faders and knobs do over the bars;
 * the same two tracks play through your moves, so you hear the blend you
 * make. Each take is scored against the example and kept in this browser.
 *
 * The lessons are data, in transitions.js; the scoring is transition-engine.js.
 *
 * Read-only towards the hardware: it listens to MIDI and never sends any.
 */

let lesson = transitionById(location.hash.slice(1)) ?? TRANSITIONS[0];
const COUNT_IN = 4;
const SVG_NS = "http://www.w3.org/2000/svg";
const TAKES_KEY = "transition-lesson-takes-v1";
const MAX_TAKES = 40; // per lesson
const FLIP_KEY = "rane-one-live-flip-v1"; // the live check's record of parts drawn the other way round
const GUIDE_WITHIN = { fader: 0.12, low: 0.08, mid: 0.08, high: 0.08, filter: 0.08 }; // how near the moving example counts as on it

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
  outChannel: 1,
  beatSec: 0.6,
  startCtx: 0,
  nextClick: 0,
  lanes: {}, // laneKey -> [{ beat, value }] during a take
  result: null,
  shownId: null,
  compare: null, // the take before at this tempo, drawn faintly
  midi: "Connecting to MIDI…",
  mapNote: "",
};

let deckState = null;
let mirror = null;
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

// ---------------------------------------------------------------- the clock

let ctx = null;
let mixer = null;

/** When a performance.now() time is heard, on the audio clock: a fader move and the music on one timeline. */
function heardTime(perfMs) {
  const ts = ctx.getOutputTimestamp?.();
  if (ts && ts.performanceTime > 0) return ts.contextTime + (perfMs - ts.performanceTime) / 1000;
  return ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0) + (perfMs - performance.now()) / 1000;
}
const beatHeardAt = (perfMs) => (heardTime(perfMs) - state.startCtx) / state.beatSec;

// ---------------------------------------------------------------- audio

async function ensureAudio() {
  if (!ctx) ctx = new AudioContext({ latencyHint: "interactive" });
  await ctx.resume();
}

/**
 * Both tracks, each through a bass shelf, a treble shelf, a filter and a
 * channel gain, into one output.
 * Started a bar before bar 1, so the outgoing track is already playing
 * through the count-in.
 */
function startMusic() {
  stopMusic();
  const master = ctx.createGain();
  master.gain.value = $("music").checked ? 0.8 : 0;
  master.connect(ctx.destination);
  const channels = {};
  for (const role of ["out", "in"]) {
    const data = makeLoop(ctx.sampleRate, state.bpm, role);
    const buffer = ctx.createBuffer(1, data.length, ctx.sampleRate);
    buffer.copyToChannel(data, 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const low = ctx.createBiquadFilter();
    low.type = "lowshelf";
    low.frequency.value = 220;
    const high = ctx.createBiquadFilter();
    high.type = "highshelf";
    high.frequency.value = 3000;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 20000;
    filter.Q.value = 1;
    const gain = ctx.createGain();
    gain.gain.value = 0;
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
  const c = deckState?.byId.get(controlFor(laneKey, state.outChannel));
  if (!c) return null;
  const v = c.now ?? c.remembered;
  return v === null ? null : v / c.top;
}

/**
 * Set the page's mixer to the example (in the example) or to the real mixer
 * (in a take). A control the lesson does not use rests at the middle in the
 * example, and follows the mixer in a take.
 */
function mixTo(beat) {
  if (!mixer) return;
  mixer.master.gain.setTargetAtTime($("music").checked ? 0.8 : 0, ctx.currentTime, 0.02);
  for (const role of ["out", "in"]) {
    const place = (control) => {
      const key = `${role}.${control}`;
      const used = lesson.laneKeys.includes(key);
      if (state.mode === "demo") return used ? lesson.at(key, Math.max(0, beat)) : EQ_CENTRE;
      return livePlace(key) ?? (used ? lesson.startAt(key) : EQ_CENTRE);
    };
    const ch = mixer.channels[role];
    ch.gain.gain.setTargetAtTime(faderGain(place("fader")), ctx.currentTime, 0.015);
    ch.low.gain.setTargetAtTime(eqDb(place("low"), EQ_CENTRE), ctx.currentTime, 0.015);
    ch.high.gain.setTargetAtTime(eqDb(place("high"), EQ_CENTRE), ctx.currentTime, 0.015);
    const f = filterSetting(place("filter"), EQ_CENTRE);
    if (ch.filter.type !== f.type) {
      // Jump to the new type's frequency: gliding there from the old type's would cut the track out on the way.
      ch.filter.type = f.type;
      ch.filter.frequency.cancelScheduledValues(ctx.currentTime);
      ch.filter.frequency.setValueAtTime(f.frequency, ctx.currentTime);
    } else ch.filter.frequency.setTargetAtTime(f.frequency, ctx.currentTime, 0.015);
  }
}

function click(beatIndex) {
  const t = state.startCtx + beatIndex * state.beatSec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = ((beatIndex % 4) + 4) % 4 === 0 ? 1600 : 1100;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.25, t + 0.002);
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
  state.startCtx = ctx.currentTime + 0.2 + COUNT_IN * state.beatSec;
  state.nextClick = -COUNT_IN;
  if (mode === "take") {
    state.result = null;
    state.shownId = null;
    state.compare = previousAt(state.bpm)?.lanes ?? null;
    // The mixer only reports what moves, so each lane starts from where its control was last seen.
    state.lanes = {};
    for (const key of lesson.laneKeys) {
      const v = livePlace(key);
      state.lanes[key] = v === null ? [] : [{ beat: -COUNT_IN, value: v, seed: true }];
    }
    renderSummary();
    renderTakes();
  }
  startMusic();
  applyTargets(null);
  renderControls();
}

function stop() {
  state.mode = "idle";
  stopMusic();
  applyTargets(null);
  renderControls();
}

const round3 = (x) => Math.round(x * 1000) / 1000;

function finishTake() {
  const result = scoreTransition(state.lanes, lesson, state.bpm);
  state.result = result;
  const lanes = {};
  for (const [key, samples] of Object.entries(state.lanes)) lanes[key] = samples.map((s) => [round3(s.beat), round3(s.value)]);
  const take = { id: Date.now(), at: new Date().toISOString(), lesson: lesson.id, bpm: state.bpm, outChannel: state.outChannel, result, lanes };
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

/** A control moved: keep it if it is one of this lesson's lanes and a take is running. */
function record(controlId, stamp) {
  if (state.mode !== "take" || !ctx) return;
  for (const key of lesson.laneKeys) {
    if (controlFor(key, state.outChannel) !== controlId) continue;
    const c = deckState.byId.get(controlId);
    const beat = beatHeardAt(stamp);
    if (beat <= lesson.beats + 0.3) state.lanes[key].push({ beat, value: c.now / c.top });
  }
}

/** Bar and beat, counting from 1, and which step the example is on. */
function whereIn(beat) {
  if (beat < 0) return { text: `Count-in ${Math.floor(beat) + COUNT_IN + 1}`, doing: "" };
  if (beat >= lesson.beats) return { text: "Done", doing: "" };
  const bar = Math.floor(beat / 4) + 1;
  const moving = lesson.moves.filter((m) => beat >= m.from - 1 && beat <= m.to + 0.5).map((m) => m.label.toLowerCase());
  return { text: `Bar ${bar} of ${lesson.bars} · beat ${Math.floor(beat % 4) + 1}`, doing: moving.length ? `now: ${[...new Set(moving)].join(", ")}` : "" };
}

/** One screen refresh: clicks, the page's mixer, the end of a take, and the drawing. */
function step() {
  let beat = null;
  if (state.mode !== "idle") {
    beat = beatHeardAt(performance.now());
    while (state.startCtx + state.nextClick * state.beatSec < ctx.currentTime + 0.15) {
      const inCountIn = state.nextClick < 0;
      const inLesson = state.nextClick < lesson.beats;
      if (inLesson && ((inCountIn && $("metronome").checked) || (!inCountIn && $("clickThrough").checked))) click(state.nextClick);
      state.nextClick++;
    }
    // The page's mixer follows what is due now; it reaches the speakers one output delay later, as the clicks do.
    mixTo((ctx.currentTime - state.startCtx) / state.beatSec);
    if (state.mode === "demo" && beat > lesson.beats + 1) stop();
    else if (state.mode === "take" && beat > lesson.beats + 0.35) finishTake();
  }
  applyTargets(beat);
  mirror?.draw((c) => c.held || performance.now() - c.lastAt < 350);
  renderClock(beat);
  drawPlot(beat);
  renderStepStatus();
}
function frame() {
  step();
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- the picture

/** A part named in the lesson ("out.fader" or a mixer part) as the picture's part id. */
const partOf = (name) => (/^(out|in)\./.test(name) ? controlFor(name, state.outChannel) : name);

let roleTags = [];
function buildDeck() {
  if (!deckState) return;
  mirror = mountMirror($("deck"), deckState, { flipped });
  const svg = $("deck").querySelector("svg");
  svg.setAttribute("viewBox", "596 92 262 600"); // the mixer
  const lit = new Set(lesson.highlight.map(partOf));
  for (const g of svg.querySelectorAll(".part")) g.classList.toggle("focus", lit.has(g.dataset.part));
  // Name the two channels on the picture: which is going out and which is coming in.
  roleTags = [];
  for (const role of ["out", "in"]) {
    const fader = PARTS[controlFor(`${role}.fader`, state.outChannel)];
    const t = document.createElementNS(SVG_NS, "text");
    t.setAttribute("class", `roleTag ${role}`);
    t.setAttribute("x", fader.x);
    t.setAttribute("y", 108);
    t.textContent = role === "out" ? "GOING OUT" : "COMING IN";
    svg.appendChild(t);
    roleTags.push(t);
  }
  applyTargets(null);
}

/** The steps' resting targets, as the mirror takes them. */
function stepTargets() {
  const out = [];
  lesson.steps.forEach((step, index) => {
    for (const t of step.targets ?? []) out.push({ index, part: partOf(t.lane ?? t.part), at: t.at, within: t.within, hint: t.hint });
  });
  return out;
}

let shownTargets = "";
/**
 * Idle: where each control should rest before starting. In the example and
 * (unless turned off) in a take: where the example has each moving control on
 * this beat, so the yellow mark slides and turns as the example does.
 */
function applyTargets(beat) {
  if (!mirror) return;
  let targets = [];
  if (state.mode === "idle") targets = stepTargets().map(({ part, at, within }) => ({ part, at, within }));
  else if (beat !== null && (state.mode === "demo" || $("guide").checked)) {
    const b = Math.min(lesson.beats, Math.max(0, beat));
    targets = lesson.laneKeys.map((key) => ({ part: partOf(key), at: lesson.at(key, b), within: GUIDE_WITHIN[key.split(".")[1]] ?? 0.1 }));
  }
  const key = JSON.stringify(targets);
  if (key === shownTargets) return;
  shownTargets = key;
  mirror.setTargets(targets, performance.now());
}

let stepStatusKey = null;
function renderStepStatus() {
  const items = $("lessonSteps").children;
  const idle = state.mode === "idle";
  const checks = mirror && idle ? mirror.check() : [];
  const texts = lesson.steps.map(() => "");
  const classes = lesson.steps.map(() => "");
  for (const t of mirror && idle ? stepTargets() : []) {
    const c = checks.find((x) => x.part === t.part);
    if (!c) continue;
    const [text, cls] = !c.known ? ["Move it a little so the page can see where it is.", "unknown"] : c.met ? ["✓ Ready.", "met"] : [t.hint, "wanted"];
    const rank = (x) => ["", "met", "unknown", "wanted"].indexOf(x);
    // "Ready" only once every control in the step is; until then, only what is left to do.
    if (cls === "met") {
      if (!classes[t.index]) texts[t.index] = text;
    } else if (classes[t.index] === "met" || !classes[t.index]) texts[t.index] = text;
    else if (!texts[t.index].includes(text)) texts[t.index] = `${texts[t.index]} ${text}`;
    classes[t.index] = rank(cls) > rank(classes[t.index]) ? cls : classes[t.index];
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
  // The step the example is on, while it plays.
  const items = $("lessonSteps").children;
  const current = beat === null || beat < 0 || beat >= lesson.beats ? -1 : lesson.stepAt(beat);
  for (let i = 0; i < items.length; i++) items[i].classList.toggle("current", i === current);
}

// ---------------------------------------------------------------- the graph

const ROW_HEIGHT = 103; // the graph grows with the lesson's rows
function drawPlot(beat) {
  const canvas = $("plot");
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * devicePixelRatio)) {
    canvas.width = Math.round(w * devicePixelRatio);
    canvas.height = Math.round(h * devicePixelRatio);
  }
  const g = canvas.getContext("2d");
  g.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  g.clearRect(0, 0, w, h);
  const left = 8;
  const right = w - 8;
  const top = 6;
  const bottom = h - 22;
  const rows = lesson.plot;
  const rowH = (bottom - top) / rows.length;
  const x = (b) => left + (b / lesson.beats) * (right - left);

  // Bars: a line at every bar, stronger every four (a phrase), numbered below.
  g.font = "11px -apple-system, Helvetica, Arial, sans-serif";
  g.textAlign = "center";
  for (let bar = 0; bar <= lesson.bars; bar++) {
    g.strokeStyle = bar % 4 === 0 ? "#3a3f4c" : "#20232b";
    g.beginPath();
    g.moveTo(x(bar * 4), top);
    g.lineTo(x(bar * 4), bottom);
    g.stroke();
    if (bar < lesson.bars) {
      g.fillStyle = bar % 4 === 0 ? "#aab" : "#667";
      g.fillText(String(bar + 1), x(bar * 4 + 2), h - 6);
    }
  }
  const shown = takes.find((t) => t.id === state.shownId);
  const mine = state.mode === "take" ? state.lanes : shown ? Object.fromEntries(Object.entries(shown.lanes).map(([k, s]) => [k, s.map(([b, v]) => ({ beat: b, value: v }))])) : null;
  const before = state.mode === "take" ? state.compare : shown ? previousOf(shown)?.lanes : null;
  const beforeLanes = before ? Object.fromEntries(Object.entries(before).map(([k, s]) => [k, s.map((p) => (Array.isArray(p) ? { beat: p[0], value: p[1] } : p))])) : null;

  rows.forEach((row, r) => {
    const y0 = top + r * rowH;
    const y = (v) => y0 + rowH - 8 - v * (rowH - 32); // clear of the row's title
    g.fillStyle = "#9aa";
    g.textAlign = "left";
    g.fillText(row.title, left + 4, y0 + 12);
    g.strokeStyle = "#2c2f38";
    g.beginPath();
    g.moveTo(left, y0 + rowH);
    g.lineTo(right, y0 + rowH);
    g.stroke();
    for (const [key, dash] of row.lanes) {
      g.setLineDash(dash);
      // The example.
      g.strokeStyle = "#ffd24d";
      g.lineWidth = 2.5;
      g.beginPath();
      for (let b = 0; b <= lesson.beats; b += 0.125) {
        const px = x(b);
        const py = y(lesson.at(key, b));
        if (b === 0) g.moveTo(px, py);
        else g.lineTo(px, py);
      }
      g.stroke();
      // A take, held between messages as the mixer holds its place.
      const trace = (samples, colour, width) => {
        if (!samples?.length) return;
        g.strokeStyle = colour;
        g.lineWidth = width;
        g.beginPath();
        let started = false;
        let last = null;
        for (const s of samples) {
          const b = Math.max(0, Math.min(lesson.beats, s.beat));
          if (!started) {
            g.moveTo(x(b), y(s.value));
            started = true;
          } else g.lineTo(x(b), y(last));
          g.lineTo(x(b), y(s.value));
          last = s.value;
        }
        const end = state.mode === "take" && beat !== null ? Math.min(lesson.beats, Math.max(0, beat)) : lesson.beats;
        g.lineTo(x(end), y(last));
        g.stroke();
      };
      trace(beforeLanes?.[key], "#8f98aa", 1.2);
      trace(mine?.[key], "#5fd0ff", 2);
    }
    g.setLineDash([]);
  });
  if (beat !== null && beat >= 0 && beat <= lesson.beats) {
    g.strokeStyle = "#fff";
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(x(beat), top);
    g.lineTo(x(beat), bottom);
    g.stroke();
  }
}

// ---------------------------------------------------------------- results and takes

const previousOf = (take) => {
  const mine = takesOf(take.lesson);
  const i = mine.indexOf(take);
  return [...mine.slice(0, i)].reverse().find((t) => t.bpm === take.bpm) ?? null;
};
const previousAt = (bpm) => [...takesOf(lesson.id)].reverse().find((t) => t.bpm === bpm) ?? null;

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
  if (!state.result) return;
  const sum = summariseTransition(state.result, lesson);
  const shown = takes.find((t) => t.id === state.shownId);
  const number = shown ? takesOf(shown.lesson).indexOf(shown) + 1 : null;
  box.appendChild(el("p", `${number ? `Take ${number}: ` : ""}${sum.headline}`, `headline ${sum.complete ? "complete" : ""}`));
  const table = el("table", undefined, "stats");
  for (const st of sum.stats) {
    const row = el("tr");
    row.append(el("th", st.label), el("td", st.value), el("td", `target: ${st.target}`, "dim"), el("td", st.missing ? "not done" : RATINGS[st.rating], `rating r${st.missing ? 2 : st.rating}`));
    table.appendChild(row);
  }
  box.appendChild(table);
  box.appendChild(el("p", `${sum.complete ? "Work on next" : "To finish a take"}: ${sum.focus}`, "focus"));
}

/** How much nearer the example a number is than in the take before, in its own unit. */
function change(stat, before) {
  const was = before?.stats.find((x) => x.key === stat.key);
  if (!was || stat.missing || was.missing) return "";
  const gained = was.distance - stat.distance;
  if (stat.unit === "share") return Math.abs(gained) < 0.1 ? "" : `${gained > 0 ? "closer" : "further"} to the example's length`;
  if (Math.abs(gained) < 0.25) return "";
  const r = Math.round(Math.abs(gained) * 4) / 4;
  return `${r} beat${r === 1 ? "" : "s"} ${gained > 0 ? "closer" : "further"}`;
}

function renderTakes() {
  const mine = takesOf(lesson.id);
  // A take that missed a move has fewer numbers, so the columns come from the lesson, not from any one take.
  const cols = [...lesson.pairs.flatMap((p) => [[`${p.key}Timing`, p.label], [`${p.key}Overlap`, `${p.label}: together`]]), ...lesson.moves.filter((m) => !lesson.pairs.some((p) => p.out === m.key || p.in === m.key)).flatMap((m) => [[`${m.key}Timing`, m.label], [`${m.key}Length`, `${m.label}: length`]])];
  $("takesHead").replaceChildren(...["Take", "Tempo", "Decks", "Result", ...cols.map(([, label]) => label)].map((t) => el("th", t)));
  const body = $("takesBody");
  body.innerHTML = "";
  $("takesEmpty").hidden = mine.length > 0;
  $("takesTable").hidden = mine.length === 0;
  $("forget").hidden = mine.length === 0;
  for (let i = mine.length - 1; i >= 0; i--) {
    const take = mine[i];
    const sum = summariseTransition(take.result, lesson);
    const prev = previousOf(take);
    const before = prev ? summariseTransition(prev.result, lesson) : null;
    const row = el("tr", undefined, take.id === state.shownId ? "shown" : "");
    const pick = el("button", `Take ${i + 1}`, "pick");
    pick.onclick = () => showTake(take.id);
    const first = el("td");
    first.append(pick, el("div", new Date(take.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), "dim small"));
    row.append(first, el("td", `${take.bpm}`), el("td", `${take.outChannel} → ${3 - take.outChannel}`), el("td", sum.complete ? "complete" : "not yet", sum.complete ? "rating r0" : "dim"));
    for (const [key] of cols) {
      const st = sum.stats.find((x) => x.key === key);
      const cell = el("td");
      if (st) {
        cell.append(el("div", st.value, `r${st.missing ? 2 : st.rating}`));
        const moved = change(st, before);
        if (moved) cell.append(el("div", moved, `small ${moved.includes("closer") ? "better" : "worse"}`));
      } else cell.textContent = "–";
      row.appendChild(cell);
    }
    body.appendChild(row);
  }
}

function renderControls() {
  const busy = state.mode !== "idle";
  $("watch").disabled = busy;
  $("take").disabled = busy || !deckState;
  $("stop").disabled = !busy;
  $("outPick").disabled = busy;
  $("lessonPick").disabled = busy;
  $("tempo").disabled = busy;
  const text = {
    idle: "Set the mixer as the steps say, then watch the example or take your turn.",
    demo: "Playing the example. The yellow marks move the faders and turn the knobs as the example does.",
    take: "Your turn. After the count-in, follow the yellow marks with your own faders and knobs.",
  }[state.mode];
  $("now").textContent = text;
  $("midi").textContent = state.midi + state.mapNote;
}

function renderLesson() {
  $("lessonName").textContent = lesson.title;
  document.title = `${lesson.name} · Transition lessons`;
  $("recipe").textContent = `FlowGraph recipe: ${lesson.name} · ${lesson.bars} bars`;
  $("lessonBlurb").textContent = lesson.blurb;
  $("lessonNote").textContent = lesson.note ?? "";
  $("lessonPick").value = lesson.id;
  $("plot").style.height = `${lesson.plot.length * ROW_HEIGHT + 21}px`;
  const list = $("lessonSteps");
  list.innerHTML = "";
  for (const step of lesson.steps) {
    const li = el("li", typeof step === "string" ? step : step.text);
    li.append(" ", el("span", "", "stepStatus"));
    list.appendChild(li);
  }
  stepStatusKey = null;
  state.result = null;
  state.shownId = null;
  renderSummary();
  renderTakes();
}

// ---------------------------------------------------------------- MIDI

function onMidi(data, stamp) {
  const owners = deckState?.handle(messageOf(data), stamp);
  for (const c of owners ?? []) record(c.id, stamp);
}

async function connectMidi() {
  if (!("requestMIDIAccess" in navigator)) {
    state.midi = "This browser has no Web MIDI. Open the page in Chrome to use your mixer. The example still plays.";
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
    state.midi = `No access to your mixer (${err.name}). The example still plays; "Your turn" needs Chrome with MIDI allowed.`;
    renderControls();
  }
}

async function loadMap() {
  try {
    const doc = await (await fetch("./rane-one-map.json")).json();
    deckState = createDeckState(doc);
    buildDeck();
  } catch (err) {
    state.mapNote = ` The control map did not load, so the picture cannot follow the mixer and "Your turn" is off (${err.message}).`;
  }
  renderControls();
}

// ---------------------------------------------------------------- wiring

$("lessonPick").replaceChildren(...TRANSITIONS.map((t) => {
  const o = el("option", `${t.number}. ${t.name} · ${t.bars} bars`);
  o.value = t.id;
  return o;
}));
$("lessonPick").onchange = (e) => {
  location.hash = e.target.value;
};
$("watch").onclick = () => start("demo");
$("take").onclick = () => start("take");
$("stop").onclick = stop;
$("tempo").onchange = (e) => {
  state.bpm = Number(e.target.value);
};
$("outPick").onchange = (e) => {
  state.outChannel = Number(e.target.value);
  buildDeck();
};
$("forget").onclick = () => {
  const mine = takesOf(lesson.id);
  if (state.mode !== "idle" || !confirm(`Forget all ${mine.length} saved takes of the ${lesson.name.toLowerCase()}? This cannot be undone.`)) return;
  takes = takes.filter((t) => t.lesson !== lesson.id);
  saveTakes();
  state.result = null;
  state.shownId = null;
  renderSummary();
  renderTakes();
};
window.addEventListener("hashchange", () => {
  const next = transitionById(location.hash.slice(1));
  if (!next || next === lesson || state.mode !== "idle") return;
  lesson = next;
  renderLesson();
  buildDeck();
});

/** For checking the page without the mixer: feed it MIDI bytes and read what it made of them. */
window.__transition = {
  state,
  inject: (bytes, stamp = performance.now()) => onMidi(Uint8Array.from(bytes), stamp),
  beat: () => (ctx && state.mode !== "idle" ? beatHeardAt(performance.now()) : null),
  lesson: () => lesson.id,
  takes: () => takes,
  targets: () => mirror?.check() ?? null,
  mixer: () => mixer && { master: mixer.master.gain.value, out: mixer.channels.out.gain.gain.value, in: mixer.channels.in.gain.gain.value, outLow: mixer.channels.out.low.gain.value, inLow: mixer.channels.in.low.gain.value, outHigh: mixer.channels.out.high.gain.value, inHigh: mixer.channels.in.high.gain.value, outFilter: `${mixer.channels.out.filter.type} ${Math.round(mixer.channels.out.filter.frequency.value)}`, inFilter: `${mixer.channels.in.filter.type} ${Math.round(mixer.channels.in.filter.frequency.value)}` },
  frame: (beat) => {
    applyTargets(beat);
    renderClock(beat);
    drawPlot(beat);
    renderStepStatus();
  },
  // A hidden page may get no animation frames; this runs one by hand.
  tick: step,
};

renderLesson();
renderControls();
await loadMap();
connectMidi();
requestAnimationFrame(frame);
