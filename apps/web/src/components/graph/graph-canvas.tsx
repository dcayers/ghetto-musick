import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  useReactFlow,
  useStore,
  type Edge as RFEdge,
  type Node as RFNode,
  type NodeChange,
  type Connection,
  type OnSelectionChangeFunc,
} from "@xyflow/react";
import { Button } from "react-aria-components";
import { Crosshair, Keyboard, Map as MapIcon, Music4, RotateCcw } from "lucide-react";
import { buildTrackGraph } from "@flowgraph/domain";

import { NODE_HEIGHT, NODE_WIDTH, TrackNode, type TrackNodeData } from "./track-node.js";
import { TransitionEdge, type TransitionEdgeData } from "./transition-edge.js";
import {
  EdgeActionContext,
  EdgeLabelLayoutContext,
  // The zoom at which nodes simplify and edge labels stop shrinking is one
  // number, declared once. It used to live here and be hand-copied into
  // transition-edge.tsx because importing it back would have been circular;
  // the shared layout module is what breaks that cycle.
  LABEL_ZOOM_FLOOR as SIMPLIFY_BELOW_ZOOM,
  edgeCurvature,
  placeEdgeAction,
  solveEdgeLabels,
  type EdgeActionPlacement,
  type EdgeGeometry,
  type EdgeLabelPlacement,
  type NodeRect,
} from "./edge-label-layout.js";
import { EdgeMarkerDefs } from "./edge-markers.js";
import {
  edgeLabelParts,
  edgeLabelText,
  edgeName,
  legsOf,
  setPathLegs,
  type SetLeg,
} from "./edge-plan.js";
import { TECHNIQUE_MIME, endTechniqueDrag, hoverTechniqueDrag } from "./technique-drag.js";
import { TechniqueLegend } from "./technique-legend.js";
import {
  editInTimeline,
  pendingTransitionFocus,
  registerTransitionFocus,
} from "./timeline-link.js";
import { ShortcutReference, useShortcutReferenceKey } from "../shortcut-reference.js";
import { useCanvasCommands } from "./canvas-commands.js";
import {
  CanvasToolbar,
  CanvasZoomControls,
  FLOATING_CHROME,
  isTypingTarget,
  type CanvasTool,
} from "../canvas-tools.js";
import { EDIT_IN_TIMELINE_KEY } from "../../lib/shortcuts.js";
import { suggestTechnique } from "../../lib/suggest-technique.js";
import { registerCanvasViewport } from "../../lib/canvas-viewport.js";
import {
  effectsByTrack,
  effectsCount,
  isSameSongEffect,
  type SongEffect,
} from "../../lib/song-effects.js";
import {
  chromePadding,
  isVisible,
  type Rect,
  type VisibleArea,
} from "../../lib/placement-layout.js";
import { TRACK_LIST_MIME, readTrackList } from "../../lib/library-selection.js";
import { placeTrack, placeTracks } from "../../state/place-tracks.js";
import { EmptyState, cx } from "../primitives.js";
import { IconButton } from "../ui.js";
import { TECHNIQUES, setTrackIds, techniqueSpec } from "../../lib/workspace-data.js";
import type {
  WorkspaceGraphNode,
  WorkspaceSet,
  WorkspaceTrack,
  WorkspaceTransition,
} from "../../lib/workspace-data.js";
import { useSetEffects } from "../../state/set-effects.js";
import { isTempId, rowIdOf, useWorkspace } from "../../state/workspace.js";
import { useSeratoImport } from "../../state/use-serato-import.js";

/**
 * The graph canvas.
 *
 * graphology owns the model and React Flow renders a projection of it (ADR-0003).
 * That is not ceremony: the prototype this replaces held edge data in a
 * `transitions` array *and* inside `edges[].data`, hand-synced on every
 * mutation, and the two drifted. Here the only way to produce an edge is to walk
 * the built graph, and only from the transitions between two tracks that are on
 * the canvas, so none can render as a dangling line.
 *
 * Every piece of selection state lives in the store (§13). This file reads it to
 * set React Flow's `selected` flags and writes it back on click, so selecting a
 * track in the library lights it up here without either surface knowing the
 * other exists.
 */

/* --------------------------------------------------------------- constants -- */

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 2;

/**
 * Marks everything that floats over the canvas — the minimap, the tool rail,
 * the zoom cluster, the framing buttons, the legend — so a placed track can be
 * kept out from under it. Measured, not assumed: see `registerCanvasViewport`
 * below.
 */
const CANVAS_CHROME = "canvas-chrome";

/** Screen pixels kept between a placed node and the canvas's edge or chrome. */
const CHROME_GAP = 12;

/**
 * Opening viewport.
 *
 * Pixel padding is stable across panel widths, and the fit is allowed to zoom
 * below the node-detail threshold so every node dimension is actually inside
 * the current canvas. A minimum fit zoom made the old "Fit" action knowingly
 * clip the leftmost node on narrower desktop workspaces.
 */
const FIT_VIEW_OPTIONS = {
  minZoom: MIN_ZOOM,
  maxZoom: 1,
  padding: { x: "56px", y: "48px" },
} as const;

/**
 * Framing for a transition: both of its tracks, and some of what is around
 * them. The Focus selection action's own framing, with less padding because
 * two cards and the gap between them already bring their surroundings.
 */
const TRANSITION_FRAMING = { padding: 0.5, maxZoom: 1.2, minZoom: MIN_ZOOM } as const;

/** How many frames to wait for a label the camera is still bringing into view. */
const LABEL_FOCUS_FRAMES = 30;

/**
 * Middle and right mouse buttons.
 *
 * While the marquee owns the left button, panning still has to be reachable —
 * a box-select tool that strands you in a corner of the graph is worse than no
 * box-select tool.
 */
const PAN_BUTTONS = [1, 2];

const NODE_TYPES = { track: TrackNode };
const EDGE_TYPES = { transition: TransitionEdge };

/**
 * The key both parallel-route maps are built and read with.
 *
 * A function rather than a template literal at each site. The two sites had
 * drifted: one separated the ids with a raw U+0000 byte and the other with a
 * space, so every `pairTotals.get(pair)` missed, `parallelOffset` was pinned at
 * zero, and two routes between the same pair were drawn exactly on top of each
 * other — invisible, unclickable, and indistinguishable from the second
 * transition having silently failed to save, which is the failure the offset
 * exists to prevent. The NUL also made the file `data` to `file(1)` and binary
 * to `grep`, so every text-based audit of this codebase silently skipped it.
 *
 * The separator is still a control character, because a track id is opaque and
 * a printable separator could in principle appear inside one.
 */
function pairKey(source: string, target: string): string {
  return `${source}\u0000${target}`;
}

type CanvasNode = RFNode<TrackNodeData>;
type CanvasEdge = RFEdge<TransitionEdgeData>;

/* -------------------------------------------------------------- projection -- */

interface ProjectionInput {
  readonly tracks: readonly WorkspaceTrack[];
  readonly graphNodes: readonly WorkspaceGraphNode[];
  readonly transitions: readonly WorkspaceTransition[];
  readonly activeSet: WorkspaceSet;
  /** Which transitions the open set plays, and where in its order. */
  readonly setPath: ReadonlyMap<string, readonly SetLeg[]>;
  readonly selectedTrackId: string | null;
  readonly selectedTransitionId: string | null;
  readonly multiSelectedTrackIds: readonly string[];
  readonly simplified: boolean;
  /** The effects laid over each track in the open set, by track id. */
  readonly effects: ReadonlyMap<string, readonly SongEffect[]>;
}

/** One array for every node without effects, so that they stay equal to themselves. */
const NO_EFFECTS: readonly SongEffect[] = [];

