import { nearestBeat } from "./cue-engine.js";
import type { Band, CueLesson, DriftSample, PressEvent, PressLesson, PressResult, TempoLesson } from "./cue-engine.js";
import type { CueLive, LiveMatch } from "./cue-runner.js";
import type { CueTake } from "./cue-takes.js";
import { COUNT_IN } from "./lesson-runner.js";
import type { RunMode } from "./lesson-runner.js";
import { readPlotStyle } from "./trace-plot.js";
import type { PlotStyle } from "./trace-plot.js";

/**
 * The two drawings of a cueing lesson, both canvases because they redraw every
 * frame.
 *
 * `drawCuePlot` is the lesson over its bars: a row for each button with the
 * example's presses and the player's, and under them how far each one was
 * from its beat. For the tempo lesson, how fast the player's track ran and how
 * far apart the beats were.
 *
 * `drawMatch` is the tempo lesson live: a marker that moves with the slider,
 * and both tracks' beats running toward a line where they are heard.
 */

export interface CuePlotStyle extends PlotStyle {
  /** On target. */
  readonly good: string;
}

export const readCuePlotStyle = (el: Element): CuePlotStyle => ({
  ...readPlotStyle(el),
  good: getComputedStyle(el).getPropertyValue("--color-ok").trim() || "#34d399",
});

const PRESS_ROW = 46;
const TIMING_ROW = 130;
const TEMPO_ROW = 135;
const TEMPO_MOST = 6; // percent, at either edge of the tempo's row and of the live marker

/** The height the plot wants for a lesson, in CSS pixels. */
export const cuePlotHeight = (lesson: CueLesson): number => (lesson.kind === "tempo" ? TEMPO_ROW * 2 : lesson.plot.length * PRESS_ROW + TIMING_ROW) + 28;

/** Size a canvas for its box and the screen, and hand back a cleared context; null while it has no size. */
function clean(canvas: HTMLCanvasElement): { g: CanvasRenderingContext2D; w: number; h: number } | null {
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
  g.globalAlpha = 1;
  g.lineJoin = "round";
  return { g, w, h };
}

const clamp = (x: number, most: number): number => Math.max(-most, Math.min(most, x));

/* ------------------------------------------------- the lesson over its bars -- */

export interface CuePlotFrame {
  readonly lesson: CueLesson;
  readonly live: CueLive;
  readonly mode: RunMode;
  /** The beat being heard; null while idle. */
  readonly beat: number | null;
  /** For turning the bands, which are in ms, into beats. */
  readonly bpm: number;
  /** A take by ear: the player's lines wait until it is over. */
  readonly blind: boolean;
}

interface Area {
  readonly g: CanvasRenderingContext2D;
  readonly look: CuePlotStyle;
  readonly x: (beat: number) => number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  /** A row's title, and the line under it. */
  readonly row: (y0: number, height: number, title: string) => void;
  /** The close band and the one on target, either side of a row's middle. */
  readonly shade: (y: (value: number) => number, band: Band) => void;
}

