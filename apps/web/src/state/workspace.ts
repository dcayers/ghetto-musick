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
  adaptSetItem,
  adaptTransition,
  mergeTracks,
  type AdaptedGraph,
  type AdaptedSet,
} from "../lib/adapt.js";
import {
  addSetItem,
  createSet as createSetRequest,
  deleteSet as deleteSetRequest,
  getSet,
  listSets,
  noteSetItem,
  removeSetItem,
  renameSet as renameSetRequest,
  reorderSetItem,
  trimSetItem,
  type TrimPoints,
} from "../lib/set-api.js";
import { ApiError, api, isUnreachable, updateTrackEnergy } from "../lib/api.js";
import { rememberActiveSet } from "../lib/active-set.js";
import { mixPlacements } from "../lib/placement-layout.js";
import { joinedItem } from "../lib/timeline-join.js";
import { clockTenths } from "../lib/set-effect-text.js";
import type { SetEffect } from "../lib/set-effects-api.js";
import {
  coalesceEffects,
  effectOps,
  inverseEffect,
  leaveSongOut,
  without,
  withOps,
} from "./effect-history.js";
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
  /**
   * A mix is named by its id, because changing its technique changes which mix
   * of the pair it is, and another may have that technique by the time an undo
   * looks for it. A song of the set is too, because a set may hold one track
   * twice. The id is the one it had when the edit was made: `idNow` has the one
   * it goes by since. What it is put back with, and where a song goes, are read
   * off the workspace once the step is on screen.
   */
  | { readonly op: "createTransition"; readonly transitionId: string }
  | { readonly op: "deleteTransition"; readonly transitionId: string }
  | { readonly op: "patchTransition"; readonly transitionId: string }
  | { readonly op: "addSetItem"; readonly itemId: string }
  | { readonly op: "removeSetItem"; readonly itemId: string }
  | { readonly op: "reorderSetItem"; readonly itemId: string }
  | { readonly op: "trimSetItem"; readonly itemId: string }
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
}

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
  /** Applied on undo, in order. Empty for an edit the API cannot express. */
  readonly revert: readonly EditOp[];
  /** Applied on redo, in order. */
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
   * nothing of two that do not meet.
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

/** The same for one that edits the set. */
const setWrite =
  <Args extends unknown[], Answer>(send: (...args: Args) => Promise<Answer>) =>
  (...args: Args): Promise<Answer> =>
    answered(() => send(...args), "set");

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

const removeSetItemRequest = setWrite(removeSetItem);
const reorderSetItemRequest = setWrite(reorderSetItem);
const trimSetItemRequest = setWrite(trimSetItem);
const noteSetItemRequest = setWrite(noteSetItem);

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
 * must never be cut while an edit that is on screen is still on its way.
 *
 * ## A request that is not answered
 *
 * Edits to the running order wait for each other, so one that is never
 * answered would hold up every one after it for good. Past `WRITE_LIMIT_MS` a
 * request counts as refused: its edit is taken back and the DJ is told which.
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

/**
 * Whether a request that failed can have been carried out for all that is
 * known. It was not answered in time, or the connection broke, or the answer is
 * a gateway's, or the server came to grief over it: a 5xx can come after the
 * write. Any other answer is a refusal, and nothing has been done.
 */
export const mayBeDone = (error: unknown): boolean =>
  error instanceof NoAnswerError || isUnreachable(error);

const isNotFound = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 404;

function nullIfGone(error: unknown): null {
  if (isNotFound(error)) return null;
  throw error;
}

/** The rating is that of the track with this id. */
type InDoubt = "set" | "graph" | `rating ${string}`;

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
 * is nothing to be in doubt about.
 *
 * What was asked in a workspace that is closed meanwhile is never answered at
 * all: whatever would be done with the answer was for that workspace.
 */
