/* global window, document, navigator, performance, localStorage, Blob, URL, setInterval, confirm */
import { SECTIONS } from "./controls.js";
import { PARTS, bbox, deckSvg } from "./layout.js";

/**
 * MIDI probe for the Rane One. Read-only: it listens to inputs and never opens
 * an output, so nothing is ever sent to the hardware.
 *
 * Two modes share one message handler:
 *   - the mapping pass names one control at a time, shows where it is on a
 *     picture of the unit, and records what it sends
 *   - free listen shows whatever arrives, unlabelled
 *
 * Nothing in the mapping pass moves on by itself. Analog knobs on this unit
 * send the odd message without being touched, so "it went quiet" is not
 * evidence that a move was made; only the person at the decks knows that.
 */

const STORE_KEY = "rane-one-map-v2";
const RAW_KEY = "rane-one-raw-v1";
const IDLE_CHECK_MS = 2000;
const ARRIVING_MS = 600; // "still arriving" if a message came this recently
const RAW_LIMIT = 40000;
const LOG_LIMIT = 6000; // messages kept per step, in memory
const SAMPLE_HEAD = 40; // of those, how many from the start and the end are saved with the result
const SAMPLE_TAIL = 24;

const $ = (id) => document.getElementById(id);
const hex = (b) => b.toString(16).toUpperCase().padStart(2, "0");
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function loadJson(key) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? {};
  } catch {
    return {};
  }
}

const stored = loadJson(STORE_KEY);

const probe = (window.__probe = {
  supported: "requestMIDIAccess" in navigator,
  granted: false,
  error: null,
  inputs: [],
  free: { controls: {}, order: [], total: 0 },
  results: stored.results ?? {}, // control id -> what it sent
  custom: stored.custom ?? [], // controls added from the page
  raw: loadJson(RAW_KEY), // control id -> every message, for controls marked raw
  noise: stored.noise ?? [], // messages that arrive with nobody touching anything
  listeners: [], // other modules on this page that want every message (live.js)
});

const pass = { active: false, title: "", queue: [], index: 0, step: null, idle: null, last: "", note: "" };
const freeLog = [];
const deckEl = $("deck");

// ---------------------------------------------------------------- messages

function parse(data) {
  const status = data[0];
  const hi = status & 0xf0;
  const channel = (status & 0x0f) + 1;
  if (hi === 0x90 || hi === 0x80) {
    return { type: "note", channel, number: data[1], value: hi === 0x90 ? data[2] : 0, key: `note ch${channel} n${data[1]}` };
  }
  if (hi === 0xb0) return { type: "cc", channel, number: data[1], value: data[2], key: `cc ch${channel} cc${data[1]}` };
  if (hi === 0xe0) return { type: "pitchbend", channel, number: null, value: (data[2] << 7) | data[1], key: `pitchbend ch${channel}` };
  return { type: "other", channel: null, number: null, value: data[1] ?? 0, key: `status 0x${hex(status)}` };
}

function handleMessage(data, stamp, inputName) {
  const now = performance.now();
  const msg = parse(data);
  freeMessage(msg, data, now, inputName);
  passMessage(msg, data, now, stamp);
  for (const listener of probe.listeners) listener(msg, now);
}

function freeMessage(msg, data, now, inputName) {
  const f = probe.free;
  let c = f.controls[msg.key];
  if (!c) {
    c = f.controls[msg.key] = { key: msg.key, count: 0, last: 0, min: Infinity, max: -Infinity, peakRate: 0, input: inputName, windowStart: now, windowCount: 0, lastAt: 0 };
    f.order.push(msg.key);
  }
  c.count++;
  c.last = msg.value;
  c.min = Math.min(c.min, msg.value);
  c.max = Math.max(c.max, msg.value);
  c.lastAt = now;
  if (now - c.windowStart >= 250) {
    c.peakRate = Math.max(c.peakRate, Math.round((c.windowCount * 1000) / (now - c.windowStart)));
    c.windowStart = now;
    c.windowCount = 0;
  }
  c.windowCount++;
  f.total++;
  freeLog.push(`${(now / 1000).toFixed(3)}  ${[...data].map(hex).join(" ").padEnd(10)} ${msg.key} = ${msg.value}`);
  if (freeLog.length > 40) freeLog.shift();
}

// ---------------------------------------------------------------- the control list

function allSections() {
  if (!probe.custom.length) return SECTIONS;
  return [...SECTIONS, { id: "custom", title: "Added by you", controls: probe.custom }];
}

