/* global document */
import { PARTS, bbox, deckSvg } from "./layout.js";
import { TICKS_PER_TURN, bothEnds, hasPlace, place } from "./deck-state.js";

/**
 * The picture of the unit, drawn to match the unit.
 *
 * Give it an element and a deck state (deck-state.js). Each draw() turns the
 * knob pointers, slides the fader caps, sets the switches, turns the platter
 * markers and lights whatever is held or moving.
 *
 * It moves the shapes layout.js already draws, so layout.js stays the one
 * place that says what the unit looks like.
 *
 * A knob, slider or switch whose place is not known yet is drawn faint
 * (class "unplaced"); one that is only remembered from an earlier visit is
 * half faint (class "recalled").
 */

const KNOB_SWEEP = 270; // degrees from fully left to fully right
const ENCODER_STEP = 15; // degrees an endless knob is drawn turning per click
const CAP = 7; // half the length of a fader cap

/**
 * @param host     element to draw into
 * @param state    from createDeckState()
 * @param flipped  Set of part ids whose scale runs the other way round
 */
export function mountMirror(host, state, flipped = new Set()) {
  host.innerHTML = deckSvg();
  host.querySelector("#ring")?.remove(); // the ring belongs to the mapping pass

  const views = [];
  for (const g of host.querySelectorAll(".part")) {
    const id = g.dataset.part;
    const p = PARTS[id];
    const b = bbox(p);
    const controls = state.byPart.get(id) ?? [];
    const view = { id, g, controls, placed: controls.find(hasPlace) ?? null, set: null };
    const encoder = controls.find((c) => c.cat === "encoder");
    const platter = controls.find((c) => c.cat === "platter");
    let mover = null;

    if (p.shape === "knob") {
      mover = g.querySelector("line.ink");
      const turn = (deg) => mover.setAttribute("transform", `rotate(${deg} ${p.x} ${p.y})`);
      if (view.placed) view.set = (at) => turn((at - 0.5) * KNOB_SWEEP);
      else if (encoder) view.spin = () => turn((encoder.pos * ENCODER_STEP) % 360);
    } else if (p.shape === "vfader" && view.placed) {
      mover = g.querySelector("rect.ink.solid");
      const travel = b.h - CAP * 2;
      // 0 at the bottom, unless the map says the top (the tempo sliders).
      const up = view.placed.zeroAt === "top" ? -1 : 1;
      view.set = (at) => mover.setAttribute("transform", `translate(0 ${(0.5 - at) * travel * up})`);
    } else if (p.shape === "hfader" && view.placed) {
      mover = g.querySelector("rect.ink.solid");
      const travel = b.w - CAP * 2;
      view.set = (at) => mover.setAttribute("transform", `translate(${(at - 0.5) * travel} 0)`); // 0 at the left
    } else if (p.shape === "switch" && view.placed) {
      mover = g.querySelector("circle.ink.solid");
      const left = b.x + b.h / 2;
      view.set = (at) => mover.setAttribute("cx", left + at * (b.w - b.h));
    } else if (p.shape === "strip" && view.placed) {
      // Nothing is drawn on a touch strip, so add a marker for the last touch.
      mover = line(p.x, b.y + 3, p.x, b.y + b.h - 3, "ink mark");
      g.append(mover);
      const travel = b.w - 6;
      view.set = (at) => mover.setAttribute("transform", `translate(${(at - 0.5) * travel} 0)`);
    } else if (p.shape === "platter" && platter) {
      mover = line(p.x, p.y - p.r + 20, p.x, p.y - p.r + 60, "liveMark");
      g.append(mover);
      view.spin = () => mover.setAttribute("transform", `rotate(${((platter.pos / TICKS_PER_TURN) * 360) % 360} ${p.x} ${p.y})`);
    }
    if (!view.set) view.placed = null;
    if (mover) mover.classList.add("mover");
    g.classList.toggle("flippable", Boolean(view.set));
    views.push(view);
  }

  /** @param isHot  (control) => true while it should be lit */
  function draw(isHot) {
    for (const v of views) {
      const seen = v.controls.filter((c) => c.seen).length;
      const cl = v.g.classList;
      cl.toggle("hot", v.controls.some(isHot));
      cl.toggle("seen", v.controls.length > 0 && seen === v.controls.length);
      cl.toggle("some", seen > 0 && seen < v.controls.length);
      cl.toggle("full", v.controls.length > 0 && v.controls.every(bothEnds));
      v.spin?.();
      if (!v.placed) continue;
      const at = place(v.placed);
      cl.toggle("unplaced", at === null);
      cl.toggle("recalled", at !== null && v.placed.now === null);
      if (at !== null) v.set(flipped.has(v.id) ? 1 - at : at);
    }
  }

  /** The part under a click, if it is one whose direction can be turned round. */
  const flippableAt = (target) => target.closest?.(".part.flippable")?.dataset.part ?? null;

  return { draw, flippableAt, views };
}

function line(x1, y1, x2, y2, cls) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", "line");
  for (const [k, v] of Object.entries({ x1, y1, x2, y2, class: cls })) el.setAttribute(k, v);
  return el;
}
