import { memo, useContext, type CSSProperties } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  useStore,
  type Edge,
  type EdgeProps,
} from "@xyflow/react";
import { Button } from "react-aria-components";
import { AlertTriangle, Clock, Sparkles } from "lucide-react";
import { TECHNIQUE_COLOR, isUnsetBars, techniqueSpec } from "../../lib/workspace-data.js";
import { EDIT_IN_TIMELINE_KEY } from "../../lib/shortcuts.js";
import { useIsMixPlaying } from "../../state/playing-now.js";
import { useTrackById, useWorkspace } from "../../state/workspace.js";
import { HearMixButton, SMALL_ACTION } from "../hear-mix-button.js";
import { cx } from "../primitives.js";
import { Hint } from "../ui.js";
import {
  EDGE_ACTION_GAP,
  EDGE_ACTION_LENGTH,
  EDGE_ACTION_SIZE,
  EdgeActionContext,
  LABEL_ZOOM_FLOOR,
  counterScale,
  edgeCurvature,
  transitionPath,
  useEdgeLabelPlacement,
  type EdgeActionPlacement,
} from "./edge-label-layout.js";
import { STROKE_OPACITY, STROKE_WIDTH, arrowMarkerId, type EdgeWeight } from "./edge-markers.js";
import { edgeLabelParts, edgeName, type SetLeg } from "./edge-plan.js";
import { useTechniqueOver } from "./technique-drag.js";
import { editInTimeline } from "./timeline-link.js";

/**
 * A transition on the canvas.
 *
 * §7 asks for a *readable* edge, which means the technique has to survive
 * greyscale: hue names the family, the dash pattern separates families that
 * sit near each other on the wheel, and the label spells it out. Any one of
 * the three alone is a guess.
 *
 * The label carries the rest of the plan as well: the length in bars, and for
 * an edge the open set plays, which two places in the running order it joins.
 * Those are the timeline block's own words, so an edge and its block read as
 * the same thing.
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
  /** Where the open set plays this transition. Empty for an alternative route. */
  readonly legs: readonly SetLeg[];
  readonly isAiSuggested: boolean;
  readonly hasWarning: boolean;
}

