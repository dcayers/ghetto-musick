import type { DeckMirror } from "./deck-mirror.js";
import type { TransitionRunner } from "./transition-runner.js";

/**
 * What a transition lesson draws on top of the picture of the mixer: a name
 * over each channel saying which track is on it, the one going out or the
 * one coming in. The same lesson runs with the decks either way round, so
 * the picture has to say which is which.
 *
 * The example's moves themselves are the picture's own target marks (a tick
 * beside each fader and knob), set every frame by the stage.
 */

const SVG_NS = "http://www.w3.org/2000/svg";

export interface TransitionOverlay {
  destroy(): void;
}

export function mountRoleTags(mirror: DeckMirror, runner: TransitionRunner): TransitionOverlay {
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
  return {
    destroy() {
      for (const el of drawn) el.remove();
    },
  };
}
