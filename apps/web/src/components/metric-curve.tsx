import {
  Button,
  ListBox,
  ListBoxItem,
  Popover,
  Select,
  SelectValue,
} from "react-aria-components";
import { ChevronDown } from "lucide-react";

import {
  METRICS,
  METRIC_COLOR,
  isMetric,
  metricLabel,
  metricText,
  metricValue,
  smoothPath,
  type MetricDomain,
} from "../lib/set-metrics.js";
import type { WorkspaceTrack } from "../lib/workspace-data.js";
import { useWorkspace, type OverlayMetric } from "../state/workspace.js";

/**
 * The set's shape over time, and the control that picks what it plots.
 *
 * Shared by the bottom timeline panel (x from set order) and the Timeline view
 * (x from elapsed time). Each caller decides where a point sits; this decides
 * what a point looks like, so a hollow point means "unknown" on both.
 */

/** Keeps the extreme points off the chart edges so their circles aren't clipped. */
export const CHART_PAD = 10;

export interface CurveEntry {
  /** The set item — a set may play one track twice, so the track id is not a key. */
  readonly itemId: string;
  readonly track: WorkspaceTrack;
  /** Horizontal centre of the point, in the caller's lane coordinates. */
  readonly x: number;
}

export function MetricCurve({
  entries,
  width,
  height,
  metric,
  domain,
  isSelected: isEntrySelected,
  guides,
  label,
}: {
  entries: readonly CurveEntry[];
  width: number;
  height: number;
  metric: OverlayMetric;
  domain: MetricDomain;
  isSelected: (itemId: string, trackId: string) => boolean;
  /** x positions of the boundary guides — one per transition. */
  guides: readonly number[];
  /** The picture's accessible name. */
  label: string;
}) {
  const color = METRIC_COLOR[metric];
  const span = domain.max - domain.min || 1;
  const plotHeight = height - CHART_PAD * 2;

  const points = entries.map((entry) => {
    const value = metricValue(entry.track, metric);
    // An unknown value still needs a y or the polyline breaks into segments;
    // the midline is the least misleading placement, and the point is drawn
    // hollow with an "unknown" title so it is never read as real data.
    const ratio = value === null ? 0.5 : (value - domain.min) / span;
    return {
      itemId: entry.itemId,
      track: entry.track,
      value,
      x: entry.x,
      y: CHART_PAD + (1 - Math.max(0, Math.min(1, ratio))) * plotHeight,
    };
  });

  const first = points[0];
  const last = points[points.length - 1];
  // A single point has no line and no area. The dot alone is the honest
  // rendering of a one-track set.
  const hasCurve = points.length >= 2 && first !== undefined && last !== undefined;
  const curve = hasCurve ? smoothPath(points) : "";
  const area = hasCurve ? `${curve} L ${last.x} ${height} L ${first.x} ${height} Z` : "";

  return (
    <div>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={label}
        className="block"
      >
        {/* One guide per transition — it is what ties a step in the curve to
            the mix causing it. */}
        {guides.map((x, index) => (
          <line
            key={`guide-${index}`}
            x1={x}
            y1={0}
            x2={x}
            y2={height}
            // Quiet, not control-grade. These guides identify nothing; at
            // `--color-border`'s 4.17:1 a set of twenty of them read louder
            // than the 2.25px curve they exist to annotate.
            stroke="var(--color-border-quiet)"
            strokeWidth={1}
          />
        ))}

        {hasCurve && (
          <>
            <path d={area} fill={color} opacity={0.2} />
            <path
              d={curve}
              fill="none"
              stroke={color}
              strokeWidth={2.25}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          </>
        )}

        {points.map((point) => {
          const isSelected = isEntrySelected(point.itemId, point.track.id);
          return (
            <circle
              key={point.itemId}
              cx={point.x}
              cy={point.y}
              r={isSelected ? 4.5 : 3}
              fill={point.value === null ? "var(--color-surface)" : color}
              stroke={
                point.value === null
                  ? "var(--color-danger)"
                  : isSelected
                    ? "var(--color-ink)"
                    : "var(--color-surface)"
              }
              strokeWidth={1.5}
            >
              <title>{`${point.track.title} — ${metricText(point.track, metric)}`}</title>
            </circle>
          );
        })}
      </svg>

      {/* The curve is a picture; this is the same data as text, so it is not
          shape-and-colour-only for anyone using a screen reader. */}
      <ol className="sr-only">
        {points.map((point, position) => (
          <li key={point.itemId}>
            {position + 1}. {point.track.title} — {metricText(point.track, metric)}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** The curve's accessible name, said the same way wherever it is drawn. */
export function curveLabel(metric: OverlayMetric, count: number, against: string): string {
  return `${metricLabel(metric)} across ${count} track${count === 1 ? "" : "s"} ${against}`;
}

/**
 * Picks the plotted metric. One store value, so the panel and the Timeline
 * view always plot the same thing.
 */
export function OverlayMetricSelect({ isDisabled }: { isDisabled: boolean }) {
  const overlayMetric = useWorkspace((state) => state.overlayMetric);
  const setOverlayMetric = useWorkspace((state) => state.setOverlayMetric);

  return (
    <Select
      aria-label="Overlay metric"
      selectedKey={overlayMetric}
      onSelectionChange={(key) => {
        if (isMetric(key)) setOverlayMetric(key);
      }}
      isDisabled={isDisabled}
    >
      <Button className="border-border bg-surface-raised text-ink hover:border-border-strong rounded-control flex items-center gap-1.5 border px-2 py-1 text-label outline-none disabled:opacity-50">
        <SelectValue />
        <ChevronDown size={12} aria-hidden="true" />
      </Button>
      <Popover className="border-border bg-surface-overlay min-w-[var(--trigger-width)] rounded-md border p-1 shadow-lg">
        <ListBox className="outline-none">
          {METRICS.map((entry) => (
            <ListBoxItem
              key={entry.id}
              id={entry.id}
              // `data-[selected]` rather than a `selected:` variant — that
              // needs the React Aria Tailwind plugin, which is not installed.
              className="text-ink-muted data-[selected]:text-accent-text data-[focused]:bg-surface-raised cursor-pointer rounded px-2 py-1 text-label outline-none"
            >
              {entry.label}
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </Select>
  );
}
