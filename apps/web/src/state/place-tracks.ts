import { NODE_HEIGHT, NODE_WIDTH } from "../components/graph/track-node.js";
import { canvasViewport } from "../lib/canvas-viewport.js";
import { describePlacement } from "../lib/library-selection.js";
import { fallbackCentre, layoutPlacement, type Point } from "../lib/placement-layout.js";
import { useWorkspace, type PlaceTracksOutcome } from "./workspace.js";

const NODE = { width: NODE_WIDTH, height: NODE_HEIGHT };

/**
 * Where `count` new nodes land, top-left corners in reading order.
 *
 * Centred on `aim` (flow coordinates) when there is one; otherwise on the
 * middle of the canvas's viewport, or, with no canvas mounted, beside what is
 * already placed. With a canvas mounted the block lands on screen and clear
 * of its minimap and floating controls whenever there is room — see
 * `layoutPlacement`.
 */
export function placementPositions(count: number, aim: Point | null = null): Point[] {
  const { nodes } = useWorkspace.getState();
  const visible = canvasViewport()?.visibleArea() ?? null;
  const centre =
    aim ??
    (visible === null
      ? fallbackCentre(nodes, NODE)
      : {
          x: visible.bounds.x + visible.bounds.width / 2,
          y: visible.bounds.y + visible.bounds.height / 2,
        });
  return layoutPlacement({ count, centre, occupied: nodes, node: NODE, visible });
}

/**
 * Places one track, and says so.
 *
 * The single-track counterpart of `placeTracks`, for the library's add
 * button and a one-row drop: the same landing rules, but through
 * `addTrackToGraph`, whose one-node history entry and announcement it keeps.
 * Returns whether the track was placed.
 */
export function placeTrack(trackId: string, aim: Point | null = null): boolean {
  const state = useWorkspace.getState();
  const title = state.tracks.find((track) => track.id === trackId)?.title ?? "That track";
  if (state.nodes.some((node) => node.trackId === trackId)) {
    state.announce(`${title} is already on the canvas.`);
    return false;
  }
  const [position] = placementPositions(1, aim);
  state.addTrackToGraph(trackId, position!.x, position!.y);
  if (!useWorkspace.getState().nodes.some((node) => node.trackId === trackId)) return false;
  state.announce(`Added ${title} to the canvas.`);
  canvasViewport()?.reveal([trackId]);
  return true;
}

/**
 * Places a set of tracks on the canvas as one block, and says what happened.
 *
 * The one route for every multi-track place — the library's "Place" action
 * and a multi-row drag dropped on the canvas — so both lay out, skip, record
 * and announce identically.
 *
 * `aim` is where the block should be centred, in flow coordinates: the drop
 * point for a drag. Without one it is the middle of the canvas's viewport,
 * or, with no canvas mounted, beside what is already placed.
 *
 * Tracks already on the canvas are left where they are and named in the
 * announcement. The grid is laid out over the remaining tracks only, so a
 * skipped track leaves no hole in the block.
 */
export function placeTracks(trackIds: readonly string[], aim: Point | null = null): PlaceTracksOutcome {
  const state = useWorkspace.getState();
  const onCanvas = new Set(state.nodes.map((node) => node.trackId));
  const unique = [...new Set(trackIds)];
  const fresh = unique.filter((id) => !onCanvas.has(id));
  const alreadyPlaced = unique.filter((id) => onCanvas.has(id));

  const viewport = canvasViewport();
  const positions = placementPositions(fresh.length, aim);

  const stored =
    fresh.length === 0
      ? { placed: [], skipped: [], refused: null }
      : state.addTracksToGraph(fresh.map((trackId, index) => ({ trackId, ...positions[index]! })));
  const outcome: PlaceTracksOutcome = {
    placed: stored.placed,
    skipped: [...alreadyPlaced, ...stored.skipped],
    refused: stored.refused,
  };

  if (outcome.refused !== null) {
    state.announceFailure(outcome.refused);
    return outcome;
  }

  const titles = new Map(state.tracks.map((track) => [track.id, track.title]));
  const title = (id: string) => titles.get(id) ?? "Untitled";
  state.announce(describePlacement(outcome.placed.map(title), outcome.skipped.map(title)));
  if (outcome.placed.length > 0) viewport?.reveal(outcome.placed);
  return outcome;
}
