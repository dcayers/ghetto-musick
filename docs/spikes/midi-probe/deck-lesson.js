/* global window, document, navigator, performance, fetch, localStorage, location, confirm, requestAnimationFrame */
import { createDeckState, messageOf } from "./deck-state.js";
import { mountMirror } from "./deck-mirror.js";
import { PARTS, bbox } from "./layout.js";
import { DECK_LESSONS, actionOf, deckLessonById, nameOf, whereOf } from "./deck-lessons.js";
import { RATINGS, WITHIN, changeSince, createFindRound, createMixerRound, fill, lastTimeFor, missText, pickFindRound, ratingOf, seconds, summariseFind, summariseMixer, twinOf, worstOf } from "./deck-lesson-engine.js";

/**
 * Lesson group 1, "Know your deck": find a control by its name, and set the
 * mixer from a picture and then from words.
 *
 * The lessons are data, in deck-lessons.js; what counts as an answer, and the
 * scoring, are in deck-lesson-engine.js. This file is the page around them.
 *
 * Read-only towards the hardware: it listens to MIDI and never sends any.
 * It makes no sound at all.
 */

const ROUNDS_KEY = "deck-lesson-rounds-v1";
const MAX_ROUNDS = 40; // kept per area, or per set
const FLIP_KEY = "rane-one-live-flip-v1"; // the live check's record of parts drawn the other way round
const HOT_MS = 350; // how long a part stays lit after its last message
// The close-ups, in the picture's units, and the page layout each one suits.
const VIEWS = {
  mixer: { box: "596 92 262 600", layout: "tall" },
  deck1: { box: "92 92 516 602", layout: "square" },
  deck2: { box: "847 92 516 602", layout: "square" },
  front: { box: "92 698 1274 102", layout: "wide" },
};
const SVG_NS = "http://www.w3.org/2000/svg";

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
const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);

let lesson = deckLessonById(location.hash.slice(1)) ?? DECK_LESSONS[0];
const groupsOf = (l) => l.areas ?? l.sets;
const chosen = { find: DECK_LESSONS[0].areas[0].id, mixer: DECK_LESSONS[1].sets[0].id };
const group = () => groupsOf(lesson).find((g) => g.id === chosen[lesson.id]);
const isFind = () => lesson.id === "find";

const state = {
  round: null, // from the engine while one is running
  channel: 1,
  shownId: null, // the finished round on show
  note: null, // the last thing worth telling the player: { type, part }
  midi: "Connecting to MIDI…",
  mapNote: "",
};

let deckState = null;
let mirror = null;
const flipped = new Set(read(FLIP_KEY) ?? []);
let rounds = read(ROUNDS_KEY);
if (!Array.isArray(rounds)) rounds = [];
const roundsOf = (lessonId, groupId) => rounds.filter((r) => r.lesson === lessonId && r.group === groupId);
const mine = () => roundsOf(lesson.id, chosen[lesson.id]);
const saveRounds = () => {
  try {
    localStorage.setItem(ROUNDS_KEY, JSON.stringify(rounds));
  } catch {
    // Not saved; the rounds stay in memory for this visit.
  }
};
const summarise = (r) => (r.lesson === "find" ? summariseFind(r) : summariseMixer(r));

// ---------------------------------------------------------------- running a round

/**
 * Draw, and rest the keyboard on the question: the button just pressed may be
 * disabled by now, and a key pressed on a disabled button goes nowhere.
 */
function renderAndFocus() {
  render();
  if (state.round) $("ask").focus({ preventScroll: true });
}

function start() {
  if (state.round || !deckState) return;
  const now = performance.now();
  state.round = isFind() ? createFindRound(pickFindRound(group(), lesson.size, mine()), deckState) : createMixerRound(group(), state.channel, deckState);
  state.round.start(now);
  state.shownId = null;
  state.note = null;
  renderAndFocus();
  $("prompt").scrollIntoView({ block: "nearest" });
}

/** The main button, and the space bar: check a setting, or go on. */
function go() {
  const { round } = state;
  if (!round) return;
  const now = performance.now();
  if (round.phase === "answered") {
    round.next(now);
    state.note = null;
    if (round.phase === "done") finish();
  } else if (!isFind() && round.check(now)) state.note = null;
  renderAndFocus();
}

