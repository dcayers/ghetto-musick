/* global document */
import { PARTS, bbox, deckSvg } from "./layout.js";
import { TICKS_PER_TURN, bothEnds, hasPlace, place } from "./deck-state.js";

/**
 * The picture of the unit, drawn to match the unit.
 *
 * Give it an element and a deck state (deck-state.js). Each draw() turns the
 * knob pointers, slides the fader caps, sets the switches, turns the platter
 * markers and lights whatever is held or moving. A lesson can also set
 * targets: where a knob or fader should be, or which button to press.
 *
 * It moves the shapes layout.js already draws, so layout.js stays the one
 * place that says what the unit looks like. It brings its own styles, so any
 * page can mount it; the three colours can be changed from outside with the
 * CSS variables --mirror-live, --mirror-target and --mirror-met.
 *
 * Classes it puts on a part (<g class="part">):
 *   hot       held, lit or moving right now
 *   unplaced  a knob, slider or switch whose place is not known yet
 *   recalled  its place is only remembered from an earlier visit
 *   wanted    it has a target that is not met
 *   ontarget  it has a target and meets it
 *   seen, some, full  progress marks for the live check; unstyled here
 */

const KNOB_SWEEP = 270; // degrees from fully left to fully right
const ENCODER_STEP = 15; // degrees an endless knob is drawn turning per click
const CAP = 7; // half the length of a fader cap
const WITHIN = 0.04; // how close to a target counts as on it, as a share of the scale

const STYLE_ID = "deck-mirror-style";
const STYLE = `
.deck-mirror { --live: var(--mirror-live, #ffd24d); --target: var(--mirror-target, #6af); --met: var(--mirror-met, #5fbf6a); }
.deck-mirror .part.hot .ink { stroke: var(--live); stroke-width: 2.4; fill: color-mix(in srgb, var(--live) 28%, transparent); }
.deck-mirror .part.hot .ink.thin { fill: none; }
.deck-mirror .part.hot .ink.solid { fill: var(--live); }
.deck-mirror .part.hot .lbl { fill: var(--live); }
.deck-mirror .platterMark { stroke: var(--live); stroke-width: 3; stroke-linecap: round; }
.deck-mirror .mark { stroke-width: 3; stroke-linecap: round; }
.deck-mirror .part.unplaced .mover { opacity: 0.22; }
.deck-mirror .part.recalled .mover { opacity: 0.55; stroke-dasharray: 2 2; }
.deck-mirror .goal { fill: none; stroke: var(--target); stroke-width: 2.6; stroke-linecap: round; visibility: hidden; }
.deck-mirror .part.wanted .goal, .deck-mirror .part.ontarget .goal { visibility: visible; }
.deck-mirror .part.ontarget .goal { stroke: var(--met); }
.deck-mirror .part.wanted:not(.hot) .ink { stroke: var(--target); }
.deck-mirror .part.wanted .lbl { fill: var(--target); }
.deck-mirror .part.ontarget:not(.hot) .ink { stroke: var(--met); }
.deck-mirror .part.wanted .press { animation: deck-mirror-pulse 1s ease-in-out infinite; }
@keyframes deck-mirror-pulse { 50% { stroke-opacity: 0.25; } }
@media (prefers-reduced-motion: reduce) { .deck-mirror .part.wanted .press { animation: none; } }
`;

const SVG_NS = "http://www.w3.org/2000/svg";

function make(tag, attrs) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

/**
 * @param host     element to draw into
 * @param state    from createDeckState()
 * @param options  flipped: Set of part ids whose scale runs the other way round;
 *                 platterMarks: false to leave the platters to the page (a lesson draws its own markers)
 */