const sectionTitleOf = (id) => allSections().find((s) => s.controls.some((c) => c.id === id))?.title ?? "";

/** The controls each part of the picture stands for. Study steps re-use a part, so they are left out. */
function controlsByPart() {
  const map = new Map();
  for (const s of allSections()) {
    for (const c of s.controls) {
      if (!c.part || c.study) continue;
      if (!map.has(c.part)) map.set(c.part, []);
      map.get(c.part).push(c);
    }
  }
  return map;
}

/** Which recorded control owns each message, leaving out the control being recorded now. */
function ownerMap(exceptId) {
  const owners = new Map();
  for (const [id, r] of Object.entries(probe.results)) {
    // A control recorded as sharing someone else's message does not own it.
    if (id === exceptId || r.status !== "mapped" || r.study || r.sharedWith) continue;
    // A platter sends by itself whenever the motor runs, so its messages never count as a deliberate move.
    const spins = r.kind === "pitch bend + cc pair";
    for (const m of r.messages) owners.set(m.key, { label: r.label, spins });
  }
  return owners;
}

// ---------------------------------------------------------------- mapping pass

function newStep(control) {
  // A study step repeats a move on a control that is already recorded, so it
  // listens only to that control's own messages when they are known.
  const subject = control.study ? probe.results[control.part] : null;
  return {
    control,
    keys: {}, // messages nobody owns yet
    shared: {}, // messages that belong to a control recorded earlier
    total: 0,
    firstAt: 0,
    firstStamp: 0,
    logStart: 0,
    lastAt: 0,
    closed: false,
    raw: [],
    log: [],
    owners: control.study ? new Map() : ownerMap(control.id),
    only: subject?.status === "mapped" ? new Set(subject.messages.map((m) => m.key)) : null,
    strayOwner: null,
    strayAt: 0,
  };
}

function passMessage(msg, data, now, stamp) {
  if (!pass.active) return;
  if (pass.idle) {
    if (pass.idle.phase !== "checking") return;
    const owner = ownerMap(null).get(msg.key);
    if (owner) pass.idle.owned.add(owner.label);
    else if (!probe.noise.includes(msg.key)) pass.idle.keys.add(msg.key);
    return;
  }
  const step = pass.step;
  if (!step) return;
  const owner = step.owners.get(msg.key);
  if (owner?.spins) {
    step.strayOwner = owner.label;
    step.strayAt = now;
    return;
  }
  if (!step.control.raw && step.log.length < LOG_LIMIT) {
    if (!step.log.length) step.logStart = stamp;
    step.log.push([Math.round((stamp - step.logStart) * 10) / 10, data[0], data[1] ?? 0, data[2] ?? 0]);
  }
  if (owner) {
    step.strayOwner = owner.label;
    step.strayAt = now;
    track(step.shared, msg).owner = owner.label;
    return;
  }
  if (step.closed || (step.only && !step.only.has(msg.key))) return;

  if (!step.total) {
    step.firstAt = now;
    step.firstStamp = stamp;
  }
  track(step.keys, msg);
  step.total++;
  step.lastAt = now;
  if (step.control.raw && step.raw.length < RAW_LIMIT) {
    step.raw.push([Math.round((stamp - step.firstStamp) * 10) / 10, data[0], data[1] ?? 0, data[2] ?? 0]);
  }
}

function track(bucket, msg) {
  let k = bucket[msg.key];
  if (!k) k = bucket[msg.key] = { key: msg.key, type: msg.type, channel: msg.channel, number: msg.number, count: 0, min: Infinity, max: -Infinity, first: msg.value, last: msg.value, distinct: new Set() };
  k.count++;
  k.min = Math.min(k.min, msg.value);
  k.max = Math.max(k.max, msg.value);
  k.last = msg.value;
  if (k.distinct.size < 130) k.distinct.add(msg.value);
  return k;
}

function summary(k) {
  const s = { key: k.key, type: k.type, channel: k.channel, number: k.number, count: k.count, min: k.min, max: k.max, first: k.first, last: k.last };
  if (k.distinct.size <= 8) s.values = [...k.distinct].sort((a, b) => a - b);
  if (k.owner) s.owner = k.owner;
  return s;
}

/** Values a relative encoder sends: a small step either side of 0 or of 64, never 64 itself. */
const encoderValue = (v) => (v >= 1 && v <= 5) || (v >= 59 && v <= 63) || (v >= 65 && v <= 69) || v >= 123;

