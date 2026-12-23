/* global window, document, URLSearchParams, navigator, performance, fetch, localStorage, location, confirm, AudioContext, OfflineAudioContext, requestAnimationFrame, devicePixelRatio */
import { createDeckState, messageOf } from "./deck-state.js";
import { mountMirror } from "./deck-mirror.js";
import { PARTS, bbox } from "./layout.js";
import { crossfaderGain, eqDb, faderGain, filterSetting, makeLoop, makeRiff, makeRoom, newTrack, pressLoop, trackPlace } from "./loops.js";
import { DEGREES_PER_SECOND_AT_33, TICKS_PER_DEGREE } from "./scratch-engine.js";
import { EQ_CENTRE, GUESS_CUT_IN, RATINGS, controlFor, otherSide, pulledBack, scoreTransition, spinExample, summariseTransition } from "./transition-engine.js";
import { TRANSITIONS, transitionById } from "./transitions.js";

/**
 * The transition lessons: one per FlowGraph transition recipe.
 *
 * "Watch the example" plays two tracks made in this page and does the
 * recipe's moves on the picture of the mixer, bar by bar. "Your turn" counts
 * you in and records what your channel faders and knobs do over the bars;
 * the same two tracks play through your moves, so you hear the blend you
 * make. Some lessons also use the FX paddles, the loop buttons, the
 * crossfader or a record, and the page's sound follows those too. Each take is
 * scored against the example and kept in this browser.
 *
 * The lessons are data, in transitions.js; the scoring is transition-engine.js.
 *
 * Read-only towards the hardware: it listens to MIDI and never sends any.
 */

/** The address picks the lesson, and may carry a tempo from the player's own set: #echo-out?bpm=128. */
function fromAddress() {
  const [id, query] = location.hash.slice(1).split("?");
  const bpm = Number(new URLSearchParams(query).get("bpm"));
  return { lesson: transitionById(id), bpm: bpm >= 60 && bpm <= 200 ? bpm : null };
}
let lesson = fromAddress().lesson ?? TRANSITIONS[0];
const COUNT_IN = 4;
const SVG_NS = "http://www.w3.org/2000/svg";
const TAKES_KEY = "transition-lesson-takes-v1";
const MAX_TAKES = 40; // per lesson
const FLIP_KEY = "rane-one-live-flip-v1"; // the live check's record of parts drawn the other way round
const GUIDE_WITHIN = { fader: 0.12, low: 0.08, mid: 0.08, high: 0.08, filter: 0.08, crossfader: 0.1, "fx.depth": 0.1 }; // how near the moving example counts as on it

const CUT_IN_KEY = "scratch-lesson-fader-v1"; // where each deck's sound starts on the crossfader, as shown to the scratch lessons
const DEFAULT_DEPTH = 0.7; // the effect's level until the page has seen the FX Depth knob
const FX_BUTTONS = [1, 2, 3, 4, 5, 6];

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
  presses: [], // [{ beat, control, on }] during a take, control by role
  platters: {}, // "out.platter" -> [{ beat, deg }] during a take
  lastLit: null, // which FX buttons were lit when a paddle last came on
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
 * The page's own mixer, on any audio context (a real one, or an offline one
 * to check how it sounds).
 *
 * Both tracks, each through a bass shelf, a treble shelf, a filter, a channel
 * gain and a crossfader gain, into one output. A lesson with an effect adds a
 * send after the crossfader, so its tail rings on once the track is gone.
 * Started a bar before bar 1, so the outgoing track is already playing
 * through the count-in.
 */
