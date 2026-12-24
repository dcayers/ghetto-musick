import { create } from "zustand";
import {
  ACTIVE_SET,
  NODES,
  TRANSITIONS,
  TRACKS,
  activeSetTransitionIds,
  techniqueSpec,
  type WorkspaceGraphNode,
  type WorkspaceSet,
  type WorkspaceSetItem,
  type WorkspaceTrack,
  type WorkspaceTransition,
} from "../lib/workspace-data.js";
import {
  adaptGraph,
  adaptNode,
  adaptSet,
  adaptSetItem,
  adaptTransition,
  mergeTracks,
  type AdaptedGraph,
  type AdaptedSet,
} from "../lib/adapt.js";
import {
  addSetItem as addSetItemRequest,
  createSet as createSetRequest,
  deleteSet as deleteSetRequest,
  getSet,
  listSets,
  removeSetItem as removeSetItemRequest,
  renameSet as renameSetRequest,
  reorderSetItem as reorderSetItemRequest,
  trimSetItem as trimSetItemRequest,
  type TrimPoints,
} from "../lib/set-api.js";
import { ApiError, updateTrackEnergy as updateTrackEnergyRequest } from "../lib/api.js";
import { rememberActiveSet } from "../lib/active-set.js";
import type { SetEffect } from "../lib/set-effects-api.js";
import { UNTRIMMED } from "../lib/timeline-trim.js";
import {
  GraphConflictError,
  addNode,
  addNodes,
  MAX_NODES_PER_BATCH,
  createTransition,
  deleteTransition,
  updateTransition,
  getGraph,
  removeNode,
  removeNodes,
  saveLayout,
  type NodePosition,
  type TransitionTechnique,
} from "../lib/graph-api.js";

/**
 * The workspace store.
 *
 * One mutually-exclusive subject, read by four surfaces. §13 requires the library, graph,
 * inspector, and timeline to agree at all times, and the only way to
 * guarantee that is for none of them to own the answer — before this, the
 * canvas held selection and passed a copy up through props, which meant the
 * timeline and the library each had to be told separately and could drift.
 *
 * Panel geometry lives here too so it can be persisted in one write.
 */

/* ------------------------------------------------------------- selection -- */

export type PanelKey = "library" | "inspector" | "timeline";

export interface PanelState {
  readonly visible: boolean;
  /** Width for library/inspector, height for the timeline. */
  readonly size: number;
}

/** §2 — sensible minimums and maximums for the resizable boundaries. */
export const PANEL_LIMITS: Readonly<Record<PanelKey, { min: number; max: number; initial: number }>> =
  {
    library: { min: 240, max: 360, initial: 264 },
    inspector: { min: 320, max: 460, initial: 354 },
    timeline: { min: 180, max: 380, initial: 250 },
  };

export type OverlayMetric = "energy" | "bpm" | "key";
export type ViewMode = "graph" | "timeline" | "list";
export type SaveState = "saved" | "saving" | "unsaved";

/**
 * Severity of a status message.
 *
 * `failure` is not a colour. It decides whether the message may fade on its
 * own and whether it carries the word "Failed" — §17 forbids signalling this
 * by hue alone, and "did that save?" is exactly the question a fading green
 * toast leaves behind.
 */
export type StatusTone = "info" | "failure";

/**
 * Longest a transient message may stay.
 *
 * The surface owns the timer; this is exported so the surface and the store
 * cannot drift on the number.
 */
export const MESSAGE_TTL_MS = 6000;

/**
 * Most messages held at once.
 *
 * Past this the oldest *transient* entry is dropped first, so chatter can
 * never evict a standing failure.
 */
export const MESSAGE_CAP = 3;

export interface WorkspaceMessage {
  /**
   * Unique and monotonic across messages *and* offers — one counter serves
   * both, so ids are safe as React keys either side. Re-announcing the same
   * string mints a new id: that is what makes a live region speak twice.
   */
  readonly id: number;
  readonly message: string;
  readonly tone: StatusTone;
  /** True when the surface may let it fade. Always false for a failure. */
  readonly transient: boolean;
}

/**
 * A one-step recovery.
 *
 * Held apart from the message list rather than hung off one message. An offer
 * outlives every message — a tool change or a rail toggle used to destroy it
 * mid-reach — so it is phrased to stand alone rather than as a suffix to a
 * sentence that has already faded.
 */
export interface UndoOffer {
  readonly id: number;
  readonly message: string;
  /** Label for the control. "Undo" unless the caller names the action. */
  readonly label: string;
  readonly tone: StatusTone;
  /** `takeUndo` clears the slot before calling this, so it runs at most once. */
  readonly run: () => void;
}

export interface LibraryFilters {
  readonly query: string;
  readonly collection: string;
  readonly genre: string | null;
  readonly key: string | null;
  readonly source: string | null;
  readonly minBpm: number | null;
  readonly maxBpm: number | null;
  readonly minEnergy: number | null;
}

export const EMPTY_FILTERS: LibraryFilters = {
  query: "",
  collection: "all",
  genre: null,
  key: null,
  source: null,
  minBpm: null,
  maxBpm: null,
  minEnergy: null,
};

/**
 * Where the workspace's data came from.
 *
 * `demo` is the static snapshot: every mutation stays in memory, which is what
 * it is for. `live` is the API, and the same mutations are writes. The two are
 * never mixed — a workspace is one or the other for the life of the page.
 */
export type DataSource = "demo" | "live";

export interface LiveGraphPayload {
  readonly graph: AdaptedGraph;
  /** The library page. Merged behind the graph's own inline tracks. */
  readonly tracks: readonly WorkspaceTrack[];
  /**
   * The set being planned, or null when the workspace has none.
   *
   * Null is a real state rather than a loading one: a workspace can hold a
   * graph and no running order, and the timeline says so.
   */
  readonly set: AdaptedSet | null;
  /** The library load stopped at `MAX_LIBRARY_TRACKS` with tracks still unread. */
  readonly libraryTruncated: boolean;
}

/**
 * The set a live workspace shows before one exists.
 *
 * Named rather than inlined because "no set" is rendered in three places and
 * they must agree that it has no id — an empty set with a plausible id would
 * accept items that then had nowhere to go.
 */
export const EMPTY_SET: WorkspaceSet = {
  id: "",
  name: "No set",
  items: [],
  targetBpm: null,
  targetKey: null,
};

/* --------------------------------------------------------------- history -- */

/**
 * The slices an edit may touch.
 *
 * Selection, view, filters, panels, sections, overlayMetric, boothOpen,
 * saveState, messages, undoOffer and tracks are deliberately excluded: none of
 * them is an edit to the user's plan, and putting them here would make a
 * panel resize something Cmd-Z steps over. Viewport and pan are not in this
 * store at all — React Flow owns them.
 */
export interface EditableSlices {
  readonly nodes: readonly WorkspaceGraphNode[];
  readonly transitions: readonly WorkspaceTransition[];
  readonly set: WorkspaceSet;
}

/**
 * A transition's stable identity.
 *
 * The API's own unique constraint, already relied on by `createTransition`
 * below. Ids do not survive a delete and re-create, so an op names the edge
 * and resolves the live id when it runs.
 */
export interface TransitionIdentity {
  readonly sourceTrackId: string;
  readonly targetTrackId: string;
  readonly technique: TransitionTechnique;
}

/**
 * Which occurrence of a track in the set an op means.
 *
 * A set may play the same track twice, and item ids do not survive
 * delete-and-restore, so an op names the occurrence and resolves the live id
 * at execution time.
 */
export interface SetItemSlot {
  readonly trackId: string;
  /** Index among that track's occurrences, not among all items. */
  readonly occurrence: number;
}

/** One track and where it lands, in flow coordinates (top-left corner). */
export interface TrackPlacement {
  readonly trackId: string;
  readonly x: number;
  readonly y: number;
}

/**
 * What a multi-select place did, so the caller can say so.
 *
 * `skipped` is the tracks already on the canvas — a track appears on a graph
 * at most once (decision 16). `refused` is set, and nothing changed, when the
 * batch could not be attempted at all.
 */
export interface PlaceTracksOutcome {
  readonly placed: readonly string[];
  readonly skipped: readonly string[];
  readonly refused: string | null;
}

/**
 * What an undo or redo sends.
 *
 * Held as data, not closures, so an entry survives being re-pushed after a
 * failed revert and so a test can assert what an undo will send.
 */
export type EditOp =
  | { readonly op: "placeNode"; readonly trackId: string; readonly x: number; readonly y: number }
  | { readonly op: "removeNode"; readonly trackId: string }
  /** A multi-select place: one request, all of the nodes or none of them. */
  | { readonly op: "placeNodes"; readonly nodes: readonly TrackPlacement[] }
  /** The inverse of `placeNodes`, as one request. */
  | { readonly op: "removeNodes"; readonly trackIds: readonly string[] }
  | { readonly op: "moveNode"; readonly trackId: string; readonly x: number; readonly y: number }
  | {
      readonly op: "createTransition";
      readonly edge: TransitionIdentity;
      readonly bars: number | null;
      readonly notes: string;
      readonly tags: readonly string[];
    }
  | { readonly op: "deleteTransition"; readonly edge: TransitionIdentity }
  | {
      readonly op: "patchTransition";
      readonly edge: TransitionIdentity;
      readonly patch: {
        technique?: TransitionTechnique;
        bars?: number | null;
        notes?: string | null;
      };
    }
  | {
      readonly op: "addSetItem";
      readonly trackId: string;
      readonly position: number;
      readonly notes: string | null;
      /** The points it was trimmed to, so a removed song comes back trimmed. */
      readonly trim: TrimPoints;
    }
  | { readonly op: "removeSetItem"; readonly slot: SetItemSlot }
  | { readonly op: "reorderSetItem"; readonly slot: SetItemSlot; readonly toIndex: number }
  | { readonly op: "trimSetItem"; readonly slot: SetItemSlot; readonly trim: TrimPoints }
  | EffectOp;

/**
 * One effect clip going from one state to another.
 *
 * Null is no clip, so this one op is an add, a removal and every change in
 * between, and undoing it is the same op the other way round. `effectId` is
 * the id `state/set-effects.ts` knows the clip by, which outlives the row on
 * the server: a clip that is deleted and brought back has a new row and the
 * same id here.
 */
export interface EffectOp {
  readonly op: "changeEffect";
  readonly effectId: string;
  readonly from: SetEffect | null;
  readonly to: SetEffect | null;
}

/**
 * What can be undone.
 *
 * Exactly the edits to the *plan* that the API can express in both
 * directions: placing, moving and removing a track on the canvas; drawing,
 * refining and removing a transition; adding, removing, reordering and
 * trimming set items; and every edit to an effect clip. Each has an inverse request, so an
 * undo is a write the server accepts or refuses like any other — never a
 * local illusion.
 *
 * Left out on purpose: a Serato import (it creates library rows from a file
 * the DJ owns; "un-importing" would delete records the plan may reference),
 * publishing a set version (immutable by design — plan §7.4), and everything
 * that is view state rather than an edit (selection, panels, filters, tool).
 */
export type EditKind =
  | "place-track"
  | "place-tracks"
  | "remove-track"
  | "move-track"
  | "draw-transition"
  | "remove-transition"
  | "refine-transition"
  | "add-to-set"
  | "remove-from-set"
  | "reorder-set"
  | "trim-item"
  | "add-effect"
  | "move-effect"
  | "stretch-effect"
  | "adjust-effect"
  | "remove-effect"
  | "batch";

export interface HistoryEntry {
  readonly id: number;
  readonly kind: EditKind;
  /**
   * What the control says: "Remove Innerbloom", "Move 4 tracks". Rendered as
   * `Undo ${label}` / `Redo ${label}` — the control must name its target.
   */
  readonly label: string;
  readonly before: EditableSlices;
  readonly after: EditableSlices;
  /** Applied on undo, in order. Empty for an edit the API cannot express. */
  readonly revert: readonly EditOp[];
  /** Applied on redo, in order. */
  readonly reapply: readonly EditOp[];
  /** Coalescing only; never rendered. */
  readonly at: number;
}

/** Entries kept. Each is three array references plus a small op list. */
export const HISTORY_LIMIT = 50;

/**
 * Repeated refinements of ONE transition inside this window become one entry.
 *
 * Deliberately equal to `TRANSITION_PATCH_DEBOUNCE_MS`, so one history step
 * maps to exactly one server PATCH.
 */
export const HISTORY_COALESCE_MS = 500;

interface WorkspaceState {
  /* Data */
  source: DataSource;
  /** The graph being edited, or null in demo mode. */
  graphId: string | null;
  /** Optimistic-concurrency token for layout writes — plan §10.1. */
  graphVersion: number;
  /** The set being edited, or null in demo mode and before one exists. */
  setId: string | null;
  /**
   * The set a switch is opening, or null when none is.
   *
   * Non-null from the moment a switch is asked for until the new set is on
   * screen — which includes waiting for the previous set's writes to land, so
   * the switcher can say "Opening…" instead of looking like it ignored the
   * press.
   */
  switchingSetId: string | null;
  tracks: readonly WorkspaceTrack[];
  /**
   * True when `tracks` is not the whole library: the load stopped at
   * `MAX_LIBRARY_TRACKS`. Sorting and filtering run over `tracks`, so the
   * library panel says this for as long as it holds.
   */
  libraryTruncated: boolean;
  nodes: readonly WorkspaceGraphNode[];
  transitions: readonly WorkspaceTransition[];
  set: WorkspaceSet;

  /* Selection */
  selectedTrackId: string | null;
  selectedTransitionId: string | null;
  /**
   * The transition that was selected in the same step as the view was last
   * changed, which is what "Edit in timeline" and "Show in graph" do. Null
   * when the view was changed on its own: a transition that happens to be
   * selected then is not one to be taken to.
   */
  broughtTransitionId: string | null;
  /**
   * Which of the set's items was picked, when the track was picked there.
   *
   * A set can hold one track twice, and a track id cannot say which. Always
   * beside `selectedTrackId`, never in place of it: the library, the graph and
   * the inspector go on reading the track. Read it through `selectedSetItem`,
   * which knows when it no longer means anything.
   */
  selectedItemId: string | null;
  /** Multi-select on the canvas; the primary track stays in `selectedTrackId`. */
  multiSelectedTrackIds: readonly string[];

  /* View */
  view: ViewMode;
  overlayMetric: OverlayMetric;
  saveState: SaveState;
  filters: LibraryFilters;
  panels: Readonly<Record<PanelKey, PanelState>>;
  /** Sections the inspector has open, by section id — §9 preserves this. */
  openSections: Readonly<Record<string, boolean>>;
  /** True while the booth view is showing. Session-local; never persisted. */
  boothOpen: boolean;

  /* Status */
  /** Oldest first, length <= MESSAGE_CAP. */
  messages: readonly WorkspaceMessage[];
  /**
   * The standing recovery, or null.
   *
   * Cleared by `takeUndo`, `dismissUndo`, another `offerUndo`, or any change
   * to the history stacks. Never by a message — the single-slot channel this
   * replaced let a "Grid shown" toast destroy an undo the DJ was reaching for.
   */
  undoOffer: UndoOffer | null;

  /* History */
  /** Oldest first; the next undo is `past[past.length - 1]`. <= HISTORY_LIMIT. */
  past: readonly HistoryEntry[];
  /** Oldest first; the next redo is `future[future.length - 1]`. */
  future: readonly HistoryEntry[];