/**
 * Messages a step or two apart: what an untouched knob or fader does when it
 * twitches. It can do that any number of times while a step is open, so the
 * count says nothing. An encoder also stays within a few values, but not
 * these ones.
 */
const isFlicker = (k) => k.type === "cc" && k.max - k.min <= 3 && !(k.distinct.size && [...k.distinct].every(encoderValue));

/** It did something: the value changed, or a note was switched on. */
const isActive = (k) => k.max > k.min || (k.type === "note" && k.max > 0);

/**
 * A message from the ignore list that is still only twitching. The ignore
 * list holds real controls (a knob resting near a tipping point), so once
 * one of them moves properly it has to count again.
 */
const isBackground = (k) => probe.noise.includes(k.key) && k.type === "cc" && k.max - k.min <= 3;

/** What a step has heard, leaving out background twitches. */
function heard(step) {
  const keys = {};
  let total = 0;
  for (const k of Object.values(step.keys)) {
    if (isBackground(k)) continue;
    keys[k.key] = k;
    total += k.count;
  }
  return { keys, total };
}

/** Messages heard in this step that belong to a control recorded earlier. */
function sharedHeard(step) {
  const keys = {};
  // A recorded knob that twitches while resting is not a move, however often it does it.
  const twitch = (k) => k.type === "cc" && k.max - k.min <= 3;
  for (const k of Object.values(step.shared)) if (!twitch(k)) keys[k.key] = k;
  return keys;
}

/** Everything a step knows, sorted into what can be recorded and what cannot. */
function assess(step) {
  const own = heard(step);
  const guess = own.total ? classify(own.keys) : null;
  // A step that works another control on purpose learns nothing from that control's messages.
  const shared = step.control.via ? [] : Object.values(sharedHeard(step));
  return { own, guess, shared, solid: Boolean(guess) && !guess.statusOnly };
}

const sampleOf = (step) => (step.log.length <= SAMPLE_HEAD + SAMPLE_TAIL ? step.log : [...step.log.slice(0, SAMPLE_HEAD), ...step.log.slice(-SAMPLE_TAIL)]);

/** Work out what kind of control produced these messages, and which of them are its own. */
function classify(keys) {
  // A twitch from some other knob must not outrank a button's two messages,
  // and neither must a status report: the unit sends a burst of notes that
  // stay at 0 alongside some controls (the FX paddles do this).
  const list = Object.values(keys).sort((a, b) => isFlicker(a) - isFlicker(b) || isActive(b) - isActive(a) || b.count - a.count);
  const top = list[0];
  const near = (a, b) => Math.abs(a.count - b.count) <= Math.max(2, 0.1 * Math.max(a.count, b.count));
  const partner = (test) => list.find((k) => k !== top && k.channel === top.channel && near(k, top) && test(k));

  let kind;
  let own = [top];
  if (top.type === "note") {
    kind = "button (note)";
  } else if (top.type === "pitchbend") {
    const cc = partner((k) => k.type === "cc");
    kind = cc ? "pitch bend + cc pair" : "pitch bend (14-bit)";
    if (cc) own = [top, cc];
  } else if (top.type === "cc") {
    const fine = partner((k) => k.type === "cc" && Math.abs(k.number - top.number) === 32);
    const bend = partner((k) => k.type === "pitchbend");
    if (fine) {
      kind = "14-bit cc";
      own = [top, fine].sort((a, b) => a.number - b.number); // coarse byte first
    } else if (bend) {
      kind = "pitch bend + cc pair";
      own = [bend, top];
    } else {
      const values = [...top.distinct];
      // A slide switch with three places sends 0, 1 and 2: small like a twitch, but it visits every value.
      const places = top.min === 0 && top.max <= 3 && values.length >= 3 && values.length === top.max + 1;
      if (places) kind = `switch (cc, ${values.length} positions)`;
      else if (values.every((v) => v === 0 || v === 127)) kind = "switch (cc 0/127)";
      else if (top.count >= 3 && values.length <= 6 && values.every(encoderValue)) kind = "relative encoder (likely)";
      else kind = "7-bit cc";
    }
  } else {
    kind = "other";
  }
  return {
    kind,
    weak: !kind.startsWith("switch (cc,") && own.every((k) => isFlicker(k) || (probe.noise.includes(k.key) && k.max - k.min <= 6)),
    statusOnly: own.every((k) => k.type === "note" && k.max === 0), // only "off" reports: no control was heard switching on
    messages: own.map(summary),
    also: list.filter((k) => !own.includes(k)).map((k) => ({ ...summary(k), flicker: isFlicker(k) })),
  };
}