export function drawCuePlot(canvas: HTMLCanvasElement, look: CuePlotStyle, frame: CuePlotFrame): void {
  const { lesson, live, mode, beat } = frame;
  const sheet = clean(canvas);
  if (!sheet) return;
  const { g, w, h } = sheet;
  g.font = look.font;
  const left = 14;
  const right = w - 10;
  const top = 6;
  const bottom = h - 22;
  // The tempo lesson's example is half as long as a take may be.
  const beats = lesson.kind === "tempo" && (mode === "demo" || (mode === "idle" && !live.hasTake)) ? lesson.exampleBeats : lesson.beats;
  const x = (b: number) => left + (b / beats) * (right - left);

  // Bars: a line at every bar, stronger every four (a phrase), numbered below.
  g.textAlign = "center";
  g.lineWidth = 1;
  const bars = beats / 4;
  const roomy = (right - left) / bars >= 18;
  for (let bar = 0; bar <= bars; bar++) {
    const phrase = bar % 4 === 0;
    g.strokeStyle = phrase ? look.bar : look.grid;
    g.beginPath();
    g.moveTo(x(bar * 4), top);
    g.lineTo(x(bar * 4), bottom);
    g.stroke();
    if (bar < bars && (roomy || phrase)) {
      g.fillStyle = phrase ? look.before : look.label;
      g.fillText(String(bar + 1), x(bar * 4 + 2), h - 7);
    }
  }

  const area: Area = {
    g,
    look,
    x,
    left,
    right,
    top,
    row(y0, height, title) {
      g.fillStyle = look.label;
      g.textAlign = "left";
      g.fillText(title, left + 4, y0 + 12, right - left - 8);
      g.strokeStyle = look.bar;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(left, y0 + height);
      g.lineTo(right, y0 + height);
      g.stroke();
    },
    shade(y, [good, close]) {
      g.globalAlpha = 0.08;
      g.fillStyle = look.example;
      g.fillRect(left, y(close), right - left, y(-close) - y(close));
      g.globalAlpha = 0.16;
      g.fillStyle = look.good;
      g.fillRect(left, y(good), right - left, y(-good) - y(good));
      g.globalAlpha = 1;
    },
  };
  // While the example plays it is drawn alone, whatever take was on show.
  const compare = mode === "demo" ? null : live.compare;
  if (lesson.kind === "tempo") plotTempo(area, lesson, frame, compare);
  else plotPresses(area, lesson, mode === "demo" ? [] : live.presses, mode === "demo" ? null : live.scored, compare);

  if (beat === null) return;
  if (beat < 0) {
    g.fillStyle = look.ink;
    g.font = look.countFont;
    g.textAlign = "center";
    g.fillText(String(Math.min(COUNT_IN, Math.ceil(-beat))), w / 2, (top + bottom) / 2 + 22);
  } else if (beat <= beats) {
    g.strokeStyle = look.ink;
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(x(beat), top);
    g.lineTo(x(beat), bottom);
    g.stroke();
  }
}

/** A row per button with the example's presses and the player's, then how far each of the player's was from its beat. */
function plotPresses({ g, look, x, left, right, top, row, shade }: Area, lesson: PressLesson, events: readonly PressEvent[], scored: PressResult | null, compare: CueTake | null): void {
  lesson.plot.forEach((r, i) => {
    const y0 = top + i * PRESS_ROW;
    row(y0, PRESS_ROW, r.title);
    g.fillStyle = look.example;
    for (const hit of lesson.hits) {
      if (!r.controls.includes(hit.control)) continue;
      g.globalAlpha = hit.free ? 0.4 : 1;
      g.fillRect(x(hit.beat) - 1.25, y0 + 17, 2.5, 13);
    }
    g.globalAlpha = 1;
    // The player's below: as wide as it was held.
    const downs = new Map<string, number>();
    g.fillStyle = look.you;
    for (const e of events) {
      if (!r.controls.includes(e.control) || e.beat < -1) continue;
      const from = downs.get(e.control);
      if (e.on) {
        if (from === undefined) g.fillRect(x(Math.max(0, e.beat)) - 1.25, y0 + 31, 2.5, 13);
        downs.set(e.control, e.beat);
      } else if (from !== undefined) {
        const start = x(Math.max(0, from));
        g.globalAlpha = 0.45;
        g.fillRect(start, y0 + 35, Math.max(0, x(Math.min(lesson.beats, e.beat)) - start), 5);
        g.globalAlpha = 1;
        downs.delete(e.control);
      }
    }
  });

  const y0 = top + lesson.plot.length * PRESS_ROW;
  row(y0, TIMING_ROW, "How far from the beat: above the line is late, below is early");
  const mid = y0 + 20 + (TIMING_ROW - 24) / 2;
  const most = lesson.bands.timing[1] * 1.5;
  const y = (ms: number) => mid - (clamp(ms, most) / most) * ((TIMING_ROW - 32) / 2);
  shade(y, lesson.bands.timing);
  g.strokeStyle = look.example;
  g.beginPath();
  g.moveTo(left, mid);
  g.lineTo(right, mid);
  g.stroke();
  const dots = (result: PressResult | null, colour: string, size: number) => {
    g.fillStyle = colour;
    g.strokeStyle = colour;
    for (const hit of result?.hits ?? []) {
      if (hit.free || hit.ms === null) continue;
      g.beginPath();
      g.arc(x(hit.beat), y(hit.ms), size, 0, Math.PI * 2);
      // Hollow: the wrong pad, or a press that was undone.
      if (hit.state === "hit") g.fill();
      else g.stroke();
    }
  };
  dots(compare?.kind === "presses" ? compare.result : null, look.before, 2.5);
  dots(scored, look.you, 4);
}

