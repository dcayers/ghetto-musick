import type { DeckMirror } from "./deck-mirror.js";
import type { TransitionRunner } from "./transition-runner.js";

/**
 * What a transition lesson draws on top of the picture of the mixer: a name
 * over each channel saying which track is on it, the one going out or the
 * one coming in. The same lesson runs with the decks either way round, so
 * the picture has to say which is which. In a lesson that pulls a record
 * back, also a marker on that record, turning as the example's does.
 *
 * The example's moves themselves are the picture's own target marks (a tick
 * beside each fader and knob), set every frame by the stage.
 */

const SVG_NS = "http://www.w3.org/2000/svg";

export interface TransitionOverlay {
  /** `beat` is the beat to show the example at, or null to hide it. */
  draw(beat: number | null): void;
  destroy(): void;
}

export function mountTransitionOverlay(mirror: DeckMirror, runner: TransitionRunner): TransitionOverlay {
  const { layout, mixerView } = runner.profile;
  const top = (mixerView ?? layout.view).y;
  const drawn: SVGElement[] = [];
  for (const [side, words] of [
    ["out", "GOING OUT"],
    ["in", "COMING IN"],
  ] as const) {
    const fader = layout.parts[runner.blend[side].channelFader.part];
    if (!fader) continue;
    const text = document.createElementNS(SVG_NS, "text");
    text.setAttribute("class", "lesson-role-tag");
    text.setAttribute("x", String(fader.x));
    text.setAttribute("y", String(top + 15));
    text.textContent = words;
    mirror.svg.append(text);
    drawn.push(text);
  }
  const record = runner.exampleRecord(0);
  const platter = record && layout.parts[record.part];
  let marker: SVGElement | null = null;
  if (platter?.shape === "platter") {
    marker = document.createElementNS(SVG_NS, "g");
    marker.setAttribute("class", "lesson-marker example");
    const line = document.createElementNS(SVG_NS, "line");
    const tip = document.createElementNS(SVG_NS, "circle");
    const place = { x1: platter.x, y1: platter.y - 46, x2: platter.x, y2: platter.y - platter.r + 22 };
    for (const [key, value] of Object.entries(place)) line.setAttribute(key, String(value));
    for (const [key, value] of Object.entries({ cx: platter.x, cy: place.y2, r: 5 })) tip.setAttribute(key, String(value));
    marker.append(line, tip);
    marker.setAttribute("visibility", "hidden");
    mirror.svg.append(marker);
    drawn.push(marker);
  }

  return {
    draw(beat) {
      if (!marker || platter?.shape !== "platter") return;
      const now = beat === null ? null : runner.exampleRecord(beat);
      marker.setAttribute("visibility", now ? "visible" : "hidden");
      if (now) marker.setAttribute("transform", `rotate(${now.degrees} ${platter.x} ${platter.y})`);
    },
    destroy() {
      for (const el of drawn) el.remove();
    },
  };
}