const describe = (r) =>
  r.status === "none" ? "sends nothing" : `${r.kind} — ${r.messages.map((m) => m.key).join(" + ")}${r.sharedWith ? ` (shared with ${r.sharedWith.join(", ")})` : ""}`;

function startIdleCheck() {
  pass.idle = { phase: "checking", startedAt: performance.now(), keys: new Set(), owned: new Set() };
  refresh();
}

function startQueue(title, controls, index = 0) {
  pass.active = true;
  pass.title = title;
  pass.queue = controls;
  pass.index = index;
  pass.step = null;
  pass.last = "";
  pass.note = "";
  $("stepCard").hidden = false;
  startIdleCheck();
  $("stepCard").scrollIntoView({ block: "start" });
}

function startSection(sectionId) {
  const section = allSections().find((s) => s.id === sectionId);
  if (!section) return;
  const firstOpen = section.controls.findIndex((c) => !probe.results[c.id]);
  startQueue(section.title, section.controls, firstOpen === -1 ? 0 : firstOpen);
}

function stopPass() {
  pass.active = false;
  pass.step = null;
  pass.idle = null;
  $("stepCard").hidden = true;
  refresh();
}

function goTo(index) {
  if (index >= pass.queue.length) {
    const done = pass.queue.map((c) => probe.results[c.id]?.status);
    pass.note = `${pass.title} finished: ${done.filter((s) => s === "mapped").length} recorded, ${done.filter((s) => s === "none").length} marked as sending nothing.`;
    stopPass();
    return;
  }
  pass.index = Math.max(0, index);
  pass.step = newStep(pass.queue[pass.index]);
  refresh();
}

/** Space. The only way a control gets recorded. */
function confirmStep() {
  if (!pass.active) return;
  if (pass.idle) {
    if (pass.idle.phase !== "noisy") return;
    probe.noise = [...new Set([...probe.noise, ...pass.idle.keys])];
    save();
    pass.idle = null;
    goTo(pass.index);
    return;
  }
  const step = pass.step;
  const { control } = step;
  const { guess, shared, solid } = assess(step);
  if (!solid && !shared.length) return;
  const found = solid ? guess : classify(Object.fromEntries(shared.map((k) => [k.key, k])));
  const result = { id: control.id, label: control.label, section: sectionTitleOf(control.id), status: "mapped", ...found, capturedAt: new Date().toISOString() };
  if (!solid) {
    result.sharedWith = [...new Set(shared.map((k) => k.owner))];
    if (guess) result.also = [...guess.messages, ...guess.also];
  } else if (shared.length) result.shared = shared.map(summary);
  if (control.via) result.via = control.via;
  if (step.log.length) {
    result.sample = sampleOf(step);
    result.sampleOf = step.log.length;
  }
  if (control.study) result.study = true;
  if (control.raw) {
    probe.raw[control.id] = step.raw;
    result.rawSamples = step.raw.length;
    result.seconds = Math.round(step.lastAt - step.firstAt) / 1000;
    saveRaw();
  }
  probe.results[control.id] = result;
  save();
  pass.last = `Recorded ${control.label}: ${describe(result)}.`;
  goTo(pass.index + 1);
}

function skipStep() {
  if (!pass.active || pass.idle) return;
  const step = pass.step;
  const { control } = step;
  const result = { id: control.id, label: control.label, section: sectionTitleOf(control.id), status: "none", capturedAt: new Date().toISOString() };
  // Keep whatever did arrive, so "nothing" can be checked afterwards.
  const { guess } = assess(step);
  const stray = [...(guess ? [...guess.messages, ...guess.also] : []), ...Object.values(sharedHeard(step)).map(summary)];
  if (stray.length) result.heard = stray;
  if (step.log.length) {
    result.sample = sampleOf(step);
    result.sampleOf = step.log.length;
  }
  if (control.via) result.via = control.via;
  probe.results[control.id] = result;
  delete probe.raw[control.id];
  save();
  pass.last = `${control.label}: marked as sending nothing.`;
  goTo(pass.index + 1);
}

/** R: throw away what was heard for this control and listen again. */
function redo() {
  if (!pass.active) return;
  if (pass.idle) startIdleCheck();
  else goTo(pass.index);
}