function createMixer(context, { bpm, startAt, effect = null, riff = false, volume }) {
  const beatSec = 60 / bpm;
  const beatAt = (time) => (time - startAt) / beatSec;
  const master = context.createGain();
  master.gain.value = volume;
  master.connect(context.destination);
  const channels = {};
  for (const role of ["out", "in"]) {
    // Twice over, so a loop can start anywhere in the track and still run on.
    const once = makeLoop(context.sampleRate, bpm, role);
    if (riff && role === "out") makeRiff(context.sampleRate, bpm).forEach((v, i) => (once[i] += v));
    const twice = new Float32Array(once.length * 2);
    twice.set(once);
    twice.set(once, once.length);
    const asBuffer = (data) => {
      const buffer = context.createBuffer(1, data.length, context.sampleRate);
      buffer.copyToChannel(data, 0);
      return buffer;
    };
    const low = context.createBiquadFilter();
    low.type = "lowshelf";
    low.frequency.value = 220;
    const high = context.createBiquadFilter();
    high.type = "highshelf";
    high.frequency.value = 3000;
    const filter = context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 20000;
    filter.Q.value = 1;
    const gain = context.createGain();
    gain.gain.value = 0;
    const cross = context.createGain();
    const dry = context.createGain();
    low.connect(high).connect(filter).connect(gain).connect(cross).connect(dry).connect(master);
    const ch = { low, high, filter, gain, cross, dry, forward: asBuffer(twice), backward: null, reverse: () => (ch.backward ??= asBuffer(twice.slice().reverse())), seconds: once.length / context.sampleRate, voice: null, track: newTrack(beatAt(startAt - COUNT_IN * beatSec)), spinning: false, fx: null };
    if (effect) ch.fx = addEffect(context, effect, cross, master, beatSec);
    channels[role] = ch;
  }

  /** Swap what a channel is playing at `when`, with a fade of a few milliseconds so the join does not click. */
  function play(ch, when, buffer, offset, loop) {
    endVoice(ch, when);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    if (loop) [source.loopStart, source.loopEnd] = loop;
    const fade = context.createGain();
    fade.gain.setValueAtTime(0, when);
    fade.gain.linearRampToValueAtTime(1, when + 0.004);
    source.connect(fade).connect(ch.low);
    source.start(when, offset);
    ch.voice = { source, fade };
  }
  function endVoice(ch, when) {
    if (!ch.voice) return;
    ch.voice.fade.gain.setValueAtTime(1, when);
    ch.voice.fade.gain.linearRampToValueAtTime(0, when + 0.004);
    ch.voice.source.stop(when + 0.01);
    ch.voice = null;
  }
  /** Start the track from where its plain-data twin says it is. */
  function playTrack(ch, when) {
    const beats = ch.seconds / beatSec; // in one time through
    const wrap = (x) => ((x % beats) + beats) % beats;
    const place = trackPlace(ch.track, beatAt(when));
    if (!ch.track.loop) return play(ch, when, ch.forward, wrap(place) * beatSec, [0, ch.seconds]);
    const start = wrap(ch.track.loop.start);
    return play(ch, when, ch.forward, (start + place - ch.track.loop.start) * beatSec, [start * beatSec, (start + ch.track.loop.length) * beatSec]);
  }
  for (const ch of Object.values(channels)) playTrack(ch, startAt - COUNT_IN * beatSec);

  /** A button or paddle of the lesson's, down (on) or up, heard at `when`. */
  function press(name, on, when) {
    const [role, control] = name.split(".");
    const ch = channels[role];
    if (control === "paddle") {
      if (ch.fx) ch.fx.on = on;
      return;
    }
    if (!on) return;
    const now = beatAt(when);
    if (control.startsWith("loop")) {
      const before = ch.track.loop;
      ch.track = pressLoop(ch.track, control, now);
      if (ch.track.loop?.length !== before?.length) playTrack(ch, when);
    } else if (control === "pad1") {
      // The first hot cue: the track jumps to the start of its phrase and plays from there.
      ch.track = newTrack(now);
      playTrack(ch, when);
    } else if (control === "startStop") {
      const place = trackPlace(ch.track, now);
      ch.track = { ...ch.track, from: now, place, running: !ch.track.running };
      if (ch.track.running) playTrack(ch, when);
      else if (ch.voice) {
        // The motor lets the record run down over about a second.
        const rate = ch.voice.source.playbackRate;
        rate.setValueAtTime(1, when);
        rate.linearRampToValueAtTime(0, when + 1);
        ch.voice.fade.gain.setValueAtTime(1, when + 0.97);
        ch.voice.fade.gain.linearRampToValueAtTime(0, when + 1);
        ch.voice.source.stop(when + 1.01);
        ch.voice = null;
      }
    }
  }

  /** The record pulled back at `speed` times its playing speed; 0 lets it play on from where it is. */
  function spin(role, speed) {
    const ch = channels[role];
    const now = context.currentTime;
    if (speed > 0) {
      if (!ch.spinning) {
        const place = trackPlace(ch.track, beatAt(now)) * beatSec;
        play(ch, now, ch.reverse(), ch.seconds * 2 - (((place % ch.seconds) + ch.seconds) % ch.seconds) - 0.001);
        ch.voice.source.playbackRate.setValueAtTime(speed, now);
        ch.spinning = true;
      } else ch.voice?.source.playbackRate.setTargetAtTime(speed, now, 0.01);
    } else if (ch.spinning) {
      ch.spinning = false;
      playTrack(ch, now);
    }
  }

  /**
   * Set every control: `place(name)` gives where it sits, by role.
   * Called every frame, so each change is smoothed over a few milliseconds.
   */
  function set(place, cutIn) {
    const now = context.currentTime;
    for (const role of ["out", "in"]) {
      const at = (control) => place(`${role}.${control}`);
      const ch = channels[role];
      ch.gain.gain.setTargetAtTime(faderGain(at("fader")), now, 0.015);
      ch.cross.gain.setTargetAtTime(crossfaderGain(place("crossfader"), role, cutIn[role]), now, 0.003);
      ch.low.gain.setTargetAtTime(eqDb(at("low"), EQ_CENTRE), now, 0.015);
      ch.high.gain.setTargetAtTime(eqDb(at("high"), EQ_CENTRE), now, 0.015);
      const f = filterSetting(at("filter"), EQ_CENTRE);
      if (ch.filter.type !== f.type) {
        // Jump to the new type's frequency: gliding there from the old type's would cut the track out on the way.
        ch.filter.type = f.type;
        ch.filter.frequency.cancelScheduledValues(now);
        ch.filter.frequency.setValueAtTime(f.frequency, now);
      } else ch.filter.frequency.setTargetAtTime(f.frequency, now, 0.015);
      ch.fx?.set(place("fx.depth"), ch.dry);
    }
  }

  function stop() {
    for (const ch of Object.values(channels)) ch.voice?.source.stop();
    master.disconnect();
  }
  return { context, master, channels, beatSec, beatAt, press, spin, set, stop, fired: new Set() };
}

