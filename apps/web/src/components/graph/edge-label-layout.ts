import { createContext, useContext, type Context } from "react";
import { getBezierPath, Position } from "@xyflow/react";

import { NODE_HEIGHT, NODE_WIDTH } from "./track-node.js";

/**
 * Where every edge label sits, solved once for the whole canvas.
 *
 * The natural bezier midpoint is frequently *inside* a node, and at a fitted
 * zoom the counter-scaled labels of neighbouring edges pile into each other.
 * The fix is to move the word off the node, not to stack it over one: raising
 * `z-index` (or portalling into `.react-flow__viewport-portal`, which paints
 * after the node renderer) would only swap edge-label occlusion for node-title
 * occlusion, and the node title is the other thing the DJ reads at a glance.
 *
 * This module is the contract of record for the seam between `graph-canvas`
 * (which derives the geometry and runs the solve) and `transition-edge` (which
 * applies the offset it is handed). Neither file redeclares any of it — that
 * is also what breaks the import cycle the two used to work around by
 * hand-copying the zoom floor.
 */

/**
 * Zoom at which nodes simplify AND labels stop shrinking.
 *
 * One definition, not two. `graph-canvas` imports it as `SIMPLIFY_BELOW_ZOOM`
 * and `transition-edge` reads it through `counterScale`, so a node dropping to
 * its simplified chip and a label reaching its floor happen at the same moment.
 */
export const LABEL_ZOOM_FLOOR = 0.45;

/**
 * How much a label is enlarged to undo the viewport scale.
 *
 * `EdgeLabelRenderer` portals *inside* React Flow's transformed viewport, so an
 * 11px label renders at 11 × zoom. Only ever scaled up: past 1.0 the label is
 * already legible and enlarging it would swamp the canvas.
 */
export function counterScale(zoom: number): number {
  return Math.min(1 / zoom, 1 / LABEL_ZOOM_FLOOR);
}

/** The curvature of a lone route, and how much each parallel one adds. */
const BASE_CURVATURE = 0.25;
const CURVATURE_PER_LANE = 0.45;

/**
 * The curvature for a route at this lateral offset.
 *
 * Parallel routes bow apart rather than being drawn as translated copies, so
 * both still meet their handles exactly. The solver and the edge must agree on
 * this number exactly or every label sits off its stroke, which is why it is
 * here and not in either of them.
 */
export function edgeCurvature(parallelOffset: number): number {
  return BASE_CURVATURE + parallelOffset * CURVATURE_PER_LANE;
}

/* ------------------------------------------------------------------ route -- */

/*
 * `M${sx},${sy} C${scx},${scy} ${tcx},${tcy} ${tx},${ty}` — the exact shape
 * `getBezierPath` returns.
 *
 * Reading the control points back out of React Flow's own output is deliberate.
 * The alternative is transcribing `@xyflow/system`'s private
 * `getControlWithCurvature`, which has already been got wrong once: its
 * `Position.Left` branch is `x1 - offset(x1 - x2, c)`, so for a left-to-right
 * edge the offset is `0.5 * (targetX - sourceX)` and not the `c * 25 * √d`
 * branch a reimplementation reached for. Parsing cannot drift; a copy can.
 */
const CUBIC_PATH = /^M(\S+),(\S+) C(\S+),(\S+) (\S+),(\S+) (\S+),(\S+)$/;

/**
 * How far a return transition's control points are lifted off its row, in
 * flow units: this much, plus `RETURN_LIFT_PER_ROOT` for each unit of the
 * square root of the distance it runs back.
 *
 * Sized so the arc has cleared the corner of the card it leaves by the time
 * it turns back over it. React Flow's own sideways reach grows with the same
 * square root, which is why the lift does too: a fixed lift cuts further
 * into the card the longer the transition is.
 */
const RETURN_LIFT = 90;
const RETURN_LIFT_PER_ROOT = 3;

/**
 * How much of a return arc a transition gets, from 0 (React Flow's own
 * bezier) to 1.
 *
 * A source handle is on a card's right edge and a target handle on its left,
 * so a transition into a track to the *left* has to double back. When the two
 * cards are on one row its control points sit at the handles' own height, and
 * the curve flattens into a line running straight back behind both cards: out
 * of sight, and on top of the forward transition between the same two tracks.
 * That is the case this answers, and the only one. A transition into a
 * different row already bends through the gap between the rows.
 *
 * It fades in over a card's width of doubling back, and out over a card's
 * height of separation, so a card dragged across either line bends its
 * transition gradually instead of snapping it to a new shape.
 */