export function inTime<Answer>(
  send: () => Promise<Answer>,
  about: InDoubt | null = null,
): Promise<Answer> {
  const workspace = workspaceSeq;
  const { setId } = useWorkspace.getState();
  const doubt = () => {
    if (about === null) return;
    // The set it was about may not be the open one by the time it is late.
    if (about === "set" && setId !== null && useWorkspace.getState().setId !== setId) {
      doubtedSets.add(setId);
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
      doubt();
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
  lastOrderWrite !== null ||
  trimSaves.size > 0 ||
  setWritesInFlight.size > 0 ||
  (effectHistory?.isSaving() ?? false) ||
  energyWrites.size > 0 ||
  stepInFlight !== null;

/** The same, with songs that have been dragged and not been saved there yet. */
const hasUnansweredWork = (): boolean =>
  hasOpenEdits() || pendingPositions.size > 0 || layoutInFlight;

/**
 * Whether anything done here is unsent or unanswered, or was given up on and
 * has not been read again since. Never in the demo, which has no server.
 */
export const hasOpenWork = (): boolean =>
  useWorkspace.getState().source === "live" && (hasUnansweredWork() || inDoubt.size > 0);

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
  } else if (!hasUnansweredWork()) readAgain();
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
/** Whether the server would not take what was sent for the last read. The next one waits. */
let isTurnedDown = false;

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
  if (isTurnedDown) {
    isTurnedDown = false;
    readAgainLater();
    return;
  }
  isReadingAgain = true;
  const workspace = workspaceSeq;
  const after = requestsSent;
  const about = [...inDoubt];
  const read = (one: InDoubt) => {
    if (one === "set") return readSetAgain();
    return one === "graph" ? readGraphAgain() : readRatingAgain(one.slice("rating ".length));
  };
  void Promise.all(about.map(read)).then(
    (takes) => {
      if (workspace !== workspaceSeq) return;
      isReadingAgain = false;
      // Something was done meanwhile, and the answer may be from before it.
      // Read once more when that has been answered.
      if (after === requestsSent && !hasUnansweredWork()) {
        for (const one of about) inDoubt.delete(one);
        for (const take of takes) take();
        // What was still to be put right is sent now, and may not be taken either.
        if (!isAnyToPutRight(useWorkspace.getState().setId)) readAgainWait = READ_AGAIN_MS.first;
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

/**
 * Reads the open set. Resolves to what shows it, where it is not as it is here
 * and is still the open one: another can have been opened since it was asked for.
 */
async function readSetAgain(): Promise<() => void> {
  const { setId } = useWorkspace.getState();
  if (setId === null) return () => {};
  // What is on a song that is to be taken off has to be known first.
  if (hasUnwantedRow(setId) && (await effectHistory?.known()) === false) {
    throw new Error("The effects in this set could not be read.");
  }
  const reading = inTime(() => getSet(setId)).then(adaptSet);
  // Without the set there are no effects to read either.
  const [read, effects] = await Promise.all([
    reading.catch(nullIfGone),
    effectHistory?.readAgain().catch(async (error: unknown) => {
      if ((await reading.catch(nullIfGone)) === null) return null;
      throw error;
    }) ?? null,
  ]);
  return () => {
    const { setId: openId, set, past, future } = useWorkspace.getState();
    if (openId !== setId) return;
    if (read === null) {
      closeSet();
      useWorkspace
        .getState()
        .announceFailure(
          `${set.name} is no longer there: it has been deleted, so it was closed. Open another set, or create one.`,
        );
      return;
    }
    if (read.set.name !== set.name) {
      applySetName(setId, read.set.name);
      useWorkspace
        .getState()
        .announceFailure(
          `The server has this set under the name ${read.set.name}, so that is what it is called here now.`,
        );
    }
    // Not one with an effect on it: that would go with it, and may be the only
    // one of its kind there is.
    const { items, leftOver, cuts } = withPartsRight(setId, read.set.items, (id) =>
      Boolean(effects?.isOn(id)),
    );
    const isSame =
      items.length === set.items.length &&
      items.every((item, index) => sameItem(item, set.items[index]!));
    const clips = effects?.among(new Set(idsOf(items)));
    if (isSame && !clips?.isNew()) {
      putPartsRight(setId, leftOver, clips?.putRight);
      return;
    }

    for (const { id } of items) {
      remade.delete(id);
      givenUp.delete(id);
    }
    const [kept, keptToo] = [historyForSet(past), historyForSet(future)];
    // Before the songs. One that comes back with its song is otherwise sent as
    // it was here, over what has just been read.
    clips?.take();
    useWorkspace.setState((state) => ({
      set: { ...state.set, items },
      selectedTrackId: trackSelectedIn(state, items),
      tracks: mergeTracks(state.tracks, read.itemTracks),
      past: kept.kept,
      future: keptToo.kept,
      undoOffer: null,
    }));
    for (const { firstId, secondId, atSeconds } of cuts) {
      const ops = effectHistory?.split(firstId, secondId, atSeconds) ?? [];
      effectHistory?.show(ops);
      effectHistory?.save(ops);
      trackSetWrite(moveQuietly(setId, read.set.items, secondId));
    }
    putPartsRight(setId, leftOver, clips?.putRight);
    const lost = kept.dropped + keptToo.dropped > 0;
    const { announceFailure } = useWorkspace.getState();
    announceFailure(
      `The server has the set differently from how it was shown here, so it was read again.${
        lost ? " Undo no longer reaches the edits made to it before that." : ""
      }`,
    );
    for (const cut of cuts) announceFailure(partKeptText(cut));
  };
}

/** What is said of a part of a song that was to be taken off, and has to stay. */
function partKeptText({ firstId, secondId, atSeconds, hasEffect }: Cut): string {
  const state = useWorkspace.getState();
  const { items } = state.set;
  const second = items.find(({ id }) => id === secondId)!;
  const title = titleOf(state, second.trackId);
  const at = clockTenths(atSeconds);
  // The first can have been cut again by then, or trimmed, and another part be
  // where this one was.
  const isTwice = items.some(
    (item) =>
      item !== second &&
      item.trackId === second.trackId &&
      (item.inSeconds ?? 0) < (second.outSeconds ?? Infinity) &&
      (second.inSeconds ?? 0) < (item.outSeconds ?? Infinity),
  );
  const first = items.find(({ id }) => id === firstId);
  if (!isTwice && isSamePoint(first?.outSeconds ?? null, atSeconds)) {
    const reason = hasEffect
      ? "there is an effect on the second part"
      : "the second part has been changed since";
    return `${title} is in two parts, cut at ${at}: ${reason}, so that part was not taken away. Press J to join them.`;
  }
  const reason = hasEffect ? "there is an effect on it" : "it has been changed since";
  const twice = isTwice ? " Some of the song plays twice now." : "";
  return `The part of ${title} from ${at} was to be taken away, but ${reason}, so it is still in the set.${twice} Remove that part if you do not want it.`;
}

const sameItem = (a: WorkspaceSetItem, b: WorkspaceSetItem): boolean =>
  a.id === b.id && a.trackId === b.trackId && a.notes === b.notes && sameTrim(a, b);

/** These rows in the order they have on screen, and any others after them. */
function inOrderOf<Row extends { readonly id: string }>(
  shown: readonly Row[],
  rows: readonly Row[],
): readonly Row[] {
  const known = shown.flatMap(({ id }) => rows.find((row) => row.id === id) ?? []);
  return [...known, ...rows.filter((row) => !known.includes(row))];
}

/** The same for the graph. */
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
  beingMade.clear();

  lastOrderWrite = null;
  serverOrder = [];
  isOrderKept = false;
  setWritesInFlight.clear();
  trimSaves.clear();
  trimsHeard.clear();
  notesHeard.clear();
  givenUp.clear();
  partsOwed.clear();
  isTurnedDown = false;
  unheardRows.clear();
  rowsHeardOf.clear();
  doubtedSets.clear();
  settledTrimEntries.clear();
  energyWrites.clear();

  undoneEntries.clear();
  queuedSteps.length = 0;
  stepInFlight = null;
  entryInFlight = null;
  askedInFlight = null;
  isSplitToBeSent = false;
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
const tempItemId = (trackId: string) => localId(`${TEMP_PREFIX}item-`, trackId);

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

function nameRow(tempId: string, id: string): void {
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
 * Songs whose row is being made, by temporary id.
 *
 * An edit made to such a song is on screen at once like any other, and the
 * part of it the server has to be told waits here until there is a row to
 * name. A song goes in when it is shown and comes out when the server has
 * answered, whichever way.
 */
const beingMade = new Map<string, { readonly made: Promise<void>; readonly done: () => void }>();

function startMaking(tempId: string): void {
  let done!: () => void;
  const made = new Promise<void>((resolve) => (done = resolve));
  beingMade.set(tempId, { made, done });
}

function finishMaking(tempId: string): void {
  beingMade.get(tempId)?.done();
  beingMade.delete(tempId);
}

/** The id the server has a song under, once it has one. Null if it refused to add it. */
export async function itemOnServer(itemId: string): Promise<string | null> {
  await beingMade.get(itemId)?.made;
  const id = rowIdOf(itemId);
  return isTempId(id) ? null : id;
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
  queuedSteps.length = 0;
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
function titleOf(state: WorkspaceState, trackId: string): string {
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
function indexAfter(ids: readonly string[], order: readonly string[], id: string): number {
  for (let index = order.indexOf(id) - 1; index >= 0; index -= 1) {
    const at = ids.indexOf(order[index]!);
    if (at !== -1) return at + 1;
  }
  return 0;
}

/** The rows that differ between two versions of a list. `moved` changed places. */
function rowChanges<Row extends { readonly id: string }>(
  before: readonly Row[],
  after: readonly Row[],
  moved: ReadonlySet<string> = new Set(),
): readonly RowChange<Row>[] {
  if (before === after) return [];
  const [was, is] = [before, after].map((rows) => new Map(rows.map((row) => [row.id, row])));
  const order = { from: idsOf(before), to: idsOf(after) };
  const changes: RowChange<Row>[] = [];
  for (const id of new Set([...order.from, ...order.to])) {
    const [from, to] = [was!.get(id), is!.get(id)];
    if (from === undefined || to === undefined) {
      changes.push({ id, from: from ?? null, to: to ?? null, order });
    } else if (from !== to || moved.has(id)) {
      changes.push({ id, ...changedFields(from, to), order: moved.has(id) ? order : null });
    }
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

/**
 * What an edit did, from the workspace either side of it. Which song a reorder
 * moved cannot be seen from the two orders (of two neighbours that changed
 * places, either one may have been dragged), so that is read from the ops.
 */
function changeBetween(
  before: EditableSlices,
  after: EditableSlices,
  ops: readonly EditOp[],
): EditChange {
  const moved = ops.flatMap((op) => (op.op === "reorderSetItem" ? [idNow(op.itemId)] : []));
  return {
    nodes: rowChanges(before.nodes, after.nodes).map((change) =>
      aboutSong(change, before.nodes),
    ),
    transitions: rowChanges(before.transitions, after.transitions),
    items: rowChanges(before.set.items, after.set.items, new Set(moved)),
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
function applyRows<Row extends { readonly id: string }>(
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
      next[at] = row;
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
function trackSelectedIn(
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

/** The workspace with one change taken to either side of it. */
function applyChange(
  state: WorkspaceState,
  change: EditChange,
  side: Side,
): EditableSlices & Pick<WorkspaceState, "selectedTransitionId" | "selectedTrackId"> {
  const transitions = applyRows(state.transitions, change.transitions, side);
  const items = applyRows(state.set.items, change.items, side);
  return {
    nodes: applyRows(state.nodes, change.nodes, side),
    transitions,
    set: items === state.set.items ? state.set : { ...state.set, items },
    selectedTrackId: trackSelectedIn(state, items),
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
 * holding a stepper is many, and one Cmd-Z has to take all of them back.
 */
function coalesceRefinement(
  previous: HistoryEntry,
  entry: HistoryEntry,
): HistoryEntry | null {
  if (entry.at - previous.at > HISTORY_COALESCE_MS) return null;
  if (previous.kind !== "refine-transition" || entry.kind !== "refine-transition") {
    return coalesceTrim(previous, entry) ?? coalesceEffects(previous, entry);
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
 * The same for a trim: a held key moves a point beat by beat, and one Cmd-Z
 * puts it back. The in point and the out point are two edits, however soon one
 * follows the other.
 */
function coalesceTrim(previous: HistoryEntry, entry: HistoryEntry): HistoryEntry | null {
  if (previous.kind !== "trim-item" || entry.kind !== "trim-item") return null;
  const [first, last] = [previous.change.items[0], entry.change.items[0]];
  if (first === undefined || last === undefined || idNow(first.id) !== idNow(last.id)) return null;
  if (fieldsOf(first) !== fieldsOf(last)) return null;
  return { ...previous, change: followedBy(previous.change, entry.change), at: entry.at };
}

/** The names of the fields a change is about, as one string to compare. */
const fieldsOf = (change: RowChange<object>): string =>
  Object.keys(change.to ?? {}).sort().join();

/** Two changes to fields of the same rows as one: from before the first to after the last. */
function followedBy(first: EditChange, last: EditChange): EditChange {
  const join = <Row>(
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
  return {
    nodes: join(first.nodes, last.nodes),
    transitions: join(first.transitions, last.transitions),
    items: join(first.items, last.items),
  };
}

/**
 * Commits one entry. Returns its id.
 *
 * Clearing `undoOffer` here is what makes the toast's Undo and Cmd-Z the same
 * operation rather than two that can point at different edits. A tool change
 * or a rail toggle pushes nothing, so the offer survives those — which is the
 * whole point of splitting the two channels.
 *
 * `isApart` is for one that is never to be folded into the entry before it.
 */
function commitHistory(edit: Omit<HistoryEntry, "id" | "at">, isApart = false): number {
  historySeq += 1;
  const state = useWorkspace.getState();
  const entry: HistoryEntry = { ...edit, id: historySeq, at: nowMs() };

  const previous = state.past[state.past.length - 1];
  // One that is about to be undone is not added to: that would undo this too.
  // Nor is one that is just being redone, and may be refused, or one from before
  // the edit an undo is still taking back: refused, that comes in between.
  const isKeptApart =
    isApart ||
    (entryInFlight !== null && previous !== undefined && previous.id <= entryInFlight.id) ||
    queuedSteps.some((step) => step.entryId === previous?.id);
  const merged = previous === undefined || isKeptApart ? null : coalesceRefinement(previous, entry);
  const past = merged
    ? [...state.past.slice(0, -1), merged]
    : [...state.past, entry].slice(-HISTORY_LIMIT);

  useWorkspace.setState({ past, future: [], undoOffer: null });
  return merged ? merged.id : entry.id;
}

/** Records an edit that is on screen, or folds it into the open batch. */
function pushHistory({ before, ...edit }: PendingEdit): Edit {
  const change = changeBetween(before, useWorkspace.getState(), edit.reapply);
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
/**
 * The same, and kept when the edit that it is of turns out to be refused: that
 * is on no stack any more, and the step can still be asked of the server. It
 * says where that is to have the effects, as far as earlier edits stand.
 */
let askedInFlight: HistoryEntry | null = null;
/** Whether that is a split that has put effects on its second half, and is still to send that. */
let isSplitToBeSent = false;

/**
 * Whether the step in flight has moved an effect, and is still to send that. An
 * edit to it that is refused before then leaves it where the step has put it,
 * although its row is still where it was.
 */
export const isYetToBeSent = (effectId: string): boolean =>
  isSplitToBeSent &&
  entryInFlight !== null &&
  effectOps(entryInFlight).some((op) => op.effectId === effectId);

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

/** Leaves one clip out of an entry, for a clip that is gone for good. */
export function leaveEffectOut(entryId: number | null, effectId: string): void {
  correctHistory((entry) =>
    entry.id === entryId
      ? withOps(
          entry,
          effectOps(entry).filter((op) => op.effectId !== effectId),
        )
      : entry,
  );
}

/**
 * Takes what a refused edit did to one clip out of the undo stack. Returns the
 * clip as it is without it, from `here`, which is how it is on screen.
 *
 * `entryId` is the entry the edit went into, which it may share with others
 * that were folded into it, or null for a step back or forward. With `isMore`,
 * an older one of those is to be taken out as well, after this. The entries
 * after `since` were made on top of it: see `without`.
 */
export function takeEffectBack(
  refused: EffectOp,
  here: SetEffect | null,
  {
    entryId,
    since,
    isMore = false,
  }: { readonly entryId: number | null; readonly since: number; readonly isMore?: boolean },
): SetEffect | null {
  const { next, clip } = without(refused);
  const corrected = new Map<number, HistoryEntry | null>();
  const correct = (entry: HistoryEntry): HistoryEntry | null => {
    const known = corrected.get(entry.id);
    if (known !== undefined) return known;
    const ops = effectOps(entry);
    const isAbout = ops.some((op) => op.effectId === refused.effectId);
    const isBefore = entry.id <= since && entry.id !== entryId;
    const left =
      !isAbout || isBefore
        ? entry
        : withOps(
            entry,
            ops.flatMap((op) => {
              if (op.effectId !== refused.effectId) return [op];
              return entry.id === entryId ? [{ ...op, to: refused.from }] : (next(op) ?? []);
            }),
            isMore && entry.id === entryId,
          );
    corrected.set(entry.id, left);
    return left;
  };
  // In the order they were made. What has been undone is not on screen.
  const { past, future } = useWorkspace.getState();
  past.forEach(correct);
  const left = clip(here);
  [...future].reverse().forEach(correct);
  correctHistory(correct);
  if (askedInFlight !== null && askedInFlight.id !== entryId) askedInFlight = correct(askedInFlight);
  return left;
}

/** Whether an entry is about any of these rows, or an effect on one of them. */
function concerns({ change, reapply }: HistoryEntry, ids: ReadonlySet<string>): boolean {
  const isOne = (id: string) => ids.has(idNow(id));
  return (
    [...change.nodes, ...change.transitions, ...change.items].some((row) => isOne(row.id)) ||
    reapply.some(
      (op) =>
        op.op === "changeEffect" &&
        [op.from, op.to].some((effect) => effect !== null && isOne(effect.setItemId)),
    )
  );
}

/**
 * Takes a change the server refused back off the screen, and leaves alone what
 * has been done since.
 *
 * `since` is the last entry made before the change. Edits newer than that may
 * be standing on it:
 *
 * - One that says where the same song goes, or what the same field is, still
 *   stands. The screen keeps it, and it now starts from where the refused
 *   change did, so that undoing it does not bring the refused one back.
 * - One to a row the server never made goes with the row. An effect that was
 *   put on such a song goes back to where it was before that, or stays where
 *   it has been moved to since. So does the other half of a song that has been
 *   split since.
 *
 * A song that nobody said was added is not shown again because taking it out was
 * refused as well: no edit says that it is there. What the server has is read.
 */
function takeBack(refused: EditChange, since: number): void {
  const isUnheard = ({ id, to }: RowChange<WorkspaceSetItem>) => to === null && unheardRows.has(id);
  const change: EditChange = {
    ...refused,
    items: refused.items.filter((row) => !isUnheard(row)),
  };
  if (change.items.length < refused.items.length) inDoubt.add("set");
  const unmade = new Set(
    [...change.nodes, ...change.transitions, ...change.items]
      .filter((row) => row.from === null)
      .map((row) => idNow(row.id)),
  );
  const halves = useWorkspace.getState().past.flatMap((entry) => {
    if (entry.kind !== "split-item" || entry.id <= since || !concerns(entry, unmade)) return [];
    return entry.change.items.filter(({ from }) => from === null);
  });
  for (const { id } of halves) unmade.add(idNow(id));
  const isMoot = (entry: HistoryEntry) =>
    unmade.size > 0 && entry.id > since && concerns(entry, unmade);
  const strays = new Map<string, SetEffect | null>();
  const inFlight = entryInFlight;

  useWorkspace.setState((state) => {
    let left = change;
    // One that is being undone is on neither stack when something has been done
    // since. Refused, it goes back, and must not lead to such a song either.
    const undone = inFlight !== null && !state.past.some(({ id }) => id === inFlight.id);
    const entries = undone ? byAge([...state.past, inFlight]) : state.past;
    const corrected = entries
      .flatMap((entry) => {
        if (!isMoot(entry)) return [entry];
        // What it did is not on screen, so it says nothing of where an effect is.
        return leaveOut(entry, unmade, undone && entry === inFlight ? new Map(strays) : strays);
      })
      .map((entry) => {
        if (entry.id <= since) return entry;
        const nodes = handOver(left.nodes, entry.change.nodes);
        const transitions = handOver(left.transitions, entry.change.transitions);
        const items = handOver(left.items, entry.change.items);
        left = { nodes: nodes.left, transitions: transitions.left, items: items.left };
        return {
          ...entry,
          change: { nodes: nodes.newer, transitions: transitions.newer, items: items.newer },
        };
      });
    if (inFlight !== null) entryInFlight = corrected.find(({ id }) => id === inFlight.id) ?? null;
    const past = undone ? corrected.filter(({ id }) => id !== inFlight.id) : corrected;
    const { nodes, transitions } = state;
    return {
      ...applyChange(
        state,
        {
          items: [...left.items, ...halves],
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
  if (unmade.size > 0) effectHistory?.leaveOut(isOnOneOf(unmade));
  const back = [...strays].map(
    ([effectId, to]): EffectOp => ({ op: "changeEffect", effectId, from: null, to }),
  );
  // Before anything that waited for the song hears that it was refused.
  effectHistory?.show(back);
  // The second half of a split can have been made before the rest was refused,
  // and an effect be on it there. Or one was taken out with the song while it
  // was still to be made on the one it came from.
  effectHistory?.save(back);
  for (const { id, from } of change.items) if (from === null) finishMaking(id);
  for (const id of unmade) {
    finishMaking(id);
    cancelledTempIds.delete(id);
    forgetMixSave(id);
  }
  // A mix that is there after all, with what was still to be sent of it, unless
  // another has its place by now.
  for (const { id, to } of change.transitions) {
    if (to !== null) continue;
    if (mixById(idNow(id)) === undefined) forgetMixSave(id);
    else void saveMixNow(idNow(id));
  }
  // A row that was to stand in for a deleted one does not, so the deleted one
  // goes by its own id again. The next undo starts from there.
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

/** Whether an effect is on one of these songs, given by the rows they have now. */
const isOnOneOf =
  (songs: ReadonlySet<string>) =>
  (effect: SetEffect | null): boolean =>
    effect !== null && songs.has(idNow(effect.setItemId));

/**
 * What is left of an entry about a row the server never made: what it did to
 * effects on other songs, and nothing else. For `strays`, see `leaveSongOut`.
 */
function leaveOut(
  entry: HistoryEntry,
  unmade: ReadonlySet<string>,
  strays: Map<string, SetEffect | null>,
): readonly HistoryEntry[] {
  const left = leaveSongOut(effectOps(entry), isOnOneOf(unmade), strays);
  return left.length === 0
    ? []
    : [
        {
          ...entry,
          change: { nodes: [], transitions: [], items: [] },
          revert: left.map(inverseEffect),
          reapply: left,
        },
      ];
}

/** Gives a newer change what a refused one started from, wherever both say the same thing. */
function handOver<Row>(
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
      const isMoved = under.order !== null && change.order !== null;
      left[index] = { ...under, from: rest, order: isMoved ? null : under.order };
      return {
        ...change,
        from,
        order: isMoved ? { ...change.order!, from: under.order!.from } : change.order,
      };
    }),
    left,
  };
}

/**
 * The edits that have been undone, by entry. An undo does not wait for the
 * edit to be answered, so the refusal can come after it.
 */
const undoneEntries = new Set<number>();

/** Whether an entry has been undone, and not redone since. */
export const isEntryUndone = (entryId: number): boolean => undoneEntries.has(entryId);

/**
 * Second halves of splits the server refused part-way, by the row they had. One
 * is taken off the server again, so nothing puts it back on screen: not even a
 * refusal to take it out, asked for while there was still a split.
 */
const givenUp = new Set<string>();

/**
 * A song the server was asked to put in a set, or to take out, without anybody
 * having said whether it did. It is not on screen, and may be there.
 */
interface UnheardRow {
  readonly setId: string;
  /** What it was asked for with. */
  readonly song: Omit<WorkspaceSetItem, "id">;
  /** The row it was to go after. Null for the first place. */
  readonly afterId: string | null;
  /** Its row as the server has it, once that is known. */
  row: WorkspaceSetItem | null;
  /**
   * Whether it is looked for where the set is read. A whole song is not once
   * that has been done: the next one can be another window's. From then on only
   * an answer that comes too late says which it is.
   */
  isLookedFor: boolean;
  /**
   * Whether it is to be taken off again: the step that was to put it in has
   * been taken back, or it has been put in another way since.
   */
  isUnwanted: boolean;
  /**
   * For the second part of a song, the first as it is while there are two of
   * them. On screen that has all of the song by now, and goes back to this
   * should the second have to stay: see `withPartsRight`.
   */
  first?: FirstPart;
}

interface FirstPart extends Pick<WorkspaceSetItem, "id" | "notes"> {
  /** Its notes while it has all of the song. With any other, another window wrote them. */
  readonly notesInOne: string | null;
}

/** By the id each had here, the oldest first. */
const unheardRows = new Map<string, UnheardRow>();

/** Rows that were there before one of them was asked for, or that are another's. */
const rowsHeardOf = new Set<string>();

/**
 * Finds those of them that are in a set as it was read.
 *
 * One is known by its row not having been there before, and by its being the
 * song that was asked for in the place it was asked for: another window can have
 * put the same song in. Songs may be moved around it after that, so this has to
 * be done before anything else is sent. See `knowServerOrder`.
 *
 * The second part of a song is also known by where it comes in, whatever another
 * window has done to its notes or its end by then.
 */
function recogniseRows(setId: string, items: readonly WorkspaceSetItem[]): void {
  if (unheardRows.size === 0) return;
  for (const unheard of [...unheardRows.values()].reverse()) {
    if (unheard.setId !== setId || !unheard.isLookedFor || unheard.row !== null) continue;
    const row = items.find(
      (item, index) =>
        !rowsHeardOf.has(item.id) &&
        (items[index - 1]?.id ?? null) === unheard.afterId &&
        (isSameSong(item, unheard.song) || isSamePart(item, unheard.song)),
    );
    if (row === undefined) continue;
    unheard.row = row;
    rowsHeardOf.add(row.id);
  }
  for (const { id } of items) rowsHeardOf.add(id);
}

/** Whether a row is what was asked for. */
const isSameSong = (row: Omit<WorkspaceSetItem, "id">, asked: Omit<WorkspaceSetItem, "id">) =>
  row.trackId === asked.trackId &&
  (row.notes ?? null) === (asked.notes ?? null) &&
  isStoredAs(trimOf(row), trimOf(asked));

/** Whether it comes in later than its song does, as the second half of a split. */
const isPartOfSong = (song: Omit<WorkspaceSetItem, "id">) => trimOf(song).inSeconds !== null;

/** Whether a row is the second part that was asked for, changed since or not. */
const isSamePart = (row: WorkspaceSetItem, asked: Omit<WorkspaceSetItem, "id">) =>
  isPartOfSong(asked) &&
  row.trackId === asked.trackId &&
  isSamePoint(trimOf(row).inSeconds, trimOf(asked).inSeconds);

/** Whether there may be one in this set that has to be taken off it. */
const hasUnwantedRow = (setId: string | null): boolean =>
  [...unheardRows.values()].some(
    ({ setId: of, isUnwanted, isLookedFor, row }) =>
      of === setId && isUnwanted && (isLookedFor || row !== null),
  );

/** Those that have to be taken off a set, as it was read. */
function unwantedRowsIn(
  setId: string,
  items: readonly WorkspaceSetItem[],
): readonly WorkspaceSetItem[] {
  recogniseRows(setId, items);
  const shown = idsOf(useWorkspace.getState().set.items);
  // Another window may have given it notes or other points since, and does want it.
  // So it does with the one that is left where it has taken the first part out.
  const isUnwanted = (item: WorkspaceSetItem) =>
    [...unheardRows.values()].some(({ isUnwanted, row, song, first }) => {
      if (!isUnwanted || row?.id !== item.id) return false;
      const isFirstGone =
        first !== undefined && shown.includes(first.id) && !idsOf(items).includes(first.id);
      const isAsAsked = (points: TrimPoints) => isSameSong(item, { ...song, ...points });
      return !isFirstGone && [trimOf(song), ...(trimsHeard.get(item.id) ?? [])].some(isAsAsked);
    });
  return items.filter((item) => isUnwanted(item) && !shown.includes(item.id));
}

/**
 * Lets go of those that have been found: the set has been read, so they are on
 * screen, or are to be taken off. The latter are kept until they have been. Any
 * other can still turn up.
 */
function forgetFoundRows(setId: string, leftOver: readonly WorkspaceSetItem[]): void {
  const isLeftOver = (row: WorkspaceSetItem) => leftOver.some(({ id }) => id === row.id);
  for (const [id, unheard] of unheardRows) {
    if (unheard.setId !== setId) continue;
    if (unheard.row === null) unheard.isLookedFor = isPartOfSong(unheard.song);
    else if (!isLeftOver(unheard.row)) unheardRows.delete(id);
  }
}

/** Lets go of one that is on the server no longer. */
function forgetRow(rowId: string): void {
  for (const [id, { row }] of unheardRows) if (row?.id === rowId) unheardRows.delete(id);
}

/** Whether two points of a song are the same one. They are rounded to be stored. */
const isSamePoint = (a: number | null, b: number | null): boolean =>
  a === null || b === null ? a === b : Math.abs(a - b) < 0.01;

/** Whether these are the points that were asked for. */
const isStoredAs = (stored: TrimPoints, asked: TrimPoints): boolean =>
  isSamePoint(stored.inSeconds, asked.inSeconds) &&
  isSamePoint(stored.outSeconds, asked.outSeconds);

/** Whether a song goes on in the next one from where it goes out, as in the halves of a split. */
function goesOnIn(first: WorkspaceSetItem, second: WorkspaceSetItem): boolean {
  const { outSeconds } = trimOf(first);
  return (
    first.trackId === second.trackId &&
    outSeconds !== null &&
    isSamePoint(outSeconds, trimOf(second).inSeconds)
  );
}

/** Takes back an edit the server refused, and the step that offered to undo it. */
function takeBackEdit(edit: Edit): void {
  const { entryId } = edit;
  const change: EditChange = {
    ...edit.change,
    items: edit.change.items.filter(({ id }) => !givenUp.has(rowIdOf(id))),
  };
  if (entryId !== null && undoneEntries.has(entryId)) {
    // It is off the screen already. What is left is whoever waits for its row.
    for (const { id, from } of change.items) if (from === null) finishMaking(id);
    // What was not taken out is still there, whatever comes of putting it back.
    const isGraphRowLeft = [...change.nodes, ...change.transitions].some((row) => row.to === null);
    if (isGraphRowLeft) inDoubt.add("graph");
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
  takeBack({ ...change, transitions: [], items: [] }, since);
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
const reasonOf = (error: unknown): string =>
  error instanceof Error && error.message ? ` ${error.message.replace(/\.$/, "")}.` : "";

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
  /** Whether an edit to one is unsent or unanswered. */
  readonly isSaving: () => boolean;
  /**
   * Reads the set's effects. Given the songs in the set as it was read, `take`
   * shows them in place of the ones here, and `isNew` is whether they are any
   * different from those by now. Some can still have to be put back where they
   * were before something that was refused: they are shown so already, and
   * `putRight` sends that. It resolves to whether the server has taken it.
   */
  readonly readAgain: () => Promise<{
    readonly among: (songs: ReadonlySet<string>) => {
      readonly isNew: () => boolean;
      readonly take: () => void;
      readonly putRight: (() => Promise<boolean>) | null;
    };
    /** Whether the server has any on this song. */
    readonly isOn: (itemId: string) => boolean;
    /** Whether one of those is being saved here, and so was put there by this window. */
    readonly isSavedHere: (itemId: string) => boolean;
  }>;
  /**
   * Shows what some ops lead to, at once. With `showSet`, along with the change
   * to the set that they are a part of: see `follow`. What was on the songs that
   * are put `back` is shown on them again, though it is still to be restored.
   */
  readonly show: (
    ops: readonly EffectOp[],
    showSet?: () => void,
    back?: readonly string[],
  ) => void;
  /**
   * Shows the set as it was before a split or a join that was refused, with the
   * effects that it had moved on the parts they came from. What else it did to
   * them is for `takeBack`. Edits made after `since` are of them there.
   */
  readonly showBack: (ops: readonly EffectOp[], since: number, showSet: () => void) => void;
  /**
   * The songs of the open set have changed, and nobody else has been told of it.
   * Puts the effects on them as they are now.
   */
  readonly follow: () => void;
  /** Tells the server where `show` has put clips back, as far as it is not so there. */
  readonly save: (ops: readonly EffectOp[]) => void;
  /**
   * Sends what `show` did. Rejects as soon as the server refuses one of them,
   * by which time that clip is back to what the server has, and any edit to it
   * that the server had not agreed to before has been taken back and said. But
   * not `entryId`: that is the step's own, which is for the caller to report.
   */
  readonly send: (ops: readonly EffectOp[], entryId: number) => Promise<void>;
  /**
   * Takes back what `show` did for a step the server has refused one op of, so
   * that a group goes back whole. Edits made after `since` stand.
   */
  readonly takeBack: (ops: readonly EffectOp[], since: number) => void;
  /**
   * Leaves a song that there never was out of the edits that the server has yet
   * to answer, as it has been left out of the undo stack by now. One of them can
   * still be refused, and must not put an effect back on that song.
   */
  readonly leaveOut: (isOnIt: (effect: SetEffect | null) => boolean) => void;
  /**
   * Records each effect that is not where some ops were to put it as a step of
   * its own, for ops that no step is about any more. Returns whether there is one
   * that can be undone next.
   */
  readonly recordLeft: (ops: readonly EffectOp[]) => boolean;
  /** How many of these effects are wholly outside what plays of the song they are on. */
  readonly countUnheard: (effectIds: ReadonlySet<string>) => number;
  /**
   * For a song that is about to be taken off the server, and what is on it with
   * it. Waits for every save of an effect that is open, and resolves to whether
   * none of the effects that are on another song here is on that song there, or
   * may be.
   */
  readonly areOff: (itemId: string) => Promise<boolean>;
  /**
   * The same, for a removal in its turn. An effect that is shown on another song
   * may be on this one, where nobody said whether a move of it was done. Asks for
   * each of those to be where it is shown, and resolves to whether they are.
   */
  readonly bringOff: (itemId: string) => Promise<boolean>;
  /**
   * Null when every effect of the set is known here. Otherwise they are read,
   * again if that has failed before, and this resolves to whether they are
   * known now.
   */
  readonly known: () => Promise<boolean> | null;
  /**
   * An undo has brought a removed song back, and `itemId` is its new row. The
   * server deleted its effects with the old one; this puts them back on it.
   * Resolves to a warning when some would not go back.
   */
  readonly restore: (itemId: string) => Promise<string | null>;
  /** The step that put songs `back` is over: none of them is still on its way. See `show`. */
  readonly endReturn: () => void;
  /**
   * What cutting a song in two does to the effects on it, with `secondId` for
   * the half that comes in at the cut.
   */
  readonly split: (
    itemId: string,
    secondId: string,
    atSeconds: number,
  ) => readonly EffectOp[];
  /**
   * Whether the server has yet to agree to an edit to an effect on a song, or
   * to one that took an effect off it. Refused, that is on the song as it was.
   */
  readonly isSavingOn: (itemId: string) => boolean;
  /**
   * Whether there is an effect that the server may have in another place than
   * it is shown in, or did when the set was last read.
   */
  readonly isAnyUnheard: () => boolean;
  /**
   * What making one song of two parts does to the effects on the second: they
   * go to the first, at the same times.
   */
  readonly join: (firstId: string, secondId: string) => readonly EffectOp[];
}

let effectHistory: EffectHistory | null = null;

/** Joins the effect clips to the undo stack. Called once, by their store. */
export function connectEffectHistory(effects: EffectHistory): void {
  effectHistory = effects;
}

/**
 * Records an edit to some effect clips that is already on screen, as one step.
 *
 * Returns the entry's id: a new one, or the previous entry's when the edit was
 * folded into it.
 */
export function recordEffectEdit(
  kind: EditKind,
  label: string,
  ops: readonly EffectOp[],
): number | null {
  return pushHistory({
    kind,
    label,
    // Nothing in this store changes: the clips are the ops' to describe.
    before: useWorkspace.getState(),
    revert: ops.map(inverseEffect),
    reapply: ops,
  }).entryId;
}

/**
 * Records where the server has left an effect that it would not have put back,
 * as a step on top of the others. Nothing was edited, so this is never folded
 * into the edit before it.
 *
 * The song it was to go back to can have been taken out of the set since. Then
 * the step goes under that one: the song has to be back first. Returns whether
 * it is the next to be undone, or null when no step can lead there.
 */
export function recordEffectLeft(kind: EditKind, label: string, op: EffectOp): boolean | null {
  const { past, set } = useWorkspace.getState();
  const isOut = (effect: SetEffect | null) =>
    effect !== null && !set.items.some(({ id }) => id === idNow(effect.setItemId));
  const change: EditChange = { nodes: [], transitions: [], items: [] };
  const edit = { kind, label, change, revert: [inverseEffect(op)], reapply: [op] };
  if (isOut(op.to)) return null;
  if (!isOut(op.from)) {
    commitHistory(edit, true);
    return true;
  }
  const isRemoval = ({ id, to }: RowChange<WorkspaceSetItem>) =>
    to === null && idNow(id) === idNow(op.from!.setItemId);
  const at = past.findLastIndex((entry) => entry.change.items.some(isRemoval));
  const removal = past[at];
  if (removal === undefined) return null;
  // By its age it comes between the two as well: see `byAge`.
  const id = (Math.max(past[at - 1]?.id ?? 0, removal.id - 1) + removal.id) / 2;
  const entry: HistoryEntry = { ...edit, id, at: nowMs() };
  useWorkspace.setState({ past: past.toSpliced(at, 0, entry), future: [], undoOffer: null });
  return false;
}

/* --------------------------------------------------- history: execution -- */

/** Refusals. The store announces these itself; callers must not repeat them. */
const REFUSE_PENDING = "That edit is still saving — try again in a moment.";
const REFUSE_NO_NODE = "That track is no longer on the canvas, so this cannot be undone.";
const REFUSE_NO_TRANSITION = "That transition no longer exists, so this cannot be undone.";
const REFUSE_NO_SET_ITEM = "That track is no longer in the set, so this cannot be undone.";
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
    }
  /** `order` is the running order the step leads to, by id. */
  | {
      readonly kind: "addSetItem";
      readonly item: WorkspaceSetItem;
      readonly order: readonly string[];
      /** The row whose removal this undoes. */
      readonly instead: string;
    }
  | { readonly kind: "removeSetItem"; readonly item: WorkspaceSetItem }
  | {
      readonly kind: "reorderSetItem";
      readonly itemId: string;
      readonly order: readonly string[];
    }
  /** `from` is what the item was trimmed to before the step moved anything. */
  | { readonly kind: "trimSetItem"; readonly itemId: string; readonly from: TrimPoints }
  /** Every effect the step changes, together. */
  | { readonly kind: "changeEffects"; readonly ops: readonly EffectOp[] };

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

      case "addSetItem": {
        const { itemId } = op;
        const instead = idNow(itemId);
        plan.push(({ set }) => ({
          kind: "addSetItem",
          item: set.items.find((item) => item.id === idNow(itemId))!,
          order: idsOf(set.items),
          instead,
        }));
        break;
      }

      case "removeSetItem":
      case "reorderSetItem":
      case "trimSetItem": {
        const item = itemById(idNow(op.itemId));
        if (item === undefined) return { ok: false, reason: REFUSE_NO_SET_ITEM };
        if (op.op === "removeSetItem") plan.push({ kind: "removeSetItem", item });
        else if (op.op === "trimSetItem") {
          plan.push({ kind: "trimSetItem", itemId: item.id, from: trimOf(item) });
        } else {
          plan.push(({ set }) => ({
            kind: "reorderSetItem",
            itemId: item.id,
            order: idsOf(set.items),
          }));
        }
        break;
      }

      // Below, all of them at once.
      case "changeEffect":
        break;
    }
  }
  // Their store knows each clip's row on the server, whatever that is by now.
  const effects = effectOps({ reapply: ops });
  if (effects.length > 0) plan.push({ kind: "changeEffects", ops: effects });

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
  for (const row of change.items.filter(isNew)) {
    const tempId = tempItemId(row[side]?.trackId ?? "");
    remade.set(idNow(row.id), tempId);
    startMaking(tempId);
  }
  return awaited;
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
async function runOp(op: ResolvedOp, entryId: number): Promise<string | null> {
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

    case "addSetItem": {
      const { item, order, instead } = op;
      // The song was never added in the first place, which has been said.
      if (isTempId(rowIdOf(instead))) return null;
      // Nobody may have said whether its row went.
      await knowServerOrder(requireSetId());
      if (serverOrder.includes(rowIdOf(instead))) {
        keepRow(item, instead);
        // Another part of the song may have been put in its place by now. If it
        // is not moved, the order that the server has is shown.
        const refusal = await tried(moveRow(requireSetId(), rowIdOf(instead), order));
        if (refusal !== null) doubtSet();
        return null;
      }
      try {
        await addRow(requireSetId(), item, order);
      } catch (error) {
        // The step is offered again, so the song is not to be there until then.
        // As it is read, it would be without its effects, and no step would lead
        // to them.
        const unheard = unheardRows.get(item.id);
        if (unheard !== undefined) unheard.isUnwanted = true;
        throw error;
      }
      return null;
    }

    case "removeSetItem":
      await sendRemoval(requireSetId(), op.item);
      return null;

    case "reorderSetItem":
      await sendMove(requireSetId(), op.itemId, op.order);
      return null;

    case "trimSetItem": {
      // The step has already put the points on the item, so what is sent is
      // what is on screen, in turn with any trim made just before it.
      const { isLatest, refusal } = await saveTrim(requireSetId(), op.itemId, op.from);
      if (isLatest && refusal !== null) throw refusal;
      return null;
    }

    case "changeEffects":
      await effectHistory?.send(op.ops, entryId);
      return null;
  }
}

/**
 * Puts back the effects of the songs a step has put back: the server deleted
 * them along with the old rows.
 *
 * Part of the step, so an undo queued behind it finds them there, but not of
 * its turn at the running order. One of them may be moved in the meantime to a
 * song that is waiting for the next turn, and each would wait for the other.
 */
async function restoreEffects(plan: readonly ResolvedOp[]): Promise<void> {
  for (const op of plan) {
    if (op.kind !== "addSetItem") continue;
    const itemId = rowIdOf(op.item.id);
    // Back on the row it had, which kept them; or never added at all.
    if (itemId === rowIdOf(op.instead) || isTempId(itemId)) continue;
    const warning = await effectHistory?.restore(itemId);
    if (warning) useWorkspace.getState().announceFailure(warning);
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
  /** An edit that is sent as a redo is, but was never made before. */
  readonly isNew: boolean;
}

/** Oldest first, whatever order they were put there in. */
const byAge = (entries: readonly HistoryEntry[]): readonly HistoryEntry[] =>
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
        const warning = await runOp(op, entry.id);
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

/**
 * What the step in flight did, with the songs it took out as its entry has them
 * by now: a trim made to one before that can have been refused since.
 */
function asCorrected(change: EditChange): EditChange {
  const items = change.items.map((row) => {
    const held = entryInFlight?.change.items.find(({ id }) => idNow(id) === idNow(row.id));
    return row.to === null && held?.from ? { ...row, from: held.from } : row;
  });
  return { ...change, items };
}

/** Takes a step the server refused off the screen, puts its entry back and says so. */
function refuseStep(step: Step, error: unknown): void {
  const { direction, entry, change, since, isNew } = step;
  if (direction === "undo") undoneEntries.delete(entry.id);
  else undoneEntries.add(entry.id);
  // The song was given up while the undo of adding it was on its way, and that
  // has been said. No step is about it, so it is not shown again for this: what
  // the server has after all is read.
  const isAddUndone = direction === "undo" && change.items.some(({ to }) => to === null);
  if (isAddUndone && entryInFlight === null) {
    inDoubt.add("set");
    return;
  }
  const showBack = () => takeBack(direction === "redo" ? asCorrected(change) : change, since);
  const effectsIn = (held: HistoryEntry | null) => {
    const ops = held === null ? [] : effectOps(held);
    return direction === "undo" ? ops.map(inverseEffect) : ops;
  };
  const firstId = isSplitOrJoin(entry) ? idNow(trimIn(step).itemId) : null;
  const isEndForgotten = firstId !== null && forgetEndsSince(firstId, since);
  if (effectHistory === null || firstId === null) showBack();
  else {
    const moved = effectsIn(entryInFlight);
    correctHistory((held) =>
      held.id <= since ? held : withOps(held, effectOps(held).map(onPartAgain(moved))),
    );
    effectHistory.showBack(moved, since, showBack);
  }
  if (entryInFlight !== null) effectHistory?.takeBack(effectsIn(entryInFlight), since);
  const { past, future } = useWorkspace.getState();
  const others = (entries: readonly HistoryEntry[]) =>
    entries.filter((held) => held.id !== entry.id);
  const isCovered = past.some((held) => held.id > (direction === "undo" ? entry.id : since));
  // Another mix has the technique, and trying again does not change that. Left
  // on top, it would be in the way of every edit before it.
  const isHopeless = error instanceof TransitionConflictError;
  // None, when the edit it is of has turned out to be one the server refused.
  const back = entryInFlight === null || isHopeless || isNew ? [] : [entryInFlight];
  useWorkspace.setState({
    past: direction === "undo" ? byAge([...others(past), ...back]) : others(past),
    // A new edit is what empties the redo stack, and there has been one.
    future: direction === "undo" || isCovered ? others(future) : [...others(future), ...back],
  });
  const isGone = isNew && error instanceof ApiError && error.status === 404;
  const reason = isGone
    ? " It is no longer in the set — it may have been removed in another window."
    : reasonOf(error);
  const { announceFailure } = useWorkspace.getState();
  const besides = [
    ...(isEndForgotten ? ["What you have since trimmed off its end is taken back as well."] : []),
    ...(firstId === null ? [] : unheardSince(since)),
  ];
  const isChangedElsewhere = error instanceof ChangedElsewhereError;
  if (isNew) {
    const isJoin = entry.kind === "join-items";
    const attempt = `${entry.label.charAt(0).toLowerCase()}${entry.label.slice(1)}`;
    const left = isJoin ? "still in two parts" : "one clip again";
    const again = isGone ? [] : [`Press ${isJoin ? "J" : "S"} again to ${isJoin ? "join" : "split"}.`];
    announceFailure([`Could not ${attempt}, so it is ${left}.${reason}`, ...besides, ...again].join(" "));
    return;
  }
  if (isChangedElsewhere) {
    // The set is read again for it, and no step leads past that.
    const again =
      entry.kind === "split-item"
        ? "Press J to join them."
        : direction === "redo"
          ? "Press J again to join."
          : "Press S to split it again.";
    announceFailure([`Could not ${direction} ${entry.label}.${reason}`, ...besides, again].join(" "));
    return;
  }
  // Names the step and says the entry is still there: the recovery from a
  // refused undo is to press Undo again, and the DJ has to be told that it
  // is still available rather than left guessing whether it was spent.
  const button = direction === "undo" ? "Undo" : "Redo";
  // Of more than one part, some can have been done, and has to be put right yet.
  const isUntouched = entry.reapply.length === 1 && !mayBeDone(error);
  const again = `${isUntouched ? "Nothing changed; " : ""}${button} will try it again.`;
  // The edit it is of was refused as well, and is on neither stack. What it had
  // done to an effect can be there all the same. That is a step of its own now.
  const isLeft =
    entryInFlight === null &&
    effectHistory !== null &&
    effectHistory.recordLeft(effectsIn(askedInFlight));
  const next =
    entryInFlight === null
      ? isLeft && direction === "undo"
        ? [again]
        : []
      : isHopeless
        ? [`${button} will skip it.`]
        : !isCovered
          ? [again]
          : direction === "undo"
            ? ["What you have done since is kept, and Undo takes that back first."]
            : ["What you have done since is kept."];
  announceFailure([`Could not ${direction} ${entry.label}.${reason}`, ...besides, ...next].join(" "));
}

/**
 * An edit to an effect that was made while a join was on its way, now that this
 * is refused. The song was one then, and the effect on that. It has gone back to
 * the part that it came from, and so the edit is of it there.
 */
export const onPartAgain =
  (moved: readonly EffectOp[]) =>
  (op: EffectOp): EffectOp => {
    const { from, to } = moved.find(({ effectId }) => effectId === op.effectId) ?? {};
    if (!from || !to || from.setItemId === to.setItemId) return op;
    const isOnWhole = (effect: SetEffect) => idNow(effect.setItemId) === idNow(to.setItemId);
    const back = (effect: SetEffect | null) =>
      effect && isOnWhole(effect) ? { ...effect, setItemId: from.setItemId } : effect;
    return { ...op, from: back(op.from), to: back(op.to) };
  };

/** The trim in a split or a join, or in a step to one: that of the first part. */
const trimIn = ({ plan }: Pick<Step, "plan">) =>
  plan.find((op): op is Extract<ResolvedOp, { kind: "trimSetItem" }> => op.kind === "trimSetItem")!;

/**
 * Leaves what was done to the end of a song since a split or a join that was
 * refused out of the stacks. It was the end of another clip than there is now:
 * of one that had the second part in it, or of one that did not. Left to stand,
 * it would have some of the song played twice, or not at all. Returns whether
 * there was anything.
 */
function forgetEndsSince(itemId: string, since: number): boolean {
  let isAny = false;
  const rest = ({ outSeconds: _, ...others }: Partial<WorkspaceSetItem>) => others;
  correctHistory((entry) => {
    if (entry.id <= since) return entry;
    const items = entry.change.items.flatMap((row) => {
      const { id, from, to } = row;
      const isEnd = from !== null && to !== null && idNow(id) === itemId && "outSeconds" in to;
      if (!isEnd) return [row];
      isAny = true;
      const left = { ...row, from: rest(from), to: rest(to) };
      return Object.keys(left.to).length === 0 && row.order === null ? [] : [left];
    });
    if (items.length === entry.change.items.length && !isAny) return entry;
    const change = { ...entry.change, items };
    const isEmpty = entry.kind === "trim-item" && items.length === 0;
    return isEmpty ? null : { ...entry, change };
  });
  return isAny;
}

/**
 * Says how many effects that were put on a joined song since, or moved there,
 * are not heard now that it is in two parts: past the end of the first part, on
 * that, or before the second comes in, on that.
 */
function unheardSince(since: number): readonly string[] {
  if (effectHistory === null) return [];
  const { past } = useWorkspace.getState();
  const changed = past.filter(({ id }) => id > since).flatMap((entry) => effectOps(entry));
  const count = effectHistory.countUnheard(new Set(changed.map(({ effectId }) => effectId)));
  if (count === 0) return [];
  return [
    count === 1
      ? "An effect you have changed since is outside the part that it is on, and is not heard."
      : `${count} effects you have changed since are outside the part that they are on, and are not heard.`,
  ];
}

/**
 * Whether there may be an effect on a song that is not shown on it, or that will
 * be put back on it: an edit to one has not been answered, or was given up on
 * and the set has not been read since. It would be lost with the song.
 */
const mayHoldEffects = (itemId: string): boolean =>
  effectHistory !== null &&
  (effectHistory.isSavingOn(itemId) || (inDoubt.has("set") && effectHistory.isAnyUnheard()));

/** Whether a step cuts a song in two, or makes one of two parts. See `runSplit`. */
const isSplitOrJoin = ({ kind }: HistoryEntry): boolean =>
  kind === "split-item" || kind === "join-items";

/**
 * Sends a split or a join, or an undo or a redo of one, and takes all of it
 * back if the server refuses any of it. To join two parts is to undo a split,
 * and to undo a join is to split the song again, so there are two ways through
 * this and not four.
 *
 * There is no one request for it. The second half is a set item to add or to
 * remove, the first is to be trimmed, and the effects over the rest of the song
 * go from the one to the other. Where some of that has been done by the time
 * the rest is refused, the server is put right again as well.
 *
 * The effects are moved while both halves are there, since removing one deletes
 * what is on it: it is removed when every one of them has been answered, and
 * the trim as well. The trim does not wait for the effects. A song that is
 * taken out waits for its trim, and an effect on it can be waiting for that, so
 * each would wait for the other. And the effects are not moved in the turn at
 * the running order: they may be waiting for a song that is to be added in the
 * next one, and that would be the same again. That leaves a time when the
 * second half is on the server and not on screen, with nothing in turn.
 * `isOrderKept` is for that.
 *
 * A join gives the first part the notes of both, and undoing it takes those of
 * the second off again. That waits until the second part is there with them:
 * until then the server has them nowhere else. For the same reason, a second
 * part is only taken off again when the first has the notes of both back.
 *
 * All of that writes over the first part, so before any of it is sent the set is
 * read once, for what another window may have done to that. See `lookAtSong`.
 *
 * What comes of it is one of two things, and never something between them: the
 * song in one, or in two parts as it was. Where the server has not been brought
 * to that by the end of this, it is gone on with after each read of the set. See
 * `partsOwed` and `withPartsRight`.
 */
async function runSplit(step: Step, before: readonly WorkspaceSetItem[]): Promise<boolean> {
  const { entry, plan } = step;
  const { graphId, setId } = useWorkspace.getState();
  const isOpen = () => isStillOpen({ graphId, setId });
  const find = <Kind extends ResolvedOp["kind"]>(kind: Kind) =>
    plan.find((op): op is Extract<ResolvedOp, { kind: Kind }> => op.kind === kind);
  const [trim, add, removal, effects] = [
    trimIn(step),
    find("addSetItem"),
    find("removeSetItem"),
    find("changeEffects"),
  ];
  const send = (op: ResolvedOp | undefined): Promise<unknown> =>
    op === undefined ? Promise.resolve(null) : runOp(op, entry.id);
  // The song was itself refused, which has been said, and its halves with it.
  const isMoot = () => isTempId(rowIdOf(trim.itemId));

  // Only a join of two parts that both have notes changes any.
  const noteChange = step.change.items.find(({ from, to }) => from && to && "notes" in from);
  const isNoted = noteChange !== undefined;

  if (lastOrderWrite === null) serverOrder = idsOf(before);
  isOrderKept = true;
  isSplitToBeSent = true;
  const song = before.find(({ id }) => id === trim.itemId)!;
  // Cutting a song in two for the first time, or again, writes over no more
  // than any trim does.
  const isLookedAt = entry.kind === "join-items" || removal !== undefined;
  const looking = isLookedAt ? tried(lookAtSong(setId!, song, removal?.item)) : null;
  // A trim that is still open, and can yet be refused.
  const olderTrim = openTrimOf(trim.itemId);
  trimsHeard.delete(trim.itemId);
  notesHeard.delete(trim.itemId);
  try {
    let letThemGo!: () => void;
    const gate = looking && new Promise<void>((resolve) => (letThemGo = resolve));
    // In turn from the start, with whatever is done to the song meanwhile.
    const trimming = saveTrim(setId!, trim.itemId, trim.from, null, gate);
    const sendAddition = async () => {
      if ((await looking) === null && !isMoot()) await send(add);
    };
    const adding = add === undefined ? null : tried(inTurn(before, sendAddition));
    if (looking !== null) {
      const reason = await looking;
      if (!isOpen()) return false;
      if (reason !== null) {
        isSplitToBeSent = false;
        refuseStep(step, reason);
      }
      letThemGo();
      if (reason !== null) {
        const [{ isLatest, refusal }] = await Promise.all([trimming, adding]);
        if (isOpen() && isLatest && refusal !== null) sayNotTrimmed(song, refusal);
        return false;
      }
    }
    if (add === undefined) isSplitToBeSent = false;
    const [refusal, trimmed, noted] = await Promise.all([
      adding ?? tried(send(effects)),
      trimming,
      isNoted && add === undefined ? tried(sendNotes(setId!, trim.itemId)) : null,
    ]);
    if (!isOpen()) return false;
    if (isMoot()) {
      isSplitToBeSent = false;
      return true;
    }

    // A trim made since may be what was refused, after this one was taken.
    const { isTaken } = trimmed;
    let error = refusal ?? (isTaken ? null : trimmed.refusal) ?? noted;
    if (error === null && isNoted && add !== undefined) {
      error = await tried(sendNotes(setId!, trim.itemId));
      if (!isOpen()) return false;
    }
    isSplitToBeSent = false;
    // As it is while the song is in two parts, should the second have to stay.
    const notesOf = (side: Side) => (noteChange?.[side] ?? song).notes ?? null;
    const [inTwo, inOne]: [Side, Side] = add === undefined ? ["from", "to"] : ["to", "from"];
    const first: FirstPart = {
      id: rowIdOf(trim.itemId),
      notes: notesOf(inTwo),
      notesInOne: notesOf(inOne),
    };
    if (error === null) {
      const takeOff = () => sendRemoval(setId!, removal!.item, true);
      error = await tried(add === undefined ? inTurn(before, takeOff) : send(effects));
      if (!isOpen()) return false;
      // By now the rest of an undo has been done. Cut short again, the song
      // would stop at the cut if the second half has gone after all.
      if (removal !== undefined && (mayBeDone(error) || isNotFound(error))) {
        const { id, ...part } = asItIsNow(removal.item);
        const row = { ...part, id: rowIdOf(id) };
        const about = { setId: setId!, song: part, afterId: null, row, first };
        unheardRows.set(id, { ...about, isLookedFor: true, isUnwanted: true });
        return true;
      }
    }
    if (error === null) return true;

    if (add !== undefined) givenUp.add(rowIdOf(add.item.id));
    // A trim that was refused has been taken back already, to what the server
    // has. An older trim can have been refused along with it.
    const items = isTaken ? step.change.items : step.change.items.map(withoutTrim);
    refuseStep({ ...step, change: { ...step.change, items } }, error);
    owePart(setId!, first.id, trimmed, olderTrim);
    const isFirstRight = await putPartRight(setId!, first.id);
    if (add !== undefined) await takeOutAgain(setId!, before, add.item, first, isFirstRight);
    return false;
  } finally {
    if (isOpen()) {
      isOrderKept = false;
      if (lastOrderWrite === null) showServerOrder();
    }
  }
}

/** A change without what it did to the points of a song that is there before and after it. */
function withoutTrim(row: RowChange<WorkspaceSetItem>): RowChange<WorkspaceSetItem> {
  if (row.from === null || row.to === null) return row;
  const rest = ({ inSeconds: _in, outSeconds: _out, ...others }: Partial<WorkspaceSetItem>) =>
    others;
  return { ...row, from: rest(row.from), to: rest(row.to) };
}

/** Resolves to why something was refused, or to null. */
const tried = (part: Promise<unknown>): Promise<unknown> =>
  part.then(
    () => null,
    (error: unknown) => error ?? new Error("The server refused the change."),
  );

/** A trim that the server may still refuse, and what the song goes back to then. */
interface OpenTrim {
  readonly points: TrimPoints;
  /** The undo entries it is in. */
  readonly entries: readonly number[];
}

function openTrimOf(itemId: string): OpenTrim | null {
  const save = trimSaves.get(itemId);
  if (save === undefined || save.entries.size === 0) return null;
  return { points: save.confirmed, entries: [...save.entries] };
}

/** A song the server has to be told of: it has other points or notes there than here. */
interface PartOwed {
  readonly setId: string;
  /** The song as it is to be: as it is on screen, or was when its set was left. */
  song: Partial<WorkspaceSetItem>;
  /** The points it can have there. With any other, another window has trimmed it since. */
  readonly ends: TrimPoints[];
  /** The same for its notes. */
  readonly notes: (string | null)[];
  isTrimOwed: boolean;
  areNotesOwed: boolean;
  /** Set where the points that it is to have were never agreed to themselves. */
  olderTrim: OpenTrim | null;
  /** Whether the DJ has been told that it is not saved yet. */
  isSaid: boolean;
}

/**
 * The first parts of songs, by row, that a split or a join has left with
 * another end or other notes on the server than they have here: it was refused
 * part-way, and what had been done of it could not be put right.
 *
 * That would be neither the song in one nor in two parts. The second part would
 * play what the first plays as well, or nobody would play it. So the set stays
 * in doubt, and they are put right as soon as it can be read again, and again
 * after that until the server has agreed.
 */
const partsOwed = new Map<string, PartOwed>();

/** Notes that a song is owed what it is here, as far as the server has something else. */
function owePart(
  setId: string,
  id: string,
  { confirmed, sent }: { readonly confirmed: TrimPoints; readonly sent: readonly TrimPoints[] },
  olderTrim: OpenTrim | null,
): void {
  const song = songNow(id);
  if (song === null) return;
  const held = partsOwed.get(id);
  const [points, notes] = [trimsHeard.get(id) ?? [], notesHeard.get(id) ?? []];
  const isAsHere = [confirmed, ...points].every((there) => sameTrim(there, trimOf(song)));
  const owed: PartOwed = {
    setId,
    song,
    ends: [
      ...(held?.ends ?? []),
      ...[confirmed, ...sent, ...points],
      // Of a trim that was made since, and may be on its way.
      ...(trimSaves.get(id)?.sent ?? []),
    ],
    notes: [...(held?.notes ?? []), ...notes],
    isTrimOwed: held?.isTrimOwed || !isAsHere,
    areNotesOwed: held?.areNotesOwed || notes.some((there) => there !== (song.notes ?? null)),
    olderTrim,
    isSaid: false,
  };
  if (owed.isTrimOwed || owed.areNotesOwed) partsOwed.set(id, owed);
}

/** The server has agreed to one of the two. */
function settlePart(id: string, what: "isTrimOwed" | "areNotesOwed"): void {
  const owed = partsOwed.get(id);
  if (owed === undefined) return;
  owed[what] = false;
  if (!owed.isTrimOwed && !owed.areNotesOwed) partsOwed.delete(id);
}

/**
 * Gives a song on the server the points and the notes it has here. Resolves to
 * whether it has them. Where it does not, the set is read again, and this is
 * tried once more after that.
 */
async function putPartRight(setId: string, id: string): Promise<boolean> {
  const owed = partsOwed.get(id);
  if (owed === undefined) return true;
  const [trim, notes] = await Promise.all([
    owed.isTrimOwed ? putTrimRight(setId, id, owed) : null,
    owed.areNotesOwed ? tried(sendNotes(setId, id)) : null,
  ]);
  const refusal = trim ?? notes;
  if (refusal === null) return true;
  inDoubt.add("set");
  // It has been taken out in another window, and nothing is owed to it.
  if (isNotFound(refusal)) partsOwed.delete(id);
  else if (!owed.isSaid) {
    owed.isSaid = true;
    const state = useWorkspace.getState();
    const what = [
      ...(owed.isTrimOwed ? ["where it goes out"] : []),
      ...(owed.areNotesOwed ? ["its notes"] : []),
    ].join(" and ");
    state.announceFailure(
      `${titleOf(state, owed.song.trackId ?? "")} is not saved yet as it is shown here: the server has not taken ${what}.${reasonOf(refusal)} It is tried again until it is saved, so there is nothing to press.`,
    );
  }
  return false;
}

/**
 * The points of it. Resolves to why the server would not have them, or to null.
 *
 * They can be from a trim that it had not agreed to when the song was split or
 * joined. If it refuses them, that is what is refused: the trim is taken back,
 * and the song has the points from before it.
 */
async function putTrimRight(setId: string, id: string, owed: PartOwed): Promise<unknown> {
  for (;;) {
    const points = pointsNow(id);
    // Taken out since, and its row goes with it.
    if (points === null) return null;
    const { refusal, isTaken } = await saveTrim(setId, id, points);
    // What was refused is a trim made since, which its own edit sees to.
    if (isTaken) return null;
    const { olderTrim } = owed;
    const isFinal = refusal !== null && !mayBeDone(refusal) && !isNotFound(refusal);
    if (!isFinal || olderTrim === null) return refusal;
    owed.olderTrim = null;
    takeBackTrim(id, points, olderTrim.points);
    owed.song = songNow(id) ?? owed.song;
    for (const entry of olderTrim.entries) forgetHistoryEntry(entry);
    sayNotTrimmed(owed.song, refusal);
    // Unless nothing else was heard of either, it has other ones by now.
    if (trimsHeard.has(id)) continue;
    settlePart(id, "isTrimOwed");
    return null;
  }
}

function sayNotTrimmed({ trackId = "" }: Partial<WorkspaceSetItem>, refusal: unknown): void {
  const state = useWorkspace.getState();
  const reason = isNotFound(refusal)
    ? " It is no longer in the set — it may have been removed in another window."
    : reasonOf(refusal);
  state.announceFailure(
    `Could not trim ${titleOf(state, trackId)}, so it plays as it did before.${reason}`,
  );
}

/** A song that is in two parts on the server, and was to be in one. */
interface Cut {
  readonly firstId: string;
  readonly secondId: string;
  readonly atSeconds: number;
  /** Whether it is for an effect on the second part that this was not taken away. */
  readonly hasEffect: boolean;
}

/**
 * A set as it was read, with what is still to be put right in it as it is to be.
 *
 * - `leftOver` are second parts that are to be taken off, and are not in `items`.
 * - `cuts` are the songs whose second part has to stay, since it is no longer
 *   what it was here: another window has put an effect on it, say. Such a song
 *   is in two parts again. The first ends at the cut, and has no more than its
 *   own notes.
 * - The parts that are owed something have it in `items`, unless another window
 *   has changed them since.
 */
function withPartsRight(
  setId: string,
  read: readonly WorkspaceSetItem[],
  holdsEffects: (itemId: string) => boolean,
): {
  readonly items: readonly WorkspaceSetItem[];
  readonly leftOver: readonly WorkspaceSetItem[];
  readonly cuts: readonly Cut[];
} {
  for (const [id, owed] of partsOwed) owed.song = songNow(id) ?? owed.song;
  const leftOver = unwantedRowsIn(setId, read).filter(({ id }) => !holdsEffects(id));
  const cuts: Cut[] = [];
  for (const { setId: of, row, first, isUnwanted, song } of unheardRows.values()) {
    if (of !== setId || !isUnwanted || row === null || first === undefined) continue;
    const isThis = ({ id }: WorkspaceSetItem) => id === row.id;
    const second = read.find(isThis);
    const atSeconds = trimOf(song).inSeconds;
    if (second === undefined || atSeconds === null) continue;
    // To be taken off, or put back by an undo.
    if (leftOver.some(isThis) || itemById(row.id) !== undefined) continue;

    const isOver = (item: WorkspaceSetItem | undefined): item is WorkspaceSetItem =>
      item?.trackId === second.trackId &&
      (trimOf(item).inSeconds ?? 0) < atSeconds &&
      (trimOf(item).outSeconds ?? Infinity) > atSeconds;
    // The first can have been joined to the one before it since, and is itself
    // to be taken off then.
    let known = read.find(({ id }) => id === first.id);
    for (const { row: joined, first: into } of unheardRows.values()) {
      if (known === undefined || !leftOver.includes(known) || joined?.id !== known.id) continue;
      known = read.find(({ id }) => id === into?.id);
    }
    const before = read[read.indexOf(second) - 1];
    const here = !isOver(known) && isOver(before) ? before : known;
    if (here === undefined) continue;
    const { outSeconds } = trimOf(here);
    partsOwed.delete(here.id);
    const isTrimOwed = isOver(here) && !isSamePoint(outSeconds, atSeconds);
    const areNotesOwed = here.notes === first.notesInOne && here.notes !== first.notes;
    if (isTrimOwed || areNotesOwed) {
      partsOwed.set(here.id, {
        setId,
        song: { ...here, notes: first.notes, ...(isTrimOwed ? { outSeconds: atSeconds } : {}) },
        ends: [trimOf(here)],
        notes: [here.notes],
        isTrimOwed,
        areNotesOwed,
        olderTrim: null,
        isSaid: false,
      });
    }
    // Where the song goes out can have been changed while it was one, by a trim
    // or by another join. The second goes out there then, as nothing else does.
    const isEndKept = isStoredAs(trimOf(second), trimOf(song));
    if (isTrimOwed && isEndKept && !isSamePoint(outSeconds, trimOf(second).outSeconds)) {
      partsOwed.set(second.id, {
        setId,
        song: { ...second, outSeconds },
        ends: [trimOf(second)],
        notes: [],
        isTrimOwed: true,
        areNotesOwed: false,
        olderTrim: null,
        isSaid: false,
      });
    }
    const hasEffect = holdsEffects(second.id);
    cuts.push({ firstId: here.id, secondId: second.id, atSeconds, hasEffect });
  }
  forgetFoundRows(setId, leftOver);
  for (const [id, owed] of partsOwed) {
    if (owed.setId === setId && !read.some((item) => item.id === id)) partsOwed.delete(id);
  }
  return {
    items: cuts.reduce(
      withSecondInPlace,
      read.filter((item) => !leftOver.includes(item)).map(withPartOwed),
    ),
    leftOver,
    cuts,
  };
}

/**
 * With the second part right after the first. The first can have been moved, or
 * been cut in two elsewhere, while it was all there was of the song.
 */
function withSecondInPlace(
  items: readonly WorkspaceSetItem[],
  { firstId, secondId }: Cut,
): readonly WorkspaceSetItem[] {
  const second = items.find(({ id }) => id === secondId)!;
  const others = items.filter((item) => item !== second);
  return others.toSpliced(others.findIndex(({ id }) => id === firstId) + 1, 0, second);
}

/** Has the server put a song where it is on screen. If it does not, the set is read again. */
async function moveQuietly(
  setId: string,
  before: readonly WorkspaceSetItem[],
  itemId: string,
): Promise<void> {
  const order = idsOf(useWorkspace.getState().set.items);
  if ((await tried(inTurn(before, () => sendMove(setId, itemId, order)))) !== null) doubtSet();
}

/** One song of it. */
function withPartOwed(item: WorkspaceSetItem): WorkspaceSetItem {
  const owed = partsOwed.get(item.id);
  if (owed === undefined) return item;
  const [points, notes] = [trimOf(owed.song as WorkspaceSetItem), owed.song.notes ?? null];
  const isOlder = owed.ends.some((end) => isStoredAs(trimOf(item), end));
  if (!isOlder || isStoredAs(trimOf(item), points)) settlePart(item.id, "isTrimOwed");
  if (!owed.notes.includes(item.notes) || item.notes === notes) settlePart(item.id, "areNotesOwed");
  return {
    ...item,
    ...(owed.isTrimOwed ? points : {}),
    ...(owed.areNotesOwed ? { notes } : {}),
  };
}

/** Whether there is anything in a set that the server has to be brought to. */
const isAnyToPutRight = (setId: string | null): boolean =>
  [...partsOwed.values()].some((owed) => owed.setId === setId) ||
  [...unheardRows.values()].some(
    (unheard) => unheard.setId === setId && unheard.isUnwanted && unheard.row !== null,
  );

/**
 * Sends that, once the set is on screen as `withPartsRight` gives it, along with
 * what the effects are owed. A second part is only taken off when the first has
 * all of the song and every effect is where it is to be: until then the server
 * has some of it, or of its notes, nowhere else.
 */
function putPartsRight(
  setId: string,
  leftOver: readonly WorkspaceSetItem[],
  putEffectsRight: (() => Promise<boolean>) | null = null,
): void {
  const heard = (isDone: boolean) => void (isDone || (isTurnedDown = true));
  const areEffectsRight = putEffectsRight?.() ?? true;
  if (areEffectsRight !== true) trackSetWrite(areEffectsRight.then(heard));
  const rights = new Map(
    [...partsOwed].flatMap(([id, owed]) =>
      owed.setId === setId ? [[id, putPartRight(setId, id)] as const] : [],
    ),
  );
  for (const right of rights.values()) trackSetWrite(right.then(heard));
  for (const part of leftOver) {
    const first = [...unheardRows.values()].find(({ row }) => row?.id === part.id)?.first;
    const { items } = useWorkspace.getState().set;
    const isFirstRight = rights.get(first?.id ?? "") ?? true;
    const right = Promise.all([isFirstRight, areEffectsRight]).then((all) => all.every(Boolean));
    const isGone = takeOffQuietly(setId, [...items, ...leftOver], part, false, right);
    trackSetWrite(isGone.then(heard));
  }
}

/** The same as `trimsHeard` for a song's notes. Only a join or a split writes any. */
const notesHeard = new Map<string, (string | null)[]>();

/** The last write of a song's notes that is still open, by its row. */
const noteWrites = new Map<string, Promise<unknown>>();

/**
 * Tells the server the notes a song has here. One request at a time for each
 * song, like its trims: a join can be asked for while the notes of the one
 * before it are still being put right, and the server has to end on the last.
 */
async function sendNotes(setId: string, itemId: string): Promise<void> {
  const id = rowIdOf(itemId);
  const before = noteWrites.get(id);
  const write = before === undefined ? noteNow(setId, id) : before.then(() => noteNow(setId, id));
  const done = tried(write);
  noteWrites.set(id, done);
  try {
    await write;
  } finally {
    if (noteWrites.get(id) === done) noteWrites.delete(id);
  }
}

async function noteNow(setId: string, id: string): Promise<void> {
  const { notes = null } = songNow(id) ?? {};
  try {
    await noteSetItemRequest(setId, id, notes);
    notesHeard.set(id, [notes]);
    settlePart(id, "areNotesOwed");
  } catch (error) {
    if (mayBeDone(error)) {
      notesHeard.set(id, [...(notesHeard.get(id) ?? []), notes]);
      partsOwed.get(id)?.notes.push(notes);
    }
    // It has been taken out of the set since, and its row and the notes with it.
    if (isNotFound(error) && itemById(id) === undefined) return;
    throw error;
  }
}

/**
 * Takes the second half of a split that was refused off the server, if it got
 * there. What is on it goes with it, so that has to wait until every effect
 * that was moved to it is known to be back on the song it came from, and until
 * that has all of its music and its notes again. Where that is not known, or it
 * would not go, the next read of the set decides.
 */
async function takeOutAgain(
  setId: string,
  before: readonly WorkspaceSetItem[],
  item: WorkspaceSetItem,
  first: FirstPart,
  isFirstRight: boolean,
): Promise<void> {
  const id = rowIdOf(item.id);
  if (isTempId(id)) {
    // Nobody said whether it was made.
    const unheard = unheardRows.get(item.id);
    if (unheard !== undefined) unheard.first = first;
    return;
  }
  const { id: _, ...song } = item;
  const about = { setId, song, afterId: null, row: { ...item, id }, first };
  unheardRows.set(id, { ...about, isLookedFor: true, isUnwanted: true });
  const isClear = isFirstRight && ((await effectHistory?.areOff(id)) ?? true);
  if (isClear) await takeOffQuietly(setId, before, item, true);
  else inDoubt.add("set");
}

/**
 * Takes a song that is not on screen off the server as well. Resolves to whether
 * it has gone. If not, what the server has is read again. For `isPart`, see
 * `sendRemoval`.
 *
 * It takes its turn at once and goes when `ready` says so. Until then it gives
 * way to any other write to the running order, and is gone on with after the next
 * read: what it waits for can be waiting for that one. Whoever goes ahead reads
 * the set first, and so knows that this song is still there.
 */
async function takeOffQuietly(
  setId: string,
  before: readonly WorkspaceSetItem[],
  item: WorkspaceSetItem,
  isPart = false,
  ready: Promise<boolean> | null = null,
): Promise<boolean> {
  let giveWay!: () => void;
  const isInTheWay = new Promise<false>((resolve) => (giveWay = () => resolve(false)));
  const takeOff = async () => {
    if (ready !== null && !(await Promise.race([ready, isInTheWay]))) {
      inDoubt.add("set");
      return false;
    }
    await sendRemoval(setId, item, isPart);
    return true;
  };
  try {
    const removal = inTurn(before, takeOff, ready !== null);
    if (ready !== null) givingWay.add(giveWay);
    if (!(await removal)) return false;
  } catch (error) {
    if (!isNotFound(error)) {
      inDoubt.add("set");
      return false;
    }
  } finally {
    givingWay.delete(giveWay);
  }
  forgetRow(rowIdOf(item.id));
  return true;
}

/** A press of undo or redo that has to wait, and the edit it was pressed for. */
interface QueuedStep {
  readonly direction: "undo" | "redo";
  readonly entryId: number;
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
 *
 * Each is for the edit that was next when it was pressed, not for whatever is
 * on top when its turn comes: an edit made in between is not what was meant.
 */
const queuedSteps: QueuedStep[] = [];
let stepInFlight: Promise<void> | null = null;

/**
 * Resolves once no undo or redo is in flight or queued.
 *
 * For callers that must observe the settled workspace — tests, and anything
 * that reloads. A failed step clears the queue, so this cannot wait on work
 * that will never run.
 */
export async function historySettled(): Promise<void> {
  while (stepInFlight !== null) await Promise.race([stepInFlight, closed.promise]);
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

/** Whether a step is on its way to the server, so that another would have to wait. */
export const isStepOpen = (): boolean => stepInFlight !== null;

/** The undo and redo stacks as they will be once the queued steps have been taken. */
function stacksAhead(): Pick<WorkspaceState, "past" | "future"> {
  let { past, future } = useWorkspace.getState();
  for (const { direction, entryId } of queuedSteps) {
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

/** Takes the next queued step, or drops them all when it cannot be taken. */
function nextStep(): void {
  const next = queuedSteps.shift();
  if (next === undefined) return;
  const { past, future } = useWorkspace.getState();
  const stack = next.direction === "undo" ? past : future;
  const entry = stack.find((held) => held.id === next.entryId);
  if (entry === undefined) {
    // An edit that was made since has emptied the redo stack.
    if (next.direction === "redo" && future.length === 0) {
      useWorkspace.getState().announceFailure(REFUSE_NO_REDO);
      queuedSteps.length = 0;
    }
    // Or the server has refused the edit since, and that has been said.
    else nextStep();
    return;
  }
  if (next.direction === "undo" && isBuiltOn(entry)) {
    useWorkspace
      .getState()
      .announceFailure(`${entry.label} was not undone: a newer edit builds on it.`);
    queuedSteps.length = 0;
    return;
  }
  if (takeStep(next.direction, entry) !== null) queuedSteps.length = 0;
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
    new Set(
      change.items
        // What is on a joined song since may be over the part that would come off it.
        .filter(({ from, to }) => from === null || to === null || kind === "join-items")
        .map(({ id }) => idNow(id)),
    );
  const effectsOf = ({ reapply }: HistoryEntry) =>
    reapply.flatMap((op) => (op.op === "changeEffect" ? [op.effectId] : []));
  const [songs, effects] = [songsOf(entry), effectsOf(entry)];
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
  const places = placesOf(entry);
  return newer.some(
    (held) =>
      isSameField(held.change.nodes, entry.change.nodes) ||
      isSameField(held.change.transitions, entry.change.transitions) ||
      isSameField(held.change.items, entry.change.items) ||
      (isAboutOrder(held) && isAboutOrder(entry)) ||
      concerns(held, songs) ||
      concerns(entry, songsOf(held)) ||
      placesOf(held).some((place) => places.includes(place)) ||
      effectsOf(held).some((id) => effects.includes(id)),
  );
}

/** The ops that change which songs are in the set, or their order. */
const ORDER_OPS: ReadonlySet<EditOp["op"]> = new Set([
  "addSetItem",
  "removeSetItem",
  "reorderSetItem",
]);

/** One step in either direction. Returns the refusal, or null. */
function stepHistory(direction: "undo" | "redo"): string | null {
  const { past, future } = stacksAhead();
  const entry = (direction === "undo" ? past : future).at(-1);
  if (entry === undefined) {
    const reason = direction === "undo" ? REFUSE_NO_UNDO : REFUSE_NO_REDO;
    useWorkspace.getState().announceFailure(reason);
    return reason;
  }
  if (stepInFlight !== null) {
    queuedSteps.push({ direction, entryId: entry.id });
    return null;
  }
  return takeStep(direction, entry);
}

/**
 * A step that takes the second part of a song off, with all there is on that
 * part by now. An effect can be there that the step does not know of: the server
 * would not put it back with its song before a join, say, and undoing an older
 * edit has made it. It would go with the part, or keep the part there for good.
 */
function withAllOnPart(direction: "undo" | "redo", entry: HistoryEntry): HistoryEntry {
  const ops = direction === "undo" ? entry.revert : entry.reapply;
  const trim = ops.find((op) => op.op === "trimSetItem");
  const removal = ops.find((op) => op.op === "removeSetItem");
  if (!isSplitOrJoin(entry) || trim === undefined || removal === undefined) return entry;
  const known = new Set(effectOps({ reapply: ops }).map(({ effectId }) => effectId));
  const others = (effectHistory?.join(idNow(trim.itemId), idNow(removal.itemId)) ?? []).filter(
    ({ effectId }) => !known.has(effectId),
  );
  if (others.length === 0) return entry;
  const back = others.map(inverseEffect);
  const [revert, reapply] = direction === "undo" ? [others, back] : [back, others];
  return {
    ...entry,
    revert: [...entry.revert, ...revert],
    reapply: [...entry.reapply, ...reapply],
  };
}

/**
 * Shows a step and sends it. Returns the refusal, or null.
 *
 * `isNew` is for an edit that is made this way in the first place, because it
 * has more than one part, and any of them can be refused: see `runSplit`.
 */
function takeStep(
  direction: "undo" | "redo",
  recorded: HistoryEntry,
  isNew = false,
): string | null {
  const state = useWorkspace.getState();
  const live = state.source === "live";
  const entry = withAllOnPart(direction, recorded);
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
  // A refused trim, or change to a mix, is taken back where it is saved, to
  // what the server has. That need not be what this step started from. A split
  // or a join is more than its trim.
  const isSplit = isSplitOrJoin(entry);
  const isSavedApart =
    !isSplit && ops.some((op) => op.op === "trimSetItem" || op.op === "patchTransition");
  const change = changeBetween(state, isSavedApart ? state : shown, ops);
  const others = (entries: readonly HistoryEntry[]) =>
    entries.filter((held) => held.id !== entry.id);
  // An edit made since it was pressed leaves nothing to redo, as it would have
  // had the step not had to wait.
  const isOnTop = state.past.at(-1)?.id === entry.id;
  const undone = isOnTop ? [...state.future, entry] : state.future;
  const showSet = () =>
    useWorkspace.setState((current) => ({
      ...shown,
      past:
        direction === "undo"
          ? others(current.past)
          : byAge([...current.past, entry]).slice(-HISTORY_LIMIT),
      future: direction === "undo" ? undone : isNew ? [] : others(current.future),
      // An offer standing over the edit we just stepped over would, if taken,
      // apply the same recovery a second time.
      undoOffer: null,
      saveState: live ? "saving" : "unsaved",
    }));
  // Those on the second part of a song are moved by the step itself.
  const back = ops.flatMap((op) =>
    live && !isSplit && op.op === "addSetItem" ? [op.itemId] : [],
  );
  if (effectHistory === null) showSet();
  else effectHistory.show(effectOps({ reapply: ops }), showSet, back);
  if (!isNew) for (const hear of [...stepListeners]) hear(direction, entry);

  if (!live) return null;
  const plan = resolved.plan(shown).filter((op) => {
    const isMaking = op.kind === "placeNode" || op.kind === "createTransition";
    return !(isMaking && op.tempId !== null && awaited.has(op.tempId));
  });
  const step: Step = { direction, entry, plan, change, since: historySeq, isNew };
  entryInFlight = entry;
  askedInFlight = entry;
  const running = isSplit
    ? runSplit(step, state.set.items)
    : ops.some((op) => ORDER_OPS.has(op.op))
      ? inTurn(state.set.items, () => runStep(step))
      : runStep(step);
  stepInFlight = running.then(async (ok) => {
    entryInFlight = null;
    askedInFlight = null;
    // Those on the second half of a song are a part of cutting it, and sent with that.
    if (ok && !isSplit) await restoreEffects(step.plan);
    effectHistory?.endReturn();
    stepInFlight = null;
    // The queued steps were pressed on the assumption this one would land.
    // It did not, and the failure has been said; running them anyway would
    // undo past an edit the DJ believes is still undone-able.
    if (ok) nextStep();
    else queuedSteps.length = 0;
    settleSaveState();
  });
  return null;
}

/* ---------------------------------------------------------- running order -- */

/**
 * The last write to the running order that is still open, or null.
 *
 * Adding, removing and moving a song are sent one at a time, in the order
 * they were made. Two of them need it. A song that is taken out or moved
 * before its add has been answered has no row to name yet, and its turn comes
 * when it has. And where a song goes is sent as an index, which means nothing
 * except against the order the server has at that moment. Resolves when the
 * write has been answered and the screen says so, and never rejects.
 */
let lastOrderWrite: Promise<void> | null = null;

/** That write, for what may not go ahead until it is known how it went. */
export const openOrderWrite = (): Promise<void> | null => lastOrderWrite;

/** The running order as the server has it, by id, while a write is open. */
let serverOrder: readonly string[] = [];

/** Has the set read again as soon as nothing is open: what the server has of it is not known. */
export const doubtSet = (): void => void inDoubt.add("set");

/** Whether a song that is not on screen has been taken off the server, and that has been answered. */
export const hasLeftServer = (itemId: string): boolean =>
  lastOrderWrite === null && !serverOrder.includes(itemId);
/**
 * True while a split is under way. The server can then have a song that is not
 * on screen with no write open, so what is on screen is not to be taken for
 * what the server has.
 */
let isOrderKept = false;

/** Has those that only wait to take a song off let another write go first. See `takeOffQuietly`. */
const givingWay = new Set<() => void>();

/**
 * Runs a write to the running order once those before it are done. `before` is
 * the set it was made on. One that is not `isPatient` does not wait for those
 * that are.
 */
function inTurn<T>(
  before: readonly WorkspaceSetItem[],
  write: () => Promise<T>,
  isPatient = false,
): Promise<T> {
  if (!isPatient) for (const giveWay of givingWay) giveWay();
  // With nothing open, what is on screen is what the server has. Unless that is
  // in doubt, and then it is read: see `knowServerOrder`.
  if (lastOrderWrite === null && !isOrderKept) serverOrder = idsOf(before);
  const turn = lastOrderWrite === null ? write() : lastOrderWrite.then(write);
  const isDone = () => {
    if (lastOrderWrite !== done) return;
    lastOrderWrite = null;
    showServerOrder();
    settleSaveState();
  };
  const done: Promise<void> = turn.then(isDone, isDone);
  lastOrderWrite = done;
  return turn;
}

/**
 * Puts the songs on screen in the order the server ended on.
 *
 * It nearly always is that order. Where a move was refused and another had
 * been made around it, "after the same song" can come to two places, and the
 * server's is the one that will be there after a reload.
 */
function showServerOrder(): void {
  useWorkspace.setState(({ set }) => {
    const items = serverOrder.map((id) => set.items.find((item) => item.id === id));
    const isSame = items.every((item, index) => item === set.items[index]);
    if (isSame || items.length !== set.items.length || items.includes(undefined)) return {};
    return { set: { ...set, items: items as WorkspaceSetItem[] } };
  });
}

/** The index that puts a song on the server after the one it follows in `order`. */
function serverIndex(itemId: string, order: readonly string[]): number {
  const id = rowIdOf(itemId);
  return indexAfter(
    serverOrder.filter((other) => other !== id),
    order.map(rowIdOf),
    id,
  );
}

/** Makes the row of a song that is on screen under a temporary id. */
async function sendAdd(
  setId: string,
  shown: WorkspaceSetItem,
  order: readonly string[],
): Promise<void> {
  await knowServerOrder(setId);
  await addRow(setId, shown, order);
}

/** The same, for when the order that the server has is known. */
async function addRow(
  setId: string,
  shown: WorkspaceSetItem,
  order: readonly string[],
): Promise<void> {
  const item = asItIsNow(shown);
  const { inSeconds, outSeconds } = trimOf(item);

  // It may have been asked for before, and been made without that being said.
  for (const [before, asked] of [...unheardRows].reverse()) {
    if (asked.setId !== setId || asked.song.trackId !== item.trackId) continue;
    const { row } = asked;
    if (row !== null && serverOrder.includes(row.id) && isSameSong(item, asked.song)) {
      unheardRows.delete(before);
      takeRow(item, row);
      // Where it was put then need not be where it goes now.
      await moveRow(setId, row.id, order);
      return;
    }
    // It is one too many now, whether it is there or still to be made.
    asked.isUnwanted = true;
  }

  const position = serverIndex(item.id, order);
  const { id: _, ...song } = item;
  const unheard: UnheardRow = {
    setId,
    song,
    afterId: serverOrder[position - 1] ?? null,
    row: null,
    isLookedFor: true,
    isUnwanted: false,
  };
  const workspace = workspaceSeq;
  let isGivenUp = false;
  const add = async () => {
    const row = adaptSetItem(
      await addSetItem(setId, {
        trackId: item.trackId,
        position,
        ...(item.notes !== null ? { notes: item.notes } : {}),
        ...(inSeconds !== null ? { inSeconds } : {}),
        ...(outSeconds !== null ? { outSeconds } : {}),
      }),
    );
    const isShown = () => idsOf(useWorkspace.getState().set.items).includes(row.id);
    if (isGivenUp && workspace === workspaceSeq && !isShown()) {
      // Too late, but that is the row it has.
      unheard.row = row;
      unheardRows.set(item.id, unheard);
    }
    return row;
  };
  try {
    const created = await answered(add, "set");
    serverOrder = serverOrder.toSpliced(position, 0, created.id);
    rowsHeardOf.add(created.id);
    takeRow(item, created);
  } catch (error) {
    if (mayBeDone(error)) {
      isGivenUp = true;
      for (const id of serverOrder) rowsHeardOf.add(id);
      unheardRows.set(item.id, unheard);
    }
    throw error;
  }
}

/** Gives a song that is on screen under a temporary id the row that was made for it. */
function takeRow(item: WorkspaceSetItem, row: WorkspaceSetItem): void {
  trimsHeard.set(row.id, [trimOf(row)]);
  const save = trimSaves.get(item.id);
  if (save !== undefined) save.confirmed = trimOf(row);
  showRow(item.id, row);
}

/**
 * Undoes a removal that the server refused in the meantime: the row is still
 * there, its effects with it, and the song goes back to it.
 */
function keepRow(shown: WorkspaceSetItem, instead: string): void {
  const id = rowIdOf(instead);
  remade.delete(id);
  // It is wanted again, also where nobody had said whether it was taken out.
  for (const [asked, { row }] of unheardRows) if (row?.id === id) unheardRows.delete(asked);
  showRow(shown.id, { ...asItIsNow(shown), id });
}

/** A song as it is by now: on screen, or in the copy that taking it out again has made. */
function asItIsNow(item: WorkspaceSetItem): WorkspaceSetItem {
  const removal = useWorkspace
    .getState()
    .past.flatMap((entry) => entry.change.items)
    .findLast((row) => row.id === item.id && row.to === null);
  return itemById(item.id) ?? { ...item, ...removal?.from };
}

/** Gives a song that is on screen under a temporary id the row it has now. */
function showRow(tempId: string, row: WorkspaceSetItem): void {
  nameRow(tempId, row.id);
  // A trim made since is waiting for this row, and is the newer claim.
  moveKey(trimSaves, tempId, row.id);
  moveKey(settledTrimEntries, tempId, row.id);
  const isTrimmedSince = trimSaves.has(row.id);
  useWorkspace.setState((state) => ({
    set: {
      ...state.set,
      items: state.set.items.map((held) =>
        held.id === tempId ? { ...row, ...(isTrimmedSince ? trimOf(held) : {}) } : held,
      ),
    },
  }));
  finishMaking(tempId);
}

/**
 * Deletes a song's row, and its effects with it: that is the server's rule.
 *
 * So the effects have to be known here first. Undo puts them back from what
 * this page has, and a song removed while they were still being read, or when
 * they could not be, would come back without them and nobody would be told.
 *
 * `isPart` is for one that goes because the other part of its song has all of
 * it by now, and not because the DJ wants it gone. See `lookAtPart`.
 */
async function sendRemoval(setId: string, item: WorkspaceSetItem, isPart = false): Promise<void> {
  const isRead = await knowServerOrder(setId);
  const known = rowIdOf(item.id);
  // Without a row it was never added, and that has been said. If that was not
  // answered for at all, it may have one, or get one yet.
  const unheard = unheardRows.get(known);
  if (unheard !== undefined) unheard.isUnwanted = true;
  const id = isTempId(known) ? unheard?.row?.id : known;
  if (id === undefined) return;
  // It has gone already, and only nobody said so.
  if (isRead && !serverOrder.includes(id)) return;
  const reading = effectHistory?.known() ?? null;
  if (reading !== null && !(await reading)) {
    const title = titleOf(useWorkspace.getState(), item.trackId);
    throw new Error(
      `The effects on ${title} could not be read, so it was not removed: they would have been lost for good.`,
    );
  }
  // A trim that is still open is about the same row, and was made first.
  await trimSaves.get(id)?.running;
  if ((await effectHistory?.bringOff(id)) === false) {
    const title = titleOf(useWorkspace.getState(), item.trackId);
    throw new Error(
      `An effect may be on ${title} that is not shown there, so it was not removed: the effect would have been lost for good. Try again in a moment.`,
    );
  }
  if (isPart) await lookAtPart(setId, id, item);
  await removeSetItemRequest(setId, id);
  serverOrder = serverOrder.filter((other) => other !== id);
}

/** Something is other than it was here, and an edit would have taken it away. */
class ChangedElsewhereError extends Error {
  /** The set is read again for it, so that the DJ sees what is there. */
  constructor(changes: readonly string[], what: string, isOurs: boolean) {
    super(
      isOurs
        ? `The server has ${what} differently from how it was shown here, and that would have been lost.`
        : `Another window has ${changes.join(" and ")} ${what}, and that would have been lost.`,
    );
    inDoubt.add("set");
  }
}

/** Every version of a song that this window has made, or may have made, on the server. */
function versionsOf(item: WorkspaceSetItem): {
  readonly points: readonly TrimPoints[];
  readonly notes: readonly (string | null | undefined)[];
} {
  const id = rowIdOf(item.id);
  const [save, owed] = [trimSaves.get(item.id), partsOwed.get(id)];
  return {
    points: [
      trimOf(item),
      ...(trimsHeard.get(id) ?? []),
      ...(save === undefined ? [] : [save.confirmed, ...save.sent]),
      ...(owed?.ends ?? []),
    ],
    notes: [item.notes, ...(notesHeard.get(id) ?? []), ...(owed?.notes ?? [])],
  };
}

type Versions = ReturnType<typeof versionsOf>;

const bothOf = (a: Versions, b: Versions): Versions => ({
  points: [...a.points, ...b.points],
  notes: [...a.notes, ...b.notes],
});

/** What has been done to a song on the server that was not done here. */
const changesIn = (there: WorkspaceSetItem, { points, notes }: Versions): readonly string[] => [
  ...(points.some((held) => isStoredAs(trimOf(there), held)) ? [] : ["trimmed"]),
  ...(notes.includes(there.notes) ? [] : ["changed the notes on"]),
];

/**
 * Looks at a song before a join of it, or the undo of one, writes over the
 * points and the notes that the first part has. The set may have been open here
 * for hours, and another window can have changed them. With `second`, the other
 * part is looked at as well: nothing has been done yet that would have to be
 * taken back.
 */
async function lookAtSong(
  setId: string,
  first: WorkspaceSetItem,
  second: WorkspaceSetItem | undefined,
): Promise<void> {
  // One that is still being made is in no other window yet.
  if (isTempId(rowIdOf(first.id))) return;
  const title = titleOf(useWorkspace.getState(), first.trackId);
  const wasInDoubt = inDoubt.has("set");
  const parts = [
    { item: first, what: second === undefined ? title : `the first part of ${title}`, none: [] },
    // Notes that have been taken off there are not lost with it.
    ...(second === undefined
      ? []
      : [{ item: second, what: `the second part of ${title}`, none: [null, ""] }]),
  ].map((part) => ({ ...part, before: versionsOf(part.item) }));
  let rows: readonly WorkspaceSetItem[];
  try {
    rows = adaptSet(await inTime(() => getSet(setId))).set.items;
  } catch (error) {
    throw new Error(
      `What another window may have done to ${title} could not be read, so nothing was changed.${reasonOf(error)}`,
    );
  }
  for (const { item, what, none, before } of parts) {
    const there = rows.find(({ id }) => id === rowIdOf(item.id));
    // It can have been trimmed here in the meantime.
    const { points, notes } = bothOf(before, versionsOf(item));
    const versions = { points, notes: [...notes, ...none] };
    // One that is gone is refused where it is asked for.
    const changes = there === undefined ? [] : changesIn(there, versions);
    if (changes.length > 0) throw new ChangedElsewhereError(changes, what, wasInDoubt);
  }
}

/**
 * Looks at the second part of a song once more before it is taken off for a
 * join, or for the undo of a split. The set may have been open here for hours,
 * and another window can have put an effect on that part, trimmed it or given it
 * other notes. That would go with it, and nobody would have asked for that.
 *
 * What another window does between this and the removal is still lost. Only the
 * server could rule that out.
 *
 * A server that does not say what is there is no reason to undo what it has
 * agreed to by now. The part is left until the set can be read, and that decides.
 */
async function lookAtPart(setId: string, id: string, item: WorkspaceSetItem): Promise<void> {
  const part = `the second part of ${titleOf(useWorkspace.getState(), item.trackId)}`;
  const wasInDoubt = inDoubt.has("set");
  // Both are waited for, also when one fails: nothing is open after this.
  const answers = await Promise.allSettled([
    inTime(() => getSet(setId)),
    effectHistory?.readAgain() ?? null,
  ]);
  const [reading, readingEffects] = answers;
  if (reading.status === "rejected" || readingEffects.status === "rejected") {
    const reasons = answers.flatMap((answer): unknown[] =>
      answer.status === "rejected" ? [answer.reason] : [],
    );
    const notKnown = reasons.find(mayBeDone);
    if (notKnown !== undefined) {
      inDoubt.add("set");
      throw notKnown;
    }
    throw new Error(
      `What is on ${part} by now could not be read, so it was not taken away: something from another window could have been lost.${reasonOf(reasons[0])}`,
    );
  }
  const there = adaptSet(reading.value).set.items.find((row) => row.id === id);
  // Gone already, which is what the server will say.
  if (there === undefined) return;

  const { points, notes } = bothOf(versionsOf(item), versionsOf(asItIsNow(item)));
  // Notes that have been taken off there are not lost with it.
  const versions = { points, notes: [...notes, null, ""] };
  const changes = [
    ...(readingEffects.value?.isOn(id) ? ["put an effect on"] : []),
    ...changesIn(there, versions),
  ];
  const isOurs = wasInDoubt || Boolean(readingEffects.value?.isSavedHere(id));
  if (changes.length > 0) throw new ChangedElsewhereError(changes, part, isOurs);
}

/**
 * Makes sure of the order that the server has, before anything is sent that goes
 * by it: nobody may have said what became of the edit before. Where it cannot be
 * read, the edit is not made. Sent on a guess, it would put a song in the wrong
 * place, and that is what would be shown when the set is read again.
 *
 * Resolves to whether it had to be read.
 */
async function knowServerOrder(setId: string): Promise<boolean> {
  if (!inDoubt.has("set")) return false;
  const { items } = adaptSet(await inTime(() => getSet(setId))).set;
  serverOrder = idsOf(items);
  recogniseRows(setId, items);
  return true;
}

/** Moves a song's row. */
async function sendMove(setId: string, itemId: string, order: readonly string[]): Promise<void> {
  await knowServerOrder(setId);
  const id = rowIdOf(itemId);
  if (!isTempId(id)) await moveRow(setId, id, order);
}

/** The same, for when the order that the server has is known. */
async function moveRow(setId: string, id: string, order: readonly string[]): Promise<void> {
  const toIndex = serverIndex(id, order);
  // It is there: what this undoes was refused in the meantime.
  if (serverOrder[toIndex] === id) return;
  // One row: the server leaves the rest of the set alone (plan §7.4).
  await reorderSetItemRequest(setId, id, toIndex);
  serverOrder = serverOrder.filter((other) => other !== id).toSpliced(toIndex, 0, id);
}

/** Sends an edit to the running order that is on screen, and takes it back if it is refused. */
function sendOrderEdit(
  { setId, set }: WorkspaceState,
  edit: Edit,
  send: () => Promise<unknown>,
  failure: string,
): void {
  const write = async () => {
    try {
      await send();
    } catch (error) {
      // The workspace it was made in has been closed.
      if (useWorkspace.getState().setId !== setId) return;
      // An order on screen that the database does not have is worse than a
      // visible failure.
      takeBackEdit(edit);
      useWorkspace.getState().announceFailure(failureText(error, failure));
    }
  };
  trackSetWrite(inTurn(set.items, write));
}

/* ----------------------------------------------------------- set switching -- */

/**
 * Set writes still open.
 *
 * Each add, remove and reorder, and each write of an effect clip, captures the
 * set id it was made against, so the request itself always reaches the right
 * set. Its *response* does not know that: a rollback changes whatever
 * `state.set` is when it returns. A switch therefore waits for these, and for
 * any undo or redo in flight, before it swaps the set — otherwise a refused
 * trim of the old set would be taken back in the new one.
 *
 * Module scope for the same reason the layout queue is: transport state that
 * nothing renders.
 */
const setWritesInFlight = new Set<Promise<void>>();

export function trackSetWrite(write: Promise<void>): void {
  setWritesInFlight.add(write);
  void write.finally(() => {
    // Not in it any more when the workspace has been closed.
    if (setWritesInFlight.delete(write)) settleSaveState();
  });
}

/** Resolves once no set write, undo or redo is open or queued. */
export async function setWritesSettled(): Promise<void> {
  while (setWritesInFlight.size > 0 || stepInFlight !== null) {
    await Promise.race([Promise.allSettled([...setWritesInFlight]), closed.promise]);
    await historySettled();
  }
}

/** How long leaving a set waits for what is left over in it. */
const LEFT_OVER_LIMIT_MS = 5_000;

/**
 * Waits for a song that may be in the open set without being on screen to be
 * looked for and taken off. Nothing looks for it once another set is open. But
 * not for long: the server may be away. It is then done when the set is opened
 * again, see `openSet`.
 */
async function unwantedRowsSettled(): Promise<void> {
  const { setId } = useWorkspace.getState();
  if (!inDoubt.has("set") || !(hasUnwantedRow(setId) || isAnyToPutRight(setId))) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const isLate = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, LEFT_OVER_LIMIT_MS);
  });
  await Promise.race([everythingSaved(), closed.promise, isLate]);
  clearTimeout(timer);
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
    await unwantedRowsSettled();
    const { startedAt, data: adapted } = await timedRead(load);
    if (ticket !== switchTicket) return false;
    await setWritesSettled();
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

const SET_OPS: ReadonlySet<EditOp["op"]> = new Set([
  "addSetItem",
  "removeSetItem",
  "reorderSetItem",
  "trimSetItem",
  "changeEffect",
]);

function touchesSet({ change, revert, reapply }: HistoryEntry): boolean {
  return change.items.length > 0 || [...revert, ...reapply].some((op) => SET_OPS.has(op.op));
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
 * Stops waiting to read the set again that was open until now. It is not on
 * screen, and is read when it is next opened.
 */
function forgetDoubtOfSet(): void {
  if (inDoubt.delete("set")) settleSaveState();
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
  // Only a step back to it could have asked for these again. And a whole song
  // that turns up by the next time can be another window's.
  for (const [id, { isUnwanted, row, song }] of unheardRows) {
    if (!isUnwanted || (row === null && !isPartOfSong(song))) unheardRows.delete(id);
  }
  // What was left over in it when it was open before is not shown. It is taken
  // off when the set has been read again, by which time its effects are known.
  const { items } = withPartsRight(adapted.set.id, adapted.set.items, () => false);

  useWorkspace.setState({
    setId: adapted.set.id,
    set: { ...adapted.set, items },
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
  forgetDoubtOfSet();
  // What was heard of too late may have been done after this was read.
  if (doubtedSets.delete(adapted.set.id) || isAnyToPutRight(adapted.set.id)) {
    inDoubt.add("set");
    settleSaveState();
  }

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
    past: historyForSet(current.past).kept,
    future: historyForSet(current.future).kept,
    undoOffer: null,
    boothOpen: false,
  });
  rememberActiveSet(null);
  forgetDoubtOfSet();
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
  /**
   * The points asked for last. Kept here as well as on the item, which may be
   * taken out of the set before they have been sent, and may yet come back.
   */
  wanted: TrimPoints;
  /**
   * Whether points were sent, never answered for, and have moved again since.
   * The server may have them, so the ones asked for now are sent whatever they
   * are.
   */
  isUnheard: boolean;
  /** Bumped by every edit, so an earlier one knows a later one took over. */
  turn: number;
  /** The undo entries for points the server has not agreed to yet. */
  readonly entries: Set<number>;
  /** All the points that have been sent, any of which the server can have by now. */
  readonly sent: TrimPoints[];
  /** How many had been sent when it last agreed to some. */
  taken: number;
  /** Resolves to why the server refused, or null. */
  running: Promise<unknown>;
  /**
   * What the points asked for last are not to be sent before, or null. They can
   * be other ones when it resolves: see `lookAtSong`.
   */
  gate: Promise<void> | null;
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
 * The points the server can have for a song by now, by set item: those it agreed
 * to last, and any that were sent since and not heard of again. A split and a
 * join go by it: see `owePart`.
 */
const trimsHeard = new Map<string, TrimPoints[]>();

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
 * Puts a song back to the points the server has for it, where it still has the
 * ones that were refused: on screen, and in the copy that taking it out of the
 * set since has made. Undoing that must not bring them back. A newer trim that
 * is waiting for the song to be put back takes them for what the server has.
 */
function takeBackTrim(itemId: string, refused: TrimPoints, points: TrimPoints): void {
  const shown = itemById(idNow(itemId));
  if (shown !== undefined && sameTrim(shown, refused)) applyTrim(shown.id, points);
  const newer = trimSaves.get(idNow(itemId));
  if (newer !== undefined && sameTrim(newer.confirmed, refused)) newer.confirmed = points;

  const isCopy = ({ id, from, to }: RowChange<WorkspaceSetItem>) =>
    from !== null && to === null && idNow(id) === idNow(itemId) && sameTrim(from, refused);
  correctHistory((entry) => {
    if (!entry.change.items.some(isCopy)) return entry;
    const items = entry.change.items.map((row) =>
      isCopy(row) ? { ...row, from: { ...row.from, ...points } } : row,
    );
    return { ...entry, change: { ...entry.change, items } };
  });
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
  gate: Promise<void> | null = null,
): Promise<{
  readonly isLatest: boolean;
  readonly refusal: unknown;
  readonly confirmed: TrimPoints;
  /** Whether it agreed to these points, or to newer ones, whatever it said after that. */
  readonly isTaken: boolean;
  /** All that was sent, any of which the server can have if it did not say so. */
  readonly sent: readonly TrimPoints[];
}> {
  let save = trimSaves.get(itemId);
  if (save === undefined) {
    save = {
      confirmed: from,
      wanted: from,
      // The server has yet to be told of these themselves.
      isUnheard: partsOwed.get(itemId)?.isTrimOwed ?? false,
      turn: 0,
      entries: new Set(),
      sent: [],
      taken: 0,
      running: Promise.resolve(null),
      gate: null,
    };
    trimSaves.set(itemId, save);
    useWorkspace.setState({ saveState: "saving" });
    save.running = sendTrims(setId, itemId, save);
  }
  if (entryId !== null && settledTrimEntries.get(itemId) !== entryId) save.entries.add(entryId);
  if (gate !== null) save.gate = gate;
  save.wanted = pointsNow(itemId) ?? from;
  save.turn += 1;
  const { turn, sent } = save;
  const before = sent.length;
  const refusal = await save.running;
  const { confirmed, taken } = save;
  const isLatest = save.turn === turn;
  return { isLatest, refusal, confirmed, isTaken: refusal === null || taken > before, sent };
}

/** A song as it is on screen, or in the copy that taking it out of the set has made. */
export function songNow(itemId: string): Partial<WorkspaceSetItem> | null {
  const here = itemById(itemId);
  if (here !== undefined) return here;
  const removal = useWorkspace
    .getState()
    .past.flatMap((entry) => entry.change.items)
    .findLast((row) => row.to === null && idNow(row.id) === idNow(itemId));
  return removal?.from ?? null;
}

/** Its points, in the same place. */
function pointsNow(itemId: string): TrimPoints | null {
  const song = songNow(itemId);
  return song === null ? null : trimOf(song);
}

async function sendTrims(setId: string, shownId: string, save: TrimSave): Promise<unknown> {
  // So that the edit that started this is in `save` before the first look.
  await Promise.resolve();
  let itemId = shownId;
  try {
    if (isTempId(shownId)) {
      const made = await itemOnServer(shownId);
      // Never added, which has been said, and the trim has gone with the song.
      if (made === null) return null;
      itemId = made;
    }
    for (;;) {
      if (save.gate !== null) {
        await save.gate;
        save.gate = null;
        save.wanted = pointsNow(itemId) ?? save.wanted;
      }
      const { wanted } = save;
      if (sameTrim(wanted, save.confirmed) && !save.isUnheard) return null;
      const sent = [...save.entries];
      const { isUnheard } = save;
      save.isUnheard = false;
      save.sent.push(wanted);
      const owedBefore = partsOwed.get(itemId);
      owedBefore?.ends.push(wanted);
      try {
        const answer = trimOf(adaptSetItem(await trimSetItemRequest(setId, itemId, wanted)));
        save.confirmed = answer;
        save.taken = save.sent.length;
        trimsHeard.set(itemId, [answer]);
        for (const entry of sent) {
          save.entries.delete(entry);
          settledTrimEntries.set(itemId, entry);
        }
        // These are newer than what it was owed, and what it goes back to from here.
        if (partsOwed.get(itemId) === owedBefore) settlePart(itemId, "isTrimOwed");
        // The answer is what was stored, times rounded. Unless the points have
        // moved again since, in which case those are the newer claim.
        if (!sameTrim(save.wanted, wanted)) continue;
        settlePart(itemId, "isTrimOwed");
        save.wanted = answer;
        applyTrim(itemId, answer);
      } catch (error) {
        if (mayBeDone(error)) {
          trimsHeard.set(itemId, [...(trimsHeard.get(itemId) ?? []), wanted]);
        }
        // Its song has been taken out of the set, and the row went with it.
        const isGone = error instanceof ApiError && error.status === 404;
        if (isGone && itemById(itemId) === undefined) return null;
        // Moved again since: that gets a try of its own.
        if (!sameTrim(save.wanted, wanted)) {
          save.isUnheard = isUnheard || mayBeDone(error);
          continue;
        }
        // Or to what it is still owed, which the server has yet to hear of.
        const owed = partsOwed.get(itemId);
        takeBackTrim(itemId, wanted, owed?.isTrimOwed ? trimOf(owed.song) : save.confirmed);
        // Every step the server never took, not only the last: an entry for a
        // trim that was refused would offer to undo something that never was.
        for (const entry of save.entries) forgetHistoryEntry(entry);
        return error ?? new Error("The server refused the change.");
      }
    }
  } finally {
    // In the same breath as the last look, so an edit made after it starts a
    // save of its own and is never left with nobody to send it.
    if (trimSaves.get(itemId) === save) trimSaves.delete(itemId);
    settleSaveState();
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
function applySetName(setId: string, name: string): void {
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

    const edit = pushHistory({
      kind: "reorder-set",
      label: `Move ${titleOf(before, moved.trackId)} in the set`,
      before,
      revert: [{ op: "reorderSetItem", itemId: moved.id }],
      reapply: [{ op: "reorderSetItem", itemId: moved.id }],
    });

    const setId = before.setId;
    if (before.source !== "live" || setId === null) return;
    sendOrderEdit(
      before,
      edit,
      () => sendMove(setId, moved.id, idsOf(next)),
      `Could not move ${titleOf(before, moved.trackId)} in the set.`,
    );
  },

  addTrackToSet: (trackId, position) => {
    const before = get();
    const at = Math.max(0, Math.min(before.set.items.length, position ?? before.set.items.length));

    const live = before.source === "live";
    const setId = before.setId;
    if (live && setId === null) {
      get().announce("This workspace has no set yet. Create one from the set menu in the top bar.");
      return;
    }

    // Optimistic, under a temporary id — a drop that waits for a round trip
    // before drawing anything reads as a failed drop.
    const id = live ? tempItemId(trackId) : localId("item-", trackId);
    const item: WorkspaceSetItem = { id, trackId, notes: null };
    const next = before.set.items.toSpliced(at, 0, item);
    if (live) startMaking(id);
    set((state) => ({
      set: { ...state.set, items: next },
      saveState: live ? "saving" : "unsaved",
    }));
    const edit = pushHistory({
      kind: "add-to-set",
      label: `Add ${titleOf(before, trackId)} to the set`,
      before,
      revert: [{ op: "removeSetItem", itemId: id }],
      reapply: [{ op: "addSetItem", itemId: id }],
    });

    if (!live || setId === null) return;
    sendOrderEdit(
      before,
      edit,
      () => sendAdd(setId, item, idsOf(next)),
      `Could not add ${titleOf(before, trackId)} to the set.`,
    );
  },

  // An id may have been taken from the screen before the server answered for
  // the song: a trim handle is held for longer than that.
  removeSetItem: (givenId) => {
    const itemId = idNow(givenId);
    const before = get();
    const removed = before.set.items.find((item) => item.id === itemId);
    if (removed === undefined) return;

    set((state) => {
      const items = state.set.items.filter((item) => item.id !== itemId);
      return {
        set: { ...state.set, items },
        selectedTrackId: trackSelectedIn(state, items),
        saveState: state.source === "live" ? "saving" : "unsaved",
      };
    });

    const edit = pushHistory({
      kind: "remove-from-set",
      label: `Remove ${titleOf(before, removed.trackId)} from the set`,
      before,
      revert: [{ op: "addSetItem", itemId }],
      reapply: [{ op: "removeSetItem", itemId }],
    });

    const setId = before.setId;
    if (before.source !== "live" || setId === null) return;
    sendOrderEdit(
      before,
      edit,
      () => sendRemoval(setId, removed),
      `Could not remove ${titleOf(before, removed.trackId)} from the set.`,
    );
  },

  trimSetItem: (givenId, points) => {
    const itemId = idNow(givenId);
    const before = get();
    const item = before.set.items.find((held) => held.id === itemId);
    if (item === undefined || sameTrim(item, points)) return false;

    const title = titleOf(before, item.trackId);
    const live = before.source === "live";
    const from = trimOf(item);
    applyTrim(itemId, points);
    if (!live) set({ saveState: "unsaved" });
    const { entryId } = pushHistory({
      kind: "trim-item",
      label: `Trim ${title}`,
      before,
      revert: [{ op: "trimSetItem", itemId }],
      reapply: [{ op: "trimSetItem", itemId }],
    });

    const setId = before.setId;
    if (!live || setId === null) return true;
    trackSetWrite(
      saveTrim(setId, itemId, from, entryId).then(({ isLatest, refusal }) => {
        if (isLatest && refusal !== null) sayNotTrimmed(item, refusal);
      }),
    );
    return true;
  },

  splitSetItem: (givenId, atSeconds) => {
    const itemId = idNow(givenId);
    const before = get();
    const index = before.set.items.findIndex((held) => held.id === itemId);
    const item = before.set.items[index];
    if (item === undefined) return null;
    const { inSeconds, outSeconds } = trimOf(item);
    if (atSeconds <= (inSeconds ?? 0) || atSeconds >= (outSeconds ?? Infinity)) return null;

    if (before.source === "live") {
      if (before.setId === null) return null;
      // It is sent as a step is, and there is one of those at a time.
      if (stepInFlight !== null) {
        get().announceFailure("The last step is still being saved — try again in a moment.");
        return null;
      }
      // Those that are not known yet would be left on the wrong half.
      if ((effectHistory?.known() ?? null) !== null) {
        get().announceFailure(
          "This set's effects are still loading — try again in a moment.",
        );
        return null;
      }
    }

    const secondId = localId("split-", item.trackId);
    const second: WorkspaceSetItem = {
      id: secondId,
      trackId: item.trackId,
      notes: null,
      inSeconds: atSeconds,
      outSeconds,
    };
    const order = idsOf(before.set.items);
    const effects = effectHistory?.split(itemId, secondId, atSeconds) ?? [];
    historySeq += 1;
    const refusal = takeStep(
      "redo",
      {
        id: historySeq,
        at: nowMs(),
        kind: "split-item",
        label: `Split ${titleOf(before, item.trackId)}`,
        change: {
          nodes: [],
          transitions: [],
          items: [
            { id: itemId, from: { outSeconds }, to: { outSeconds: atSeconds }, order: null },
            {
              id: secondId,
              from: null,
              to: second,
              order: { from: order, to: order.toSpliced(index + 1, 0, secondId) },
            },
          ],
        },
        revert: [
          { op: "trimSetItem", itemId },
          { op: "removeSetItem", itemId: secondId },
          ...effects.map(inverseEffect),
        ],
        reapply: [
          { op: "addSetItem", itemId: secondId },
          { op: "trimSetItem", itemId },
          ...effects,
        ],
      },
      true,
    );
    // The row has an id of its own by now, as one that a step puts back does.
    return refusal === null ? idNow(secondId) : null;
  },

  joinSetItems: (givenFirstId, givenSecondId) => {
    const before = get();
    const { items } = before.set;
    const index = items.findIndex((held) => held.id === idNow(givenFirstId));
    const [first, second] = [items[index], items[index + 1]];
    if (first === undefined || second === undefined || !goesOnIn(first, second)) return false;
    if (second.id !== idNow(givenSecondId)) return false;

    if (before.source === "live") {
      if (before.setId === null) return false;
      // One without a row yet may turn out never to get one, and the other part
      // would be left with music that is not its own.
      const isBeingMade = isTempId(first.id) || isTempId(second.id);
      if (stepInFlight !== null || isBeingMade || mayHoldEffects(second.id)) {
        get().announceFailure("The last step is still being saved — try again in a moment.");
        return false;
      }
      // Those that are not known yet would go with the second part.
      if ((effectHistory?.known() ?? null) !== null) {
        get().announceFailure("This set's effects are still loading — try again in a moment.");
        return false;
      }
    }

    const whole = joinedItem(first, second);
    const of = ({ outSeconds, notes }: WorkspaceSetItem): Partial<WorkspaceSetItem> => ({
      outSeconds: outSeconds ?? null,
      ...(whole.notes === first.notes ? {} : { notes }),
    });
    const order = idsOf(items);
    const effects = effectHistory?.join(first.id, second.id) ?? [];
    historySeq += 1;
    const refusal = takeStep(
      "redo",
      {
        id: historySeq,
        at: nowMs(),
        kind: "join-items",
        label: `Join ${titleOf(before, first.trackId)}`,
        change: {
          nodes: [],
          transitions: [],
          items: [
            { id: first.id, from: of(first), to: of(whole), order: null },
            {
              id: second.id,
              from: second,
              to: null,
              order: { from: order, to: order.toSpliced(index + 1, 1) },
            },
          ],
        },
        revert: [
          { op: "addSetItem", itemId: second.id },
          { op: "trimSetItem", itemId: first.id },
          ...effects.map(inverseEffect),
        ],
        reapply: [
          { op: "trimSetItem", itemId: first.id },
          { op: "removeSetItem", itemId: second.id },
          ...effects,
        ],
      },
      true,
    );
    return refusal === null;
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
      change: changeBetween(before, get(), open.reapply),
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
    if (trimmed === state.set.name && !inDoubt.has("set")) return true;

    set({ saveState: "saving" });
    const rename = async (): Promise<boolean> => {
      try {
        const updated = await answered(() => renameSetRequest(setId, trimmed), "set");
        applySetName(setId, updated.name);
        get().announce(`Renamed the set to ${updated.name}.`);
        return true;
      } catch (error) {
        get().announceFailure(failureText(error, "Could not rename the set."));
        return false;
      }
    };
    const isRenamed = rename();
    trackSetWrite(isRenamed.then(() => {}));
    return isRenamed;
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
      const isOpen = get().setId === setId;
      await answered(() => deleteSetRequest(setId), isOpen ? "set" : null);
    } catch (error) {
      // Already gone, deleted in another window, is the outcome asked for. So
      // it is when nobody has said that it was this request that did it.
      const isGone = isNotFound(error) || (mayBeDone(error) && (await isSetGone(setId)));
      if (!isGone) {
        get().announceFailure(failureText(error, `Could not delete ${name}.`));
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
  const isSameSet = state.setId === previous.setId && state.source === previous.source;
  if (isSameSet && state.set.items !== previous.set.items) effectHistory?.follow();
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