/**
 * An effect on a channel, taken after its fader: `on` is its paddle. While it
 * is on the track feeds it, and what it has been fed rings on when the track
 * goes; switching it off ends the ringing.
 *   echo    repeats every half beat, each quieter, without the low bass
 *   reverb  a big room. Turning the depth up also turns the track itself
 *           down, so it dissolves into the room.
 */
function addEffect(context, kind, from, to, beatSec) {
  const send = context.createGain();
  send.gain.value = 0;
  const wet = context.createGain();
  wet.gain.value = 0;
  const thin = context.createBiquadFilter();
  thin.type = "highpass";
  thin.frequency.value = 130;
  from.connect(send).connect(thin);
  if (kind === "echo") {
    const delay = context.createDelay(2);
    delay.delayTime.value = beatSec / 2;
    const again = context.createGain();
    again.gain.value = 0.8; // about two bars until it is gone
    thin.connect(delay).connect(wet);
    delay.connect(again).connect(delay);
  } else {
    const room = context.createConvolver();
    const data = makeRoom(context.sampleRate, 7);
    const buffer = context.createBuffer(1, data.length, context.sampleRate);
    buffer.copyToChannel(data, 0);
    room.buffer = buffer;
    thin.connect(room).connect(wet);
  }
  wet.connect(to);
  const fx = {
    on: false,
    send,
    wet,
    set(depth, dry) {
      const now = context.currentTime;
      send.gain.setTargetAtTime(fx.on ? 1 : 0, now, 0.005);
      wet.gain.setTargetAtTime(fx.on ? depth * WET[kind] : 0, now, fx.on ? 0.01 : 0.04);
      dry.gain.setTargetAtTime(fx.on ? 1 - DUCK[kind] * depth : 1, now, 0.015);
    },
  };
  return fx;
}
/** How loud each effect is with its depth full up, and how far that turns the track itself down. */
const WET = { echo: 0.9, reverb: 3.2 };
const DUCK = { echo: 0.25, reverb: 0.7 };

/**
 * The page's level: a little lower with the riff on top, so an echo or a
 * tight loop does not clip, and lower again with a crossfader throw, where
 * both kicks can land together at full.
 */
const level = () => (lesson.cuts ? 0.55 : lesson.riff ? 0.7 : 0.8);
const volume = () => ($("music").checked ? level() : 0);

function startMusic() {
  stopMusic();
  mixer = createMixer(ctx, { bpm: state.bpm, startAt: state.startCtx, effect: lesson.effect, riff: lesson.riff, volume: volume() });
}

function stopMusic() {
  mixer?.stop();
  mixer = null;
}

/** The crossfader calibration kept by the scratch lessons: { 1: { closedEnd, cutIn }, 2: … }. */
let cals = {};
const readCals = () => {
  cals = read(CUT_IN_KEY) ?? {};
};
/** How far in from its silent end each track starts to be heard: as shown to the scratch lessons, or a guess. */
const cutIns = () => ({ out: cals[state.outChannel]?.cutIn ?? GUESS_CUT_IN, in: cals[3 - state.outChannel]?.cutIn ?? GUESS_CUT_IN });
/** Whether the crossfader runs the other way: deck 1 heard at the right-hand end. */
function crossfaderReversed() {
  for (const deck of [1, 2]) if (cals[deck]) return cals[deck].closedEnd !== (deck === 1 ? 1 : 0);
  return deckState?.byId.get("front.xfReverse")?.now === 127;
}
/** A crossfader place by role (0 is the outgoing track's end) as the place on the unit, and back: it is its own inverse. */
const across = (v) => ((state.outChannel === 1) !== crossfaderReversed() ? v : 1 - v);
/** A lane's place as its control has it, or the other way: only the crossfader differs. */
const turned = (laneKey, v) => (laneKey === "crossfader" ? across(v) : v);

/** Where a lane's control is now, from the mixer, or null when the page has not seen it. */
function livePlace(laneKey) {
  const c = deckState?.byId.get(controlFor(laneKey, state.outChannel));
  if (!c) return null;
  const v = c.now ?? c.remembered;
  return v === null ? null : turned(laneKey, v / c.top);
}

/** Where a control sits when a lesson does not say and the page has not seen it. */
const restPlace = (name) => lesson.rest?.[name] ?? { crossfader: 0.5, "fx.depth": DEFAULT_DEPTH }[name] ?? EQ_CENTRE;

/**
 * Bring a mixer up to date: with the example (in the example) or with the
 * real controls (in a take). A control the lesson does not use rests at the
 * middle in the example, and follows the unit in a take. The example's
 * presses are placed exactly, a little ahead; the player's are made as they
 * arrive, in recordPress.
 */