function hint() {
  state.round?.hint();
  renderAndFocus();
}

function skip() {
  if (!isFind()) return;
  state.round?.skip(performance.now());
  state.note = null;
  renderAndFocus();
}

function stop() {
  state.round = null;
  state.note = null;
  render();
}

function finish() {
  const { round } = state;
  const saved = { id: Date.now(), at: new Date().toISOString(), lesson: lesson.id, group: group().id, items: round.items };
  if (!isFind()) {
    saved.channel = round.channel;
    const r3 = (x) => Math.round(x * 1000) / 1000;
    saved.items = round.items.map((i) => ({ ...i, places: i.places.map((p) => ({ part: p.part, at: r3(p.at), now: r3(p.now) })) }));
  }
  rounds.push(saved);
  const drop = new Set(mine().slice(0, -MAX_ROUNDS));
  rounds = rounds.filter((r) => !drop.has(r));
  saveRounds();
  state.round = null;
  state.shownId = saved.id;
}

// ---------------------------------------------------------------- the picture

let ring = null;
let shownTargets = "";

function buildDeck() {
  if (!deckState) return;
  mirror = mountMirror($("deck"), deckState, { flipped });
  shownTargets = "";
  ring = document.createElementNS(SVG_NS, "rect");
  ring.setAttribute("class", "here");
  mirror.svg.append(ring);
  point();
}

/** Show the section of the unit in play. A deck's section follows the prompt, which names the deck anyway. */
function closeUp() {
  let key = "mixer";
  if (isFind() && group().id === "front") key = "front";
  else if (isFind() && ["deck", "pads"].includes(group().id)) key = state.round?.item()?.part.split(".")[0] ?? "deck1";
  mirror.svg.setAttribute("viewBox", VIEWS[key].box);
  $("layout").className = `layout ${VIEWS[key].layout}`;
}

/** Light what may be lit: the control to find, once it is no secret, or the controls to set and where they go. */
function point() {
  if (!mirror) return;
  closeUp();
  const { round } = state;
  let parts = [];
  let targets = [];
  if (round && isFind() && round.lit) parts = [round.item().part];
  if (round && !isFind() && round.phase !== "done") {
    parts = round.ask().places.map((p) => p.part);
    if (round.lit) targets = round.ask().places.map((p) => ({ ...p, within: WITHIN }));
  }
  $("deck").classList.toggle("pointing", parts.length > 0);
  for (const g of mirror.svg.querySelectorAll(".part")) g.classList.toggle("focus", parts.includes(g.dataset.part));
  // The ring is for the one control to find; settings have the yellow marks, which sit where the control should go.
  const at = isFind() && parts.length ? bbox(PARTS[parts[0]]) : null;
  ring.setAttribute("visibility", at ? "visible" : "hidden");
  if (at) {
    const pad = 4;
    for (const [k, v] of Object.entries({ x: at.x - pad, y: at.y - pad, width: at.w + pad * 2, height: at.h + pad * 2, rx: at.round ? at.w : 6 })) ring.setAttribute(k, v);
    ring.classList.toggle("found", round.phase === "answered" && !round.item().skipped);
  }
  const key = JSON.stringify(targets);
  if (key !== shownTargets) {
    shownTargets = key;
    mirror.setTargets(targets, performance.now());
  }
}

/**
 * What lights up in blue. During a round only what a hand has really moved:
 * a resting knob that twitches would otherwise light up by itself, and could
 * give the answer away. The platters stay dark, so a running motor does not
 * hold them lit.
 */
function isHot(c) {
  if (c.cat === "platter") return false;
  if (c.held) return true;
  const recent = performance.now() - c.lastAt < HOT_MS;
  return recent && (!state.round || state.round.hasMoved(c.id));
}

