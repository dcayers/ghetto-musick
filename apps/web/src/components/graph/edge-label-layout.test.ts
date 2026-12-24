import { describe, expect, it } from "vitest";
import { Position, getBezierPath } from "@xyflow/react";

import { ACTIVE_SET, NODES, TRANSITIONS } from "../../lib/workspace-data.js";
import { edgeLabelParts, edgeLabelText, legsOf, setPathLegs } from "./edge-plan.js";
import { NODE_HEIGHT, NODE_WIDTH } from "./track-node.js";
import {
  LABEL_HEIGHT,
  LABEL_ZOOM_FLOOR,
  bezierMidpoint,
  EDGE_ACTION_GAP,
  EDGE_ACTION_LENGTH,
  EDGE_ACTION_SIZE,
  counterScale,
  edgeCurvature,
  labelWidth,
  placeEdgeAction,
  solveEdgeLabels,
  transitionPath,
  type EdgeActionPlacement,
  type EdgeGeometry,
  type EdgeLabelPlacement,
  type NodeRect,
} from "./edge-label-layout.js";

/**
 * The label solver.
 *
 * Worth pinning for two reasons. The control points are read back out of
 * `getBezierPath`'s own output rather than recomputed, so a change to React
 * Flow's path format would otherwise degrade silently to the chord — a label a
 * few units off its stroke, which nobody reports as a bug. And the solver's
 * only job is "the word does not land on a node", which is a property, not a
 * value, and can be asserted as one.
 */

function edge(partial: Partial<EdgeGeometry> & Pick<EdgeGeometry, "id">): EdgeGeometry {
  return {
    source: { x: 0, y: 0 },
    target: { x: 600, y: 0 },
    curvature: edgeCurvature(0),
    text: "Long blend",
    technique: "long-blend",
    inActiveSet: true,
    isAiSuggested: false,
    hasWarning: false,
    ...partial,
  };
}

/** The label box the solver placed, in flow units. */
function box(
  g: EdgeGeometry,
  placement: { dx: number; dy: number },
  zoom: number,
): { x0: number; y0: number; x1: number; y1: number } {
  const scale = counterScale(zoom);
  const mid = bezierMidpoint(g);
  const w = labelWidth(g.text, g.isAiSuggested, g.hasWarning) * scale;
  const h = LABEL_HEIGHT * scale;
  const cx = mid.x + placement.dx;
  const cy = mid.y + placement.dy;
  return { x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2 };
}

function nodeBox(rect: NodeRect) {
  return {
    x0: rect.x,
    y0: rect.y,
    x1: rect.x + NODE_WIDTH,
    y1: rect.y + NODE_HEIGHT,
  };
}

function intersects(
  a: { x0: number; y0: number; x1: number; y1: number },
  b: { x0: number; y0: number; x1: number; y1: number },
): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

/**
 * The authored demo graph, built the way `graph-canvas.project()` builds it:
 * handles on the node midline, the curvature from the parallel offset, and
 * the whole label's words, the length and the place in the set included.
 */
function demoScene(): { edges: EdgeGeometry[]; nodes: NodeRect[] } {
  const byTrack = new Map(NODES.map((node) => [node.trackId, node]));
  const path = setPathLegs(ACTIVE_SET, TRANSITIONS);
  const edges = TRANSITIONS.flatMap((tx) => {
    const from = byTrack.get(tx.sourceTrackId);
    const to = byTrack.get(tx.targetTrackId);
    if (!from || !to) return [];
    return [
      edge({
        id: tx.id,
        source: { x: from.x + NODE_WIDTH, y: from.y + NODE_HEIGHT / 2 },
        target: { x: to.x, y: to.y + NODE_HEIGHT / 2 },
        curvature: edgeCurvature(0),
        text: edgeLabelText(
          edgeLabelParts({
            technique: tx.technique,
            bars: tx.bars,
            legs: legsOf(path, tx.id),
            simplified: false,
          }),
        ),
        isAiSuggested: tx.origin === "ai",
        hasWarning: tx.warnings.length > 0,
      }),
    ];
  });
  return { edges, nodes: NODES.map((node) => ({ x: node.x, y: node.y })) };
}

