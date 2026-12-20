import type { WorkspaceTrack } from "./workspace-data.js";
import type { OverlayMetric } from "../state/workspace.js";

/**
 * The set-shape overlay's metric logic — plan §10.4's "energy curve, BPM,
 * Camelot key".
 *
 * Pure, and shared by every surface that plots the set against position: the
 * bottom timeline panel plots it against set order, the Timeline view against
 * elapsed time. One copy, so the two can never disagree about what a hollow
 * point means or where the BPM axis starts.
 */

export const METRICS: ReadonlyArray<{ id: OverlayMetric; label: string }> = [
  { id: "energy", label: "Energy" },
  { id: "bpm", label: "BPM" },
  { id: "key", label: "Key" },
];

/**
 * Each metric borrows the token already used for it elsewhere, so the curve
 * reads as the same quantity the cards show. Colour is never the only signal —
 * the Select names the metric and every point carries a text label.
 */
export const METRIC_COLOR: Readonly<Record<OverlayMetric, string>> = {
  energy: "var(--color-energy)",
  bpm: "var(--color-bpm)",
  key: "var(--color-key)",
};

export function isMetric(value: unknown): value is OverlayMetric {
  return METRICS.some((entry) => entry.id === value);
}

export function metricLabel(metric: OverlayMetric): string {
  return METRICS.find((entry) => entry.id === metric)?.label ?? "Energy";
}

/** "8A" → 8. The number is the wheel position; the letter is the mode. */
export function camelotNumber(key: string | null): number | null {
  if (!key) return null;
  const digits = /^(\d{1,2})/.exec(key.trim())?.[1];
  if (digits === undefined) return null;
  const position = Number(digits);
  return position >= 1 && position <= 12 ? position : null;
}

export function metricValue(track: WorkspaceTrack, metric: OverlayMetric): number | null {
  if (metric === "bpm") return track.bpm;
  if (metric === "key") return camelotNumber(track.keySignature);
  return track.energy;
}

export function metricText(track: WorkspaceTrack, metric: OverlayMetric): string {
  if (metric === "bpm") return track.bpm === null ? "BPM unknown" : `${track.bpm.toFixed(0)} BPM`;
  if (metric === "key") {
    return camelotNumber(track.keySignature) === null
      ? "Key unknown"
      : `Camelot ${track.keySignature ?? ""}`.trim();
  }
  // Guarded like the two branches above it. A template literal renders a null
  // as the word "null", so an unknown energy was announced and tooltipped as
  // "Energy null of 5" — on the one point the curve deliberately draws hollow
  // to say the value is unknown. `Math.round` matches what EnergyDots fills.
  return track.energy === null ? "Energy unknown" : `Energy ${Math.round(track.energy)} of 5`;
}

export interface MetricDomain {
  readonly min: number;
  readonly max: number;
}

/**
 * Energy and Camelot have fixed ranges, so they get fixed domains — otherwise a
 * set of six flat tracks would draw a dramatic mountain range out of a one-step
 * difference. BPM has no natural bounds, so it is scaled to the set with
 * headroom, and a set that is all one tempo still draws a flat line rather than
 * dividing by zero.
 */
export function domainFor(metric: OverlayMetric, values: readonly number[]): MetricDomain {
  if (metric === "energy") return { min: 1, max: 5 };
  if (metric === "key") return { min: 1, max: 12 };
  if (values.length === 0) return { min: 0, max: 1 };
  const min = Math.min(...values);
  const max = Math.max(...values);
  return min === max ? { min: min - 4, max: max + 4 } : { min: min - 2, max: max + 2 };
}

/**
 * Axis endpoints.
 *
 * "High"/"Low" would be a lie for Camelot — 12A is adjacent to 1A, not above it
 * — and it makes the gutter cost 38px to say nothing. Printing the actual
 * domain endpoints means a value can be read off the curve.
 */
export function axisLabels(
  metric: OverlayMetric,
  domain: MetricDomain,
): { top: string; bottom: string } {
  if (metric === "key") return { top: "12A", bottom: "1A" };
  if (metric === "energy") return { top: "High", bottom: "Low" };
  return { top: `${Math.round(domain.max)}`, bottom: `${Math.round(domain.min)}` };
}

/**
 * A smooth path through the points (Catmull-Rom as cubic béziers).
 *
 * Hand-rolled SVG rather than a chart library: this is one smooth path over at
 * most a few dozen points whose x positions are dictated by the cards above,
 * and no charting library gives that alignment for less code than this.
 */
export function smoothPath(points: ReadonlyArray<{ x: number; y: number }>): string {
  const first = points[0];
  if (!first) return "";
  if (points.length === 1) return `M ${first.x} ${first.y}`;

  const segments = [`M ${first.x} ${first.y}`];
  for (let index = 0; index < points.length - 1; index += 1) {
    const previous = points[index - 1] ?? points[index];
    const current = points[index];
    const next = points[index + 1];
    const after = points[index + 2] ?? next;
    if (!previous || !current || !next || !after) continue;

    const control1 = {
      x: current.x + (next.x - previous.x) / 6,
      y: current.y + (next.y - previous.y) / 6,
    };
    const control2 = {
      x: next.x - (after.x - current.x) / 6,
      y: next.y - (after.y - current.y) / 6,
    };
    segments.push(
      `C ${control1.x} ${control1.y}, ${control2.x} ${control2.y}, ${next.x} ${next.y}`,
    );
  }
  return segments.join(" ");
}