/**
 * Builds the authoritative graph, then projects it into React Flow's arrays.
 *
 * The direction matters. Nodes are projected from the store's placements (they
 * carry position, which the model does not), but *edges are only ever read back
 * out of the model* — that is what makes the invariants it enforces (directed,
 * no self-loops, one edge per transition id) hold on screen too. Several
 * transitions may share an ordered pair when their techniques differ, which is
 * what the multi graph is for.
 *
 * It also emits the geometry the edge-label solver needs — the handle points,
 * the curvature, and the node rectangles to route labels around. That rides
 * along here rather than being derived somewhere else because the curvature and
 * the parallel offset it is computed from are decided in this walk, and a
 * second derivation that disagreed by a hair would put every label off its
 * stroke.
 */
function project(input: ProjectionInput): {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  geometry: EdgeGeometry[];
  nodeRects: NodeRect[];
} {
  const {
    tracks,
    graphNodes,
    activeSet,
    setPath,
    selectedTrackId,
    selectedTransitionId,
    multiSelectedTrackIds,
    simplified,
    effects,
  } = input;

  const trackById = new Map(tracks.map((track) => [track.id, track]));

  const placed = graphNodes.flatMap((node) => {
    const track = trackById.get(node.trackId);
    // A placement whose track has left the library is dropped rather than
    // rendered as an untitled box.
    return track ? [{ node, track }] : [];
  });
  const nodeByTrack = new Map(placed.map((entry) => [entry.track.id, entry.node]));

  // The store has every mix in the workspace, and a set may hold one between
  // songs that were never placed. Everything here is about those that are
  // drawn, so that a mark on a node never stands for a route nobody can see.
  const transitions = input.transitions.filter(
    (tx) => nodeByTrack.has(tx.sourceTrackId) && nodeByTrack.has(tx.targetTrackId),
  );

  const model = buildTrackGraph(
    placed.map((entry) => entry.track),
    transitions,
  );

  const transitionById = new Map(transitions.map((tx) => [tx.id, tx]));

  // Top-left corners, in flow units. Only placements that actually render are
  // included: a label has no reason to steer around a node that was dropped for
  // having no track.
  const nodeRects: NodeRect[] = placed.map(({ node }) => ({ x: node.x, y: node.y }));
  const setOrder = setTrackIds(activeSet);

  // 1-based, because it is read aloud and printed on the node — a DJ counts
  // from one. `indexOf` over six ids is cheaper than the Map that replaces it.
  const setPositionOf = (trackId: string): number | null => {
    const index = setOrder.indexOf(trackId);
    return index === -1 ? null : index + 1;
  };

  // A track is "AI suggested" when something proposed *getting to* it, not when
  // it happens to sit at the tail of an authored route.
  //
  // Reachability is what decides it, not the presence of one AI edge: an AI
  // branch that rejoins the authored path points at a track the DJ already
  // placed there — Losing It closes the set *and* is the target of the peak
  // branch — and drawing that as provisional says the closer is a guess.
  const manualTargets = new Set(
    transitions.filter((tx) => tx.origin === "manual").map((tx) => tx.targetTrackId),
  );
  const aiTargets = new Set(
    transitions
      .filter(
        (tx) =>
          tx.origin === "ai" &&
          !manualTargets.has(tx.targetTrackId) &&
          !setOrder.includes(tx.targetTrackId),
      )
      .map((tx) => tx.targetTrackId),
  );

  /**
   * The selected set.
   *
   * A marquee replaces the selection rather than adding to it, so when
   * `multiSelectedTrackIds` is populated it *is* the answer. Folding the
   * primary selection in as well would make a marquee silently grow by whatever
   * was selected before it, and each round trip through the store would grow it
   * again.
   */
  const selectedTrackIds =
    multiSelectedTrackIds.length > 0
      ? new Set(multiSelectedTrackIds)
      : new Set(selectedTrackId ? [selectedTrackId] : []);

  const nodes: CanvasNode[] = placed.map(({ node, track }) => {
    const laidOver = effects.get(track.id) ?? NO_EFFECTS;
    const effectCount = effectsCount(laidOver);
    return {
      id: node.id,
      type: "track",
      position: { x: node.x, y: node.y },
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      selected: selectedTrackIds.has(track.id),
      focusable: true,
      // A button has no controls inside it. A node with effects has one, the
      // mark that opens them, so it is a group: it is focused and selected as
      // any other node is, and the mark can be reached and read out.
      ariaRole: laidOver.length > 0 && !simplified ? "group" : "button",
      // Energy joins the name once the DJ has rated the track, in the library
      // row's wording. A node is a button, so the dots drawn inside it are not
      // in the accessibility tree: without this clause a rating could be seen
      // on the canvas and not heard there.
      ariaLabel: `${track.title} by ${track.artist}${track.bpm === null ? "" : `, ${Math.round(track.bpm)} BPM`}${track.keySignature ? `, key ${track.keySignature}` : ""}${track.energy === null ? "" : `, energy ${Math.round(track.energy)} of 5`}${effectCount === null ? "" : `, ${effectCount}`}`,
      data: {
        trackId: track.id,
        simplified,
        inActiveSet: setOrder.includes(track.id),
        setPosition: setPositionOf(track.id),
        isAiSuggested: aiTargets.has(track.id),
        effects: laidOver,
      },
    };
  });

  /*
   * How many routes share each ordered pair, and which one this is.
   *
   * The graph is a multi graph — A→B via a long blend and A→B via an echo out
   * are two different routes, which is the point. But two edges between the
   * same two nodes compute the same bezier, so without a per-edge offset the
   * second is drawn exactly under the first: invisible, unclickable, and
   * indistinguishable from the transition having silently failed to save.
   */
  const pairTotals = new Map<string, number>();
  model.forEachDirectedEdge((_key, _attributes, source, target) => {
    const pair = pairKey(source, target);
    pairTotals.set(pair, (pairTotals.get(pair) ?? 0) + 1);
  });
  const pairSeen = new Map<string, number>();

  const edges: CanvasEdge[] = [];
  const geometry: EdgeGeometry[] = [];
  model.forEachDirectedEdge((_key, attributes, source, target) => {
    const sourceNode = nodeByTrack.get(source);
    const targetNode = nodeByTrack.get(target);
    const transition = transitionById.get(attributes.id);
    if (!sourceNode || !targetNode || !transition) return;

    // React Flow names its focusable edge wrapper from the source and target
    // *node ids* unless told otherwise, so a keyboard user hears
    // "Edge from node-awake to node-afterglow". The wrapper is what receives
    // focus, so the name has to live here rather than only on the label button
    // inside it (§17).
    const sourceTrack = trackById.get(source);
    const targetTrack = trackById.get(target);

    // Zero for a lone route; ±1, ±2 … for parallel ones, so each gets its own
    // arc and its own label position.
    const pair = pairKey(source, target);
    let parallelOffset = 0;
    if ((pairTotals.get(pair) ?? 1) > 1) {
      const seen = pairSeen.get(pair) ?? 0;
      pairSeen.set(pair, seen + 1);
      // Spread symmetrically about the direct line: 0, +1, -1, +2, -2 …
      parallelOffset = seen === 0 ? 0 : Math.ceil(seen / 2) * (seen % 2 === 1 ? 1 : -1);
    }

    const legs = legsOf(setPath, transition.id);
    const isAiSuggested = transition.origin === "ai";
    const hasWarning = transition.warnings.length > 0;

    edges.push({
      id: transition.id,
      type: "transition",
      source: sourceNode.id,
      target: targetNode.id,
      selected: transition.id === selectedTransitionId,
      /*
       * One tab stop per transition, and it is the label chip.
       *
       * React Flow makes its edge `<g>` a tab stop carrying `ariaLabel`, and
       * the chip inside `TransitionEdge` is a `Button` carrying a superset of
       * the same sentence — so a keyboard user heard every transition twice
       * and needed eighteen stops to cross a nine-edge graph. The chip wins
       * because it is the visible affordance and the thing a pointer user
       * presses. Dropping `focusable` leaves the `<g>` as `role="img"` with
       * its name intact, so the edge is still described where a reader meets
       * it; it is simply no longer a second stop.
       *
       * If Tier 3 label clustering ever ships, the clustered branch has no
       * chip of its own and this must become `focusable: placement.kind !==
       * "clustered"`.
       */
      focusable: false,
      // The name the label chip in `transition-edge.tsx` carries too. One
      // function builds both: written twice, one of them announced
      // "…, null bars" on every transition with no length set.
      ariaLabel: edgeName({
        technique: transition.technique,
        bars: transition.bars,
        legs,
        fromTitle: sourceTrack?.title ?? null,
        toTitle: targetTrack?.title ?? null,
        isAiSuggested,
      }),
      // Alternatives must stay clickable at their thin weight, so the hit area
      // is widened well past the stroke.
      interactionWidth: 18,
      data: {
        transitionId: transition.id,
        technique: transition.technique,
        parallelOffset,
        legs,
        isAiSuggested,
        hasWarning,
      },
    });

    // The handle points React Flow will route this bezier between. Both are on
    // the node's midline because that is where `Position.Left` / `.Right` put a
    // handle, and the node is a fixed 240×104 on every one of its three render
    // branches so the arithmetic holds at any zoom.
    geometry.push({
      id: transition.id,
      source: { x: sourceNode.x + NODE_WIDTH, y: sourceNode.y + NODE_HEIGHT / 2 },
      target: { x: targetNode.x, y: targetNode.y + NODE_HEIGHT / 2 },
      curvature: edgeCurvature(parallelOffset),
      text: edgeLabelText(
        edgeLabelParts({
          technique: transition.technique,
          bars: transition.bars,
          legs,
          simplified,
        }),
      ),
      technique: transition.technique,
      inActiveSet: legs.length > 0,
      isAiSuggested,
      hasWarning,
    });
  });

  return { nodes, edges, geometry, nodeRects };
}