function step() {
  mirror?.draw(isHot);
  if (state.round && !isFind()) renderReady();
}
function frame() {
  step();
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- the prompt

function lines(box, ...items) {
  box.replaceChildren(...items.filter(Boolean).map(([text, cls]) => el("p", text, cls)));
}

/** What to say about a control that was moved but was not the one. */
function otherText(part, asked) {
  const twin = twinOf(part) === asked;
  return `That was ${nameOf(part)}.${twin ? ` Right control, wrong ${part.startsWith("deck") ? "deck" : "channel"}.` : ""}`;
}

function renderFind() {
  const { round, note } = state;
  const item = round.item();
  const last = round.items.length === round.size;
  $("count").textContent = `${group().name} · ${round.items.length} of ${round.size}`;
  $("ask").textContent = nameOf(item.part);
  $("ask").className = "";
  $("how").textContent = actionOf(item.part).how;
  $("sound").textContent = "";
  const where = `Where it is: ${whereOf(item.part)}`;
  const answered = round.phase === "answered";
  const box = $("answer");
  if (answered && item.skipped) lines(box, ["Skipped.", "result"], [where]);
  else if (answered) {
    const how = item.first ? "" : item.wrongs.length ? `, after ${item.wrongs.length} other${item.wrongs.length === 1 ? "" : "s"}` : ", with the hint";
    const pressed = item.part.endsWith(".scroll") && note?.id?.endsWith("scrollPress");
    lines(box, [`Found in ${seconds(item.ms)}${how}.`, "found"], actionOf(item.part).after && [actionOf(item.part).after], actionOf(item.part).about && [actionOf(item.part).about], pressed && ["You pressed it, which loads a track. Eject it before you go on."]);
  } else if (note?.type === "unknown") lines(box, ["The page heard a button it has no name for.", "result"], ["That happens with Shift held down, or with the pads out of Hot Cue mode. It does not count."], round.lit && [where]);
  else if (note?.type === "putback") lines(box, [`${sentence(nameOf(note.part))}: putting things back does not count.`], round.lit && [where]);
  else if (item.wrongs.length) {
    const wrong = item.wrongs[item.wrongs.length - 1];
    lines(box, [otherText(wrong, item.part), "other"], actionOf(wrong).after && [actionOf(wrong).after, "dim"], [`The one to find is lit on the picture now. ${where}`]);
  } else if (item.hinted) lines(box, ["It is lit on the picture.", "other"], [where]);
  else lines(box, ["Listening. Move or press it on your deck.", "dim"]);
  setGo(answered ? (last ? "See the round" : "Next") : "Next", answered);
  $("hint").hidden = answered;
  $("hint").disabled = round.lit;
  $("skip").hidden = answered;
}

/** One line per control in a setting: where it is, and how far from where it was asked to be. */
const placeLine = (p) => {
  const off = p.now - p.at;
  return `${nameOf(p.part)}: ${Math.round(p.now * 100)}%, asked for ${Math.round(p.at * 100)}%. ${sentence(missText(p.part, off))}.`;
};

function renderMixer() {
  const { round, note } = state;
  const ask = round.ask();
  const half = round.size / 2;
  const answered = round.phase === "answered";
  $("count").textContent = `${group().name} · ${ask.shown ? "on the picture" : "in words only"} · ${(round.index % half) + 1} of ${half}`;
  $("ask").textContent = fill(ask.setting.words, round.channel);
  $("ask").className = ask.setting.words.length > 50 ? "long" : "";
  $("how").textContent = answered ? "" : round.lit ? "Match the yellow mark on the picture. It goes green when you are on it." : "The control is lit on the picture, but not where to put it.";
  $("sound").textContent = `What it does: ${fill(ask.setting.sound, round.channel)}`;
  const box = $("answer");
  if (answered) {
    const item = round.item();
    const rating = ratingOf(worstOf(item).off);
    const word = ["On target.", "Close.", "Not there yet."][rating];
    lines(box, [word, rating === 0 ? "found" : rating === 1 ? "other" : "result"], ...item.places.map((p) => [placeLine(p)]), rating > 0 && [ask.setting.tip, "dim"]);
  } else if (note?.type === "other") lines(box, [`That is ${nameOf(note.part)}. This setting does not ask for it.`, "other"], ["", "ready dim"]);
  else lines(box, ["", "ready dim"]);
  setGo(answered ? (round.index + 1 < round.size ? "Next" : "See the round") : "Check it", answered);
  $("hint").hidden = answered || ask.shown;
  $("hint").disabled = round.lit;
  $("skip").hidden = true;
  readyKey = "";
  renderReady();
}

let readyKey = "";
/** Whether the setting can be checked yet, and if not, what is missing. */
function renderReady() {
  const { round } = state;
  if (round.phase !== "open") return;
  const { unknown, moved, ready } = round.status();
  const text = unknown.length
    ? `Move ${unknown.map(nameOf).join(" and ")} a little, so the page can see where ${unknown.length > 1 ? "they are" : "it is"}.`
    : !moved
      ? "Listening. If it is already there, move it away and bring it back."
      : "Press “Check it” when you are happy with it.";
  if (text === readyKey) return;
  readyKey = text;
  const line = $("answer").querySelector(".ready");
  if (line) line.textContent = text;
  $("go").disabled = !ready;
}

function setGo(text, enabled) {
  $("go").replaceChildren(text, el("kbd", "Space"));
  $("go").disabled = !enabled;
}

// ---------------------------------------------------------------- results

const beforeOf = (r) => {
  const all = roundsOf(r.lesson, r.group);
  return all[all.indexOf(r) - 1] ?? null;
};
const table = (cls, head) => {
  const t = el("table", undefined, cls);
  if (head) {
    const row = el("tr");
    row.append(...head.map((h) => el("th", h)));
    t.createTHead().append(row);
  }
  t.append(el("tbody"));
  return t;
};
const changeCell = (change) => el("td", change?.text ?? "", change ? `small ${change.better ? "better" : "worse"}` : "");

function findFocus({ part, why, instead, ms }) {
  const where = `Where it is: ${whereOf(part)}`;
  if (why === "skipped") return `${nameOf(part)}, which you skipped. ${where}`;
  if (why === "wrong") return `telling ${nameOf(part)} from ${nameOf(instead)}. ${where}`;
  if (why === "hinted") return `${nameOf(part)}, without the hint. ${where}`;
  return `${nameOf(part)}, your slowest at ${seconds(ms)}. ${where}`;
}

function findRows(r) {
  const all = roundsOf(r.lesson, r.group);
  const t = table("items", ["Control", "How it went", "Time", "Last time"]);
  for (const i of r.items) {
    const how = i.skipped ? "skipped" : i.first ? "first time" : i.wrongs.length ? `after ${i.wrongs.map(nameOf).join(", ")}` : "with the hint";
    const was = lastTimeFor(i.part, all, all.indexOf(r));
    const row = el("tr");
    row.append(el("td", nameOf(i.part)), el("td", how, i.first ? "r0" : "r2"), el("td", i.ms === null ? "–" : seconds(i.ms)));
    row.append(was === null ? el("td", "not found before", "dim small") : el("td", `${seconds(was)}${i.ms === null ? "" : i.ms < was ? " · quicker now" : " · slower now"}`, `small ${i.ms !== null && i.ms < was ? "better" : "dim"}`));
    t.tBodies[0].append(row);
  }
  return t;
}

function mixerRows(r) {
  const set = groupsOf(deckLessonById("mixer")).find((s) => s.id === r.group);
  const t = table("items", ["Setting", "On the picture", "In words only"]);
  for (const s of set.settings) {
    const row = el("tr");
    row.append(el("td", fill(s.words, r.channel)));
    for (const shown of [true, false]) {
      const item = r.items.find((i) => i.key === s.key && i.shown === shown);
      const { part, off } = worstOf(item);
      row.append(el("td", missText(part, off) + (item.hinted ? ", with the hint" : ""), `r${ratingOf(off)}`));
    }
    t.tBodies[0].append(row);
  }
  return t;
}

function renderSummary() {
  const box = $("summary");
  box.replaceChildren();
  const r = state.round ? null : rounds.find((x) => x.id === state.shownId);
  if (!r) return;
  const sum = summarise(r);
  const before = beforeOf(r);
  const was = before && summarise(before);
  const number = mine().indexOf(r) + 1;
  box.append(el("p", `Round ${number}: ${sum.complete ? "complete. Close enough counts." : "not there yet, and it is kept to compare with."}`, `headline ${sum.complete ? "complete" : ""}`));
  const t = table("stats");
  for (const s of sum.stats) {
    const row = el("tr");
    row.append(el("th", s.label), el("td", s.value), el("td", `target: ${s.target}`, "dim"), el("td", RATINGS[s.rating], `rating r${s.rating}`), changeCell(changeSince(s, was)));
    t.tBodies[0].append(row);
  }
  box.append(t);
  let focus;
  if (r.lesson === "find") focus = findFocus(sum.focus);
  else {
    const setting = groupsOf(lesson).find((s) => s.id === r.group).settings.find((s) => s.key === sum.focus.key);
    const words = fill(setting.words, r.channel);
    const others = groupsOf(lesson).filter((g) => g.id !== r.group).map((g) => g.name);
    if (sum.focus.landed) focus = `nothing in this set, every setting landed. Try ${others.join(" or ")}, or the other channel.`;
    else focus = sum.focus.hinted ? `“${words}”, without the picture. ${setting.tip}` : `“${words}”: you had ${nameOf(sum.focus.part)} ${missText(sum.focus.part, sum.focus.off)}. ${setting.tip}`;
  }
  box.append(el("p", `One thing to work on: ${focus}`), r.lesson === "find" ? findRows(r) : mixerRows(r));
}

function renderRounds() {
  const list = mine();
  $("roundsTitle").textContent = `Your rounds: ${group().name}`;
  $("roundsEmpty").hidden = list.length > 0;
  $("roundsTable").hidden = $("forget").hidden = list.length === 0;
  $("forget").disabled = Boolean(state.round);
  const body = $("roundsBody");
  body.replaceChildren();
  if (!list.length) return;
  const labels = summarise(list[0]).stats.map((s) => s.label);
  $("roundsHead").replaceChildren(...["Round", ...(isFind() ? [] : ["Channel"]), "Result", ...labels].map((h) => el("th", h)));
  for (let i = list.length - 1; i >= 0; i--) {
    const r = list[i];
    const sum = summarise(r);
    const was = i > 0 ? summarise(list[i - 1]) : null;
    const row = el("tr", undefined, r.id === state.shownId ? "shown" : "");
    const pick = el("button", `Round ${i + 1}`, "pick");
    pick.disabled = Boolean(state.round);
    pick.onclick = () => {
      state.shownId = r.id;
      render();
    };
    const first = el("td");
    first.append(pick, el("div", new Date(r.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }), "dim small"));
    row.append(first);
    if (!isFind()) row.append(el("td", String(r.channel)));
    row.append(el("td", sum.complete ? "complete" : "not yet", sum.complete ? "rating r0" : "dim"));
    for (const s of sum.stats) {
      const cell = el("td");
      const change = changeSince(s, was);
      cell.append(el("div", s.value, `r${s.rating}`));
      if (change) cell.append(el("div", change.text, `small ${change.better ? "better" : "worse"}`));
      row.append(cell);
    }
    body.append(row);
  }
}

