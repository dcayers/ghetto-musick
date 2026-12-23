import type { ComboRunner } from "./combo-runner.js";
import type { DeckMirror } from "./deck-mirror.js";
import { mountOverlay } from "./lesson-overlay.js";

/**
 * What a "put it together" lesson draws on top of the picture. A routine has
 * the scratch lessons' own marks: the example's record and fader hand beside
 * the player's. Transitions have a name over each channel, which changes as
 * the channels swap roles from one transition to the next.
 */

const SVG_NS = "http://www.w3.org/2000/svg";

export interface ComboOverlay {
  draw(beat: number | null): void;
  destroy(): void;
}

export function mountComboOverlay(mirror: DeckMirror, runner: ComboRunner): ComboOverlay {
  const { run } = runner.getSnapshot();
  if (run?.kind === "routine") {
    const strokeDegrees = Math.max(...run.parts.map((p) => p.lesson.strokeDegrees));
    return mountOverlay(mirror, runner, { beats: run.beats, strokeDegrees, position: run.position, faderOpen: run.faderOpen, fader: run.usesFader || null });
  }
  const { layout, mixerView } = runner.profile;
  const tags = runner.rolesAt(null).map(({ part }) => {
    const text = document.createElementNS(SVG_NS, "text");
    text.setAttribute("class", "lesson-role-tag");
    text.setAttribute("x", String(layout.parts[part]?.x ?? 0));
    text.setAttribute("y", String((mixerView ?? layout.view).y + 15));
    mirror.svg.append(text);
    return text;
  });
  return {
    draw(beat) {
      runner.rolesAt(beat).forEach(({ words }, i) => {
        const tag = tags[i];
        if (tag && tag.textContent !== words) tag.textContent = words;
      });
    },
    destroy() {
      for (const tag of tags) tag.remove();
    },
  };
}