/** Two rows: how much faster or slower the player's track ran, and how far apart the beats were. */
function plotTempo({ g, look, x, left, right, top, row, shade }: Area, lesson: TempoLesson, frame: CuePlotFrame, compare: CueTake | null): void {
  const { live, mode, blind, bpm } = frame;
  row(top, TEMPO_ROW, "Your tempo against the steady track: above the line is faster");
  row(top + TEMPO_ROW, TEMPO_ROW, "Your beats against the steady ones, to the nearest beat: above the line is ahead");
  const half = (TEMPO_ROW - 32) / 2;
  const tempoMid = top + 20 + (TEMPO_ROW - 24) / 2;
  const apartMid = tempoMid + TEMPO_ROW;
  const yTempo = (pct: number) => tempoMid - (clamp(pct, TEMPO_MOST) / TEMPO_MOST) * half;
  const yApart = (beats: number) => apartMid - (beats / 0.5) * half;
  const beatMs = 60000 / bpm;
  const [good, close] = lesson.bands.apart;
  shade(yTempo, lesson.bands.tempo);
  shade(yApart, [good / beatMs, close / beatMs]);

  const line = (samples: readonly DriftSample[], at: (s: DriftSample) => number, y: (value: number) => number, jump: number) => {
    g.beginPath();
    let last: number | null = null;
    for (const s of samples) {
      const v = at(s);
      // Passing half a beat, the nearest beat changes: a jump, not a line.
      if (last === null || Math.abs(v - last) > jump) g.moveTo(x(s.beat), y(v));
      else g.lineTo(x(s.beat), y(v));
      last = v;
    }
    g.stroke();
  };
  const both = (samples: readonly DriftSample[], colour: string, width: number) => {
    g.strokeStyle = colour;
    g.lineWidth = width;
    line(samples, (s) => s.tempo, yTempo, Infinity);
    line(samples, (s) => nearestBeat(s.apart), yApart, 0.5);
  };
  if (blind && mode === "take") {
    g.fillStyle = look.label;
    g.textAlign = "center";
    g.fillText("By ear: your lines are drawn when the take ends.", (left + right) / 2, tempoMid - 8, right - left);
    return;
  }
  if (mode === "demo" || !live.hasTake) {
    both(lesson.course, look.example, 2);
    return;
  }
  if (compare?.kind === "tempo") both(compare.drift.map(([beat, tempo, apart]) => ({ beat, tempo, apart })), look.before, 1.2);
  both(live.drift, look.you, 2);
}

/* ------------------------------------------------------ the match, as it goes -- */

const BEATS_SHOWN = 1.5; // either side of now
const GAUGE = 120; // the width of the tempo's part

export interface MatchFrame {
  readonly lesson: TempoLesson;
  /** The beat being heard; null while idle. */
  readonly beat: number | null;
  /** How the two tracks stand; null until both play. */
  readonly match: LiveMatch | null;
  readonly sameKick: boolean;
}

/**
 * One part for each control. Left, the slider's: a marker for how fast the
 * player's track runs, which moves with the hand, the same way. Right, the
 * platter's: both tracks' beats running toward the line where they sound, the
 * steady one's above and the player's below; matched, each pair makes one
 * unbroken line. The beats alone are not enough: the slider only changes how
 * fast they slide apart, a few pixels a second, so it seems to do nothing.
 */