function returnWeight(sx: number, sy: number, tx: number, ty: number): number {
  const back = sx - tx;
  const apart = Math.abs(ty - sy);
  if (back <= 0 || apart >= NODE_HEIGHT) return 0;
  return Math.min(1, back / NODE_WIDTH) * (1 - apart / NODE_HEIGHT);
}

export interface TransitionRoute {
  /** The source handle, on the right edge of its card. */
  readonly sourceX: number;
  readonly sourceY: number;
  /** The target handle, on the left edge of its card. */
  readonly targetX: number;
  readonly targetY: number;
  /** `edgeCurvature(parallelOffset)`. */
  readonly curvature: number;
}

/**
 * The stroke of a transition: its path, and the point its label hangs from.
 *
 * The one place the shape is decided. `TransitionEdge` draws it and the label
 * solver samples it, and a label is only on its stroke while the two agree.
 *
 * It is React Flow's bezier, except that a transition running back along its
 * own row is lifted into an arc over the cards (see `returnWeight`). Routes
 * that share a pair are separated by the arc they take: the first over the
 * row, the second under it, then further out on each side.
 */
export function transitionPath(
  route: TransitionRoute,
): [path: string, labelX: number, labelY: number] {
  const { sourceX, sourceY, targetX, targetY, curvature } = route;
  const weight = returnWeight(sourceX, sourceY, targetX, targetY);

  const [path, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition: Position.Right,
    targetX,
    targetY,
    targetPosition: Position.Left,
    // On a return arc the lift is what separates parallel routes, so the
    // sideways bow that separates them elsewhere fades out as it fades in.
    curvature: curvature + (BASE_CURVATURE - curvature) * weight,
  });
  if (weight === 0) return [path, labelX, labelY];

  const numbers = CUBIC_PATH.exec(path)?.slice(1).map(Number);
  if (numbers === undefined || numbers.some((value) => !Number.isFinite(value))) {
    // An unread path keeps React Flow's shape: flat, but still attached.
    return [path, labelX, labelY];
  }
  const [sx, sy, scx, scy, tcx, tcy, tx, ty] = numbers as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  // Lanes run 0, +1, -1, +2, -2 …: 0 and the negative ones go over the row,
  // the positive ones under it, each a step further out than the last.
  const lane = Math.round((curvature - BASE_CURVATURE) / CURVATURE_PER_LANE);
  const step = lane > 0 ? lane - 1 : -lane;
  const direction = lane > 0 ? 1 : -1;
  const lift =
    direction *
    weight *
    (RETURN_LIFT + RETURN_LIFT_PER_ROOT * Math.sqrt(sourceX - targetX)) *
    (1 + step / 2);

  return [
    `M${sx},${sy} C${scx},${scy + lift} ${tcx},${tcy + lift} ${tx},${ty}`,
    labelX,
    // Both control points moved by `lift`, and at t = 0.5 they carry three
    // quarters of the curve between them.
    labelY + lift * 0.75,
  ];
}

/** Nominal label box in CSS px at scale 1. */
export const LABEL_HEIGHT = 18;

/*
 * No DOM measurement anywhere in this module: the solver stays pure, runs in a
 * memo, and is testable without a layout engine. The width is therefore
 * nominal — `text-label` is 11px at medium weight, whose mean advance is close
 * to 0.55em, plus the chip's `px-1` padding and hairline, plus the optional
 * marks and their `gap-1`.
 */
const LABEL_CHAR_WIDTH = 6.1;
const LABEL_CHROME_WIDTH = 10;
const AI_MARK_WIDTH = 13;
const WARNING_MARK_WIDTH = 15;

export function labelWidth(text: string, hasAiMark: boolean, hasWarning: boolean): number {
  return (
    LABEL_CHROME_WIDTH +
    text.length * LABEL_CHAR_WIDTH +
    (hasAiMark ? AI_MARK_WIDTH : 0) +
    (hasWarning ? WARNING_MARK_WIDTH : 0)
  );
}

export interface FlowPoint {
  readonly x: number;
  readonly y: number;
}

