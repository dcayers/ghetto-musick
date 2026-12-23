import type { Chain, Combo, ComboSummary, Routine } from "./combo-engine.js";
import { countIn } from "./combo-runner.js";
import type { ComboLive } from "./combo-runner.js";
import type { RunMode } from "./lesson-runner.js";
import { faderTimeline } from "./scratch-engine.js";
import type { FaderCal } from "./scratch-engine.js";
import type { PlotStyle } from "./trace-plot.js";
import type { LaneControl, LaneKey, PlotRow } from "./transition-engine.js";

/**
 * A "put it together" lesson drawn over its bars. A routine is drawn as a
 * scratch is: the record above, the crossfader below, with each part named
 * over its bars and the one to work on marked. Transitions are drawn as a
 * transition is, one row for each kind of control.
 *
 * The example is one line, the take on show another, and the take before it
 * a thin faint third, with the same tokens as the other graphs.
 */

export interface ComboPlotFrame {
  readonly run: Combo;
  readonly live: ComboLive;
  readonly summary: ComboSummary | null;
  readonly mode: RunMode;
  /** The beat being heard; null while idle. */
  readonly beat: number | null;
  readonly cal: FaderCal;
}

const TITLES: Readonly<Record<LaneControl, string>> = { fader: "Channel faders", high: "High EQs", mid: "Mid EQs", low: "Bass EQs", filter: "Filters" };
const DASH = [5, 4];

/** One transition has its lesson's own rows. Two in a row have one for each kind of control, both channels in it. */
function rowsOf(run: Chain): readonly PlotRow[] {
  const [first, second] = run.legs;
  if (first && !second) return first.lesson.plot;
  return (Object.keys(TITLES) as LaneControl[]).flatMap((control) => {
    const both: [LaneKey, readonly number[]][] = [[`out.${control}`, []], [`in.${control}`, DASH]];
    const lanes = both.filter(([key]) => run.laneKeys.includes(key));
    return lanes.length ? [{ title: TITLES[control], lanes }] : [];
  });
}

/** The height the plot wants, in CSS pixels: it grows with the lesson's rows. */
export const comboPlotHeight = (run: Combo): number => (run.kind === "routine" ? 320 : rowsOf(run).length * 92 + (run.legs.length > 1 ? 46 : 28));

interface Pen {
  readonly g: CanvasRenderingContext2D;
  readonly w: number;
  readonly h: number;
  readonly look: PlotStyle;
  line(x0: number, y0: number, x1: number, y1: number, colour: string, width?: number): void;
  curve(points: readonly (readonly [number, number])[], colour: string, width: number, alpha?: number): void;
  text(words: string, x: number, y: number, colour: string, align?: CanvasTextAlign): void;
}

function penFor(canvas: HTMLCanvasElement, look: PlotStyle): Pen | null {
  const g = canvas.getContext("2d");
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!g || w === 0 || h === 0) return null;
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  g.font = look.font;
  g.lineJoin = "round";
  g.globalAlpha = 1;
  g.setLineDash([]);
  const curve: Pen["curve"] = (points, colour, width, alpha = 1) => {
    g.strokeStyle = colour;
    g.lineWidth = width;
    g.globalAlpha = alpha;
    g.beginPath();
    points.forEach(([x, y], i) => (i === 0 ? g.moveTo(x, y) : g.lineTo(x, y)));
    g.stroke();
    g.globalAlpha = 1;
  };
  return {
    g,
    w,
    h,
    look,
    curve,
    line: (x0, y0, x1, y1, colour, width = 1) => curve([[x0, y0], [x1, y1]], colour, width),
    text(words, x, y, colour, align = "left") {
      g.fillStyle = colour;
      g.textAlign = align;
      g.fillText(words, x, y);
    },
  };
}