function back() {
  if (pass.active && !pass.idle) goTo(pass.index - 1);
}

function tick() {
  const now = performance.now();
  const idle = pass.idle;
  if (pass.active && idle?.phase === "checking" && now - idle.startedAt >= IDLE_CHECK_MS) {
    if (idle.keys.size) {
      idle.phase = "noisy";
      refresh();
    } else {
      if (idle.owned.size) pass.last = `${[...idle.owned].join(", ")} was sending during the hands-off check. If that deck is playing, stop it.`;
      pass.idle = null;
      goTo(pass.index);
    }
  }
  const step = pass.step;
  if (pass.active && step?.total && step.control.timedMs && !step.closed && now - step.firstAt >= step.control.timedMs) step.closed = true;
  renderStep();
  renderFree();
}

// ---------------------------------------------------------------- storage and export

function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ results: probe.results, custom: probe.custom, noise: probe.noise }));
  } catch (err) {
    pass.note = `Could not save progress in this browser: ${err}`;
  }
}

function saveRaw() {
  try {
    localStorage.setItem(RAW_KEY, JSON.stringify(probe.raw));
  } catch {
    // Too big for this browser's storage; the recording stays in memory for this tab.
  }
}

function exportMap() {
  const all = allSections().flatMap((s) => s.controls);
  return {
    device: probe.inputs[0]?.name ?? null,
    exportedAt: new Date().toISOString(),
    note: "Recorded by the labelled mapping pass in docs/spikes/midi-probe. status 'none' means the control was marked as sending nothing.",
    ignoredBackground: probe.noise,
    notRecorded: all.filter((c) => !probe.results[c.id]).map((c) => c.id),
    controls: all.map((c) => probe.results[c.id]).filter(Boolean),
  };
}
probe.exportMap = exportMap;

/** Every control on one line, for reading the state of the pass as plain text. */
function reportText() {
  const msg = (m) => `${m.key} ${m.min}-${m.max} x${m.count}${m.values ? ` [${m.values.join(",")}]` : ""}${m.owner ? ` (${m.owner})` : ""}`;
  const lines = [];
  for (const s of allSections()) {
    lines.push(`# ${s.id} — ${s.title}`);
    for (const c of s.controls) {
      const r = probe.results[c.id];
      if (!r) lines.push(`${c.id} | -`);
      else if (r.status === "none") lines.push(`${c.id} | none`);
      else {
        const extra = [
          r.weak ? "WEAK" : "",
          r.sharedWith ? `shared with: ${r.sharedWith.join(", ")}` : "",
          r.also?.length ? `also: ${r.also.map(msg).join("; ")}` : "",
          r.shared?.length ? `owned by others: ${r.shared.map(msg).join("; ")}` : "",
        ].filter(Boolean);
        lines.push(`${c.id} | ${r.kind} | ${r.messages.map(msg).join(" + ")}${extra.length ? ` | ${extra.join(" | ")}` : ""}`);
      }
    }
  }
  lines.push(`# ignored background: ${probe.noise.join(", ") || "none"}`);
  return lines.join("\n");
}
probe.report = reportText;

/** Test hook: feed a message through the same path a real one takes. */
probe.inject = (bytes, stamp = performance.now()) => handleMessage(Uint8Array.from(bytes), stamp, "injected");

// ---------------------------------------------------------------- connection

let accessRequest = null; // one request only: each extra MIDIAccess object would deliver every message again

function listInputs(access) {
  probe.inputs = [...access.inputs.values()].map((i) => ({ name: i.name, manufacturer: i.manufacturer, state: i.state }));
  for (const input of access.inputs.values()) input.onmidimessage = (e) => handleMessage(e.data, e.timeStamp, e.target.name);
  renderStatus();
}

async function connect() {
  if (!probe.supported || probe.granted) return;
  try {
    accessRequest ??= navigator.requestMIDIAccess({ sysex: false });
    const access = await accessRequest;
    if (probe.granted) return;
    probe.granted = true;
    probe.error = null;
    listInputs(access);
    access.onstatechange = () => listInputs(access);
  } catch (err) {
    accessRequest = null;
    probe.error = String(err);
    renderStatus();
  }
}

// ---------------------------------------------------------------- rendering

