import { COUNT_IN } from "./lesson-runner.js";
import type { RunMode } from "./lesson-runner.js";
import type { PlotStyle } from "./trace-plot.js";
import { pulledBack, spinExample } from "./transition-engine.js";
import type { ButtonKey, LaneSample, Transition } from "./transition-engine.js";
import type { TransitionLive } from "./transition-runner.js";

/**
 * A transition drawn over the bars: left to right is the bars, numbered, with
 * a stronger line every four (a phrase); up is a fader up, or a knob turned
 * right. One row per group of controls. The example is one line, the take on
 * show another, and the take before it a thin faint third. Where a row has
 * both tracks' knobs, the incoming track's lines are dashed. A row of presses
 * has the example's marks above the take's, and a record's row goes up as the
 * record is pulled back.
 *
 * A canvas, because it redraws every frame while a take is played. It draws
 * with the same tokens as the scratch trace (`readPlotStyle`).
 */

export interface TransitionPlotFrame {
  readonly lesson: Transition;
  readonly live: TransitionLive;
  readonly mode: RunMode;
  /** The beat being heard; null while idle. */
  readonly beat: number | null;
}

/** The height the plot wants for a lesson, in CSS pixels: it grows with the lesson's rows. */
export const plotHeight = (lesson: Transition): number => lesson.plot.length * 92 + 28;

/** A button going down or up, whoever pressed it. */
interface Mark {
  readonly control: ButtonKey;
  readonly on: boolean;
  readonly beat: number;
}

const PAD = { left: 8, right: 8, top: 6, bottom: 22 };