export interface EdgeGeometry {
  /** The transition id. Edge id by construction. */
  readonly id: string;
  /** Source handle: `{ x: node.x + NODE_WIDTH, y: node.y + NODE_HEIGHT / 2 }`. */
  readonly source: FlowPoint;
  /** Target handle: `{ x: node.x, y: node.y + NODE_HEIGHT / 2 }`. */
  readonly target: FlowPoint;
  /** `edgeCurvature(parallelOffset)`. */
  readonly curvature: number;
  /** Every word the label draws: `edgeLabelText(edgeLabelParts(…))`. */
  readonly text: string;
  readonly technique: string;
  readonly inActiveSet: boolean;
  readonly isAiSuggested: boolean;
  readonly hasWarning: boolean;
}

/**
 * A node's top-left in flow coordinates.
 *
 * The size is implied rather than carried: The Fixed-Node Rule pins every node
 * at `NODE_WIDTH × NODE_HEIGHT` on all three of its render branches, and the
 * constants are imported rather than copied so a change to one cannot leave the
 * solver steering around a rectangle that is no longer there.
 */
export interface NodeRect {
  readonly x: number;
  readonly y: number;
}

export interface ClusterMember {
  readonly transitionId: string;
  readonly technique: string;
  readonly inActiveSet: boolean;
  readonly isAiSuggested: boolean;
  readonly hasWarning: boolean;
}

export type EdgeLabelPlacement =
  | { readonly kind: "own"; readonly dx: number; readonly dy: number; readonly leader: boolean }
  | {
      readonly kind: "cluster-host";
      readonly dx: number;
      readonly dy: number;
      readonly members: readonly ClusterMember[];
    }
  | { readonly kind: "clustered" };

export const NATURAL_PLACEMENT: EdgeLabelPlacement = {
  kind: "own",
  dx: 0,
  dy: 0,
  leader: false,
};

/* --------------------------------------------------------------- geometry -- */

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface Cubic {
  readonly p0: FlowPoint;
  readonly p1: FlowPoint;
  readonly p2: FlowPoint;
  readonly p3: FlowPoint;
  /** React Flow's own label anchor — the curve at t = 0.5. */
  readonly mid: FlowPoint;
}

function bezierOf(g: EdgeGeometry): Cubic {
  const [d, labelX, labelY] = transitionPath({
    sourceX: g.source.x,
    sourceY: g.source.y,
    targetX: g.target.x,
    targetY: g.target.y,
    curvature: g.curvature,
  });

  const mid = { x: labelX, y: labelY };
  const match = CUBIC_PATH.exec(d);
  const numbers = match?.slice(1).map(Number);

  if (numbers === undefined || numbers.some((value) => !Number.isFinite(value))) {
    /*
     * Degrade to the chord. This is exact at t = 0.5 for the geometry the
     * canvas produces — both control points sit on their handle's midline, so
     * the t = 0.5 point is the average of the endpoints either way — and it
     * only loses accuracy at the outlying candidate anchors. A label a few
     * units off beats a thrown solver and a blank canvas.
     */
    return { p0: g.source, p1: g.source, p2: g.target, p3: g.target, mid };
  }

  const [scx, scy, tcx, tcy] = [numbers[2], numbers[3], numbers[4], numbers[5]] as [
    number,
    number,
    number,
    number,
  ];
  return {
    p0: g.source,
    p1: { x: scx, y: scy },
    p2: { x: tcx, y: tcy },
    p3: g.target,
    mid,
  };
}

function pointAt(c: Cubic, t: number): FlowPoint {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const d = 3 * u * t * t;
  const e = t * t * t;
  return {
    x: a * c.p0.x + b * c.p1.x + d * c.p2.x + e * c.p3.x,
    y: a * c.p0.y + b * c.p1.y + d * c.p2.y + e * c.p3.y,
  };
}

/** Unit normal to the curve at t, or the vertical when the tangent degenerates. */
function normalAt(c: Cubic, t: number): FlowPoint {
  const u = 1 - t;
  const a = 3 * u * u;
  const b = 6 * u * t;
  const d = 3 * t * t;
  const tx = a * (c.p1.x - c.p0.x) + b * (c.p2.x - c.p1.x) + d * (c.p3.x - c.p2.x);
  const ty = a * (c.p1.y - c.p0.y) + b * (c.p2.y - c.p1.y) + d * (c.p3.y - c.p2.y);
  const length = Math.hypot(tx, ty);
  if (length === 0) return { x: 0, y: 1 };
  return { x: -ty / length, y: tx / length };
}