export function drawComboPlot(canvas: HTMLCanvasElement, look: PlotStyle, frame: ComboPlotFrame): void {
  const pen = penFor(canvas, look);
  if (!pen) return;
  const { run } = frame;
  const { x, top, bottom } = run.kind === "routine" ? drawRoutine(pen, run, frame) : drawChain(pen, run, frame);

  // Playhead and count-in.
  const { beat } = frame;
  if (beat === null) return;
  if (beat < 0) {
    pen.g.font = look.countFont;
    pen.text(String(countIn(beat)), pen.w / 2, (top + bottom) / 2 + 22, look.ink, "center");
  } else if (beat <= run.beats) pen.line(x(beat), top, x(beat), bottom, look.ink, 1.5);
}

interface Drawn {
  x(beat: number): number;
  top: number;
  bottom: number;
}

/** The width of a name if it fits, or its first word, or the part's number. */
const fitting = (g: CanvasRenderingContext2D, name: string, index: number, room: number): string =>
  [name, name.split(" ")[0] ?? name].find((n) => g.measureText(n).width <= room) ?? String(index + 1);

function drawRoutine(pen: Pen, run: Routine, { live, summary, mode, beat, cal }: ComboPlotFrame): Drawn {
  const { g, w, h, look } = pen;
  const left = 46;
  const right = w - 12;
  const top = 38;
  const foot = h - 22;
  const lane = foot - 46;
  const bottom = lane - 6;
  const x = (b: number) => left + (b / run.beats) * (right - left);
  const y = (deg: number) => bottom - ((Math.max(-25, Math.min(95, deg)) + 25) / 120) * (bottom - top);

  const worst = mode === "take" ? null : summary?.worst;
  for (const p of run.parts) {
    const from = x(p.start);
    const width = x(p.end) - from;
    if (p.index % 2) {
      g.fillStyle = look.grid;
      g.globalAlpha = 0.35;
      g.fillRect(from, 4, width, foot - 4);
      g.globalAlpha = 1;
    }
    const playing = beat !== null && beat >= p.start && beat < p.end;
    pen.text(fitting(g, p.name, p.index, width - 8), from + 6, 17, playing ? look.example : look.ink);
    // The part, or the change into it, that the scorecard says to work on.
    if (worst?.index !== p.index) continue;
    const words = worst.kind === "change" ? ["work on the change", "the change", "↓"] : ["work on this", "this one", "↓"];
    pen.text(words.find((n) => g.measureText(n).width <= width - 8) ?? "", from + 6, 31, look.you);
  }
  for (let b = 0; b <= run.beats; b++) {
    pen.line(x(b), top, x(b), foot, b % 4 === 0 ? look.bar : look.grid);
    if (b % 4 === 0 && b < run.beats) pen.text(`bar ${b / 4 + 1}`, x(b) + 3, h - 7, look.label);
  }
  pen.text("start", left - 6, y(0) + 4, look.label, "right");

  const example: [number, number][] = [];
  for (let b = 0; b <= run.beats; b += 0.02) example.push([x(b), y(run.position(b))]);
  pen.curve(example, look.example, 2);
  const trace = (points: readonly (readonly [number, number])[], colour: string, width: number, alpha = 1) =>
    pen.curve(points.filter(([b]) => b >= 0 && b <= run.beats).map(([b, deg]) => [x(b), y(deg)] as const), colour, width, alpha);
  if (live.compare?.kind === "routine") {
    g.setLineDash([4, 3]);
    trace(live.compare.trace, look.before, 1.5, 0.5);
    g.setLineDash([]);
  }
  trace(live.record.map((s) => [s.beat, s.deg] as const), look.you, 2);

  // The crossfader: solid where it is open, a gap where it is shut.
  pen.text("fader", left - 6, lane + 13, look.label, "right");
  pen.text("you", left - 6, lane + 32, look.label, "right");
  g.fillStyle = look.example;
  g.globalAlpha = 0.55;
  for (const [from, to] of run.faderStretches) g.fillRect(x(from), lane + 2, x(to) - x(from), 14);
  if (live.fader.length) {
    const timeline = faderTimeline(live.fader, live.cal ?? cal);
    const end = mode === "take" ? Math.min(run.beats, Math.max(0, beat ?? 0)) : run.beats;
    const edges = [0, ...timeline.changes.map((c) => c.beat).filter((b) => b > 0 && b < end), end];
    g.fillStyle = look.you;
    g.globalAlpha = 0.75;
    edges.slice(1).forEach((to, i) => {
      const from = edges[i] ?? to;
      if (timeline.openAt((from + to) / 2)) g.fillRect(x(from), lane + 21, x(to) - x(from), 14);
    });
  }
  g.globalAlpha = 1;
  if (!live.fader.length && (mode === "take" || summary)) {
    pen.text(mode === "take" ? "move the crossfader and it shows here" : "no crossfader recorded", left + 6, lane + 32, look.label);
  }
  return { x, top, bottom: foot };
}

