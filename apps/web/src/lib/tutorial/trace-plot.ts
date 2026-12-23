import { COUNT_IN } from "./lesson-runner.js";
import type { RunMode, RunnerLive } from "./lesson-runner.js";
import { faderTimeline } from "./scratch-engine.js";
import type { FaderCal, Lesson, ScoreResult } from "./scratch-engine.js";

/**
 * The scratch drawn over time: left to right is time, with a click on every
 * numbered line; up is the record moving forward. The example is one line,
 * the take on show another, and the take before it a faint third. Under them
 * is the crossfader: solid where it is open, a gap where it is shut.
 *
 * A canvas, because it redraws every frame while a take is played. Its
 * colours and type are read from the design tokens once, when it mounts.
 */

export interface PlotStyle {
  readonly example: string;
  readonly you: string;
  readonly before: string;
  readonly grid: string;
  readonly bar: string;
  readonly label: string;
  readonly ink: string;
  /** The canvas font for labels. */
  readonly font: string;
  /** And for the count-in numeral. */
  readonly countFont: string;
}

/** Read the tokens the plot draws with from the stylesheet the app ships. */
export function readPlotStyle(el: Element): PlotStyle {
  const style = getComputedStyle(el);
  const token = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  const rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const labelPx = (parseFloat(token("--text-label", "0.6875rem")) || 0.6875) * rootPx;
  const mono = token("--font-mono", "ui-monospace, monospace");
  return {
    example: token("--color-lesson-example", "#ffd24d"),
    you: token("--color-lesson-you", "#5fd0ff"),
    before: token("--color-ink-muted", "#9d9dae"),
    grid: token("--color-meter-track", "#2e2e3c"),
    bar: token("--color-border-quiet", "#3a3a48"),
    label: token("--color-ink-subtle", "#8a8a9c"),
    ink: token("--color-ink", "#f2f2f7"),
    font: `${labelPx}px ${mono}`,
    // The one numeral in tutorial mode above the desk's type ceiling: it is
    // read from the decks, mid count-in, with both hands busy (DESIGN.md).
    countFont: `${labelPx * 5.5}px ${mono}`,
  };
}

export interface PlotFrame {
  readonly lesson: Lesson;
  readonly live: RunnerLive;
  readonly result: ScoreResult | null;
  readonly mode: RunMode;
  /** The beat being heard, before looping; null while idle. */
  readonly beat: number | null;
  readonly loopBeat: (beat: number) => number;
  /** The cut-in to judge a live crossfader with, when the take carries none. */
  readonly cal: FaderCal;
}

const PLOT = { lo: -25, hi: 95, padL: 46, padR: 12, padT: 14, padB: 22 };