function boxAt(centre: FlowPoint, w: number, h: number): Rect {
  return { x: centre.x - w / 2, y: centre.y - h / 2, w, h };
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/* ------------------------------------------------------------ spatial grid -- */

/**
 * A uniform grid, not a tree.
 *
 * Nodes are laid out on a canvas with a 22-unit background grid and a fixed
 * 240 × 104 footprint, so occupancy is close to uniform; a 256-unit cell holds
 * a handful of rectangles and the build is a single linear pass per solve.
 */
const CELL = 256;

type Grid = Map<string, Rect[]>;

function forEachCell(r: Rect, visit: (key: string) => void): void {
  const x0 = Math.floor(r.x / CELL);
  const x1 = Math.floor((r.x + r.w) / CELL);
  const y0 = Math.floor(r.y / CELL);
  const y1 = Math.floor((r.y + r.h) / CELL);
  for (let cx = x0; cx <= x1; cx += 1) {
    for (let cy = y0; cy <= y1; cy += 1) {
      visit(`${cx}:${cy}`);
    }
  }
}

function insert(grid: Grid, r: Rect): void {
  forEachCell(r, (key) => {
    const bucket = grid.get(key);
    if (bucket === undefined) grid.set(key, [r]);
    else bucket.push(r);
  });
}

function collides(grid: Grid, box: Rect): boolean {
  let hit = false;
  forEachCell(box, (key) => {
    if (hit) return;
    const bucket = grid.get(key);
    if (bucket === undefined) return;
    for (const rect of bucket) {
      if (overlaps(box, rect)) {
        hit = true;
        return;
      }
    }
  });
  return hit;
}

/* ----------------------------------------------------------------- solver -- */

/**
 * Anchors walked along the curve, midpoint first then outward in pairs.
 *
 * Stopping short of the endpoints is deliberate: a label at t = 0.1 sits on
 * top of its own handle, where it reads as belonging to the node rather than
 * to the edge.
 */
const CANDIDATE_T = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74] as const;

/** Breathing room around a node, plus a few units of anchor error. */
const NODE_CLEARANCE = 8;

/** How far a label is pushed off the curve when no anchor along it is clear. */
const ESCAPE_PUSH = 52;

/**
 * How far out the escape search goes before giving up.
 *
 * One push is not enough on a crowded canvas: the perpendicular from a midpoint
 * buried in a cluster lands inside the next node along.
 */
const MAX_ESCAPE_RINGS = 5;

/**
 * Directions the escape searches, as 30° steps ordered outward from the
 * preferred one.
 *
 * Searching the perpendicular alone is what left three labels sitting on
 * nodes. A short edge between two horizontally adjacent tracks — Night Drive
 * into Glue, whose handles are ten flow units apart — has a near-vertical
 * tangent, so its normal points straight at one of the two nodes flanking it,
 * and *every* distance along that one axis is still inside a node. The clear
 * space is above or below the pair, which no amount of pushing sideways ever
 * reaches. The preferred direction is still tried first at every radius, so
 * where the perpendicular does work the result is unchanged.
 */
const ESCAPE_ANGLES = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6].map(
  (step) => (step * Math.PI) / 6,
);

/**
 * How many escape anchors are collected before the search stops.
 *
 * More than one, because an escaped label still has to clear its *siblings*:
 * the first clear ring position for one edge can be the natural midpoint of the
 * next edge along, and with a single anchor the stagger ladder has nowhere else
 * to go and falls back onto the overlap. They are collected in preference order
 * — nearest ring first, preferred angle first — so the extra candidates cost
 * nothing when the first one works.
 */
const ESCAPE_ANCHOR_CAP = 8;

/** Past this the word no longer reads as attached to its stroke. */
const LEADER_THRESHOLD = 24;

/** Gap between two staggered sibling labels. */
const SIBLING_GAP = 4;

const MAX_STAGGER_STEPS = 3;