function follow(mix, mode) {
  const beat = mix.beatAt(mix.context.currentTime);
  const example = (name) => (lesson.laneKeys.includes(name) ? lesson.at(name, Math.max(0, beat)) : restPlace(name));
  const mine = (name) => livePlace(name) ?? (lesson.laneKeys.includes(name) ? lesson.startAt(name) : restPlace(name));
  if (mode === "demo") {
    for (const p of lesson.presses ?? []) {
      // A paddle is a switch the next frame reads; a button is placed on the beat itself.
      if (mix.fired.has(p.key) || beat < p.at - (p.control.endsWith("paddle") ? 0 : 0.1)) continue;
      mix.fired.add(p.key);
      mix.press(p.control, p.on, mix.context.currentTime + Math.max(0, p.at - beat) * mix.beatSec);
    }
    for (const s of lesson.spins ?? []) {
      const role = s.control.split(".")[0];
      const perBeat = (spinExample(s, beat + 0.02) - spinExample(s, beat)) / 0.02;
      const speed = perBeat / mix.beatSec / DEGREES_PER_SECOND_AT_33;
      // Once let go, the example's record stays where it stopped.
      if (beat >= s.from) mix.spin(role, Math.max(0.0001, speed));
    }
  }
  mix.set(mode === "demo" ? example : mine, cutIns());
}
/** The player's record, as the page's sound needs it: how fast it is going back, as a share of playing speed. */
const hand = { pos: null, at: 0, stillSince: 0 };
function followRecord() {
  if (!lesson.spins || state.mode !== "take" || !deckState) return;
  const c = deckState.byId.get(controlFor(lesson.spins[0].control, state.outChannel));
  const now = performance.now();
  if (hand.pos !== null && now > hand.at) {
    const degrees = (c.pos - hand.pos) / TICKS_PER_DEGREE;
    const speed = degrees / ((now - hand.at) / 1000) / DEGREES_PER_SECOND_AT_33;
    const role = lesson.spins[0].control.split(".")[0];
    const spinning = mixer.channels[role].spinning;
    if (speed < (spinning ? -0.1 : -0.5)) {
      mixer.spin(role, -speed);
      hand.stillSince = now;
    } else if (spinning) {
      // Coming to rest, or picked up by the motor again.
      if (now - hand.stillSince > 150) mixer.spin(role, 0);
      else mixer.spin(role, 0.0001);
    }
  }
  hand.pos = c.pos;
  hand.at = now;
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
  readCals();
  state.startCtx = ctx.currentTime + 0.2 + COUNT_IN * state.beatSec;
  state.nextClick = -COUNT_IN;
  if (mode === "take") {
    state.result = null;
    state.shownId = null;
    state.compare = previousAt(state.bpm);
    // The mixer only reports what moves, so each lane starts from where its control was last seen.
    state.lanes = {};
    for (const key of lesson.laneKeys) {
      const v = livePlace(key);
      state.lanes[key] = v === null ? [] : [{ beat: -COUNT_IN, value: v, seed: true }];
    }
    state.presses = heardButtons().filter((name) => name.endsWith(".paddle") && buttonOf(name)?.held).map((control) => ({ beat: -COUNT_IN, control, on: true, seed: true }));
    state.platters = Object.fromEntries((lesson.spins ?? []).map((x) => [x.control, []]));
    hand.pos = null;
    renderSummary();
    renderTakes();
  }
  startMusic();
  if (mode === "take") for (const p of state.presses) mixer.press(p.control, true, ctx.currentTime);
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

/** A record's samples thinned for keeping: 32 a beat is plenty to draw, and the score is worked out before this. */
function thinned(samples) {
  const out = [];
  let next = -Infinity;
  for (const s of samples) {
    if (s.beat < next) continue;
    out.push([round3(s.beat), Math.round(s.deg)]);
    next = s.beat + 1 / 32;
  }
  return out;
}

function finishTake() {
  const result = scoreTransition(state.lanes, lesson, state.bpm, { presses: state.presses, platters: state.platters, cutIn: cutIns() });
  state.result = result;
  const lanes = {};
  for (const [key, samples] of Object.entries(state.lanes)) lanes[key] = samples.map((s) => [round3(s.beat), round3(s.value)]);
  const take = { id: Date.now(), at: new Date().toISOString(), lesson: lesson.id, bpm: state.bpm, outChannel: state.outChannel, result, lanes };
  if (lesson.presses) take.presses = state.presses.map((p) => ({ ...p, beat: round3(p.beat) }));
  if (lesson.spins) take.platters = Object.fromEntries(Object.entries(state.platters).map(([key, samples]) => [key, thinned(samples)]));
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
    if (beat <= lesson.beats + 0.3) state.lanes[key].push({ beat, value: turned(key, c.now / c.top) });
  }
}

/** The buttons and paddles this lesson listens to, by role: its own, and the same ones on the other deck, so a press on the wrong one is seen. */
function heardButtons() {
  const own = new Set((lesson.presses ?? []).map((p) => p.control));
  if (own.has("out.loop")) own.add("out.loopDouble"); // to put right a halving too many; not scored
  return [...new Set([...own].flatMap((name) => [name, otherSide(name)]))];
}
const buttonOf = (name) => deckState?.byId.get(controlFor(name, state.outChannel));