  /* Actions */
  /**
   * Opens a live graph, set and library page in place of the demo snapshot.
   *
   * Once. While a live workspace is open this does nothing: the store owns the
   * set, its undo history and the selection from then on, and what a caller
   * has of them is only as new as the page load. Later reads come in through
   * `refreshGraph` and `replaceTracks`.
   */
  hydrateLive: (payload: LiveGraphPayload) => void;
  /**
   * Takes a later read of the open graph, unless it could undo something done
   * here. See "reading again" for when that is.
   */
  refreshGraph: (graph: AdaptedGraph, startedAt: number) => void;
  /**
   * Folds a freshly-read library in, leaving the rest of the workspace alone.
   *
   * `startedAt` is when the read began, from `timedRead`. One that something
   * newer has overtaken is dropped, and a rating given since is kept.
   */
  replaceTracks: (
    tracks: readonly WorkspaceTrack[],
    load: { readonly truncated: boolean; readonly startedAt?: number },
  ) => void;
  /**
   * Puts the live workspace away, so that the next `hydrateLive` opens one.
   * For a new sign-in, which may be somebody else's.
   */
  closeWorkspace: () => void;
  selectTrack: (trackId: string | null) => void;
  /** Selects one place in the set, and its track with it. */
  selectSetItem: (itemId: string) => void;
  selectTransition: (transitionId: string | null) => void;
  setMultiSelection: (trackIds: readonly string[]) => void;
  clearSelection: () => void;
  setView: (view: ViewMode) => void;
  setOverlayMetric: (metric: OverlayMetric) => void;
  setFilters: (patch: Partial<LibraryFilters>) => void;
  resetFilters: () => void;
  togglePanel: (panel: PanelKey) => void;
  setPanelSize: (panel: PanelKey, size: number) => void;
  toggleSection: (id: string, open?: boolean) => void;
  moveNode: (nodeId: string, x: number, y: number) => void;
  reorderSet: (from: number, to: number) => void;
  addTrackToSet: (trackId: string, position?: number) => void;
  removeSetItem: (itemId: string) => void;
  /**
   * Moves where a set item comes in and goes out, in its song's own time.
   * False when that would change nothing, or when it could not and has said why.
   */
  trimSetItem: (itemId: string, points: TrimPoints) => boolean;
  addTrackToGraph: (trackId: string, x: number, y: number) => void;
  /**
   * Places several tracks as ONE undoable step and one request.
   *
   * Tracks already on the canvas are skipped and reported, not moved. The
   * placed tracks become the canvas selection, so the block can be dragged
   * straight away and is easy to find.
   */
  addTracksToGraph: (placements: readonly TrackPlacement[]) => PlaceTracksOutcome;
  /**
   * Draws a transition between two tracks.
   *
   * Returns why it refused, or null when it went ahead — the canvas needs to
   * say something specific when a drag lands somewhere it cannot go, and a
   * silent no-op reads as a broken gesture.
   */
  createTransition: (
    sourceTrackId: string,
    targetTrackId: string,
    technique: TransitionTechnique,
  ) => string | null;
  removeTransition: (transitionId: string) => void;
  updateTransition: (transitionId: string, patch: Partial<WorkspaceTransition>) => void;
  /**
   * Removes a node from the canvas. Its transitions go with it.
   *
   * `title` is only for the message; the store does not otherwise know or care
   * what the track is called.
   */
  removeNode: (nodeId: string, title?: string | null) => void;
  /**
   * Steps back one edit.
   *
   * Returns why it refused, or null when it went ahead — the same convention
   * `createTransition` uses. The store announces the refusal itself, so
   * callers must not announce the returned string again.
   */
  undo: () => string | null;
  redo: () => string | null;
  /**
   * Runs `mutate` as ONE undoable step.
   *
   * Exact grouping, not a time heuristic: the canvas calls `moveNode` once per
   * node inside a synchronous loop, and a four-node marquee drag must be one
   * Cmd-Z rather than four. Nested calls join the outermost batch.
   */
  batchEdit: (label: string, mutate: () => void) => void;
  /**
   * Reports something that happened. Fades after `MESSAGE_TTL_MS`.
   *
   * `null` clears every transient message and leaves failures standing.
   */
  announce: (message: string | null) => void;
  /**
   * Reports a failure. Never fades; cleared only by `dismissMessage`.
   *
   * Split from `announce` because the visible surface has to distinguish the
   * two: an informational message may fade on its own, while a failure has to
   * stay until it is read and carry a word rather than only a colour.
   */
  announceFailure: (message: string) => void;
  /**
   * Offers a one-step recovery.
   *
   * Replaces any standing offer — a superseded offer is dropped, not queued,
   * because its closure describes a workspace that has since moved. Multi-step
   * recovery is `undo`, not this.
   */
  offerUndo: (offer: {
    message: string;
    run: () => void;
    /** Default "Undo". */
    label?: string;
    /** Default "info". Use "failure" when the offer accompanies a failed write. */
    tone?: StatusTone;
  }) => void;
  /** Clears the slot, runs the offer, then announces `${label}: done`. */
  takeUndo: () => void;
  /** Clears the standing offer without running it. */
  dismissUndo: () => void;
  /** Removes one message by id. The only way a failure leaves the screen. */
  dismissMessage: (id: number) => void;
  setBoothOpen: (open: boolean) => void;
  /**
   * Opens another set of this workspace.
   *
   * A plain action so any surface can call it — the switcher today, a command
   * palette later. Resolves true once that set is on screen, false when it was
   * refused, failed (the store has said why), or was superseded by a later
   * switch. Waits for the current set's writes and any undo or redo still in
   * flight first, because their responses would otherwise land on the wrong
   * set's timeline.
   */
  switchSet: (setId: string) => Promise<boolean>;
  /**
   * Creates an empty set and opens it. Resolves the new set's id, or null when
   * it could not be created. The id is returned even if a later switch
   * overtook the open — the set exists either way.
   */
  createSet: (name: string) => Promise<string | null>;
  /**
   * Renames the open set. Applied once the server agrees, not optimistically:
   * the name is what the DJ reads to know which set they are editing, so it
   * never shows one the server does not have.
   */
  renameSet: (name: string) => Promise<boolean>;
  /**
   * Deletes a set. When it is the open one, the newest set left opens in its
   * place, or the workspace is left with none.
   *
   * Not an undo step and not optimistic. The server drops the versions
   * published from the set along with it and nothing here could put those
   * back, so the set stays on screen until the server has agreed it is gone.
   * Resolves true once it is; a set another window already deleted counts.
   * Callers confirm first — this does not ask.
   */
  deleteSet: (setId: string) => Promise<boolean>;
  /**
   * Rates a track's energy, 1–5, or clears the rating with null.
   *
   * Optimistic, unlike `renameSet`: the dots, the waveform tint and the set's
   * energy curve are the feedback for the click, so they move with it. A
   * refused write puts back the last rating the server confirmed and says so.
   *
   * Not an undo step. History holds edits to the plan — nodes, transitions,
   * the set — and deliberately not `tracks`. A rating is one click to change
   * back, on the control that made it.
   */
  setTrackEnergy: (trackId: string, energy: number | null) => void;
}

/* ------------------------------------------------------------ persistence -- */

const STORAGE_KEY = "flowgraph.workspace.v4";

interface Persisted {
  panels?: Record<string, PanelState>;
  openSections?: Record<string, boolean>;
  overlayMetric?: OverlayMetric;
  view?: ViewMode;
}

function clampSize(panel: PanelKey, size: number): number {
  const { min, max } = PANEL_LIMITS[panel];
  return Math.max(min, Math.min(max, Math.round(size)));
}

const DEFAULT_PANELS: Record<PanelKey, PanelState> = {
  library: { visible: true, size: PANEL_LIMITS.library.initial },
  inspector: { visible: true, size: PANEL_LIMITS.inspector.initial },
  timeline: { visible: true, size: PANEL_LIMITS.timeline.initial },
};

/**
 * Reads persisted layout.
 *
 * Every field is validated rather than trusted: `localStorage` is user-writable
 * and survives across deploys, so a stale or hand-edited entry must not be able
 * to render the workspace with a 4px library or a panel key that no longer
 * exists.
 */
function loadPersisted(): {
  panels: Record<PanelKey, PanelState>;
  openSections: Record<string, boolean>;
  overlayMetric: OverlayMetric;
  view: ViewMode;
} {
  const fallback = {
    panels: DEFAULT_PANELS,
    openSections: {} as Record<string, boolean>,
    overlayMetric: "energy" as OverlayMetric,
    view: "graph" as ViewMode,
  };

  if (typeof localStorage === "undefined") return fallback;

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Persisted;

    const panels = { ...DEFAULT_PANELS };
    for (const key of Object.keys(DEFAULT_PANELS) as PanelKey[]) {
      const stored = parsed.panels?.[key];
      if (!stored) continue;
      panels[key] = {
        visible: typeof stored.visible === "boolean" ? stored.visible : true,
        size:
          typeof stored.size === "number" && Number.isFinite(stored.size)
            ? clampSize(key, stored.size)
            : PANEL_LIMITS[key].initial,
      };
    }

    const metric = parsed.overlayMetric;
    const view = parsed.view;
    return {
      panels,
      openSections:
        parsed.openSections && typeof parsed.openSections === "object"
          ? parsed.openSections
          : {},
      overlayMetric:
        metric === "energy" || metric === "bpm" || metric === "key" ? metric : "energy",
      // Which of the three views was showing. A reload is not a decision to
      // go back to the graph, so it comes back where the DJ left it.
      view: view === "graph" || view === "timeline" || view === "list" ? view : "graph",
    };
  } catch {
    // A corrupt entry is not worth surfacing — the defaults are correct and
    // the next write repairs it.
    return fallback;
  }
}

function persist(state: WorkspaceState): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        panels: state.panels,
        openSections: state.openSections,
        overlayMetric: state.overlayMetric,
        view: state.view,
      } satisfies Persisted),
    );
  } catch {
    // Private browsing and quota exhaustion both throw here. Layout
    // preferences are not worth breaking the app over.
  }
}

/* ------------------------------------------------------- reading again -- */

/**
 * Later reads of what the page load read.
 *
 * The graph and the library are read again when the DJ comes back to the
 * browser tab, because another tab may have changed them. The answer describes
 * the server at some moment while the read was open, so it can be older than
 * what is on screen, and it must never win over an edit made here.
 *
 * - **The set is not read again.** It, its undo history and the selection are
 *   this store's from the moment the workspace opens.
 * - **The library** is folded in track by track (`replaceTracks`). The energy
 *   rating is the one thing about a track that is edited here, so a rating
 *   given since the read began, or still being saved, is kept.
 * - **The graph** is taken whole or not at all (`refreshGraph`). It is not
 *   taken while any edit to it is queued or on its way, nor when one has been
 *   sent or answered since the read began. Working out which rows such a read
 *   is right about would be guesswork, and nothing is lost by leaving it: the
 *   next return to the tab reads again. It is also left while there is a graph
 *   edit to undo or redo, because a history step puts back the whole graph as
 *   it was and would take the other window's work with it. A layout saved over
 *   a change nobody here has seen is refused by the server, and `reloadGraph`
 *   says so.
 *
 * `moment` counts edits and reads so that two of them can be put in order. It
 * is not a time: a clock can tie, or be set back.
 */
let moment = 0;

function tick(): number {
  moment += 1;
  return moment;
}

/** Reads something, and says when the read began. */
export async function timedRead<T>(
  read: () => Promise<T>,
): Promise<{ readonly startedAt: number; readonly data: T }> {
  const startedAt = tick();
  return { startedAt, data: await read() };
}

/** When the graph and the library on screen were read. */
let graphReadAt = 0;
let libraryReadAt = 0;

/** When a graph edit was last sent or answered, and how many are open. */
let graphEditedAt = 0;
let graphWritesOpen = 0;

/** When each track's energy was last changed here. */
const energyEditedAt = new Map<string, number>();

/**
 * A request that edits the graph. Every one goes through here rather than
 * being counted where it is sent, so that none can be forgotten.
 */
function graphWrite<Args extends unknown[], Answer>(
  send: (...args: Args) => Promise<Answer>,
): (...args: Args) => Promise<Answer> {
  return async (...args) => {
    graphWritesOpen += 1;
    graphEditedAt = tick();
    try {
      return await send(...args);
    } finally {
      graphWritesOpen -= 1;
      graphEditedAt = tick();
    }
  };
}

const addNodeRequest = graphWrite(addNode);
const addNodesRequest = graphWrite(addNodes);
const removeNodeRequest = graphWrite(removeNode);
const removeNodesRequest = graphWrite(removeNodes);
const saveLayoutRequest = graphWrite(saveLayout);
const createTransitionRequest = graphWrite(createTransition);
const updateTransitionRequest = graphWrite(updateTransition);
const deleteTransitionRequest = graphWrite(deleteTransition);

/** True while an edit to the graph is queued or on its way. */
function isGraphBusy(): boolean {
  return (
    graphWritesOpen > 0 ||
    pendingPositions.size > 0 ||
    pendingTransitionEdits.size > 0 ||
    stepInFlight !== null
  );
}

const editsGraph = ({ before, after }: HistoryEntry): boolean =>
  before.nodes !== after.nodes || before.transitions !== after.transitions;

/** Whether two rows say the same. Fields are single values or lists of them. */
function sameRow<Row extends object>(a: Row, b: Row): boolean {
  if (a === b) return true;
  const other = b as Record<string, unknown>;
  const fields = Object.entries(a);
  return (
    fields.length === Object.keys(b).length &&
    fields.every(([name, value]) => {
      const theirs = other[name];
      return Array.isArray(value) && Array.isArray(theirs)
        ? value.length === theirs.length && value.every((entry, index) => entry === theirs[index])
        : value === theirs;
    })
  );
}

/**
 * Newly read rows, with those that say nothing new left as the objects they
 * were: a component holding one is then not drawn again. `held` itself when
 * nothing changed at all. `carry` brings over what the server does not store.
 */
function takeRows<Row extends { readonly id: string }>(
  held: readonly Row[],
  read: readonly Row[],
  carry: (row: Row, here: Row) => Row = (row) => row,
): readonly Row[] {
  const byId = new Map(held.map((row) => [row.id, row]));
  const next = read.map((row) => {
    const here = byId.get(row.id);
    if (here === undefined) return row;
    const carried = carry(row, here);
    return sameRow(carried, here) ? here : carried;
  });
  const isSame = next.length === held.length && next.every((row, index) => row === held[index]);
  return isSame ? held : next;
}

/**
 * The transitions there are, after a read of the graph.
 *
 * The read lists only those between two songs that are both on its canvas. It
 * says nothing about the others, which the server has all the same and a set
 * can use, so they stay as they are here.
 */
function transitionsAfter(
  read: AdaptedGraph,
  held: readonly WorkspaceTransition[],
): readonly WorkspaceTransition[] {
  const placed = new Set(read.nodes.map((node) => node.trackId));
  const isListed = (tx: WorkspaceTransition) =>
    placed.has(tx.sourceTrackId) && placed.has(tx.targetTrackId);
  return [...read.transitions, ...held.filter((tx) => !isListed(tx))];
}

/* ------------------------------------------------------- server writes -- */

/**
 * Layout persistence.
 *
 * A drag produces a position change per frame and a settling change on
 * release; the canvas already filters to the settling one, but dragging four
 * nodes in quick succession still produces four writes against a version token
 * that each write increments. Batching them into one debounced request is what
 * the bounded `positions` array in `updateLayoutSchema` is for (§6.3, §9.8).
 *
 * The queue lives at module scope rather than in the store because it is
 * transport state, not workspace state: nothing renders it, and putting it in
 * the store would make every queued position a re-render.
 */
const LAYOUT_DEBOUNCE_MS = 600;

const pendingPositions = new Map<string, NodePosition>();
let layoutTimer: ReturnType<typeof setTimeout> | null = null;
let layoutInFlight = false;

/** Optimistic ids for nodes the server has not acknowledged yet. */
const TEMP_NODE_PREFIX = "pending-";
export const isTempId = (id: string) => id.startsWith(TEMP_NODE_PREFIX);

/**
 * Optimistic ids for transitions in flight.
 *
 * A plain counter rather than a timestamp or a random value: the id only has
 * to be unique within this session, and a deterministic one keeps a store
 * snapshot comparable across reloads while debugging.
 */
const TEMP_TRANSITION_PREFIX = "pending-tx-";
let tempTransitionSeq = 0;

/**
 * Temporary ids the user removed before their create came back.
 *
 * A node or transition removed while its POST is still open cannot be deleted
 * — there is no server id yet — and returning early left the row behind as an
 * orphan the client no longer references. The create's own success handler
 * checks this set and deletes what it just made, which is the only place that
 * knows the real id.
 */
const cancelledTempIds = new Set<string>();

function scheduleLayoutFlush(): void {
  if (layoutTimer !== null) clearTimeout(layoutTimer);
  layoutTimer = setTimeout(() => {
    layoutTimer = null;
    void flushLayout();
  }, LAYOUT_DEBOUNCE_MS);
}

async function flushLayout(): Promise<void> {
  // Serialised deliberately. Two concurrent PATCHes would carry the same
  // `expectedVersion`, and the second would 409 against a version its own
  // sibling had just bumped — a self-inflicted conflict.
  if (layoutInFlight) {
    scheduleLayoutFlush();
    return;
  }

  const state = useWorkspace.getState();
  const graphId = state.graphId;
  if (state.source !== "live" || graphId === null || pendingPositions.size === 0) return;

  const batch = [...pendingPositions.values()];
  pendingPositions.clear();
  layoutInFlight = true;
  useWorkspace.setState({ saveState: "saving" });

  try {
    const version = await saveLayoutRequest(graphId, state.graphVersion, batch);
    useWorkspace.setState((current) => ({
      graphVersion: version,
      // Another move may have been queued while this request was open; saying
      // "saved" then would describe the request rather than the workspace.
      saveState: pendingPositions.size > 0 ? "unsaved" : current.saveState === "saving" ? "saved" : current.saveState,
    }));
  } catch (error) {
    if (error instanceof GraphConflictError) {
      // The version moved under us, so these positions were computed against a
      // graph that no longer exists. Reloading is the recovery the plan asks
      // for; replaying them would be the clobber it forbids.
      await reloadGraph(graphId, "The graph changed in another window — reloaded.");
    } else {
      // Keep the positions so the next flush retries them rather than losing
      // the drag silently.
      for (const position of batch) {
        if (!pendingPositions.has(position.id)) pendingPositions.set(position.id, position);
      }
      useWorkspace.setState({ saveState: "unsaved" });
      useWorkspace
        .getState()
        .announceFailure(error instanceof Error ? error.message : "Could not save the layout.");
    }
  } finally {
    layoutInFlight = false;
    if (pendingPositions.size > 0) scheduleLayoutFlush();
  }
}

async function reloadGraph(graphId: string, message: string): Promise<void> {
  try {
    const detail = adaptGraph(await getGraph(graphId));
    pendingPositions.clear();
    // Read before the stacks are emptied: losing history the DJ could have
    // used is not chatter, and a message that fades would hide it.
    const before = useWorkspace.getState();
    const hadHistory = before.past.length > 0 || before.future.length > 0;
    queuedSteps.length = 0;
    graphReadAt = tick();
    useWorkspace.setState((current) => ({
      graphId: detail.graphId,
      graphVersion: detail.graphVersion,
      nodes: detail.nodes,
      transitions: transitionsAfter(detail, current.transitions),
      tracks: mergeTracks(current.tracks, detail.nodeTracks),
      saveState: "saved",
      // The reloaded graph is the truth. Every snapshot on either stack —
      // and any standing offer — describes the workspace this one replaced,
      // so replaying one would reinstate rows the other window deleted.
      past: [],
      future: [],
      undoOffer: null,
    }));
    if (hadHistory) {
      useWorkspace
        .getState()
        .announceFailure(`${message} Undo history was cleared — it described the graph before that change.`);
    } else {
      useWorkspace.getState().announce(message);
    }
  } catch (error) {
    useWorkspace.setState({ saveState: "unsaved" });
    useWorkspace
      .getState()
      .announceFailure(error instanceof Error ? error.message : "Could not reload the graph.");
  }
}