const NO_LEGS: readonly SetLeg[] = [];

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
  const legs = data?.legs ?? NO_LEGS;
  const isAiSuggested = data?.isAiSuggested ?? false;
  const hasWarning = data?.hasWarning ?? false;

  // A boolean from a store that changes only when a song or a mix does, so
  // the transport's ticking reaches no edge at all.
  const isPlaying = useIsMixPlaying(transitionId);

  const weight: EdgeWeight = selected ? "selected" : legs.length > 0 ? "set" : "alt";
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
  const ariaLabel =
    edgeName({
      technique: spec.id,
      bars: transition?.bars,
      legs,
      fromTitle: from?.title ?? null,
      toTitle: to?.title ?? null,
      isAiSuggested,
    }) +
    (selected ? ", selected" : "") +
    (isPlaying ? ", playing" : "");
  const label = edgeLabelParts({
    technique: spec.id,
    bars: transition?.bars,
    legs,
    // The solver sized the label from the same threshold (`simplified` in
    // `graph-canvas`), so the words drawn are the words it made room for.
    simplified: zoom < LABEL_ZOOM_FLOOR,
  });

  // A technique held over this edge, waiting to be dropped on it.
  const offered = useTechniqueOver(transitionId);
  const offeredColor =
    offered === null ? null : TECHNIQUE_COLOR[techniqueSpec(offered).family];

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

      {isPlaying && (
        // The ink the Timeline's playhead is drawn in, as a casing round the
        // stroke: the technique keeps its hue and its dashes, and a line with
        // a bright edge either side is told from one without in greyscale.
        // Inside the violet of a selected edge, which is wider and dimmer, so
        // an edge that is both shows both.
        <path
          d={path}
          data-playing=""
          fill="none"
          stroke="var(--color-ink)"
          strokeWidth={strokeWidth + 4}
          strokeLinecap="round"
          className="pointer-events-none"
        />
      )}

      {isPlaying && (
        // The canvas between the casing and the stroke, or the dashes of a
        // technique that has them would fill with ink and be lost.
        <path
          d={path}
          fill="none"
          stroke="var(--color-canvas)"
          strokeWidth={strokeWidth + 1}
          strokeLinecap="round"
          className="pointer-events-none"
        />
      )}

      {offeredColor !== null && (
        // The colour the edge would take, under the one it has. In the
        // technique's own hue rather than the accent: nothing is selected yet,
        // and the hue answers "what will this become" before the drop does.
        // The stroke and the word stay as they are, because swapping them
        // resizes the label under the cursor that is aiming at it.
        <path
          d={path}
          fill="none"
          stroke={offeredColor}
          strokeWidth={strokeWidth + 10}
          strokeOpacity={0.45}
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
          // An alternative being heard is not quiet while it is.
          opacity: isPlaying ? 1 : strokeOpacity,
          ...(spec.dash !== null ? { strokeDasharray: spec.dash } : {}),
        }}
      />

      {labelOffset !== null && (
        <EdgeLabelRenderer>
          <div
            // The renderer's container is pointer-events:none so edges stay
            // clickable through it; the label has to opt back in.
            className="nodrag nopan absolute flex items-center gap-1"
            // React Flow puts the same attribute on the edge itself. The label
            // is portalled out of that element, so it carries its own for a
            // drop or a keypress on the label to be traced to its transition.
            data-id={transitionId ?? undefined}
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
              data-playing={isPlaying ? "" : undefined}
              className={cx(
                // An opaque chip, not a 75% wash: where a label does land over
                // a node the wash muddied the word against Card Black. The
                // hairline is what separates the chip from the node behind it.
                // No shadow — the chip is not lifted, it is placed.
                "bg-canvas rounded-control flex items-center gap-1 border px-1 py-px text-label font-medium whitespace-nowrap",
                isPlaying ? "border-ink" : "border-border",
                selected && "ring-accent ring-1",
              )}
              style={{
                ...(offeredColor !== null
                  ? { outline: `2px solid ${offeredColor}`, outlineOffset: 1 }
                  : {}),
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
              {label.position !== null && (
                // The set's path, in ink and behind a rule of its own. Not
                // violet: the canvas can hold a whole set's worth of these,
                // and among them the one selected edge has to stay findable.
                <span className="text-ink border-border-quiet border-r pr-1 font-mono text-meta tabular-nums">
                  {label.position}
                </span>
              )}
              {isAiSuggested && (
                <Sparkles size={9} aria-hidden="true" className="text-accent-text" />
              )}
              {label.technique}
              {label.bars !== null && (
                <span
                  className={cx(
                    "font-mono text-meta tabular-nums",
                    // Absence is a dash and a step quieter, as it is on the
                    // set's cards: never a zero, and never a number.
                    isUnsetBars(transition?.bars) ? "text-ink-subtle" : "text-ink-muted",
                  )}
                >
                  {label.bars}
                </span>
              )}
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

            {selected && transitionId !== null && <EdgeActions transitionId={transitionId} />}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});

/** Where the buttons sit, against the label's own box rather than its solved width. */
function edgeActionStyle({ side, isStacked }: EdgeActionPlacement): CSSProperties {
  const width = isStacked ? EDGE_ACTION_SIZE : EDGE_ACTION_LENGTH;
  const height = isStacked ? EDGE_ACTION_LENGTH : EDGE_ACTION_SIZE;
  return {
    width,
    height,
    gap: EDGE_ACTION_GAP,
    ...(side.includes("left")
      ? { right: "100%", marginRight: EDGE_ACTION_GAP }
      : side.includes("right")
        ? { left: "100%", marginLeft: EDGE_ACTION_GAP }
        : { left: "50%", marginLeft: -width / 2 }),
    ...(side.includes("above")
      ? { bottom: "100%", marginBottom: EDGE_ACTION_GAP }
      : side.includes("below")
        ? { top: "100%", marginTop: EDGE_ACTION_GAP }
        : { top: "50%", marginTop: -height / 2 }),
  };
}

/**
 * What the selected edge can be asked for: to be heard, and to be opened in
 * the timeline.
 *
 * Out of the label's flow, on the side `placeEdgeAction` found room: were they
 * in the row, appearing on the first click would slide the word out from
 * under the second click of a double-click.
 */
function EdgeActions({ transitionId }: { transitionId: string }) {
  const placement = useContext(EdgeActionContext);
  if (placement === null) return null;

  return (
    <span
      className={cx("absolute flex", placement.isStacked && "flex-col")}
      style={edgeActionStyle(placement)}
      // Two quick presses here are two presses. On the edge they are a
      // double-click, which opens the timeline.
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <HearMixButton transitionId={transitionId} />
      <Hint label={`Edit in timeline (${EDIT_IN_TIMELINE_KEY.toUpperCase()})`}>
        <Button
          onPress={() => editInTimeline(transitionId)}
          aria-label="Edit in timeline"
          aria-keyshortcuts={EDIT_IN_TIMELINE_KEY.toUpperCase()}
          className={SMALL_ACTION}
        >
          {/* The Timeline view's own glyph, from the view switcher. */}
          <Clock size={13} aria-hidden="true" />
        </Button>
      </Hint>
    </span>
  );
}