// ---------------------------------------------------------------- the page around it

function render() {
  const { round } = state;
  const busy = Boolean(round);
  for (const id of ["lessonPick", "groupPick", "channelPick"]) $(id).disabled = busy;
  $("start").disabled = busy || !deckState;
  $("stop").disabled = !busy;
  $("round").hidden = !busy;
  // The instructions make way for the question and the results, so that the whole picture fits beside them.
  $("intro").hidden = $("before").hidden = busy || state.shownId !== null;
  $("start").textContent = mine().length ? "Start another round" : "Start a round";
  $("midi").textContent = state.midi + state.mapNote;
  if (busy) (isFind() ? renderFind : renderMixer)();
  renderSummary();
  renderRounds();
  point();
}

function renderLesson() {
  $("lessonName").textContent = lesson.title;
  document.title = `${lesson.name} · Know your deck`;
  $("lessonBlurb").textContent = lesson.blurb;
  $("lessonSteps").replaceChildren(...lesson.steps.map((s) => el("li", s)));
  $("lessonPick").value = lesson.id;
  $("channelLabel").hidden = isFind();
  $("groupLabel").textContent = isFind() ? "Area" : "Set";
  $("groupPick").replaceChildren(...groupsOf(lesson).map((g) => {
    const o = el("option", g.name);
    o.value = g.id;
    return o;
  }));
  $("groupPick").value = chosen[lesson.id];
  $("keyWanted").textContent = isFind() ? "the control to find, once you ask or guess wrong" : "where the control should go";
  $("keyMet").textContent = isFind() ? "found" : "yours is there";
  renderGroup();
}