export function mountMirror(host, state, { flipped = new Set(), platterMarks = true } = {}) {
  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = STYLE;
    document.head.append(style);
  }
  host.classList.add("deck-mirror");
  host.innerHTML = deckSvg();
  host.querySelector("#ring")?.remove(); // the ring belongs to the mapping pass

  const views = new Map();
  for (const g of host.querySelectorAll(".part")) {
    const id = g.dataset.part;
    const p = PARTS[id];
    const b = bbox(p);
    const controls = state.byPart.get(id) ?? [];
    // pose(at) is the transform that puts a shape drawn at rest where `at` (0 to 1 as drawn) is.
    const view = { id, g, controls, placed: controls.find(hasPlace) ?? null, pose: null, mover: null, goal: null, target: null };
    // A part that slides: where its mover is drawn at rest, and how far `at` moves it from there.
    const slides = (rest, slide) => {
      view.rest = rest;
      view.slide = slide;
      view.pose = (at) => `translate(${slide(at).join(" ")})`;
    };
    const encoder = controls.find((c) => c.cat === "encoder");
    const platter = controls.find((c) => c.cat === "platter");

    if (p.shape === "knob") {
      view.mover = g.querySelector("line.ink");
      const turn = (deg) => `rotate(${deg} ${p.x} ${p.y})`;
      if (view.placed) {
        view.pose = (at) => turn((at - 0.5) * KNOB_SWEEP);
        view.goal = make("line", { x1: p.x, y1: p.y - p.r - 2, x2: p.x, y2: p.y - p.r - 7 });
      } else if (encoder) {
        view.spin = () => view.mover.setAttribute("transform", turn((encoder.pos * ENCODER_STEP) % 360));
      }
    } else if (p.shape === "vfader" && view.placed) {
      view.mover = g.querySelector("rect.ink.solid");
      // 0 at the bottom, unless the map says the top (the tempo sliders).
      const up = view.placed.zeroAt === "top" ? -1 : 1;
      slides([p.x, p.y], (at) => [0, (0.5 - at) * (b.h - CAP * 2) * up]);
      view.goal = make("path", { d: `M ${p.x - 17} ${p.y} h 5 M ${p.x + 12} ${p.y} h 5` });
    } else if (p.shape === "hfader" && view.placed) {
      view.mover = g.querySelector("rect.ink.solid");
      slides([p.x, p.y], (at) => [(at - 0.5) * (b.w - CAP * 2), 0]); // 0 at the left
      view.goal = make("path", { d: `M ${p.x} ${p.y - 17} v 5 M ${p.x} ${p.y + 12} v 5` });
    } else if (p.shape === "switch" && view.placed) {
      view.mover = g.querySelector("circle.ink.solid"); // drawn at the left end
      slides([b.x + b.h / 2, p.y], (at) => [at * (b.w - b.h), 0]);
      view.goal = make("circle", { cx: b.x + b.h / 2, cy: p.y, r: b.h / 2 + 2 });
    } else if (p.shape === "strip" && view.placed) {
      // Nothing is drawn on a touch strip, so add a marker for the last touch.
      view.mover = make("line", { x1: p.x, y1: b.y + 3, x2: p.x, y2: b.y + b.h - 3, class: "ink mark" });
      g.append(view.mover);
      slides([p.x, p.y], (at) => [(at - 0.5) * (b.w - 6), 0]);
    } else if (p.shape === "platter" && platter && platterMarks) {
      view.mover = make("line", { x1: p.x, y1: p.y - p.r + 20, x2: p.x, y2: p.y - p.r + 60, class: "platterMark" });
      g.append(view.mover);
      view.spin = () => view.mover.setAttribute("transform", `rotate(${((platter.pos / TICKS_PER_TURN) * 360) % 360} ${p.x} ${p.y})`);
    }

    if (!view.pose) view.placed = null;
    if (!view.goal && !view.placed) {
      // Something to press: its target is an outline that pulses until it is pressed.
      view.goal = b.round ? make("circle", { cx: p.x, cy: p.y, r: p.r + 4 }) : make("rect", { x: b.x - 4, y: b.y - 4, width: b.w + 8, height: b.h + 8, rx: 5 });
      view.goal.setAttribute("class", "press");
    }
    if (view.goal) {
      view.goal.classList.add("goal");
      g.append(view.goal);
    }
    if (view.mover) view.mover.classList.add("mover");
    g.classList.toggle("flippable", Boolean(view.pose));
    views.set(id, view);
  }

  /** `at` along the control's scale, as the picture draws it. */
  const drawn = (view, at) => (flipped.has(view.id) ? 1 - at : at);

  /** How one target stands: is the control's place known, and is the target met. */
  function judge(view) {
    const t = view.target;
    if (view.placed) {
      const c = view.placed;
      const known = c.now !== null; // a remembered place may be stale, so it does not count
      return { part: view.id, known, met: known && Math.abs(c.now / c.top - t.at) <= (t.within ?? WITHIN), at: t.at, now: known ? c.now / c.top : null };
    }
    const held = view.controls.some((c) => c.held);
    const hit = view.controls.some((c) => c.lastAt > t.since);
    return { part: view.id, known: true, met: t.hold ? held : hit, held, hit };
  }

  /** @param isHot  (control) => true while it should be lit */
  function draw(isHot) {
    for (const v of views.values()) {
      const seen = v.controls.filter((c) => c.seen).length;
      const cl = v.g.classList;
      cl.toggle("hot", v.controls.some(isHot));
      cl.toggle("seen", v.controls.length > 0 && seen === v.controls.length);
      cl.toggle("some", seen > 0 && seen < v.controls.length);
      cl.toggle("full", v.controls.length > 0 && v.controls.every(bothEnds));
      v.spin?.();
      const met = v.target ? judge(v).met : false;
      cl.toggle("wanted", Boolean(v.target) && !met);
      cl.toggle("ontarget", Boolean(v.target) && met);
      if (!v.placed) continue;
      const at = place(v.placed);
      cl.toggle("unplaced", at === null);
      cl.toggle("recalled", at !== null && v.placed.now === null);
      if (at !== null) v.mover.setAttribute("transform", v.pose(drawn(v, at)));
      if (v.target && v.goal) v.goal.setAttribute("transform", v.pose(drawn(v, v.target.at)));
    }
  }

  /**
   * Say what the player should do. Replaces any earlier targets.
   *   { part, at, within }  a knob, slider or switch: `at` is 0 to 1 along its
   *                         scale (the value over its top value), `within` how close is close enough
   *   { part }              something to press: met once it has been pressed
   *   { part, hold: true }  met only while it is held down
   * `now` is the time on the clock handle() is fed with; presses before it do not count.
   */
  function setTargets(targets = [], now = 0) {
    for (const v of views.values()) v.target = null;
    for (const t of targets) {
      const v = views.get(t.part);
      if (!v) throw new Error(`No part "${t.part}" on the picture`);
      if (v.placed && typeof t.at !== "number") throw new Error(`"${t.part}" needs "at", from 0 to 1`);
      v.target = { ...t, since: now };
    }
  }

  /** One entry per target: { part, known, met, ... }. A lesson step is done when every one is met. */
  const check = () => [...views.values()].filter((v) => v.target).map(judge);

  /**
   * Where the picture draws `at` on a part that slides: the middle of a fader
   * cap, a switch or a strip's marker, as { x, y } in the picture's own units,
   * turned round if the part is. A page that draws its own marks on a fader
   * (an example, a threshold) places them with this, so they line up with the
   * cap. Null for knobs, buttons and anything else that does not slide.
   */
  function spot(part, at) {
    const v = views.get(part);
    if (!v?.slide) return null;
    const [dx, dy] = v.slide(drawn(v, at));
    return { x: v.rest[0] + dx, y: v.rest[1] + dy };
  }

  /** The part under a click, if it is one whose direction can be turned round. */
  const flippableAt = (target) => target.closest?.(".part.flippable")?.dataset.part ?? null;

  return { draw, setTargets, check, spot, flippableAt, svg: host.querySelector("svg") };
}