/**
 * Pending transition refinements, coalesced per transition — plan §8.3.
 *
 * Debounced for the same reason the layout batch is: `bars` is a number
 * input, so typing "32" is two changes and holding a stepper is many, and a
 * PATCH per keystroke would be both wasteful and racy. Several edits to one
 * transition merge into a single request carrying the latest value of each
 * field, which also means changing technique and then bars costs one round
 * trip rather than two.
 *
 * `rollback` holds the values as they were before the *first* queued edit,
 * not the previous one. If a merged patch is rejected the whole burst has to
 * come back, and undoing only the last keystroke would leave the row showing
 * something the user never typed and the server never stored.
 */
const TRANSITION_PATCH_DEBOUNCE_MS = 500;

interface TransitionPatch {
  technique?: TransitionTechnique;
  bars?: number | null;
  notes?: string | null;
}

/**
 * Applies a wire patch to a workspace row.
 *
 * Field by field rather than a spread: under `exactOptionalPropertyTypes` a
 * spread of optional keys writes `undefined` over values that are not
 * optional here. It also has to translate — `notes` is nullable on the wire
 * and always a string in the workspace, where null means "no note", not "the
 * note is missing".
 */
function applyTransitionPatch(
  tx: WorkspaceTransition,
  patch: TransitionPatch,
): WorkspaceTransition {
  return {
    ...tx,
    ...(patch.technique !== undefined ? { technique: patch.technique } : {}),
    ...(patch.bars !== undefined ? { bars: patch.bars } : {}),
    ...(patch.notes !== undefined ? { notes: patch.notes ?? "" } : {}),
  };
}

interface PendingTransitionEdit {
  patch: TransitionPatch;
  rollback: Partial<WorkspaceTransition>;
  timer: ReturnType<typeof setTimeout> | null;
}

const pendingTransitionEdits = new Map<string, PendingTransitionEdit>();
const transitionPatchesInFlight = new Set<string>();

/** The fields this endpoint can persist. Anything else is presentation-only. */
const PATCHABLE: readonly (keyof TransitionPatch)[] = ["technique", "bars", "notes"];

function queueTransitionPatch(
  transitionId: string,
  patch: Partial<WorkspaceTransition>,
  before: WorkspaceTransition,
): void {
  const existing = pendingTransitionEdits.get(transitionId);
  const entry: PendingTransitionEdit = existing ?? { patch: {}, rollback: {}, timer: null };

  for (const field of PATCHABLE) {
    if (!(field in patch)) continue;
    // First edit of this field in the burst owns the rollback value.
    if (!(field in entry.rollback)) {
      Object.assign(entry.rollback, { [field]: before[field] });
    }
    Object.assign(entry.patch, { [field]: patch[field] });
  }

  if (Object.keys(entry.patch).length === 0) return;
  pendingTransitionEdits.set(transitionId, entry);

  // A transition whose create is still open has no server id to patch. The
  // create's success handler flushes the queue once it knows the real id.
  if (transitionId.startsWith(TEMP_TRANSITION_PREFIX)) return;

  if (entry.timer !== null) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    entry.timer = null;
    void flushTransitionPatch(transitionId);
  }, TRANSITION_PATCH_DEBOUNCE_MS);
}

async function flushTransitionPatch(transitionId: string): Promise<void> {
  const entry = pendingTransitionEdits.get(transitionId);
  if (!entry) return;

  // Serialized per transition: two overlapping PATCHes on one row can be
  // applied out of order, and the loser would silently win.
  if (transitionPatchesInFlight.has(transitionId)) {
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void flushTransitionPatch(transitionId);
    }, TRANSITION_PATCH_DEBOUNCE_MS);
    return;
  }

  pendingTransitionEdits.delete(transitionId);
  transitionPatchesInFlight.add(transitionId);
  useWorkspace.setState({ saveState: "saving" });

  try {
    const updated = adaptTransition(await updateTransitionRequest(transitionId, entry.patch));
    useWorkspace.setState((state) => ({
      transitions: state.transitions.map((tx) =>
        tx.id === transitionId
          ? {
              ...tx,
              // Named field by field rather than spreading the whole adapted
              // row. `adaptTransition` fills the columns the API does not have
              // — cue bindings, FX — with nulls and empties, so a wholesale
              // spread would not "keep" them, it would erase them.
              technique: updated.technique,
              bars: updated.bars,
              notes: updated.notes,
              // Conditional because `tags` is optional here: writing an
              // explicit `undefined` over it is a different thing from
              // leaving it alone, and only one of them typechecks.
              ...(updated.tags !== undefined ? { tags: updated.tags } : {}),
            }
          : tx,
      ),
      saveState: "saved",
    }));
  } catch (error) {
    useWorkspace.setState((state) => ({
      transitions: state.transitions.map((tx) =>
        tx.id === transitionId ? { ...tx, ...entry.rollback } : tx,
      ),
      saveState: "saved",
    }));
    useWorkspace
      .getState()
      .announceFailure(
        error instanceof Error ? error.message : "Could not save that transition.",
      );
  } finally {
    transitionPatchesInFlight.delete(transitionId);
  }
}

/** Forgets a queued refinement, for a transition that is being removed. */
function discardTransitionPatch(transitionId: string): void {
  const entry = pendingTransitionEdits.get(transitionId);
  if (entry?.timer != null) clearTimeout(entry.timer);
  pendingTransitionEdits.delete(transitionId);
}

/**
 * Moves a draft's queued edits onto the id the server just assigned.
 *
 * Without this, refining a transition in the moment between drawing it and
 * the create returning would apply on screen and never be sent — the swap
 * replaces the draft row wholesale.
 */
function rekeyTransitionPatch(tempId: string, realId: string): void {
  const entry = pendingTransitionEdits.get(tempId);
  if (!entry) return;
  pendingTransitionEdits.delete(tempId);
  pendingTransitionEdits.set(realId, { ...entry, timer: null });
  void flushTransitionPatch(realId);
}

/* --------------------------------------------------------- status channel -- */

/**
 * Ids for messages and offers alike.
 *
 * One counter for both, so the live region can compare a message against an
 * offer and speak whichever arrived last. It also means a repeated message
 * mints a fresh id, which is what makes the region speak the same sentence
 * twice — a live region only announces when its content *changes*.
 */
let messageSeq = 0;

function nextMessageId(): number {
  messageSeq += 1;
  return messageSeq;
}

/**
 * Appends a message, evicting the oldest *transient* entry when full.
 *
 * Transient first, deliberately: a burst of confirmations must never be able
 * to push a standing failure off the screen. Only when every entry is a
 * failure does the oldest failure go.
 */
function pushMessage(
  messages: readonly WorkspaceMessage[],
  entry: WorkspaceMessage,
): WorkspaceMessage[] {
  const next = [...messages, entry];
  while (next.length > MESSAGE_CAP) {
    const transient = next.findIndex((message) => message.transient);
    next.splice(transient === -1 ? 0 : transient, 1);
  }
  return next;
}

/* --------------------------------------------------------------- history -- */

/**
 * Undo/redo, as snapshots plus an op list.
 *
 * Two representations because they answer two different questions. The
 * snapshot is what the workspace looked like, and it restores every field —
 * including the ones the API has no column for, which is the only way `fx`,
 * `warnings` and cue bindings come back at all. The op list is what the
 * *server* has to be told, and it is data rather than closures so an entry
 * survives being re-pushed after a failed revert and so a test can assert
 * what an undo will send.
 *
 * What is not exact, stated plainly: node and set-item ids change across a
 * remove and an undo, because there is no un-delete — the op re-creates the
 * row and the reconciliation below swaps the new id in. A re-created
 * transition takes the server's freshly computed score, which is
 * deterministic over the same pair and technique. `fx`, `warnings`, the cue
 * bindings, `origin`, `provenance` and `tags` have no PATCH columns, so they
 * are restored locally only — identical fidelity to how they are set in the
 * first place.
 */
let historySeq = 0;

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function slicesOf(state: WorkspaceState): EditableSlices {
  return { nodes: state.nodes, transitions: state.transitions, set: state.set };
}

/**
 * A track's title, for an entry label.
 *
 * The control has to name its target — "Undo" alone, reached by keyboard with
 * no surrounding context, does not say what is about to change. The fallback
 * matches `removeNode`'s, so a track the library has not loaded yet still
 * produces a sentence.
 */
function titleOf(state: WorkspaceState, trackId: string): string {
  return state.tracks.find((track) => track.id === trackId)?.title ?? "that track";
}

function sameEdge(a: TransitionIdentity, b: TransitionIdentity): boolean {
  return (
    a.sourceTrackId === b.sourceTrackId &&
    a.targetTrackId === b.targetTrackId &&
    a.technique === b.technique
  );
}

/**
 * A transition's identity.
 *
 * The cast is the one place the workspace's loose `technique: string` meets
 * the contract's closed set. Every row reaching here came from the API or
 * from `createTransition`, both of which are already constrained to it.
 */
function edgeOf(tx: {
  sourceTrackId: string;
  targetTrackId: string;
  technique: string;
}): TransitionIdentity {
  return {
    sourceTrackId: tx.sourceTrackId,
    targetTrackId: tx.targetTrackId,
    technique: tx.technique as TransitionTechnique,
  };
}

/** Which occurrence of its own track the item at `index` is. */
function slotAt(items: readonly WorkspaceSetItem[], index: number): SetItemSlot {
  const item = items[index];
  if (item === undefined) return { trackId: "", occurrence: 0 };
  let occurrence = 0;
  for (let i = 0; i < index; i += 1) {
    if (items[i]?.trackId === item.trackId) occurrence += 1;
  }
  return { trackId: item.trackId, occurrence };
}

interface PendingEdit {
  readonly kind: EditKind;
  readonly label: string;
  readonly before: EditableSlices;
  readonly revert: readonly EditOp[];
  readonly reapply: readonly EditOp[];
}

/**
 * The open `batchEdit`, if one is running.
 *
 * Module scope rather than store state: nothing renders it, and a re-render
 * per member of a marquee drag is exactly what the batch exists to avoid.
 */
let openBatch: {
  readonly label: string;
  readonly before: EditableSlices;
  readonly revert: EditOp[];
  readonly reapply: EditOp[];
} | null = null;

/**
 * Merges a refinement into the entry before it, or returns null.
 *
 * Only refinements coalesce, and only of the same transition inside
 * `HISTORY_COALESCE_MS`: typing "32" into a bar count is two changes and
 * holding a stepper is many, and one Cmd-Z has to take all of them back.
 * "The same transition" is checked through the edges rather than an id
 * because changing the technique changes the identity — the edge this edit
 * started from is the edge the previous one ended on.
 */
function coalesceRefinement(
  previous: HistoryEntry,
  entry: HistoryEntry,
): HistoryEntry | null {
  if (entry.at - previous.at > HISTORY_COALESCE_MS) return null;
  if (previous.kind !== "refine-transition" || entry.kind !== "refine-transition") {
    return coalesceTrim(previous, entry) ?? coalesceEffect(previous, entry);
  }

  const previousRevert = previous.revert[0];
  const previousReapply = previous.reapply[0];
  const entryRevert = entry.revert[0];
  const entryReapply = entry.reapply[0];
  // An edit the API cannot express carries no ops, and two of those are not
  // "the same transition" — they are two snapshots that happen to be adjacent.
  if (previousRevert === undefined || previousRevert.op !== "patchTransition") return null;
  if (previousReapply === undefined || previousReapply.op !== "patchTransition") return null;
  if (entryRevert === undefined || entryRevert.op !== "patchTransition") return null;
  if (entryReapply === undefined || entryReapply.op !== "patchTransition") return null;
  if (!sameEdge(previousRevert.edge, entryReapply.edge)) return null;

  return {
    ...previous,
    label: entry.label,
    after: entry.after,
    at: entry.at,
    revert: [
      {
        op: "patchTransition",
        edge: entryRevert.edge,
        // The *first* edit of a field owns the rollback value, for the same
        // reason `queueTransitionPatch` does it: rolling back only the last
        // keystroke leaves a value the user never typed.
        patch: { ...entryRevert.patch, ...previousRevert.patch },
      },
    ],
    reapply: [
      {
        op: "patchTransition",
        edge: previousReapply.edge,
        patch: { ...previousReapply.patch, ...entryReapply.patch },
      },
    ],
  };
}

/**
 * The same for a trim: a held key moves a point beat by beat, and one Cmd-Z
 * puts it back. The in point and the out point are two edits, however soon one
 * follows the other.
 */
function coalesceTrim(previous: HistoryEntry, entry: HistoryEntry): HistoryEntry | null {
  const [firstBack, lastBack] = [previous.revert[0], entry.revert[0]];
  const [first, last] = [previous.reapply[0], entry.reapply[0]];
  if (firstBack?.op !== "trimSetItem" || lastBack?.op !== "trimSetItem") return null;
  if (first?.op !== "trimSetItem" || last?.op !== "trimSetItem") return null;
  if (first.slot.trackId !== last.slot.trackId || first.slot.occurrence !== last.slot.occurrence) {
    return null;
  }
  if (movedPoints(firstBack.trim, first.trim) !== movedPoints(lastBack.trim, last.trim)) return null;
  return { ...previous, after: entry.after, at: entry.at, reapply: [last] };
}

/** Which of the two points differ, as one word to compare. */
function movedPoints(a: TrimPoints, b: TrimPoints): string {
  return `${a.inSeconds === b.inSeconds ? "" : "in"}${a.outSeconds === b.outSeconds ? "" : "out"}`;
}

/**
 * The same for an effect clip: a held arrow key nudges it many times, and one
 * Cmd-Z takes it back to where it was. Only the same edit to the same clip,
 * and never one that added or removed it. Two of its settings are two edits,
 * however soon one follows the other.
 */
function coalesceEffect(previous: HistoryEntry, entry: HistoryEntry): HistoryEntry | null {
  if (previous.kind !== entry.kind) return null;
  const first = previous.reapply[0];
  const last = entry.reapply[0];
  if (first?.op !== "changeEffect" || last?.op !== "changeEffect") return null;
  if (first.effectId !== last.effectId) return null;
  if (first.from === null || first.to === null || last.to === null) return null;
  if (changedSettings(first) !== changedSettings(last)) return null;

  const op: EffectOp = { ...first, to: last.to };
  return {
    ...previous,
    label: entry.label,
    after: entry.after,
    at: entry.at,
    revert: [inverseEffect(op)],
    reapply: [op],
  };
}

/** The names of the settings an op changes, as one string to compare. */
function changedSettings({ from, to }: EffectOp): string {
  const before: Record<string, unknown> = { ...from?.params };
  return Object.entries({ ...to?.params })
    .filter(([name, value]) => before[name] !== value)
    .map(([name]) => name)
    .join();
}

const inverseEffect = (op: EffectOp): EffectOp => ({ ...op, from: op.to, to: op.from });

/**
 * Commits one entry. Returns its id.
 *
 * Clearing `undoOffer` here is what makes the toast's Undo and Cmd-Z the same
 * operation rather than two that can point at different edits. A tool change
 * or a rail toggle pushes nothing, so the offer survives those — which is the
 * whole point of splitting the two channels.
 */
function commitHistory(edit: PendingEdit): number {
  historySeq += 1;
  const state = useWorkspace.getState();
  const entry: HistoryEntry = {
    id: historySeq,
    kind: edit.kind,
    label: edit.label,
    before: edit.before,
    after: slicesOf(state),
    revert: edit.revert,
    reapply: edit.reapply,
    at: nowMs(),
  };

  const previous = state.past[state.past.length - 1];
  const merged = previous === undefined ? null : coalesceRefinement(previous, entry);
  const past = merged
    ? [...state.past.slice(0, -1), merged]
    : [...state.past, entry].slice(-HISTORY_LIMIT);

  useWorkspace.setState({ past, future: [], undoOffer: null });
  return merged ? merged.id : entry.id;
}

/** Records an edit, or folds it into the open batch. */
function pushHistory(edit: PendingEdit): number | null {
  if (openBatch !== null) {
    openBatch.revert.push(...edit.revert);
    openBatch.reapply.push(...edit.reapply);
    return null;
  }
  return commitHistory(edit);
}

/**
 * Rewrites one row id everywhere the history holds it.
 *
 * A snapshot captured while a create was still open holds that row's
 * temporary id, and the server's id arrives afterwards. Restoring such a
 * snapshot unchanged would put a dead id back on a row the server knows by
 * another one, and every later edit to it would refuse as "still saving".
 * The ops resolve by natural key — track id, edge identity, set slot — and
 * this is what keeps the snapshots beside them honest.
 */
function rekeyHistory(previousId: string, nextId: string): void {
  if (previousId === nextId) return;

  const rewrite = (slices: EditableSlices): EditableSlices => {
    const nodes = slices.nodes.some((node) => node.id === previousId)
      ? slices.nodes.map((node) => (node.id === previousId ? { ...node, id: nextId } : node))
      : slices.nodes;
    const transitions = slices.transitions.some((tx) => tx.id === previousId)
      ? slices.transitions.map((tx) => (tx.id === previousId ? { ...tx, id: nextId } : tx))
      : slices.transitions;
    const set = slices.set.items.some((item) => item.id === previousId)
      ? {
          ...slices.set,
          items: slices.set.items.map((item) =>
            item.id === previousId ? { ...item, id: nextId } : item,
          ),
        }
      : slices.set;
    // Identity preserved when nothing matched, so an unrelated create does
    // not invalidate every snapshot reference in the stacks.
    return nodes === slices.nodes && transitions === slices.transitions && set === slices.set
      ? slices
      : { nodes, transitions, set };
  };

  const walk = (entries: readonly HistoryEntry[]): readonly HistoryEntry[] => {
    let changed = false;
    const next = entries.map((entry) => {
      const before = rewrite(entry.before);
      const after = rewrite(entry.after);
      if (before === entry.before && after === entry.after) return entry;
      changed = true;
      return { ...entry, before, after };
    });
    return changed ? next : entries;
  };

  useWorkspace.setState((state) => {
    const past = walk(state.past);
    const future = walk(state.future);
    return past === state.past && future === state.future ? {} : { past, future };
  });
}