/** A button or paddle changed: keep it, and play it. */
function recordPress(controlId, stamp) {
  const c = deckState.byId.get(controlId);
  // A paddle's own note comes after the six that say which FX buttons are lit.
  if (controlId.endsWith("paddleLock") && c.held) state.lastLit = FX_BUTTONS.filter((n) => deckState.byId.get(`fx.${n}`)?.now > 0);
  if (state.mode !== "take" || !ctx) return;
  for (const name of heardButtons()) {
    if (controlFor(name, state.outChannel) !== controlId) continue;
    const beat = beatHeardAt(stamp);
    const last = [...state.presses].reverse().find((p) => p.control === name);
    if (beat > lesson.beats + 0.3 || (last?.on ?? false) === c.held) continue; // said again, not changed
    state.presses.push({ beat, control: name, on: c.held, ...(name.endsWith(".paddle") && c.held ? { lit: state.lastLit } : {}) });
    mixer?.press(name, c.held, ctx.currentTime);
  }
}

/** The outgoing record turned, in a lesson that pulls it back. */
function recordPlatter(controlId, stamp) {
  if (state.mode !== "take" || !ctx) return;
  for (const [name, samples] of Object.entries(state.platters)) {
    if (controlFor(name, state.outChannel) !== controlId) continue;
    const beat = beatHeardAt(stamp);
    if (beat >= 0 && beat <= lesson.beats + 0.3) samples.push({ beat, deg: deckState.byId.get(controlId).pos / TICKS_PER_DEGREE });
  }
}

/** Bar and beat, counting from 1, and which step the example is on. */
function whereIn(beat) {
  if (beat < 0) return { text: `Count-in ${Math.floor(beat) + COUNT_IN + 1}`, doing: "" };
  if (beat >= lesson.beats) return { text: "Done", doing: "" };
  const bar = Math.floor(beat / 4) + 1;
  const quick = quickMoves();
  const moving = lesson.moves.filter((m) => !quick.some((q) => q.key === m.key) && beat >= m.from - 1 && beat <= m.to + 0.5).map((m) => m.label.toLowerCase());
  let doing = moving.length ? `now: ${[...new Set(moving)].join(", ")}` : "";
  // A press, a cut or a spin is over in a moment, so it is counted in.
  const next = quick.filter((q) => beat >= q.at - 4 && beat < q.at + 0.5);
  if (next.length) {
    const left = Math.ceil(next[0].at - beat);
    const names = next.filter((q) => q.at === next[0].at).map((q) => q.label.toLowerCase()).join(" and ");
    doing = `${left > 0 ? `in ${left}` : "now"}: ${names}${doing && next[0].at - beat > 1 ? ` · ${doing}` : ""}`;
  }
  return { text: `Bar ${bar} of ${lesson.bars} · beat ${Math.floor(beat % 4) + 1}`, doing };
}

/** The lesson's presses, cuts and spins, and in such a lesson its moves made in one go, in time order. */
function quickMoves() {
  const events = [...(lesson.presses ?? []), ...(lesson.cuts ?? []), ...(lesson.spins ?? []).map((x) => ({ ...x, at: x.from }))];
  if (!events.length) return events;
  const quick = lesson.moves.filter((m) => m.length <= 0.5).map((m) => ({ ...m, at: m.mid }));
  return [...events, ...quick].sort((a, b) => a.at - b.at);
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
    mixer.master.gain.setTargetAtTime(volume(), ctx.currentTime, 0.02);
    followRecord();
    follow(mixer, state.mode);
    if (state.mode === "demo" && beat > lesson.beats + 1) stop();
    else if (state.mode === "take" && beat > lesson.beats + 0.35) finishTake();
  }
  applyTargets(beat);
  const lit = examplePressed(beat);
  mirror?.draw((c) => c.held || performance.now() - c.lastAt < 350 || lit.has(c.id));
  drawExampleRecord(beat);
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
const partOf = (name) => deckState.byId.get(controlFor(name, state.outChannel))?.part ?? name;

/** The controls the example is holding down at a beat, to light them on the picture. */
function examplePressed(beat) {
  const ids = new Set();
  if (state.mode !== "demo" || beat === null) return ids;
  for (const p of lesson.presses ?? []) {
    if (!p.on || beat < p.at) continue;
    const up = lesson.presses.find((x) => x.control === p.control && !x.on && x.at > p.at)?.at ?? p.at + 0.4;
    if (beat < up) ids.add(controlFor(p.control, state.outChannel));
  }
  return ids;
}

/** The presses and spins to ring now: from two beats before until made, or three beats after. */
function dueNow(beat) {
  const out = [];
  const due = (at) => beat >= at - 2 && beat < at + (state.mode === "demo" ? 0 : 3);
  for (const p of lesson.presses ?? []) {
    const made = state.mode === "take" && state.presses.some((x) => !x.seed && x.control === p.control && x.on === p.on && x.beat >= p.at - 2);
    if (due(p.at) && !made) out.push(partOf(p.control));
  }
  for (const s of lesson.spins ?? []) {
    const last = pulledBack(state.platters[s.control] ?? []).at(-1)?.back ?? 0;
    if (due(s.from) && !(state.mode === "take" && last > 90)) out.push(partOf(s.control));
  }
  return [...new Set(out)];
}