export function drawTransitionPlot(canvas: HTMLCanvasElement, look: PlotStyle, frame: TransitionPlotFrame): void {
  const { lesson, live, mode, beat } = frame;
  const g = canvas.getContext("2d");
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!g || w === 0 || h === 0) return;
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);

  const left = PAD.left;
  const right = w - PAD.right;
  const top = PAD.top;
  const bottom = h - PAD.bottom;
  const rows = lesson.plot;
  const rowHeight = (bottom - top) / rows.length;
  const x = (b: number) => left + (b / lesson.beats) * (right - left);
  g.font = look.font;
  g.lineJoin = "round";
  g.globalAlpha = 1;
  g.setLineDash([]);

  // Bars: a line at every bar, stronger every four, numbered below.
  g.textAlign = "center";
  g.lineWidth = 1;
  for (let bar = 0; bar <= lesson.bars; bar++) {
    const phrase = bar % 4 === 0;
    g.strokeStyle = phrase ? look.bar : look.grid;
    g.beginPath();
    g.moveTo(x(bar * 4), top);
    g.lineTo(x(bar * 4), bottom);
    g.stroke();
    // Every bar is numbered while there is room; a long lesson on a narrow screen numbers the phrases.
    const roomy = (right - left) / lesson.bars >= 18;
    if (bar < lesson.bars && (roomy || phrase)) {
      g.fillStyle = phrase ? look.before : look.label;
      g.fillText(String(bar + 1), x(bar * 4 + 2), h - 7);
    }
  }

  const playedTo = mode === "take" && beat !== null ? Math.min(lesson.beats, Math.max(0, beat)) : lesson.beats;

  rows.forEach((row, r) => {
    const y0 = top + r * rowHeight;
    const y = (place: number) => y0 + rowHeight - 8 - place * (rowHeight - 32); // clear of the row's title
    g.fillStyle = look.label;
    g.textAlign = "left";
    g.fillText(row.title, left + 4, y0 + 12);
    g.strokeStyle = look.bar;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(left, y0 + rowHeight);
    g.lineTo(right, y0 + rowHeight);
    g.stroke();

    // A take, held between messages as the mixer holds its place.
    const trace = (samples: readonly LaneSample[] | undefined, colour: string, width: number, alpha: number) => {
      const first = samples?.[0];
      if (!samples || !first) return;
      g.strokeStyle = colour;
      g.lineWidth = width;
      g.globalAlpha = alpha;
      g.beginPath();
      let last = first.value;
      samples.forEach((s, i) => {
        const b = Math.max(0, Math.min(lesson.beats, s.beat));
        if (i === 0) g.moveTo(x(b), y(s.value));
        else g.lineTo(x(b), y(last));
        g.lineTo(x(b), y(s.value));
        last = s.value;
      });
      g.lineTo(x(playedTo), y(last));
      g.stroke();
      g.globalAlpha = 1;
    };

    // Presses: the example's above, the take's below, the take before's thin under both. A paddle is
    // drawn as the stretch it was on for, a button as a mark at each press.
    const buttons = row.presses ?? [];
    buttons.forEach(([control, name], i) => {
      const mid = y0 + 20 + ((rowHeight - 22) / buttons.length) * (i + 0.5);
      const marks = (presses: readonly Mark[], colour: string, at: number, tall: number, end: number) => {
        g.fillStyle = colour;
        const own = presses.filter((p) => p.control === control);
        own.forEach((p, j) => {
          if (!p.on) return;
          const from = Math.max(0, p.beat);
          if (control.endsWith(".paddle")) {
            const off = own.slice(j + 1).find((n) => !n.on)?.beat ?? end;
            g.fillRect(x(from), at, Math.max(2, x(Math.min(lesson.beats, off)) - x(from)), tall);
          } else g.fillRect(x(from) - 1.5, at - 1, 3, tall + 2);
        });
      };
      if (buttons.length > 1) {
        g.fillStyle = look.label;
        g.textAlign = "left";
        g.fillText(name, left + 4, mid + 4);
      }
      if (live.comparePresses) marks(live.comparePresses, look.before, mid + 10, 3, lesson.beats);
      marks((lesson.presses ?? []).map((p) => ({ control: p.control, on: p.on, beat: p.at })), look.example, mid - 9, 7, lesson.beats);
      marks(live.presses, look.you, mid + 1, 7, playedTo);
    });

    // How far back a record has been pulled, up to twice the example's pull.
    const spin = row.record ? lesson.spins?.find((s) => s.control === row.record) : undefined;
    if (spin) {
      const pull = (points: readonly (readonly [beat: number, back: number])[], colour: string, width: number, alpha: number) => {
        if (points.length === 0) return;
        g.strokeStyle = colour;
        g.lineWidth = width;
        g.globalAlpha = alpha;
        g.beginPath();
        points.forEach(([b, back], i) => {
          const at = y(Math.min(1, back / (spin.degrees * 2)));
          if (i === 0) g.moveTo(x(b), at);
          else g.lineTo(x(b), at);
        });
        g.stroke();
        g.globalAlpha = 1;
      };
      const example: [number, number][] = [];
      for (let b = 0; b <= lesson.beats; b += 0.125) example.push([b, spinExample(spin, b)]);
      pull(example, look.example, 2.5, 1);
      const taken = (samples: Parameters<typeof pulledBack>[0] | undefined) =>
        pulledBack(samples ?? []).map((s) => [Math.min(lesson.beats, s.beat), s.back] as const);
      pull(taken(live.comparePlatters?.[spin.control]), look.before, 1.2, 0.6);
      pull(taken(live.platters[spin.control]), look.you, 2, 1);
    }

    for (const [key, dash] of row.lanes) {
      g.setLineDash([...dash]);
      // The example.
      g.strokeStyle = look.example;
      g.lineWidth = 2.5;
      g.beginPath();
      for (let b = 0; b <= lesson.beats; b += 0.125) {
        if (b === 0) g.moveTo(x(b), y(lesson.at(key, b)));
        else g.lineTo(x(b), y(lesson.at(key, b)));
      }
      g.stroke();
      trace(live.compare?.[key], look.before, 1.2, 0.6);
      trace(live.lanes[key], look.you, 2, 1);
    }
    g.setLineDash([]);
  });

  // Playhead and count-in.
  if (beat === null) return;
  if (beat < 0) {
    g.fillStyle = look.ink;
    g.font = look.countFont;
    g.textAlign = "center";
    g.fillText(String(Math.min(COUNT_IN, Math.ceil(-beat))), w / 2, (top + bottom) / 2 + 22);
    return;
  }
  if (beat <= lesson.beats) {
    g.strokeStyle = look.ink;
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(x(beat), top);
    g.lineTo(x(beat), bottom);
    g.stroke();
  }
}