/** Drops one entry, for a recovery that has already been taken another way. */
export function forgetHistoryEntry(id: number | null): void {
  if (id === null) return;
  useWorkspace.setState((state) => ({
    past: state.past.filter((entry) => entry.id !== id),
    future: state.future.filter((entry) => entry.id !== id),
  }));
}

/* ------------------------------------------------------ effects' history -- */

/**
 * The effect clips' half of a history step.
 *
 * The clips live in `state/set-effects.ts`, not here: they are edited at the
 * rate of a drag, and nothing that draws the graph should render for that.
 * That store needs this one, so it cannot be imported back. It hands these
 * over when it loads instead, and one undo covers both.
 */
export interface EffectHistory {
  /** Shows what an op leads to, at once. */
  readonly show: (op: EffectOp) => void;
  /**
   * Sends what `show` did. Rejects when the server refuses, by which time the
   * clip is back to what the server has.
   */
  readonly send: (op: EffectOp) => Promise<void>;
  /**
   * An undo has brought a removed song back, as a new row: `previousId` is the
   * set item the server deleted, with its effects, and `itemId` its
   * replacement. Puts the effects back on it. Resolves to a warning when some
   * would not go back.
   */
  readonly restore: (previousId: string, itemId: string) => Promise<string | null>;
}

let effectHistory: EffectHistory | null = null;

/** Joins the effect clips to the undo stack. Called once, by their store. */
export function connectEffectHistory(effects: EffectHistory): void {
  effectHistory = effects;
}

/**
 * Records an edit to an effect clip that is already on screen.
 *
 * Returns the entry's id for `forgetHistoryEntry`: a new one, or the previous
 * entry's when the edit was folded into it.
 */
export function recordEffectEdit(kind: EditKind, label: string, op: EffectOp): number | null {
  return pushHistory({
    kind,
    label,
    // Neither of the workspace's own slices changes, so either side will do.
    before: slicesOf(useWorkspace.getState()),
    revert: [inverseEffect(op)],
    reapply: [op],
  });
}

/* --------------------------------------------------- history: execution -- */

/** Refusals. The store announces these itself; callers must not repeat them. */
const REFUSE_PENDING = "That edit is still saving — try again in a moment.";
const REFUSE_NO_NODE = "That track is no longer on the canvas, so this cannot be undone.";
const REFUSE_NO_TRANSITION = "That transition no longer exists, so this cannot be undone.";
const REFUSE_NO_SET_ITEM = "That track is no longer in the set, so this cannot be undone.";
const REFUSE_NO_UNDO = "There is nothing to undo.";
const REFUSE_NO_REDO = "There is nothing to redo.";
const PARTIAL_TRANSITION = "Put the transition back, but could not restore its bar count.";

/**
 * A row a step is re-creating, as the workspace shows it while the request
 * is open.
 *
 * The snapshot being restored still carries the id the row had before it was
 * deleted — an id the server no longer knows. Left in place, a drag or a
 * refinement made during the round trip would be written against that dead
 * id. Staging swaps it for a temporary one, which every edit path already
 * treats as "still saving", and the step's own success handler swaps the
 * server's id in.
 */
interface Staged {
  readonly tempId: string;
  /** The id the snapshot held, so the stacks can be rekeyed too. */
  readonly staleId: string;
}

/** An `EditOp` with every live id already looked up. */
type ResolvedOp =
  | {
      readonly kind: "placeNode";
      readonly trackId: string;
      readonly x: number;
      readonly y: number;
      readonly staged: Staged | null;
    }
  | { readonly kind: "removeNode"; readonly nodeId: string }
  | {
      readonly kind: "placeNodes";
      readonly nodes: readonly TrackPlacement[];
      /** Aligned with `nodes`; null where the snapshot holds no row to stage. */
      readonly staged: readonly (Staged | null)[];
    }
  | { readonly kind: "removeNodes"; readonly nodeIds: readonly string[] }
  | { readonly kind: "moveNode"; readonly nodeId: string; readonly x: number; readonly y: number }
  | {
      readonly kind: "createTransition";
      readonly edge: TransitionIdentity;
      readonly bars: number | null;
      readonly notes: string;
      readonly staged: Staged | null;
    }
  | { readonly kind: "deleteTransition"; readonly transitionId: string }
  | {
      readonly kind: "patchTransition";
      readonly transitionId: string;
      readonly patch: { technique?: TransitionTechnique; bars?: number | null; notes?: string | null };
    }
  | {
      readonly kind: "addSetItem";
      readonly trackId: string;
      readonly position: number;
      readonly notes: string | null;
      readonly trim: TrimPoints;
      readonly staged: Staged | null;
    }
  | { readonly kind: "removeSetItem"; readonly itemId: string }
  | { readonly kind: "reorderSetItem"; readonly itemId: string; readonly toIndex: number }
  /** `from` is what the item was trimmed to before the step moved anything. */
  | { readonly kind: "trimSetItem"; readonly itemId: string; readonly from: TrimPoints }
  | { readonly kind: "changeEffect"; readonly op: EffectOp };

function findNodeByTrack(
  state: WorkspaceState,
  trackId: string,
): WorkspaceGraphNode | undefined {
  return state.nodes.find((node) => node.trackId === trackId);
}

function findTransitionByEdge(
  state: WorkspaceState,
  edge: TransitionIdentity,
): WorkspaceTransition | undefined {
  return state.transitions.find((tx) => sameEdge(edgeOf(tx), edge));
}

function findSetItemBySlot(
  state: WorkspaceState,
  slot: SetItemSlot,
): WorkspaceSetItem | undefined {
  let seen = 0;
  for (const item of state.set.items) {
    if (item.trackId !== slot.trackId) continue;
    if (seen === slot.occurrence) return item;
    seen += 1;
  }
  return undefined;
}

type Resolution =
  | { readonly ok: true; readonly plan: readonly ResolvedOp[] }
  | { readonly ok: false; readonly reason: string };

/**
 * Looks every op's target up *before* anything moves.
 *
 * An op that cannot be resolved aborts the whole step with the stacks
 * untouched, so a refused undo leaves the workspace exactly as it was. An op
 * whose target is still under a temporary id refuses too: there is no server
 * row to address yet, and waiting a moment is a better answer than entangling
 * undo with the optimistic-create reconciliation.
 */
function resolvePlan(state: WorkspaceState, ops: readonly EditOp[]): Resolution {
  const plan: ResolvedOp[] = [];

  for (const op of ops) {
    switch (op.op) {
      case "placeNode":
        plan.push({ kind: "placeNode", trackId: op.trackId, x: op.x, y: op.y, staged: null });
        break;

      case "placeNodes":
        plan.push({ kind: "placeNodes", nodes: op.nodes, staged: op.nodes.map(() => null) });
        break;

      case "removeNodes": {
        const nodeIds: string[] = [];
        for (const trackId of op.trackIds) {
          const node = findNodeByTrack(state, trackId);
          if (node === undefined) return { ok: false, reason: REFUSE_NO_NODE };
          if (isTempId(node.id)) return { ok: false, reason: REFUSE_PENDING };
          nodeIds.push(node.id);
        }
        plan.push({ kind: "removeNodes", nodeIds });
        break;
      }

      case "removeNode":
      case "moveNode": {
        const node = findNodeByTrack(state, op.trackId);
        if (node === undefined) return { ok: false, reason: REFUSE_NO_NODE };
        if (isTempId(node.id)) return { ok: false, reason: REFUSE_PENDING };
        plan.push(
          op.op === "removeNode"
            ? { kind: "removeNode", nodeId: node.id }
            : { kind: "moveNode", nodeId: node.id, x: op.x, y: op.y },
        );
        break;
      }

      case "createTransition":
        plan.push({
          kind: "createTransition",
          edge: op.edge,
          bars: op.bars,
          notes: op.notes,
          staged: null,
        });
        break;

      case "deleteTransition":
      case "patchTransition": {
        const tx = findTransitionByEdge(state, op.edge);
        if (tx === undefined) return { ok: false, reason: REFUSE_NO_TRANSITION };
        if (isTempId(tx.id)) return { ok: false, reason: REFUSE_PENDING };
        plan.push(
          op.op === "deleteTransition"
            ? { kind: "deleteTransition", transitionId: tx.id }
            : { kind: "patchTransition", transitionId: tx.id, patch: op.patch },
        );
        break;
      }

      case "addSetItem":
        plan.push({
          kind: "addSetItem",
          trackId: op.trackId,
          position: op.position,
          notes: op.notes,
          trim: op.trim,
          staged: null,
        });
        break;

      case "trimSetItem": {
        const item = findSetItemBySlot(state, op.slot);
        if (item === undefined) return { ok: false, reason: REFUSE_NO_SET_ITEM };
        if (isTempId(item.id)) return { ok: false, reason: REFUSE_PENDING };
        plan.push({ kind: "trimSetItem", itemId: item.id, from: trimOf(item) });
        break;
      }

      case "removeSetItem":
      case "reorderSetItem": {
        const item = findSetItemBySlot(state, op.slot);
        if (item === undefined) return { ok: false, reason: REFUSE_NO_SET_ITEM };
        if (isTempId(item.id)) return { ok: false, reason: REFUSE_PENDING };
        plan.push(
          op.op === "removeSetItem"
            ? { kind: "removeSetItem", itemId: item.id }
            : { kind: "reorderSetItem", itemId: item.id, toIndex: op.toIndex },
        );
        break;
      }

      // Its store knows the clip's row on the server, whatever that is by now.
      case "changeEffect":
        plan.push({ kind: "changeEffect", op });
        break;
    }
  }

  return { ok: true, plan };
}

/**
 * Gives every row a step re-creates a temporary id in the slices it restores.
 *
 * See `Staged`. Only the rows a create op will answer for are touched; the
 * rest of the snapshot is returned by reference.
 */
function stageCreates(
  plan: readonly ResolvedOp[],
  slices: EditableSlices,
): { plan: readonly ResolvedOp[]; slices: EditableSlices } {
  let { nodes, transitions, set } = slices;

  const staged = plan.map((op): ResolvedOp => {
    switch (op.kind) {
      case "placeNode": {
        const stale = nodes.find((node) => node.trackId === op.trackId);
        if (stale === undefined) return op;
        // The same temporary id `addTrackToGraph` mints, so a node is
        // "pending" under one spelling however it came to be pending.
        const tempId = `${TEMP_NODE_PREFIX}${op.trackId}`;
        nodes = nodes.map((node) => (node === stale ? { ...node, id: tempId } : node));
        return { ...op, staged: { tempId, staleId: stale.id } };
      }

      case "placeNodes": {
        const staged = op.nodes.map(({ trackId }): Staged | null => {
          const stale = nodes.find((node) => node.trackId === trackId);
          if (stale === undefined) return null;
          const tempId = `${TEMP_NODE_PREFIX}${trackId}`;
          nodes = nodes.map((node) => (node === stale ? { ...node, id: tempId } : node));
          return { tempId, staleId: stale.id };
        });
        return { ...op, staged };
      }

      case "createTransition": {
        const stale = transitions.find((tx) => sameEdge(edgeOf(tx), op.edge));
        if (stale === undefined) return op;
        tempTransitionSeq += 1;
        const tempId = `${TEMP_TRANSITION_PREFIX}${tempTransitionSeq}`;
        transitions = transitions.map((tx) => (tx === stale ? { ...tx, id: tempId } : tx));
        return { ...op, staged: { tempId, staleId: stale.id } };
      }

      case "addSetItem": {
        const stale = set.items[op.position];
        if (stale === undefined || stale.trackId !== op.trackId) return op;
        localItemSeq += 1;
        const tempId = `${TEMP_NODE_PREFIX}item-${op.trackId}-${localItemSeq}`;
        set = {
          ...set,
          items: set.items.map((item) => (item === stale ? { ...item, id: tempId } : item)),
        };
        return { ...op, staged: { tempId, staleId: stale.id } };
      }

      default:
        return op;
    }
  });

  return { plan: staged, slices: { nodes, transitions, set } };
}

/** Swaps the server's id in for a staged row, on both the workspace and the stacks. */
function settleStaged(staged: Staged, realId: string): void {
  rekeyHistory(staged.staleId, realId);
  // An edit made while the request was open was recorded under the
  // temporary id, so it is rewritten too.
  rekeyHistory(staged.tempId, realId);
}

function requireGraphId(): string {
  const graphId = useWorkspace.getState().graphId;
  if (graphId === null) throw new Error("This workspace has no graph to write to.");
  return graphId;
}

function requireSetId(): string {
  const setId = useWorkspace.getState().setId;
  if (setId === null) throw new Error("This workspace has no set to write to.");
  return setId;
}

/**
 * Swaps the server's ids in for a batch of optimistic nodes.
 *
 * `pending[i]` is the temporary row `created[i]` answers for, or null when
 * nothing local stands for it. The same three cases `addTrackToGraph` handles
 * for one node: removed while the request was open (delete what was just
 * made), dragged while it was open (keep the local position and queue it), or
 * simply landed.
 */
function adoptPlacedNodes(
  graphId: string,
  created: readonly WorkspaceGraphNode[],
  pending: readonly (Staged | { readonly tempId: string; readonly staleId: null } | null)[],
): void {
  const orphans: string[] = [];
  const adopted = new Map<string, WorkspaceGraphNode>();
  created.forEach((node, index) => {
    const temp = pending[index];
    if (temp === null || temp === undefined) return;
    if (cancelledTempIds.delete(temp.tempId)) orphans.push(node.id);
    else adopted.set(temp.tempId, node);
  });

  if (orphans.length > 0) {
    void removeNodesRequest(graphId, orphans).catch(() => {
      useWorkspace
        .getState()
        .announceFailure("Removed tracks may still be on the server. Reload to check.");
    });
  }
  if (adopted.size === 0) return;

  useWorkspace.setState((state) => ({
    nodes: state.nodes.map((node) => {
      const real = adopted.get(node.id);
      return real === undefined ? node : { ...real, x: node.x, y: node.y };
    }),
  }));

  created.forEach((node, index) => {
    const temp = pending[index];
    if (temp === null || temp === undefined || !adopted.has(temp.tempId)) return;
    if (temp.staleId !== null) rekeyHistory(temp.staleId, node.id);
    rekeyHistory(temp.tempId, node.id);
  });

  let moved = false;
  for (const real of adopted.values()) {
    const local = useWorkspace.getState().nodes.find((node) => node.id === real.id);
    if (local !== undefined && (local.x !== real.x || local.y !== real.y)) {
      pendingPositions.set(real.id, { id: real.id, x: local.x, y: local.y });
      moved = true;
    }
  }
  if (moved) scheduleLayoutFlush();
}

/**
 * Sends one op and reconciles the ids it changed.
 *
 * Returns a warning when the row came back but part of it did not, which is
 * not the same thing as a failure and must not be reported as success either.
 */