function renderGroup() {
  state.shownId = null;
  const before = isFind() ? group().before : ["Nothing has to be set first. A control the page has not seen yet will ask to be moved.", "This page makes no sound. To hear what a setting does, play a track in Serato on the channel you picked."];
  $("beforeList").replaceChildren(...before.map((b) => el("li", b)));
  $("leftOut").textContent = group().leftOut ?? "";
  buildDeck();
  render();
}

// ---------------------------------------------------------------- MIDI

function onMidi(data, stamp) {
  if (!deckState) return;
  const msg = messageOf(data);
  const owners = deckState.handle(msg, stamp);
  const { round } = state;
  if (!round) return;
  const e = round.hear(owners, msg, stamp);
  if (!owners && isFind() && round.phase === "open" && msg.type === "note" && msg.value > 0) state.note = { type: "unknown" };
  else if (!e || e.type === "again") return;
  // A control that keeps moving says the same thing again; there is nothing new to draw.
  else if (state.note?.type === e.type && state.note.part === e.part) return;
  else state.note = { ...e, id: owners[0].id };
  render();
}

async function connectMidi() {
  if (!("requestMIDIAccess" in navigator)) {
    state.midi = "This browser has no Web MIDI. Open the page in Chrome to use your deck.";
    render();
    return;
  }
  try {
    const access = await navigator.requestMIDIAccess({ sysex: false });
    const listen = () => {
      const inputs = [...access.inputs.values()];
      for (const input of inputs) input.onmidimessage = (e) => onMidi(e.data, e.timeStamp);
      state.midi = inputs.length ? `Listening to ${inputs.map((i) => i.name).join(", ")}.` : "No MIDI device found. Plug in the Rane One.";
      render();
    };
    access.onstatechange = listen;
    listen();
  } catch (err) {
    state.midi = `No access to your deck (${err.name}). These lessons need Chrome with MIDI allowed.`;
    render();
  }
}

