import { partBox } from "./deck-profile.js";
import type { DeckLayout, DeckPart } from "./deck-profile.js";
import { hasPlace, place } from "./deck-state.js";
import type { ControlState, DeckState } from "./deck-state.js";

/**
 * The picture of a deck, drawn to match the deck.
 *
 * Give it an element, a profile's layout and a deck state. Each `draw` turns
 * the knob pointers, slides the fader caps, sets the switches and lights
 * whatever is held or moving. A lesson can also set targets: where a knob or
 * fader should be, or which button to press.
 *
 * It builds the drawing once and then only moves shapes, which is why it is
 * plain DOM rather than React: a platter reports a thousand times a second
 * and the picture is redrawn every frame.
 *
 * Its looks are in `styles/tutorial.css`. Classes it puts on a part
 * (`<g class="part">`):
 *   hot       held, lit or moving right now
 *   unplaced  a knob, slider or switch whose place is not known yet
 *   wanted    it has a target that is not met
 *   ontarget  it has a target and meets it
 */

const KNOB_SWEEP = 270; // degrees from fully left to fully right
const ENCODER_STEP = 15; // degrees an endless knob is drawn turning per click
const CAP = 7; // half the length of a fader cap
const WITHIN = 0.04; // how close to a target counts as on it, as a share of the scale

const SVG_NS = "http://www.w3.org/2000/svg";

type Attrs = Record<string, string | number>;

function make<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Attrs, text?: string): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  if (text !== undefined) el.textContent = text;
  return el;
}

/**
 * What the player should do with one part.
 *   { part, at, within }  a knob, slider or switch: `at` is 0 to 1 along its
 *                         scale (the value over its top value), `within` how
 *                         close is close enough
 *   { part }              something to press: met once it has been pressed
 *   { part, hold: true }  met only while it is held down
 */
export interface MirrorTarget {
  readonly part: string;
  readonly at?: number;
  readonly within?: number;
  readonly hold?: boolean;
}

/** How one target stands. */
export interface TargetCheck {
  readonly part: string;
  /** False while the control has not moved in this visit, so its place is not known. */
  readonly known: boolean;
  readonly met: boolean;
}

export interface MirrorOptions {
  /** Parts whose scale runs the other way round from how it is drawn by default. */
  readonly flipped?: ReadonlySet<string>;
  /** False to leave the platters to the page: a lesson draws its own markers. */
  readonly platterMarks?: boolean;
  /** Platter ticks in one turn, for turning the platter markers. */
  readonly ticksPerTurn?: number;
}

export interface DeckMirror {
  readonly svg: SVGSVGElement;
  /** Redraw from the deck state. `isHot` says which controls should be lit. */
  draw(isHot: (control: ControlState) => boolean): void;
  /**
   * Say what the player should do. Replaces any earlier targets. `now` is the
   * time on the clock the deck state is fed with; presses before it do not count.
   */
  setTargets(targets: readonly MirrorTarget[], now: number): void;
  /** One entry per target. A lesson step is ready when every one is met. */
  check(): TargetCheck[];
  /**
   * Where the picture draws `at` on a part that slides (the middle of a fader
   * cap, a switch, a strip's marker), in the picture's own units and turned
   * round if the part is. A page that draws its own marks on a fader places
   * them with this, so they line up with the cap. Null for knobs and buttons.
   */
  spot(part: string, at: number): { x: number; y: number } | null;
  /** Mark the parts a lesson is about, so the rest of the picture can recede. */
  setFocus(parts: ReadonlySet<string>): void;
  /** Show one region of the picture. */
  setView(view: { x: number; y: number; w: number; h: number }): void;
  destroy(): void;
}

interface View {
  readonly id: string;
  readonly g: SVGGElement;
  readonly controls: readonly ControlState[];
  /** The control whose resting place the part shows, if it has one. */
  placed: ControlState | null;
  /** The transform that puts the mover where `at` (0 to 1 as drawn) is. */
  pose: ((at: number) => string) | null;
  rest: readonly [number, number] | null;
  slide: ((at: number) => readonly [number, number]) | null;
  mover: SVGElement | null;
  goal: SVGElement | null;
  spin: (() => void) | null;
  target: (MirrorTarget & { since: number }) | null;
}

