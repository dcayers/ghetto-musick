import { TECHNIQUE_COLOR, type TechniqueFamily } from "../../lib/workspace-data.js";

/**
 * Every arrowhead the canvas can draw, defined once for the document.
 *
 * The id was already keyed by family and weight — every arrowhead at the same
 * family and weight is pixel-identical, so one definition serves them all. The
 * *mount point* was the defect: `<defs>` sat inside each `TransitionEdge`, so a
 * thousand edges emitted a thousand definition blocks and roughly nine hundred
 * duplicate ids, every one of them resolving to whichever the document happened
 * to reach first.
 */

/** Which of the three visual weights an edge is drawn at. */
export type EdgeWeight = "selected" | "set" | "alt";

export const STROKE_WIDTH: Readonly<Record<EdgeWeight, number>> = {
  selected: 4,
  set: 3,
  alt: 1.5,
};

export const STROKE_OPACITY: Readonly<Record<EdgeWeight, number>> = {
  selected: 1,
  set: 1,
  alt: 0.45,
};

/**
 * Arrowhead size in flow units. Fixed rather than stroke-relative so a 4px
 * selected edge does not sprout an arrow three times the size of its neighbours.
 */
export const MARKER_SIZE: Readonly<Record<EdgeWeight, number>> = {
  selected: 11,
  set: 10,
  alt: 8,
};

const FAMILIES: readonly TechniqueFamily[] = [
  "blend",
  "effect",
  "filter",
  "energy",
  "cut",
  "unmapped",
];

const WEIGHTS: readonly EdgeWeight[] = ["selected", "set", "alt"];

export function arrowMarkerId(family: TechniqueFamily, weight: EdgeWeight): string {
  return `fg-arrow-${family}-${weight}`;
}

/*
 * The ids are fixed rather than namespaced because DESIGN.md guarantees exactly
 * one mounted graph canvas. If that ever stops being true the escape hatch is a
 * `MarkerNamespaceContext` published here, carrying a module-counter prefix —
 * not `useId()`, whose `:r1:` form is awkward inside a `url()` fragment — plus a
 * `useArrowMarkerId(family, weight)` hook. The call site in `transition-edge`
 * reads identically either way, which is why it is safe to defer.
 */

/**
 * Mount EXACTLY ONE per document, as a child of `<ReactFlow>`.
 *
 * React Flow renders its children outside the transformed viewport, so a
 * zero-size absolutely positioned svg there paints nothing and moves with
 * nothing, while `url(#…)` still resolves for the edge paths inside it.
 *
 * Each marker carries a literal `fill` rather than `context-stroke`: a literal
 * fill is what makes a marker shareable across SVG roots in every engine.
 */
export function EdgeMarkerDefs() {
  return (
    <svg
      width="0"
      height="0"
      aria-hidden="true"
      focusable="false"
      style={{ position: "absolute" }}
    >
      <defs>
        {FAMILIES.flatMap((family) =>
          WEIGHTS.map((weight) => (
            <marker
              key={arrowMarkerId(family, weight)}
              id={arrowMarkerId(family, weight)}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth={MARKER_SIZE[weight]}
              markerHeight={MARKER_SIZE[weight]}
              markerUnits="userSpaceOnUse"
              orient="auto-start-reverse"
            >
              <path
                d="M0.5 1 L9 5 L0.5 9 Z"
                fill={TECHNIQUE_COLOR[family]}
                opacity={STROKE_OPACITY[weight]}
              />
            </marker>
          )),
        )}
      </defs>
    </svg>
  );
}