function own(placement: EdgeLabelPlacement) {
  if (placement.kind !== "own") {
    throw new Error(`expected an "own" placement, got ${placement.kind}`);
  }
  return placement;
}

describe("counterScale", () => {
  it("undoes the viewport scale so the label holds its pixel size", () => {
    expect(counterScale(1)).toBe(1);
    expect(counterScale(0.5)).toBe(2);
  });

  it("shrinks past 1.0, where the label is already legible", () => {
    // Enlarging a label the viewport has already enlarged would swamp the
    // canvas, so the counter-scale follows the zoom upward.
    expect(counterScale(2)).toBe(0.5);
  });

  it("stops shrinking at the zoom nodes simplify at", () => {
    const floor = counterScale(LABEL_ZOOM_FLOOR);
    expect(counterScale(0.1)).toBe(floor);
    expect(counterScale(0.27)).toBe(floor);
  });
});

describe("the path React Flow returns", () => {
  it("still has the shape the control points are read back out of", () => {
    /*
     * A pin, not a redundancy. `edge-label-layout` parses the `C` segment of
     * this string to sample candidate anchors along the curve, because the
     * alternative is transcribing a private `@xyflow/system` helper that has
     * already been got wrong once. If the format changes, the module degrades
     * to the chord — a label a few units off its stroke, which nobody reports
     * as a bug. This is what makes that change loud.
     */
    const [d] = getBezierPath({
      sourceX: 0,
      sourceY: 0,
      sourcePosition: Position.Right,
      targetX: 600,
      targetY: 120,
      targetPosition: Position.Left,
      curvature: 0.25,
    });
    expect(d).toMatch(/^M(\S+),(\S+) C(\S+),(\S+) (\S+),(\S+) (\S+),(\S+)$/);
  });
});

describe("transitionPath", () => {
  // Two cards on one row, B to the right of A with a 60-unit gap. Handles sit
  // at mid-height: a source on the right edge, a target on the left.
  const A = { x: 0, y: 0 };
  const B = { x: NODE_WIDTH + 60, y: 0 };
  const midline = NODE_HEIGHT / 2;
  const forward = {
    sourceX: A.x + NODE_WIDTH,
    sourceY: midline,
    targetX: B.x,
    targetY: midline,
    curvature: edgeCurvature(0),
  };
  const back = {
    sourceX: B.x + NODE_WIDTH,
    sourceY: midline,
    targetX: A.x,
    targetY: midline,
    curvature: edgeCurvature(0),
  };

  it("is React Flow's own bezier for a transition that runs forward", () => {
    const [path, labelX, labelY] = getBezierPath({
      ...forward,
      sourcePosition: Position.Right,
      targetPosition: Position.Left,
    });
    expect(transitionPath(forward)).toEqual([path, labelX, labelY]);
  });

  it("lifts a transition back along its own row over the cards", () => {
    const [path, , labelY] = transitionPath(back);
    // The label hangs above both cards, not on the row the forward one uses.
    expect(labelY).toBeLessThan(A.y);
    expect(transitionPath(forward)[2]).toBe(midline);
    // And it is still one cubic between the same two handles.
    expect(path).toMatch(
      new RegExp(`^M${back.sourceX},${midline} C\\S+,\\S+ \\S+,\\S+ ${back.targetX},${midline}$`),
    );
  });

  it("sends a second return under the row, and a third further over it", () => {
    const first = transitionPath(back)[2];
    const second = transitionPath({ ...back, curvature: edgeCurvature(1) })[2];
    const third = transitionPath({ ...back, curvature: edgeCurvature(-1) })[2];
    expect(second).toBeGreaterThan(B.y + NODE_HEIGHT);
    expect(third).toBeLessThan(first);
  });

  it("leaves a return into another row to React Flow, which bends it through the gap", () => {
    const apart = { ...back, targetY: midline + NODE_HEIGHT + 40 };
    const [path, labelX, labelY] = getBezierPath({
      ...apart,
      sourcePosition: Position.Right,
      targetPosition: Position.Left,
    });
    expect(transitionPath(apart)).toEqual([path, labelX, labelY]);
  });

  it("bends gradually as a card is dragged off the row", () => {
    const lifts = [0, 26, 52, 78, 104].map(
      (drop) => (midline + drop / 2) - transitionPath({ ...back, targetY: midline + drop })[2],
    );
    // Strictly less lift at each step, reaching none where the rows part.
    for (let index = 1; index < lifts.length; index += 1) {
      expect(lifts[index]!).toBeLessThan(lifts[index - 1]!);
    }
    expect(lifts[lifts.length - 1]).toBeCloseTo(0);
  });
});