function renderStatus() {
  const el = $("status");
  if (!probe.supported) el.innerHTML = '<span class="bad">This browser has no Web MIDI support. Use Chrome.</span>';
  else if (probe.error) el.innerHTML = `<span class="bad">MIDI access refused: ${esc(probe.error)}</span>`;
  else if (!probe.granted) el.innerHTML = "Not connected yet. Press <b>Connect</b> and allow MIDI access.";
  else if (!probe.inputs.length) el.innerHTML = '<span class="bad">Connected, but the browser sees no MIDI inputs. Is the Rane One plugged in?</span>';
  else el.innerHTML = `<span class="ok">Listening to ${esc(probe.inputs.map((i) => i.name).join(", "))}.</span>`;
  $("connect").hidden = probe.granted || !probe.supported;
}

/** The step card's text. Runs ten times a second, so it only sets text and button states. */
function renderStep() {
  if (!pass.active) return;
  const now = performance.now();
  let where = pass.title;
  let label;
  let place = "";
  let hint;
  let state;
  let detail = "";
  let canConfirm = false;
  let ready = false;

  if (pass.idle) {
    if (pass.idle.phase === "checking") {
      label = "Hands off the decks";
      hint = "Touch nothing for two seconds, so the page can learn what arrives by itself.";
      state = `Listening for background messages… ${Math.max(0, (IDLE_CHECK_MS - (now - pass.idle.startedAt)) / 1000).toFixed(1)}s`;
    } else {
      label = "Something sends by itself";
      hint = "That is normal for a knob resting near a tipping point. If a deck is playing, stop it and press R to check again.";
      state = `Heard with your hands off: ${[...pass.idle.keys].join(", ")}`;
      detail = "Press Space to ignore these messages from now on, or R to check again.";
      canConfirm = true;
    }
  } else {
    const step = pass.step;
    const { control } = step;
    where = `${pass.title} · ${pass.index + 1} of ${pass.queue.length}`;
    label = control.label;
    place = control.where ?? "";
    hint = control.hint ?? "";
    const { own, guess, shared, solid } = assess(step);
    if (!solid && shared.length) {
      const owners = [...new Set(shared.map((k) => k.owner))].join(", ");
      state = `Heard only ${shared.map((k) => k.key).join(", ")}, already recorded as ${owners}.`;
      detail = `If you touched ${owners} by mistake, just make the move on the ringed control now. If that message really came from the ringed control, press Space to record that the two share it.`;
      canConfirm = true;
    } else if (guess?.statusOnly) {
      state = `Heard ${own.total} messages, but nothing switched on.`;
      detail = `Only "off" reports so far (${Object.keys(own.keys).join(", ")}). That is the unit reporting its state, not this control. Make the move now, or if you have and this is all that shows, press S.`;
    } else if (!own.total) {
      state = "Nothing heard yet. Make the move now.";
      if (step.strayOwner && now - step.strayAt < 2000 && !control.via) detail = `That was ${step.strayOwner}, which is already recorded. This one is highlighted in the picture.`;
      else if (probe.results[control.id]) detail = `Recorded before: ${describe(probe.results[control.id])}. Press ← to leave it as it is.`;
    } else {
      const arriving = now - step.lastAt < ARRIVING_MS;
      const timed = control.timedMs;
      const clock = !timed ? "" : step.closed ? " · time is up" : ` · ${Math.max(0, (timed - (now - step.firstAt)) / 1000).toFixed(1)}s left`;
      state = `Heard ${own.total} messages${clock} · ${arriving ? "still arriving" : "quiet now"}`;
      const ranges = guess.messages.map((m) => `${m.key} (${m.min}–${m.max})`).join(" + ");
      const also = guess.also.length ? ` · also heard ${guess.also.map((m) => m.key + (m.flicker ? " (a flicker)" : "")).join(", ")}` : "";
      if (guess.weak) {
        detail = `Only a flicker so far: ${ranges}. If you have not moved it yet, that was another knob twitching: just make the move now. If you have moved it and this is all that shows, it sends nothing: press S.`;
      } else {
        detail = `Looks like: ${guess.kind} — ${ranges}${also}. Press Space when you have finished the move.`;
        ready = !arriving;
      }
      canConfirm = true;
    }
  }
  $("stepCard").classList.toggle("ready", ready);
  $("stepWhere").textContent = where;
  $("stepLabel").textContent = label;
  $("stepPlace").textContent = place;
  $("stepHint").textContent = hint;
  $("stepState").textContent = state;
  $("stepDetail").textContent = detail;
  $("stepLast").textContent = pass.last;
  $("btnConfirm").disabled = !canConfirm;
  $("btnConfirm").textContent = pass.idle ? "Ignore these (Space)" : "Confirm (Space)";
  $("btnRedo").textContent = pass.idle ? "Check again (R)" : "Clear and redo (R)";
  for (const id of ["btnBack", "btnSkip", "btnIdle"]) $(id).disabled = Boolean(pass.idle);
}