function drawChain(pen: Pen, run: Chain, { live, mode, beat }: ComboPlotFrame): Drawn {
  const { g, w, h, look } = pen;
  const several = run.legs.length > 1;
  const left = 8;
  const right = w - 8;
  const top = several ? 24 : 6;
  const bottom = h - 22;
  const rows = rowsOf(run);
  const rowHeight = (bottom - top) / rows.length;
  const x = (b: number) => left + (b / run.beats) * (right - left);

  for (const gap of run.gaps) {
    g.fillStyle = look.grid;
    g.globalAlpha = 0.35;
    g.fillRect(x(gap.from), 4, x(gap.to) - x(gap.from), bottom - 4);
    g.globalAlpha = 1;
    pen.text("In between", (x(gap.from) + x(gap.to)) / 2, 17, look.label, "center");
  }
  // Bars are numbered from the start of each transition, as the steps count them.
  const roomy = x(4) - x(0) >= 18;
  for (const { lesson, start, end, index } of run.legs) {
    if (several) pen.text(`${index ? "Second" : "First"}: ${lesson.name.toLowerCase()}`, (x(start) + x(end)) / 2, 17, look.ink, "center");
    for (let bar = 0; bar <= lesson.bars; bar++) {
      const phrase = bar % 4 === 0;
      pen.line(x(start + bar * 4), top, x(start + bar * 4), bottom, phrase ? look.bar : look.grid);
      if (bar < lesson.bars && (roomy || phrase)) {
        pen.text(String(bar + 1), roomy ? x(start + bar * 4 + 2) : x(start + bar * 4) + 3, h - 7, phrase ? look.before : look.label, roomy ? "center" : "left");
      }
    }
  }

  const playedTo = mode === "take" ? Math.min(run.beats, Math.max(0, beat ?? 0)) : run.beats;
  const before = live.compare?.kind === "chain" ? live.compare.lanes : null;
  rows.forEach((row, r) => {
    const y0 = top + r * rowHeight;
    const y = (place: number) => y0 + rowHeight - 8 - place * (rowHeight - 32); // clear of the row's title
    pen.text(row.title, left + 4, y0 + 12, look.label);
    pen.line(left, y0 + rowHeight, right, y0 + rowHeight, look.bar);
    // A take, held between messages as the mixer holds its place.
    const trace = (points: readonly (readonly [number, number])[] | undefined, colour: string, width: number, alpha: number, end: number) => {
      if (!points?.length) return;
      const path: [number, number][] = [];
      let last: number | null = null;
      for (const [b, v] of points) {
        const at = x(Math.max(0, Math.min(run.beats, b)));
        if (last !== null) path.push([at, y(last)]);
        path.push([at, y(v)]);
        last = v;
      }
      if (last !== null) path.push([x(end), y(last)]);
      pen.curve(path, colour, width, alpha);
    };
    for (const [key, dash] of row.lanes) {
      g.setLineDash([...dash]);
      const example: [number, number][] = [];
      for (let b = 0; b <= run.beats; b += 0.125) example.push([x(b), y(run.at(key, b))]);
      pen.curve(example, look.example, 2.5);
      trace(before?.[key], look.before, 1.2, 0.6, run.beats);
      trace(live.lanes[key]?.map((s) => [s.beat, s.value] as const), look.you, 2, 1, playedTo);
    }
    g.setLineDash([]);
  });
  return { x, top, bottom };
}