async function loadMap() {
  try {
    deckState = createDeckState(await (await fetch("./rane-one-map.json")).json());
    buildDeck();
  } catch (err) {
    state.mapNote = ` The control map did not load, so the lessons cannot start (${err.message}).`;
  }
  render();
}

// ---------------------------------------------------------------- wiring

$("lessonPick").replaceChildren(...DECK_LESSONS.map((l) => {
  const o = el("option", `${l.number}. ${l.name}`);
  o.value = l.id;
  return o;
}));
$("lessonPick").onchange = (e) => {
  location.hash = e.target.value;
};
$("groupPick").onchange = (e) => {
  chosen[lesson.id] = e.target.value;
  renderGroup();
};
$("channelPick").onchange = (e) => {
  state.channel = Number(e.target.value);
};
$("start").onclick = start;
$("stop").onclick = stop;
$("go").onclick = go;
$("hint").onclick = hint;
$("skip").onclick = skip;
$("forget").onclick = () => {
  const list = mine();
  if (state.round || !confirm(`Forget all ${list.length} saved rounds of ${group().name}? This cannot be undone.`)) return;
  rounds = rounds.filter((r) => !list.includes(r));
  saveRounds();
  state.shownId = null;
  render();
};
window.addEventListener("hashchange", () => {
  const next = deckLessonById(location.hash.slice(1));
  if (!next || next === lesson || state.round) return;
  lesson = next;
  renderLesson();
});
// One hand is on the deck, so a round can be run with two keys.
document.addEventListener("keydown", (e) => {
  if (!state.round || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key.toLowerCase() === "h") hint();
  else if (e.key === " " && !(e.target.closest?.("button, select, a"))) {
    e.preventDefault();
    if (!$("go").disabled) go();
  }
});

/** For checking the page without the deck: feed it MIDI bytes and read what it made of them. */
window.__deckLesson = {
  state,
  inject: (bytes, stamp = performance.now()) => onMidi(Uint8Array.from(bytes), stamp),
  deck: () => deckState,
  rounds: () => rounds,
  targets: () => mirror?.check() ?? null,
  // A hidden page may get no animation frames; this runs one by hand.
  tick: step,
};

renderLesson();
await loadMap();
connectMidi();
requestAnimationFrame(frame);
