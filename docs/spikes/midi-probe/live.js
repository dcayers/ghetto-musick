/* global window, document, fetch, localStorage, setInterval, performance */
import { SECTIONS } from "./controls.js";
import { bothEnds, createDeckState, isSlider } from "./deck-state.js";
import { mountMirror } from "./deck-mirror.js";

/**
 * Live check: the picture of the unit mirrors the unit.
 *
 * It reads rane-one-map.json, the map the pass produced, so it tests that
 * file: press or move anything and the matching part lights up, and knobs,
 * faders and switches are drawn where they really are. It also keeps the
 * lowest and highest value each slider and knob reaches.
 *
 * The state lives in deck-state.js and the drawing in deck-mirror.js, so a
 * lesson can use both. This file is only the tab: the tables, the saving and
 * the wiring to probe.js, which owns the one MIDI connection.
 *
 * Read-only like the rest of the page. It never changes the saved map.
 */

const STORE_KEY = "rane-one-live-v1";
const FLIP_KEY = "rane-one-live-flip-v1"; // parts whose direction was turned round by a click
const HOT_MS = 350; // how long a part stays lit after its last message

const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const read = (key) => {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
};

const probe = window.__probe;
const partOf = new Map(SECTIONS.flatMap((s) => s.controls).map((c) => [c.id, c.part]));
const flipped = new Set(read(FLIP_KEY) ?? []);
const live = (window.__live = { ready: false, error: null, state: null, mirror: null, flipped, drawn: -1 });

// ---------------------------------------------------------------- saving

/** Only the tab that is showing the live check saves, so a tab that is just watching cannot overwrite the run. */
function save() {
  if ($("tab-live").hidden) return;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(live.state.snapshot()));
  } catch {
    // Not saved; the run stays in memory for this tab.
  }
}

// ---------------------------------------------------------------- rendering

function reportText() {
  const { state } = live;
  const lines = state.controls.map((c) => {
    const bits = [c.id, c.cat, c.seen ? "reacted" : "-"];
    if (isSlider(c)) bits.push(c.lo === null ? "-" : `${c.lo}-${c.hi}`, c.now === null ? "" : `now ${c.now}`, bothEnds(c) ? "both ends" : "");
    if (c.values.size) bits.push(`values ${[...c.values].sort((a, b) => a - b).join(",")}`);
    bits.push(`x${c.count}`);
    return bits.filter(Boolean).join(" | ");
  });
  for (const u of Object.values(state.unknown)) lines.push(`NOT IN MAP ${u.key} | ${u.lo}-${u.hi} | last ${u.last} | x${u.count}`);
  for (const part of flipped) lines.push(`TURNED ROUND ${part}`);
  return lines.join("\n");
}
live.report = () => (live.ready ? reportText() : "");

function valueText(c) {
  if (c.cat === "button") return c.held ? "held down" : "let go";
  if (c.cat === "switch") return `position value ${c.now}${c.values.size > 1 ? ` · seen so far: ${[...c.values].sort((a, b) => a - b).join(", ")}` : ""}`;
  if (c.cat === "encoder") return `sent ${c.now}`;
  if (c.cat === "platter") return `${(((c.pos / 10) % 360) + 360) % 360 | 0}° · ${(c.pos / 3600).toFixed(2)} turns from where it started`;
  return `${c.now} · lowest ${c.lo} · highest ${c.hi} · full scale 0–${c.top}${bothEnds(c) ? " · both ends reached" : ""}`;
}

function render() {
  if ($("tab-live").hidden) return;
  if (live.error) {
    $("liveLast").textContent = "Could not load rane-one-map.json";
    $("liveValue").textContent = live.error;
    return;
  }
  const { state } = live;
  const now = performance.now();
  live.mirror.draw((c) => c.held || now - c.lastAt < HOT_MS);

  const last = state.last;
  if (last) {
    // A shared message lights both of its controls, so name them all.
    const names = last.keys.flatMap((k) => state.byKey.get(k)).filter((c, i, a) => a.indexOf(c) === i && c.lastAt === last.lastAt);
    $("liveLast").textContent = names.map((c) => c.label).join("  /  ");
    $("liveValue").textContent = valueText(last);
  } else {
    $("liveLast").textContent = "Touch any control";
    $("liveValue").textContent = "";
  }

  if (live.drawn === state.changes) return;
  live.drawn = state.changes;
  const drawn = state.controls.filter((c) => c.part);
  const sliders = drawn.filter(isSlider);
  $("liveCount").textContent =
    `Reacted in this run: ${drawn.filter((c) => c.seen).length} of ${drawn.length} controls · sliders and knobs at both ends: ${sliders.filter(bothEnds).length} of ${sliders.length}`;
  $("liveTodo").textContent = drawn.filter((c) => !c.seen).map((c) => c.label).join("  ·  ") || "Nothing: every control has reacted.";
  $("liveRanges").innerHTML = sliders
    .map((c) => {
      const cells = c.lo === null ? '<td colspan="3">not moved yet</td>' : `<td>${c.now ?? ""}</td><td>${c.lo}</td><td>${c.hi}</td>`;
      return `<tr class="${c.lo === null ? "dim" : ""}"><td>${esc(c.label)}</td>${cells}<td>${bothEnds(c) ? '<span class="ok">yes</span>' : ""}</td></tr>`;
    })
    .join("");
  const unknown = Object.values(state.unknown);
  $("liveUnknown").innerHTML = unknown.length
    ? unknown.map((u) => `<tr><td>${esc(u.key)}</td><td>${u.count}</td><td>${u.last}</td><td>${u.lo}</td><td>${u.hi}</td></tr>`).join("")
    : '<tr class="dim"><td colspan="5">None so far.</td></tr>';
  $("liveReport").textContent = reportText();
  save();
}

// ---------------------------------------------------------------- wiring

$("liveReset").onclick = () => {
  if (!live.ready) return;
  localStorage.removeItem(STORE_KEY);
  live.state.restore();
};

// Clicking a knob, slider or switch on the picture turns its direction round.
$("liveDeck").addEventListener("click", (e) => {
  const part = live.mirror?.flippableAt(e.target);
  if (!part) return;
  if (!flipped.delete(part)) flipped.add(part);
  localStorage.setItem(FLIP_KEY, JSON.stringify([...flipped]));
  live.drawn = -1;
});

// A tab that is only watching picks up the run from the tab that is recording it.
window.addEventListener("storage", (e) => {
  if (!live.ready || !$("tab-live").hidden) return;
  if (e.key === STORE_KEY) live.state.restore(read(STORE_KEY));
  if (e.key === FLIP_KEY) {
    flipped.clear();
    for (const part of read(FLIP_KEY) ?? []) flipped.add(part);
  }
});

try {
  live.state = createDeckState(await (await fetch("./rane-one-map.json")).json(), partOf);
  live.state.restore(read(STORE_KEY));
  live.mirror = mountMirror($("liveDeck"), live.state, flipped);
  live.ready = true;
  probe.listeners.push((msg, now) => live.state.handle(msg, now));
} catch (err) {
  live.error = String(err);
}

setInterval(render, 50);