async function runOp(op: ResolvedOp): Promise<string | null> {
  switch (op.kind) {
    case "placeNode": {
      const graphId = requireGraphId();
      const created = adaptNode(
        await addNodeRequest(graphId, { trackId: op.trackId, x: op.x, y: op.y }),
      );
      const staged = op.staged;
      if (staged === null) return null;

      // Removed again while the request was open: the row exists now and
      // nothing on the client points at it, so take it back out.
      if (cancelledTempIds.delete(staged.tempId)) {
        void removeNodeRequest(graphId, created.id).catch(() => {
          useWorkspace
            .getState()
            .announceFailure("A removed track may still be on the server. Reload to check.");
        });
        return null;
      }

      // Re-placed, not un-deleted: the row is gone, so this is a fresh node at
      // the same coordinates and its id changes under the snapshot. The local
      // position is kept — the node may have been dragged meanwhile — and
      // queued under the real id if it differs from what was posted.
      useWorkspace.setState((state) => ({
        nodes: state.nodes.map((node) =>
          node.id === staged.tempId ? { ...created, x: node.x, y: node.y } : node,
        ),
      }));
      settleStaged(staged, created.id);
      const placed = useWorkspace.getState().nodes.find((node) => node.id === created.id);
      if (placed !== undefined && (placed.x !== created.x || placed.y !== created.y)) {
        pendingPositions.set(created.id, { id: created.id, x: placed.x, y: placed.y });
        scheduleLayoutFlush();
      }
      return null;
    }

    case "removeNode":
      await removeNodeRequest(requireGraphId(), op.nodeId);
      return null;

    case "placeNodes": {
      const graphId = requireGraphId();
      const created = (await addNodesRequest(graphId, op.nodes)).map(adaptNode);
      adoptPlacedNodes(graphId, created, op.staged);
      return null;
    }

    case "removeNodes":
      await removeNodesRequest(requireGraphId(), op.nodeIds);
      return null;

    case "moveNode":
      // Through the same debounced batch a drag uses, which owns its own
      // retry and conflict handling. Awaiting it here would serialise a
      // marquee undo behind one request per node.
      pendingPositions.set(op.nodeId, { id: op.nodeId, x: op.x, y: op.y });
      scheduleLayoutFlush();
      return null;

    case "createTransition": {
      const created = adaptTransition(
        await createTransitionRequest({
          fromTrackId: op.edge.sourceTrackId,
          toTrackId: op.edge.targetTrackId,
          technique: op.edge.technique,
          notes: op.notes,
        }),
      );

      // POST then PATCH: `POST /v1/transitions` has no `bars` field, so the
      // bar count is a second call and can fail on its own.
      let bars = op.bars;
      let warning: string | null = null;
      if (op.bars !== null) {
        try {
          await updateTransitionRequest(created.id, { bars: op.bars });
        } catch {
          bars = null;
          warning = PARTIAL_TRANSITION;
        }
      }

      const staged = op.staged;
      if (staged === null) return warning;

      if (cancelledTempIds.delete(staged.tempId)) {
        void deleteTransitionRequest(created.id).catch(() => {
          useWorkspace
            .getState()
            .announceFailure("A removed transition may still be on the server. Reload to check.");
        });
        return warning;
      }

      // A refinement made while the request was open is the newer claim, so
      // it is laid over the restored row and then sent under the real id.
      const queued = pendingTransitionEdits.get(staged.tempId)?.patch ?? {};
      useWorkspace.setState((state) => ({
        transitions: state.transitions.map((tx) =>
          tx.id === staged.tempId
            ? applyTransitionPatch(
                // `confidence` is the server's freshly computed score, not the
                // snapshot's: it is deterministic over the same pair and
                // technique, so it comes back equal without being asserted.
                { ...tx, id: created.id, confidence: created.confidence, bars },
                queued,
              )
            : tx,
        ),
        selectedTransitionId:
          state.selectedTransitionId === staged.tempId ? created.id : state.selectedTransitionId,
      }));
      rekeyTransitionPatch(staged.tempId, created.id);
      settleStaged(staged, created.id);
      return warning;
    }

    case "deleteTransition":
      // A queued refinement of a row on its way out would 404 and report a
      // failure about an edit this step already superseded.
      discardTransitionPatch(op.transitionId);
      await deleteTransitionRequest(op.transitionId);
      return null;

    case "patchTransition":
      // Same reason: an in-flight burst would land after the undo and undo it.
      discardTransitionPatch(op.transitionId);
      await updateTransitionRequest(op.transitionId, op.patch);
      return null;

    case "addSetItem": {
      const created = adaptSetItem(
        await addSetItemRequest(requireSetId(), {
          trackId: op.trackId,
          position: op.position,
          ...(op.notes !== null ? { notes: op.notes } : {}),
          ...(op.trim.inSeconds !== null ? { inSeconds: op.trim.inSeconds } : {}),
          ...(op.trim.outSeconds !== null ? { outSeconds: op.trim.outSeconds } : {}),
        }),
      );
      const staged = op.staged;
      if (staged === null) return null;
      useWorkspace.setState((state) => ({
        set: {
          ...state.set,
          items: state.set.items.map((item) => (item.id === staged.tempId ? created : item)),
        },
        // The song that was selected when it was taken out is back under a new
        // id, and is still the one the DJ picked.
        ...(state.selectedItemId === staged.staleId || state.selectedItemId === staged.tempId
          ? { selectedItemId: created.id }
          : {}),
      }));
      settleStaged(staged, created.id);
      // The server deleted the song's effects along with it. Part of this
      // step, so an undo queued behind it finds them there.
      return (await effectHistory?.restore(staged.staleId, created.id)) ?? null;
    }

    case "removeSetItem":
      await removeSetItemRequest(requireSetId(), op.itemId);
      return null;

    case "reorderSetItem":
      await reorderSetItemRequest(requireSetId(), op.itemId, op.toIndex);
      return null;

    case "trimSetItem": {
      // The step has already put the points on the item, so what is sent is
      // what is on screen, in turn with any trim made just before it.
      const { isLatest, refusal } = await saveTrim(requireSetId(), op.itemId, op.from);
      if (isLatest && refusal !== null) throw refusal;
      return null;
    }

    case "changeEffect":
      await effectHistory?.send(op.op);
      return null;
  }
}

/**
 * Sends a resolved step, and puts the workspace back if the server refuses.
 *
 * Local state and the stacks must never diverge from what the server
 * accepted, so a failure rolls the slices the other way and re-pushes the
 * entry on the stack it came from. Only a batch can hold more than one
 * awaiting op, and the only batch the app produces is a marquee drag, whose
 * ops do not await — so the ops before a failure have not been accepted.
 */
async function runStep(
  plan: readonly ResolvedOp[],
  direction: "undo" | "redo",
  entry: HistoryEntry,
): Promise<boolean> {
  const warnings: string[] = [];
  try {
    for (const op of plan) {
      const warning = await runOp(op);
      if (warning !== null) warnings.push(warning);
    }
  } catch (error) {
    /*
     * A 409 from the graph means the rows this entry describes moved under
     * us — another window, another tab. Re-trying would replay a snapshot of
     * a graph that no longer exists, so the server's state is read back and
     * the stacks go with it, the same recovery a stale layout write gets.
     */
    const graphId = useWorkspace.getState().graphId;
    if (error instanceof GraphConflictError && graphId !== null) {
      await reloadGraph(
        graphId,
        `Could not ${direction} ${entry.label}: the graph changed in another window, so it was reloaded.`,
      );
      return false;
    }

    const rollback = direction === "undo" ? entry.after : entry.before;
    useWorkspace.setState((state) => ({
      nodes: rollback.nodes,
      transitions: rollback.transitions,
      set: rollback.set,
      past:
        direction === "undo"
          ? [...state.past, entry]
          : state.past.filter((held) => held.id !== entry.id),
      future:
        direction === "undo"
          ? state.future.filter((held) => held.id !== entry.id)
          : [...state.future, entry],
      saveState: "saved",
    }));
    // Names the step and says the entry is still there: the recovery from a
    // refused undo is to press Undo again, and the DJ has to be told that it
    // is still available rather than left guessing whether it was spent.
    const reason =
      error instanceof Error && error.message ? ` ${error.message.replace(/\.$/, "")}.` : "";
    useWorkspace
      .getState()
      .announceFailure(
        `Could not ${direction} ${entry.label}.${reason} Nothing changed; ${
          direction === "undo" ? "Undo" : "Redo"
        } will try it again.`,
      );
    return false;
  }

  useWorkspace.setState({
    // A queued layout batch is still outstanding; saying "saved" would
    // describe this request rather than the workspace.
    saveState: pendingPositions.size > 0 ? "unsaved" : "saved",
  });
  for (const warning of warnings) useWorkspace.getState().announceFailure(warning);
  return true;
}

/**
 * Live steps waiting for the one in flight, oldest first.
 *
 * Steps run strictly one after another. Each resolves its targets against
 * the workspace *as the previous step left it* — a re-placed node only has
 * its server id once its POST is back — so three quick Cmd-Zs must be three
 * sequential round trips, not three plans built against the same stale ids.
 * Queued rather than refused: pressing Undo repeatedly is how anyone walks
 * back several edits, and a "still saving" toast per press would punish it.
 */
const queuedSteps: ("undo" | "redo")[] = [];
let stepInFlight: Promise<void> | null = null;

/**
 * Resolves once no undo or redo is in flight or queued.
 *
 * For callers that must observe the settled workspace — tests, and anything
 * that reloads. A failed step clears the queue, so this cannot wait on work
 * that will never run.
 */
export async function historySettled(): Promise<void> {
  while (stepInFlight !== null) await stepInFlight;
}

/** One step in either direction. Returns the refusal, or null. */
function stepHistory(direction: "undo" | "redo"): string | null {
  if (stepInFlight !== null) {
    queuedSteps.push(direction);
    return null;
  }

  const state = useWorkspace.getState();
  const stack = direction === "undo" ? state.past : state.future;
  const entry = stack[stack.length - 1];

  if (entry === undefined) {
    const reason = direction === "undo" ? REFUSE_NO_UNDO : REFUSE_NO_REDO;
    useWorkspace.getState().announceFailure(reason);
    return reason;
  }

  const live = state.source === "live";
  const ops = direction === "undo" ? entry.revert : entry.reapply;

  // Demo mode is a pure snapshot swap and is exact — there is no server to
  // tell, so there is nothing to resolve and nothing that can refuse.
  const resolved: Resolution = live ? resolvePlan(state, ops) : { ok: true, plan: [] };
  if (!resolved.ok) {
    useWorkspace.getState().announceFailure(resolved.reason);
    return resolved.reason;
  }

  const target = direction === "undo" ? entry.before : entry.after;
  const staged = live ? stageCreates(resolved.plan, target) : { plan: resolved.plan, slices: target };
  const slices = staged.slices;
  useWorkspace.setState((current) => ({
    nodes: slices.nodes,
    transitions: slices.transitions,
    set: slices.set,
    past:
      direction === "undo" ? current.past.slice(0, -1) : [...current.past, entry],
    future:
      direction === "undo" ? [...current.future, entry] : current.future.slice(0, -1),
    // Selection is not part of the snapshot — stepping over an edit must not
    // move the inspector — but a selected transition the step removed would
    // leave the inspector describing a row that is gone.
    selectedTransitionId: slices.transitions.some(
      (tx) => tx.id === current.selectedTransitionId,
    )
      ? current.selectedTransitionId
      : null,
    // An offer standing over the edit we just stepped over would, if taken,
    // apply the same recovery a second time.
    undoOffer: null,
    saveState: live ? "saving" : "unsaved",
  }));
  for (const op of ops) if (op.op === "changeEffect") effectHistory?.show(op);

  if (!live) return null;
  stepInFlight = runStep(staged.plan, direction, entry).then((ok) => {
    stepInFlight = null;
    // The queued steps were pressed on the assumption this one would land.
    // It did not, and the failure has been said; running them anyway would
    // undo past an edit the DJ believes is still undone-able.
    if (!ok) {
      queuedSteps.length = 0;
      return;
    }
    const next = queuedSteps.shift();
    if (next !== undefined) stepHistory(next);
  });
  return null;
}

/* ----------------------------------------------------------- set switching -- */

/**
 * Set writes still open.
 *
 * Each add, remove and reorder, and each write of an effect clip, captures the
 * set id it was made against, so the request itself always reaches the right
 * set. Its *response* does not know that: a rollback puts items back into
 * whatever `state.set` is when it returns. A switch therefore waits for these, and for any undo or redo in
 * flight, before it swaps the set — otherwise a failed reorder of the old set
 * would write the old set's order into the new one.
 *
 * Module scope for the same reason the layout queue is: transport state that
 * nothing renders.
 */
const setWritesInFlight = new Set<Promise<void>>();

export function trackSetWrite(write: Promise<void>): void {
  setWritesInFlight.add(write);
  void write.finally(() => setWritesInFlight.delete(write));
}

/** Resolves once no set write, undo or redo is open or queued. */
export async function setWritesSettled(): Promise<void> {
  while (setWritesInFlight.size > 0 || stepInFlight !== null) {
    await Promise.allSettled([...setWritesInFlight]);
    await historySettled();
  }
}

/**
 * Bumped by every switch, so a slow one that a later one overtook drops its
 * result instead of opening the set the DJ has already moved past.
 */
let switchTicket = 0;

/**
 * Switches to a set once the workspace is quiet enough to do it safely.
 *
 * Waits twice: once before the read, and again after it, because an edit
 * made to the old set while the read was open is a write the swap must not
 * overtake. The second wait is followed by the swap with no await between
 * them, so nothing can start in the gap.
 */
async function switchTo(
  setId: string,
  load: () => Promise<AdaptedSet>,
  verb: "Opened" | "Created",
): Promise<boolean> {
  switchTicket += 1;
  const ticket = switchTicket;
  useWorkspace.setState({ switchingSetId: setId });

  try {
    await setWritesSettled();
    const adapted = await load();
    if (ticket !== switchTicket) return false;
    await setWritesSettled();
    if (ticket !== switchTicket) return false;
    openSet(adapted, verb);
    return true;
  } catch (error) {
    if (ticket !== switchTicket) return false;
    useWorkspace.setState({ switchingSetId: null });
    useWorkspace
      .getState()
      .announceFailure(
        error instanceof ApiError && error.status === 404
          ? "That set no longer exists — it may have been deleted in another window."
          : error instanceof Error
            ? error.message
            : "Could not open that set.",
      );
    return false;
  }
}

const SET_OPS: ReadonlySet<EditOp["op"]> = new Set([
  "addSetItem",
  "removeSetItem",
  "reorderSetItem",
  "trimSetItem",
  "changeEffect",
]);

/**
 * Same running order, compared by what the DJ planned rather than by row id.
 *
 * Ids are not enough to compare on: a rekey rewrites a temporary item id in
 * `before` and `after` separately, so two slices can hold the same order
 * under different object identities.
 */
function sameRunningOrder(a: WorkspaceSet, b: WorkspaceSet): boolean {
  if (a === b) return true;
  if (a.id !== b.id || a.items.length !== b.items.length) return false;
  return a.items.every((item, index) => {
    const other = b.items[index];
    return (
      other !== undefined &&
      other.trackId === item.trackId &&
      other.notes === item.notes &&
      sameTrim(other, item)
    );
  });
}

function touchesSet(entry: HistoryEntry): boolean {
  return (
    entry.revert.some((op) => SET_OPS.has(op.op)) ||
    entry.reapply.some((op) => SET_OPS.has(op.op)) ||
    !sameRunningOrder(entry.before.set, entry.after.set)
  );
}

/**
 * What of one stack survives opening another set.
 *
 * An entry that edited the old set cannot be stepped over any more: its ops
 * would run against the new set, and its snapshot would paint the old set's
 * order onto the new one. Dropping only those would leave graph entries
 * either side of the gap, and undoing past the gap would then restore a
 * canvas that silently skips an edit the server still has. So the stack is
 * cut at the newest such entry, and what is kept — graph edits made since —
 * carries the new set in its snapshots, so stepping over it leaves the set
 * alone. Both stacks are oldest first with the next step last, so the same
 * cut works for each.
 */
function historyForSet(
  entries: readonly HistoryEntry[],
  next: WorkspaceSet,
): { kept: readonly HistoryEntry[]; dropped: number } {
  let cut = -1;
  entries.forEach((entry, index) => {
    if (touchesSet(entry)) cut = index;
  });
  const kept = entries.slice(cut + 1).map((entry) => ({
    ...entry,
    before: { ...entry.before, set: next },
    after: { ...entry.after, set: next },
  }));
  return { kept, dropped: cut + 1 };
}

/**
 * Puts a loaded set on screen. Synchronous, so nothing can interleave.
 *
 * `lead` is said first, for an open that is the second half of something
 * else: one message, so "deleted" is not overwritten by "opened".
 */
function openSet(adapted: AdaptedSet, verb: "Opened" | "Created", lead = ""): void {
  const current = useWorkspace.getState();
  const past = historyForSet(current.past, adapted.set);
  const future = historyForSet(current.future, adapted.set);

  useWorkspace.setState({
    setId: adapted.set.id,
    set: adapted.set,
    switchingSetId: null,
    // Inline first, as in `hydrateLive`: an item whose track is not in the
    // library page would otherwise render as a gap in the timeline.
    tracks: mergeTracks(adapted.itemTracks, current.tracks),
    past: past.kept,
    future: future.kept,
    // An offer describes the workspace before the switch; taking it now
    // could act on the set that is no longer open.
    undoOffer: null,
    // The booth counts positions in the open set's running order.
    boothOpen: false,
  });
  rememberActiveSet(adapted.set.id);

  const lost = past.dropped + future.dropped;
  useWorkspace
    .getState()
    .announce(
      lost > 0
        ? `${lead}${verb} ${adapted.set.name}. Undo no longer reaches edits to the previous set.`
        : `${lead}${verb} ${adapted.set.name}.`,
    );
}

/**
 * Takes the open set off screen and leaves the workspace with none.
 *
 * For a set that no longer exists. History is cut the way a switch cuts it:
 * an entry that edited the set has nothing left to step over.
 */
function closeSet(): void {
  const current = useWorkspace.getState();
  useWorkspace.setState({
    setId: null,
    set: EMPTY_SET,
    past: historyForSet(current.past, EMPTY_SET).kept,
    future: historyForSet(current.future, EMPTY_SET).kept,
    undoOffer: null,
    boothOpen: false,
  });
  rememberActiveSet(null);
}

/* ----------------------------------------------------------------- trims -- */

/** An item's points, with one that is absent as null. */
function trimOf(item: Pick<WorkspaceSetItem, "inSeconds" | "outSeconds">): TrimPoints {
  return { inSeconds: item.inSeconds ?? null, outSeconds: item.outSeconds ?? null };
}

function sameTrim(
  a: Pick<WorkspaceSetItem, "inSeconds" | "outSeconds">,
  b: Pick<WorkspaceSetItem, "inSeconds" | "outSeconds">,
): boolean {
  const [one, other] = [trimOf(a), trimOf(b)];
  return one.inSeconds === other.inSeconds && one.outSeconds === other.outSeconds;
}

/** An item's trim on its way to the server. */
interface TrimSave {
  /** The points the server last confirmed, which a refusal goes back to. */
  confirmed: TrimPoints;
  /** Bumped by every edit, so an earlier one knows a later one took over. */
  turn: number;
  /** The undo entries for points the server has not agreed to yet. */
  readonly entries: Set<number>;
  /** Resolves to why the server refused, or null. */
  running: Promise<unknown>;
}

/**
 * Trims in flight, by set item.
 *
 * One request at a time for each item, carrying the points as they are by
 * then: a held key asks for a dozen, and the server has to end on the last of
 * them whatever order the network answers in. The energy rating and an effect
 * clip are saved the same way, for the same reason.
 */
const trimSaves = new Map<string, TrimSave>();

/**
 * The last undo entry each item's trims settled in. A key pressed again soon
 * after is folded into that entry, and refusing the second must not forget the
 * first, which the server took.
 */
const settledTrimEntries = new Map<string, number>();

function itemById(itemId: string): WorkspaceSetItem | undefined {
  return useWorkspace.getState().set.items.find((item) => item.id === itemId);
}

