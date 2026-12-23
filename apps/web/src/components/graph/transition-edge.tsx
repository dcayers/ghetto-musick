import { memo } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  useStore,
  type Edge,
  type EdgeProps,
} from "@xyflow/react";
import { Button } from "react-aria-components";
import { AlertTriangle, Sparkles } from "lucide-react";
import { TECHNIQUE_COLOR, barsClause, techniqueSpec } from "../../lib/workspace-data.js";
import { useTrackById, useWorkspace } from "../../state/workspace.js";
import { cx } from "../primitives.js";
import {
  counterScale,
  edgeCurvature,
  transitionPath,
  useEdgeLabelPlacement,
} from "./edge-label-layout.js";
import { STROKE_OPACITY, STROKE_WIDTH, arrowMarkerId, type EdgeWeight } from "./edge-markers.js";

/**
 * A transition on the canvas.
 *
 * §7 asks for a *readable* edge, which means the technique has to survive
 * greyscale: hue names the family, the dash pattern separates families that
 * sit near each other on the wheel, and the label spells it out. Any one of
 * the three alone is a guess.
 *
 * §13 governs the two weights. An edge off the active set is thinned and
 * quietened but never hidden — the alternatives are the point of the graph,
 * and a route you cannot see is a route you cannot take.
 */

export interface TransitionEdgeData extends Record<string, unknown> {
  readonly transitionId: string;
  readonly technique: string;
  /** Lateral offset among parallel routes on the same pair: 0, then alternating outward. */
  readonly parallelOffset: number;
  readonly inActiveSet: boolean;
  readonly isAiSuggested: boolean;
  readonly hasWarning: boolean;
}