export function solveEdgeLabels(input: {
  readonly edges: readonly EdgeGeometry[];
  readonly nodes: readonly NodeRect[];
  readonly zoom: number;
}): ReadonlyMap<string, EdgeLabelPlacement> {
  const { edges, nodes, zoom } = input;
  const placements = new Map<string, EdgeLabelPlacement>();
  if (edges.length === 0) return placements;

  /*
   * The label's footprint is zoom-dependent, which is why the zoom is an input
   * to the solver rather than something the edge applies afterwards: a label
   * counter-scaled to stay 18px on screen occupies `18 / zoom` flow units, and
   * at a fitted 0.27 zoom that is 67 units — two thirds of a node's height.
   */
  const scale = counterScale(zoom);
  const labelH = LABEL_HEIGHT * scale;
  const clearance = NODE_CLEARANCE + labelH / 2;

  const nodeRects: Rect[] = nodes.map((node) => ({
    x: node.x - clearance,
    y: node.y - clearance,
    w: NODE_WIDTH + clearance * 2,
    h: NODE_HEIGHT + clearance * 2,
  }));
  const nodeGrid: Grid = new Map();
  for (const rect of nodeRects) insert(nodeGrid, rect);

  const labelGrid: Grid = new Map();

  /*
   * Ascending id, not the order the graph walk happened to produce. The sweep
   * order decides which sibling keeps the natural anchor and which is stepped
   * off it, and an order that depended on selection or set membership would
   * reshuffle every label under the cursor the moment the DJ clicked one.
   */
  const ordered = [...edges].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  for (const edge of ordered) {
    const curve = bezierOf(edge);
    const w = labelWidth(edge.text, edge.isAiSuggested, edge.hasWarning) * scale;
    const normal = normalAt(curve, 0.5);

    const clearOfNodes = (p: FlowPoint) => !collides(nodeGrid, boxAt(p, w, labelH));
    const clearOfLabels = (p: FlowPoint) => !collides(labelGrid, boxAt(p, w, labelH));

    /**
     * Positions off the curve entirely, searched outward from the midpoint.
     *
     * Rings of increasing radius, each walked in 30° steps from the preferred
     * direction outward, every candidate tested before it is taken. The
     * preferred direction is the perpendicular signed away from the nearest
     * node centre, so where the old single push worked the answer is unchanged;
     * the rest of the ring is what rescues an edge whose normal points straight
     * into one of the two nodes flanking it — a ten-unit hop between two
     * horizontally adjacent tracks has a near-vertical tangent, and *no*
     * distance along that one axis is ever clear.
     */
    const ringAnchors = (accept: (p: FlowPoint) => boolean, cap: number): FlowPoint[] => {
      const found: FlowPoint[] = [];
      const sign = pushSign(curve.mid, nodeRects, normal);
      const base = Math.atan2(normal.y * sign, normal.x * sign);
      for (let ring = 1; ring <= MAX_ESCAPE_RINGS && found.length < cap; ring += 1) {
        const push = labelH / 2 + ESCAPE_PUSH * ring;
        for (const offset of ESCAPE_ANGLES) {
          const angle = base + offset;
          const candidate = {
            x: curve.mid.x + Math.cos(angle) * push,
            y: curve.mid.y + Math.sin(angle) * push,
          };
          if (accept(candidate)) found.push(candidate);
          if (found.length >= cap) break;
        }
      }
      return found;
    };

    /*
     * Tier 1 — node avoidance.
     *
     * Every node-clear anchor is collected, not just the first. Tier 2 below
     * needs somewhere to fall back to when its stagger runs out, and the
     * fallback has to be another *node-clear* position: the failure this
     * replaces kept only the winner, then let the sibling stagger push it
     * straight back onto a node, where the label was painted 100% underneath
     * an opaque track card. The written technique is the one encoding that
     * survives greyscale and distance, so node clearance is the hard
     * constraint here and label-on-label the soft one.
     */
    const anchors: FlowPoint[] = [];
    for (const t of CANDIDATE_T) {
      const candidate = pointAt(curve, t);
      if (clearOfNodes(candidate)) anchors.push(candidate);
    }
    if (anchors.length === 0) anchors.push(...ringAnchors(clearOfNodes, ESCAPE_ANCHOR_CAP));

    /*
     * Tier 2 — sibling stagger, inside the node constraint.
     *
     * Each anchor is walked with its own stagger ladder, and only a position
     * clearing BOTH grids is accepted.
     */
    const step = labelH + SIBLING_GAP;
    const stagger = (anchor: FlowPoint, attempt: number): FlowPoint => {
      if (attempt === 0) return anchor;
      const magnitude = Math.ceil(attempt / 2) * step;
      const sign = attempt % 2 === 1 ? 1 : -1;
      return {
        x: anchor.x + normal.x * magnitude * sign,
        y: anchor.y + normal.y * magnitude * sign,
      };
    };

    const placed =
      anchors
        .flatMap((anchor) =>
          Array.from({ length: MAX_STAGGER_STEPS + 1 }, (_, attempt) => stagger(anchor, attempt)),
        )
        .find((candidate) => clearOfNodes(candidate) && clearOfLabels(candidate)) ??
      /*
       * Nothing on or beside the curve is clear of both, so step off it for the
       * siblings as well — the same reason and the same search as for nodes.
       * Two labels an edge apart in the sweep order can otherwise land on top
       * of each other with the ladder exhausted, which is how a technique word
       * ended up two thirds covered by the technique word of the next route
       * along. Falling all the way through means a canvas dense enough that
       * every ring position is occupied too; the natural midpoint is then the
       * least surprising answer, because it is at least attached to its stroke.
       */
      ringAnchors((p) => clearOfNodes(p) && clearOfLabels(p), 1)[0] ??
      anchors[0] ??
      curve.mid;

    insert(labelGrid, boxAt(placed, w, labelH));

    const dx = placed.x - curve.mid.x;
    const dy = placed.y - curve.mid.y;
    placements.set(edge.id, {
      kind: "own",
      dx,
      dy,
      leader: Math.hypot(dx, dy) > LEADER_THRESHOLD,
    });
  }

  /*
   * Tier 3 — clustering several labels under one host — is descoped. Its two
   * members stay in `EdgeLabelPlacement` so adding it later is not a breaking
   * change; `solveEdgeLabels` simply never returns them yet.
   */
  return placements;
}