export function drawMatch(canvas: HTMLCanvasElement, look: CuePlotStyle, { lesson, beat, match, sameKick }: MatchFrame): void {
  const sheet = clean(canvas);
  if (!sheet) return;
  const { g, w, h } = sheet;
  g.font = look.font;
  const top = 38;
  const bottom = h - 20;
  const mid = (top + bottom) / 2;

  // The tempo. Up is slower, as on the slider.
  const x1 = 64;
  const x0 = 4;
  const y = (pct: number) => mid + (clamp(pct, TEMPO_MOST) / TEMPO_MOST) * ((bottom - top) / 2);
  const [good, close] = lesson.bands.tempo;
  g.textAlign = "left";
  g.fillStyle = look.label;
  g.fillText("1. Tempo: slider", x0, 13, GAUGE);
  g.fillText("slower", x1 + 8, top + 8);
  g.fillText("faster", x1 + 8, bottom);
  g.fillStyle = look.grid;
  g.fillRect(x0, top, x1 - x0, bottom - top);
  g.globalAlpha = 0.22;
  g.fillStyle = look.example;
  g.fillRect(x0, y(-close), x1 - x0, y(close) - y(-close));
  g.globalAlpha = 1;
  g.fillStyle = look.good;
  g.fillRect(x0, y(-good), x1 - x0, y(good) - y(-good));
  g.fillText("match", x1 + 8, mid + 4);
  if (match) {
    g.fillStyle = match.tempoRating === 0 ? look.ink : look.you;
    g.fillRect(x0 - 4, y(match.tempo) - 2.5, x1 - x0 + 8, 5);
  }

  // The beats.
  const from = GAUGE + 16;
  const half = (w - from) / 2;
  const centre = from + half;
  const x = (away: number) => centre + (away / BEATS_SHOWN) * half;
  const lined = match !== null && match.gapRating === 0;
  const marks = (place: number, y0: number, y1: number, colour: string) => {
    g.fillStyle = colour;
    for (let k = Math.ceil(place - BEATS_SHOWN); k <= place + BEATS_SHOWN; k++) {
      if (x(k - place) - 3 >= from) g.fillRect(x(k - place) - 3, y0, 6, y1 - y0);
    }
  };
  // Fainter until the tempo is right: the slider comes first.
  g.globalAlpha = beat === null ? 0.35 : match && match.tempoRating > 0 ? 0.55 : 1;
  const place = beat ?? 0.5;
  marks(place, top, mid, lined ? look.good : look.ink);
  if (match || beat === null) marks(place + (match?.apart ?? 0), mid, bottom, lined ? look.good : look.you);
  g.globalAlpha = 1;
  g.fillStyle = look.ink;
  g.fillRect(centre - 0.5, top - 4, 1, bottom - top + 8);
  g.fillText("Steady: the thump", from, 30, half - 8);
  g.fillStyle = look.you;
  g.fillText(`Yours: ${sameKick ? "the plucked line" : "the wooden tick"}`, from, h - 6);
  g.fillStyle = look.label;
  g.fillText("2. Beats: use the platter", from, 13, w - from);
  g.textAlign = "right";
  g.fillText("heard at the white line", w - 4, 30, half - 8);
}

/** The match in words: what to do, and how far off the two tracks are. */
export function matchWords(mode: RunMode, beat: number | null, match: LiveMatch | null): { readonly say: string; readonly numbers: string } {
  if (!match) {
    return {
      say: beat === null ? "First bring the marker to the green with the slider. Then line the beats up with the platter." : "Yours joins after the count-in.",
      numbers: "If your mark reaches the white line first, yours is ahead.",
    };
  }
  const { tempo, gapMs, rating, trend } = match;
  const gap = Math.round(Math.abs(gapMs) / 10) * 10;
  return {
    // The example says what its hand is doing beside the bar counter; here it only says when it is there.
    say: mode === "demo" ? (rating === 0 ? "Matched." : "") : match.say,
    numbers: [
      Math.abs(tempo) < 0.05 ? "Tempo: the same" : `Tempo: yours ${Math.abs(tempo).toFixed(1)}% ${tempo > 0 ? "fast" : "slow"}`,
      gap === 0 ? "Beats: together" : `Beats: yours ${gap} ms ${gapMs > 0 ? "ahead" : "behind"}, gap ${trend}`,
      ...(rating === 1 ? ["close enough to finish"] : []),
    ].join(" · "),
  };
}