function drawPart(g: SVGGElement, part: DeckPart, platterMarks: boolean): void {
  const b = partBox(part);
  const rect = (x: number, y: number, w: number, h: number, rx: number, cls = "ink") =>
    g.append(make("rect", { class: cls, x, y, width: w, height: h, rx }));
  switch (part.shape) {
    case "knob":
      g.append(
        make("circle", { class: "ink", cx: part.x, cy: part.y, r: part.r }),
        make("line", { class: "ink pointer", x1: part.x, y1: part.y - part.r, x2: part.x, y2: part.y - part.r * 0.35 }),
      );
      break;
    case "platter":
      g.append(
        make("circle", { class: "ink", cx: part.x, cy: part.y, r: part.r }),
        make("circle", { class: "ink thin", cx: part.x, cy: part.y, r: part.r - 16 }),
        make("circle", { class: "ink thin", cx: part.x, cy: part.y, r: 38 }),
        make("circle", { class: "ink thin", cx: part.x, cy: part.y, r: 5 }),
      );
      // The printed line on the label. A lesson draws its own markers instead.
      if (platterMarks) {
        g.append(make("line", { class: "ink", x1: part.x + 60, y1: part.y, x2: part.x + part.r - 24, y2: part.y }));
      }
      break;
    case "vfader":
      g.append(make("line", { class: "ink", x1: part.x, y1: b.y, x2: part.x, y2: b.y + b.h }));
      rect(part.x - 11, part.y - CAP, 22, CAP * 2, 2, "ink solid cap");
      break;
    case "hfader":
      g.append(make("line", { class: "ink", x1: b.x, y1: part.y, x2: b.x + b.w, y2: part.y }));
      rect(part.x - CAP, part.y - 11, CAP * 2, 22, 2, "ink solid cap");
      break;
    case "switch":
      rect(b.x, b.y, b.w, b.h, b.h / 2);
      g.append(make("circle", { class: "ink solid cap", cx: b.x + b.h / 2, cy: part.y, r: b.h / 2 - 2 }));
      break;
    case "paddle":
      rect(b.x, b.y, b.w, b.h, 4);
      rect(part.x - 14, part.y - 14, 28, 28, 3, "ink thin");
      break;
    case "pad":
      rect(b.x, b.y, b.w, b.h, 4);
      break;
    default:
      rect(b.x, b.y, b.w, b.h, 2);
  }
  if (part.label) {
    const y = part.lp === "a" ? b.y - 4 : part.lp === "b" ? b.y + b.h + 10 : part.y + (part.shape === "pad" ? 5 : 3);
    const cls = part.shape === "pad" ? "lbl big" : part.lp === "i" ? "lbl inside" : "lbl";
    g.append(make("text", { class: cls, x: part.x, y }, part.label));
  }
}