export const TransitionEdge = memo(function TransitionEdge({
  data,
  selected,
  sourceX,
  sourceY,
  targetX,
  targetY,
}: EdgeProps<Edge<TransitionEdgeData>>) {
  // `transform[2]` is the viewport scale. Subscribing to just that number keeps
  // a pan from re-rendering every edge on the canvas.
  const zoom = useStore((state) => state.transform[2]);
  const transitionId = data?.transitionId ?? null;
  const selectTransition = useWorkspace((state) => state.selectTransition);
  // Read the transition rather than widening `data`: bars, endpoints, and
  // warning text are editable through the inspector, and a copy baked into the
  // edge payload would go stale the moment one of them changed.
  const transition = useWorkspace((state) =>
    transitionId === null
      ? null
      : (state.transitions.find((tx) => tx.id === transitionId) ?? null),
  );

  // Parallel routes bow apart. Curvature rather than a translated copy, so
  // both still meet their handles exactly and the arcs read as alternatives
  // between the same two tracks rather than as edges to somewhere else. The
  // path comes from the shared module because the label solver has to
  // reproduce this exact arc to know where the word will land. The handle
  // sides are not passed: every node puts its source on the right and its
  // target on the left, and the shared route is drawn for exactly that.
  const offset = data?.parallelOffset ?? 0;
  const [path, labelX, labelY] = transitionPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    curvature: edgeCurvature(offset),
  });

  const spec = techniqueSpec(data?.technique ?? "blend");
  const color = TECHNIQUE_COLOR[spec.family];
  const inActiveSet = data?.inActiveSet ?? false;
  const isAiSuggested = data?.isAiSuggested ?? false;
  const hasWarning = data?.hasWarning ?? false;

  const weight: EdgeWeight = selected ? "selected" : inActiveSet ? "set" : "alt";
  const strokeWidth = STROKE_WIDTH[weight];
  const strokeOpacity = STROKE_OPACITY[weight];

  /*
   * Where the word goes.
   *
   * The natural bezier midpoint is frequently *inside* a node — a rendered
   * scan at 1440×900 found two labels 67% covered by an opaque track node —
   * and at a fitted 0.27 zoom the counter-scaled labels of neighbouring edges
   * pile into each other. The solver in `edge-label-layout` walks candidate
   * anchors along the curve and staggers siblings; this edge only applies the
   * offset it is handed. Absent a solve (first paint) the placement is the
   * natural midpoint, so the canvas is never blank.
   */
  const placement = useEdgeLabelPlacement(transitionId);
  // "clustered" means another edge's label speaks for this one. Unreachable
  // until Tier 3 ships, but the branch has to exist for the union.
  const labelOffset = placement.kind === "clustered" ? null : placement;
  const hasLeader = placement.kind === "own" && placement.leader;

  const from = useTrackById(transition?.sourceTrackId);
  const to = useTrackById(transition?.targetTrackId);
  const endpoints = from && to ? ` from ${from.title} to ${to.title}` : "";
  const ariaLabel =
    // `barsClause` omits the clause rather than interpolating the null: a
    // template literal reads a null as the word "null", so this announced
    // "Echo out, null bars" for every transition drawn and not yet refined.
    `${spec.label}${endpoints}${barsClause(transition?.bars)}` +
    (isAiSuggested ? ", AI suggested" : "") +
    // The quieter stroke is the only thing that says "alternative" on screen;
    // it has to be said out loud too (§17).
    (inActiveSet ? "" : ", alternative route") +
    (selected ? ", selected" : "");

  const warnings = transition?.warnings ?? [];
  const warningLabel =
    warnings.length > 0 ? `Warning: ${warnings.join(". ")}` : "This transition has a warning";

  return (
    <>
      {selected && (
        // A halo rather than a colour change: the technique hue has to stay
        // readable while selected, so selection is carried by the extra
        // outline instead of overwriting the one signal the edge exists for.
        <path
          d={path}
          fill="none"
          stroke="var(--color-accent)"
          strokeWidth={strokeWidth + 6}
          strokeOpacity={0.3}
          strokeLinecap="round"
          className="pointer-events-none"
        />
      )}

      {hasLeader && labelOffset !== null && (
        /*
         * A moved label needs a line back to its stroke, or the word reads as
         * belonging to whichever edge it now sits nearest. Drawn before the
         * stroke so the route stays dominant where the two cross.
         *
         * The width counter-scales with the label rather than sitting at a
         * flat 1 flow unit, which would be a third of a pixel at the fitted
         * zoom where labels are displaced furthest. Opacity follows the route,
         * not the word: an alternative's leader is as quiet as the alternative
         * it attaches to, while the word itself stays at full strength.
         */
        <line
          x1={labelX}
          y1={labelY}
          x2={labelX + labelOffset.dx}
          y2={labelY + labelOffset.dy}
          stroke={color}
          strokeWidth={counterScale(zoom)}
          strokeOpacity={strokeOpacity}
          className="pointer-events-none"
        />
      )}

      <BaseEdge
        path={path}
        // The arrowhead is defined once per family and weight in
        // `EdgeMarkerDefs`, mounted once beside `<Background>`. Emitting the
        // `<defs>` here instead put ~1000 blocks and ~985 duplicate ids in the
        // document on a full canvas, all resolving to whichever won.
        markerEnd={`url(#${arrowMarkerId(spec.family, weight)})`}
        style={{
          stroke: color,
          strokeWidth,
          strokeLinecap: "round",
          opacity: strokeOpacity,
          ...(spec.dash !== null ? { strokeDasharray: spec.dash } : {}),
        }}
      />

      {labelOffset !== null && (
        <EdgeLabelRenderer>
          <div
            // The renderer's container is pointer-events:none so edges stay
            // clickable through it; the label has to opt back in.
            className="nodrag nopan absolute flex items-center gap-1"
            onClick={(event) => event.stopPropagation()}
            style={{
              /*
               * Counter-scaled against the viewport.
               *
               * `EdgeLabelRenderer` portals *inside* React Flow's transformed
               * viewport, so an 11px label renders at 11 × zoom. The canvas
               * allows zoom down to 0.1 and `fitView` opens below 1.0 whenever
               * the graph does not fit — so the technique labels routinely
               * opened at two or three pixels. Nodes already have a fallback for
               * this (they drop to a simplified chip below 0.45); edges had none.
               *
               * Only ever scaled *up*, never down: past 1.0 the label is already
               * legible and enlarging it would swamp the canvas.
               *
               * The solver's offset is added *before* the scale, because a
               * pre-scale translate inside the transformed viewport is in flow
               * units — the frame node rectangles live in, and the frame the
               * solver reasoned in.
               */
              transform: `translate(-50%, -50%) translate(${labelX + labelOffset.dx}px, ${labelY + labelOffset.dy}px) scale(${counterScale(zoom)})`,
              pointerEvents: "all",
            }}
          >
            <Button
              isDisabled={transitionId === null}
              onPress={() => {
                if (transitionId !== null) selectTransition(transitionId);
              }}
              aria-label={ariaLabel}
              className={cx(
                // An opaque chip, not a 75% wash: where a label does land over
                // a node the wash muddied the word against Card Black. The
                // hairline is what separates the chip from the node behind it.
                // No shadow — the chip is not lifted, it is placed.
                "border-border bg-canvas rounded-control flex items-center gap-1 border px-1 py-px text-label font-medium whitespace-nowrap",
                selected && "ring-accent ring-1",
              )}
              style={{
                // Dynamic per technique, so it cannot come from a utility class.
                color,
                /*
                 * The label is never dimmed.
                 *
                 * An alternative route is signalled by its stroke — 1.5px at 45%
                 * opacity — and that is the whole of the signal. Fading the label
                 * as well pushed three of the six technique hues under AA (cut
                 * and effect to ~4.3, the unmapped fallback to 2.68), and the
                 * label is the greyscale-survivable half of the triple encoding
                 * that PRODUCT.md requires. Quietening the route is the point;
                 * quietening the word for it is not.
                 */
              }}
            >
              {isAiSuggested && (
                <Sparkles size={9} aria-hidden="true" className="text-accent-text" />
              )}
              {spec.label}
            </Button>

            {hasWarning && (
              <span
                role="img"
                aria-label={warningLabel}
                title={warningLabel}
                className="text-warn grid place-items-center"
              >
                <AlertTriangle size={11} aria-hidden="true" />
              </span>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});