/** Which way along the normal points away from the nearest node centre. */
function pushSign(from: FlowPoint, rects: readonly Rect[], normal: FlowPoint): 1 | -1 {
  let nearest: FlowPoint | null = null;
  let best = Infinity;
  for (const rect of rects) {
    const centre = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
    const distance = Math.hypot(centre.x - from.x, centre.y - from.y);
    if (distance < best) {
      best = distance;
      nearest = centre;
    }
  }
  if (nearest === null) return 1;
  const away = (from.x - nearest.x) * normal.x + (from.y - nearest.y) * normal.y;
  return away >= 0 ? 1 : -1;
}

/**
 * The point this edge's label hangs from before the solver moves it.
 *
 * For every route but a return arc this is React Flow's own bezier midpoint,
 * because `transitionPath` hands that straight through rather than
 * reimplementing `@xyflow/system`'s formula — a private internal, and the one
 * transcription that was proposed inverted the target control-point argument.
 */
export function bezierMidpoint(g: EdgeGeometry): FlowPoint {
  const [, x, y] = transitionPath({
    sourceX: g.source.x,
    sourceY: g.source.y,
    targetX: g.target.x,
    targetY: g.target.y,
    curvature: g.curvature,
  });
  return { x, y };
}

/* ----------------------------------------------------- the selected edge -- */

/** One button's side in CSS px at scale 1: the 24px target floor. */
export const EDGE_ACTION_SIZE = 24;

/** Gap between the label and the buttons, and between two of them, in CSS px at scale 1. */
export const EDGE_ACTION_GAP = 4;

/** Hear this mix, and Edit in timeline. */
const EDGE_ACTION_COUNT = 2;

/** The buttons end to end, in CSS px at scale 1. */
export const EDGE_ACTION_LENGTH =
  EDGE_ACTION_COUNT * EDGE_ACTION_SIZE + (EDGE_ACTION_COUNT - 1) * EDGE_ACTION_GAP;

/**
 * Where the selected edge's buttons sit against its label, best first.
 *
 * Beside the word before above or below it, because that is where a chip's
 * action is looked for; the corners are the last resort.
 */
const EDGE_ACTION_SIDES = [
  "right",
  "left",
  "below",
  "above",
  "below-right",
  "below-left",
  "above-right",
  "above-left",
] as const;

export type EdgeActionSide = (typeof EDGE_ACTION_SIDES)[number];

export interface EdgeActionPlacement {
  readonly side: EdgeActionSide;
  /** One above the other, where there was no room for them side by side. */
  readonly isStacked: boolean;
}