export function drawTrace(canvas: HTMLCanvasElement, look: PlotStyle, frame: PlotFrame): void {
  const { lesson, live, result, mode, beat } = frame;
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

  const laneHeight = lesson.fader ? 50 : 34;
  const top = PLOT.padT;
  const bottom = h - PLOT.padB - laneHeight;
  const x = (b: number) => PLOT.padL + (b / lesson.beats) * (w - PLOT.padL - PLOT.padR);
  const y = (deg: number) => bottom - ((Math.max(PLOT.lo, Math.min(PLOT.hi, deg)) - PLOT.lo) / (PLOT.hi - PLOT.lo)) * (bottom - top);
  g.font = look.font;
  g.lineJoin = "round";
  g.globalAlpha = 1;

  // Beat grid: a click on every line.
  for (let b = 0; b <= lesson.beats; b++) {
    g.strokeStyle = b % 4 === 0 ? look.bar : look.grid;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(x(b), top);
    g.lineTo(x(b), h - PLOT.padB);
    g.stroke();
    if (b < lesson.beats) {
      g.fillStyle = look.label;
      g.textAlign = "center";
      g.fillText(String((b % 4) + 1), x(b), h - 7);
    }
  }
  g.textAlign = "right";
  for (const [deg, label] of [
    [0, "start"],
    [lesson.strokeDegrees, `${lesson.strokeDegrees}°`],
  ] as const) {
    g.strokeStyle = look.grid;
    g.beginPath();
    g.moveTo(PLOT.padL, y(deg));
    g.lineTo(w - PLOT.padR, y(deg));
    g.stroke();
    g.fillStyle = look.label;
    g.fillText(label, PLOT.padL - 6, y(deg) + 4);
  }

  // The example.
  g.strokeStyle = look.example;
  g.lineWidth = 2;
  g.beginPath();
  for (let i = 0; i <= lesson.beats * 100; i++) {
    const b = i / 100;
    if (i === 0) g.moveTo(x(b), y(lesson.position(b)));
    else g.lineTo(x(b), y(lesson.position(b)));
  }
  g.stroke();

  const line = (points: Iterable<readonly [number, number]>) => {
    g.beginPath();
    let pen = false;
    for (const [b, deg] of points) {
      if (b < 0 || b > lesson.beats) continue;
      if (pen) g.lineTo(x(b), y(deg));
      else g.moveTo(x(b), y(deg));
      pen = true;
    }
    g.stroke();
  };

  // The take before, faintly and dashed.
  if (live.compare?.length) {
    g.strokeStyle = look.before;
    g.globalAlpha = 0.5;
    g.lineWidth = 1.5;
    g.setLineDash([4, 3]);
    line(live.compare);
    g.setLineDash([]);
    g.globalAlpha = 1;
  }

  // The take on show, with a dot where the record turned.
  if (live.samples.length) {
    g.strokeStyle = look.you;
    g.lineWidth = 2;
    line(live.samples.map((s) => [s.beat, s.deg] as const));
  }
  if (result) {
    g.fillStyle = look.you;
    for (const turn of result.made) {
      if (turn.beat < 0 || turn.beat > lesson.beats) continue;
      g.beginPath();
      g.arc(x(turn.beat), y(turn.deg), 3.5, 0, Math.PI * 2);
      g.fill();
    }
    // Where a stroke broke into parts: a ring, so it is not taken for a turn.
    g.strokeStyle = look.you;
    g.lineWidth = 1.5;
    for (const stop of result.parts?.breaks ?? []) {
      if (stop.beat < 0 || stop.beat > lesson.beats) continue;
      g.beginPath();
      g.arc(x(stop.beat), y(stop.deg), 5, 0, Math.PI * 2);
      g.stroke();
    }
  }

  // Fader lane.
  const laneY = h - PLOT.padB - laneHeight + 10;
  g.fillStyle = look.label;
  g.textAlign = "right";
  g.fillText("fader", PLOT.padL - 6, laneY + 12);
  if (!lesson.fader) {
    g.fillStyle = look.example;
    g.globalAlpha = 0.35;
    g.fillRect(x(0), laneY, x(lesson.beats) - x(0), 16);
    g.globalAlpha = 1;
    g.textAlign = "left";
    g.fillText("open the whole time", x(0) + 6, laneY + 12);
  } else {
    // The example: solid where the fader is open, a gap where it is shut.
    g.fillStyle = look.example;
    g.globalAlpha = 0.55;
    for (let c = 0; c < lesson.beats; c += lesson.fader.cycle) {
      for (const [from, to] of lesson.fader.open) g.fillRect(x(c + from), laneY, x(Math.min(lesson.beats, c + to)) - x(c + from), 14);
    }
    g.globalAlpha = 1;
    // The player's crossfader, the same way, judged with the cut-in the take used.
    const youY = laneY + 18;
    g.fillStyle = look.label;
    g.fillText("you", PLOT.padL - 6, youY + 11);
    if (live.faderSamples.length) {
      const timeline = faderTimeline(live.faderSamples, live.faderCal ?? frame.cal);
      const end = mode === "take" && beat !== null ? Math.min(lesson.beats, beat) : lesson.beats;
      const edges = [0, ...timeline.changes.map((c) => c.beat).filter((b) => b > 0 && b < end), end];
      g.fillStyle = look.you;
      g.globalAlpha = 0.75;
      for (let i = 0; i + 1 < edges.length; i++) {
        const from = edges[i] ?? 0;
        const to = edges[i + 1] ?? from;
        if (timeline.openAt((from + to) / 2)) g.fillRect(x(from), youY, x(to) - x(from), 14);
      }
      g.globalAlpha = 1;
    } else if (result || mode === "take") {
      g.fillStyle = look.label;
      g.textAlign = "left";
      g.fillText(mode === "take" ? "move the crossfader and it shows here" : "no crossfader recorded", x(0) + 6, youY + 11);
    }
  }

  // Playhead and count-in.
  if (beat === null) return;
  if (beat < 0) {
    g.fillStyle = look.ink;
    g.font = look.countFont;
    g.textAlign = "center";
    g.fillText(String(Math.min(COUNT_IN, Math.ceil(-beat))), w / 2, (top + bottom) / 2 + 22);
    return;
  }
  const b = frame.loopBeat(beat);
  if (b <= lesson.beats) {
    g.strokeStyle = look.ink;
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(x(b), top);
    g.lineTo(x(b), h - PLOT.padB);
    g.stroke();
  }
}