/** The fields the projection authors. Everything else on a node is React Flow's. */
function sameProjectedShape(a: CanvasNode, b: CanvasNode): boolean {
  return (
    a.position.x === b.position.x &&
    a.position.y === b.position.y &&
    (a.selected ?? false) === (b.selected ?? false) &&
    // The name is authored too, from the track's own fields. Left out, a node
    // kept the name it was first drawn with: a track rated or re-imported
    // afterwards changed on screen and went on being announced as it was.
    a.ariaLabel === b.ariaLabel &&
    a.ariaRole === b.ariaRole &&
    a.data.trackId === b.data.trackId &&
    a.data.simplified === b.data.simplified &&
    a.data.inActiveSet === b.data.inActiveSet &&
    a.data.setPosition === b.data.setPosition &&
    a.data.isAiSuggested === b.data.isAiSuggested &&
    // One by one: the lists are made afresh for every projection.
    a.data.effects.length === b.data.effects.length &&
    a.data.effects.every((effect, index) => isSameSongEffect(effect, b.data.effects[index]!))
  );
}

/**
 * Merges a fresh projection into the nodes React Flow is already holding.
 *
 * Handing React Flow brand-new node objects is not free. `adoptUserNodes` reuses
 * a node's internals only when the object is the *same reference* it saw last;
 * otherwise it rebuilds them from the object alone, taking `measured` — and
 * therefore `handleBounds` — from it. A projection that mints new objects on
 * every selection change hands over nodes with no `measured`, which makes
 * `isNodeInitialized` false for all of them: every node renders
 * `visibility: hidden` and every edge unmounts until a ResizeObserver round trip
 * puts the dimensions back. So an unchanged node is passed back by reference,
 * and a changed one is rebuilt *on top of* the existing object so whatever
 * React Flow measured rides along.
 */
function adoptProjection(current: CanvasNode[], projected: CanvasNode[]): CanvasNode[] {
  const byId = new Map(current.map((node) => [node.id, node]));
  let changed = current.length !== projected.length;

  const next = projected.map((node) => {
    const existing = byId.get(node.id);
    if (!existing) {
      changed = true;
      return node;
    }
    if (sameProjectedShape(existing, node)) return existing;
    changed = true;
    // Spread the existing node first: `measured`, `width`, `height`, and the
    // drag flags are React Flow's to keep. Only the authored fields move.
    return {
      ...existing,
      position: node.position,
      selected: node.selected ?? false,
      // Conditional because the property is optional: an explicit `undefined`
      // is not the same as leaving it off, and only one of them typechecks.
      ...(node.ariaLabel !== undefined ? { ariaLabel: node.ariaLabel } : {}),
      ...(node.ariaRole !== undefined ? { ariaRole: node.ariaRole } : {}),
      data: node.data,
    };
  });

  // Same objects in the same order means nothing to re-render — hand back the
  // identical array so the state update bails out entirely.
  return changed ? next : current;
}

/**
 * The node or edge an event happened inside, by id, or null.
 *
 * `known` is what decides which: a map keyed by node id finds nodes, one keyed
 * by transition id finds edges, by their stroke or by their label.
 *
 * React Flow marks its wrappers with `data-id`, and that attribute is what
 * its own focus moves between, so it is the right thing to read. What is not
 * right is trusting the nearest one: every handle carries a compound `data-id`
 * of its own (`<nodeId>-<handleId>-<type>`), and the wrapper's class name is
 * third-party API a minor release is free to rename. So this walks every
 * `data-id` ancestor and returns the first the projection actually recognises.
 * An id this canvas does not know is not a node, whatever it is attached to.
 */
function idAt(
  target: EventTarget | null,
  known: { has(id: string): boolean },
): string | null {
  let from = target instanceof Element ? target : null;
  while (from) {
    const candidate = from.closest("[data-id]");
    if (!candidate) return null;
    const id = candidate.getAttribute("data-id");
    if (id !== null && known.has(id)) return id;
    from = candidate.parentElement;
  }
  return null;
}

/** The nodes a transition runs between, for `fitView`. Only those on the canvas. */
function transitionEnds(transitionId: string): { id: string }[] {
  const { transitions, nodes } = useWorkspace.getState();
  // By the id it has now, if the server has answered for it since.
  const id = rowIdOf(transitionId);
  const transition = transitions.find((candidate) => candidate.id === id);
  if (!transition) return [];
  return nodes
    .filter(
      (node) =>
        node.trackId === transition.sourceTrackId || node.trackId === transition.targetTrackId,
    )
    .map((node) => ({ id: node.id }));
}

/**
 * Moves focus to an edge's label, the one tab stop a transition has.
 *
 * Returns false when the label is not in the DOM, which is the ordinary state
 * of an edge outside the viewport. Never scrolls: the canvas is a transformed
 * plane inside a clipped box, and the browser's scroll-into-view would shift
 * the box instead of the camera.
 */
function focusEdgeLabel(transitionId: string): boolean {
  const label = document.querySelector<HTMLElement>(
    `.react-flow__edgelabel-renderer [data-id="${CSS.escape(transitionId)}"] button`,
  );
  label?.focus({ preventScroll: true });
  return label !== null;
}

/* ------------------------------------------------------------- empty state -- */

/** Why each empty-state action is inert, shown on hover and read out. */
const UNAVAILABLE = "Not available yet";

/**
 * An empty-state action that is deliberately inert.
 *
 * React Aria's tooltip never opens for a disabled control — a `disabled` button
 * receives no pointer events — so the reason rides on a wrapper's `title`
 * instead, and is repeated in the accessible name for anyone not using a
 * pointer.
 */
function PendingAction({ label }: { label: string }) {
  return (
    <span title={`${label} — ${UNAVAILABLE.toLowerCase()}`} className="inline-flex">
      <Button
        isDisabled
        aria-label={`${label}. ${UNAVAILABLE}.`}
        className="border-border text-ink-muted rounded-control border px-2.5 py-1 text-body disabled:opacity-50"
      >
        {label}
      </Button>
    </span>
  );
}

