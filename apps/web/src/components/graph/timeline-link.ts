import { effectLine } from "../../lib/song-effects.js";
import { techniqueSpec } from "../../lib/workspace-data.js";
import { revealSurface } from "../../state/commands.js";
import { useSetEffects } from "../../state/set-effects.js";
import { useWorkspace } from "../../state/workspace.js";

/**
 * The way from an edge to its block in the timeline, and back.
 *
 * A transition is one record drawn twice: an edge here, a block there. The
 * two views are never on screen together, so going from one to the other is a
 * selection followed by a view change, and the arriving view reads the
 * selection to know what to show. Every control that makes the trip calls one
 * of these functions, so the edge's button, its double-click, its key, the
 * inspector and the command palette cannot come to mean different things.
 *
 * An effect is drawn on a node as a mark, and its clip is in the timeline.
 * The trip there is the same one.
 */

/** "Echo out from Strobe to Opus", for the announcements. */
function describe(transitionId: string): string | null {
  const { transitions, tracks } = useWorkspace.getState();
  const transition = transitions.find((candidate) => candidate.id === transitionId);
  if (!transition) return null;
  const title = (trackId: string) => tracks.find((track) => track.id === trackId)?.title;
  const from = title(transition.sourceTrackId);
  const to = title(transition.targetTrackId);
  const { label } = techniqueSpec(transition.technique);
  return from && to ? `${label} from ${from} to ${to}` : label;
}

/** Opens a transition in the timeline, selected. */
export function editInTimeline(transitionId: string): void {
  const state = useWorkspace.getState();
  const name = describe(transitionId);
  if (name === null) return;
  state.selectTransition(transitionId);
  state.setView("timeline");
  // The main area is a tab on a phone and sits under a drawer on a tablet, and
  // the inspector's button is pressed from the other tab or that drawer.
  revealSurface("graph");
  state.announce(`${name}, open in the timeline.`);
}

/** Opens an effect in the timeline, selected and in view. */
export function editEffectInTimeline(effectId: string): void {
  const state = useWorkspace.getState();
  const { effects, selectEffect } = useSetEffects.getState();
  const effect = effects.find((candidate) => candidate.id === effectId);
  if (!effect) return;
  const item = state.set.items.find((candidate) => candidate.id === effect.setItemId);
  const title = state.tracks.find((track) => track.id === item?.trackId)?.title;

  selectEffect(effectId);
  state.setView("timeline");
  revealSurface("graph");
  arriveAtClip(effectId);
  state.announce(
    `${effectLine(effect)}${title === undefined ? "" : ` on ${title}`}, open in the timeline.`,
  );
}

/** How many frames to wait for the timeline to be drawn: about a second. */
const CLIP_FRAMES = 60;

/**
 * Brings a clip into view and puts focus on it, once the timeline has drawn it.
 *
 * The timeline does this itself for a transition, and not for an effect. A set
 * is hours long and a clip a few seconds of it, so without this the DJ would
 * arrive at the start of the set with the thing they asked for out of sight.
 */
function arriveAtClip(effectId: string): void {
  let frames = 0;
  requestAnimationFrame(function attempt() {
    const clip = document.querySelector<HTMLElement>(
      `[data-effect="${CSS.escape(effectId)}"] [data-effect-body]`,
    );
    if (clip === null || clip.closest("[inert]") !== null) {
      if ((frames += 1) < CLIP_FRAMES) requestAnimationFrame(attempt);
      return;
    }
    // Chosen something else in the meantime: that is where they are now.
    if (useSetEffects.getState().selectedEffectId !== effectId) return;
    clip.scrollIntoView({ block: "nearest", inline: "center" });
    clip.focus({ preventScroll: true });
  });
}

/** Shows a transition on the graph, selected and centred. */
export function showInGraph(transitionId: string): void {
  const state = useWorkspace.getState();
  const transition = state.transitions.find((candidate) => candidate.id === transitionId);
  const name = describe(transitionId);
  if (!transition || name === null) return;

  requestTransitionFocus(transitionId);
  state.selectTransition(transitionId);
  state.setView("graph");
  revealSurface("graph");

  // The set can play a track that was never placed on the graph, and an edge
  // is only drawn between two nodes. Said, because the alternative is a graph
  // that opens on something else with no sign of what was asked for.
  const missing = [transition.sourceTrackId, transition.targetTrackId].filter(
    (trackId) => !state.nodes.some((node) => node.trackId === trackId),
  );
  if (missing.length === 0) {
    state.announce(`${name}, shown on the graph.`);
    return;
  }
  const titles = missing.map(
    (trackId) => state.tracks.find((track) => track.id === trackId)?.title ?? "A track",
  );
  state.announce(
    `${titles.join(" and ")} ${titles.length === 1 ? "is" : "are"} not on the graph, so this transition has no edge to show. Place ${titles.length === 1 ? "it" : "them"} from the library first.`,
  );
}

/* ---------------------------------------------------------- focus request -- */

/*
 * The request outlives the call because the canvas usually does not exist yet:
 * the Timeline view is showing in its place, and it mounts a render after the
 * view changes. A canvas that is already up is told at once.
 */

let pending: string | null = null;
let mounted: ((transitionId: string) => void) | null = null;

function requestTransitionFocus(transitionId: string): void {
  if (mounted !== null) mounted(transitionId);
  else pending = transitionId;
}

/** The transition a canvas that is about to mount should open on, or null. */
export function pendingTransitionFocus(): string | null {
  return pending;
}

/**
 * Called by the canvas once it is up. Clears the request it opened on, and
 * takes later ones directly. Returns the matching unregister.
 */
export function registerTransitionFocus(focus: (transitionId: string) => void): () => void {
  pending = null;
  mounted = focus;
  return () => {
    if (mounted === focus) mounted = null;
  };
}