/**
 * Which side of the selected edge's label has room for its buttons, or null
 * when none has.
 *
 * Solved after the labels and never fed back into them. Making room by moving
 * labels would reshuffle the canvas under the cursor on every selection, which
 * is the thing `solveEdgeLabels` sorts by id to avoid; so the buttons take
 * what room is left instead: a row on any side before a column on any, since
 * a row is what a label beside it reads on into.
 *
 * Nodes are avoided as well as labels, and as strictly: a node paints over
 * the label layer, so a button behind one could be neither seen nor pressed.
 * On a canvas packed tightly enough that neither fits anywhere no button is
 * drawn. The keys and the inspector still hear and open the same transition.
 */
export function placeEdgeAction(input: {
  readonly transitionId: string;
  readonly edges: readonly EdgeGeometry[];
  readonly nodes: readonly NodeRect[];
  readonly placements: ReadonlyMap<string, EdgeLabelPlacement>;
  readonly zoom: number;
}): EdgeActionPlacement | null {
  const scale = counterScale(input.zoom);

  const labelRect = (edge: EdgeGeometry): Rect | null => {
    const placement = input.placements.get(edge.id);
    if (placement === undefined || placement.kind === "clustered") return null;
    const mid = bezierMidpoint(edge);
    return boxAt(
      { x: mid.x + placement.dx, y: mid.y + placement.dy },
      labelWidth(edge.text, edge.isAiSuggested, edge.hasWarning) * scale,
      LABEL_HEIGHT * scale,
    );
  };

  const selected = input.edges.find((edge) => edge.id === input.transitionId);
  const label = selected === undefined ? null : labelRect(selected);
  if (label === null) return null;

  const centre = { x: label.x + label.w / 2, y: label.y + label.h / 2 };
  const obstacles: Rect[] = input.nodes.map((node) => ({
    x: node.x,
    y: node.y,
    w: NODE_WIDTH,
    h: NODE_HEIGHT,
  }));
  for (const edge of input.edges) {
    if (edge.id === input.transitionId) continue;
    const rect = labelRect(edge);
    if (rect !== null) obstacles.push(rect);
  }

  for (const isStacked of [false, true]) {
    const w = (isStacked ? EDGE_ACTION_SIZE : EDGE_ACTION_LENGTH) * scale;
    const h = (isStacked ? EDGE_ACTION_LENGTH : EDGE_ACTION_SIZE) * scale;
    const reachX = label.w / 2 + EDGE_ACTION_GAP * scale + w / 2;
    const reachY = label.h / 2 + EDGE_ACTION_GAP * scale + h / 2;
    for (const side of EDGE_ACTION_SIDES) {
      const x = side.includes("right") ? reachX : side.includes("left") ? -reachX : 0;
      const y = side.includes("below") ? reachY : side.includes("above") ? -reachY : 0;
      const box = boxAt({ x: centre.x + x, y: centre.y + y }, w, h);
      if (!obstacles.some((rect) => overlaps(box, rect))) return { side, isStacked };
    }
  }
  return null;
}

/* ---------------------------------------------------------------- context -- */

const EMPTY_PLACEMENTS: ReadonlyMap<string, EdgeLabelPlacement> = new Map();

/**
 * The solved map reaches every `TransitionEdge` from here.
 *
 * React Flow renders edges deep inside its own tree — `EdgeRenderer` inside
 * `GraphView` inside `.react-flow` — so a provider wrapped around `<ReactFlow>`
 * is an ancestor of every edge, and context is the only seam that does not mean
 * threading a map through props React Flow owns.
 */
export const EdgeLabelLayoutContext: Context<ReadonlyMap<string, EdgeLabelPlacement>> =
  createContext(EMPTY_PLACEMENTS);

/**
 * The placement for one transition.
 *
 * Falls back to the natural midpoint when the id is null or absent from the
 * map, so the first paint before the first solve is a canvas with labels on
 * their strokes rather than a blank one.
 */
export function useEdgeLabelPlacement(transitionId: string | null): EdgeLabelPlacement {
  const placements = useContext(EdgeLabelLayoutContext);
  if (transitionId === null) return NATURAL_PLACEMENT;
  return placements.get(transitionId) ?? NATURAL_PLACEMENT;
}

/**
 * The side the selected edge's buttons take, reaching it the same way.
 *
 * A context of its own rather than a field on the placements: one edge reads
 * it, and every edge reads those.
 */
export const EdgeActionContext: Context<EdgeActionPlacement | null> =
  createContext<EdgeActionPlacement | null>(null);
