import type { CueRunner } from "./cue-runner.js";
import { partBox } from "./deck-profile.js";
import type { DeckMirror } from "./deck-mirror.js";

/**
 * What a cueing lesson draws on top of the picture of the deck:
 *
 * - the example's hands: a button fills as the example presses it, and the
 *   example's record, a mark on the platter that turns while its deck plays;
 * - in a tempo take, an outline round the control to reach for now.
 *
 * What to press next is the picture's own target mark, set by the stage. The
 * marks here are styled where they are made, with the lesson's own tokens.
 */

const SVG_NS = "http://www.w3.org/2000/svg";
const EXAMPLE = "var(--color-lesson-example)";

export interface CueOverlay {
  /** `beat` is the beat being heard, or null while idle. `use` is the part to reach for, if any. */
  draw(beat: number | null, use: string | null): void;
  destroy(): void;
}

function make(tag: string, attrs: Readonly<Record<string, string | number>>, style: Readonly<Record<string, string>>): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  for (const [key, value] of Object.entries(style)) el.style.setProperty(key, value);
  el.style.setProperty("pointer-events", "none");
  return el;
}

export function mountCueOverlay(mirror: DeckMirror, runner: CueRunner): CueOverlay {
  const { parts } = runner.profile.layout;
  const drawn = new Map<string, SVGElement>();

  /** A shape over a part, `grow` larger than it all round. Made the first time it is wanted. */
  const over = (kind: "press" | "use", id: string): SVGElement | null => {
    const key = `${kind}:${id}`;
    const made = drawn.get(key);
    if (made) return made;
    const part = parts[id];
    if (!part) return null;
    const box = partBox(part);
    const grow = kind === "use" ? 5 : 0;
    const style: Record<string, string> =
      kind === "use" ? { fill: "none", stroke: EXAMPLE, "stroke-width": "2.4" } : { fill: EXAMPLE, "fill-opacity": "0.45", stroke: EXAMPLE, "stroke-width": "2.4" };
    const el = box.round
      ? make("circle", { cx: part.x, cy: part.y, r: box.w / 2 + grow }, style)
      : make("rect", { x: box.x - grow, y: box.y - grow, width: box.w + grow * 2, height: box.h + grow * 2, rx: 4 }, style);
    mirror.svg.append(el);
    drawn.set(key, el);
    return el;
  };

  const platterId = runner.partOf("deck.platter");
  const platter = parts[platterId];
  const radius = platter ? partBox(platter).w / 2 : 0;
  // Nearer the middle than the player's own mark, so the two never hide each other.
  const mark = platter
    ? make("line", { x1: platter.x, y1: platter.y - radius + 66, x2: platter.x, y2: platter.y - radius + 110 }, { stroke: EXAMPLE, "stroke-width": "4", "stroke-linecap": "round", visibility: "hidden" })
    : null;
  if (mark) mirror.svg.append(mark);

  let shown = "";
  return {
    draw(beat, use) {
      const pressed = runner.examplePresses(beat);
      const key = `${pressed.join()}|${use ?? ""}`;
      if (key !== shown) {
        shown = key;
        const wanted = new Set([...pressed.map((id) => over("press", id)), use === null ? null : over("use", use)]);
        for (const el of drawn.values()) el.style.setProperty("visibility", wanted.has(el) ? "visible" : "hidden");
      }
      if (!mark || !platter) return;
      const turn = runner.exampleTurn(beat);
      mark.style.setProperty("visibility", turn === null ? "hidden" : "visible");
      if (turn !== null) mark.setAttribute("transform", `rotate(${turn} ${platter.x} ${platter.y})`);
    },
    destroy() {
      for (const el of drawn.values()) el.remove();
      mark?.remove();
    },
  };
}