describe("bezierMidpoint", () => {
  it("agrees with React Flow's own label anchor", () => {
    // Both control points sit on their handle's midline, so t = 0.5 is the
    // average of the endpoints. Asserting the value rather than the formula is
    // what catches a reimplementation that took the wrong branch.
    const g = edge({ id: "a", source: { x: 10, y: 40 }, target: { x: 410, y: 140 } });
    expect(bezierMidpoint(g)).toEqual({ x: 210, y: 90 });
  });

  it("is unaffected by curvature for a left-to-right route", () => {
    const straight = edge({ id: "a", curvature: edgeCurvature(0) });
    const bowed = edge({ id: "a", curvature: edgeCurvature(3) });
    expect(bezierMidpoint(bowed)).toEqual(bezierMidpoint(straight));
  });
});

describe("solveEdgeLabels", () => {
  it("leaves a label on its stroke when nothing is in the way", () => {
    const g = edge({ id: "a" });
    const placements = solveEdgeLabels({ edges: [g], nodes: [], zoom: 1 });
    expect(own(placements.get("a")!)).toEqual({ kind: "own", dx: 0, dy: 0, leader: false });
  });

  it("moves a label off a node that sits on the midpoint", () => {
    const g = edge({ id: "a", source: { x: 0, y: 52 }, target: { x: 800, y: 52 } });
    const mid = bezierMidpoint(g);
    // Centred on the natural anchor.
    const blocker: NodeRect = { x: mid.x - NODE_WIDTH / 2, y: mid.y - NODE_HEIGHT / 2 };

    const placement = own(solveEdgeLabels({ edges: [g], nodes: [blocker], zoom: 1 }).get("a")!);

    expect(placement.dx === 0 && placement.dy === 0).toBe(false);
    expect(intersects(box(g, placement, 1), nodeBox(blocker))).toBe(false);
  });

  it("draws a leader once the word has travelled far enough to look detached", () => {
    const g = edge({ id: "a", source: { x: 0, y: 52 }, target: { x: 800, y: 52 } });
    const mid = bezierMidpoint(g);
    const blocker: NodeRect = { x: mid.x - NODE_WIDTH / 2, y: mid.y - NODE_HEIGHT / 2 };

    const placement = own(solveEdgeLabels({ edges: [g], nodes: [blocker], zoom: 1 }).get("a")!);
    expect(placement.leader).toBe(Math.hypot(placement.dx, placement.dy) > 24);
  });

  it("separates two labels that would otherwise stack", () => {
    // Two routes between the same pair, which is the multigraph case the whole
    // parallel-offset machinery exists for.
    const a = edge({ id: "a", curvature: edgeCurvature(0) });
    const b = edge({ id: "b", curvature: edgeCurvature(1), text: "Echo out" });

    const placements = solveEdgeLabels({ edges: [a, b], nodes: [], zoom: 1 });
    const boxA = box(a, own(placements.get("a")!), 1);
    const boxB = box(b, own(placements.get("b")!), 1);

    expect(intersects(boxA, boxB)).toBe(false);
  });

  it("sweeps in id order, so a selection change cannot reshuffle the labels", () => {
    const a = edge({ id: "a" });
    const b = edge({ id: "b", text: "Echo out" });

    const forwards = solveEdgeLabels({ edges: [a, b], nodes: [], zoom: 1 });
    const backwards = solveEdgeLabels({ edges: [b, a], nodes: [], zoom: 1 });

    expect(backwards.get("a")).toEqual(forwards.get("a"));
    expect(backwards.get("b")).toEqual(forwards.get("b"));
  });

  it("grows the label's flow-unit footprint as the canvas zooms out", () => {
    const g = edge({ id: "a", source: { x: 0, y: 52 }, target: { x: 800, y: 52 } });
    const mid = bezierMidpoint(g);
    const blocker: NodeRect = { x: mid.x - NODE_WIDTH / 2, y: mid.y - NODE_HEIGHT / 2 };

    // At a fitted zoom a counter-scaled label is several times its pixel size
    // in flow units, so it has to clear the node by more, not less.
    const near = own(solveEdgeLabels({ edges: [g], nodes: [blocker], zoom: 1 }).get("a")!);
    const far = own(solveEdgeLabels({ edges: [g], nodes: [blocker], zoom: 0.45 }).get("a")!);

    expect(intersects(box(g, far, 0.45), nodeBox(blocker))).toBe(false);
    expect(Math.hypot(far.dx, far.dy)).toBeGreaterThan(Math.hypot(near.dx, near.dy));
  });

  it("will not let the sibling stagger push a label back onto a node", () => {
    /*
     * The regression this pins, and the reason it is set up this precisely.
     *
     * Tier 2 used to test a staggered candidate against the *label* grid only.
     * So a word Tier 1 had placed clear of every node could be stepped
     * perpendicular straight back onto one — four of ten labels on the demo
     * graph, three of them 100% covered by an opaque track card, measured by
     * hit-testing every glyph. Node clearance is the hard constraint: two
     * labels overlapping still leaves the topmost readable, a label under a
     * node is not painted at all.
     *
     * Four parallel routes between the same pair, which all share one bezier
     * midpoint, force the stagger ladder to its fourth rung — and the blocker
     * sits exactly where that rung lands and nowhere else, so the assertion
     * fails on the old ordering and passes on the new one rather than passing
     * by luck of geometry.
     */
    const edges = Array.from({ length: 4 }, (_, index) =>
      edge({
        id: `e${index}`,
        source: { x: 0, y: 150 },
        target: { x: 1040, y: 150 },
        curvature: edgeCurvature(index),
        text: "Filter sweep",
      }),
    );
    const blocker: NodeRect = { x: 450, y: 190 };

    const placements = solveEdgeLabels({ edges, nodes: [blocker], zoom: 1 });
    for (const g of edges) {
      expect(intersects(box(g, own(placements.get(g.id)!), 1), nodeBox(blocker))).toBe(false);
    }
  });

  it("keeps every label off every node across a fan of routes and every zoom", () => {
    // The same property, stated over a shape the canvas actually produces: one
    // track with several authored routes out into a column of stacked targets.
    const targets = Array.from({ length: 6 }, (_, index) => ({
      x: 520,
      y: index * (NODE_HEIGHT + 24),
    }));
    const nodes: NodeRect[] = [{ x: 0, y: 260 }, ...targets];
    const edges = targets.map((target, index) =>
      edge({
        id: `e${index}`,
        source: { x: NODE_WIDTH, y: 260 + NODE_HEIGHT / 2 },
        target: { x: target.x, y: target.y + NODE_HEIGHT / 2 },
        curvature: edgeCurvature(index),
        text: "Filter sweep",
      }),
    );

    // The fitted zoom a crowded graph opens at, and the floor below which
    // labels stop shrinking — the two the rendered scan was taken at.
    for (const zoom of [1, 0.7375, LABEL_ZOOM_FLOOR]) {
      const placements = solveEdgeLabels({ edges, nodes, zoom });
      for (const g of edges) {
        const placement = own(placements.get(g.id)!);
        for (const node of nodes) {
          expect(intersects(box(g, placement, zoom), nodeBox(node))).toBe(false);
        }
      }
    }
  });

  it("keeps every label off every node on the authored demo graph", () => {
    /*
     * The graph a rendered scan is actually taken against.
     *
     * Three of these ten labels were measured 100% covered by an opaque track
     * card, and a fourth 70%, by hit-testing every glyph at 1440×900. Two of
     * the three are the hard cases the synthetic tests above do not produce:
     * Night Drive → Glue is a ten-unit hop between two horizontally adjacent
     * tracks, so its perpendicular points straight into one of them, and Awake
     * → Afterglow runs *backwards* between two overlapping rectangles.
     */
    const { edges, nodes } = demoScene();

    // The zoom `fitView` opens this graph at in a 1440×900 workspace, the
    // quantised bucket the solver actually receives, and 100%.
    for (const zoom of [0.75, 0.7375, 1]) {
      const placements = solveEdgeLabels({ edges, nodes, zoom });
      for (const g of edges) {
        const placement = own(placements.get(g.id)!);
        for (const node of nodes) {
          expect(intersects(box(g, placement, zoom), nodeBox(node))).toBe(false);
        }
      }
    }
  });

  it("never returns a cluster placement in this pass", () => {
    const edges = Array.from({ length: 12 }, (_, index) => edge({ id: `e${index}` }));
    const placements = solveEdgeLabels({ edges, nodes: [], zoom: 0.3 });
    for (const placement of placements.values()) {
      expect(placement.kind).toBe("own");
    }
  });

  it("returns a placement for every edge it was handed", () => {
    const edges = Array.from({ length: 50 }, (_, index) =>
      edge({
        id: `e${index}`,
        source: { x: index * 40, y: index * 17 },
        target: { x: index * 40 + 500, y: index * 17 + 60 },
      }),
    );
    const nodes: NodeRect[] = edges.map((_, index) => ({ x: index * 40, y: index * 17 }));

    const placements = solveEdgeLabels({ edges, nodes, zoom: 0.6 });
    expect(placements.size).toBe(edges.length);
    for (const placement of placements.values()) {
      const moved = own(placement);
      expect(Number.isFinite(moved.dx)).toBe(true);
      expect(Number.isFinite(moved.dy)).toBe(true);
    }
  });
});