function applyTrim(itemId: string, points: TrimPoints): void {
  useWorkspace.setState((state) => ({
    set: {
      ...state.set,
      items: state.set.items.map((item) =>
        item.id === itemId && !sameTrim(item, points) ? { ...item, ...points } : item,
      ),
    },
  }));
}

/**
 * Brings the server to the points an item has here. `from` is what they were
 * before the edit, which is what the server has when nothing is in flight.
 */
async function saveTrim(
  setId: string,
  itemId: string,
  from: TrimPoints,
  entryId: number | null = null,
): Promise<{ readonly isLatest: boolean; readonly refusal: unknown }> {
  let save = trimSaves.get(itemId);
  if (save === undefined) {
    save = { confirmed: from, turn: 0, entries: new Set(), running: Promise.resolve(null) };
    trimSaves.set(itemId, save);
    useWorkspace.setState({ saveState: "saving" });
    save.running = sendTrims(setId, itemId, save);
  }
  if (entryId !== null && settledTrimEntries.get(itemId) !== entryId) save.entries.add(entryId);
  save.turn += 1;
  const { turn } = save;
  const refusal = await save.running;
  return { isLatest: save.turn === turn, refusal };
}

async function sendTrims(setId: string, itemId: string, save: TrimSave): Promise<unknown> {
  // So that the edit that started this is in `save` before the first look.
  await Promise.resolve();
  try {
    for (;;) {
      const item = itemById(itemId);
      // Gone from the set, and its row with it; or there is nothing left to say.
      if (item === undefined || sameTrim(item, save.confirmed)) return null;
      const wanted = trimOf(item);
      const sent = [...save.entries];
      try {
        const answer = trimOf(adaptSetItem(await trimSetItemRequest(setId, itemId, wanted)));
        save.confirmed = answer;
        for (const entry of sent) {
          save.entries.delete(entry);
          settledTrimEntries.set(itemId, entry);
        }
        // The answer is what was stored, times rounded. Unless the points have
        // moved again since, in which case those are the newer claim.
        const now = itemById(itemId);
        if (now !== undefined && sameTrim(now, wanted)) applyTrim(itemId, answer);
      } catch (error) {
        const now = itemById(itemId);
        if (now === undefined) return null;
        // Moved again since: that gets a try of its own.
        if (!sameTrim(now, wanted)) continue;
        applyTrim(itemId, save.confirmed);
        // Every step the server never took, not only the last: an entry for a
        // trim that was refused would offer to undo something that never was.
        for (const entry of save.entries) forgetHistoryEntry(entry);
        return error ?? new Error("The server refused the change.");
      }
    }
  } finally {
    // In the same breath as the last look, so an edit made after it starts a
    // save of its own and is never left with nobody to send it.
    trimSaves.delete(itemId);
    if (trimSaves.size === 0) {
      useWorkspace.setState((state) =>
        state.saveState === "saving" ? { saveState: "saved" } : {},
      );
    }
  }
}

/* ---------------------------------------------------------- track energy -- */

/**
 * One track's energy write: what the server last confirmed, and what the DJ
 * has asked for since.
 */
interface EnergyWrite {
  /** The rating to fall back to if the write is refused. */
  confirmed: number | null;
  /** The latest rating asked for. Sent next if it differs from the one in flight. */
  wanted: number | null;
}

/**
 * Energy writes in flight, by track id.
 *
 * A rating moves one arrow-key press at a time, so several can be made before
 * the first answer is back. Each track sends one request at a time and, when
 * it lands, sends the latest value if that has moved on — so the server ends
 * on the rating the DJ ended on, whatever order the network answers in. The
 * transition PATCH is serialized per row for the same reason.
 */
const energyWrites = new Map<string, EnergyWrite>();

function applyTrackEnergy(trackId: string, energy: number | null): void {
  useWorkspace.setState((state) => ({
    tracks: state.tracks.map((track) =>
      track.id === trackId && track.energy !== energy ? { ...track, energy } : track,
    ),
  }));
}

/** "saved" again, unless another kind of write is still waiting its turn. */
function settleEnergySaveState(): void {
  if (energyWrites.size > 0) return;
  useWorkspace.setState((state) =>
    state.saveState === "saving"
      ? { saveState: pendingPositions.size > 0 ? "unsaved" : "saved" }
      : {},
  );
}

async function flushTrackEnergy(trackId: string): Promise<void> {
  const write = energyWrites.get(trackId);
  if (write === undefined) return;

  const sending = write.wanted;
  try {
    write.confirmed = (await updateTrackEnergyRequest(trackId, sending)).energy;
  } catch (error) {
    // Everything asked for since is dropped with it: those ratings were made
    // on top of one the server never took.
    energyWrites.delete(trackId);
    energyEditedAt.set(trackId, tick());
    applyTrackEnergy(trackId, write.confirmed);
    settleEnergySaveState();
    const state = useWorkspace.getState();
    const title = state.tracks.find((track) => track.id === trackId)?.title ?? "that track";
    state.announceFailure(
      `Could not save the energy rating for ${title}, so it is back to ${
        write.confirmed === null ? "not rated" : `${write.confirmed} of 5`
      }. ${error instanceof Error ? error.message : ""}`.trim(),
    );
    return;
  }

  if (write.wanted !== sending) {
    await flushTrackEnergy(trackId);
    return;
  }
  energyWrites.delete(trackId);
  energyEditedAt.set(trackId, tick());
  // The server's answer, in case it differs from what was sent. Only now that
  // nothing newer is waiting: a late answer must not paint over a later click.
  applyTrackEnergy(trackId, write.confirmed);
  settleEnergySaveState();
}

/**
 * Writes a set's new name into the open set and into every snapshot of it.
 *
 * The snapshots matter: an undo restores `set` wholesale, so a snapshot still
 * holding the old name would quietly rename the set back on screen while the
 * server kept the new one.
 */
function applySetName(setId: string, name: string): void {
  const rename = (slices: EditableSlices): EditableSlices =>
    slices.set.id === setId && slices.set.name !== name
      ? { ...slices, set: { ...slices.set, name } }
      : slices;
  const walk = (entries: readonly HistoryEntry[]) =>
    entries.map((entry) => {
      const before = rename(entry.before);
      const after = rename(entry.after);
      return before === entry.before && after === entry.after ? entry : { ...entry, before, after };
    });

  useWorkspace.setState((state) => ({
    set: state.set.id === setId ? { ...state.set, name } : state.set,
    past: walk(state.past),
    future: walk(state.future),
  }));
}

/* ------------------------------------------------------------------ store -- */

const initial = loadPersisted();

/**
 * Local ids for set items the server has not named yet.
 *
 * A plain counter. It previously borrowed the announce counter, which tied a
 * row's identity to how much had been said on screen.
 */
let localItemSeq = 0;

/** The transition selected in the step that is running, for `setView`. */
let justSelected: string | null = null;