/** The part of the unit to show: the mixer, any of the lesson's controls that are on a deck, and the front panel if a step asks for a control there. */
function viewOf(parts) {
  let [x0, y0, x1, y1] = [596, 92, 858, 692];
  for (const id of parts) {
    if (id.startsWith("front.")) y1 = 800;
    if (!id.startsWith("deck")) continue;
    const b = bbox(PARTS[id]);
    x0 = Math.min(x0, b.x - 24);
    y0 = Math.min(y0, b.y - 24);
    x1 = Math.max(x1, b.x + b.w + 24);
    y1 = Math.max(y1, b.y + b.h + 24);
  }
  return [x0, y0, x1 - x0, y1 - y0];
}

/** In a lesson that pulls a record back: a yellow marker on it that turns as the example's record does. */
let exampleMark = null;
function drawExampleRecord(beat) {
  if (!exampleMark) return;
  const show = beat !== null && (state.mode === "demo" || (state.mode === "take" && $("guide").checked));
  exampleMark.el.setAttribute("visibility", show ? "visible" : "hidden");
  if (!show) return;
  const { spin, p } = exampleMark;
  const forward = Math.min(beat, spin.from) * state.beatSec * DEGREES_PER_SECOND_AT_33;
  exampleMark.el.setAttribute("transform", `rotate(${(forward - spinExample(spin, beat)) % 360} ${p.x} ${p.y})`);
}

let roleTags = [];
function buildDeck() {
  if (!deckState) return;
  mirror = mountMirror($("deck"), deckState, { flipped });
  const svg = $("deck").querySelector("svg");
  const lit = new Set(lesson.highlight.map(partOf));
  const view = viewOf([...lit, ...stepTargets().map((t) => t.part)]);
  svg.setAttribute("viewBox", view.join(" "));
  $("layout").classList.toggle("wide", view[2] > 300);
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
  exampleMark = null;
  if (lesson.spins) {
    const p = PARTS[partOf(lesson.spins[0].control)];
    const line = document.createElementNS(SVG_NS, "line");
    for (const [k, v] of Object.entries({ x1: p.x, y1: p.y - p.r + 70, x2: p.x, y2: p.y - p.r + 120, class: "exampleRecord", visibility: "hidden" })) line.setAttribute(k, v);
    svg.appendChild(line);
    exampleMark = { el: line, p, spin: lesson.spins[0] };
  }
  shownTargets = "";
  applyTargets(null);
}

/** The steps' resting targets, as the mirror takes them. */
function stepTargets() {
  const out = [];
  lesson.steps.forEach((step, index) => {
    for (const t of step.targets ?? []) out.push({ index, name: t.lane ?? t.part, part: partOf(t.lane ?? t.part), at: turned(t.lane, t.at), within: t.within, hint: t.hint, off: t.off, turning: t.turning });
  });
  return out;
}

/** A paddle that should be off to start with: [what to say, its class]. Its place is unknown until it is worked. */
function offStatus(t) {
  const c = buttonOf(t.name);
  if (c.now === null) return ["Flick it on and off once, so the page can see it.", "unknown"];
  if (c.held) return [t.hint, "wanted"];
  if (state.lastLit && !state.lastLit.length) return ["No FX button was lit when the paddle came on. Light the one with your effect, then flick the paddle again.", "wanted"];
  return [state.lastLit ? `✓ Ready. FX ${state.lastLit.join(" and FX ")} was lit.` : "✓ Ready.", "met"];
}

const TURNING_MS = 300; // a record under the motor reports many times in this long; one standing still, not at all

/** A record that should be turning to start with. The page hears it turn, so this is never unknown. */
function turningStatus(t) {
  const record = deckState.byId.get(controlFor(t.turning, state.outChannel));
  return performance.now() - record.lastAt < TURNING_MS ? ["✓ Ready.", "met"] : [t.hint, "wanted"];
}

/** For a target that is not simply a place on the picture: [what to say, its class]. Null for the rest. */
const ownStatus = (t) => (t.off ? offStatus(t) : t.turning ? turningStatus(t) : null);

let shownTargets = "";
/**
 * Idle: where each control should rest before starting. In the example and
 * (unless turned off) in a take: where the example has each moving control on
 * this beat, so the yellow mark slides and turns as the example does.
 */