/** Hands the solved layout to every `TransitionEdge` under it. */
function EdgeLayoutProvider({
  placements,
  actions,
  children,
}: {
  placements: ReadonlyMap<string, EdgeLabelPlacement>;
  actions: EdgeActionPlacement | null;
  children: ReactNode;
}) {
  return (
    <EdgeLabelLayoutContext.Provider value={placements}>
      <EdgeActionContext.Provider value={actions}>{children}</EdgeActionContext.Provider>
    </EdgeLabelLayoutContext.Provider>
  );
}

/* ----------------------------------------------------------------- canvas -- */

function Canvas() {
  const tracks = useWorkspace((state) => state.tracks);
  const graphNodes = useWorkspace((state) => state.nodes);
  const transitions = useWorkspace((state) => state.transitions);
  const activeSet = useWorkspace((state) => state.set);
  const selectedTrackId = useWorkspace((state) => state.selectedTrackId);
  const selectedTransitionId = useWorkspace((state) => state.selectedTransitionId);
  const multiSelectedTrackIds = useWorkspace((state) => state.multiSelectedTrackIds);

  const selectTrack = useWorkspace((state) => state.selectTrack);
  const selectTransition = useWorkspace((state) => state.selectTransition);
  const clearSelection = useWorkspace((state) => state.clearSelection);
  const setMultiSelection = useWorkspace((state) => state.setMultiSelection);
  const moveNode = useWorkspace((state) => state.moveNode);
  const batchEdit = useWorkspace((state) => state.batchEdit);
  const announce = useWorkspace((state) => state.announce);

  // Not the clip being dragged or tried out, which changes at every step of a
  // drag: only what the set has.
  const setEffects = useSetEffects((state) => state.effects);
  const effects = useMemo(
    () => effectsByTrack(setEffects, activeSet, tracks, transitions),
    [setEffects, activeSet, tracks, transitions],
  );

  const setPath = useMemo(() => setPathLegs(activeSet, transitions), [activeSet, transitions]);

  const { screenToFlowPosition, zoomIn, zoomOut, zoomTo, fitView, setViewport, getZoom } =
    useReactFlow<CanvasNode, CanvasEdge>();
  const rootRef = useRef<HTMLDivElement | null>(null);

  /*
   * Where a library selection lands. The library sits outside this
   * provider, so the two answers it needs about the viewport are lent to it
   * through `canvas-viewport` for as long as this canvas is mounted.
   *
   * Both answers measure the chrome rather than assume it: the minimap can be
   * hidden, the legend opens to a different size and moves corner with the
   * canvas's width, and the tool rail and the zoom cluster are sized by their
   * contents. A node placed under any of them can be neither seen nor
   * clicked.
   */
  useEffect(() => {
    /** The canvas and its chrome in screen pixels, chrome relative to the canvas. */
    const measure = () => {
      const root = rootRef.current;
      const rect = root?.getBoundingClientRect();
      if (!root || !rect || rect.width === 0 || rect.height === 0) return null;
      const covered: Rect[] = [];
      for (const element of root.querySelectorAll(`.${CANVAS_CHROME}`)) {
        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        covered.push({
          x: box.left - rect.left,
          y: box.top - rect.top,
          width: box.width,
          height: box.height,
        });
      }
      return { rect, covered };
    };
    /** A rectangle in the canvas's pixels, in flow coordinates. */
    const toFlow = (rect: DOMRect, box: Rect): Rect => {
      const topLeft = screenToFlowPosition({ x: rect.left + box.x, y: rect.top + box.y });
      const bottomRight = screenToFlowPosition({
        x: rect.left + box.x + box.width,
        y: rect.top + box.y + box.height,
      });
      return {
        x: topLeft.x,
        y: topLeft.y,
        width: bottomRight.x - topLeft.x,
        height: bottomRight.y - topLeft.y,
      };
    };
    const visibleArea = (): VisibleArea | null => {
      const measured = measure();
      if (measured === null) return null;
      const { rect, covered } = measured;
      return {
        bounds: toFlow(rect, {
          x: CHROME_GAP,
          y: CHROME_GAP,
          width: Math.max(0, rect.width - CHROME_GAP * 2),
          height: Math.max(0, rect.height - CHROME_GAP * 2),
        }),
        covered: covered.map((box) =>
          toFlow(rect, {
            x: box.x - CHROME_GAP,
            y: box.y - CHROME_GAP,
            width: box.width + CHROME_GAP * 2,
            height: box.height + CHROME_GAP * 2,
          }),
        ),
      };
    };
    return registerCanvasViewport({
      visibleArea,
      reveal: (trackIds) => {
        // After the frame that draws the new nodes, so React Flow knows them.
        requestAnimationFrame(() => {
          const wanted = new Set(trackIds);
          const targets = useWorkspace.getState().nodes.filter((node) => wanted.has(node.trackId));
          const measured = measure();
          const visible = visibleArea();
          if (targets.length === 0 || measured === null || visible === null) return;
          const inView = targets.every((node) =>
            isVisible({ x: node.x, y: node.y, width: NODE_WIDTH, height: NODE_HEIGHT }, visible),
          );
          // Already on screen is the usual case — the block is centred on
          // the viewport — and moving the camera then would only disorient.
          if (inView) return;
          const padding = chromePadding(measured.rect, measured.covered, CHROME_GAP * 2);
          void fitView({
            nodes: targets.map((node) => ({ id: node.id })),
            padding: {
              top: `${padding.top}px`,
              right: `${padding.right}px`,
              bottom: `${padding.bottom}px`,
              left: `${padding.left}px`,
            },
            // Frame the block without zooming in past where the DJ was.
            maxZoom: getZoom(),
            minZoom: MIN_ZOOM,
            duration: 200,
          });
        });
      },
    });
  }, [screenToFlowPosition, fitView, getZoom]);

  /*
   * The viewport scale, read from React Flow's own store.
   *
   * It was local state seeded at 1 and only written by `onMove`, which meant
   * the opening `fitView` — routinely well below 1.0 on a crowded graph —
   * produced a first solve that sized every label's flow-unit footprint as if
   * the canvas were at 100%. `TransitionEdge` counter-scales from the store,
   * so the solver and the renderer disagreed for exactly the case the solver
   * exists to fix. One source, no frame of skew. `transform[2]` is a number,
   * so a pan does not re-render this component.
   */
  const zoom = useStore((state) => state.transform[2]);
  const [tool, setTool] = useState<CanvasTool>("select");
  /**
   * The track a keyboard connection started from, or null.
   *
   * A drag is the one gesture a keyboard cannot make, so §9.9's keyboard parity
   * needs a two-step route: arm from the selected node, then pick the target.
   * React Flow already gives every node focus and an Enter/Space activation, so
   * this only has to remember the first half.
   */
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const [showMiniMap, setShowMiniMap] = useState(true);
  const [showShortcuts, setShowShortcuts] = useState(false);
  // One canvas is mounted per document, so this is the one `?` listener.
  useShortcutReferenceKey(useCallback(() => setShowShortcuts(true), []));
  const [isDropTarget, setIsDropTarget] = useState(false);
  const seratoImport = useSeratoImport();

  const simplified = zoom < SIMPLIFY_BELOW_ZOOM;

  const projection = useMemo(
    () =>
      project({
        tracks,
        graphNodes,
        transitions,
        activeSet,
        setPath,
        selectedTrackId,
        selectedTransitionId,
        multiSelectedTrackIds,
        simplified,
        effects,
      }),
    [
      tracks,
      graphNodes,
      transitions,
      activeSet,
      setPath,
      selectedTrackId,
      selectedTransitionId,
      multiSelectedTrackIds,
      simplified,
      effects,
    ],
  );

  /**
   * Where each edge label sits, so none of them lands on a node.
   *
   * Deliberately its own memo rather than part of `projection`: a zoom step
   * changes the solve — the label's footprint in flow units is its pixel height
   * counter-scaled — but changes nothing about the thousand edge objects, and
   * rebuilding those on every wheel tick is the cost this split avoids. The
   * zoom is quantised to 0.05 for the same reason in the other direction, so a
   * pinch re-solves a handful of times instead of once a frame.
   *
   * The node rectangles come from the store's placements, not from the local
   * drag state, so a drag re-solves once on release rather than sixty times a
   * second while it is in flight.
   */
  const zoomBucket = Math.round(zoom * 20) / 20;
  const placements = useMemo(
    () =>
      solveEdgeLabels({
        edges: projection.geometry,
        nodes: projection.nodeRects,
        zoom: zoomBucket,
      }),
    [projection.geometry, projection.nodeRects, zoomBucket],
  );

  /** Where the selected edge's buttons go, against its label. */
  const edgeActions = useMemo(
    () =>
      selectedTransitionId === null
        ? null
        : placeEdgeAction({
            transitionId: selectedTransitionId,
            edges: projection.geometry,
            nodes: projection.nodeRects,
            placements,
            zoom: zoomBucket,
          }),
    [selectedTransitionId, projection.geometry, projection.nodeRects, placements, zoomBucket],
  );

  /** Every edge drawn, by transition id. Edge ids are transition ids. */
  const drawnTransitionIds = useMemo(
    () => new Set(projection.edges.map((edge) => edge.id)),
    [projection.edges],
  );

  /**
   * Node positions are held locally for the duration of a drag.
   *
   * §18 commits on pointer release only, so between pointerdown and pointerup
   * the store still holds the old coordinates and something has to carry the
   * live ones. Re-seeding on a new projection is what lets a move made anywhere
   * else — a reset, another session — land here.
   */
  const [nodes, setNodes] = useState<CanvasNode[]>(projection.nodes);
  const [lastProjected, setLastProjected] = useState(projection.nodes);
  if (lastProjected !== projection.nodes) {
    // React's documented "adjust state during render" form. A ref would work in
    // practice but is an impure write, and StrictMode's double render exists to
    // catch exactly that.
    setLastProjected(projection.nodes);
    // Merged rather than replaced: a new projection is produced on every
    // selection change, and replacing the array wholesale strips the
    // measurements React Flow needs to consider a node initialised.
    setNodes((current) => adoptProjection(current, projection.nodes));
  }

  /**
   * Node id to track id.
   *
   * React Flow speaks in node ids; the transition API speaks in track ids. The
   * two are never the same value, and conflating them is the failure this map
   * exists to make impossible.
   */
  const trackIdByNodeId = useMemo(
    () => new Map(nodes.map((node) => [node.id, node.data.trackId])),
    [nodes],
  );

  const handleNodesChange = useCallback(
    (changes: NodeChange<CanvasNode>[]) => {
      const next = applyNodeChanges(changes, nodes);
      setNodes(next);

      // Read positions back out of the applied result: the settling change
      // carries `dragging: false` but not always a position.
      const settled = changes.flatMap((change) => {
        if (change.type !== "position" || change.dragging !== false) return [];
        const moved = next.find((node) => node.id === change.id);
        return moved ? [moved] : [];
      });
      if (settled.length === 0) return;

      const commit = () => {
        for (const moved of settled) {
          moveNode(moved.id, Math.round(moved.position.x), Math.round(moved.position.y));
        }
      };

      // A marquee drag settles every node it holds in one synchronous pass, and
      // each `moveNode` is an undoable edit of its own — so without the batch a
      // four-node drag takes four presses of Cmd-Z to put back, and the three
      // intermediate states are arrangements the DJ never made.
      if (settled.length === 1) commit();
      else batchEdit(`Move ${settled.length} tracks`, commit);
    },
    [nodes, moveNode, batchEdit],
  );

  /**
   * Reports the marquee up to the store.
   *
   * The dependency list must stay stable. React Flow subscribes to this handler
   * in an effect keyed on its identity, and this handler writes to the store —
   * so depending on anything the store owns would make every write re-run the
   * effect that produced it.
   */
  const handleSelectionChange = useCallback<OnSelectionChangeFunc<CanvasNode, CanvasEdge>>(
    ({ nodes: selected, edges: selectedEdges }) => {
      const selectedEdge = selectedEdges[0];
      if (selectedEdge !== undefined) {
        selectTransition(selectedEdge.id);
        return;
      }

      const trackIds = selected.map((node) => node.data.trackId);
      // Two or more is what `multiSelectedTrackIds` exists for.
      if (trackIds.length > 1) {
        setMultiSelection(trackIds);
        return;
      }

      // Read imperatively rather than closing over the store, for the reason
      // above: a store-derived dependency would re-run the effect on the write
      // this handler itself makes.
      const state = useWorkspace.getState();
      const only = trackIds[0];

      if (only === undefined) {
        // Nothing boxed. Drop the group, but leave any primary selection alone
        // — it may have been made in the library or the timeline, and
        // `onPaneClick` is what owns "deselect everything".
        if (state.multiSelectedTrackIds.length > 0) setMultiSelection([]);
        return;
      }

      // Exactly one node. A marquee fires no `onNodeClick`, so discarding this
      // used to leave the boxed node the one thing on screen *not* selected
      // while the previous selection lit back up. Promote it instead.
      const isAlreadyPrimary =
        state.selectedTrackId === only;
      if (isAlreadyPrimary) {
        // Re-selecting would write the same selection back and re-enter here.
        if (state.multiSelectedTrackIds.length > 0) setMultiSelection([]);
        return;
      }
      selectTrack(only);
    },
    [setMultiSelection, selectTrack, selectTransition],
  );

  /**
   * Draws a transition, choosing its technique from the pair.
   *
   * Shared by the pointer gesture and the keyboard route so both produce
   * exactly the same record — a keyboard path that created a subtly different
   * transition would be a second implementation waiting to drift.
   */
  const connectTracks = useCallback(
    (sourceTrackId: string, targetTrackId: string) => {
      const state = useWorkspace.getState();
      const from = state.tracks.find((track) => track.id === sourceTrackId);
      const to = state.tracks.find((track) => track.id === targetTrackId);
      if (!from || !to) {
        state.announceFailure("That track is not in this workspace.");
        return;
      }

      const suggestion = suggestTechnique(from, to);
      const { refused } = state.createTransition(
        sourceTrackId,
        targetTrackId,
        suggestion.technique,
      );

      if (refused !== null) {
        state.announce(refused);
        return;
      }

      // The technique was inferred, and the API has no column that records
      // that. Saying so here — once, at the moment it can be changed — is the
      // honest alternative to a provenance claim the schema cannot carry.
      const label = techniqueSpec(suggestion.technique).label;
      state.announce(
        suggestion.rationale
          ? `Connected ${from.title} into ${to.title}. Suggested ${label} — ${suggestion.rationale}.`
          : `Connected ${from.title} into ${to.title}. Set to ${label}; add the details in the inspector.`,
      );
    },
    [],
  );

  /** Pointer route: a drag that lands on a valid handle. */
  const handleConnect = useCallback(
    (connection: Connection) => {
      const sourceTrackId = trackIdByNodeId.get(connection.source);
      const targetTrackId = trackIdByNodeId.get(connection.target);
      if (!sourceTrackId || !targetTrackId) return;
      connectTracks(sourceTrackId, targetTrackId);
    },
    [trackIdByNodeId, connectTracks],
  );

  /**
   * Rejects a connection while it is still being dragged.
   *
   * React Flow paints the handle invalid rather than valid, so the refusal is
   * visible before the mouse is released instead of arriving as a message
   * afterwards.
   */
  const isValidConnection = useCallback(
    (connection: Connection | CanvasEdge) => {
      if (!connection.source || !connection.target) return false;
      if (connection.source === connection.target) return false;

      const sourceTrackId = trackIdByNodeId.get(connection.source);
      const targetTrackId = trackIdByNodeId.get(connection.target);
      return Boolean(sourceTrackId && targetTrackId && sourceTrackId !== targetTrackId);
    },
    [trackIdByNodeId],
  );

  /**
   * One pick with the Connect tool, by pointer or by keyboard.
   *
   * The first pick names the track the transition starts from; the second
   * draws it. Both routes come through here so the tool means the same thing
   * whichever way a track is picked.
   */
  const pickForConnection = useCallback(
    (trackId: string) => {
      if (connectFrom === null) {
        const state = useWorkspace.getState();
        const title = state.tracks.find((track) => track.id === trackId)?.title ?? "this track";
        // Selected as well, so the canvas shows which track is the start.
        state.selectTrack(trackId);
        setConnectFrom(trackId);
        announce(
          `Connecting from ${title}. Select the track it mixes into, or press Escape to cancel.`,
        );
        return;
      }
      if (trackId === connectFrom) {
        // Stays armed: a second press on the start is a slip, not a cancel.
        announce("A track cannot mix into itself. Select a different track.");
        return;
      }
      setConnectFrom(null);
      setTool("select");
      connectTracks(connectFrom, trackId);
    },
    [connectFrom, announce, connectTracks],
  );

  const handleToolChange = useCallback(
    (next: CanvasTool) => {
      setTool(next);
      if (next === "connect") {
        // With a track selected the tool starts from it; with none, the first
        // track picked becomes the start (`pickForConnection`).
        const from = useWorkspace.getState().selectedTrackId;
        setConnectFrom(from);
        announce(
          from === null
            ? "Connect: select a track to start from, then select the track it mixes into."
            : "Connect armed. Select the track this one mixes into, or press Escape to cancel.",
        );
        return;
      }
      /*
       * Leaving Connect.
       *
       * Only an actual change of state is reported. This used to end with
       * `announce(null)` on every other tool — a clear of the whole status
       * channel — and while that channel was a single slot the clear took the
       * undo offer with it: pressing V after deleting a track quietly removed
       * the only way back, from a control that had nothing to do with the
       * deletion. Messages and the standing recovery are separate now, so a
       * tool change cannot reach the offer at all; and a tool that has nothing
       * to report stays silent rather than wiping what the last edit said. The
       * arming instruction is transient and fades on its own.
       */
      const wasArmed = connectFrom !== null;
      setConnectFrom(null);
      if (wasArmed) announce("Connection cancelled.");
      if (next === "link") {
        announce("Drag from a track's right edge to its next track to connect them.");
      }
    },
    [announce, connectFrom],
  );

  /**
   * Escape cancels an armed connection; Backspace removes the selected track;
   * E opens the selected transition in the timeline.
   *
   * Bound to the canvas wrapper rather than to `window` so it only fires while
   * focus is inside the graph — the tool rail's own accelerators are global,
   * and a second global listener taking Backspace would eat it inside every
   * text field in the app.
   */
  const handleCanvasKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      // Cmd-Z is not handled here: `useHistoryShortcuts` binds it for the
      // whole workspace, so the timeline gets it too.

      /*
       * The second half of the keyboard connect route.
       *
       * It used to rely on `onNodeClick`, which React Flow wires to the node
       * div's DOM `onClick` only: its own key handler treats Enter and Space
       * as *selection* and never calls the prop, and the wrapper is a `div`
       * with `ariaRole="button"`, so the browser synthesises no click either.
       * The route could be armed and never completed — reachable by pointer,
       * dead by keyboard, which is the exact parity §9.9 requires.
       *
       * Read off the focused node's own `data-id` instead, which is what
       * React Flow puts there and what its focus actually moves between.
       */
      if (tool === "connect" && (event.key === "Enter" || event.key === " ")) {
        const nodeId = idAt(event.target, trackIdByNodeId);
        const pickedTrackId = nodeId ? trackIdByNodeId.get(nodeId) : undefined;
        if (pickedTrackId) {
          event.preventDefault();
          event.stopPropagation();
          pickForConnection(pickedTrackId);
          return;
        }
      }

      // Escape leaves the tool whether or not a start has been picked yet.
      if (event.key === "Escape" && tool === "connect") {
        event.stopPropagation();
        setConnectFrom(null);
        setTool("select");
        announce("Connection cancelled.");
        return;
      }

      /*
       * E opens a transition in the timeline.
       *
       * The edge the focus is on wins over the one that is selected: they
       * differ while the DJ is tabbing across the labels, and there the key
       * means the one being read out.
       */
      if (
        event.key.toLowerCase() === EDIT_IN_TIMELINE_KEY &&
        !(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) &&
        !isTypingTarget(event.target)
      ) {
        const transitionId =
          idAt(event.target, drawnTransitionIds) ?? useWorkspace.getState().selectedTransitionId;
        if (transitionId === null) return;
        event.preventDefault();
        editInTimeline(transitionId);
        return;
      }

      if (event.key !== "Backspace" && event.key !== "Delete") return;
      if (isTypingTarget(event.target)) return;

      const state = useWorkspace.getState();
      const trackId = state.selectedTrackId;
      if (trackId === null) return;

      const node = state.nodes.find((candidate) => candidate.trackId === trackId);
      const track = state.tracks.find((candidate) => candidate.id === trackId);
      if (!node) return;

      event.preventDefault();
      // The store owns the announcement here: it is the only place holding the
      // captured node and its severed transitions, so it is the only place that
      // can offer a recovery that actually restores them.
      state.removeNode(node.id, track?.title ?? null);
    },
    [tool, announce, trackIdByNodeId, drawnTransitionIds, pickForConnection],
  );

  /**
   * Gives a transition the technique dropped on it.
   *
   * The same store action as the inspector's picker, which is this gesture's
   * keyboard route, so a clash with another route on the pair is refused in
   * the same words: the store's, and nothing is said over them here.
   */
  const applyTechnique = useCallback((transitionId: string, technique: string) => {
    const state = useWorkspace.getState();
    const transition = state.transitions.find((candidate) => candidate.id === transitionId);
    // A payload is a string from outside, and only a known technique is
    // something the API will store.
    if (!transition || !Object.hasOwn(TECHNIQUES, technique)) return;
    const title = (trackId: string) =>
      state.tracks.find((track) => track.id === trackId)?.title ?? "a track";
    const pair = `${title(transition.sourceTrackId)} into ${title(transition.targetTrackId)}`;
    const { label } = techniqueSpec(technique);

    // Selected either way, so the inspector shows the transition just aimed at.
    state.selectTransition(transitionId);
    if (transition.technique === technique) {
      state.announce(`${pair} is already ${label}.`);
      return;
    }
    state.updateTransition(transitionId, { technique });
    const { transitions } = useWorkspace.getState();
    if (transitions.find(({ id }) => id === transitionId)?.technique !== technique) return;
    state.announce(`${pair} changed to ${label}.`);
  }, []);

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setIsDropTarget(false);

      const technique = event.dataTransfer.getData(TECHNIQUE_MIME);
      if (technique) {
        endTechniqueDrag();
        const transitionId = idAt(event.target, drawnTransitionIds);
        if (transitionId !== null) applyTechnique(transitionId, technique);
        return;
      }

      // A drag of several selected rows places them as one block, centred
      // where it was dropped — the same route the library's Place action
      // takes, so the layout, the skips and the single undo step agree.
      const list = readTrackList(event.dataTransfer.getData(TRACK_LIST_MIME));
      if (list !== null && list.length > 1) {
        placeTracks(list, screenToFlowPosition({ x: event.clientX, y: event.clientY }));
        return;
      }

      const trackId = event.dataTransfer.getData("application/flowgraph-track");
      if (!trackId) return;

      // Centred on the cursor — dropping by a node's top-left corner
      // consistently lands it low and to the right of where you aimed — unless
      // that is on a node or under the minimap or a control, in which case it
      // lands at the nearest clear spot. `placeTrack` also names a track that
      // is already placed, so that drop is not met with silence.
      placeTrack(trackId, screenToFlowPosition({ x: event.clientX, y: event.clientY }));
    },
    [screenToFlowPosition, applyTechnique, drawnTransitionIds],
  );

  const handleDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (event.dataTransfer.types.includes(TECHNIQUE_MIME)) {
        // Only an edge takes a technique. Anywhere else the drop is left
        // refused, so the cursor says so before the button is released.
        const transitionId = idAt(event.target, drawnTransitionIds);
        hoverTechniqueDrag(transitionId);
        if (transitionId === null) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        return;
      }
      if (!event.dataTransfer.types.includes("application/flowgraph-track")) return;
      // Without preventDefault the browser refuses the drop entirely.
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setIsDropTarget(true);
    },
    [drawnTransitionIds],
  );

  const handleDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    // `dragleave` also fires crossing into a child, which would strobe the
    // highlight across every node the cursor passes over.
    if (event.currentTarget.contains(event.relatedTarget as HTMLElement | null)) return;
    setIsDropTarget(false);
    hoverTechniqueDrag(null);
  }, []);

  /* Viewport ------------------------------------------------------------- */

  const focusNodeId =
    graphNodes.find((node) => node.trackId === selectedTrackId)?.id ?? null;
  const canFocusSelection =
    focusNodeId !== null ||
    (selectedTransitionId !== null && drawnTransitionIds.has(selectedTransitionId));

  const handleFitView = useCallback(() => {
    void fitView({ ...FIT_VIEW_OPTIONS, duration: 200 });
  }, [fitView]);

  /** Centres a transition, then puts focus on its label. */
  const focusTransition = useCallback(
    (transitionId: string) => {
      const ends = transitionEnds(transitionId);
      if (ends.length === 0) return;
      void fitView({ ...TRANSITION_FRAMING, nodes: ends, duration: 200 }).then(() => {
        // After the move, for the reason the palette's "show on the canvas"
        // gives: only what is in view is in the DOM.
        requestAnimationFrame(() => focusEdgeLabel(transitionId));
      });
    },
    [fitView],
  );

  /*
   * "Show in graph", from the timeline.
   *
   * The canvas is not mounted while the timeline is up, so the request is
   * usually already waiting when this renders for the first time. Then it
   * decides the opening fit rather than following it: one camera position, not
   * the whole graph for a moment and the transition after.
   */
  const [openOn] = useState(pendingTransitionFocus);
  const [openingFit] = useState(() => {
    const nodes = openOn === null ? [] : transitionEnds(openOn);
    return nodes.length === 0 ? FIT_VIEW_OPTIONS : { ...TRANSITION_FRAMING, nodes };
  });
  useEffect(() => registerTransitionFocus(focusTransition), [focusTransition]);
  useEffect(() => {
    if (openOn === null) return;
    // React Flow draws an edge only once its nodes are measured, a few frames
    // after this. Bounded, because an edge with an end that is not on the
    // canvas never arrives.
    let frames = 0;
    let isBeingPlaced = false;
    let handle = requestAnimationFrame(function attempt() {
      const id = rowIdOf(openOn);
      const ends = transitionEnds(id);
      if (ends.some((node) => isTempId(node.id))) {
        // A song that has only just been put here to show the edge. To React
        // Flow it is another node once the server has named it, and focus on
        // the edge's label would go with the first one.
        isBeingPlaced = true;
        handle = requestAnimationFrame(attempt);
        return;
      }
      if (isBeingPlaced) {
        isBeingPlaced = false;
        // The DJ may have gone on to something else while that was open.
        if (useWorkspace.getState().selectedTransitionId !== id) return;
        if (ends.length > 0) void fitView({ ...TRANSITION_FRAMING, nodes: ends });
      }
      if (focusEdgeLabel(id) || (frames += 1) >= LABEL_FOCUS_FRAMES) return;
      handle = requestAnimationFrame(attempt);
    });
    return () => cancelAnimationFrame(handle);
  }, [openOn, fitView]);

  const handleFocusSelection = useCallback(() => {
    if (selectedTransitionId !== null) {
      focusTransition(selectedTransitionId);
      return;
    }
    if (!focusNodeId) return;
    // Generous padding so the neighbours a node connects to stay in frame —
    // a track alone on screen tells you nothing about its route.
    void fitView({ nodes: [{ id: focusNodeId }], padding: 1.2, maxZoom: 1.2, duration: 200 });
  }, [fitView, focusNodeId, focusTransition, selectedTransitionId]);

  const handleResetViewport = useCallback(() => {
    void setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 200 });
  }, [setViewport]);

  // The command palette's framing and chrome commands (canvas-commands.ts).
  useCanvasCommands({
    onFitView: handleFitView,
    showMiniMap,
    onToggleMiniMap: useCallback(() => setShowMiniMap((visible) => !visible), []),
    onShowShortcuts: useCallback(() => setShowShortcuts(true), []),
  });

  /** Node ids on the set path, for the minimap's colouring. */
  const setNodeIds = useMemo(
    () =>
      new Set(
        graphNodes
          .filter((node) => setTrackIds(activeSet).includes(node.trackId))
          .map((node) => node.id),
      ),
    [graphNodes, activeSet],
  );

  const isEmpty = nodes.length === 0;

  return (
    <div
      // A size container so the legend can choose its corner by the canvas's
      // width rather than the window's: the canvas is a third of a wide
      // display and the whole of a phone.
      ref={rootRef}
      // With the Connect tool a press anywhere on a card picks the card, so
      // the controls on it let the press through (`track-node.tsx`).
      data-tool={tool}
      className="group/canvas bg-canvas @container relative h-full min-h-px w-full min-w-px"
      onDrop={handleDrop}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onKeyDown={handleCanvasKeyDown}
    >
      {/* The solved label positions reach every TransitionEdge from here.
          React Flow renders edges deep inside its own tree, so context is
          the only seam that does not mean threading a map through props it
          has no say over. */}
      <EdgeLayoutProvider placements={placements} actions={edgeActions}>
        <ReactFlow<CanvasNode, CanvasEdge>
          nodes={nodes}
          edges={projection.edges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onNodesChange={handleNodesChange}
          onSelectionChange={handleSelectionChange}
          onNodeClick={(event, node) => {
            // A modified click is additive, and `onSelectionChange` already
            // reports the resulting set. Setting the primary selection here would
            // clear the multi-selection the same gesture just built.
            if (event.metaKey || event.ctrlKey || event.shiftKey) return;

            // With the Connect tool a click picks an end of the transition
            // instead of selecting.
            if (tool === "connect") {
              pickForConnection(node.data.trackId);
              return;
            }
            selectTrack(node.data.trackId);
          }}
          // Edge ids are transition ids by construction in `project`.
          onEdgeClick={(event, edge) => {
            event.stopPropagation();
            selectTransition(edge.id);
            // A stroke cannot hold focus, so its label takes it: that is where
            // the keys that act on the selected edge are heard, and where a
            // click on the label itself would have left the DJ.
            focusEdgeLabel(edge.id);
          }}
          // Reached from the label too. It is drawn through a portal, but
          // React's events still travel up through the edge it belongs to.
          onEdgeDoubleClick={(event, edge) => {
            event.stopPropagation();
            editInTimeline(edge.id);
          }}
          onPaneClick={() => clearSelection()}
          fitView
          fitViewOptions={openingFit}
          minZoom={MIN_ZOOM}
          maxZoom={MAX_ZOOM}
          // Viewport culling — plan §9.4 mitigation 2, ADR-0011.
          //
          // The pair with `SIMPLIFY_BELOW_ZOOM` rather than a duplicate of it.
          // They cover opposite ends: zoomed out, everything is on screen but
          // each node is a cheap chip; zoomed in, each node is a full card but
          // almost all of them are off-viewport. Simplification answers the
          // first, culling answers the second, and neither helps where the
          // other does.
          //
          // Safe because every node carries an explicit width and height from
          // `project`. React Flow can only decide what intersects the viewport
          // if it knows how big things are; without measurements it renders
          // everything anyway, so this would be an inert prop rather than a
          // broken one.
          onlyRenderVisibleElements
          proOptions={{ hideAttribution: true }}
          // Removal stays off React Flow's own delete path so it goes through the
          // store, which announces it with an undo rather than mutating the
          // projection behind it. There is no confirm dialog by design — the undo
          // is the safety. `Backspace` on a selected node is handled above.
          deleteKeyCode={null}
          onConnect={handleConnect}
          isValidConnection={isValidConnection}
          // Connecting starts on a handle, so it never competes with pan or
          // marquee, which start on the canvas. Live in every tool mode except
          // pan, where a drag must always move the viewport. Each node renders
          // one source and one target handle, near-invisible until the node is
          // hovered or focused.
          nodesConnectable={tool !== "pan"}
          // The rail drives React Flow's own interaction modes rather than running
          // a parallel implementation of pan and marquee.
          panOnDrag={tool === "box-select" ? PAN_BUTTONS : true}
          selectionOnDrag={tool === "box-select"}
          nodesDraggable={tool !== "pan"}
        >
          {/* Every arrowhead on the canvas, defined once.
              A child of <ReactFlow> rather than of the viewport: React Flow
              renders its children outside the transformed pane, so a zero-size
              absolute svg here paints nothing and moves with nothing, while
              `url(#…)` still resolves for the edge paths inside it. Each edge
              used to emit its own <defs>, which at a thousand edges meant a
              thousand definition blocks and nine hundred duplicate ids. */}
          <EdgeMarkerDefs />

          <Background
            variant={BackgroundVariant.Lines}
            gap={22}
            size={0.7}
            color="var(--color-grid)"
          />

          {showMiniMap && (
            <MiniMap<CanvasNode>
              pannable
              zoomable
              position="bottom-left"
              className={CANVAS_CHROME}
              ariaLabel="Graph overview"
              // React Flow's 200×150 default eats a quarter of a short canvas and
              // hides the nodes it exists to summarise.
              style={{ width: 150, height: 100 }}
              maskColor="rgba(8,8,12,0.72)"
              /*
               * Three states, each separated twice over.
               *
               * Set membership is violet here because set membership is violet
               * everywhere else in the product. It was `--color-ok` green, which
               * made this the one surface where the committed path wore a second
               * colour, and made green stand for both "saved" and "in the set".
               *
               * The separation that survives a 6px block and a greyscale print
               * is *filled versus outlined*, not hue — so the fill is spent on
               * the state that has to be findable across a thousand-node canvas,
               * and only that one. The selected node is the single filled block
               * on the map; a set member is a violet *ring* over the node's own
               * Card Black; a track merely on the canvas is the same hollow
               * block over a hairline. Filling both selection and membership
               * (which is what it did before) left a forty-track set painting
               * forty violet blocks with the selection somewhere among them,
               * told apart only by a 2px stroke hue — which is the One Voice
               * Rule's own stated risk, on the surface it exists to serve.
               */
              nodeColor={(node) =>
                node.selected ? "var(--color-accent)" : "var(--color-surface-card)"
              }
              nodeStrokeColor={(node) =>
                node.selected
                  ? "var(--color-ink)"
                  : setNodeIds.has(node.id)
                    ? "var(--color-accent)"
                    : "var(--color-border-strong)"
              }
              nodeStrokeWidth={2}
              nodeBorderRadius={3}
            />
          )}
        </ReactFlow>
      </EdgeLayoutProvider>

      <CanvasToolbar
        tool={tool}
        onToolChange={handleToolChange}
        className={cx(CANVAS_CHROME, "absolute top-3 left-3 z-10")}
      />

      <CanvasZoomControls
        zoom={zoom}
        minZoom={MIN_ZOOM}
        maxZoom={MAX_ZOOM}
        onZoomIn={() => zoomIn({ duration: 150 })}
        onZoomOut={() => zoomOut({ duration: 150 })}
        onZoomReset={() => zoomTo(1, { duration: 150 })}
        onFitView={handleFitView}
        className={cx(CANVAS_CHROME, "absolute top-3 right-3 z-10")}
      />

      {/* Framing and chrome, kept apart from the zoom cluster: these change what
          the canvas shows rather than how far in you are. Fit lives in the zoom
          cluster above, which already owns it. */}
      {/* The same chrome the tool rail and the zoom cluster wear, from the one
          definition rather than a third copy of the string. It sits three
          pixels under the zoom cluster in the same corner, so a hand-copy that
          drifts is not a subtle difference — and the shadow it used to carry
          was one: nothing at rest is lifted off the plane. */}
      <div
        className={cx(
          CANVAS_CHROME,
          FLOATING_CHROME,
          "absolute top-[3.75rem] right-3 z-10 flex gap-0.5",
        )}
      >
        <span
          className="inline-flex"
          {...(canFocusSelection
            ? {}
            : { title: "Select a track or a transition to focus on it" })}
        >
          <IconButton
            icon={Crosshair}
            label={
              canFocusSelection
                ? "Focus selection"
                : "Focus selection — select a track or a transition first"
            }
            isDisabled={!canFocusSelection}
            onPress={handleFocusSelection}
            size={14}
          />
        </span>
        <IconButton
          icon={RotateCcw}
          label="Reset viewport to 100%"
          onPress={handleResetViewport}
          size={14}
        />
        <IconButton
          icon={MapIcon}
          label={showMiniMap ? "Hide graph overview" : "Show graph overview"}
          isActive={showMiniMap}
          onPress={() => setShowMiniMap((visible) => !visible)}
          size={14}
        />
        <IconButton
          icon={Keyboard}
          label="Keys and gestures (?)"
          onPress={() => setShowShortcuts(true)}
          size={14}
        />
      </div>

      {/* Beside the minimap on a wide canvas: stacked there, the open key and
          the map together climbed into the tool rail on a 900px display. On a
          narrow one there is no room beside it, and a phone's canvas is tall,
          so the key stacks above the map instead. The offsets are the
          minimap's own 15px panel margin, its 150x100 box and an 8px gap;
          with the map hidden the key takes the corner.

          Wherever the key sits in the left column it shares that column with
          the tool rail, so its height stops short of it: the rail ends 170px
          down (12px inset, 158px tall) and the key keeps an 8px gap, which
          leaves it the canvas less 178px and less its own bottom offset. Past
          that it scrolls inside its chrome. Beside the map it is clear of the
          rail and may use the full height. */}
      <TechniqueLegend
        className={cx(
          CANVAS_CHROME,
          "absolute z-10 max-w-[min(16rem,calc(100%-30px))]",
          showMiniMap
            ? "bottom-[123px] left-[15px] max-h-[calc(100%-301px)] @[36rem]:bottom-[15px] @[36rem]:left-[173px] @[36rem]:max-h-[calc(100%-30px)] @[36rem]:max-w-[min(16rem,calc(100%-188px))]"
            : "bottom-[15px] left-[15px] max-h-[calc(100%-193px)]",
        )}
      />

      <ShortcutReference isOpen={showShortcuts} onOpenChange={setShowShortcuts} />

      {isDropTarget && (
        <div
          aria-hidden="true"
          className="ring-accent pointer-events-none absolute inset-0 z-10 ring-2 ring-inset"
        />
      )}

      {isEmpty && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="pointer-events-auto">
            <EmptyState
              icon={<Music4 size={22} aria-hidden="true" />}
              title="No tracks on the canvas"
              hint="Drag a track from the library onto the canvas to place it, then connect it to build a route. Existing sets open here already laid out."
              actions={
                <>
                  <Button
                    isDisabled={!seratoImport.isAvailable || seratoImport.isImporting}
                    aria-label={seratoImport.label}
                    onPress={seratoImport.run}
                    className="border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control border px-2.5 py-1 text-body transition-colors disabled:opacity-50"
                  >
                    {seratoImport.isImporting ? "Reading library…" : "Import from Serato"}
                  </Button>
                  <PendingAction label="Generate with AI" />
                </>
              }
            />
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * `useReactFlow` needs a provider above it, and the provider has to sit outside
 * the component that calls the hook — hence the split rather than one component.
 */
export function GraphCanvas() {
  return (
    <ReactFlowProvider>
      <Canvas />
    </ReactFlowProvider>
  );
}