/** Colour the picture: the control to move now, and what has been recorded. */
function paintDeck() {
  const byPart = controlsByPart();
  const current = pass.active && !pass.idle ? pass.step?.control.part : null;
  for (const g of deckEl.querySelectorAll(".part")) {
    const controls = byPart.get(g.dataset.part) ?? [];
    const results = controls.map((c) => probe.results[c.id]);
    const mapped = results.filter((r) => r?.status === "mapped").length;
    g.classList.toggle("done", controls.length > 0 && mapped === controls.length);
    g.classList.toggle("partial", mapped > 0 && mapped < controls.length);
    g.classList.toggle("none", controls.length > 0 && mapped === 0 && results.every(Boolean));
    g.classList.toggle("inert", controls.length === 0);
    g.classList.toggle("on", g.dataset.part === current);
  }
  const ring = $("ring");
  const part = current && PARTS[current];
  if (!part) {
    ring.setAttribute("visibility", "hidden");
    return;
  }
  const b = bbox(part);
  const pad = 12;
  ring.setAttribute("x", b.x - pad);
  ring.setAttribute("y", b.y - pad);
  ring.setAttribute("width", b.w + pad * 2);
  ring.setAttribute("height", b.h + pad * 2);
  ring.setAttribute("rx", b.round ? b.w / 2 + pad : 10);
  ring.setAttribute("visibility", "visible");
}

const DEFAULT_CAPTION = "Hover over a control to see its name. Click one to record just that control.";

function captionFor(partId) {
  const controls = controlsByPart().get(partId) ?? [];
  if (!controls.length) return `${PARTS[partId]?.label ?? partId} — not part of the pass.`;
  return controls.map((c) => `${c.label}: ${probe.results[c.id] ? describe(probe.results[c.id]) : "not recorded yet"}`).join("  ·  ");
}

function renderLists() {
  $("passNote").textContent = pass.note;
  $("noise").hidden = !probe.noise.length;
  $("noiseList").textContent = probe.noise.join(", ");
  $("sections").innerHTML = allSections()
    .map((s) => {
      const done = s.controls.filter((c) => probe.results[c.id]).length;
      const verb = done === 0 ? "Start" : done < s.controls.length ? "Continue" : "Redo";
      const current = pass.active && pass.title === s.title;
      return `<div class="section${current ? " current" : ""}">
        <button data-section="${esc(s.id)}"${pass.active ? " disabled" : ""}>${verb}</button>
        <span class="title">${esc(s.title)}</span>
        <span class="dim">${done} of ${s.controls.length}</span>
        ${s.note ? `<span class="dim note">${esc(s.note)}</span>` : ""}
      </div>`;
    })
    .join("");

  const rows = allSections().flatMap((s) => s.controls.map((c) => probe.results[c.id]).filter(Boolean));
  $("results").innerHTML = rows.length
    ? rows
        .map((r) => {
          if (r.status === "none") return `<tr class="dim"><td>${esc(r.label)}</td><td colspan="4">sends nothing</td></tr>`;
          const msgs = r.messages.map((m) => esc(m.key)).join(" + ");
          const range = r.messages.map((m) => `${m.min}–${m.max}`).join(" / ");
          const also = r.also.length ? r.also.map((m) => esc(m.key)).join(", ") : "";
          const weak = (r.weak ? ' <span class="bad">only a flicker — redo</span>' : "") + (r.sharedWith ? ` <span class="dim">shared with ${esc(r.sharedWith.join(", "))}</span>` : "");
          return `<tr><td>${esc(r.label)}</td><td>${esc(r.kind)}${weak}</td><td>${msgs}</td><td>${range}</td><td>${r.messages[0].count}${also ? ` <span class="dim">· also ${also}</span>` : ""}</td></tr>`;
        })
        .join("")
    : '<tr class="dim"><td colspan="5">Nothing recorded yet.</td></tr>';
}

function refresh() {
  renderLists();
  $("report").textContent = reportText();
  paintDeck();
  renderStep();
  $("deckCaption").textContent = pass.active ? "The control to move is ringed in yellow." : DEFAULT_CAPTION;
}