function applyTargets(beat) {
  if (!mirror) return;
  let targets = [];
  if (state.mode === "idle") targets = stepTargets().filter((t) => ownStatus(t)?.[1] !== "met").map(({ part, at, within, off, turning }) => (off || turning ? { part } : { part, at, within }));
  else if (beat !== null && (state.mode === "demo" || $("guide").checked)) {
    const b = Math.min(lesson.beats, Math.max(0, beat));
    targets = lesson.laneKeys.map((key) => ({ part: partOf(key), at: turned(key, lesson.at(key, b)), within: GUIDE_WITHIN[key] ?? GUIDE_WITHIN[key.split(".")[1]] ?? 0.1 }));
    for (const part of dueNow(beat)) targets.push({ part });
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
    const own = ownStatus(t);
    if (!c && !own) continue;
    const [text, cls] = own ?? (!c.known ? ["Move it a little so the page can see where it is.", "unknown"] : c.met ? ["✓ Ready.", "met"] : [t.hint, "wanted"]);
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
  const lanesOf = (take) => Object.fromEntries(Object.entries(take.lanes).map(([k, s]) => [k, s.map(([b, v]) => ({ beat: b, value: v }))]));
  const recordsOf = (take) => Object.fromEntries(Object.entries(take.platters ?? {}).map(([k, s]) => [k, s.map(([b, deg]) => ({ beat: b, deg }))]));
  const live = state.mode === "take";
  const mine = live ? state.lanes : shown ? lanesOf(shown) : null;
  const before = live ? state.compare : shown ? previousOf(shown) : null;
  const beforeLanes = before ? lanesOf(before) : null;
  const minePresses = live ? state.presses : (shown?.presses ?? null);
  const mineRecords = live ? state.platters : shown ? recordsOf(shown) : null;
  const beforeRecords = before ? recordsOf(before) : null;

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
    if (row.presses) drawPresses(g, row, { x, y0, rowH, minePresses, beforePresses: before?.presses ?? null, end: live && beat !== null ? beat : lesson.beats });
    if (row.record) drawRecord(g, row.record, { x, y, mine: mineRecords?.[row.record], before: beforeRecords?.[row.record] });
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

/**
 * A row of presses: a line for each control, the example's presses above it
 * in yellow and the player's below in blue. A paddle is drawn as the stretch
 * it was on for, a button as a mark at each press.
 */
function drawPresses(g, row, { x, y0, rowH, minePresses, beforePresses, end }) {
  const each = (rowH - 22) / row.presses.length;
  row.presses.forEach(([control, name], i) => {
    const mid = y0 + 20 + each * (i + 0.5);
    const line = (presses, colour, at, tall) => {
      g.fillStyle = colour;
      const own = presses.filter((p) => p.control === control);
      own.forEach((p, j) => {
        if (!p.on) return;
        const from = Math.max(0, p.beat ?? p.at);
        if (control.endsWith("paddle")) {
          const off = own.slice(j + 1).find((n) => !n.on);
          g.fillRect(x(from), at, Math.max(2, x(Math.min(lesson.beats, off ? (off.beat ?? off.at) : end)) - x(from)), tall);
        } else g.fillRect(x(from) - 1.5, at - 1, 3, tall + 2);
      });
    };
    g.fillStyle = "#667";
    g.textAlign = "left";
    if (row.presses.length > 1) g.fillText(name, x(0) + 4, mid + 4);
    if (beforePresses) line(beforePresses, "#8f98aa", mid + 10, 3);
    line(lesson.presses, "#ffd24d", mid - 9, 7);
    if (minePresses) line(minePresses, "#5fd0ff", mid + 1, 7);
  });
}

/** How far back a record has been pulled, up to twice the example's pull: the example, the take before and this one. */
function drawRecord(g, control, { x, y, mine, before }) {
  const spin = lesson.spins.find((s) => s.control === control);
  const trace = (points, colour, width) => {
    if (!points.length) return;
    g.strokeStyle = colour;
    g.lineWidth = width;
    g.beginPath();
    points.forEach(([b, back], i) => {
      const py = y(Math.min(1, back / (spin.degrees * 2)));
      if (i === 0) g.moveTo(x(b), py);
      else g.lineTo(x(b), py);
    });
    g.stroke();
  };
  const example = [];
  for (let b = 0; b <= lesson.beats; b += 0.125) example.push([b, spinExample(spin, b)]);
  trace(example, "#ffd24d", 2.5);
  const taken = (samples) => pulledBack(samples).map((s) => [Math.min(lesson.beats, s.beat), s.back]);
  if (before) trace(taken(before), "#8f98aa", 1.2);
  if (mine) trace(taken(mine), "#5fd0ff", 2);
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
  if (stat.unit === "state" || stat.unit === "presses" || Math.abs(gained) < 0.25) return "";
  const r = Math.round(Math.abs(gained) * 4) / 4;
  return `${r} ${stat.unit === "turns" ? "turn" : "beat"}${r === 1 ? "" : "s"} ${gained > 0 ? "closer" : "further"}`;
}

function renderTakes() {
  const mine = takesOf(lesson.id);
  // A take that missed a move has fewer numbers, so the columns come from the lesson, not from any one take.
  const cols = [...(lesson.presses ?? []).map((p) => [`${p.key}Timing`, p.label]), ...(lesson.spins ?? []).flatMap((x) => [[`${x.key}Timing`, x.label], [`${x.key}Size`, `${x.label}: how far`]]), ...(lesson.cuts ?? []).flatMap((c) => [[`${c.key}Timing`, c.label], [`${c.key}Clean`, `${c.label}: in one go`]]), ...lesson.pairs.flatMap((p) => [[`${p.key}Timing`, p.label], [`${p.key}Overlap`, `${p.label}: together`]]), ...lesson.moves.filter((m) => !lesson.pairs.some((p) => p.out === m.key || p.in === m.key)).flatMap((m) => [[`${m.key}Timing`, m.label], ...(m.quick ? [] : [[`${m.key}Length`, `${m.label}: length`]])])];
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
  const pressing = busy && (lesson.presses || lesson.spins) ? " A yellow outline is something to press or pull back." : "";
  $("now").textContent = text + pressing;
  $("midi").textContent = state.midi + state.mapNote;
}

/** What the crossfader's scoring rests on, in a lesson that cuts. */
function cutInNote() {
  readCals();
  const shown = cals[1] && cals[2];
  return shown
    ? "Where each track is let in on the crossfader is what you showed the scratch lessons."
    : `A track is taken to be let in ${Math.round(GUESS_CUT_IN * 100)}% in from its silent end of the crossfader. To show the page where it really is on your mixer, use "Sound starts here" in the chirp lesson, once for each deck.`;
}

function renderLesson() {
  $("lessonName").textContent = lesson.title;
  document.title = `${lesson.name} · Transition lessons`;
  $("recipe").textContent = `FlowGraph recipe: ${lesson.name} · ${lesson.bars} bars`;
  $("lessonBlurb").textContent = lesson.blurb;
  $("lessonNote").textContent = [lesson.note, lesson.cuts ? cutInNote() : null].filter(Boolean).join(" ");
  $("lessonPick").value = lesson.id;
  $("pressKey").hidden = !lesson.presses;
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
  for (const c of owners ?? []) {
    record(c.id, stamp);
    if (c.cat === "button") recordPress(c.id, stamp);
    else if (c.cat === "platter" && (data[0] & 0xf0) === 0xb0) recordPlatter(c.id, stamp);
  }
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
/** Set the tempo, adding it to the picker if it is not one of the page's own. */
function setTempo(bpm) {
  if (![...$("tempo").options].some((o) => Number(o.value) === bpm)) {
    $("tempo").querySelector("[data-own]")?.remove();
    const own = el("option", `From your set · ${bpm}`);
    own.value = String(bpm);
    own.dataset.own = "";
    $("tempo").append(own);
  }
  $("tempo").value = String(bpm);
  state.bpm = bpm;
}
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
  const { lesson: next, bpm } = fromAddress();
  if (!next || state.mode !== "idle") return;
  if (bpm) setTempo(bpm);
  if (next === lesson) return;
  lesson = next;
  renderLesson();
  buildDeck();
});

/**
 * For checking the sound without playing it: the example of the lesson on
 * show, rendered to samples with the same mixer and the same frame-by-frame
 * following as the page. `solo` renders one track alone.
 */
async function renderOffline({ bpm = 100, solo = null, sampleRate = 44100, before = null } = {}) {
  const beatSec = 60 / bpm;
  const seconds = (lesson.beats + COUNT_IN) * beatSec;
  const offline = new OfflineAudioContext(1, Math.ceil(seconds * sampleRate), sampleRate);
  const mix = createMixer(offline, { bpm, startAt: COUNT_IN * beatSec, effect: lesson.effect, riff: lesson.riff, volume: level() });
  if (solo) {
    const other = mix.channels[solo === "out" ? "in" : "out"];
    other.dry.disconnect();
    other.fx?.wet.disconnect();
  }
  const frameLength = 768 / sampleRate; // about a screen refresh
  for (let t = 0; t < seconds - frameLength; t += frameLength) {
    offline.suspend(t).then(() => {
      before?.(mix, mix.beatAt(offline.currentTime));
      follow(mix, "demo");
      offline.resume();
    });
  }
  const buffer = await offline.startRendering();
  return { data: buffer.getChannelData(0), sampleRate, at: (beat) => Math.round((beat + COUNT_IN) * beatSec * sampleRate) };
}

/** For checking the page without the mixer: feed it MIDI bytes and read what it made of them. */
window.__transition = {
  state,
  inject: (bytes, stamp = performance.now()) => onMidi(Uint8Array.from(bytes), stamp),
  beat: () => (ctx && state.mode !== "idle" ? beatHeardAt(performance.now()) : null),
  lesson: () => lesson.id,
  takes: () => takes,
  targets: () => mirror?.check() ?? null,
  mixer: () => mixer && { outCross: mixer.channels.out.cross.gain.value, inCross: mixer.channels.in.cross.gain.value, outTrack: mixer.channels.out.track, inTrack: mixer.channels.in.track, outSpinning: mixer.channels.out.spinning, wet: mixer.channels.out.fx?.wet.gain.value ?? null, dry: mixer.channels.out.dry.gain.value, master: mixer.master.gain.value, out: mixer.channels.out.gain.gain.value, in: mixer.channels.in.gain.gain.value, outLow: mixer.channels.out.low.gain.value, inLow: mixer.channels.in.low.gain.value, outHigh: mixer.channels.out.high.gain.value, inHigh: mixer.channels.in.high.gain.value, outFilter: `${mixer.channels.out.filter.type} ${Math.round(mixer.channels.out.filter.frequency.value)}`, inFilter: `${mixer.channels.in.filter.type} ${Math.round(mixer.channels.in.filter.frequency.value)}` },
  frame: (beat) => {
    applyTargets(beat);
    renderClock(beat);
    drawPlot(beat);
    renderStepStatus();
  },
  render: renderOffline,
  // A hidden page may get no animation frames; this runs one by hand.
  tick: step,
};

if (fromAddress().bpm) setTempo(fromAddress().bpm);
renderLesson();
renderControls();
await loadMap();
connectMidi();
requestAnimationFrame(frame);