/** What the store holds while no live workspace is open. */
const DEMO_WORKSPACE = {
  source: "demo",
  graphId: null,
  graphVersion: 0,
  setId: null,
  switchingSetId: null,
  tracks: TRACKS,
  libraryTruncated: false,
  nodes: NODES,
  transitions: TRANSITIONS,
  set: ACTIVE_SET,

  // §4: the workspace opens on a track, never on an empty inspector.
  selectedTrackId: "trk-innerbloom",
  selectedTransitionId: null,
  broughtTransitionId: null,
  selectedItemId: null,
  multiSelectedTrackIds: [],
  boothOpen: false,
  undoOffer: null,
  past: [],
  future: [],
} satisfies Partial<WorkspaceState>;

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  ...DEMO_WORKSPACE,

  view: initial.view,
  overlayMetric: initial.overlayMetric,
  saveState: "saved",
  filters: EMPTY_FILTERS,
  panels: initial.panels,
  openSections: initial.openSections,
  messages: [],

  hydrateLive: ({ graph, tracks, set: liveSet, libraryTruncated }) => {
    if (get().source === "live") return;
    // Anything still being read was asked for before this workspace opened.
    graphReadAt = libraryReadAt = tick();
    pendingPositions.clear();
    queuedSteps.length = 0;
    // A switch still loading would otherwise land over the workspace this
    // hydrate just replaced.
    switchTicket += 1;
    if (liveSet) rememberActiveSet(liveSet.set.id);
    set({
      source: "live",
      graphId: graph.graphId,
      graphVersion: graph.graphVersion,
      setId: liveSet?.set.id ?? null,
      switchingSetId: null,
      nodes: graph.nodes,
      transitions: graph.transitions,
      // Inline tracks first: a node or item whose track is absent renders as
      // nothing, so neither surface may depend on the library page arriving.
      tracks: mergeTracks(
        mergeTracks(graph.nodeTracks, liveSet?.itemTracks ?? []),
        tracks,
      ),
      libraryTruncated,
      set: liveSet?.set ?? EMPTY_SET,
      selectedTrackId: graph.nodes[0]?.trackId ?? null,
      selectedTransitionId: null,
      selectedItemId: null,
      multiSelectedTrackIds: [],
      saveState: "saved",
      // The demo snapshot the live graph replaces is a different workspace.
      // Anything still on a stack would restore its rows into this one.
      past: [],
      future: [],
      undoOffer: null,
    });
  },

  refreshGraph: (graph, startedAt) => {
    const state = get();
    if (state.source !== "live" || graph.graphId !== state.graphId) return;
    if (startedAt <= graphReadAt || startedAt < graphEditedAt || isGraphBusy()) return;
    if (state.past.some(editsGraph) || state.future.some(editsGraph)) return;
    graphReadAt = startedAt;

    const nodes = takeRows(state.nodes, graph.nodes);
    const listed = transitionsAfter(graph, state.transitions);
    const transitions = takeRows(state.transitions, listed, (row, here) => ({
      ...here,
      // What the server stores, field by field: `adaptTransition` fills the
      // rest with blanks, and those must not replace what was set here.
      sourceTrackId: row.sourceTrackId,
      targetTrackId: row.targetTrackId,
      technique: row.technique,
      confidence: row.confidence,
      bars: row.bars,
      notes: row.notes,
      ...(row.tags !== undefined ? { tags: row.tags } : {}),
    }));
    const isSame =
      nodes === state.nodes &&
      transitions === state.transitions &&
      graph.graphVersion === state.graphVersion;
    if (isSame) return;

    // Every step left on the stacks edits only the set, so it is made to hold
    // this graph and leaves it alone when it is stepped over.
    const onThisGraph = (entries: readonly HistoryEntry[]) =>
      entries.map((entry) => ({
        ...entry,
        before: { ...entry.before, nodes, transitions },
        after: { ...entry.after, nodes, transitions },
      }));
    set({
      graphVersion: graph.graphVersion,
      nodes,
      transitions,
      tracks: mergeTracks(state.tracks, graph.nodeTracks),
      past: onThisGraph(state.past),
      future: onThisGraph(state.future),
      ...(transitions.some((tx) => tx.id === state.selectedTransitionId)
        ? {}
        : { selectedTransitionId: null }),
    });
  },

  replaceTracks: (tracks, { truncated, startedAt }) => {
    if (startedAt !== undefined && startedAt <= libraryReadAt) return;
    libraryReadAt = startedAt ?? tick();
    const readAt = libraryReadAt;

    const state = get();
    const held = new Map(state.tracks.map((track) => [track.id, track]));
    const read = tracks.map((track) => {
      const here = held.get(track.id);
      if (here === undefined) return track;
      const isRatedSince =
        energyWrites.has(track.id) || (energyEditedAt.get(track.id) ?? 0) > readAt;
      const next = isRatedSince ? { ...track, energy: here.energy } : track;
      return sameRow(next, here) ? here : next;
    });
    const isSame = read.every((track) => held.get(track.id) === track);
    set({
      libraryTruncated: truncated,
      // The new page first, so refreshed metadata wins: an import that
      // re-read a tempo must show the new one. Existing entries follow, which
      // keeps a graph node's inline track present even when the page it came
      // from does not reach that far.
      ...(isSame ? {} : { tracks: mergeTracks(read, state.tracks) }),
    });
  },

  closeWorkspace: () => {
    pendingPositions.clear();
    queuedSteps.length = 0;
    // A switch still loading belongs to the workspace this puts away.
    switchTicket += 1;
    set({ ...DEMO_WORKSPACE, saveState: "saved" });
  },

  selectTrack: (trackId) =>
    set({
      selectedTrackId: trackId,
      selectedTransitionId: null,
      selectedItemId: null,
      multiSelectedTrackIds: [],
    }),

  selectSetItem: (itemId) => {
    const item = get().set.items.find((candidate) => candidate.id === itemId);
    if (item === undefined) return;
    set({
      selectedTrackId: item.trackId,
      selectedTransitionId: null,
      selectedItemId: itemId,
      multiSelectedTrackIds: [],
    });
  },

  selectTransition: (transitionId) => {
    justSelected = transitionId;
    queueMicrotask(() => {
      justSelected = null;
    });
    set({
      selectedTrackId: null,
      selectedTransitionId: transitionId,
      selectedItemId: null,
      multiSelectedTrackIds: [],
    });
  },

  setMultiSelection: (trackIds) =>
    set({
      selectedTrackId: trackIds[0] ?? null,
      selectedTransitionId: null,
      selectedItemId: null,
      multiSelectedTrackIds: [...trackIds],
    }),

  clearSelection: () =>
    set({
      selectedTrackId: null,
      selectedTransitionId: null,
      selectedItemId: null,
      multiSelectedTrackIds: [],
    }),

  setView: (view) => {
    set({ view, broughtTransitionId: justSelected });
    persist(get());
  },

  setOverlayMetric: (overlayMetric) => {
    set({ overlayMetric });
    persist(get());
  },

  setFilters: (patch) => set((state) => ({ filters: { ...state.filters, ...patch } })),

  resetFilters: () => set({ filters: EMPTY_FILTERS }),

  togglePanel: (panel) => {
    set((state) => ({
      panels: {
        ...state.panels,
        [panel]: { ...state.panels[panel], visible: !state.panels[panel].visible },
      },
    }));
    persist(get());
  },

  setPanelSize: (panel, size) => {
    set((state) => ({
      panels: { ...state.panels, [panel]: { ...state.panels[panel], size: clampSize(panel, size) } },
    }));
    persist(get());
  },

  toggleSection: (id, open) => {
    set((state) => ({
      openSections: { ...state.openSections, [id]: open ?? !(state.openSections[id] ?? true) },
    }));
    persist(get());
  },

  moveNode: (nodeId, x, y) => {
    const before = get();
    const moved = before.nodes.find((node) => node.id === nodeId);
    if (moved === undefined) return;
    // A settling change can arrive for a node that never left its position —
    // a click on the canvas produces one. An entry for it would be a Cmd-Z
    // that visibly does nothing.
    if (moved.x === x && moved.y === y) return;

    set((state) => ({
      nodes: state.nodes.map((node) => (node.id === nodeId ? { ...node, x, y } : node)),
      // "unsaved", like every other mutation. This previously set "saved",
      // which meant nudging a node silently cleared a genuinely-unsaved
      // reorder — the top bar would read Saved with two pending changes.
      saveState: "unsaved",
    }));

    pushHistory({
      kind: "move-track",
      label: `Move ${titleOf(before, moved.trackId)}`,
      before: slicesOf(before),
      revert: [{ op: "moveNode", trackId: moved.trackId, x: moved.x, y: moved.y }],
      reapply: [{ op: "moveNode", trackId: moved.trackId, x, y }],
    });

    // A node the server has not acknowledged yet has no id the layout endpoint
    // would recognise; its position rides along with the POST that creates it.
    if (before.source !== "live" || isTempId(nodeId)) return;
    pendingPositions.set(nodeId, { id: nodeId, x, y });
    scheduleLayoutFlush();
  },

  reorderSet: (from, to) => {
    const before = get();
    const items = before.set.items;
    if (from < 0 || from >= items.length || to < 0 || to >= items.length) return;

    const moved = items[from];
    if (moved === undefined) return;

    // Splice-move, not swap: dragging track 1 to position 4 must shift 2–4
    // left, not trade places with 4.
    const next = [...items];
    next.splice(from, 1);
    next.splice(to, 0, moved);

    set((state) => ({
      set: { ...state.set, items: next },
      saveState: state.source === "live" ? "saving" : "unsaved",
    }));

    // Slots, not item ids: an id does not survive a delete and restore, and a
    // set may hold the same track twice. The revert's slot is read from the
    // moved order because that is the order it will resolve against.
    const entryId = pushHistory({
      kind: "reorder-set",
      label: `Move ${titleOf(before, moved.trackId)} in the set`,
      before: slicesOf(before),
      revert: [{ op: "reorderSetItem", slot: slotAt(next, to), toIndex: from }],
      reapply: [{ op: "reorderSetItem", slot: slotAt(items, from), toIndex: to }],
    });

    const setId = before.setId;
    if (before.source !== "live" || setId === null) return;

    trackSetWrite((async () => {
      try {
        // One row: the server computes a rank between the item's new
        // neighbours and leaves the rest of the set alone (plan §7.4).
        await reorderSetItemRequest(setId, moved.id, to);
        set({ saveState: "saved" });
      } catch (error) {
        // Put the order back. A timeline showing an order the database does
        // not have is worse than a visible failure.
        set((state) => ({ set: { ...state.set, items }, saveState: "saved" }));
        forgetHistoryEntry(entryId);
        get().announceFailure(
          error instanceof Error ? error.message : "Could not reorder the set.",
        );
      }
    })());
  },

  addTrackToSet: (trackId, position) => {
    const before = get();
    const at = Math.max(0, Math.min(before.set.items.length, position ?? before.set.items.length));

    /* Recorded after the splice either way, so the revert's slot is read from
       the order the item is actually in. Forgotten again if the write is
       rolled back. */
    let entryId: number | null = null;
    const recordAdd = () => {
      entryId = pushHistory({
        kind: "add-to-set",
        label: `Add ${titleOf(before, trackId)} to the set`,
        before: slicesOf(before),
        revert: [{ op: "removeSetItem", slot: slotAt(get().set.items, at) }],
        reapply: [{ op: "addSetItem", trackId, position: at, notes: null, trim: UNTRIMMED }],
      });
    };

    if (before.source !== "live") {
      localItemSeq += 1;
      const localId = `item-${trackId}-${localItemSeq}`;
      set((state) => {
        const items = [...state.set.items];
        items.splice(at, 0, { id: localId, trackId, notes: null });
        return { set: { ...state.set, items }, saveState: "unsaved" };
      });
      recordAdd();
      return;
    }

    const setId = before.setId;
    if (setId === null) {
      get().announce("This workspace has no set yet. Create one from the set menu in the top bar.");
      return;
    }

    // Optimistic, under a temporary id — a drop that waits for a round trip
    // before drawing anything reads as a failed drop.
    localItemSeq += 1;
    const tempId = `${TEMP_NODE_PREFIX}item-${trackId}-${localItemSeq}`;
    set((state) => {
      const items = [...state.set.items];
      items.splice(at, 0, { id: tempId, trackId, notes: null });
      return { set: { ...state.set, items }, saveState: "saving" };
    });
    recordAdd();

    trackSetWrite((async () => {
      try {
        const created = adaptSetItem(await addSetItemRequest(setId, { trackId, position: at }));
        set((state) => ({
          set: {
            ...state.set,
            items: state.set.items.map((item) => (item.id === tempId ? created : item)),
          },
          ...(state.selectedItemId === tempId ? { selectedItemId: created.id } : {}),
          saveState: "saved",
        }));
        rekeyHistory(tempId, created.id);
      } catch (error) {
        set((state) => ({
          set: {
            ...state.set,
            items: state.set.items.filter((item) => item.id !== tempId),
          },
          saveState: "saved",
        }));
        forgetHistoryEntry(entryId);
        get().announceFailure(
          error instanceof Error ? error.message : "Could not add that track to the set.",
        );
      }
    })());
  },

  removeSetItem: (itemId) => {
    const before = get();
    const index = before.set.items.findIndex((item) => item.id === itemId);
    if (index === -1) return;
    const removed = before.set.items[index];
    if (removed === undefined) return;

    // Read before the splice: the slot the reapply resolves against is the
    // one the item occupies now, and the note and the trim are what an undo
    // must carry back — the fields on an item that the DJ gave it.
    const slot = slotAt(before.set.items, index);

    set((state) => ({
      set: {
        ...state.set,
        items: state.set.items.filter((item) => item.id !== itemId),
      },
      saveState: state.source === "live" ? "saving" : "unsaved",
    }));

    const entryId = pushHistory({
      kind: "remove-from-set",
      label: `Remove ${titleOf(before, removed.trackId)} from the set`,
      before: slicesOf(before),
      revert: [
        {
          op: "addSetItem",
          trackId: removed.trackId,
          position: index,
          notes: removed.notes,
          trim: trimOf(removed),
        },
      ],
      reapply: [{ op: "removeSetItem", slot }],
    });

    const setId = before.setId;
    if (before.source !== "live" || setId === null) return;

    trackSetWrite((async () => {
      try {
        await removeSetItemRequest(setId, itemId);
        set({ saveState: "saved" });
      } catch (error) {
        // Put it back at the index it came from, not on the end.
        set((state) => {
          const items = [...state.set.items];
          items.splice(Math.min(index, items.length), 0, removed);
          return { set: { ...state.set, items }, saveState: "saved" };
        });
        forgetHistoryEntry(entryId);
        get().announceFailure(
          error instanceof Error ? error.message : "Could not remove that track.",
        );
      }
    })());
  },

  trimSetItem: (itemId, points) => {
    const before = get();
    const { items } = before.set;
    const index = items.findIndex((item) => item.id === itemId);
    const item = items[index];
    if (item === undefined || sameTrim(item, points)) return false;

    const title = titleOf(before, item.trackId);
    const live = before.source === "live";
    // There is no row to trim until the server has made it. Refused here
    // rather than kept for later, as an effect on such a song is.
    if (live && isTempId(itemId)) {
      before.announceFailure(
        `${title} is still being added to the set — try again in a moment.`,
      );
      return false;
    }

    const from = trimOf(item);
    applyTrim(itemId, points);
    if (!live) set({ saveState: "unsaved" });
    const slot = slotAt(items, index);
    const entryId = pushHistory({
      kind: "trim-item",
      label: `Trim ${title}`,
      before: slicesOf(before),
      revert: [{ op: "trimSetItem", slot, trim: from }],
      reapply: [{ op: "trimSetItem", slot, trim: points }],
    });

    const setId = before.setId;
    if (!live || setId === null) return true;
    trackSetWrite(
      saveTrim(setId, itemId, from, entryId).then(({ isLatest, refusal }) => {
        if (!isLatest || refusal === null) return;
        const isGone = refusal instanceof ApiError && refusal.status === 404;
        const reason = isGone
          ? " It is no longer in the set — it may have been removed in another window."
          : refusal instanceof Error && refusal.message
            ? ` ${refusal.message.replace(/\.$/, "")}.`
            : "";
        get().announceFailure(`Could not trim ${title}, so it plays as it did before.${reason}`);
      }),
    );
    return true;
  },

  addTrackToGraph: (trackId, x, y) => {
    const before = get();
    if (before.nodes.some((node) => node.trackId === trackId)) return;

    /* Forgotten again if the write is rolled back: an entry for an edit the
       server refused would offer to undo something that never happened. */
    let entryId: number | null = null;
    const recordPlace = () => {
      entryId = pushHistory({
        kind: "place-track",
        label: `Place ${titleOf(before, trackId)}`,
        before: slicesOf(before),
        revert: [{ op: "removeNode", trackId }],
        reapply: [{ op: "placeNode", trackId, x, y }],
      });
    };

    if (before.source !== "live") {
      set((state) => ({
        nodes: [...state.nodes, { id: `node-${trackId}`, trackId, x, y }],
        selectedTrackId: trackId,
        selectedTransitionId: null,
        saveState: "unsaved",
      }));
      recordPlace();
      return;
    }

    const graphId = before.graphId;
    if (graphId === null) return;

    // Placed immediately under a temporary id, then reconciled. A drop that
    // waits for a round trip before drawing anything reads as a failed drop.
    const tempId = `${TEMP_NODE_PREFIX}${trackId}`;
    set((state) => ({
      nodes: [...state.nodes, { id: tempId, trackId, x, y }],
      selectedTrackId: trackId,
      selectedTransitionId: null,
      saveState: "saving",
    }));
    recordPlace();

    void (async () => {
      try {
        const created = adaptNode(await addNodeRequest(graphId, { trackId, x, y }));

        // Removed while this was open. The row exists now and nothing on the
        // client references it, so delete what we just made.
        if (cancelledTempIds.delete(tempId)) {
          void removeNodeRequest(graphId, created.id).catch(() => {
            get().announceFailure("A removed track may still be on the server. Reload to check.");
          });
          set({ saveState: "saved" });
          return;
        }

        set((state) => ({
          // Swapped in place: the node may have been dragged while the request
          // was open, so the server's id is taken but the local position kept,
          // and that position is then queued under the real id.
          nodes: state.nodes.map((node) =>
            node.id === tempId ? { ...created, x: node.x, y: node.y } : node,
          ),
          saveState: "saved",
        }));
        rekeyHistory(tempId, created.id);

        const placed = get().nodes.find((node) => node.id === created.id);
        if (placed && (placed.x !== created.x || placed.y !== created.y)) {
          pendingPositions.set(created.id, { id: created.id, x: placed.x, y: placed.y });
          scheduleLayoutFlush();
        }
      } catch (error) {
        set((state) => ({
          nodes: state.nodes.filter((node) => node.id !== tempId),
          saveState: "saved",
        }));
        forgetHistoryEntry(entryId);
        get().announceFailure(
          error instanceof Error ? error.message : "Could not place that track.",
        );
      }
    })();
  },

  addTracksToGraph: (requested) => {
    const before = get();
    const onCanvas = new Set(before.nodes.map((node) => node.trackId));
    const seen = new Set<string>();
    const placements: TrackPlacement[] = [];
    const skipped: string[] = [];
    for (const placement of requested) {
      if (seen.has(placement.trackId)) continue;
      seen.add(placement.trackId);
      if (onCanvas.has(placement.trackId)) skipped.push(placement.trackId);
      else placements.push(placement);
    }

    const refuse = (refused: string): PlaceTracksOutcome => ({ placed: [], skipped, refused });
    if (placements.length === 0) return { placed: [], skipped, refused: null };
    if (placements.length > MAX_NODES_PER_BATCH) {
      return refuse(
        `${placements.length} tracks is more than one place can take. Select at most ${MAX_NODES_PER_BATCH}.`,
      );
    }
    const live = before.source === "live";
    const graphId = before.graphId;
    if (live && graphId === null) return refuse("This workspace has no graph to place tracks on.");

    const trackIds = placements.map((placement) => placement.trackId);
    const tempIdOf = (trackId: string) =>
      live ? `${TEMP_NODE_PREFIX}${trackId}` : `node-${trackId}`;
    const additions = placements.map(({ trackId, x, y }) => ({ id: tempIdOf(trackId), trackId, x, y }));

    set((state) => ({
      nodes: [...state.nodes, ...additions],
      selectedTrackId: trackIds[0] ?? null,
      selectedTransitionId: null,
      // One track is an ordinary selection; several are the canvas's group,
      // which is what lets the block be dragged as one straight away.
      multiSelectedTrackIds: trackIds.length > 1 ? trackIds : [],
      saveState: live ? "saving" : "unsaved",
    }));

    const entryId = pushHistory({
      kind: "place-tracks",
      label:
        trackIds.length === 1
          ? `Place ${titleOf(before, trackIds[0]!)}`
          : `Place ${trackIds.length} tracks`,
      before: slicesOf(before),
      revert: [{ op: "removeNodes", trackIds }],
      reapply: [{ op: "placeNodes", nodes: placements }],
    });

    const outcome: PlaceTracksOutcome = { placed: trackIds, skipped, refused: null };
    if (!live || graphId === null) return outcome;

    void (async () => {
      try {
        const created = (await addNodesRequest(graphId, placements)).map(adaptNode);
        adoptPlacedNodes(
          graphId,
          created,
          additions.map((node) => ({ tempId: node.id, staleId: null })),
        );
        set({ saveState: pendingPositions.size > 0 ? "unsaved" : "saved" });
      } catch (error) {
        const temps = new Set(additions.map((node) => node.id));
        for (const tempId of temps) cancelledTempIds.delete(tempId);
        set((state) => ({
          nodes: state.nodes.filter((node) => !temps.has(node.id)),
          multiSelectedTrackIds: state.multiSelectedTrackIds.filter(
            (id) => !trackIds.includes(id),
          ),
          saveState: "saved",
        }));
        forgetHistoryEntry(entryId);
        get().announceFailure(
          error instanceof Error && error.message
            ? `Could not place ${trackIds.length === 1 ? "that track" : `those ${trackIds.length} tracks`}. ${error.message.replace(/\.$/, "")}.`
            : "Could not place those tracks.",
        );
      }
    })();

    return outcome;
  },

  createTransition: (sourceTrackId, targetTrackId, technique) => {
    const before = get();

    // A track does not mix into itself. The API rejects this too, but a round
    // trip to be told so would leave the drag looking like it worked.
    if (sourceTrackId === targetTrackId) return "A track cannot mix into itself.";

    // The unique constraint includes technique, and the repository upserts
    // against it — so an exact repeat would silently rewrite the existing row
    // and return no error. Refusing here is what makes that visible, and
    // selecting the existing edge is the useful thing to do with the gesture.
    const existing = before.transitions.find(
      (tx) =>
        tx.sourceTrackId === sourceTrackId &&
        tx.targetTrackId === targetTrackId &&
        tx.technique === technique,
    );
    if (existing) {
      set({ selectedTransitionId: existing.id, selectedTrackId: null, multiSelectedTrackIds: [] });
      return "Those tracks are already connected with that technique.";
    }

    tempTransitionSeq += 1;
    const tempId = `${TEMP_TRANSITION_PREFIX}${tempTransitionSeq}`;
    const draft: WorkspaceTransition = {
      id: tempId,
      sourceTrackId,
      targetTrackId,
      technique,
      tags: [],
      notes: "",
      // The server scores on create and returns it; until then there is no
      // confidence, and a placeholder number would be a fabrication.
      confidence: null,
      bars: null,
      mixOutCueId: null,
      mixInCueId: null,
      fx: [],
      warnings: [],
      origin: "manual",
      provenance: "manual",
    };

    set((state) => ({
      transitions: [...state.transitions, draft],
      selectedTransitionId: tempId,
      selectedTrackId: null,
      multiSelectedTrackIds: [],
      saveState: before.source === "live" ? "saving" : "unsaved",
    }));

    const edge: TransitionIdentity = { sourceTrackId, targetTrackId, technique };
    const into = titleOf(before, targetTrackId);
    const entryId = pushHistory({
      kind: "draw-transition",
      label: `Draw ${techniqueSpec(technique).label} into ${into}`,
      before: slicesOf(before),
      revert: [{ op: "deleteTransition", edge }],
      reapply: [{ op: "createTransition", edge, bars: null, notes: "", tags: [] }],
    });

    if (before.source !== "live") return null;

    void (async () => {
      try {
        const created = adaptTransition(
          await createTransitionRequest({
            fromTrackId: sourceTrackId,
            toTrackId: targetTrackId,
            technique,
          }),
        );

        // Deleted while this was open — the row exists now, so remove it.
        if (cancelledTempIds.delete(tempId)) {
          void deleteTransitionRequest(created.id).catch(() => {
            get().announceFailure(
              "A removed transition may still be on the server. Reload to check.",
            );
          });
          set({ saveState: "saved" });
          return;
        }

        set((state) => ({
          transitions: state.transitions.map((tx) =>
            // Queued edits are re-applied over the server row: the user made
            // them after this create was sent, so they are the newer claim.
            tx.id === tempId
              ? applyTransitionPatch(created, pendingTransitionEdits.get(tempId)?.patch ?? {})
              : tx,
          ),
          // Follow the id, so an inspector opened on the draft stays open on
          // the real row rather than emptying out when the swap lands.
          selectedTransitionId:
            state.selectedTransitionId === tempId ? created.id : state.selectedTransitionId,
          saveState: "saved",
        }));
        rekeyTransitionPatch(tempId, created.id);
        rekeyHistory(tempId, created.id);
      } catch (error) {
        set((state) => ({
          transitions: state.transitions.filter((tx) => tx.id !== tempId),
          selectedTransitionId:
            state.selectedTransitionId === tempId ? null : state.selectedTransitionId,
          saveState: "saved",
        }));
        forgetHistoryEntry(entryId);
        get().announceFailure(
          error instanceof Error ? error.message : "Could not create that transition.",
        );
      }
    })();

    return null;
  },

  removeNode: (nodeId, title) => {
    const before = get();
    const removed = before.nodes.find((node) => node.id === nodeId);
    if (!removed) return;
    const name = title ?? "that track";

    /*
     * Transitions are deliberately untouched.
     *
     * `removeNode` on the API deletes the graph node and nothing else —
     * transitions are workspace-level and outlive any single graph. Dropping
     * them from the store as well would desync the client from the server and
     * lose them on the next reload. They stop being drawn on their own, because
     * `buildTrackGraph` skips any transition whose endpoints are not placed.
     *
     * That is also what makes the undo below honest: putting the node back is
     * the whole recovery, and its routes reappear with it.
     */
    const hidden = before.transitions.filter(
      (tx) => tx.sourceTrackId === removed.trackId || tx.targetTrackId === removed.trackId,
    ).length;

    /*
     * Whether the DJ took the undo before the DELETE came back.
     *
     * Both paths put the node back, and without this flag they can both run:
     * undo re-places it on the server, then the DELETE fails and the catch
     * re-adds it locally too, leaving two copies of one track on the canvas.
     */
    let undone = false;

    /**
     * The entry this removal put on the history stack.
     *
     * Taking the offer consumes it, so the toast's Undo and Cmd-Z cannot both
     * fire for the same removal and place the track back twice. The reverse
     * direction is covered in `stepHistory`, which clears the offer.
     */
    let entryId: number | null = null;

    const restore = () => {
      undone = true;
      forgetHistoryEntry(entryId);
      set((state) => ({
        nodes: [...state.nodes, removed],
        saveState: state.source === "live" ? "saving" : "unsaved",
      }));

      const state = get();
      if (state.source !== "live" || state.graphId === null || isTempId(nodeId)) return;

      // Re-placed rather than un-deleted: the row is gone, so this is a fresh
      // node at the same coordinates, and its id changes.
      void (async () => {
        try {
          const recreated = adaptNode(
            await addNodeRequest(state.graphId!, {
              trackId: removed.trackId,
              x: removed.x,
              y: removed.y,
            }),
          );
          set((current) => ({
            nodes: current.nodes.map((node) => (node.id === nodeId ? recreated : node)),
            saveState: "saved",
          }));
          rekeyHistory(nodeId, recreated.id);
        } catch (error) {
          set((current) => ({
            nodes: current.nodes.filter((node) => node.id !== nodeId),
            saveState: "saved",
          }));
          get().announceFailure(
            error instanceof Error ? error.message : "Could not restore that track.",
          );
        }
      })();
    };

    set((state) => ({
      nodes: state.nodes.filter((node) => node.id !== nodeId),
      selectedTrackId: state.selectedTrackId === removed.trackId ? null : state.selectedTrackId,
      multiSelectedTrackIds: state.multiSelectedTrackIds.filter((id) => id !== removed.trackId),
      saveState: before.source === "live" ? "saving" : "unsaved",
    }));

    entryId = pushHistory({
      kind: "remove-track",
      label: `Remove ${name}`,
      before: slicesOf(before),
      revert: [
        { op: "placeNode", trackId: removed.trackId, x: removed.x, y: removed.y },
      ],
      reapply: [{ op: "removeNode", trackId: removed.trackId }],
    });

    /*
     * Offered rather than guarded by a confirm. A confirm on every delete is
     * friction on the common case; an undo is the same safety without it. The
     * count is what tells the DJ that routes went with it — and that they were
     * kept, not destroyed.
     *
     * One channel, not two: the offer carries the whole sentence and stands
     * until it is taken, superseded, or dismissed. Announcing the same words
     * as a transient message beside it would print them twice and speak them
     * twice, and the fading copy would be the one carrying the recovery.
     *
     * After `pushHistory`, which clears any standing offer — including, if the
     * order were reversed, this one.
     */
    get().offerUndo({
      message:
        hidden === 0
          ? `Removed ${name} from the canvas.`
          : `Removed ${name}. Its ${hidden} transition${hidden === 1 ? "" : "s"} stay in the workspace.`,
      run: restore,
    });

    const graphId = before.graphId;

    if (before.source !== "live" || graphId === null) return;

    // A node still under a temporary id has no server row to delete yet. Mark
    // it so the in-flight create tidies up after itself — dropping it locally
    // and returning left the row on the server with nothing pointing at it.
    if (isTempId(nodeId)) {
      cancelledTempIds.add(nodeId);
      set({ saveState: "saved" });
      return;
    }

    void (async () => {
      try {
        await removeNodeRequest(graphId, nodeId);
        set({ saveState: "saved" });
      } catch (error) {
        set({ saveState: "saved" });
        // Already undone: the node is back on screen and `restore` has posted
        // a fresh row for it. Adding it again here is the duplicate this flag
        // exists to prevent, and the failure is no longer a failure — the DJ
        // asked for the node to stay and it stayed.
        if (undone) return;
        // Cmd-Z reaches the same recovery through the history stack, which
        // restores the snapshot rather than calling `restore`, so the flag
        // above cannot see it. Either way the track is on the canvas and a
        // second copy of it is the one outcome worse than a stale row.
        if (get().nodes.some((node) => node.trackId === removed.trackId)) return;
        // Put it back locally only. `restore` re-places the node on the server,
        // which is right after a *successful* delete and wrong here — the row
        // was never removed, so re-posting would leave two.
        set((state) => ({ nodes: [...state.nodes, removed] }));
        // The removal did not happen, so neither the offer nor the history
        // entry describes anything that can be undone. Matched on the closure
        // rather than cleared outright: a newer offer belongs to a newer edit.
        if (get().undoOffer?.run === restore) get().dismissUndo();
        forgetHistoryEntry(entryId);
        get().announceFailure(
          error instanceof Error ? error.message : "Could not remove that track.",
        );
      }
    })();
  },

  removeTransition: (transitionId) => {
    const before = get();
    const removed = before.transitions.find((tx) => tx.id === transitionId);
    if (!removed) return;

    // Drop any queued refinement first. Patching a row that is on its way out
    // fails with a 404 and reports "could not save that transition" about an
    // edit the user already superseded by deleting the whole thing.
    discardTransitionPatch(transitionId);

    set((state) => ({
      transitions: state.transitions.filter((tx) => tx.id !== transitionId),
      selectedTransitionId: null,
      saveState: before.source === "live" ? "saving" : "unsaved",
    }));

    // `bars` and `notes` are what a re-create can actually carry — the POST
    // takes notes and a follow-up PATCH takes bars. Everything else on the
    // row (fx, warnings, cue bindings, origin, and tags, which `PATCHABLE`
    // does not include) has no write path, so the snapshot is the only thing
    // that brings it back. `tags` rides along in the op regardless so the
    // entry describes the whole edge rather than the half of it we can send.
    const into = titleOf(before, removed.targetTrackId);
    const entryId = pushHistory({
      kind: "remove-transition",
      label: `Remove ${techniqueSpec(removed.technique).label} into ${into}`,
      before: slicesOf(before),
      revert: [
        {
          op: "createTransition",
          edge: edgeOf(removed),
          bars: removed.bars,
          notes: removed.notes,
          tags: removed.tags ?? [],
        },
      ],
      reapply: [{ op: "deleteTransition", edge: edgeOf(removed) }],
    });

    if (before.source !== "live") return;

    // Deleted while its own create was still open: same orphan problem as a
    // pending node, same fix — the create resolves it.
    if (transitionId.startsWith(TEMP_TRANSITION_PREFIX)) {
      cancelledTempIds.add(transitionId);
      set({ saveState: "saved" });
      return;
    }

    void (async () => {
      try {
        await deleteTransitionRequest(transitionId);
        set({ saveState: "saved" });
      } catch (error) {
        // Put it back. A delete that failed on the server but succeeded on
        // screen is the one outcome worse than a visible error.
        set((state) => ({
          transitions: [...state.transitions, removed],
          saveState: "saved",
        }));
        forgetHistoryEntry(entryId);
        get().announceFailure(
          error instanceof Error ? error.message : "Could not delete that transition.",
        );
      }
    })();
  },

  updateTransition: (transitionId, patch) => {
    const state0 = get();
    const before = state0.transitions.find((tx) => tx.id === transitionId);
    if (!before) return;

    const live = state0.source === "live";
    set((state) => ({
      transitions: state.transitions.map((tx) =>
        tx.id === transitionId ? { ...tx, ...patch } : tx,
      ),
      saveState: live ? "saving" : "unsaved",
    }));

    /*
     * Only the three persistable fields become ops.
     *
     * A refinement of anything else is still one undoable step — the snapshot
     * restores it — but there is no request that expresses it, and an op the
     * server would reject is worse than no op at all. `PATCHABLE` is the same
     * list the debounced write uses, so a history step and a server PATCH
     * cover exactly the same ground.
     */
    const revertPatch: TransitionPatch = {};
    const reapplyPatch: TransitionPatch = {};
    for (const field of PATCHABLE) {
      if (!(field in patch)) continue;
      Object.assign(revertPatch, { [field]: before[field] });
      Object.assign(reapplyPatch, { [field]: patch[field] });
    }
    const hasOps = Object.keys(reapplyPatch).length > 0;
    const after = get().transitions.find((tx) => tx.id === transitionId) ?? before;

    const into = titleOf(state0, after.targetTrackId);
    pushHistory({
      kind: "refine-transition",
      label: `Refine ${techniqueSpec(after.technique).label} into ${into}`,
      before: slicesOf(state0),
      // The identity flips when the technique itself changed: the undo has to
      // find the edge as it is *now*, and the redo as it was before.
      revert: hasOps
        ? [{ op: "patchTransition", edge: edgeOf(after), patch: revertPatch }]
        : [],
      reapply: hasOps
        ? [{ op: "patchTransition", edge: edgeOf(before), patch: reapplyPatch }]
        : [],
    });

    if (!live) return;
    queueTransitionPatch(transitionId, patch, before);
  },

  undo: () => stepHistory("undo"),

  redo: () => stepHistory("redo"),

  batchEdit: (label, mutate) => {
    // Nested calls join the outermost batch: a caller that groups two actions
    // which each group their own must still produce one Cmd-Z.
    if (openBatch !== null) {
      mutate();
      return;
    }

    const open = {
      label,
      before: slicesOf(get()),
      revert: [] as EditOp[],
      reapply: [] as EditOp[],
    };
    openBatch = open;
    try {
      mutate();
    } finally {
      openBatch = null;
    }

    if (open.revert.length === 0 && open.reapply.length === 0) return;
    commitHistory({
      kind: "batch",
      label: open.label,
      before: open.before,
      // Reversed: the last edit made is the first one undone.
      revert: [...open.revert].reverse(),
      reapply: open.reapply,
    });
  },

  setBoothOpen: (boothOpen) => set({ boothOpen }),

  switchSet: async (setId) => {
    const state = get();
    if (state.source !== "live") {
      get().announce("The demo has one set. Sign in to plan more than one.");
      return false;
    }
    if (setId === state.setId) {
      // Choosing the open set again is also how a slow switch is called off.
      if (state.switchingSetId !== null) {
        switchTicket += 1;
        set({ switchingSetId: null });
      }
      return true;
    }
    return switchTo(setId, async () => adaptSet(await getSet(setId)), "Opened");
  },

  createSet: async (name) => {
    const state = get();
    if (state.source !== "live") {
      get().announce("The demo has one set, and nothing in it is saved. Sign in to create sets.");
      return null;
    }
    const trimmed = name.trim();
    if (trimmed === "") {
      get().announceFailure("A set needs a name.");
      return null;
    }

    let created: Awaited<ReturnType<typeof createSetRequest>>;
    try {
      created = await createSetRequest({ name: trimmed });
    } catch (error) {
      get().announceFailure(error instanceof Error ? error.message : "Could not create the set.");
      return null;
    }

    // A set that was created a moment ago has no items, so opening it needs
    // no second read — but it still waits for the old set's writes.
    await switchTo(
      created.id,
      async () => ({
        set: {
          id: created.id,
          name: created.name,
          items: [],
          targetBpm: created.targetBpm,
          targetKey: created.targetKey,
        },
        itemTracks: [],
      }),
      "Created",
    );
    return created.id;
  },

  renameSet: async (name) => {
    const state = get();
    const setId = state.setId;
    if (state.source !== "live" || setId === null) {
      get().announce(
        state.source === "live" ? "There is no set to rename yet." : "The demo's set cannot be renamed.",
      );
      return false;
    }
    const trimmed = name.trim();
    if (trimmed === "") {
      get().announceFailure("A set needs a name.");
      return false;
    }
    if (trimmed === state.set.name) return true;

    try {
      const updated = await renameSetRequest(setId, trimmed);
      applySetName(setId, updated.name);
      get().announce(`Renamed the set to ${updated.name}.`);
      return true;
    } catch (error) {
      get().announceFailure(error instanceof Error ? error.message : "Could not rename the set.");
      return false;
    }
  },

  deleteSet: async (setId) => {
    const state = get();
    if (state.source !== "live") {
      get().announce("The demo's set cannot be deleted.");
      return false;
    }
    const name = setId === state.setId ? state.set.name : "the set";

    // The set's own writes first. One still in flight would land on a set
    // that is gone, and come back as a failure about an edit the DJ made
    // before deciding to delete.
    await setWritesSettled();
    try {
      await deleteSetRequest(setId);
    } catch (error) {
      // Already gone, deleted in another window, is the outcome asked for.
      if (!(error instanceof ApiError && error.status === 404)) {
        get().announceFailure(error instanceof Error ? error.message : "Could not delete the set.");
        return false;
      }
    }

    if (get().setId !== setId) {
      // It was not the open set, or another one opened while the request was
      // out. Nothing on screen belongs to it.
      get().announce(`Deleted ${name}.`);
      return true;
    }

    // From here the set on screen does not exist, so it comes down whatever
    // the reads below do: an edit to it could only fail. The ticket drops any
    // switch that was still loading.
    switchTicket += 1;
    const ticket = switchTicket;
    let next: AdaptedSet | null = null;
    let readFailure: string | null = null;
    try {
      // Newest first, as the API lists them. The filter is for a list read
      // before the delete had settled.
      const newest = (await listSets()).find((entry) => entry.id !== setId);
      if (newest) next = adaptSet(await getSet(newest.id));
    } catch (error) {
      readFailure = error instanceof Error ? error.message : "Could not open another set.";
    }
    await setWritesSettled();

    if (ticket !== switchTicket) {
      // A later switch owns the screen now and will say what it opened.
      if (get().setId === setId) closeSet();
      get().announce(`Deleted ${name}.`);
      return true;
    }

    if (next !== null) {
      openSet(next, "Opened", `Deleted ${name}. `);
      return true;
    }
    closeSet();
    set({ switchingSetId: null });
    if (readFailure !== null) {
      get().announceFailure(`Deleted ${name}, but could not open another set: ${readFailure}`);
    } else {
      get().announce(`Deleted ${name}. This workspace has no sets now.`);
    }
    return true;
  },

  setTrackEnergy: (trackId, energy) => {
    const state = get();
    const track = state.tracks.find((entry) => entry.id === trackId);
    if (track === undefined || track.energy === energy) return;

    const live = state.source === "live";
    energyEditedAt.set(trackId, tick());
    applyTrackEnergy(trackId, energy);
    set({ saveState: live ? "saving" : "unsaved" });
    // The demo has no server: the rating lives in this tab, like its other edits.
    if (!live) return;

    const inFlight = energyWrites.get(trackId);
    if (inFlight !== undefined) {
      // Picked up when the request in flight lands.
      inFlight.wanted = energy;
      return;
    }
    energyWrites.set(trackId, { confirmed: track.energy, wanted: energy });
    void flushTrackEnergy(trackId);
  },

  announce: (message) =>
    set((state) => ({
      messages:
        message === null
          ? // Clears the chatter and leaves failures standing: a failure that
            // something else can dismiss is a failure the DJ can miss.
            state.messages.filter((held) => !held.transient)
          : pushMessage(state.messages, {
              id: nextMessageId(),
              message,
              tone: "info",
              transient: true,
            }),
    })),

  announceFailure: (message) =>
    set((state) => ({
      messages: pushMessage(state.messages, {
        id: nextMessageId(),
        message,
        tone: "failure",
        transient: false,
      }),
    })),

  offerUndo: ({ message, run, label = "Undo", tone = "info" }) =>
    set({ undoOffer: { id: nextMessageId(), message, label, tone, run } }),

  takeUndo: () => {
    const offer = get().undoOffer;
    if (offer === null) return;
    // Cleared first, so a double press cannot run the recovery twice.
    set({ undoOffer: null });
    offer.run();
    get().announce(`${offer.label}: done`);
  },

  dismissUndo: () => set({ undoOffer: null }),

  dismissMessage: (id) =>
    set((state) => ({ messages: state.messages.filter((held) => held.id !== id) })),
}));