function renderFree() {
  if ($("tab-free").hidden) return;
  const now = performance.now();
  const f = probe.free;
  $("freeControls").innerHTML = f.order
    .map((k, i) => {
      const c = f.controls[k];
      return `<tr class="${now - c.lastAt < 400 ? "hot" : ""}"><td>${i + 1}</td><td>${esc(c.key)}</td><td>${c.count}</td><td>${c.last}</td><td>${c.min}</td><td>${c.max}</td><td>${c.peakRate}</td><td>${esc(c.input)}</td></tr>`;
    })
    .join("");
  $("freeLog").textContent = freeLog.join("\n");
  $("freeLog").scrollTop = $("freeLog").scrollHeight;
}

function showTab(name) {
  for (const t of ["map", "live", "free"]) {
    $(`tab-${t}`).hidden = t !== name;
    $(`tabBtn-${t}`).classList.toggle("active", t === name);
  }
}

// ---------------------------------------------------------------- wiring

deckEl.innerHTML = deckSvg();

deckEl.onclick = (e) => {
  const id = e.target.closest(".part")?.dataset.part;
  if (!id || pass.active) return;
  const controls = controlsByPart().get(id);
  if (controls?.length) startQueue("Just this control", controls);
};
deckEl.onmouseover = (e) => {
  const id = e.target.closest(".part")?.dataset.part;
  if (id) $("deckCaption").textContent = captionFor(id);
};
deckEl.onmouseleave = () => {
  $("deckCaption").textContent = pass.active ? "The control to move is ringed in yellow." : DEFAULT_CAPTION;
};

$("connect").onclick = connect;
$("tabBtn-map").onclick = () => showTab("map");
$("tabBtn-live").onclick = () => showTab("live");
$("tabBtn-free").onclick = () => showTab("free");
$("sections").onclick = (e) => {
  const id = e.target.closest("button[data-section]")?.dataset.section;
  if (id) startSection(id);
};
$("btnBack").onclick = back;
$("btnRedo").onclick = redo;
$("btnSkip").onclick = skipStep;
$("btnIdle").onclick = () => pass.active && !pass.idle && startIdleCheck();
$("btnConfirm").onclick = confirmStep;
$("btnStop").onclick = stopPass;
$("noiseForget").onclick = () => {
  probe.noise = [];
  save();
  refresh();
};

$("addForm").onsubmit = (e) => {
  e.preventDefault();
  const label = $("addLabel").value.trim();
  if (!label) return;
  probe.custom.push({ id: `custom.${Date.now()}`, label, hint: "Move or press it." });
  $("addLabel").value = "";
  save();
  refresh();
};

$("download").onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(exportMap(), null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "rane-one-pass.json";
  a.click();
  URL.revokeObjectURL(url);
};

$("clearAll").onclick = () => {
  if (!confirm("Clear every recorded control? This cannot be undone.")) return;
  stopPass();
  probe.results = {};
  probe.custom = [];
  probe.raw = {};
  probe.noise = [];
  pass.note = "";
  save();
  saveRaw();
  refresh();
};

$("freeClear").onclick = () => {
  probe.free.controls = {};
  probe.free.order = [];
  probe.free.total = 0;
  freeLog.length = 0;
};

document.addEventListener("keydown", (e) => {
  if (!pass.active || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target instanceof window.HTMLInputElement && e.target.type === "text") return;
  const actions = {
    " ": confirmStep,
    r: redo,
    s: skipStep,
    b: () => !pass.idle && startIdleCheck(),
    ArrowLeft: back,
    Escape: stopPass,
  };
  const action = actions[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (!action) return;
  e.preventDefault();
  document.activeElement?.blur(); // otherwise Space also clicks whichever button has focus
  action();
});

// Another tab of this page recorded something: show it here too, so a tab
// that is only watching never holds (or saves) an older copy.
window.addEventListener("storage", (e) => {
  if (e.key !== STORE_KEY || pass.active) return;
  const s = loadJson(STORE_KEY);
  probe.results = s.results ?? {};
  probe.custom = s.custom ?? [];
  probe.noise = s.noise ?? [];
  refresh();
});

renderStatus();
refresh();
setInterval(tick, 100);

// Reconnect without a click when this address already has permission.
navigator.permissions
  ?.query({ name: "midi" })
  .then((p) => p.state === "granted" && connect())
  .catch(() => {});
