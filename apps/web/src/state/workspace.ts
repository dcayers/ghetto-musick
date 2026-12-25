import { create } from "zustand";
import {
  ACTIVE_SET,
  NODES,
  TECHNIQUES,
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
  adaptTransition,
  mergeTracks,
  type AdaptedGraph,
  type AdaptedSet,
} from "../lib/adapt.js";
import {
  createSet as createSetRequest,
  deleteSet as deleteSetRequest,
  getSet,
  listSets,
  renameSet as renameSetRequest,
  type TrimPoints,
} from "../lib/set-api.js";
import { ApiError, api, updateTrackEnergy } from "../lib/api.js";
import { rememberActiveSet } from "../lib/active-set.js";
import { mixPlacements } from "../lib/placement-layout.js";
import { joinedItem } from "../lib/timeline-join.js";
import { splitEffect } from "../lib/timeline-split.js";
import type { SetEffect } from "../lib/set-effects-api.js";
import {
  applied,
  effectChange,
  holds,
  inverse,
  isSameEffectEdit,
  named,
  newEffectId,
  type SetChange,
} from "./set-change.js";
import {
  areEffectsKnown,
  doubtSet,
  hasUnsavedEdits,
  inSetTurn,
  isSetOpen,
  isSetStuck,
  isWaitingForRoom,
  nextAnswer,
  saveEdit,
  setNow,
  showEffectsOnSongs,
  showSet,
  startOver,
  waitForRoomAs,
  type Words,
} from "./set-saving.js";
import {
  GraphConflictError,
  TransitionConflictError,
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
 * never evict a standing failure. What was taken back from the set is never
 * dropped: see `taken-back.ts`.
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
  /** True when it stays until it is dismissed, whatever else there is to say. */
  readonly isKept?: boolean;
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
 * The parts of the workspace an edit may touch.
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

/** What the API keeps one transition for: a pair of songs, and how they are mixed. */
export interface TransitionIdentity {
  readonly sourceTrackId: string;
  readonly targetTrackId: string;
  readonly technique: TransitionTechnique;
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

/** What came of drawing a transition, so the caller can say so. */
export interface DrawTransitionOutcome {
  /** Why it was not drawn, or null when it was. */
  readonly refused: string | null;
  /** The songs that had to go on the canvas with it, by track id. */
  readonly placed: readonly string[];
}

/**
 * What an undo or redo of an edit to the graph sends. One to the set is worked
 * out from what the edit changed: see `state/set-change.ts`.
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
  /**
   * A mix is named by its id, because changing its technique changes which mix
   * of the pair it is, and another may have that technique by the time an undo
   * looks for it. The id is the one it had when the edit was made: `idNow` has
   * the one it goes by since. What it is put back with is read off the workspace
   * once the step is on screen.
   */
  | { readonly op: "createTransition"; readonly transitionId: string }
  | { readonly op: "deleteTransition"; readonly transitionId: string }
  | { readonly op: "patchTransition"; readonly transitionId: string };

/**
 * What can be undone.
 *
 * Exactly the edits to the *plan* that the API can express in both
 * directions: placing, moving and removing a track on the canvas; drawing,
 * refining and removing a transition; adding, removing, reordering, trimming
 * and splitting set items; and every edit to an effect clip. Each has an inverse
 * request, so an undo is a write the server accepts or refuses like any other —
 * never a local illusion.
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
  | "split-item"
  | "join-items"
  | "add-effect"
  | "move-effect"
  | "stretch-effect"
  | "adjust-effect"
  | "remove-effect"
  | "batch";

/** One row an edit touched, as the edit found it and as it left it. */
export interface RowChange<Row> {
  /** What the row was called at the time. `idNow` has what it is called since. */
  readonly id: string;
  /**
   * The whole row where the edit made it or took it away, and otherwise only
   * the fields that changed. Null is no row.
   */
  readonly from: Partial<Row> | null;
  readonly to: Partial<Row> | null;
  /**
   * The ids of the whole list, in order, before the edit and after it. Null
   * for a row that stayed where it was.
   */
  readonly order: { readonly from: readonly string[]; readonly to: readonly string[] } | null;
}

/** What one edit did to the workspace, and nothing of what was there besides. */
export interface EditChange {
  readonly nodes: readonly RowChange<WorkspaceGraphNode>[];
  readonly transitions: readonly RowChange<WorkspaceTransition>[];
  readonly items: readonly RowChange<WorkspaceSetItem>[];
  /** By the id `state/set-effects.ts` knows an effect by, which outlives its row. */
  readonly effects: readonly RowChange<SetEffect>[];
}

const NO_CHANGE: EditChange = { nodes: [], transitions: [], items: [], effects: [] };

export interface HistoryEntry {
  /** Counts up, so of two entries the one with the higher id is the newer edit. */
  readonly id: number;
  readonly kind: EditKind;
  /**
   * What the control says: "Remove Innerbloom", "Move 4 tracks". Rendered as
   * `Undo ${label}` / `Redo ${label}` — the control must name its target.
   */
  readonly label: string;
  readonly change: EditChange;
  /** Sent on undo, in order. Empty for an edit to the set, and for one the API cannot express. */
  readonly revert: readonly EditOp[];
  /** Sent on redo, in order. */
  readonly reapply: readonly EditOp[];
  /** Coalescing only; never rendered. */
  readonly at: number;
}

/** Entries kept. Each is the rows one edit touched plus a small op list. */
export const HISTORY_LIMIT = 50;

/**
 * Repeated refinements of ONE transition inside this window become one entry.
 *
 * Deliberately equal to `MIX_SAVE_DELAY_MS`, so one history step maps to
 * exactly one server PATCH.
 */
export const HISTORY_COALESCE_MS = 500;

export interface WorkspaceState {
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
   * `startedAt` is when the read began, from `timedRead`. One that a newer read
   * has overtaken is dropped, and what was edited here since is kept.
   *
   * Left out, `tracks` is the library on screen with the answer to a save in
   * it. That is news about the songs it changes and no read of the others, so
   * a read that is still open goes on to bring those.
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
  /**
   * Cuts a set item in two at a moment of its song. The first half goes out
   * there and the second, which is a set item of its own, comes in there. The
   * effects stay with the music they are over.
   *
   * Returns the id the second half has in the set, or null when it could not
   * and has said why. Whether there is a good place to cut is for `lib/timeline-split.ts`.
   */
  splitSetItem: (itemId: string, atSeconds: number) => string | null;
  /**
   * Makes one set item of two that follow on, which are parts of one song. The
   * first goes out where the second did, with the notes and the effects of
   * both, and the second is gone.
   *
   * False when it could not, and has said why. Which two can be joined, and
   * what to say of any others, is for `lib/timeline-join.ts`: this makes
   * nothing of two that do not meet. This and the split are for `afterLastStep`.
   */
  joinSetItems: (firstId: string, secondId: string) => boolean;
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
   * A set can hold songs that are not on the canvas, and an edge needs both of
   * its songs there. Any that is missing goes on with it, beside the song it
   * mixes with, as part of the same undoable step.
   *
   * Says why it refused rather than doing nothing: the canvas needs something
   * specific to say when a drag lands somewhere it cannot go, and a silent
   * no-op reads as a broken gesture.
   */
  createTransition: (
    sourceTrackId: string,
    targetTrackId: string,
    technique: TransitionTechnique,
  ) => DrawTransitionOutcome;
  removeTransition: (transitionId: string) => void;
  updateTransition: (transitionId: string, patch: Partial<WorkspaceTransition>) => void;
  /**
   * Removes a node from the canvas. Its transitions stay in the workspace, and
   * are drawn again once it is back.
   *
   * `title` is only for the message; the store does not otherwise know or care
   * what the track is called.
   */
  removeNode: (nodeId: string, title?: string | null) => void;
  /**
   * Steps back one edit.
   *
   * Returns why it refused, or null when it went ahead. The store announces
   * the refusal itself, so callers must not announce the returned string again.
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
 * - **The library** is folded in track by track (`replaceTracks`). What can be
 *   edited here is a track's energy rating, tempo, key and first beat. A rating
 *   given since the read began, or still being saved, is kept, and so are the
 *   other three of a track that was saved since. This goes for an import too:
 *   it does not hold up the page, and reads the whole library when it is done.
 *   And for the songs in a set that is being opened, which come with it.
 * - **The graph** is taken whole or not at all (`refreshGraph`). It is not
 *   taken while any edit to it is queued or on its way, nor when one has been
 *   sent or answered since the read began. Working out which rows such a read
 *   is right about would be guesswork, and nothing is lost by leaving it: the
 *   next return to the tab reads again. It is also left while there is a graph
 *   edit to undo or redo. That step names rows of the graph it was made on,
 *   and would put a second copy of a track on a canvas where another window
 *   has already put it back. A layout saved over a change nobody here has seen
 *   is refused by the server, and `reloadGraph` says so.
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

/** When the server last answered a save of each track's tempo, key or first beat. */
const detailsSavedAt = new Map<string, number>();

/**
 * A track as it was read, with what it has been given here since that read
 * began. The one that is `here` already when that comes to the same.
 */
function withSavedSince(
  track: WorkspaceTrack,
  here: WorkspaceTrack | undefined,
  readAt: number,
): WorkspaceTrack {
  // A rating that is still on its way is shown, and goes back to this if it is refused.
  const rating = energyWrites.get(track.id);
  if (rating !== undefined && readAt > rating.confirmedAt) {
    rating.confirmed = track.energy;
    rating.confirmedAt = readAt;
  }
  if (here === undefined) return track;
  const isRatedSince =
    energyWrites.has(track.id) || (energyEditedAt.get(track.id) ?? 0) > readAt;
  const isSavedSince = (detailsSavedAt.get(track.id) ?? 0) > readAt;
  const next = {
    ...track,
    ...(isRatedSince ? { energy: here.energy } : {}),
    ...(isSavedSince
      ? {
          bpm: here.bpm,
          keySignature: here.keySignature,
          firstBeatSeconds: here.firstBeatSeconds,
          // Which of them the DJ set by hand.
          provenance: here.provenance,
        }
      : {}),
  };
  return sameRow(next, here) ? here : next;
}

/**
 * A request that edits the graph. Every one goes through here rather than
 * being counted where it is sent, so that none can be forgotten.
 */
function graphWrite<Args extends unknown[], Answer>(
  send: (...args: Args) => Promise<Answer>,
  about: InDoubt | null = "graph",
): (...args: Args) => Promise<Answer> {
  return async (...args) => {
    graphWritesOpen += 1;
    graphEditedAt = tick();
    try {
      return await answered(() => send(...args), about);
    } finally {
      graphWritesOpen -= 1;
      graphEditedAt = tick();
      // For one that nobody waits for. Whoever does wait still has its answer
      // to take in, and is counted until that is done.
      settleSaveState();
    }
  };
}

const sendNode = graphWrite(addNode);
const sendNodes = graphWrite(addNodes);
const removeNodeRequest = graphWrite(removeNode);
const removeNodesRequest = graphWrite(removeNodes);
// Not in doubt when it is not answered: the positions are kept and sent again,
// once the graph has been read for whether the server had taken them. See
// `hearOfLayout`.
const saveLayoutRequest = graphWrite(saveLayout, null);

/** How often each song has been put on the canvas, counted when it is asked for. */
const timesPlaced = new Map<string, number>();

function countPlacements(placements: readonly { readonly trackId: string }[]): void {
  for (const { trackId } of placements) {
    timesPlaced.set(trackId, (timesPlaced.get(trackId) ?? 0) + 1);
  }
}

/**
 * What the server was asked to put on the graph and never answered for, that
 * had been taken back here by then: songs by their track, and mixes by what
 * `edgeName` calls them. Their ids are not known, so there is nothing to
 * delete until the graph has been read.
 */
const unwanted = new Set<string>();

/** Notes what is off the screen already of what has just been given up on. */
function noteUnwanted(error: unknown, about: readonly string[], shown: readonly string[]): void {
  if (!mayBeDone(error)) return;
  for (const one of about) if (!shown.includes(one)) unwanted.add(one);
}

/** Both in turn with what was sent before about the same songs: see `inSongTurn`. */
const addNodeRequest: typeof sendNode = (graphId, input) =>
  placing([input], () => sendNode(graphId, input));
const addNodesRequest: typeof sendNodes = (graphId, inputs) =>
  placing(inputs, () => sendNodes(graphId, inputs));

function placing<T>(
  songs: readonly { readonly trackId: string }[],
  send: () => Promise<T>,
): Promise<T> {
  countPlacements(songs);
  const isPlaced = inSongTurn(songs, send);
  isPlaced.catch((error: unknown) => {
    const trackIds = (rows: readonly { readonly trackId: string }[]) =>
      rows.map(({ trackId }) => trackId);
    noteUnwanted(error, trackIds(songs), trackIds(useWorkspace.getState().nodes));
  });
  return isPlaced;
}

const createTransitionRequest = graphWrite(createTransition);
const updateTransitionRequest = graphWrite(updateTransition);
const deleteTransitionRequest = graphWrite(deleteTransition);

/** True while an edit to the graph is queued or on its way, or nobody knows what became of it. */
function isGraphBusy(): boolean {
  return (
    graphJobs > 0 ||
    graphWritesOpen > 0 ||
    inDoubt.has("graph") ||
    pendingPositions.size > 0 ||
    mixSaves.size > 0 ||
    stepInFlight !== null
  );
}

const editsGraph = ({ change }: HistoryEntry): boolean =>
  change.nodes.length > 0 || change.transitions.length > 0;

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
 * A mix as the server has it, with what it does not store as it is here.
 *
 * Field by field: `adaptTransition` fills the columns the API does not have
 * with blanks, and those must not replace what was set here.
 */
const asStored = (row: WorkspaceTransition, here: WorkspaceTransition): WorkspaceTransition => ({
  ...here,
  sourceTrackId: row.sourceTrackId,
  targetTrackId: row.targetTrackId,
  technique: row.technique,
  confidence: row.confidence,
  bars: row.bars,
  notes: row.notes,
  ...(row.tags !== undefined ? { tags: row.tags } : {}),
});

/* ----------------------------------------------------------- open work -- */

/**
 * What the server has not been told, or has not agreed to.
 *
 * The bar's "Saved", Publish and the question asked before the page is left
 * all go by `hasOpenWork`, and nothing sets the save state to "saved" but
 * `settleSaveState`. A kind of edit that is saved some other way has to be
 * added to the one list there: a published version cannot be changed, so it
 * must never be cut while an edit that is on screen is still on its way. The
 * set's own edits are kept by `state/set-saving.ts`, which says what is left.
 *
 * ## A request that is not answered
 *
 * Edits wait for each other, so one that is never answered would hold up every
 * one after it for good. Past `WRITE_LIMIT_MS` a request counts as refused: its
 * edit is taken back and the DJ is told which.
 *
 * That is only what is on screen. The server may have done what was asked and
 * the answer been lost, or may yet do it. So what the request was about is in
 * doubt (`inDoubt`) and is read again as soon as nothing else is open, and
 * once more if the answer does come. Where the server has something else, that
 * is what is shown. Work in doubt is open work.
 *
 * Unless what was asked for has been changed here in the meantime, or undone.
 * The server may have the one or the other, so what it last confirmed says
 * nothing about what it has now: what is on screen is sent in any case, also
 * where that is what had been confirmed. Otherwise a change that was undone
 * would come back a minute later.
 *
 * All of it goes for an answer that says nothing about what became of the
 * request, too: see `mayBeDone`.
 */

/**
 * How long a request may take. Each is a few hundred bytes and is answered in
 * well under a second, so a minute is not a slow connection: it is one that
 * has gone. A browser may otherwise wait for several.
 */
export const WRITE_LIMIT_MS = 60_000;

/** The server has not answered in time. It may have done what was asked. */
export class NoAnswerError extends Error {
  constructor() {
    super("The server did not answer within a minute.");
    this.name = "NoAnswerError";
  }
}

/** Turned down here, so the server was never asked. */
export class NotAskedError extends Error {}

/**
 * Whether a request that failed can have been carried out for all that is
 * known. Only a 4xx is a refusal, and then nothing has been done. Anything else
 * can come after the write: no answer in time, a connection that broke, a 5xx,
 * and a 200 that was cut short or is empty.
 */
export const mayBeDone = (error: unknown): boolean =>
  !(error instanceof NotAskedError) &&
  !(error instanceof ApiError && error.status >= 400 && error.status < 500);

export const isNotFound = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 404;

/** The rating is that of the track with this id. */
type InDoubt = "graph" | `rating ${string}`;

/** What has to be read again, because a write to it was given up on. */
const inDoubt = new Set<InDoubt>();
/** Sets that were, by an answer that came when they were not open. */
const doubtedSets = new Set<string>();
/** When the graph last was, counted by `tick`: a read from before that is no answer. */
let graphDoubtedAt = 0;

/**
 * Counts requests, and answers that came too late, so that a read can tell
 * whether there was one meanwhile.
 */
let requestsSent = 0;

/**
 * Which workspace is open, counting up. Nothing that was asked for in one is
 * heard of in another.
 */
let workspaceSeq = 0;
/** Resolves when this one is closed, for what would wait for its writes. */
let closed = promiseToKeep();

function promiseToKeep(): { readonly promise: Promise<void>; readonly keep: () => void } {
  let keep!: () => void;
  const promise = new Promise<void>((resolve) => (keep = resolve));
  return { promise, keep };
}

/** Sends an edit, and gives up on it when it has not been answered in time. */
export function answered<Answer>(
  send: () => Promise<Answer>,
  about: InDoubt | null,
): Promise<Answer> {
  requestsSent += 1;
  return inTime(send, about);
}

/**
 * Asks the server something, for no longer than it may take. For a read there
 * is nothing to be in doubt about. `isRepeated` is for an edit that is sent again
 * until it is answered, or is looked for by whoever sent it: only an answer that
 * comes too late is news then.
 *
 * What was asked in a workspace that is closed meanwhile is never answered at
 * all: whatever would be done with the answer was for that workspace.
 */
export function inTime<Answer>(
  send: () => Promise<Answer>,
  about: InDoubt | "set" | null = null,
  isRepeated = false,
): Promise<Answer> {
  const workspace = workspaceSeq;
  const { setId } = useWorkspace.getState();
  const doubt = (isLate = false) => {
    if (about === null) return;
    if (about === "set") {
      // The set it was about may not be the open one by the time it is late.
      if (useWorkspace.getState().setId !== setId) doubtedSets.add(setId!);
      else if (isLate || !isRepeated) doubtSet();
      return;
    }
    inDoubt.add(about);
    if (about === "graph") graphDoubtedAt = tick();
    requestsSent += 1;
  };
  const request = send();
  return new Promise((resolve, reject) => {
    let isGivenUp = false;
    const timer = setTimeout(() => {
      if (workspace !== workspaceSeq) return;
      isGivenUp = true;
      doubt();
      reject(new NoAnswerError());
    }, WRITE_LIMIT_MS);
    const hear = (take: () => void) => {
      clearTimeout(timer);
      if (workspace !== workspaceSeq) return;
      if (!isGivenUp) return take();
      doubt(true);
      settleSaveState();
    };
    request.then(
      (answer) => hear(() => resolve(answer)),
      (error: unknown) =>
        hear(() => {
          if (mayBeDone(error)) doubt();
          reject(error);
        }),
    );
  });
}

/**
 * How many edits to the graph are being seen through: sent, and the answer or
 * the refusal taken in.
 */
let graphJobs = 0;

/** Runs one. `job` handles its own failures. */
function seeThrough(job: () => Promise<void>): void {
  const workspace = workspaceSeq;
  graphJobs += 1;
  void job().finally(() => {
    if (workspace !== workspaceSeq) return;
    graphJobs -= 1;
    settleSaveState();
  });
}

/** Whether anything is on its way to the server, or waiting to be sent, but positions. */
const hasOpenEdits = (): boolean =>
  graphJobs > 0 ||
  graphWritesOpen > 0 ||
  mixSaves.size > 0 ||
  // Not while the server is away: that is "unsaved" until it has taken them.
  (hasUnsavedEdits() && !isSetStuck()) ||
  energyWrites.size > 0 ||
  stepInFlight !== null ||
  (queued.length > 0 && !isSetStuck());

/** The same, with songs that have been dragged and not been saved there yet. */
const hasUnansweredWork = (): boolean =>
  hasOpenEdits() || pendingPositions.size > 0 || layoutInFlight;

/**
 * Whether anything done here is unsent or unanswered, or was given up on and
 * has not been read again since. Never in the demo, which has no server.
 */
export const hasOpenWork = (): boolean =>
  useWorkspace.getState().source === "live" &&
  (hasUnansweredWork() || inDoubt.size > 0 || isSetOpen() || isStepOpen());

/** Who is waiting for everything to be saved. */
let waitingForAll: (() => void)[] = [];

/** Resolves once there is no open work. */
export function everythingSaved(): Promise<void> {
  if (!hasOpenWork()) return Promise.resolve();
  return new Promise((resolve) => waitingForAll.push(resolve));
}

/**
 * Says how things stand. To be called whenever something has been answered,
 * and by nothing else: this is the only thing that says "saved".
 */
export function settleSaveState(): void {
  const { source, saveState } = useWorkspace.getState();
  if (source !== "live") return;
  const next = !hasOpenWork() ? "saved" : hasOpenEdits() ? "saving" : "unsaved";
  if (saveState !== next) useWorkspace.setState({ saveState: next });
  if (next === "saved") {
    const waiting = waitingForAll;
    waitingForAll = [];
    for (const done of waiting) done();
  } else if (inDoubt.size > 0 && !hasUnansweredWork()) readAgain();
}

/** Asks before the page is left with something that would be lost. */
export function warnBeforeLeaving(event: Pick<BeforeUnloadEvent, "preventDefault">): void {
  if (hasOpenWork()) event.preventDefault();
}
if (typeof window !== "undefined") window.addEventListener("beforeunload", warnBeforeLeaving);

/** Between two tries at reading what is in doubt, while the server is away. */
const READ_AGAIN_MS = { first: 2_000, most: 30_000 };

let isReadingAgain = false;
let readAgainTimer: ReturnType<typeof setTimeout> | null = null;
let readAgainWait = READ_AGAIN_MS.first;

function readAgainLater(): void {
  readAgainTimer = setTimeout(() => {
    readAgainTimer = null;
    settleSaveState();
  }, readAgainWait);
  readAgainWait = Math.min(2 * readAgainWait, READ_AGAIN_MS.most);
}

/** Reads what is in doubt, and shows what the server has if that is not what is here. */
function readAgain(): void {
  if (isReadingAgain || readAgainTimer !== null) return;
  isReadingAgain = true;
  const workspace = workspaceSeq;
  const after = requestsSent;
  const about = [...inDoubt];
  const read = (one: InDoubt) =>
    one === "graph" ? readGraphAgain() : readRatingAgain(one.slice("rating ".length));
  void Promise.all(about.map(read)).then(
    (takes) => {
      if (workspace !== workspaceSeq) return;
      isReadingAgain = false;
      // Something was done meanwhile, and the answer may be from before it.
      // Read once more when that has been answered.
      if (after === requestsSent && !hasUnansweredWork()) {
        for (const one of about) inDoubt.delete(one);
        for (const take of takes) take();
        readAgainWait = READ_AGAIN_MS.first;
      }
      settleSaveState();
    },
    () => {
      if (workspace !== workspaceSeq) return;
      isReadingAgain = false;
      readAgainLater();
    },
  );
}

/** These rows in the order they have on screen, and any others after them. */
function inOrderOf<Row extends { readonly id: string }>(
  shown: readonly Row[],
  rows: readonly Row[],
): readonly Row[] {
  const known = shown.flatMap(({ id }) => rows.find((row) => row.id === id) ?? []);
  return [...known, ...rows.filter((row) => !known.includes(row))];
}

/** Reads the graph. Resolves to what shows it, where it is not as it is here. */
async function readGraphAgain(): Promise<() => void> {
  const { graphId } = useWorkspace.getState();
  if (graphId === null) return () => {};
  const startedAt = tick();
  const answer = adaptGraph(await inTime(() => getGraph(graphId)));
  return () => {
    const { nodes, transitions } = useWorkspace.getState();
    const { wanted, deleteOthers } = withoutUnwanted(answer);
    // Neither list has an order that means anything, so it is no difference.
    const read = {
      ...wanted,
      nodes: inOrderOf(nodes, wanted.nodes),
      transitions: inOrderOf(transitions, wanted.transitions),
    };
    const isSame =
      takeRows(nodes, read.nodes) === nodes &&
      takeRows(transitions, read.transitions, asStored) === transitions;
    if (isSame) useWorkspace.setState({ graphVersion: read.graphVersion });
    else {
      showGraph(
        read,
        "The server has the graph differently from how it was shown here, so it was read again.",
        startedAt,
      );
    }
    deleteOthers();
  };
}

/**
 * A graph that was read, without what had been taken back here before it
 * turned out that nobody would say what became of it: see `unwanted`. That is
 * to be deleted once the graph is shown. Not before, or it would be taken for
 * something done since the graph was read.
 */
function withoutUnwanted(read: AdaptedGraph): {
  readonly wanted: AdaptedGraph;
  readonly deleteOthers: () => void;
} {
  const shown = useWorkspace.getState();
  const songs = read.nodes.filter(
    ({ trackId }) =>
      unwanted.has(trackId) && !shown.nodes.some((node) => node.trackId === trackId),
  );
  const mixes = read.transitions.filter(
    (mix) =>
      unwanted.has(edgeName(edgeOf(mix))) &&
      !shown.transitions.some((tx) => sameEdge(edgeOf(tx), edgeOf(mix))),
  );
  unwanted.clear();
  return {
    wanted: {
      ...read,
      nodes: read.nodes.filter((node) => !songs.includes(node)),
      transitions: read.transitions.filter((mix) => !mixes.includes(mix)),
    },
    deleteOthers: () => {
      if (songs.length > 0) removeUnwantedNodes(read.graphId, songs);
      for (const mix of mixes) seeThrough(() => inPairTurn(mix, () => deleteUnwantedMix(mix)));
    },
  };
}

/**
 * Lets go of everything that is on its way, for a workspace that is closed.
 * What it had asked for is not heard of again: see `answered`.
 */
function forgetOpenWork(): void {
  workspaceSeq += 1;
  closed.keep();
  closed = promiseToKeep();
  // What they were waiting to do was for this workspace, too.
  waitingForAll = [];

  inDoubt.clear();
  isReadingAgain = false;
  if (readAgainTimer !== null) clearTimeout(readAgainTimer);
  readAgainTimer = null;
  readAgainWait = READ_AGAIN_MS.first;

  graphJobs = 0;
  graphWritesOpen = 0;
  pendingPositions.clear();
  if (layoutTimer !== null) clearTimeout(layoutTimer);
  layoutTimer = null;
  layoutInFlight = false;
  unheardLayouts = [];
  layoutTries = 0;
  for (const id of [...mixSaves.keys()]) forgetMixSave(id);
  graphTurns.clear();
  graphTurnAt.clear();
  unwanted.clear();
  mixesLeaving.clear();
  cancelledTempIds.clear();

  doubtedSets.clear();
  energyWrites.clear();

  undoneEntries.clear();
  queued.length = 0;
  stepInFlight = null;
  entryInFlight = null;
  cards.clear();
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

/**
 * Most positions one request may carry, which is what `updateLayoutSchema`
 * allows. Restated, as `MAX_NODES_PER_BATCH` is: the web app does not depend on
 * `@flowgraph/contracts`.
 */
const MAX_POSITIONS_PER_SAVE = 500;

const pendingPositions = new Map<string, NodePosition>();
let layoutTimer: ReturnType<typeof setTimeout> | null = null;
let layoutInFlight = false;

/**
 * The layouts that were sent for the version of the graph that is known here,
 * and never answered for. The server has taken one of them at the most, or may
 * yet: each names that version, and there is another one after it.
 */
let unheardLayouts: (readonly NodePosition[])[] = [];

/** How often in a row a layout could not be saved. It is said the first time. */
let layoutTries = 0;

/** Optimistic ids for rows the server has not acknowledged yet. */
const TEMP_PREFIX = "pending-";
export const isTempId = (id: string) => id.startsWith(TEMP_PREFIX);

/**
 * Numbers the ids made here, for nodes and set items.
 *
 * A plain counter, so that no two rows ever share an id: a track taken off
 * the canvas and placed again before the first request is back is two rows.
 */
let localSeq = 0;

function localId(prefix: string, trackId: string): string {
  localSeq += 1;
  return `${prefix}${trackId}-${localSeq}`;
}

const tempNodeId = (trackId: string) => localId(TEMP_PREFIX, trackId);
const newItemId = (trackId: string): string =>
  localId(useWorkspace.getState().source === "live" ? `${TEMP_PREFIX}item-` : "item-", trackId);

/**
 * Optimistic ids for transitions in flight.
 *
 * A plain counter rather than a timestamp or a random value: the id only has
 * to be unique within this session, and a deterministic one keeps a store
 * snapshot comparable across reloads while debugging.
 */
const TEMP_TRANSITION_PREFIX = "pending-tx-";
let tempTransitionSeq = 0;

/** For a deleted mix whose row the server has given to another one. */
const GONE_PREFIX = "gone-";

function tempTransitionId(): string {
  tempTransitionSeq += 1;
  return `${TEMP_TRANSITION_PREFIX}${tempTransitionSeq}`;
}

/**
 * What became of a row's id.
 *
 * It changes when the server answers for a row made here (`rowIds`), and when
 * an undo makes a row in place of a deleted one, because there is no
 * un-delete (`remade`). The undo stack and any request still waiting its turn
 * go on holding the id they were given, and look it up here instead of being
 * rewritten: `rowIdOf` for that very row, `idNow` for the one that stands in
 * its place today.
 */
const rowIds = new Map<string, string>();
const remade = new Map<string, string>();

/** The server's id for a row, or its temporary one while the server has not answered. */
export const rowIdOf = (id: string): string => rowIds.get(id) ?? id;

export function idNow(id: string): string {
  const row = rowIdOf(id);
  const next = remade.get(row);
  return next === undefined ? row : idNow(next);
}

/** Has a row that is on screen, `here`, go by another id as well. */
function standIn(id: string, here: string): void {
  // It is there, so nothing stands in for it: see `nameRow`.
  remade.delete(here);
  if (id !== here) remade.set(id, here);
}

export function nameRow(tempId: string, id: string): void {
  rowIds.set(tempId, id);
  // A mix that is made again after it was deleted has the id it had before, so
  // it no longer needs anything to stand in for it. Left there, the stand-in
  // would lead back to it, and `idNow` round in a circle.
  remade.delete(id);
  // It may have been taken out and put back before it was answered for.
  moveKey(remade, tempId, id);
}

function moveKey<Value>(map: Map<string, Value>, from: string, to: string): void {
  const value = map.get(from);
  if (value === undefined) return;
  map.delete(from);
  map.set(to, value);
}

/**
 * Temporary ids the user removed before their create came back.
 *
 * A node or transition removed while its POST is still open cannot be deleted
 * — there is no server id yet — and returning early left the row behind as an
 * orphan the client no longer references. The create's own success handler
 * checks this set and deletes what it just made, which is the only place that
 * knows the real id.
 *
 * An id is in here only while its create is open. So one that can still be
 * taken out, because the DJ has put the row back, is one the create answers
 * for after all, and there is nothing else to send.
 */
const cancelledTempIds = new Set<string>();

function scheduleLayoutFlush(wait = LAYOUT_DEBOUNCE_MS): void {
  if (layoutTimer !== null) clearTimeout(layoutTimer);
  layoutTimer = setTimeout(() => {
    layoutTimer = null;
    void flushLayout();
  }, wait);
}

async function flushLayout(): Promise<void> {
  // Serialised deliberately. Two concurrent PATCHes would carry the same
  // `expectedVersion`, and the second would 409 against a version its own
  // sibling had just bumped — a self-inflicted conflict.
  if (layoutInFlight) {
    scheduleLayoutFlush();
    return;
  }

  const { source, graphId } = useWorkspace.getState();
  if (source !== "live" || graphId === null || pendingPositions.size === 0) return;

  layoutInFlight = true;
  useWorkspace.setState({ saveState: "saving" });
  /** What the server will not have, and why. */
  const refused: NodePosition[] = [];
  let refusal: unknown = null;
  try {
    // What is dragged from here on waits for the next flush.
    const ids = [...pendingPositions.keys()];
    while (ids.length > 0) {
      const isKnown = unheardLayouts.length === 0 || (await hearOfLayout(graphId));
      if (!isKnown) break;
      const batch = ids
        .splice(0, MAX_POSITIONS_PER_SAVE)
        .flatMap((id) => pendingPositions.get(id) ?? []);
      if (batch.length === 0) continue;
      for (const { id } of batch) pendingPositions.delete(id);
      const { next, error } = await sendLayout(graphId, batch);
      if (next === "later") break;
      if (next === "again") ids.push(...batch.map(({ id }) => id));
      if (next === "never") {
        refused.push(...batch);
        refusal = error;
      }
    }
    if (refused.length > 0) {
      await takeBackPositions(graphId, refused, refusal);
      // One that is being taken off by now comes back where it was dragged to,
      // if the server will not have it off either.
      const { nodes } = useWorkspace.getState();
      const isShown = ({ id }: NodePosition) => nodes.some((node) => node.id === id);
      if (!refused.every(isShown)) inDoubt.add("graph");
    }
  } finally {
    layoutInFlight = false;
    if (pendingPositions.size > 0) {
      // Sooner if something is dragged before that.
      const wait = READ_AGAIN_MS.first * 2 ** (layoutTries - 1);
      scheduleLayoutFlush(layoutTries === 0 ? undefined : Math.min(wait, READ_AGAIN_MS.most));
    } else layoutTries = 0;
    settleSaveState();
  }
}

/**
 * Whether trying again cannot help: the server has looked at a request and will
 * not have it. A conflict is not that, and has an answer of its own. Nor is a
 * server that says it was too slow or too busy.
 */
const isRefusedForGood = (error: unknown): boolean =>
  error instanceof ApiError &&
  error.status >= 400 &&
  error.status < 500 &&
  ![408, 409, 429].includes(error.status);

/** When these positions are to be sent again, if they are, and what was wrong. */
interface LayoutOutcome {
  readonly next: "saved" | "again" | "later" | "never";
  readonly error: unknown;
}

async function sendLayout(
  graphId: string,
  batch: readonly NodePosition[],
): Promise<LayoutOutcome> {
  const { graphVersion } = useWorkspace.getState();
  // Rather than lose the drag silently. Where a song has been dragged since,
  // that is the newer.
  const keep = () => {
    for (const position of batch) {
      if (!pendingPositions.has(position.id)) pendingPositions.set(position.id, position);
    }
  };
  try {
    knowVersion(await saveLayoutRequest(graphId, graphVersion, batch));
    layoutTries = 0;
    return { next: "saved", error: null };
  } catch (error) {
    if (isRefusedForGood(error)) return { next: "never", error };
    if (error instanceof GraphConflictError && unheardLayouts.length === 0) {
      // The version moved under us, so these positions were computed against a
      // graph that no longer exists. Reloading is the recovery the plan asks
      // for; replaying them would be the clobber it forbids.
      await reloadGraph(graphId, CHANGED_ELSEWHERE);
      return { next: "later", error };
    }
    keep();
    // It may have moved for one of our own that has got there after all.
    if (error instanceof GraphConflictError) {
      return { next: (await hearOfLayout(graphId)) ? "again" : "later", error };
    }
    sayLayoutWaits(error);
    if (mayBeDone(error)) unheardLayouts.push(batch);
    // One that was not answered has taken a minute as it is.
    return { next: error instanceof NoAnswerError ? "again" : "later", error };
  }
}

const CHANGED_ELSEWHERE = "The graph changed in another window — reloaded.";

/** Takes in the version of a graph whose layout is what it is here. */
function knowVersion(graphVersion: number): void {
  useWorkspace.setState({ graphVersion });
  unheardLayouts = [];
}

/** Says that a layout is not saved yet: once, however often it is tried again. */
function sayLayoutWaits(error: unknown): void {
  layoutTries += 1;
  if (layoutTries > 1) return;
  useWorkspace
    .getState()
    .announceFailure(failureText(error, "Could not save where the songs are on the canvas."));
}

/**
 * Finds out what became of the layouts that were never answered for, before
 * anything else is sent for the version they were for.
 *
 * Where the server had taken one, the version has moved on by one and the songs
 * are where it put them. That is no change by anybody else, and what has been
 * dragged since only needs the new version. Resolves to whether there is a
 * version to go on with.
 */
async function hearOfLayout(graphId: string): Promise<boolean> {
  const { graphVersion } = useWorkspace.getState();
  const startedAt = tick();
  let read: AdaptedGraph;
  try {
    read = adaptGraph(await inTime(() => getGraph(graphId)));
  } catch (error) {
    sayLayoutWaits(error);
    return false;
  }
  // It has none of them. One may still get there, so they are not forgotten.
  if (read.graphVersion === graphVersion) return true;
  const places = new Map(read.nodes.map((node) => [node.id, node]));
  const isThere = ({ id, x, y }: NodePosition): boolean => {
    const node = places.get(id);
    return node === undefined || (node.x === x && node.y === y);
  };
  // Those that are not in any of them are where they were, or it was not one of
  // them that moved the version on. Their own songs may be gone since.
  const isWaiting = ({ id }: NodePosition) =>
    pendingPositions.has(id) || unheardLayouts.some((one) => one.some((sent) => sent.id === id));
  const { nodes } = useWorkspace.getState();
  const isOurs =
    read.graphVersion === graphVersion + 1 &&
    unheardLayouts.some((one) => one.every(isThere)) &&
    nodes.every((node) => isWaiting(node) || isThere(node));
  if (!isOurs) {
    showReadGraph(read, CHANGED_ELSEWHERE, startedAt);
    return false;
  }
  knowVersion(read.graphVersion);
  // What it has already is not sent again. Where it never says that it has
  // saved a layout, that would go on for good.
  for (const position of [...pendingPositions.values()]) {
    if (places.has(position.id) && isThere(position)) pendingPositions.delete(position.id);
  }
  return true;
}

/**
 * Puts songs back where the server has them, for a layout it will not have, and
 * says which. Not one that has been dragged again since: that gets a try of its
 * own.
 */
async function takeBackPositions(
  graphId: string,
  refused: readonly NodePosition[],
  error: unknown,
): Promise<void> {
  const isLast = ({ id }: NodePosition) => !pendingPositions.has(id);
  const trackIds = useWorkspace
    .getState()
    .nodes.filter((node) => refused.some((one) => one.id === node.id && isLast(one)))
    .map((node) => node.trackId);
  if (trackIds.length === 0) return;

  let isBack = true;
  try {
    const { nodes } = adaptGraph(await inTime(() => getGraph(graphId)));
    for (const position of refused.filter(isLast)) {
      const there = nodes.find((node) => node.id === position.id);
      if (there !== undefined) takeBackPosition(position, there);
    }
  } catch {
    // Not known. It is read until it is, like anything else that is in doubt.
    inDoubt.add("graph");
    isBack = false;
  }
  const state = useWorkspace.getState();
  const [where, outcome] =
    trackIds.length === 1
      ? [`${titleOf(state, trackIds[0]!)} is`, "so it is back where it was"]
      : [`${trackIds.length} songs are`, "so they are back where they were"];
  state.announceFailure(
    `Could not save where ${where} on the canvas${isBack ? `, ${outcome}` : ""}.${reasonOf(error)}`,
  );
}

/** Puts one song back, with the steps that led from there to what was refused. */
function takeBackPosition({ id, x, y }: NodePosition, there: NodePosition): void {
  const steps = new Set<number>();
  const at = { x, y };
  const isThere = () => at.x === there.x && at.y === there.y;
  for (const entry of useWorkspace.getState().past.toReversed()) {
    if (isThere()) break;
    const row = entry.change.nodes.find((change) => idNow(change.id) === id);
    // Only what changed is in it, which may be the one of the two.
    if (!row?.from || !row.to) continue;
    if ((row.to.x ?? at.x) !== at.x || (row.to.y ?? at.y) !== at.y) break;
    steps.add(entry.id);
    Object.assign(at, { x: row.from.x ?? at.x, y: row.from.y ?? at.y });
  }
  // A step back from somewhere the song never got to would visibly do nothing.
  if (isThere()) {
    correctHistory((entry) => (steps.has(entry.id) ? withoutNode(entry, id) : entry));
  }
  useWorkspace.setState((state) => ({
    nodes: state.nodes.map((node) =>
      node.id === id && node.x === x && node.y === y ? { ...node, x: there.x, y: there.y } : node,
    ),
  }));
}

/**
 * What is said of a write that did not go through. The server's own words when
 * it refused. It has none when it did not answer, and those of a gateway or of
 * the browser do not name anything, so `attempt` says what it was that was not
 * saved.
 */
function failureText(error: unknown, attempt: string): string {
  if (mayBeDone(error)) return `${attempt}${reasonOf(error)}`;
  return error instanceof Error ? error.message : attempt;
}

async function reloadGraph(graphId: string, message: string): Promise<void> {
  const startedAt = tick();
  try {
    showReadGraph(adaptGraph(await inTime(() => getGraph(graphId))), message, startedAt);
  } catch (error) {
    // What is on screen is not what the server has, and that is all that is
    // known. It is read again until it is.
    inDoubt.add("graph");
    useWorkspace
      .getState()
      .announceFailure(failureText(error, "Could not reload the graph."));
  }
}

/** A mix as it has been read, with what has been changed here and not been sent yet. */
function withUnsentChanges(row: WorkspaceTransition): WorkspaceTransition {
  const save = mixSaves.get(row.id);
  const here = mixById(row.id);
  if (save === undefined || here === undefined) return row;
  const mine = pickFields(here, fieldsChanged(save.confirmed, here));
  save.confirmed = valuesOf(row);
  save.unheard.clear();
  // The steps they were are gone from the undo stack, with all the others.
  save.entries.clear();
  return { ...row, ...mine };
}

/**
 * Shows a graph that was read while edits to it could be on their way. The read
 * may be from before one of them, or from after it, so the graph stays in doubt
 * then and is read once more when nothing is open.
 */
function showReadGraph(detail: AdaptedGraph, message: string, startedAt: number): void {
  const { wanted, deleteOthers } = withoutUnwanted(detail);
  showGraph(wanted, message, startedAt);
  deleteOthers();
  const isOld = Math.max(graphEditedAt, graphDoubtedAt) > startedAt;
  if (graphWritesOpen > 0 || isOld) inDoubt.add("graph");
}

/**
 * The rows of a graph that was read, as they are to be shown.
 *
 * What is going on the canvas or off it at that moment is as it is here: the
 * read cannot know, and a song would vanish while the server has it, or come
 * back with no row. `isMine` tells which rows that is about, and `isSamePlace`
 * whether two are of the same song, or are mixes of one kind.
 */
function withRowsOnTheirWay<Row extends { readonly id: string }>(
  read: readonly Row[],
  shown: readonly Row[],
  isMine: (row: Row) => boolean,
  isSamePlace: (a: Row, b: Row) => boolean,
): readonly Row[] {
  const stays = shown.filter(
    (row) => isTempId(row.id) || (isMine(row) && !read.some(({ id }) => id === row.id)),
  );
  const isLeaving = (row: Row) => isMine(row) && !shown.some(({ id }) => id === row.id);
  return [
    ...read.filter((row) => !isLeaving(row) && !stays.some((mine) => isSamePlace(mine, row))),
    ...stays,
  ];
}

/**
 * Puts a graph that has been read in place of the one on screen, and says so.
 * `startedAt` is when the read began.
 */
function showGraph(detail: AdaptedGraph, message: string, startedAt: number): void {
  pendingPositions.clear();
  unheardLayouts = [];
  layoutTries = 0;
  // Read before the stacks are emptied: losing history the DJ could have
  // used is not chatter, and a message that fades would hide it.
  const before = useWorkspace.getState();
  const hadHistory = before.past.length > 0 || before.future.length > 0;
  dropSteps();
  graphReadAt = tick();
  inDoubt.delete("graph");
  const isOnItsWay = (about: string) =>
    graphTurns.has(about) || (graphTurnAt.get(about) ?? 0) > startedAt;
  const nodes = withRowsOnTheirWay(
    detail.nodes,
    before.nodes,
    ({ trackId }) => isOnItsWay(trackId),
    (a, b) => a.trackId === b.trackId,
  );
  const transitions = withRowsOnTheirWay(
    detail.transitions,
    before.transitions,
    (mix) => isOnItsWay(pairOf(mix)),
    (a, b) => sameEdge(edgeOf(a), edgeOf(b)),
  ).map((mix) => (detail.transitions.includes(mix) ? withUnsentChanges(mix) : mix));
  for (const id of [...mixSaves.keys()]) {
    if (!transitions.some((tx) => tx.id === id)) forgetMixSave(id);
  }
  // Those are there, so nothing stands in for them: see `idNow`.
  for (const { id } of [...nodes, ...transitions]) remade.delete(id);
  useWorkspace.setState((current) => ({
    graphId: detail.graphId,
    graphVersion: detail.graphVersion,
    nodes,
    transitions,
    tracks: mergeTracks(current.tracks, detail.nodeTracks),
    // The reloaded graph is the truth. Every step on either stack — and
    // any standing offer — describes the workspace this one replaced, so
    // taking one would reinstate rows the other window deleted.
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
}

/**
 * Changes to a mix on their way to the server — plan §8.3.
 *
 * Saved the way a trim is. What is on screen is compared with what the server
 * last confirmed, and the difference is sent, one request at a time for each
 * mix, until there is none. So a mix that is changed again while a request is
 * open is not put back by its answer, an undo in the meantime is one more
 * difference to send, and nothing that was changed is forgotten because
 * something else about the same mix was undone.
 *
 * It waits for a pause first: `bars` is a number input, so typing "32" is two
 * changes and holding a stepper is many. A step back does not wait.
 *
 * What the server refuses goes back to what it last confirmed, field by field,
 * and so does what the undo stack says of it: see `forgetMixChange`.
 */
const MIX_SAVE_DELAY_MS = 500;

/** What the server stores of a mix and lets a DJ change. */
type MixField = "technique" | "bars" | "notes";
type MixValues = Pick<WorkspaceTransition, MixField>;
const MIX_FIELDS: readonly MixField[] = ["technique", "bars", "notes"];

const valuesOf = ({ technique, bars, notes }: MixValues): MixValues => ({ technique, bars, notes });

/** The fields two versions of a mix disagree on. */
const fieldsChanged = (from: MixValues, to: MixValues): readonly MixField[] =>
  MIX_FIELDS.filter((field) => from[field] !== to[field]);

/** Just these fields of it. */
const pickFields = (from: MixValues, fields: readonly MixField[]): Partial<MixValues> =>
  Object.fromEntries(fields.map((field) => [field, from[field]]));

interface MixSave {
  /**
   * What the server last confirmed. For a mix that it is still making, what it
   * was asked to make.
   */
  confirmed: MixValues;
  /** The undo entries the server has not agreed to yet, and which fields of them. */
  readonly entries: Map<number, Set<MixField>>;
  /** Set during the pause before the changes are sent. */
  timer: ReturnType<typeof setTimeout> | null;
  running: Promise<void> | null;
  isRunning: boolean;
  /** Kept whenever a request about it is over: another mix may be waiting for that. */
  heard: ReturnType<typeof promiseToKeep>;
  /** The technique in the request that is open, which the server may have by now. */
  asked: string | null;
  /**
   * What was sent, never answered for, and has been changed here since, by
   * field. The server may have it, so the field is sent whatever it is now.
   */
  readonly unheard: Map<MixField, MixValues[MixField]>;
  /** The technique it had before it made way for another mix: see `makeWay`. */
  before: string | null;
  /** What it was when it was taken out, for one that is on its way out. */
  last: MixValues | null;
  /** What the step in flight changes about it, and why the server refused that. */
  step: {
    readonly fields: Set<MixField>;
    readonly from: MixValues;
    readonly to: MixValues;
    refusal: unknown;
  } | null;
}

/** By mix. One is in here from its first change until the server has the last. */
const mixSaves = new Map<string, MixSave>();

const mixById = (id: string): WorkspaceTransition | undefined =>
  useWorkspace.getState().transitions.find((tx) => tx.id === id);

function showMixValues(id: string, values: Partial<WorkspaceTransition>): void {
  useWorkspace.setState((state) => ({
    transitions: state.transitions.map((tx) => (tx.id === id ? { ...tx, ...values } : tx)),
  }));
}

/** The save of a mix, started if there is none. `confirmed` is what the server has then. */
function mixSaveOf(id: string, confirmed: MixValues): MixSave {
  const open = mixSaves.get(id);
  if (open !== undefined) return open;
  const save: MixSave = {
    confirmed: valuesOf(confirmed),
    entries: new Map(),
    timer: null,
    running: null,
    isRunning: false,
    heard: promiseToKeep(),
    asked: null,
    unheard: new Map(),
    before: null,
    last: null,
    step: null,
  };
  mixSaves.set(id, save);
  return save;
}

/** Sees to it that a change that is on screen is saved. `before` is the mix without it. */
function queueMixSave(id: string, before: WorkspaceTransition, entryId: number | null): void {
  const here = mixById(id);
  const fields = here === undefined ? [] : fieldsChanged(before, here);
  if (fields.length === 0) return;

  const save = mixSaveOf(id, before);
  for (const field of fields) {
    if (entryId !== null) {
      save.entries.set(entryId, (save.entries.get(entryId) ?? new Set()).add(field));
    }
    // From here on it is this edit's, and how it goes is not the step's to say.
    save.step?.fields.delete(field);
  }
  // It has no row to change yet. `adoptMix` sends it once it has.
  if (isTempId(id)) return;
  if (save.timer !== null) clearTimeout(save.timer);
  save.timer = setTimeout(() => void saveMixNow(id), MIX_SAVE_DELAY_MS);
}

/** Sends what there is to send without waiting any longer. Never rejects. */
function saveMixNow(id: string): Promise<void> {
  const save = mixSaves.get(id);
  if (save === undefined) return Promise.resolve();
  if (save.timer !== null) clearTimeout(save.timer);
  save.timer = null;
  if (save.running !== null) return save.running;
  // It may be over at once, and then `isRunning` says so and nothing else does.
  save.isRunning = true;
  const running = sendMixChanges(id, save);
  save.running = save.isRunning ? running : null;
  return running;
}

async function sendMixChanges(id: string, save: MixSave): Promise<void> {
  for (;;) {
    const here = mixById(id);
    const isToBeSent = (field: MixField) =>
      here !== undefined && (here[field] !== save.confirmed[field] || save.unheard.has(field));
    const changed = MIX_FIELDS.filter(isToBeSent);
    // What a step changes goes in one request of its own: it is taken, or it is
    // not, and then all of the step can be tried again.
    const ofStep = changed.filter((field) => save.step?.fields.has(field));
    const fields = ofStep.length > 0 ? ofStep : changed;
    // Still being typed. A step does not wait for that.
    const isUnfinished = save.timer !== null && save.step === null;
    if (here === undefined || fields.length === 0 || isUnfinished) {
      // In the same breath as the last look, so a change made after it starts a
      // save of its own. One of a mix that has been taken out stays: the server
      // may refuse that, and then there is still something to send.
      save.running = null;
      save.isRunning = false;
      const isDone = here !== undefined && save.timer === null;
      if (isDone && mixSaves.get(id) === save) mixSaves.delete(id);
      settleSaveState();
      return;
    }
    const holder = fields.includes("technique") ? holderOf(edgeOf(here)) : undefined;
    if (holder !== undefined) {
      if (isInCircle(id)) await makeWay(id, save);
      else {
        // Until it is done, or has let go of that technique on the way there.
        const { promise } = mixSaves.get(holder)!.heard;
        await Promise.race([saveMixNow(holder), promise]);
      }
      continue;
    }
    const unheard = new Set(save.unheard.keys());
    const error = await sendMixFields(id, save, fields);
    if (error === null || error === NOT_YET) continue;
    // One of them may be all that is wrong with it, a technique that is taken
    // for instance, and that is no reason to lose the others. Where nobody can
    // say what became of them, it is not one of them that is wrong.
    const isWorthSplitting =
      ofStep.length === 0 && fields.length > 1 && !mayBeDone(error) && !isNotFound(error);
    if (!isWorthSplitting) {
      refuseMixFields(id, save, fields, valuesOf(here), error);
      continue;
    }
    for (const field of fields) {
      const now = mixById(id);
      if (now === undefined) continue;
      if (now[field] === save.confirmed[field] && !unheard.has(field)) continue;
      const reason = await sendMixFields(id, save, [field]);
      if (reason === null || reason === NOT_YET) continue;
      refuseMixFields(id, save, [field], valuesOf(now), reason);
    }
  }
}

/**
 * The mix that still has this technique on the server, and is about to have
 * another. Its change has to get there first: there is one mix per pair and
 * technique, so the server would refuse a second, or answer for a new one with
 * the row of this. Undefined when there is none but `self`, which is in nobody's
 * way but its own.
 */
function holderOf(edge: TransitionIdentity, self?: string): string | undefined {
  return useWorkspace.getState().transitions.find((tx) => {
    const save = mixSaves.get(tx.id);
    // One that has no row yet holds nothing. See `makeOnceFree` for when it has.
    if (save === undefined || isTempId(tx.id) || tx.id === self) return false;
    if (sameEdge(edgeOf(tx), edge)) return false;
    return [save.confirmed.technique, save.asked, save.unheard.get("technique")].some(
      (technique) =>
        typeof technique === "string" && sameEdge(edgeOf({ ...tx, technique }), edge),
    );
  })?.id;
}

/**
 * Whether the mixes that this one has to wait for wait for this one in the end,
 * as two do that trade techniques. The server never sees them trade: one of
 * them has to have something else for a moment.
 */
function isInCircle(id: string): boolean {
  const inTheWayOf = (one: string): string | undefined => {
    const here = mixById(one);
    const isChanging =
      here !== undefined && here.technique !== mixSaves.get(one)?.confirmed.technique;
    return isChanging ? holderOf(edgeOf(here)) : undefined;
  };
  const seen = new Set<string>();
  for (let next = inTheWayOf(id); next !== undefined; next = inTheWayOf(next)) {
    if (next === id) return true;
    // One that is on its way to another technique now is waited for first.
    if (seen.has(next) || typeof mixSaves.get(next)?.asked === "string") return false;
    seen.add(next);
  }
  return false;
}

/**
 * Gives a mix a technique that is not wanted by any other, on the server and
 * not on screen, so that the mix that is waiting for its own can have that.
 */
async function makeWay(id: string, save: MixSave): Promise<void> {
  const mix = mixById(id)!;
  const isFree = (technique: string) => isFreeTechnique(mix, technique);
  // The last of them is "custom", which claims the least.
  const free = Object.keys(TECHNIQUES).findLast(isFree);
  const { technique } = save.confirmed;
  const error =
    free === undefined
      ? new TransitionConflictError()
      : await sendMixFields(id, save, ["technique"], { technique: free });
  if (error === null) save.before ??= technique;
  else if (error !== NOT_YET) refuseMixFields(id, save, ["technique"], valuesOf(mix), error);
}

/** Whether no mix of these songs has a technique, or is still to give it up. */
function isFreeTechnique(mix: WorkspaceTransition, technique: string): boolean {
  const edge = edgeOf({ ...mix, technique });
  const isShown = useWorkspace.getState().transitions.some((tx) => sameEdge(edgeOf(tx), edge));
  return !isShown && holderOf(edge, mix.id) === undefined;
}

/**
 * Makes a mix once no other is in the way of it, in its turn. `make` resolves
 * to false when the server has answered with the row of another mix on screen.
 * It does that when one that was itself still being made has been given
 * another technique since, and then there is one more to wait for.
 */
async function makeOnceFree(
  edge: TransitionIdentity,
  make: () => Promise<boolean>,
): Promise<void> {
  for (;;) {
    for (let id = holderOf(edge); id !== undefined; id = holderOf(edge)) await saveMixNow(id);
    if (await inPairTurn(edge, make)) return;
    // The next turn is after the removal. On screen that one may have had
    // another technique, which was never sent.
    const isLeaving = [...mixesLeaving.values()].some(
      (mix) =>
        mix.sourceTrackId === edge.sourceTrackId && mix.targetTrackId === edge.targetTrackId,
    );
    // It was to have another technique, and was refused it.
    if (holderOf(edge) === undefined && !isLeaving) throw new TransitionConflictError();
  }
}

/**
 * Whether the server has answered for a new mix with the row of another one:
 * one that is on screen, or one it is about to be told to delete.
 */
const isAnothers = (tempId: string, { id }: WorkspaceTransition): boolean =>
  id !== tempId && (mixById(id) !== undefined || mixesLeaving.has(id));

/** Mixes that have been taken out, until the server has answered for that. */
const mixesLeaving = new Map<string, WorkspaceTransition>();

function sendMixRemoval(mix: WorkspaceTransition): Promise<void> {
  mixesLeaving.set(mix.id, mix);
  return inPairTurn(mix, async () => {
    try {
      await deleteTransitionRequest(mix.id);
    } finally {
      mixesLeaving.delete(mix.id);
    }
  });
}

/** Asks the server for a mix. */
async function makeMix(edge: TransitionIdentity, notes?: string): Promise<WorkspaceTransition> {
  try {
    return adaptTransition(
      await createTransitionRequest({
        fromTrackId: edge.sourceTrackId,
        toTrackId: edge.targetTrackId,
        technique: edge.technique,
        ...(notes === undefined ? {} : { notes }),
      }),
    );
  } catch (error) {
    const shown = useWorkspace.getState().transitions.map((tx) => edgeName(edgeOf(tx)));
    noteUnwanted(error, [edgeName(edge)], shown);
    throw error;
  }
}

/** What `sendMixFields` answers when another mix has to be saved before this one. */
const NOT_YET = Symbol("not yet");

/**
 * Sends some of what a mix is now. Resolves to why that was refused, or null.
 *
 * Whose technique it takes is looked at when its turn comes, too: the turn
 * before may have been the one that made a mix, and that mix can have been
 * given another technique while it was being made.
 *
 * `instead` is for values that are not the ones on screen: see `makeWay`.
 */
async function sendMixFields(
  id: string,
  save: MixSave,
  fields: readonly MixField[],
  instead: Partial<MixValues> = {},
): Promise<unknown> {
  const mix = mixById(id)!;
  const sent = { ...valuesOf(mix), ...instead };
  const entries = [...save.entries.keys()];
  const patch = pickFields(sent, fields) as Parameters<typeof updateTransition>[1];
  save.asked = patch.technique ?? null;
  const isHeld = () =>
    patch.technique !== undefined &&
    holderOf({ ...edgeOf(mix), technique: patch.technique }, id) !== undefined;
  try {
    const row = await inPairTurn(mix, async () => {
      if (isHeld()) return null;
      for (const field of fields) save.unheard.delete(field);
      return updateTransitionRequest(id, patch);
    });
    if (row === null) return NOT_YET;
    const answer = adaptTransition(row);
    const was = { ...save.confirmed, ...pickFields(sent, fields) };
    save.confirmed = valuesOf(answer);
    // What the DJ asked for is still to be sent, where this was not it.
    const agreed = fields.filter((field) => !(field in instead));
    if (agreed.includes("technique")) save.before = null;
    for (const entry of entries) {
      for (const field of agreed) save.entries.get(entry)?.delete(field);
      if (save.entries.get(entry)?.size === 0) save.entries.delete(entry);
    }
    const here = mixById(id);
    if (here !== undefined) {
      // Field by field: `adaptTransition` fills the columns the API does not
      // have with blanks, and one that has been changed since is the newer
      // claim.
      const unchanged = MIX_FIELDS.filter((field) => here[field] === was[field]);
      showMixValues(id, {
        ...pickFields(answer, unchanged),
        // Conditional because `tags` is optional here: writing an explicit
        // `undefined` over it is a different thing from leaving it alone.
        ...(answer.tags !== undefined ? { tags: answer.tags } : {}),
      });
    }
    return null;
  } catch (error) {
    if (mayBeDone(error)) {
      const now = mixById(id);
      for (const field of fields) {
        if (now?.[field] !== sent[field]) save.unheard.set(field, sent[field]);
      }
    }
    return error ?? new Error("The server refused the change.");
  } finally {
    save.asked = null;
    save.heard.keep();
    save.heard = promiseToKeep();
  }
}

/** Takes back what the server refused of a mix, where it has not been changed again since. */
function refuseMixFields(
  id: string,
  save: MixSave,
  sent: readonly MixField[],
  values: MixValues,
  error: unknown,
): void {
  // It has been taken out since, and the row went before the change got there.
  const isGone = mixById(id) === undefined;
  if (isGone && error instanceof ApiError && error.status === 404) return;
  // Or put back since, with what has now been refused.
  const here = mixById(idNow(id));
  const last = here ?? save.last ?? values;
  const fields = sent.filter((field) => last[field] === values[field]);
  if (fields.length === 0) return;

  const state = useWorkspace.getState();
  const name = mixName(state, here ?? { ...values, targetTrackId: "" });
  // One that made way for another goes back to the technique it had, if that
  // one has not taken it. That is one more change to send.
  const { before } = save;
  const isFreeAgain = before !== null && here !== undefined && isFreeTechnique(here, before);
  const back = isFreeAgain ? { ...save.confirmed, technique: before } : save.confirmed;
  if (fields.includes("technique")) save.before = null;
  showMixValues(idNow(id), pickFields(back, fields));
  for (const field of fields) forgetMixChange(id, save, field, values, back[field]);

  // It is the step that was refused, unless the edit it was of has turned out
  // to be one the server never took. Then there is nothing to try again.
  const isLeft = entryInFlight?.change.transitions.some(
    (row) => idNow(row.id) === id && fields.some((field) => field in (row.from ?? {})),
  );
  if (save.step !== null && isLeft && fields.every((field) => save.step?.fields.has(field))) {
    save.step.refusal = error;
    // All of the step can be tried again, so all of it is put back: also what
    // it only had to change here, because that had never been sent.
    const { from, to } = save.step;
    const others = [...save.step.fields].filter(
      (field) => !fields.includes(field) && mixById(id)?.[field] === to[field],
    );
    showMixValues(id, pickFields(from, others));
  } else {
    state.announceFailure(
      failureText(error, `Could not save the change to ${here === undefined ? "a mix" : name}.`),
    );
  }
}

/**
 * Takes a value the server refused out of the undo stack.
 *
 * A step back from it would undo something that never happened. Where several
 * edits led to it and an earlier one of them had been taken, what is left is
 * one step from before the first of them to what the server has, `confirmed`.
 * And a mix that has been taken out since is not to be put back with it.
 */
function forgetMixChange(
  id: string,
  save: MixSave,
  field: MixField,
  refused: MixValues,
  confirmed: MixValues[MixField],
): void {
  const unsettled = [...save.entries].flatMap(([entry, fields]) =>
    fields.has(field) ? [entry] : [],
  );
  for (const entry of unsettled) save.entries.get(entry)?.delete(field);
  const [first] = unsettled.sort((a, b) => a - b);

  correctHistory((entry) => {
    const index = entry.change.transitions.findIndex((row) => idNow(row.id) === idNow(id));
    const row = entry.change.transitions[index];
    if (!row?.from) return entry;
    const withRow = (next: RowChange<WorkspaceTransition>): HistoryEntry => ({
      ...entry,
      change: { ...entry.change, transitions: entry.change.transitions.with(index, next) },
    });
    if (row.to === null) {
      if (row.from[field] !== refused[field]) return entry;
      return withRow({ ...row, from: { ...row.from, [field]: confirmed } });
    }
    if (!unsettled.includes(entry.id) || !(field in row.from)) return entry;
    if (entry.id === first && row.from[field] !== confirmed) {
      return withRow({ ...row, to: { ...row.to, [field]: confirmed } });
    }
    const without = (values: Partial<WorkspaceTransition>) => {
      const { [field]: _, ...rest } = values;
      return rest;
    };
    const next = { ...row, from: without(row.from), to: without(row.to) };
    return Object.keys(next.from).length === 0 ? null : withRow(next);
  });
}

/** Forgets what was still to be sent of a mix, for one that is not there any more. */
function forgetMixSave(id: string, only = mixSaves.get(id)): void {
  if (only === undefined || mixSaves.get(id) !== only) return;
  if (only.timer !== null) clearTimeout(only.timer);
  mixSaves.delete(id);
}

/**
 * Holds what is still to be sent of a mix that is being taken out: the server
 * would answer that there is no such mix. Returns the save, for when it has
 * gone. Where the server refuses to take it out, `takeBack` goes on with it.
 */
function holdMixSave(removed: WorkspaceTransition): MixSave | undefined {
  const save = mixSaves.get(removed.id);
  if (save === undefined) return undefined;
  if (save.timer !== null) clearTimeout(save.timer);
  save.timer = null;
  save.last = valuesOf(removed);
  return save;
}

/**
 * Gives a mix that is on screen under a temporary id the row it has now.
 *
 * `asked` is what the server was asked to make, and `row` is what it has. What
 * the DJ has changed since is the newer claim, and is sent.
 */
function adoptMix(tempId: string, asked: MixValues, row: WorkspaceTransition): void {
  freeMixId(row.id, tempId);
  nameRow(tempId, row.id);
  const here = mixById(tempId);
  // Two were asked for in the same place, and the other was refused.
  if (here === undefined) inDoubt.add("graph");
  const since = here === undefined ? [] : fieldsChanged(asked, here);
  useWorkspace.setState((state) => ({
    transitions: state.transitions.map((tx) =>
      tx.id === tempId ? { ...row, ...pickFields(tx, since) } : tx,
    ),
    // Follow the id, so an inspector opened on the draft stays open on the
    // real row rather than emptying out when the swap lands.
    selectedTransitionId:
      state.selectedTransitionId === tempId ? row.id : state.selectedTransitionId,
  }));
  const entries = mixSaves.get(tempId)?.entries;
  forgetMixSave(tempId);
  // One that is left of the mix that had the row before is of no use any more.
  forgetMixSave(row.id);
  if (since.length === 0) return;
  const save = mixSaveOf(row.id, row);
  for (const [entry, fields] of entries ?? []) save.entries.set(entry, fields);
  void saveMixNow(row.id);
}

/**
 * The last request about each thing on the graph while it is open: a song on
 * the canvas by its track, and the mixes of two songs by both.
 */
const graphTurns = new Map<string, Promise<void>>();
/** When something was last asked for about each, or answered. */
const graphTurnAt = new Map<string, number>();

/** What a mix is called in `unwanted`: there is one per pair and technique. */
const edgeName = (edge: TransitionIdentity): string => `${pairOf(edge)} ${edge.technique}`;

const pairOf = ({
  sourceTrackId,
  targetTrackId,
}: Pick<TransitionIdentity, "sourceTrackId" | "targetTrackId">): string =>
  `${sourceTrackId} ${targetTrackId}`;

/**
 * Sends something about these once what was sent before it about any of them
 * has been answered. `send` must not wait for another turn at one of them.
 */
function inGraphTurn<T>(about: readonly string[], send: () => Promise<T>): Promise<T> {
  const before = [...new Set(about.flatMap((one) => graphTurns.get(one) ?? []))];
  const turn = before.length === 0 ? send() : Promise.all(before).then(send);
  const isDone = () => {
    for (const one of about) {
      graphTurnAt.set(one, tick());
      if (graphTurns.get(one) === done) graphTurns.delete(one);
    }
  };
  const done: Promise<void> = turn.then(isDone, isDone);
  for (const one of about) {
    graphTurnAt.set(one, tick());
    graphTurns.set(one, done);
  }
  return turn;
}

/**
 * The turn of a request about mixes of the same two songs.
 *
 * The server keeps one row per pair and technique, and one that was deleted is
 * made again under its old id. So a mix that is taken out and drawn again, or
 * put back, is the same row to it, and which request got there first would
 * decide what is left. What `send` does with an answer is part of the turn.
 */
const inPairTurn = <T>(
  pair: Pick<TransitionIdentity, "sourceTrackId" | "targetTrackId">,
  send: () => Promise<T>,
): Promise<T> => inGraphTurn([pairOf(pair)], send);

/**
 * The turn of a request about these songs on the canvas. The same goes for
 * them: there is one row per song, and placing it answers with that row while
 * it is there. A removal that gets there late would take off the very row that
 * was given to a song put straight back.
 */
const inSongTurn = <T>(
  songs: readonly { readonly trackId: string }[],
  send: () => Promise<T>,
): Promise<T> =>
  inGraphTurn(
    songs.map(({ trackId }) => trackId),
    send,
  );

/**
 * Takes the row of a mix back off the server that was removed here before the
 * server had answered for it. Never rejects.
 */
async function deleteUnwantedMix(mix: WorkspaceTransition): Promise<void> {
  try {
    await deleteTransitionRequest(mix.id);
  } catch (error) {
    const name = mixName(useWorkspace.getState(), mix);
    keepUnwanted(error, `Could not remove ${name}.${reasonOf(error)}`);
  }
}

/**
 * Those of these songs that are not on screen, whose rows are to be deleted.
 *
 * One can have been placed again by now: the server keeps one row per song, so
 * that is the row this one is given, or has been.
 */
function stillOff(nodes: readonly WorkspaceGraphNode[]): readonly WorkspaceGraphNode[] {
  const shown = useWorkspace.getState().nodes;
  const off = nodes.filter(({ trackId }) => !shown.some((node) => node.trackId === trackId));
  // The later one may still be refused, and then the row is there all the same.
  if (off.length < nodes.length) inDoubt.add("graph");
  return off;
}

/**
 * Takes songs off the canvas on the server, in their turn, as far as they are
 * still off the screen by then.
 */
const takeNodesOff = (
  graphId: string,
  nodes: readonly WorkspaceGraphNode[],
  isBatch = nodes.length > 1,
): Promise<void> =>
  inSongTurn(nodes, async () => {
    const off = stillOff(nodes);
    if (off.length === 0) return;
    if (isBatch) await removeNodesRequest(graphId, idsOf(off));
    else await removeNodeRequest(graphId, off[0]!.id);
  });

/** The same for songs on the canvas. */
function removeUnwantedNodes(graphId: string, nodes: readonly WorkspaceGraphNode[]): void {
  seeThrough(async () => {
    try {
      await takeNodesOff(graphId, nodes);
    } catch (error) {
      // One of them is gone already, for which the server refuses all of them.
      if (nodes.length > 1 && error instanceof ApiError && error.status === 404) {
        for (const node of nodes) removeUnwantedNodes(graphId, [node]);
        return;
      }
      const songs = titlesOf(
        useWorkspace.getState(),
        nodes.map((node) => node.trackId),
      );
      keepUnwanted(error, `Could not take ${songs} off the canvas.${reasonOf(error)}`);
    }
  });
}

/**
 * For a row the server would not let go of. It is there, so it is to be shown,
 * unless it is not: two that were made and taken out again can be one row.
 */
function keepUnwanted(error: unknown, message: string): void {
  const isGone = error instanceof ApiError && error.status === 404;
  if (!isGone) useWorkspace.getState().announceFailure(message);
  inDoubt.add("graph");
  settleSaveState();
}

/** "the Blend into Opus". */
const mixName = (
  state: WorkspaceState,
  tx: { readonly technique: string; readonly targetTrackId: string },
): string => `the ${techniqueSpec(tx.technique).label} into ${titleOf(state, tx.targetTrackId)}`;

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
 * failure does the oldest failure go, and never one that is kept: there are
 * fewer of those than there is room for.
 */
function pushMessage(
  messages: readonly WorkspaceMessage[],
  entry: WorkspaceMessage,
): WorkspaceMessage[] {
  const next = [...messages, entry];
  while (next.length > MESSAGE_CAP) {
    const transient = next.findIndex((message) => message.transient);
    const failure = next.findIndex((message) => !message.isKept);
    next.splice(Math.max(0, transient === -1 ? failure : transient), 1);
  }
  return next;
}

/** Shows failures that are not to be pushed out, in place of those that have gone. Gives their ids. */
export function showKept(gone: readonly number[], texts: readonly string[]): number[] {
  const kept = texts.map(
    (message): WorkspaceMessage => ({
      id: nextMessageId(),
      message,
      tone: "failure",
      transient: false,
      isKept: true,
    }),
  );
  if (gone.length + kept.length === 0) return [];
  useWorkspace.setState(({ messages }) => ({
    messages: kept.reduce(pushMessage, messages.filter(({ id }) => !gone.includes(id))),
  }));
  return kept.map(({ id }) => id);
}

/** Corrects a message that stands. It is no news, so it is not read aloud again. */
export function rewordMessage(id: number, text: string): void {
  const isSo = (held: WorkspaceMessage) => held.id !== id || held.message === text;
  if (useWorkspace.getState().messages.every(isSo)) return;
  useWorkspace.setState(({ messages }) => ({
    messages: messages.map((held) => (isSo(held) ? held : { ...held, message: text })),
  }));
}

/* --------------------------------------------------------------- history -- */

/**
 * Undo/redo, as what each edit changed plus an op list.
 *
 * Two representations because they answer two different questions. The change
 * is what the edit did on screen: the rows it touched, each as it was and as
 * it became, in every field — including the ones the API has no column for,
 * which is the only way `fx`, `warnings` and cue bindings come back at all.
 * The op list is what the *server* has to be told, and it is data rather than
 * closures so an entry survives being re-pushed after a failed revert and so
 * a test can assert what an undo will send.
 *
 * ## A step takes back its own edit, and nothing else
 *
 * Undo, redo and a refusal all do one thing: they take one change to its
 * other side on the workspace *as it is now* (`applyChange`). Entries used to
 * hold the whole graph and set from before and after the edit instead, and
 * putting one of those back also put back everything else in it: a trim the
 * server had refused since, a song it had never added, and not the edit made
 * while the request was open. The other way out was to keep the snapshots and
 * rewrite every one of them each time the server refused something, renamed a
 * row, or opened or renamed a set. An entry that only knows its own rows has
 * nothing in it to correct.
 *
 * One case is left, where a newer edit stands on top of a refused one: the
 * same song moved twice, and the first move refused. See `takeBack`.
 *
 * What is not exact, stated plainly: node and set-item ids change across a
 * remove and an undo, because there is no un-delete — the op re-creates the
 * row and `idNow` leads from the old id to the new one. A re-created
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

/**
 * A track's title, for an entry label.
 *
 * The control has to name its target — "Undo" alone, reached by keyboard with
 * no surrounding context, does not say what is about to change. The fallback
 * matches `removeNode`'s, so a track the library has not loaded yet still
 * produces a sentence.
 */
export function titleOf(state: Pick<WorkspaceState, "tracks">, trackId: string): string {
  return state.tracks.find((track) => track.id === trackId)?.title ?? "that track";
}

const sameEdge = (a: TransitionIdentity, b: TransitionIdentity): boolean =>
  a.sourceTrackId === b.sourceTrackId &&
  a.targetTrackId === b.targetTrackId &&
  a.technique === b.technique;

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

const idsOf = (rows: readonly { readonly id: string }[]): readonly string[] =>
  rows.map((row) => row.id);

/**
 * Where in `ids` a row goes to follow the row it follows in `order`.
 *
 * That row may have gone since, or not be known where `ids` come from, and
 * then it is the nearest one before it that can be found.
 */
export function indexAfter(ids: readonly string[], order: readonly string[], id: string): number {
  for (let index = order.indexOf(id) - 1; index >= 0; index -= 1) {
    const at = ids.indexOf(order[index]!);
    if (at !== -1) return at + 1;
  }
  return 0;
}

/** The rows that differ between two versions of a list. */
function rowChanges<Row extends { readonly id: string }>(
  before: readonly Row[],
  after: readonly Row[],
): readonly RowChange<Row>[] {
  if (before === after) return [];
  const [was, is] = [before, after].map((rows) => new Map(rows.map((row) => [row.id, row])));
  const order = { from: idsOf(before), to: idsOf(after) };
  const changes: RowChange<Row>[] = [];
  for (const id of new Set([...order.from, ...order.to])) {
    const [from, to] = [was!.get(id), is!.get(id)];
    if (from === undefined || to === undefined) {
      changes.push({ id, from: from ?? null, to: to ?? null, order });
    } else if (from !== to) changes.push({ id, ...changedFields(from, to), order: null });
  }
  return changes;
}

/** The fields two versions of a row disagree on. One that is absent is null. */
function changedFields<Row extends object>(
  before: Row,
  after: Row,
): { from: Partial<Row>; to: Partial<Row> } {
  const from: Partial<Row> = {};
  const to: Partial<Row> = {};
  for (const name of new Set(Object.keys({ ...before, ...after }) as (keyof Row)[])) {
    if ((before[name] ?? null) === (after[name] ?? null)) continue;
    Object.assign(from, { [name]: before[name] });
    Object.assign(to, { [name]: after[name] });
  }
  return { from, to };
}

/** What an edit did to the graph, from the workspace either side of it. */
function changeBetween(before: EditableSlices, after: EditableSlices): EditChange {
  return {
    ...NO_CHANGE,
    nodes: rowChanges(before.nodes, after.nodes).map((change) =>
      aboutSong(change, before.nodes),
    ),
    transitions: rowChanges(before.transitions, after.transitions),
  };
}

/** With whose place it is, for when the song has another row: see `nameNewRows`. */
function aboutSong(
  change: RowChange<WorkspaceGraphNode>,
  nodes: readonly WorkspaceGraphNode[],
): RowChange<WorkspaceGraphNode> {
  if (change.from === null || change.to === null) return change;
  const { trackId } = nodes.find(({ id }) => id === change.id)!;
  return { ...change, from: { trackId, ...change.from }, to: { trackId, ...change.to } };
}

type Side = "from" | "to";

const otherSide = (side: Side): Side => (side === "from" ? "to" : "from");

/** A list with some changes taken to one side of them, and the rest of it as it is. */
export function applyRows<Row extends { readonly id: string }>(
  rows: readonly Row[],
  changes: readonly RowChange<Row>[],
  side: Side,
): readonly Row[] {
  if (changes.length === 0) return rows;
  const next = [...rows];
  // First to last, so that each finds the row it follows already in place.
  const placeOf = ({ id, order }: RowChange<Row>) => order?.[side].indexOf(id) ?? 0;
  for (const change of [...changes].sort((a, b) => placeOf(a) - placeOf(b))) {
    const id = idNow(change.id);
    const at = next.findIndex((row) => row.id === id);
    const here = next[at];
    const wanted = change[side];
    if (wanted === null) {
      if (here !== undefined) next.splice(at, 1);
      continue;
    }
    // Put back some other way already, or gone since: there is nothing to do.
    const isMade = change[otherSide(side)] === null;
    if ((here === undefined) !== isMade) continue;

    const row = { ...here, ...wanted, id } as Row;
    if (change.order === null) {
      // Effects have no order: a new one is laid over the others.
      if (here === undefined) next.push(row);
      else next[at] = row;
      continue;
    }
    if (here !== undefined) next.splice(at, 1);
    next.splice(indexAfter(idsOf(next), change.order[side].map(idNow), id), 0, row);
  }
  return next;
}

/**
 * The selected track, once the set has these songs in it.
 *
 * A place in the set that was picked and is gone takes its track with it where
 * another copy of the song is left: what goes by the track alone would take
 * that for the one that was picked. Where none is left, the inspector goes on
 * showing the song. The place is remembered, and is the selected one again if
 * it comes back and nothing else has been picked since.
 */
export function trackSelectedIn(
  state: Pick<WorkspaceState, "selectedItemId" | "selectedTrackId" | "set">,
  items: readonly WorkspaceSetItem[],
): string | null {
  const { selectedItemId, selectedTrackId } = state;
  if (selectedItemId === null) return selectedTrackId;
  const itemId = idNow(selectedItemId);
  const item = items.find((candidate) => candidate.id === itemId);
  if (item !== undefined) return selectedTrackId ?? item.trackId;
  const isTaken =
    selectedSetItem(state) !== null && items.some(({ trackId }) => trackId === selectedTrackId);
  return isTaken ? null : selectedTrackId;
}

/** The workspace with one change to the graph taken to either side of it. */
function applyChange(
  state: WorkspaceState,
  change: EditChange,
  side: Side,
): EditableSlices & Pick<WorkspaceState, "selectedTransitionId"> {
  const transitions = applyRows(state.transitions, change.transitions, side);
  return {
    nodes: applyRows(state.nodes, change.nodes, side),
    transitions,
    set: state.set,
    // Selection is not an edit — stepping over one must not move the
    // inspector — but a selected transition that is gone would leave the
    // inspector describing nothing.
    selectedTransitionId: transitions.some((tx) => tx.id === state.selectedTransitionId)
      ? state.selectedTransitionId
      : null,
  };
}

/** An edit that is on screen, for the request that may yet be refused. */
interface Edit {
  /** Its history entry, or null when it went into a batch. */
  readonly entryId: number | null;
  readonly change: EditChange;
}

interface PendingEdit {
  readonly kind: EditKind;
  readonly label: string;
  /** The workspace as it was. What the edit changed is worked out from it. */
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
  readonly revert: EditOp[];
  readonly reapply: EditOp[];
} | null = null;

/**
 * Merges a refinement into the entry before it, or returns null.
 *
 * Only refinements coalesce, and only of the same transition inside
 * `HISTORY_COALESCE_MS`: typing "32" into a bar count is two changes and
 * holding a stepper is many, and one Cmd-Z has to take all of them back. A trim
 * and an effect that is nudged are refined with a held key in the same way.
 */
function coalesceRefinement(
  previous: HistoryEntry,
  entry: HistoryEntry,
): HistoryEntry | null {
  if (entry.at - previous.at > HISTORY_COALESCE_MS) return null;
  if (previous.kind !== "refine-transition" || entry.kind !== "refine-transition") {
    if (!isSameTrim(previous, entry) && !isSameEffectEdit(previous, entry)) return null;
    const { label, at } = entry;
    return { ...previous, label, change: followedBy(previous.change, entry.change), at };
  }
  // An edit the API cannot express carries no ops, and is a step of its own.
  if (previous.reapply.length === 0 || entry.reapply.length === 0) return null;
  const [first, last] = [previous.change.transitions[0], entry.change.transitions[0]];
  if (first === undefined || last === undefined || idNow(first.id) !== idNow(last.id)) return null;
  return {
    ...previous,
    label: entry.label,
    change: followedBy(previous.change, entry.change),
    at: entry.at,
  };
}

/**
 * Whether two steps are the same trim, made again. The in point and the out point
 * are two edits, however soon one follows the other.
 */
function isSameTrim(previous: HistoryEntry, entry: HistoryEntry): boolean {
  if (previous.kind !== "trim-item" || entry.kind !== "trim-item") return false;
  const [first, last] = [previous.change.items[0]!, entry.change.items[0]!];
  return idNow(first.id) === idNow(last.id) && fieldsOf(first) === fieldsOf(last);
}

/** The names of the fields a change is about, as one string to compare. */
const fieldsOf = (change: RowChange<object>): string =>
  Object.keys(change.to ?? {}).sort().join();

/** Two lots of changes to fields of the same rows as one: from before the first to after the last. */
export const followedRows = <Row>(
  earlier: readonly RowChange<Row>[],
  later: readonly RowChange<Row>[],
): readonly RowChange<Row>[] =>
  earlier.map((change) => {
    const next = later.find((other) => idNow(other.id) === idNow(change.id));
    if (next === undefined) return change;
    return {
      ...change,
      from: { ...next.from, ...change.from } as Partial<Row>,
      to: { ...change.to, ...next.to } as Partial<Row>,
    };
  });

const followedBy = (first: EditChange, last: EditChange): EditChange => ({
  nodes: followedRows(first.nodes, last.nodes),
  transitions: followedRows(first.transitions, last.transitions),
  items: followedRows(first.items, last.items),
  effects: followedRows(first.effects, last.effects),
});

/**
 * Commits one entry. Returns its id.
 *
 * Clearing `undoOffer` here is what makes the toast's Undo and Cmd-Z the same
 * operation rather than two that can point at different edits. A tool change
 * or a rail toggle pushes nothing, so the offer survives those — which is the
 * whole point of splitting the two channels.
 */
function commitHistory(edit: Omit<HistoryEntry, "id" | "at">): number {
  historySeq += 1;
  const state = useWorkspace.getState();
  const entry: HistoryEntry = { ...edit, id: historySeq, at: nowMs() };

  const previous = state.past[state.past.length - 1];
  // One that is about to be undone is not added to: that would undo this too.
  // Nor is one that is just being redone, and may be refused, or one from before
  // the edit an undo is still taking back: refused, that comes in between.
  const isKeptApart =
    (entryInFlight !== null && previous !== undefined && previous.id <= entryInFlight.id) ||
    queued.some((step) => "entryId" in step && step.entryId === previous?.id);
  const merged = previous === undefined || isKeptApart ? null : coalesceRefinement(previous, entry);
  const past = merged
    ? [...state.past.slice(0, -1), merged]
    : [...state.past, entry].slice(-HISTORY_LIMIT);

  useWorkspace.setState({ past, future: [], undoOffer: null });
  return merged ? merged.id : entry.id;
}

/** Records an edit to the graph that is on screen, or folds it into the open batch. */
function pushHistory({ before, ...edit }: PendingEdit): Edit {
  const change = changeBetween(before, useWorkspace.getState());
  if (openBatch !== null) {
    openBatch.revert.push(...edit.revert);
    openBatch.reapply.push(...edit.reapply);
    return { entryId: null, change };
  }
  return { entryId: commitHistory({ ...edit, change }), change };
}

/**
 * The entry of the step in flight, or null. A new edit empties the redo stack
 * the step has put it on, and a refusal still has to put it back where it was.
 */
let entryInFlight: HistoryEntry | null = null;
/** Corrects every entry there is, or drops those `correct` answers null for. */
function correctHistory(correct: (entry: HistoryEntry) => HistoryEntry | null): void {
  const each = (entries: readonly HistoryEntry[]) =>
    entries.flatMap((entry) => correct(entry) ?? []);
  useWorkspace.setState(({ past, future }) => ({ past: each(past), future: each(future) }));
  if (entryInFlight !== null) entryInFlight = correct(entryInFlight);
}

/**
 * Keeps the undo stack off an id the server is about to use for another mix.
 *
 * It gives a mix that is drawn the row of a deleted one with that technique,
 * and the stack can hold edits to the mix that had the row before. Those are
 * about the mix that stands in for it today, or about none until one does.
 */
function freeMixId(id: string, tempId: string): void {
  const now = idNow(id);
  if (now === idNow(tempId)) return;
  localSeq += 1;
  const to = now === id ? `${GONE_PREFIX}${localSeq}` : now;
  const next = (given: string) => (idNow(given) === now ? to : given);
  const each = (ops: readonly EditOp[]) =>
    ops.map((op) => ("transitionId" in op ? { ...op, transitionId: next(op.transitionId) } : op));
  correctHistory((entry) =>
    concerns(entry, new Set([now]))
      ? {
          ...entry,
          change: {
            ...entry.change,
            transitions: entry.change.transitions.map((row) => ({ ...row, id: next(row.id) })),
          },
          revert: each(entry.revert),
          reapply: each(entry.reapply),
        }
      : entry,
  );
}

/** An entry without what it did to one song on the canvas, or null if that was all of it. */
function withoutNode(entry: HistoryEntry, nodeId: string): HistoryEntry | null {
  const row = entry.change.nodes.find((change) => idNow(change.id) === nodeId);
  const trackId = useWorkspace.getState().nodes.find((node) => node.id === nodeId)?.trackId;
  const isOther = (op: EditOp) => op.op !== "moveNode" || op.trackId !== trackId;
  const [revert, reapply] = [entry.revert.filter(isOther), entry.reapply.filter(isOther)];
  if (revert.length + reapply.length === 0) return null;
  const nodes = entry.change.nodes.filter((change) => change !== row);
  return { ...entry, change: { ...entry.change, nodes }, revert, reapply };
}

/** Drops one entry, for a recovery that has already been taken another way. */
export function forgetHistoryEntry(id: number | null): void {
  if (id !== null) correctHistory((entry) => (entry.id === id ? null : entry));
}

/** Whether an entry is about any of these rows. */
const concerns = ({ change }: HistoryEntry, ids: ReadonlySet<string>): boolean =>
  [...change.nodes, ...change.transitions].some((row) => ids.has(idNow(row.id)));

/**
 * Takes a change to the graph that the server refused back off the screen, and
 * leaves alone what has been done since.
 *
 * `since` is the last entry made before the change. Edits newer than that may
 * be standing on it:
 *
 * - One that says where the same song goes, or what the same field is, still
 *   stands. The screen keeps it, and it now starts from where the refused
 *   change did, so that undoing it does not bring the refused one back.
 * - One to a row the server never made goes with the row.
 *
 * A change to the set is taken back in `state/set-saving.ts`.
 */
function takeBack(refused: EditChange, since: number): void {
  const unmade = new Set(
    [...refused.nodes, ...refused.transitions]
      .filter((row) => row.from === null)
      .map((row) => idNow(row.id)),
  );
  const isMoot = (entry: HistoryEntry) =>
    unmade.size > 0 && entry.id > since && concerns(entry, unmade);
  const inFlight = entryInFlight;

  useWorkspace.setState((state) => {
    let left = refused;
    // One that is being undone is on neither stack when something has been done
    // since. Refused, it goes back, and must not lead to such a song either.
    const undone = inFlight !== null && !state.past.some(({ id }) => id === inFlight.id);
    const entries = undone ? byAge([...state.past, inFlight]) : state.past;
    const corrected = entries
      .filter((entry) => !isMoot(entry))
      .map((entry) => {
        if (entry.id <= since) return entry;
        const nodes = handOver(left.nodes, entry.change.nodes);
        const transitions = handOver(left.transitions, entry.change.transitions);
        left = { ...left, nodes: nodes.left, transitions: transitions.left };
        return {
          ...entry,
          change: { ...entry.change, nodes: nodes.newer, transitions: transitions.newer },
        };
      });
    if (inFlight !== null) entryInFlight = corrected.find(({ id }) => id === inFlight.id) ?? null;
    const past = undone ? corrected.filter(({ id }) => id !== inFlight.id) : corrected;
    const { nodes, transitions } = state;
    return {
      ...applyChange(
        state,
        {
          ...NO_CHANGE,
          nodes: withRoom(left.nodes, nodes, (a, b) => a.trackId === b.trackId),
          transitions: withRoom(left.transitions, transitions, (a, b) =>
            sameEdge(edgeOf(a), edgeOf(b)),
          ),
        },
        "from",
      ),
      past,
      future: state.future.filter((entry) => !isMoot(entry)),
    };
  });
  for (const id of unmade) {
    cancelledTempIds.delete(id);
    forgetMixSave(id);
  }
  // A mix that is there after all, with what was still to be sent of it, unless
  // another has its place by now.
  for (const { id, to } of refused.transitions) {
    if (to !== null) continue;
    if (mixById(idNow(id)) === undefined) forgetMixSave(id);
    else void saveMixNow(idNow(id));
  }
  stopStandingIn([...refused.nodes, ...refused.transitions]);
}

/**
 * Has nothing stand in any more for a deleted row whose new one was not made. It
 * goes by its own id again, and the next undo starts from there.
 */
export function stopStandingIn(rows: readonly RowChange<object>[]): void {
  const unmade = new Set(rows.flatMap(({ id, from }) => (from === null ? [idNow(id)] : [])));
  for (const [id, next] of remade) if (unmade.has(next)) remade.delete(id);
}

/**
 * Leaves out the rows of a refused removal that something on screen has taken
 * the place of since: a song that has been placed again, or a mix that has been
 * drawn again. The server will answer for that one with the row it has kept.
 * Should it refuse, or the DJ take it back, there is still that row, so what
 * the server has is read once everything has been answered.
 */
function withRoom<Row extends { readonly id: string }>(
  changes: readonly RowChange<Row>[],
  shown: readonly Row[],
  isSamePlace: (a: Row, b: Row) => boolean,
): readonly RowChange<Row>[] {
  return changes.filter(({ id, from, to }) => {
    if (from === null || to !== null) return true;
    const instead = shown.find((row) => isSamePlace(row, from as Row));
    if (instead !== undefined && instead.id !== idNow(id)) inDoubt.add("graph");
    return instead === undefined;
  });
}

/** Gives a newer change what a refused one started from, wherever both say the same thing. */
export function handOver<Row>(
  refused: readonly RowChange<Row>[],
  newer: readonly RowChange<Row>[],
): { left: readonly RowChange<Row>[]; newer: readonly RowChange<Row>[] } {
  const left = [...refused];
  return {
    newer: newer.map((change) => {
      const index = left.findIndex((row) => idNow(row.id) === idNow(change.id));
      const under = left[index];
      if (!under?.from || !under.to || !change.from) return change;

      const from = { ...change.from };
      const rest = { ...under.from };
      for (const name of Object.keys(under.from) as (keyof Row)[]) {
        if (!(name in from)) continue;
        Object.assign(from, { [name]: under.from[name] });
        delete rest[name];
      }
      left[index] = { ...under, from: rest };
      return { ...change, from };
    }),
    left,
  };
}

/**
 * The edits that have been undone, by entry. An undo does not wait for the
 * edit to be answered, so the refusal can come after it.
 */
const undoneEntries = new Set<number>();

/** Whether two points of a song are the same one. They are rounded to be stored. */
const isSamePoint = (a: number | null, b: number | null): boolean =>
  a === null || b === null ? a === b : Math.abs(a - b) < 0.01;

/** Whether a song goes on in the next one from where it goes out, as in the halves of a split. */
function goesOnIn(first: WorkspaceSetItem, second: WorkspaceSetItem): boolean {
  const { outSeconds } = trimOf(first);
  return (
    first.trackId === second.trackId &&
    outSeconds !== null &&
    isSamePoint(outSeconds, trimOf(second).inSeconds)
  );
}

/** Takes back an edit to the graph the server refused, and the step that offered to undo it. */
function takeBackEdit({ entryId, change }: Edit): void {
  if (entryId !== null && undoneEntries.has(entryId)) {
    // It is off the screen already. What was not taken out is still there,
    // whatever comes of putting it back.
    const isRowLeft = [...change.nodes, ...change.transitions].some((row) => row.to === null);
    if (isRowLeft) inDoubt.add("graph");
    // And the step sends what was still to be sent of a mix.
    for (const { id, to } of change.transitions) if (to === null) forgetMixSave(id);
  } else {
    const entry = useWorkspace.getState().past.find((held) => held.id === entryId);
    // The entry's own copy where there is one: an older refusal may have moved
    // what it starts from since.
    takeBack(entry?.change ?? change, entryId ?? historySeq);
  }
  forgetHistoryEntry(entryId);
}

const isNodeBatch = ({ op }: EditOp): boolean => op === "placeNodes" || op === "removeNodes";

/**
 * Takes back only what an edit did to the nodes, where the server has made or
 * deleted a mix and then refused the songs that were to go with it.
 *
 * The mix stands, and so does the edit, which from here on is about the mix
 * alone. The arguments are those of `takeBack`.
 */
function takeBackNodes(entryId: number | null, change: EditChange, since: number): void {
  takeBack({ ...change, transitions: [] }, since);
  correctHistory((entry) =>
    entry.id !== entryId
      ? entry
      : {
          ...entry,
          change: { ...entry.change, nodes: [] },
          revert: entry.revert.filter((op) => !isNodeBatch(op)),
          reapply: entry.reapply.filter((op) => !isNodeBatch(op)),
        },
  );
}

/** "Opus", "Opus and Strobe", from track ids. */
const titlesOf = (state: WorkspaceState, trackIds: readonly string[]): string =>
  trackIds.map((trackId) => titleOf(state, trackId)).join(" and ");

/** What an error has to say, as a sentence with a space before it, or nothing. */
export function reasonOf(error: unknown): string {
  // What it says is where in the answer the reading of it stopped.
  if (error instanceof SyntaxError) return " The server's answer could not be read.";
  return error instanceof Error && error.message ? ` ${error.message.replace(/\.$/, "")}.` : "";
}

/** The failure that is on screen about each thing that was tried. */
const cards = new Map<string, number>();

/**
 * Says that something failed, in place of what was last said of trying the same.
 * With null, only takes that down: it has worked by now.
 */
export function announceOnce(about: string, message: string | null): void {
  const { announceFailure, dismissMessage } = useWorkspace.getState();
  const said = cards.get(about);
  if (said !== undefined) dismissMessage(said);
  cards.delete(about);
  if (message === null) return;
  announceFailure(message);
  const card = useWorkspace.getState().messages.at(-1);
  if (card !== undefined) cards.set(about, card.id);
}

/* ------------------------------------------------------ edits to the set -- */

/** What an edit changes in the set, and what is said of it. */
interface SetEditMade extends Partial<Pick<EditChange, "items" | "effects">> {
  readonly kind: EditKind;
  readonly label: string;
  readonly words: Words;
}

/** Whether a song can be cut in two at a moment of it. */
const isInside = ({ inSeconds, outSeconds }: WorkspaceSetItem, atSeconds: number): boolean =>
  atSeconds > (inSeconds ?? 0) && atSeconds < (outSeconds ?? Infinity);

/** What cutting a song in two does to an effect on it. */
function cutInTwo(
  effect: SetEffect,
  secondId: string,
  atSeconds: number,
): readonly RowChange<SetEffect>[] {
  const { first, second } = splitEffect(effect, atSeconds);
  if (second === null) return [];
  const rest = { ...effect, ...second, setItemId: secondId } as SetEffect;
  if (first === null) return [effectChange(effect.id, effect, rest)];
  const id = newEffectId();
  const { startSeconds } = effect;
  const shorter = effectChange(effect.id, effect, { ...effect, ...first } as SetEffect);
  return [
    // With where it is: it can only be put together again as long as it is there.
    {
      ...shorter,
      from: { startSeconds, ...shorter.from },
      to: { startSeconds, ...shorter.to },
    },
    effectChange(id, null, { ...rest, id }),
  ];
}

/** Those that are not known yet would be left on the wrong part of a song. */
function sayEffectsAreLoading(): boolean {
  if (areEffectsKnown()) return false;
  useWorkspace
    .getState()
    .announceFailure("This set's effects are still loading — try again in a moment.");
  return true;
}

/**
 * Puts an entry over the one that was made after it, as if it had been made last.
 *
 * It is to be undone, and there was no room for what that brings back. Effects have
 * now been taken off to make some, and undoing that first would fill the set again.
 * What comes back is not in the set, and those were, so either can go first.
 */
function putOnTop(entry: HistoryEntry): void {
  // One that a press already waits for is found by its id.
  if (queued.some((step) => "entryId" in step && step.entryId === entry.id)) return;
  historySeq += 1;
  const id = historySeq;
  useWorkspace.setState(({ past }) => ({
    past: [...past.filter((held) => held.id !== entry.id), { ...entry, id }],
  }));
  waitForRoomAs(id);
}

/** Shows an edit to the set, puts it on the undo stack as one step, and saves it. */
export function editSet({ kind, label, words, items = [], effects = [] }: SetEditMade): void {
  const before = setNow();
  const live = useWorkspace.getState().source === "live";
  showSet(applied({ items, effects }, before), () => ({ saveState: live ? "saving" : "unsaved" }));
  const isCut = kind === "split-item" || kind === "join-items";
  const change = { ...NO_CHANGE, items, effects };
  const unmade = useWorkspace.getState().past.at(-1);
  const entryId = commitHistory({ kind, label, change, revert: [], reapply: [] });
  const isMakingRoom = items.length === 0 && effects.every(({ to }) => to === null);
  if (unmade !== undefined && isMakingRoom && isWaitingForRoom(unmade.id)) putOnTop(unmade);
  if (!live) return;
  const about = { words, entryId, step: null, since: historySeq, isCut };
  void saveEdit({ items, effects }, before, about);
}

/** Whether an entry is of the set. One is of that or of the graph, and never of both. */
export const touchesSet = ({ change }: HistoryEntry): boolean =>
  change.items.length + change.effects.length > 0;

/* --------------------------------------------------- history: execution -- */

/** Refusals. The store announces these itself; callers must not repeat them. */
const REFUSE_PENDING = "That edit is still saving — try again in a moment.";
const REFUSE_NO_NODE = "That track is no longer on the canvas, so this cannot be undone.";
const REFUSE_NO_TRANSITION = "That transition no longer exists, so this cannot be undone.";
const REFUSE_NO_UNDO = "There is nothing to undo.";
const REFUSE_NO_REDO = "There is nothing to redo.";
const PARTIAL_TRANSITION =
  "Put the transition back, but could not restore its length and notes.";

/** An `EditOp` with every live id already looked up. */
type ResolvedOp =
  | {
      readonly kind: "placeNode";
      readonly trackId: string;
      readonly x: number;
      readonly y: number;
      /** What the row it makes is called until the server names it. See `nameNewRows`. */
      readonly tempId: string | null;
    }
  | { readonly kind: "removeNode"; readonly node: WorkspaceGraphNode }
  | {
      readonly kind: "placeNodes";
      readonly nodes: readonly TrackPlacement[];
      /** Aligned with `nodes`; null where the step has no row for one. */
      readonly tempIds: readonly (string | null)[];
    }
  | { readonly kind: "removeNodes"; readonly nodes: readonly WorkspaceGraphNode[] }
  | { readonly kind: "moveNode"; readonly nodeId: string; readonly x: number; readonly y: number }
  | {
      readonly kind: "createTransition";
      readonly edge: TransitionIdentity;
      readonly bars: number | null;
      readonly notes: string;
      readonly tempId: string;
    }
  | { readonly kind: "deleteTransition"; readonly mix: WorkspaceTransition }
  /** `from` is what the mix was before the step changed anything. */
  | {
      readonly kind: "patchTransition";
      readonly transitionId: string;
      readonly from: MixValues;
    };

function findNodeByTrack(
  state: EditableSlices,
  trackId: string,
): WorkspaceGraphNode | undefined {
  return state.nodes.find((node) => node.trackId === trackId);
}

/** Finishes a plan once the step is on screen, which is where its new rows are. */
type Plan = (shown: EditableSlices) => readonly ResolvedOp[];

type Resolution =
  | { readonly ok: true; readonly plan: Plan }
  | { readonly ok: false; readonly reason: string };

/**
 * Looks every op's target up *before* anything moves.
 *
 * An op that cannot be resolved aborts the whole step with the stacks
 * untouched, so a refused undo leaves the workspace exactly as it was. On the
 * graph, an op whose target is still under a temporary id refuses too: there
 * is no server row to address yet, and waiting a moment is a better answer
 * than entangling undo with the optimistic-create reconciliation. A song in
 * the set does not refuse, because its writes know how to wait: see `inTurn`
 * and `itemOnServer`.
 */
function resolvePlan(state: WorkspaceState, ops: readonly EditOp[]): Resolution {
  const plan: (ResolvedOp | ((shown: EditableSlices) => ResolvedOp))[] = [];

  for (const op of ops) {
    switch (op.op) {
      case "placeNode": {
        const { trackId, x, y } = op;
        plan.push((shown) => ({
          kind: "placeNode",
          trackId,
          x,
          y,
          tempId: findNodeByTrack(shown, trackId)?.id ?? null,
        }));
        break;
      }

      case "placeNodes": {
        const { nodes } = op;
        plan.push((shown) => ({
          kind: "placeNodes",
          nodes,
          tempIds: nodes.map(({ trackId }) => findNodeByTrack(shown, trackId)?.id ?? null),
        }));
        break;
      }

      case "removeNodes": {
        const nodes: WorkspaceGraphNode[] = [];
        for (const trackId of op.trackIds) {
          const node = findNodeByTrack(state, trackId);
          if (node === undefined) return { ok: false, reason: REFUSE_NO_NODE };
          if (isTempId(node.id)) return { ok: false, reason: REFUSE_PENDING };
          nodes.push(node);
        }
        plan.push({ kind: "removeNodes", nodes });
        break;
      }

      case "removeNode":
      case "moveNode": {
        const node = findNodeByTrack(state, op.trackId);
        if (node === undefined) return { ok: false, reason: REFUSE_NO_NODE };
        if (isTempId(node.id)) return { ok: false, reason: REFUSE_PENDING };
        if (op.op === "removeNode") plan.push({ kind: "removeNode", node });
        else {
          // Where the step leaves it. That is not always where the edit found
          // it: it can have been put back somewhere else since.
          plan.push(({ nodes }) => {
            const { id: nodeId, x, y } = nodes.find(({ id }) => id === node.id)!;
            return { kind: "moveNode", nodeId, x, y };
          });
        }
        break;
      }

      case "createTransition": {
        const { transitionId } = op;
        plan.push((shown) => {
          const id = idNow(transitionId);
          const tx = shown.transitions.find((held) => held.id === id)!;
          return {
            kind: "createTransition",
            edge: edgeOf(tx),
            bars: tx.bars,
            notes: tx.notes,
            tempId: id,
          };
        });
        break;
      }

      case "deleteTransition":
      case "patchTransition": {
        const tx = mixById(idNow(op.transitionId));
        if (tx === undefined) return { ok: false, reason: REFUSE_NO_TRANSITION };
        if (isTempId(tx.id)) return { ok: false, reason: REFUSE_PENDING };
        plan.push(
          op.op === "deleteTransition"
            ? { kind: "deleteTransition", mix: tx }
            : { kind: "patchTransition", transitionId: tx.id, from: valuesOf(tx) },
        );
        break;
      }

    }
  }
  return {
    ok: true,
    plan: (shown) => plan.map((op) => (typeof op === "function" ? op(shown) : op)),
  };
}

/**
 * Gives every row a step is about to make again a temporary id.
 *
 * The row it takes the place of is gone, and its id is one the server no
 * longer knows: a drag or a refinement made during the round trip would be
 * written against it. Every edit path treats a temporary id as "still
 * saving", and the step's own success handler swaps the server's id in.
 *
 * A node or a mix may have been removed before the request that makes it was
 * answered. That request is still open and answers for the row now that it is
 * back, so the row keeps the id it has. Returns those ids: the step has
 * nothing to send for them, and asking twice would have the first answer
 * delete what the second had been given.
 *
 * And there may be one in its place: a song that the server would not let go
 * of when the mix it came with was undone is on the canvas still. A track has
 * one node, so that is the one the step is about. That goes for a step that
 * moves a song or takes it off, too.
 */
function nameNewRows(
  { nodes, transitions }: EditableSlices,
  change: EditChange,
  side: Side,
): ReadonlySet<string> {
  const isNew = (row: RowChange<unknown>) =>
    row[side] !== null && row[otherSide(side)] === null;
  const awaited = new Set<string>();
  const nameAnew = (
    row: RowChange<unknown>,
    inItsPlace: { readonly id: string } | undefined,
    tempId: () => string,
  ) => {
    const id = idNow(row.id);
    if (inItsPlace !== undefined) standIn(id, inItsPlace.id);
    else if (cancelledTempIds.delete(id)) awaited.add(id);
    else remade.set(id, tempId());
  };
  for (const row of change.nodes.filter(isNew)) {
    const { trackId = "" } = row[side]!;
    const here = nodes.find((node) => node.trackId === trackId);
    nameAnew(row, here, () => tempNodeId(trackId));
  }
  for (const row of change.nodes.filter((one) => !isNew(one))) {
    const here = nodes.find(({ trackId }) => trackId === (row.from ?? row.to)?.trackId);
    if (here !== undefined) standIn(idNow(row.id), here.id);
  }
  for (const row of change.transitions.filter(isNew)) {
    const edge = edgeOf(row[side] as WorkspaceTransition);
    const here = transitions.find((tx) => sameEdge(edgeOf(tx), edge));
    nameAnew(row, here, tempTransitionId);
  }
  return awaited;
}

function requireGraphId(): string {
  const graphId = useWorkspace.getState().graphId;
  if (graphId === null) throw new NotAskedError("This workspace has no graph to write to.");
  return graphId;
}

/** The rows of songs that are going on the canvas, until the server names them. */
function newNodes(
  placements: readonly TrackPlacement[],
  live: boolean,
): readonly WorkspaceGraphNode[] {
  return placements.map(({ trackId, x, y }) => ({
    id: live ? tempNodeId(trackId) : `node-${trackId}`,
    trackId,
    x,
    y,
  }));
}

/**
 * Swaps the server's ids in for a batch of optimistic nodes.
 *
 * `tempIds[i]` is the temporary row `created[i]` answers for, or null when
 * nothing local stands for it. The same three cases `addTrackToGraph` handles
 * for one node: removed while the request was open (delete what was just
 * made), dragged while it was open (keep the local position and queue it), or
 * simply landed.
 */
function adoptPlacedNodes(
  graphId: string,
  created: readonly WorkspaceGraphNode[],
  tempIds: readonly (string | null)[],
): void {
  const orphans: WorkspaceGraphNode[] = [];
  const adopted = new Map<string, WorkspaceGraphNode>();
  created.forEach((node, index) => {
    const tempId = tempIds[index] ?? null;
    if (tempId === null) return;
    if (cancelledTempIds.delete(tempId)) orphans.push(node);
    else adopted.set(tempId, node);
  });

  if (orphans.length > 0) removeUnwantedNodes(graphId, orphans);
  if (adopted.size === 0) return;

  for (const [tempId, node] of adopted) nameRow(tempId, node.id);
  useWorkspace.setState((state) => ({
    nodes: state.nodes.map((node) => {
      const real = adopted.get(node.id);
      return real === undefined ? node : { ...real, x: node.x, y: node.y };
    }),
  }));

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
 * Makes a mix that an undo or a redo has put back on screen. Resolves to a
 * warning, or to null, and to false when it has to wait: see `makeOnceFree`.
 */
async function makeMixAgain(
  op: Extract<ResolvedOp, { readonly kind: "createTransition" }>,
): Promise<string | null | false> {
  const { edge, tempId } = op;
  const created = await makeMix(edge, op.notes);
  if (!cancelledTempIds.has(tempId) && isAnothers(tempId, created)) return false;

  // POST then PATCH: `POST /v1/transitions` has no `bars` field, and it
  // answers with the mix as it is when another window has made it since.
  // What is not as the step has it is a second call, which can fail on
  // its own.
  let { bars, notes } = op;
  let warning: string | null = null;
  if (created.bars !== bars || created.notes !== notes) {
    try {
      await updateTransitionRequest(created.id, {
        ...(created.bars !== bars ? { bars } : {}),
        ...(created.notes !== notes ? { notes } : {}),
      });
    } catch {
      ({ bars, notes } = created);
      warning = PARTIAL_TRANSITION;
    }
  }

  if (cancelledTempIds.delete(tempId)) {
    forgetMixSave(tempId);
    if (!isAnothers(tempId, created)) await deleteUnwantedMix(created);
    return warning;
  }

  // `confidence` is the server's freshly computed score, not the one it
  // had: it is deterministic over the same pair and technique, so it comes
  // back equal without being asserted. The rest it has no columns for.
  const { id, confidence, technique } = created;
  adoptMix(
    tempId,
    { technique: edge.technique, bars: op.bars, notes: op.notes },
    { ...(mixById(tempId) ?? created), id, confidence, technique, bars, notes },
  );
  return warning;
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
      const { tempId } = op;
      if (tempId === null) return null;

      // Removed again while the request was open: the row exists now and
      // nothing on the client points at it, so take it back out.
      if (cancelledTempIds.delete(tempId)) {
        removeUnwantedNodes(graphId, [created]);
        return null;
      }

      // Re-placed, not un-deleted: the row is gone, so this is a fresh node at
      // the same coordinates and its id changes under the history. The local
      // position is kept — the node may have been dragged meanwhile — and
      // queued under the real id if it differs from what was posted.
      nameRow(tempId, created.id);
      useWorkspace.setState((state) => ({
        nodes: state.nodes.map((node) =>
          node.id === tempId ? { ...created, x: node.x, y: node.y } : node,
        ),
      }));
      const placed = useWorkspace.getState().nodes.find((node) => node.id === created.id);
      if (placed !== undefined && (placed.x !== created.x || placed.y !== created.y)) {
        pendingPositions.set(created.id, { id: created.id, x: placed.x, y: placed.y });
        scheduleLayoutFlush();
      }
      return null;
    }

    case "removeNode":
      await takeNodesOff(requireGraphId(), [op.node]);
      return null;

    case "placeNodes": {
      const graphId = requireGraphId();
      const created = (await addNodesRequest(graphId, op.nodes)).map(adaptNode);
      adoptPlacedNodes(graphId, created, op.tempIds);
      return null;
    }

    case "removeNodes":
      await takeNodesOff(requireGraphId(), op.nodes, true);
      return null;

    case "moveNode":
      // Through the same debounced batch a drag uses, which owns its own
      // retry and conflict handling. Awaiting it here would serialise a
      // marquee undo behind one request per node.
      pendingPositions.set(op.nodeId, { id: op.nodeId, x: op.x, y: op.y });
      scheduleLayoutFlush();
      return null;

    case "createTransition": {
      let warning: string | null | false = null;
      await makeOnceFree(op.edge, async () => {
        warning = await makeMixAgain(op);
        return warning !== false;
      });
      return warning;
    }

    case "deleteTransition": {
      const { mix } = op;
      const save = holdMixSave(mix);
      await sendMixRemoval(mix);
      forgetMixSave(mix.id, save);
      return null;
    }

    case "patchTransition": {
      // The step has already put the values on the mix, so what is sent is what
      // is on screen, in turn with any change made to it just before.
      const { transitionId, from } = op;
      const save = mixSaveOf(transitionId, from);
      const here = mixById(transitionId);
      const to = here ? valuesOf(here) : from;
      const step = { fields: new Set(fieldsChanged(from, to)), from, to, refusal: null };
      save.step = step;
      await saveMixNow(transitionId);
      save.step = null;
      if (step.refusal !== null) throw step.refusal;
      return null;
    }

  }
}

/** A history step that is on screen. */
interface Step {
  readonly direction: "undo" | "redo";
  readonly entry: HistoryEntry;
  readonly plan: readonly ResolvedOp[];
  /** What it changed on screen, which is not always all the entry says. */
  readonly change: EditChange;
  /** The last edit made before it. */
  readonly since: number;
}

/** Oldest first, whatever order they were put there in. */
export const byAge = (entries: readonly HistoryEntry[]): readonly HistoryEntry[] =>
  [...entries].sort((a, b) => a.id - b.id);

/**
 * Sends a resolved step, and takes it back if the server refuses.
 *
 * Local state and the stacks must never diverge from what the server
 * accepted, so a failure takes the step's own change back off the screen and
 * returns the entry to the stack it came from. Edits made while the request
 * was open are newer than the entry and stay where they are, on screen and on
 * the stack: a refused undo goes back in underneath them.
 *
 * Three kinds of step hold more than one op. A marquee drag's do not await, so
 * none of them can fail here. Effects that were changed together are one op,
 * and at the first refusal all of them are put back. A mix that took
 * songs onto the canvas with it is
 * the mix first and then the songs: refused at the first, nothing has been
 * accepted, and refused at the second, the mix has. That one keeps the mix,
 * gives up on the songs and says so.
 */
async function runStep(step: Step): Promise<boolean> {
  const { direction, entry, plan, change, since } = step;
  const { graphId, setId } = useWorkspace.getState();
  const warnings: string[] = [];
  try {
    for (const [index, op] of plan.entries()) {
      try {
        const warning = await runOp(op);
        if (warning !== null) warnings.push(warning);
      } catch (error) {
        const isAfterMix = index > 0 && (op.kind === "placeNodes" || op.kind === "removeNodes");
        if (!isAfterMix || error instanceof GraphConflictError) throw error;
        const songs = titlesOf(
          useWorkspace.getState(),
          change.nodes.flatMap(({ from, to }) => (to ?? from)?.trackId ?? []),
        );
        warnings.push(
          op.kind === "placeNodes"
            ? `Put the mix back, but could not put ${songs} on the canvas.${reasonOf(error)}`
            : `Took the mix out, but could not take ${songs} off the canvas.${reasonOf(error)}`,
        );
        takeBackNodes(entry.id, change, since);
      }
    }
  } catch (error) {
    /*
     * A 409 from the graph means the rows this entry describes moved under
     * us — another window, another tab. Re-trying would replay an edit to a
     * graph that no longer exists, so the server's state is read back and the
     * stacks go with it, the same recovery a stale layout write gets.
     */
    if (error instanceof GraphConflictError && graphId !== null) {
      await reloadGraph(
        graphId,
        `Could not ${direction} ${entry.label}: the graph changed in another window, so it was reloaded.`,
      );
      return false;
    }

    // The workspace it was a step in has been closed.
    if (!isStillOpen({ graphId, setId })) return false;
    refuseStep(step, error);
    return false;
  }

  for (const warning of warnings) useWorkspace.getState().announceFailure(warning);
  return true;
}

const isStillOpen = (then: Pick<WorkspaceState, "graphId" | "setId">): boolean => {
  const { graphId, setId } = useWorkspace.getState();
  return graphId === then.graphId && setId === then.setId;
};

/** Takes a step on the graph the server refused off the screen, puts its entry back and says so. */
function refuseStep(step: Step, error: unknown): void {
  const { direction, entry, change, since } = step;
  if (direction === "undo") undoneEntries.delete(entry.id);
  else undoneEntries.add(entry.id);
  takeBack(change, since);
  const { past, future } = useWorkspace.getState();
  const others = (entries: readonly HistoryEntry[]) =>
    entries.filter((held) => held.id !== entry.id);
  const isCovered = past.some((held) => held.id > (direction === "undo" ? entry.id : since));
  // Another mix has the technique, and trying again does not change that. Left
  // on top, it would be in the way of every edit before it.
  const isHopeless = error instanceof TransitionConflictError;
  // None, when the edit it is of has turned out to be one the server refused.
  const back = entryInFlight === null || isHopeless ? [] : [entryInFlight];
  useWorkspace.setState({
    past: direction === "undo" ? byAge([...others(past), ...back]) : others(past),
    // A new edit is what empties the redo stack, and there has been one.
    future: direction === "undo" || isCovered ? others(future) : [...others(future), ...back],
  });
  // Names the step and says the entry is still there: the recovery from a
  // refused undo is to press Undo again, and the DJ has to be told that it
  // is still available rather than left guessing whether it was spent.
  const button = direction === "undo" ? "Undo" : "Redo";
  // Of more than one part, some can have been done, and has to be put right yet.
  const isUntouched = entry.reapply.length === 1 && !mayBeDone(error);
  const next = () => {
    if (entryInFlight === null) return "";
    if (isHopeless) return ` ${button} will skip it.`;
    if (!isCovered) return ` ${isUntouched ? "Nothing changed; " : ""}${button} will try it again.`;
    return ` What you have done since is kept${
      direction === "undo" ? ", and Undo takes that back first" : ""
    }.`;
  };
  useWorkspace
    .getState()
    .announceFailure(`Could not ${direction} ${entry.label}.${reasonOf(error)}${next()}`);
}

/** A press of undo or redo that has to wait, and the edit it was pressed for. */
interface QueuedStep {
  readonly direction: "undo" | "redo";
  readonly entryId: number;
}

/** A split or a join that has to wait. What it is of is looked at when its turn comes. */
interface QueuedCut {
  readonly name: "split" | "join";
  readonly take: () => void;
}

/**
 * Live steps that have to wait, oldest first.
 *
 * Steps run strictly one after another. Each is worked out against the
 * workspace *as the previous step left it* — a re-placed node only has its
 * server id once its POST is back — so three quick Cmd-Zs must be three
 * sequential round trips, not three plans built against the same stale ids.
 * One to the set waits for every edit to that as well (`isSetOpen`), and so does
 * a song that is to be cut or joined: until then it is not known what there is
 * to undo, or to cut. Queued rather than refused: pressing Undo repeatedly is how
 * anyone walks back several edits, and a "still saving" toast per press would
 * punish it.
 *
 * Each is for the edit that was next when it was pressed, not for whatever is
 * on top when its turn comes: an edit made in between is not what was meant.
 */
const queued: (QueuedStep | QueuedCut)[] = [];
let stepInFlight: Promise<void> | null = null;

/** How long one waits before that is said. */
const WAIT_TOLD_MS = 1_000;

function wait(step: QueuedStep | QueuedCut): void {
  queued.push(step);
  setTimeout(() => {
    if (queued[0] !== step) return;
    useWorkspace.getState().announce("That is done as soon as your last change is saved.");
  }, WAIT_TOLD_MS);
}

/** Drops the undos and redos that wait, after one that did not go as it was meant to. */
function dropSteps(): void {
  const cuts = queued.filter((step) => "take" in step);
  queued.splice(0, queued.length, ...cuts);
}

/**
 * Runs a split or a join as soon as everything that was done to the set before
 * it is saved, which is now unless something is still on its way.
 */
export function afterLastStep(name: "split" | "join", take: () => void): void {
  if (queued.length > 0 || stepInFlight !== null || isSetOpen()) wait({ name, take });
  else take();
}

/** Resolves once there may be no step in flight or queued any more, and nothing to save. */
const nextNews = (): Promise<unknown> =>
  Promise.race([stepInFlight ?? nextAnswer(), closed.promise]);

/**
 * Resolves once no undo or redo is in flight or queued.
 *
 * For callers that must observe the settled workspace — tests, and anything
 * that reloads. A failed step clears the queue, so this cannot wait on work
 * that will never run.
 */
export async function historySettled(): Promise<void> {
  while (stepInFlight !== null || queued.length > 0) await nextNews();
}

/** Who hears of each step as it is shown. */
const stepListeners = new Set<(direction: "undo" | "redo", entry: HistoryEntry) => void>();

/**
 * Calls `hear` with every undo and redo that is made, when it is made: one that
 * had to wait for another is not there to be named before. Returns what stops it.
 */
export function onHistoryStep(
  hear: (direction: "undo" | "redo", entry: HistoryEntry) => void,
): () => void {
  stepListeners.add(hear);
  return () => stepListeners.delete(hear);
}

/** Whether a step is on its way to the server, or waits to be, so that another would have to wait. */
export const isStepOpen = (): boolean => stepInFlight !== null || queued.length > 0;

/** The undo and redo stacks as they will be once the queued steps have been taken. */
function stacksAhead(): Pick<WorkspaceState, "past" | "future"> {
  let { past, future } = useWorkspace.getState();
  for (const step of queued) {
    // It is an edit, and that is what empties the redo stack.
    if ("take" in step) {
      future = [];
      continue;
    }
    const { direction, entryId } = step;
    const entry = [...past, ...future].find((held) => held.id === entryId);
    if (entry === undefined) continue;
    const isOnTop = past.at(-1) === entry;
    past = past.filter((held) => held !== entry);
    future = future.filter((held) => held !== entry);
    if (direction === "redo") past = byAge([...past, entry]);
    else if (isOnTop) future = [...future, entry];
  }
  return { past, future };
}

/** Takes the next queued step, once it does not have to wait any more. */
function nextStep(): void {
  const [next] = queued;
  if (next === undefined || stepInFlight !== null) return;
  if ("take" in next) {
    if (isSetOpen()) return;
    queued.shift();
    next.take();
    return nextStep();
  }

  const { announceFailure, past, future } = useWorkspace.getState();
  const stack = next.direction === "undo" ? past : future;
  const entry = stack.find((held) => held.id === next.entryId);
  if (entry !== undefined && touchesSet(entry) && isSetOpen()) return;
  queued.shift();
  if (entry === undefined) {
    // An edit that was made since has emptied the redo stack. Or the server has
    // refused the edit since, and that has been said.
    if (next.direction === "redo" && future.length === 0) {
      announceFailure(REFUSE_NO_REDO);
      dropSteps();
    }
  } else if (next.direction === "undo" && isBuiltOn(entry)) {
    announceFailure(`${entry.label} was not undone: a newer edit builds on it.`);
    dropSteps();
  } else if (takeStep(next.direction, entry) !== null) dropSteps();
  nextStep();
}

/** The set has nothing left to save, so whatever waited for that can go on. */
export function setIsQuiet(): void {
  nextStep();
  settleSaveState();
}

/** Whether two changes are of the same thing about the same row, or one is of all of it. */
const isSameField = <Row extends { readonly id: string }>(
  a: readonly RowChange<Row>[],
  b: readonly RowChange<Row>[],
): boolean =>
  a.some((one) =>
    b.some(
      (other) =>
        idNow(one.id) === idNow(other.id) &&
        (!one.from || !one.to || !other.from || !other.to ||
          Object.keys(one.from).some((field) => field in other.from!)),
    ),
  );

/**
 * Whether what an entry changed has been changed again by a newer one, so that
 * undoing just the older of them would take something of the newer with it, or
 * not lead back to where it started.
 */
function isBuiltOn(entry: HistoryEntry): boolean {
  const newer = useWorkspace.getState().past.filter((held) => held.id > entry.id);

  /** The songs it put in the set or took out, and any effects on them with them. */
  const songsOf = ({ kind, change }: HistoryEntry) =>
    change.items
      // What is on a joined song since may be over the part that would come off it.
      .filter(({ from, to }) => from === null || to === null || kind === "join-items")
      .map(({ id }) => idNow(id));
  const songsUnder = ({ change }: HistoryEntry) =>
    change.effects.flatMap(({ from, to }) =>
      [from?.setItemId, to?.setItemId].flatMap((id) => (id === undefined ? [] : [idNow(id)])),
    );
  const isOnSongOf = (above: HistoryEntry, below: HistoryEntry) => {
    const songs = songsOf(below);
    const about = [...songsUnder(above), ...above.change.items.map(({ id }) => idNow(id))];
    return about.some((id) => songs.includes(id));
  };
  // A place in the set is a place among the other songs.
  const isAboutOrder = ({ change }: HistoryEntry) => change.items.some((row) => row.order !== null);
  // There is one mix per pair and technique, and one node per song, so one that
  // was made or taken out since had the place this would go back to.
  const placesOf = ({ change }: HistoryEntry) => [
    ...change.nodes.flatMap(({ from, to }) => (from && to ? [] : [(from ?? to)?.trackId])),
    ...change.transitions.flatMap(({ id, from, to }) => {
      if (from && to && !("technique" in from)) return [];
      const mix = { ...mixById(idNow(id)), ...from, ...to };
      return [`${mix.sourceTrackId} ${mix.targetTrackId}`];
    }),
  ];
  // The set as it is may be past what the step starts from: an effect that was on
  // the first part of a joined song can be over the second by now.
  const isPast = touchesSet(entry) && newer.some(touchesSet);
  if (isPast && !holds(inverse(named(entry.change)), setNow())) return true;
  const places = placesOf(entry);
  return newer.some(
    (held) =>
      isSameField(held.change.nodes, entry.change.nodes) ||
      isSameField(held.change.transitions, entry.change.transitions) ||
      isSameField(held.change.items, entry.change.items) ||
      isSameField(held.change.effects, entry.change.effects) ||
      (isAboutOrder(held) && isAboutOrder(entry)) ||
      isOnSongOf(held, entry) ||
      isOnSongOf(entry, held) ||
      placesOf(held).some((place) => places.includes(place)),
  );
}

/** One step in either direction. Returns the refusal, or null. */
function stepHistory(direction: "undo" | "redo"): string | null {
  const { announce, announceFailure } = useWorkspace.getState();
  // One that is still waiting has not been made, so there is nothing to undo of it.
  const last = queued.at(-1);
  if (direction === "undo" && last !== undefined && "take" in last) {
    queued.pop();
    const text = `Called off the ${last.name}: it had not been made yet.`;
    announce(text);
    return text;
  }
  const { past, future } = stacksAhead();
  const entry = (direction === "undo" ? past : future).at(-1);
  if (entry === undefined) {
    const reason = direction === "undo" ? REFUSE_NO_UNDO : REFUSE_NO_REDO;
    announceFailure(reason);
    return reason;
  }
  if (isStepOpen() || (touchesSet(entry) && isSetOpen())) {
    wait({ direction, entryId: entry.id });
    return null;
  }
  return takeStep(direction, entry);
}

/** Shows a step and sends it. Returns the refusal, or null. */
const takeStep = (direction: "undo" | "redo", entry: HistoryEntry): string | null =>
  touchesSet(entry) ? takeSetStep(direction, entry) : takeGraphStep(direction, entry);

/** The stacks once a step has been taken over an entry. */
function stacksAfter(
  direction: "undo" | "redo",
  entry: HistoryEntry,
): Pick<WorkspaceState, "past" | "future"> {
  const { past, future } = useWorkspace.getState();
  const others = (entries: readonly HistoryEntry[]) => entries.filter(({ id }) => id !== entry.id);
  // An edit made since it was pressed leaves nothing to redo, as it would have
  // had the step not had to wait.
  const isOnTop = past.at(-1)?.id === entry.id;
  return direction === "undo"
    ? { past: others(past), future: isOnTop ? [...future, entry] : future }
    : { past: byAge([...others(past), entry]).slice(-HISTORY_LIMIT), future: others(future) };
}

/** Has the steps that wait go on once this one has been answered. */
function follow(entry: HistoryEntry, running: Promise<boolean>): void {
  const workspace = workspaceSeq;
  entryInFlight = entry;
  stepInFlight = running.then((isDone) => {
    if (workspace !== workspaceSeq) return;
    entryInFlight = null;
    stepInFlight = null;
    // The queued steps were pressed on the assumption this one would land.
    // It did not, and the failure has been said; running them anyway would
    // undo past an edit the DJ believes is still undone-able.
    if (!isDone) dropSteps();
    nextStep();
    settleSaveState();
  });
}

/** A step to the set: the edit the other way round, or once more. */
function takeSetStep(direction: "undo" | "redo", entry: HistoryEntry): string | null {
  const live = useWorkspace.getState().source === "live";
  const before = setNow();
  const step = (): SetChange => {
    const change = named(entry.change);
    return direction === "undo" ? inverse(change) : change;
  };
  if (!holds(step(), before)) {
    // Left on top, it would be in the way of every edit before it.
    forgetHistoryEntry(entry.id);
    const done = direction === "undo" ? "undone" : "redone";
    const reason = `${entry.label} can no longer be ${done}: the set has changed since.`;
    useWorkspace.getState().announceFailure(reason);
    return reason;
  }
  // A song that is put back is another row to the server than it was.
  if (live) {
    for (const { id, from, to } of step().items) {
      if (from === null) remade.set(idNow(id), newItemId(to?.trackId ?? ""));
    }
  }
  const change = step();
  showSet(applied(change, before), () => ({
    ...stacksAfter(direction, entry),
    // An offer standing over the edit we just stepped over would, if taken,
    // apply the same recovery a second time.
    undoOffer: null,
    saveState: live ? "saving" : "unsaved",
  }));
  for (const hear of [...stepListeners]) hear(direction, entry);
  if (!live) return null;

  const isCut = entry.kind === "split-item" || entry.kind === "join-items";
  const words = { attempt: `${direction} ${entry.label}` };
  const about = { words, entryId: null, step: { direction, entry }, since: historySeq, isCut };
  follow(entry, saveEdit(change, before, about));
  return null;
}

/** A step to the graph. */
function takeGraphStep(direction: "undo" | "redo", entry: HistoryEntry): string | null {
  const state = useWorkspace.getState();
  const live = state.source === "live";
  const ops = direction === "undo" ? entry.revert : entry.reapply;
  const side: Side = direction === "undo" ? "from" : "to";

  // Demo mode only changes the screen and is exact — there is no server to
  // tell, so there is nothing to resolve and nothing that can refuse.
  const resolved: Resolution = live ? resolvePlan(state, ops) : { ok: true, plan: () => [] };
  if (!resolved.ok) {
    // What it was about is gone for good. Left on top, it would be in the way
    // of every edit before it.
    if (resolved.reason !== REFUSE_PENDING) forgetHistoryEntry(entry.id);
    useWorkspace.getState().announceFailure(resolved.reason);
    return resolved.reason;
  }

  if (direction === "undo") undoneEntries.add(entry.id);
  else undoneEntries.delete(entry.id);
  const awaited = live ? nameNewRows(state, entry.change, side) : new Set<string>();
  const shown = applyChange(state, entry.change, side);
  // A refused change to a mix is taken back where it is saved, to what the server
  // has. That need not be what this step started from.
  const isSavedApart = ops.some((op) => op.op === "patchTransition");
  const change = changeBetween(state, isSavedApart ? state : shown);
  useWorkspace.setState({
    ...shown,
    ...stacksAfter(direction, entry),
    // An offer standing over the edit we just stepped over would, if taken,
    // apply the same recovery a second time.
    undoOffer: null,
    saveState: live ? "saving" : "unsaved",
  });
  for (const hear of [...stepListeners]) hear(direction, entry);

  if (!live) return null;
  const plan = resolved.plan(shown).filter((op) => {
    const isMaking = op.kind === "placeNode" || op.kind === "createTransition";
    return !(isMaking && op.tempId !== null && awaited.has(op.tempId));
  });
  // Before it is sent: a refusal corrects the entry that is in flight.
  entryInFlight = entry;
  follow(entry, runStep({ direction, entry, plan, change, since: historySeq }));
  return null;
}

/* ----------------------------------------------------------- set switching -- */

/**
 * Resolves once no set write, undo or redo is open or queued.
 *
 * A switch waits for these before it swaps the set: a request always reaches the
 * right set, but its *answer* is taken for whichever is open when it returns.
 */
export async function setWritesSettled(): Promise<void> {
  while (hasUnsavedEdits() || isStepOpen()) await nextNews();
}

/** How long leaving a set waits for a server that does not answer. */
const LEAVE_LIMIT_MS = 5_000;

/**
 * The same, for what is about to leave the open set. Rejects when that would have
 * to wait for a server that is away: what is still to be sent is only known here,
 * and would be lost with the set.
 */
async function readyToLeave(): Promise<void> {
  while (hasUnsavedEdits() || isStepOpen()) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const isLate = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, LEAVE_LIMIT_MS);
    });
    await Promise.race([setWritesSettled(), isLate]);
    clearTimeout(timer);
    if (!isSetStuck()) continue;
    const { name } = useWorkspace.getState().set;
    throw new NotAskedError(
      `Your last changes to ${name} are not saved yet: the server does not answer. ${name} stays open until they are, so that they are not lost.`,
    );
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
    await readyToLeave();
    const { startedAt, data: adapted } = await timedRead(load);
    if (ticket !== switchTicket) return false;
    await readyToLeave();
    if (ticket !== switchTicket) return false;
    openSet(adapted, startedAt, verb);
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

/**
 * What of one stack survives opening another set.
 *
 * An entry that edited the old set cannot be stepped over any more: its ops
 * would run against the new set. Dropping only those would leave graph
 * entries either side of the gap, and undoing past the gap would silently
 * skip an edit the server still has. So the stack is cut at the newest such
 * entry, and what is kept is the graph edits made since. Both stacks are
 * oldest first with the next step last, so the same cut works for each.
 */
function historyForSet(
  entries: readonly HistoryEntry[],
): { kept: readonly HistoryEntry[]; dropped: number } {
  let cut = -1;
  entries.forEach((entry, index) => {
    if (touchesSet(entry)) cut = index;
  });
  return { kept: entries.slice(cut + 1), dropped: cut + 1 };
}

/**
 * Puts a loaded set on screen. Synchronous, so nothing can interleave.
 *
 * `startedAt` is when the read of it began. What has been saved of a song since
 * is not in it, and neither is what a later read of the library has found.
 * `lead` is said first, for an open that is the second half of something
 * else: one message, so "deleted" is not overwritten by "opened".
 */
function openSet(
  adapted: AdaptedSet,
  startedAt: number,
  verb: "Opened" | "Created",
  lead = "",
): void {
  const current = useWorkspace.getState();
  const held = new Map(current.tracks.map((track) => [track.id, track]));
  const itemTracks = adapted.itemTracks.map((track) =>
    withSavedSince(track, held.get(track.id), startedAt),
  );
  const past = historyForSet(current.past);
  const future = historyForSet(current.future);

  useWorkspace.setState({
    setId: adapted.set.id,
    set: adapted.set,
    switchingSetId: null,
    // Inline first, as in `hydrateLive`: an item whose track is not in the
    // library page would otherwise render as a gap in the timeline.
    tracks:
      libraryReadAt > startedAt
        ? mergeTracks(current.tracks, itemTracks)
        : mergeTracks(itemTracks, current.tracks),
    past: past.kept,
    future: future.kept,
    // An offer describes the workspace before the switch; taking it now
    // could act on the set that is no longer open.
    undoOffer: null,
    // The booth counts positions in the open set's running order.
    boothOpen: false,
  });
  rememberActiveSet(adapted.set.id);
  // What was heard of too late may have been done after this was read.
  if (doubtedSets.delete(adapted.set.id)) doubtSet();
  settleSaveState();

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
export function closeSet(): void {
  const current = useWorkspace.getState();
  useWorkspace.setState({
    setId: null,
    set: EMPTY_SET,
    past: historyForSet(current.past).kept,
    future: historyForSet(current.future).kept,
    undoOffer: null,
    boothOpen: false,
  });
  rememberActiveSet(null);
  settleSaveState();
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

/* ---------------------------------------------------------- track energy -- */

/**
 * One track's energy write: what the server last confirmed, and what the DJ
 * has asked for since.
 */
interface EnergyWrite {
  /** The rating to fall back to if the write is refused. */
  confirmed: number | null;
  /** When that was saved, or the read of it began. */
  confirmedAt: number;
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

async function flushTrackEnergy(trackId: string): Promise<void> {
  const write = energyWrites.get(trackId);
  if (write === undefined) return;

  const sending = write.wanted;
  try {
    write.confirmed = (
      await answered(() => updateTrackEnergy(trackId, sending), `rating ${trackId}`)
    ).energy;
    write.confirmedAt = tick();
  } catch (error) {
    // The server may have it all the same, so one asked for since is sent.
    if (mayBeDone(error) && write.wanted !== sending) {
      await flushTrackEnergy(trackId);
      return;
    }
    // Everything asked for since is dropped with it: those ratings were made
    // on top of one the server never took.
    energyWrites.delete(trackId);
    // A read that began before this can know better: another window's rating.
    energyEditedAt.set(trackId, write.confirmedAt);
    applyTrackEnergy(trackId, write.confirmed);
    settleSaveState();
    const state = useWorkspace.getState();
    const title = state.tracks.find((track) => track.id === trackId)?.title ?? "that track";
    state.announceFailure(
      `Could not save the energy rating for ${title}, so it is back to ${ratingText(
        write.confirmed,
      )}. ${error instanceof Error ? error.message : ""}`.trim(),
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
  settleSaveState();
}

/** "not rated", "4 of 5". */
const ratingText = (energy: number | null): string =>
  energy === null ? "not rated" : `${energy} of 5`;

/** The same for a rating the server never answered for. */
async function readRatingAgain(trackId: string): Promise<() => void> {
  const { data, response } = await inTime(() =>
    api.GET("/v1/tracks/{trackId}", { params: { path: { trackId } } }),
  );
  // It has been taken out of the library since, and its rating with it.
  if (data === undefined && response.status === 404) return () => {};
  if (data === undefined) throw new ApiError("Could not read the track.", response.status);
  const { energy } = data;
  return () => {
    const state = useWorkspace.getState();
    const track = state.tracks.find(({ id }) => id === trackId);
    if (track === undefined || track.energy === energy) return;
    energyEditedAt.set(trackId, tick());
    applyTrackEnergy(trackId, energy);
    state.announceFailure(
      `The energy rating for ${track.title} was saved after all: it is ${ratingText(energy)}.`,
    );
  };
}

/** Whether the server says that there is no such set. Not where it says nothing. */
const isSetGone = (setId: string): Promise<boolean> =>
  inTime(() => getSet(setId)).then(() => false, isNotFound);

/** Writes a set's new name into the open set. */
export function applySetName(setId: string, name: string): void {
  useWorkspace.setState((state) =>
    state.set.id === setId ? { set: { ...state.set, name } } : {},
  );
}

/* ------------------------------------------------------------------ store -- */

const initial = loadPersisted();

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
    const transitions = takeRows(state.transitions, graph.transitions, asStored);
    const isSame =
      nodes === state.nodes &&
      transitions === state.transitions &&
      graph.graphVersion === state.graphVersion;
    if (isSame) return;

    set({
      graphVersion: graph.graphVersion,
      nodes,
      transitions,
      tracks: mergeTracks(state.tracks, graph.nodeTracks),
      ...(transitions.some((tx) => tx.id === state.selectedTransitionId)
        ? {}
        : { selectedTransitionId: null }),
    });
  },

  replaceTracks: (tracks, { truncated, startedAt }) => {
    const isRead = startedAt !== undefined;
    if (isRead && startedAt <= libraryReadAt) return;
    const readAt = startedAt ?? tick();
    if (isRead) libraryReadAt = readAt;

    const state = get();
    const held = new Map(state.tracks.map((track) => [track.id, track]));
    const read = tracks.map((track) => {
      const here = held.get(track.id);
      if (!isRead && track !== here) detailsSavedAt.set(track.id, readAt);
      return withSavedSince(track, here, readAt);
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
    const isUnsaved = hasOpenWork();
    // A switch still loading belongs to the workspace this puts away.
    switchTicket += 1;
    set({ ...DEMO_WORKSPACE, saveState: "saved" });
    if (isUnsaved) {
      get().announceFailure(
        "Your last changes may not be saved: the workspace was closed before the server had answered for them.",
      );
    }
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
      before,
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
    const { items } = get().set;
    const moved = items[from];
    if (moved === undefined || to < 0 || to >= items.length || from === to) return;

    // Splice-move, not swap: dragging track 1 to position 4 must shift 2–4
    // left, not trade places with 4.
    const order = idsOf(items);
    const next = order.toSpliced(from, 1).toSpliced(to, 0, moved.id);
    const what = `${titleOf(get(), moved.trackId)} in the set`;
    editSet({
      kind: "reorder-set",
      label: `Move ${what}`,
      items: [{ id: moved.id, from: {}, to: {}, order: { from: order, to: next } }],
      words: { attempt: `move ${what}` },
    });
  },

  addTrackToSet: (trackId, position) => {
    const { source, setId, set: open } = get();
    const live = source === "live";
    if (live && setId === null) {
      get().announce("This workspace has no set yet. Create one from the set menu in the top bar.");
      return;
    }

    // Optimistic, under a temporary id — a drop that waits for a round trip
    // before drawing anything reads as a failed drop.
    const id = newItemId(trackId);
    const order = idsOf(open.items);
    const at = Math.max(0, Math.min(order.length, position ?? order.length));
    const what = `${titleOf(get(), trackId)} to the set`;
    editSet({
      kind: "add-to-set",
      label: `Add ${what}`,
      items: [
        {
          id,
          from: null,
          to: { id, trackId, notes: null },
          order: { from: order, to: order.toSpliced(at, 0, id) },
        },
      ],
      words: { attempt: `add ${what}` },
    });
  },

  // An id may have been taken from the screen before the server answered for
  // the song: a trim handle is held for longer than that.
  removeSetItem: (givenId) => {
    const id = idNow(givenId);
    const { items, effects } = setNow();
    const removed = items.find((item) => item.id === id);
    if (removed === undefined) return;
    const order = idsOf(items);
    const what = `${titleOf(get(), removed.trackId)} from the set`;
    editSet({
      kind: "remove-from-set",
      label: `Remove ${what}`,
      items: [
        { id, from: removed, to: null, order: { from: order, to: order.filter((one) => one !== id) } },
      ],
      // They go with the song, so the step back is of them as well.
      effects: effects.flatMap((effect) =>
        effect.setItemId === id ? [effectChange(effect.id, effect, null)] : [],
      ),
      words: { attempt: `remove ${what}` },
    });
  },

  trimSetItem: (givenId, points) => {
    const id = idNow(givenId);
    const item = get().set.items.find((held) => held.id === id);
    if (item === undefined || sameTrim(item, points)) return false;
    const title = titleOf(get(), item.trackId);
    editSet({
      kind: "trim-item",
      label: `Trim ${title}`,
      items: [{ id, ...changedFields(item, { ...item, ...points }), order: null }],
      words: { attempt: `trim ${title}`, instead: "it plays as it did before" },
    });
    return true;
  },

  splitSetItem: (givenId, atSeconds) => {
    const itemId = idNow(givenId);
    const { items, effects } = setNow();
    const index = items.findIndex((held) => held.id === itemId);
    const item = items[index];
    if (item === undefined || !isInside(item, atSeconds)) return null;
    if (sayEffectsAreLoading()) return null;

    const { trackId, outSeconds = null } = item;
    const id = newItemId(trackId);
    const second: WorkspaceSetItem = { id, trackId, notes: null, inSeconds: atSeconds, outSeconds };
    const order = idsOf(items);
    const title = titleOf(get(), trackId);
    editSet({
      kind: "split-item",
      label: `Split ${title}`,
      items: [
        { id: itemId, from: { outSeconds }, to: { outSeconds: atSeconds }, order: null },
        {
          id,
          from: null,
          to: second,
          order: { from: order, to: order.toSpliced(index + 1, 0, id) },
        },
      ],
      effects: effects.flatMap((effect) =>
        effect.setItemId === itemId ? cutInTwo(effect, id, atSeconds) : [],
      ),
      words: {
        attempt: `split ${title}`,
        instead: "it is one clip again",
        again: () => {
          const left = get().set.items.find((held) => held.id === idNow(itemId));
          return left && isInside(left, atSeconds) ? "Press S again to split." : null;
        },
      },
    });
    return id;
  },

  joinSetItems: (givenFirstId, givenSecondId) => {
    const { items, effects } = setNow();
    const index = items.findIndex((held) => held.id === idNow(givenFirstId));
    const [first, second] = [items[index], items[index + 1]];
    if (first === undefined || second === undefined || !goesOnIn(first, second)) return false;
    if (second.id !== idNow(givenSecondId)) return false;
    if (sayEffectsAreLoading()) return false;

    const order = idsOf(items);
    const title = titleOf(get(), first.trackId);
    editSet({
      kind: "join-items",
      label: `Join ${title}`,
      items: [
        { id: first.id, ...changedFields(first, joinedItem(first, second)), order: null },
        {
          id: second.id,
          from: second,
          to: null,
          order: { from: order, to: order.toSpliced(index + 1, 1) },
        },
      ],
      effects: effects.flatMap((effect): readonly RowChange<SetEffect>[] => {
        if (effect.setItemId === second.id) {
          return [effectChange(effect.id, effect, { ...effect, setItemId: first.id })];
        }
        // One past the end of the first part is none of the second's, and stays
        // where it is when that is made again.
        const { id, setItemId, startSeconds } = effect;
        if (setItemId !== first.id || startSeconds < first.outSeconds!) return [];
        return [{ id, from: { startSeconds }, to: { startSeconds }, order: null }];
      }),
      words: {
        attempt: `join ${title}`,
        instead: "it is still in two parts",
        again: () => {
          const left = get().set.items;
          const at = left.findIndex((held) => held.id === idNow(first.id));
          const [one, other] = [left[at], left[at + 1]];
          return one && other && goesOnIn(one, other) ? "Press J again to join." : null;
        },
      },
    });
    return true;
  },

  addTrackToGraph: (trackId, x, y) => {
    const before = get();
    if (before.nodes.some((node) => node.trackId === trackId)) return;

    const recordPlace = () =>
      pushHistory({
        kind: "place-track",
        label: `Place ${titleOf(before, trackId)}`,
        before,
        revert: [{ op: "removeNode", trackId }],
        reapply: [{ op: "placeNode", trackId, x, y }],
      });

    if (before.source !== "live") {
      set((state) => ({
        nodes: [...state.nodes, { id: `node-${trackId}`, trackId, x, y }],
        selectedTrackId: trackId,
        selectedTransitionId: null,
        selectedItemId: null,
        saveState: "unsaved",
      }));
      recordPlace();
      return;
    }

    const graphId = before.graphId;
    if (graphId === null) return;

    // Placed immediately under a temporary id, then reconciled. A drop that
    // waits for a round trip before drawing anything reads as a failed drop.
    const tempId = tempNodeId(trackId);
    set((state) => ({
      nodes: [...state.nodes, { id: tempId, trackId, x, y }],
      selectedTrackId: trackId,
      selectedTransitionId: null,
      selectedItemId: null,
      saveState: "saving",
    }));
    const edit = recordPlace();

    seeThrough(async () => {
      try {
        const created = adaptNode(await addNodeRequest(graphId, { trackId, x, y }));

        // Removed while this was open. The row exists now and nothing on the
        // client references it, so delete what we just made.
        if (cancelledTempIds.delete(tempId)) {
          removeUnwantedNodes(graphId, [created]);
          return;
        }

        nameRow(tempId, created.id);
        set((state) => ({
          // Swapped in place: the node may have been dragged while the request
          // was open, so the server's id is taken but the local position kept,
          // and that position is then queued under the real id.
          nodes: state.nodes.map((node) =>
            node.id === tempId ? { ...created, x: node.x, y: node.y } : node,
          ),
        }));

        const placed = get().nodes.find((node) => node.id === created.id);
        if (placed && (placed.x !== created.x || placed.y !== created.y)) {
          pendingPositions.set(created.id, { id: created.id, x: placed.x, y: placed.y });
          scheduleLayoutFlush();
        }
      } catch (error) {
        takeBackEdit(edit);
        get().announceFailure(
          failureText(error, `Could not place ${titleOf(before, trackId)} on the canvas.`),
        );
      }
    });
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
    const additions = newNodes(placements, live);

    set((state) => ({
      nodes: [...state.nodes, ...additions],
      selectedTrackId: trackIds[0] ?? null,
      selectedTransitionId: null,
      selectedItemId: null,
      // One track is an ordinary selection; several are the canvas's group,
      // which is what lets the block be dragged as one straight away.
      multiSelectedTrackIds: trackIds.length > 1 ? trackIds : [],
      saveState: live ? "saving" : "unsaved",
    }));

    const edit = pushHistory({
      kind: "place-tracks",
      label:
        trackIds.length === 1
          ? `Place ${titleOf(before, trackIds[0]!)}`
          : `Place ${trackIds.length} tracks`,
      before,
      revert: [{ op: "removeNodes", trackIds }],
      reapply: [{ op: "placeNodes", nodes: placements }],
    });

    const outcome: PlaceTracksOutcome = { placed: trackIds, skipped, refused: null };
    if (!live || graphId === null) return outcome;

    seeThrough(async () => {
      try {
        const created = (await addNodesRequest(graphId, placements)).map(adaptNode);
        adoptPlacedNodes(graphId, created, idsOf(additions));
      } catch (error) {
        takeBackEdit(edit);
        set((state) => ({
          multiSelectedTrackIds: state.multiSelectedTrackIds.filter(
            (id) => !trackIds.includes(id),
          ),
        }));
        get().announceFailure(
          error instanceof Error && error.message
            ? `Could not place ${trackIds.length === 1 ? "that track" : `those ${trackIds.length} tracks`}. ${error.message.replace(/\.$/, "")}.`
            : "Could not place those tracks.",
        );
      }
    });

    return outcome;
  },

  createTransition: (sourceTrackId, targetTrackId, technique) => {
    const before = get();
    const live = before.source === "live";
    const refuse = (refused: string): DrawTransitionOutcome => ({ refused, placed: [] });

    // A track does not mix into itself. The API rejects this too, but a round
    // trip to be told so would leave the drag looking like it worked.
    if (sourceTrackId === targetTrackId) return refuse("A track cannot mix into itself.");

    // The unique constraint includes technique, and the API answers an exact
    // repeat with the row that is there, which looks like success. Refusing
    // here is what makes it visible, and selecting the existing edge is the
    // useful thing to do with the gesture.
    const existing = before.transitions.find(
      (tx) =>
        tx.sourceTrackId === sourceTrackId &&
        tx.targetTrackId === targetTrackId &&
        tx.technique === technique,
    );
    if (existing) {
      set({
        selectedTransitionId: existing.id,
        selectedTrackId: null,
        selectedItemId: null,
        multiSelectedTrackIds: [],
      });
      return refuse("Those tracks are already connected with that technique.");
    }

    const tempId = tempTransitionId();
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

    // With no graph open there is no canvas to put them on.
    const graphId = before.graphId;
    const placements: readonly TrackPlacement[] =
      live && graphId === null ? [] : mixPlacements({ sourceTrackId, targetTrackId }, before.nodes);
    const additions = newNodes(placements, live);
    const trackIds = placements.map((placement) => placement.trackId);

    set((state) => ({
      nodes: [...state.nodes, ...additions],
      transitions: [...state.transitions, draft],
      selectedTransitionId: tempId,
      selectedTrackId: null,
      selectedItemId: null,
      multiSelectedTrackIds: [],
      saveState: live ? "saving" : "unsaved",
    }));

    const into = titleOf(before, targetTrackId);
    const edit = pushHistory({
      kind: "draw-transition",
      label: `Draw ${techniqueSpec(technique).label} into ${into}`,
      before,
      // The mix first each way: see `runStep`.
      revert: [
        { op: "deleteTransition", transitionId: tempId },
        ...(trackIds.length > 0 ? [{ op: "removeNodes" as const, trackIds }] : []),
      ],
      reapply: [
        { op: "createTransition", transitionId: tempId },
        ...(trackIds.length > 0 ? [{ op: "placeNodes" as const, nodes: placements }] : []),
      ],
    });

    const outcome: DrawTransitionOutcome = { refused: null, placed: trackIds };
    if (!live) return outcome;

    /** Once the mix is there, so that a refused one has put nothing on the canvas. */
    const placeSongs = async (): Promise<void> => {
      if (graphId === null || additions.length === 0) return;
      try {
        const created = (await addNodesRequest(graphId, placements)).map(adaptNode);
        adoptPlacedNodes(graphId, created, idsOf(additions));
      } catch (error) {
        takeBackNodes(edit.entryId, edit.change, edit.entryId ?? historySeq);
        const { label } = techniqueSpec(technique);
        get().announceFailure(
          `The ${label} into ${into} is saved, but could not put ${titlesOf(before, trackIds)} on the canvas.${reasonOf(error)}`,
        );
      }
    };

    seeThrough(async () => {
      try {
        await makeOnceFree(edgeOf(draft), async () => {
          const created = await makeMix(edgeOf(draft));
          if (cancelledTempIds.delete(tempId)) {
            // Deleted while this was open: the row exists now, so remove it. The
            // songs that came with it were not, and still go on the canvas.
            forgetMixSave(tempId);
            if (!isAnothers(tempId, created)) await deleteUnwantedMix(created);
          } else if (isAnothers(tempId, created)) return false;
          else adoptMix(tempId, draft, created);
          return true;
        });
        await placeSongs();
      } catch (error) {
        takeBackEdit(edit);
        get().announceFailure(
          failureText(error, `Could not draw the ${techniqueSpec(technique).label} into ${into}.`),
        );
      }
    });

    return outcome;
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
     * transitions are workspace-level and outlive any single graph. A set may
     * be playing one, so dropping them from the store as well would lose a mix
     * from the Timeline that the server still has. They stop being drawn on
     * their own, because the canvas draws only those with both songs on it.
     *
     * That is also what makes the undo below honest: putting the node back is
     * the whole recovery, and its routes reappear with it.
     *
     * Counted for the message: only those that were drawn, and so went from
     * sight with the node.
     */
    const isPlaced = (trackId: string) => before.nodes.some((node) => node.trackId === trackId);
    const hidden = before.transitions.filter(
      ({ sourceTrackId, targetTrackId }) =>
        (sourceTrackId === removed.trackId && isPlaced(targetTrackId)) ||
        (targetTrackId === removed.trackId && isPlaced(sourceTrackId)),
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
     * This removal, as the history has it.
     *
     * Taking the offer consumes its entry, so the toast's Undo and Cmd-Z
     * cannot both fire for the same removal and place the track back twice.
     * The reverse direction is covered in `takeStep`, which clears the offer.
     */
    let edit: Edit | null = null;

    const restore = () => {
      undone = true;
      forgetHistoryEntry(edit?.entryId ?? null);
      const { source, graphId } = get();
      const show = (node: WorkspaceGraphNode) =>
        set((state) => ({
          nodes: [...state.nodes, node],
          saveState: source === "live" ? "saving" : "unsaved",
        }));
      // In the demo, or its own create is still open, and answers for it after all.
      if (source !== "live" || graphId === null || cancelledTempIds.delete(nodeId)) {
        show(removed);
        return;
      }

      // Re-placed rather than un-deleted: the row is gone, so this is a fresh
      // node at the same coordinates, and its id changes. Until the server has
      // named it, it goes by one of its own, as any new node does: it can be
      // dragged or taken off again in the meantime.
      const tempId = tempNodeId(removed.trackId);
      remade.set(nodeId, tempId);
      show({ ...removed, id: tempId });
      seeThrough(async () => {
        try {
          const { trackId, x, y } = removed;
          const recreated = adaptNode(await addNodeRequest(graphId, { trackId, x, y }));
          adoptPlacedNodes(graphId, [recreated], [tempId]);
        } catch (error) {
          cancelledTempIds.delete(tempId);
          remade.delete(nodeId);
          set((current) => ({
            nodes: current.nodes.filter((node) => node.id !== tempId),
          }));
          get().announceFailure(
            failureText(error, `Could not put ${name} back on the canvas.`),
          );
        }
      });
    };

    set((state) => ({
      nodes: state.nodes.filter((node) => node.id !== nodeId),
      ...(state.selectedTrackId === removed.trackId
        ? { selectedTrackId: null, selectedItemId: null }
        : {}),
      multiSelectedTrackIds: state.multiSelectedTrackIds.filter((id) => id !== removed.trackId),
      saveState: before.source === "live" ? "saving" : "unsaved",
    }));

    edit = pushHistory({
      kind: "remove-track",
      label: `Remove ${name}`,
      before,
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
      return;
    }

    const placedBefore = timesPlaced.get(removed.trackId);
    seeThrough(async () => {
      try {
        await takeNodesOff(graphId, [removed]);
      } catch (error) {
        // Already undone, or placed again: the node is back on screen and a
        // fresh row has been asked for. Adding it again here would be a second
        // copy, the one outcome worse than a stale row, and the failure is no
        // longer a failure: the DJ asked for the node to stay and it stayed.
        // Or it has been placed and taken off once more, and that removal has
        // an answer of its own. Cmd-Z does not call `restore`, so the flag
        // alone cannot tell. What came of it all is read once everything has
        // been answered.
        const isPast = timesPlaced.get(removed.trackId) !== placedBefore;
        const isBack = get().nodes.some((node) => node.trackId === removed.trackId);
        if (undone || isPast || isBack) {
          inDoubt.add("graph");
          return;
        }
        // Put it back locally only. `restore` re-places the node on the server,
        // which is right after a *successful* delete and wrong here — the row
        // was never removed, so re-posting would leave two. The removal did
        // not happen, so its history entry goes too.
        if (edit !== null) takeBackEdit(edit);
        // Nor does the offer describe anything that can be undone. Matched on
        // the closure rather than cleared outright: a newer offer belongs to
        // a newer edit.
        if (get().undoOffer?.run === restore) get().dismissUndo();
        get().announceFailure(
          failureText(error, `Could not take ${name} off the canvas.`),
        );
      }
    });
  },

  removeTransition: (givenId) => {
    const transitionId = idNow(givenId);
    const before = get();
    const removed = before.transitions.find((tx) => tx.id === transitionId);
    if (!removed) return;

    // What was changed about it and not sent yet waits to hear how this goes.
    const save = holdMixSave(removed);

    set((state) => ({
      transitions: state.transitions.filter((tx) => tx.id !== transitionId),
      selectedTransitionId: null,
      saveState: before.source === "live" ? "saving" : "unsaved",
    }));

    // `bars` and `notes` are what a re-create can actually carry — the POST
    // takes notes and a follow-up PATCH takes bars. Everything else on the row
    // (fx, warnings, cue bindings, origin, tags) has no write path, so the
    // entry's own copy of the row is the only thing that brings it back.
    const into = titleOf(before, removed.targetTrackId);
    const edit = pushHistory({
      kind: "remove-transition",
      label: `Remove ${techniqueSpec(removed.technique).label} into ${into}`,
      before,
      revert: [{ op: "createTransition", transitionId }],
      reapply: [{ op: "deleteTransition", transitionId }],
    });

    if (before.source !== "live") return;

    // Deleted while its own create was still open: same orphan problem as a
    // pending node, same fix — the create resolves it.
    if (transitionId.startsWith(TEMP_TRANSITION_PREFIX)) {
      cancelledTempIds.add(transitionId);
      return;
    }

    seeThrough(async () => {
      try {
        await sendMixRemoval(removed);
        forgetMixSave(transitionId, save);
      } catch (error) {
        // Undone or drawn again since: the DJ has the mix, and so has the
        // server. It is no failure then, and one step of undo as before.
        if (get().transitions.some((tx) => sameEdge(edgeOf(tx), edgeOf(removed)))) {
          forgetMixSave(transitionId, save);
          inDoubt.add("graph");
          return;
        }
        // Put it back. A delete that failed on the server but succeeded on
        // screen is the one outcome worse than a visible error.
        takeBackEdit(edit);
        get().announceFailure(failureText(error, `Could not remove ${mixName(before, removed)}.`));
      }
    });
  },

  updateTransition: (givenId, patch) => {
    // An inspector may have been opened before the server answered for the mix.
    const transitionId = idNow(givenId);
    const state0 = get();
    const before = state0.transitions.find((tx) => tx.id === transitionId);
    if (!before) return;
    // One mix per pair and technique, which the server would say as well.
    const after = { ...before, ...patch };
    const isTaken = state0.transitions.some(
      (tx) => tx.id !== transitionId && sameEdge(edgeOf(tx), edgeOf(after)),
    );
    if (isTaken) {
      get().announce("Those tracks are already connected with that technique.");
      return;
    }

    const live = state0.source === "live";
    set((state) => ({
      transitions: state.transitions.map((tx) => (tx.id === transitionId ? after : tx)),
      saveState: live ? "saving" : "unsaved",
    }));

    /*
     * Only a change to something the server stores has an op.
     *
     * One to anything else is still one undoable step — the entry restores it
     * — but there is no request that expresses it, and an op the server would
     * reject is worse than no op at all.
     */
    const isStored = fieldsChanged(before, after).length > 0;
    const ops: readonly EditOp[] = isStored ? [{ op: "patchTransition", transitionId }] : [];
    const { entryId } = pushHistory({
      kind: "refine-transition",
      label: `Refine ${techniqueSpec(after.technique).label} into ${titleOf(state0, after.targetTrackId)}`,
      before: state0,
      revert: ops,
      reapply: ops,
    });

    if (!live) return;
    queueMixSave(transitionId, before, entryId);
    // Some of what can be changed is not stored, and then nothing was queued.
    settleSaveState();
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

    const before = get();
    const open = {
      label,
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
      change: changeBetween(before, get()),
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
      // Before it is made: the open one stays while it cannot be saved.
      await readyToLeave();
      created = await inTime(() => createSetRequest({ name: trimmed }));
    } catch (error) {
      get().announceFailure(
        mayBeDone(error)
          ? `It is not known whether ${trimmed} was created.${reasonOf(error)} Look for ${trimmed} in the list of sets before you create it again.`
          : failureText(error, "Could not create the set."),
      );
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
    // Unless the server may have another by now, after a rename it did not
    // answer for.
    if (trimmed === state.set.name && !isSetOpen()) return true;

    set({ saveState: "saving" });
    return inSetTurn(async () => {
      try {
        const updated = await inTime(() => renameSetRequest(setId, trimmed), "set");
        applySetName(setId, updated.name);
        get().announce(`Renamed the set to ${updated.name}.`);
        return true;
      } catch (error) {
        get().announceFailure(failureText(error, "Could not rename the set."));
        return false;
      }
    });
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
    try {
      await readyToLeave();
    } catch (error) {
      get().announceFailure(failureText(error, `Could not delete ${name}.`));
      return false;
    }
    try {
      const isOpen = get().setId === setId;
      // Looked for here when there is no answer, and not by whoever keeps the set.
      await inTime(() => deleteSetRequest(setId), isOpen ? "set" : null, true);
    } catch (error) {
      // Already gone, deleted in another window, is the outcome asked for. So
      // it is when nobody has said that it was this request that did it.
      const isGone = isNotFound(error) || (mayBeDone(error) && (await isSetGone(setId)));
      if (!isGone) {
        get().announceFailure(failureText(error, `Could not delete ${name}.`));
        // It may be on its way out all the same.
        if (mayBeDone(error) && get().setId === setId) doubtSet();
        settleSaveState();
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
    let next: { readonly startedAt: number; readonly data: AdaptedSet } | null = null;
    let readFailure: string | null = null;
    try {
      // Newest first, as the API lists them. The filter is for a list read
      // before the delete had settled.
      const newest = (await listSets()).find((entry) => entry.id !== setId);
      if (newest) next = await timedRead(async () => adaptSet(await getSet(newest.id)));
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
      openSet(next.data, next.startedAt, "Opened", `Deleted ${name}. `);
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
    const confirmedAt = Math.max(energyEditedAt.get(trackId) ?? 0, libraryReadAt);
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
    energyWrites.set(trackId, { confirmed: track.energy, confirmedAt, wanted: energy });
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

// The first to hear of any change, because this file is the first that loads. So
// nobody hears of a song whose effects are not on it yet: Play would stop an echo
// that is ringing, and what is selected would be let go of.
useWorkspace.subscribe((state, previous) => {
  if (state.setId !== previous.setId || state.source !== previous.source) {
    // Whatever waits was pressed for the set that was open.
    queued.length = 0;
    startOver();
  } else if (state.set.items !== previous.set.items) showEffectsOnSongs();
});

// Another workspace has opened, or this one has closed. No row of the last one
// is in it, whatever it was called, and nothing it was waiting for.
useWorkspace.subscribe((state, previous) => {
  if (state.source === previous.source) return;
  forgetOpenWork();
  rowIds.clear();
  remade.clear();
});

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
  // A song that was taken out and put back is still the one the DJ picked.
  const itemId = idNow(state.selectedItemId);
  const item = state.set.items.find((candidate) => candidate.id === itemId);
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

/**
 * Whether it is the one that is meant, which is what "current" says of it: the
 * copy that was picked, or the only one of a song that was picked somewhere
 * else. Two copies are then both lit, and which was meant is not known.
 */
export function useIsItemCurrent(): (itemId: string, trackId: string) => boolean {
  const isSelected = useIsItemSelected();
  const isPicked = useWorkspace((state) => selectedSetItem(state) !== null);
  const isTwice = useWorkspace(
    ({ set, selectedTrackId }) =>
      set.items.filter((item) => item.trackId === selectedTrackId).length > 1,
  );
  return (item, track) => isSelected(item, track) && (isPicked || !isTwice);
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