/* ------------------------------------------------------------- selectors -- */

/**
 * Selectors are exported as standalone functions rather than inlined at each
 * call site so two surfaces cannot compute "is this track in the set" from
 * different rules. Each returns a stable primitive or a memo-friendly value.
 */

/**
 * Resolves a track id against whatever the workspace currently holds.
 *
 * This replaced a module-level `Map` over the demo constant. That lookup was
 * invisible until the store held live data, at which point every node on the
 * canvas rendered "Track unavailable" — it was resolving live ids against demo
 * tracks. A track can only be found in the one place tracks live.
 *
 * `find` returns the same object reference for an unchanged array, so the
 * selector is referentially stable and does not re-render on unrelated writes.
 */
export function useTrackById(id: string | null | undefined): WorkspaceTrack | null {
  return useWorkspace((state) =>
    id ? (state.tracks.find((track) => track.id === id) ?? null) : null,
  );
}

export function useSelectedTrackId(): string | null {
  return useWorkspace((state) => state.selectedTrackId);
}

/**
 * The set item that was picked, or null when a track was picked somewhere
 * else. Also null once the item has left the set, or another track has been
 * selected since by something that knows nothing of set items.
 */
export function selectedSetItem(
  state: Pick<WorkspaceState, "selectedItemId" | "selectedTrackId" | "set">,
): WorkspaceSetItem | null {
  if (state.selectedItemId === null) return null;
  const item = state.set.items.find((candidate) => candidate.id === state.selectedItemId);
  return item !== undefined && item.trackId === state.selectedTrackId ? item : null;
}

/**
 * Whether a card or a clip in the set is the selected one. One of two copies
 * of a song when that copy was picked, and every copy when the song was
 * picked where there are no copies to choose from: the library, the graph.
 */
export function useIsItemSelected(): (itemId: string, trackId: string) => boolean {
  const itemId = useWorkspace((state) => selectedSetItem(state)?.id ?? null);
  const trackId = useSelectedTrackId();
  return (item, track) => (itemId === null ? track === trackId : item === itemId);
}

export function useSelectedTransitionId(): string | null {
  return useWorkspace((state) => state.selectedTransitionId);
}

/** Track ids on the active set path, as a Set for O(1) membership tests. */
export function useActiveSetTrackIds(): ReadonlySet<string> {
  const items = useWorkspace((state) => state.set.items);
  return new Set(items.map((item) => item.trackId));
}

export function useActiveSetTransitionIds(): ReadonlySet<string> {
  const set = useWorkspace((state) => state.set);
  const transitions = useWorkspace((state) => state.transitions);
  return new Set(activeSetTransitionIds(set, transitions));
}

/** Track ids already placed on the canvas. */
export function usePlacedTrackIds(): ReadonlySet<string> {
  const nodes = useWorkspace((state) => state.nodes);
  return new Set(nodes.map((node) => node.trackId));
}

export function useMessages(): readonly WorkspaceMessage[] {
  return useWorkspace((state) => state.messages);
}

export function useUndoOffer(): UndoOffer | null {
  return useWorkspace((state) => state.undoOffer);
}

/** The newest message, for surfaces with room for exactly one. */
export function useLatestMessage(): WorkspaceMessage | null {
  return useWorkspace((state) => state.messages[state.messages.length - 1] ?? null);
}

export function useCanUndo(): boolean {
  return useWorkspace((state) => state.past.length > 0);
}

export function useCanRedo(): boolean {
  return useWorkspace((state) => state.future.length > 0);
}

/** Label of the next undo, or null. For the control's accessible name. */
export function useUndoLabel(): string | null {
  return useWorkspace((state) => state.past[state.past.length - 1]?.label ?? null);
}

export function useRedoLabel(): string | null {
  return useWorkspace((state) => state.future[state.future.length - 1]?.label ?? null);
}