export function mountMirror(
  host: HTMLElement,
  layout: DeckLayout,
  state: DeckState,
  { flipped = new Set<string>(), platterMarks = true, ticksPerTurn = 3600 }: MirrorOptions = {},
): DeckMirror {
  // An element of its own to be styled by. A class put on the host itself is
  // lost as soon as whoever owns the host sets its classes again.
  const frame = document.createElement("div");
  frame.className = "deck-mirror";
  const { view } = layout;
  const svg = make("svg", { viewBox: `${view.x} ${view.y} ${view.w} ${view.h}`, role: "img", "aria-label": layout.description });

  for (const panel of layout.panels) {
    svg.append(make("rect", { class: "panel", x: panel.x, y: panel.y, width: panel.w, height: panel.h, rx: 6 }));
    if (panel.title) svg.append(make("text", { class: "panelTitle", x: panel.titleX, y: panel.y + 20 }, panel.title));
  }
  for (const caption of layout.captions) {
    svg.append(make("text", { class: "lbl caption", x: caption.x, y: caption.y }, caption.text));
  }

  const views = new Map<string, View>();
  for (const [id, part] of Object.entries(layout.parts)) {
    const g = make("g", { class: "part", "data-part": id });
    drawPart(g, part, platterMarks);
    svg.append(g);

    const b = partBox(part);
    const controls = state.byPart.get(id) ?? [];
    const v: View = {
      id,
      g,
      controls,
      placed: controls.find(hasPlace) ?? null,
      pose: null,
      rest: null,
      slide: null,
      mover: null,
      goal: null,
      spin: null,
      target: null,
    };
    // A part that slides: where its mover is drawn at rest, and how far `at` moves it from there.
    const slides = (rest: readonly [number, number], slide: (at: number) => readonly [number, number]) => {
      v.rest = rest;
      v.slide = slide;
      v.pose = (at) => `translate(${slide(at).join(" ")})`;
    };
    const encoder = controls.find((c) => c.cat === "encoder");
    const platter = controls.find((c) => c.cat === "platter");

    if (part.shape === "knob") {
      const pointer = g.querySelector<SVGElement>("line.pointer");
      v.mover = pointer;
      const turn = (deg: number) => `rotate(${deg} ${part.x} ${part.y})`;
      if (v.placed) {
        v.pose = (at) => turn((at - 0.5) * KNOB_SWEEP);
        v.goal = make("line", { x1: part.x, y1: part.y - part.r - 2, x2: part.x, y2: part.y - part.r - 7 });
      } else if (encoder && pointer) {
        v.spin = () => pointer.setAttribute("transform", turn((encoder.pos * ENCODER_STEP) % 360));
      }
    } else if (part.shape === "vfader" && v.placed) {
      v.mover = g.querySelector<SVGElement>(".cap");
      // 0 at the bottom, unless the map says the top.
      const up = v.placed.zeroAt === "top" ? -1 : 1;
      slides([part.x, part.y], (at) => [0, (0.5 - at) * (b.h - CAP * 2) * up]);
      v.goal = make("path", { d: `M ${part.x - 17} ${part.y} h 5 M ${part.x + 12} ${part.y} h 5` });
    } else if (part.shape === "hfader" && v.placed) {
      v.mover = g.querySelector<SVGElement>(".cap");
      slides([part.x, part.y], (at) => [(at - 0.5) * (b.w - CAP * 2), 0]); // 0 at the left
      v.goal = make("path", { d: `M ${part.x} ${part.y - 17} v 5 M ${part.x} ${part.y + 12} v 5` });
    } else if (part.shape === "switch" && v.placed) {
      v.mover = g.querySelector<SVGElement>(".cap"); // drawn at the left end
      slides([b.x + b.h / 2, part.y], (at) => [at * (b.w - b.h), 0]);
      v.goal = make("circle", { cx: b.x + b.h / 2, cy: part.y, r: b.h / 2 + 2 });
    } else if (part.shape === "strip" && v.placed) {
      // Nothing is drawn on a touch strip, so add a marker for the last touch.
      const mark = make("line", { x1: part.x, y1: b.y + 3, x2: part.x, y2: b.y + b.h - 3, class: "ink mark" });
      g.append(mark);
      v.mover = mark;
      slides([part.x, part.y], (at) => [(at - 0.5) * (b.w - 6), 0]);
    } else if (part.shape === "platter" && platter && platterMarks) {
      const mark = make("line", { x1: part.x, y1: part.y - part.r + 20, x2: part.x, y2: part.y - part.r + 60, class: "platterMark" });
      g.append(mark);
      v.mover = mark;
      v.spin = () => mark.setAttribute("transform", `rotate(${((platter.pos / ticksPerTurn) * 360) % 360} ${part.x} ${part.y})`);
    }

    if (!v.pose) v.placed = null;
    if (!v.goal && !v.placed) {
      // Something to press: its target is an outline that pulses until it is pressed.
      v.goal = b.round
        ? make("circle", { cx: part.x, cy: part.y, r: b.w / 2 + 4 })
        : make("rect", { x: b.x - 4, y: b.y - 4, width: b.w + 8, height: b.h + 8, rx: 5 });
      v.goal.setAttribute("class", "press");
    }
    if (v.goal) {
      v.goal.classList.add("goal");
      g.append(v.goal);
    }
    v.mover?.classList.add("mover");
    views.set(id, v);
  }

  frame.append(svg);
  host.replaceChildren(frame);

  /** `at` along the control's scale, as the picture draws it. */
  const drawn = (v: View, at: number) => (flipped.has(v.id) ? 1 - at : at);

  function judge(v: View, target: MirrorTarget & { since: number }): TargetCheck {
    if (v.placed) {
      const c = v.placed;
      const known = c.now !== null;
      const at = target.at ?? 0;
      return { part: v.id, known, met: c.now !== null && Math.abs(c.now / c.top - at) <= (target.within ?? WITHIN) };
    }
    const held = v.controls.some((c) => c.held);
    const hit = v.controls.some((c) => c.lastAt > target.since);
    return { part: v.id, known: true, met: target.hold ? held : hit };
  }

  return {
    svg,

    draw(isHot) {
      for (const v of views.values()) {
        const cl = v.g.classList;
        cl.toggle("hot", v.controls.some(isHot));
        v.spin?.();
        const met = v.target ? judge(v, v.target).met : false;
        cl.toggle("wanted", v.target !== null && !met);
        cl.toggle("ontarget", v.target !== null && met);
        if (!v.placed || !v.pose) continue;
        const at = place(v.placed);
        cl.toggle("unplaced", at === null);
        if (at !== null) v.mover?.setAttribute("transform", v.pose(drawn(v, at)));
        if (v.target?.at !== undefined) v.goal?.setAttribute("transform", v.pose(drawn(v, v.target.at)));
      }
    },

    setTargets(targets, now) {
      for (const v of views.values()) v.target = null;
      for (const target of targets) {
        const v = views.get(target.part);
        if (!v) throw new Error(`No part "${target.part}" on the picture`);
        if (v.placed && typeof target.at !== "number") throw new Error(`"${target.part}" needs "at", from 0 to 1`);
        v.target = { ...target, since: now };
      }
    },

    check() {
      const out: TargetCheck[] = [];
      for (const v of views.values()) if (v.target) out.push(judge(v, v.target));
      return out;
    },

    spot(part, at) {
      const v = views.get(part);
      if (!v?.slide || !v.rest) return null;
      const [dx, dy] = v.slide(drawn(v, at));
      return { x: v.rest[0] + dx, y: v.rest[1] + dy };
    },

    setFocus(parts) {
      for (const v of views.values()) v.g.classList.toggle("focus", parts.has(v.id));
    },

    setView(box) {
      svg.setAttribute("viewBox", `${box.x} ${box.y} ${box.w} ${box.h}`);
    },

    destroy() {
      frame.remove();
    },
  };
}