describe("labelWidth", () => {
  it("grows with the word and with each mark beside it", () => {
    const plain = labelWidth("Cut", false, false);
    expect(labelWidth("Long blend", false, false)).toBeGreaterThan(plain);
    expect(labelWidth("Cut", true, false)).toBeGreaterThan(plain);
    expect(labelWidth("Cut", false, true)).toBeGreaterThan(plain);
  });
});

describe("placeEdgeAction", () => {
  const ZOOM = 1;

  /** The buttons' box on a side of a label, in flow units. */
  function actionBox(
    g: EdgeGeometry,
    placement: { dx: number; dy: number },
    { side, isStacked }: EdgeActionPlacement,
  ) {
    const scale = counterScale(ZOOM);
    const label = box(g, placement, ZOOM);
    const width = (isStacked ? EDGE_ACTION_SIZE : EDGE_ACTION_LENGTH) * scale;
    const height = (isStacked ? EDGE_ACTION_LENGTH : EDGE_ACTION_SIZE) * scale;
    const gap = EDGE_ACTION_GAP * scale;
    const cx = (label.x0 + label.x1) / 2;
    const cy = (label.y0 + label.y1) / 2;
    const x0 = side.includes("right")
      ? label.x1 + gap
      : side.includes("left")
        ? label.x0 - gap - width
        : cx - width / 2;
    const y0 = side.includes("below")
      ? label.y1 + gap
      : side.includes("above")
        ? label.y0 - gap - height
        : cy - height / 2;
    return { x0, y0, x1: x0 + width, y1: y0 + height };
  }

  function solve(edges: EdgeGeometry[], nodes: NodeRect[], transitionId: string) {
    const placements = solveEdgeLabels({ edges, nodes, zoom: ZOOM });
    const actions = placeEdgeAction({ transitionId, edges, nodes, placements, zoom: ZOOM });
    return { placements, actions };
  }

  it("sits in a row to the right of a label with room around it", () => {
    expect(solve([edge({ id: "a" })], [], "a").actions).toEqual({
      side: "right",
      isStacked: false,
    });
  });

  it("moves to another side when a node is in the way, and stays clear of it", () => {
    const only = edge({ id: "a" });
    // On its stroke, where the label solver would have moved it further off.
    const placement = { kind: "own", dx: 0, dy: 0, leader: false } as const;
    const half = labelWidth(only.text, false, false) / 2;
    const node = { x: 300 + half + 10, y: -NODE_HEIGHT / 2 };
    const actions = placeEdgeAction({
      transitionId: "a",
      edges: [only],
      nodes: [node],
      placements: new Map([["a", placement]]),
      zoom: ZOOM,
    });
    expect(actions).toEqual({ side: "left", isStacked: false });
    expect(intersects(actionBox(only, placement, actions!), nodeBox(node))).toBe(false);
  });

  it("stacks the buttons where a row fits on no side and a column does", () => {
    const only = edge({ id: "a" });
    const placement = { kind: "own", dx: 0, dy: 0, leader: false } as const;
    const half = labelWidth(only.text, false, false) / 2;
    // A card on each side of the word with a column's width beside it, and a
    // card above and below: a gap of the shape two cards in a row leave.
    const beside = half + EDGE_ACTION_GAP + EDGE_ACTION_SIZE + 2;
    const nodes = [
      { x: 300 - beside - NODE_WIDTH, y: -NODE_HEIGHT / 2 },
      { x: 300 + beside, y: -NODE_HEIGHT / 2 },
      { x: 300 - NODE_WIDTH / 2, y: -NODE_HEIGHT / 2 - NODE_HEIGHT + 20 },
      { x: 300 - NODE_WIDTH / 2, y: NODE_HEIGHT / 2 - 20 },
    ];
    const actions = placeEdgeAction({
      transitionId: "a",
      edges: [only],
      nodes,
      placements: new Map([["a", placement]]),
      zoom: ZOOM,
    });
    expect(actions).toEqual({ side: "right", isStacked: true });
    for (const node of nodes) {
      expect(intersects(actionBox(only, placement, actions!), nodeBox(node))).toBe(false);
    }
  });

  it("never covers another edge's label, wherever the labels crowd", () => {
    const { edges, nodes } = demoScene();
    for (const selected of edges) {
      const { placements, actions } = solve(edges, nodes, selected.id);
      if (actions === null) continue;
      const button = actionBox(selected, own(placements.get(selected.id)!), actions);
      for (const other of edges) {
        if (other.id === selected.id) continue;
        expect(
          intersects(button, box(other, own(placements.get(other.id)!), ZOOM)),
          `${selected.id} over ${other.id}`,
        ).toBe(false);
      }
      for (const node of nodes) expect(intersects(button, nodeBox(node))).toBe(false);
    }
  });

  it("finds room for most of the demo graph's edges", () => {
    // A placement that gave up too easily would pass the test above by never
    // drawing a button at all.
    const { edges, nodes } = demoScene();
    const found = edges.filter((entry) => solve(edges, nodes, entry.id).actions !== null);
    expect(found.length).toBeGreaterThanOrEqual(edges.length - 1);
  });

  it("does not move the labels to make room", () => {
    const { edges, nodes } = demoScene();
    const before = solveEdgeLabels({ edges, nodes, zoom: ZOOM });
    const { placements } = solve(edges, nodes, edges[0]!.id);
    expect(placements).toEqual(before);
  });

  it("has nowhere to go for an edge that is not on the canvas", () => {
    expect(solve([edge({ id: "a" })], [], "missing").actions).toBeNull();
  });

  it("gives up rather than covering something when every side is taken", () => {
    const only = edge({ id: "a" });
    const placements = new Map([["a", { kind: "own", dx: 0, dy: 0, leader: false } as const]]);
    const nodes = [
      { x: 300 - NODE_WIDTH, y: 12 },
      { x: 300, y: 12 },
      { x: 300 - NODE_WIDTH, y: -12 - NODE_HEIGHT },
      { x: 300, y: -12 - NODE_HEIGHT },
      { x: 300 + 40, y: -NODE_HEIGHT / 2 },
      { x: 300 - 40 - NODE_WIDTH, y: -NODE_HEIGHT / 2 },
    ];
    expect(
      placeEdgeAction({ transitionId: "a", edges: [only], nodes, placements, zoom: ZOOM }),
    ).toBeNull();
  });
});
