import type { DeckMirror } from "./deck-mirror.js";
import { partBox } from "./deck-profile.js";
import type { LessonRunner } from "./lesson-runner.js";
import type { Lesson } from "./scratch-engine.js";

/**
 * What a lesson draws on top of the picture of the deck: the arc the example
 * sweeps, a marker for the example's record and one for the player's, and on
 * the crossfader the example's fader hand and the point where the sound starts.
 *
 * The two record markers differ in shape as well as colour: the example's is
 * thick with a ring at its tip, the player's a plain thin line.
 */

const SVG_NS = "http://www.w3.org/2000/svg";

function make(tag: string, attrs: Record<string, string | number>): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}

/** What is drawn of an example: a scratch lesson, or a routine of them. */
export type DrawnExample = Pick<Lesson, "beats" | "strokeDegrees" | "position" | "faderOpen"> & {
  /** Whether the fader hand has anything to do, so there is anything to draw on the crossfader. */
  readonly fader: unknown;
};
/** What the marks are placed by: the deck, and where the player's record and crossfader are. */
export type OverlayHost = Pick<LessonRunner, "profile" | "resolved" | "recordDegrees" | "exampleFaderAt" | "cutInPlace" | "drawn">;

/**
 * How open the example's fader hand is drawn at a beat within the lesson,
 * from 0 (shut) to 1 (resting open). A quick slide rather than a jump, so the
 * eye can follow it. `beat` is null while nothing is playing.
 */
export function exampleOpenness(lesson: Pick<DrawnExample, "beats" | "faderOpen">, beat: number | null): number {
  if (beat === null || beat < 0 || beat >= lesson.beats) return lesson.faderOpen(-1) ? 1 : 0; // where it rests before the first click
  let openness = 0;
  for (let i = 0; i < 5; i++) openness += lesson.faderOpen(beat - i * 0.01) ? 0.2 : 0;
  return openness;
}

export interface LessonOverlay {
  /** `beat` is the beat within the lesson (already looped for the example), or null while idle. */
  draw(beat: number | null): void;
  destroy(): void;
}

export function mountOverlay(mirror: DeckMirror, runner: OverlayHost, lesson: DrawnExample): LessonOverlay {
  const { layout } = runner.profile;
  const { platter: platterAddress, crossfader } = runner.resolved;
  const platter = layout.parts[platterAddress.part];
  const faderPart = layout.parts[crossfader.part];
  if (!platter || platter.shape !== "platter" || !faderPart) {
    throw new Error(`${runner.profile.name}: the picture has no platter or crossfader to draw a lesson on.`);
  }
  const drawnParts: SVGElement[] = [];
  const add = <T extends SVGElement>(el: T): T => {
    mirror.svg.append(el);
    drawnParts.push(el);
    return el;
  };

  // The arc the example sweeps, measured clockwise from 12 o'clock.
  const r = platter.r - 8;
  const a = (lesson.strokeDegrees * Math.PI) / 180;
  add(
    make("path", {
      class: "lesson-sweep",
      d: `M ${platter.x} ${platter.y - r} A ${r} ${r} 0 0 1 ${platter.x + r * Math.sin(a)} ${platter.y - r * Math.cos(a)}`,
    }),
  );

  const tipY = platter.y - platter.r + 22;
  const marker = (kind: "example" | "mine") => {
    const g = make("g", { class: `lesson-marker ${kind}` });
    g.append(make("line", { x1: platter.x, y1: platter.y - 46, x2: platter.x, y2: tipY }));
    if (kind === "example") g.append(make("circle", { cx: platter.x, cy: tipY, r: 5 }));
    return add(g);
  };
  const example = marker("example");
  const mine = marker("mine");

  const box = partBox(faderPart);
  const cutIn = lesson.fader ? add(make("line", { class: "lesson-cut-in", x1: 0, x2: 0, y1: box.y - 6, y2: box.y + box.h + 6 })) : null;
  const faderExample = lesson.fader
    ? add(make("rect", { class: "lesson-fader-example", x: 0, y: box.y - 4, width: 10, height: box.h + 8, rx: 2 }))
    : null;

  /** Where the picture draws a crossfader value: the mirror knows where its cap travels. */
  const faderX = (value: number): number => mirror.spot(crossfader.part, value)?.x ?? box.x + runner.drawn(crossfader.part, value) * box.w;

  return {
    draw(beat) {
      const exampleDegrees = beat === null || beat >= lesson.beats ? 0 : lesson.position(beat);
      example.setAttribute("transform", `rotate(${exampleDegrees} ${platter.x} ${platter.y})`);
      mine.setAttribute("transform", `rotate(${runner.recordDegrees()} ${platter.x} ${platter.y})`);
      if (faderExample && cutIn) {
        faderExample.setAttribute("x", String(faderX(runner.exampleFaderAt(exampleOpenness(lesson, beat))) - 5));
        const x = String(faderX(runner.cutInPlace()));
        cutIn.setAttribute("x1", x);
        cutIn.setAttribute("x2", x);
      }
    },
    destroy() {
      for (const el of drawnParts) el.remove();
    },
  };
}
