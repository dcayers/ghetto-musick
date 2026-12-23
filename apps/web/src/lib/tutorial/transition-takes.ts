import { readTakeFile, writeTakeFile } from "./takes.js";
import type { LoadedTakesOf, StorageLike, TakeFileOf, TracePoint } from "./takes.js";
import type { LaneKey, PlatterKey, PressSample, TransitionResult, TransitionStat, TransitionSummary } from "./transition-engine.js";

/**
 * Saved takes of the transition lessons, and what the player chose to hear
 * and see while playing them.
 *
 * Kept as the scratch takes are (`takes.ts`): in this browser, filed by deck
 * profile and then by lesson, behind guarded storage calls. They have a key
 * of their own because a transition take is a different record (lanes of
 * fader and knob places, not a platter trace), and the two kinds must never be
 * read as each other.
 */

export const TRANSITION_TAKES_KEY = "flowgraph.tutorial.transition-takes.v1";
export const TRANSITION_OPTIONS_KEY = "flowgraph.tutorial.transition-options.v1";

export interface TransitionTake {
  readonly id: number;
  /** When it was played, as an ISO date. */
  readonly at: string;
  readonly lesson: string;
  /** Which of the profile's decks had the track going out, and which the one coming in. */
  readonly decks: { readonly out: string; readonly in: string };
  readonly bpm: number;
  readonly result: TransitionResult;
  /** What each control did: [beat, place 0 to 1], each place held until the next. */
  readonly lanes: Readonly<Partial<Record<LaneKey, readonly TracePoint[]>>>;
  /** The buttons and paddles pressed, for a lesson with presses. */
  readonly presses?: readonly PressSample[];
  /** What each record did: [beat, degrees], for a lesson that pulls one back. */
  readonly platters?: Readonly<Partial<Record<PlatterKey, readonly TracePoint[]>>>;
}

export type TransitionTakeFile = TakeFileOf<TransitionTake>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTransitionTake(value: unknown): value is TransitionTake {
  if (!isRecord(value)) return false;
  const { id, bpm, lesson, decks, result, lanes, presses, platters } = value;
  return (
    typeof id === "number" &&
    typeof bpm === "number" &&
    typeof lesson === "string" &&
    isRecord(decks) &&
    typeof decks.out === "string" &&
    typeof decks.in === "string" &&
    isRecord(lanes) &&
    Object.values(lanes).every(Array.isArray) &&
    (presses === undefined || Array.isArray(presses)) &&
    (platters === undefined || (isRecord(platters) && Object.values(platters).every(Array.isArray))) &&
    isRecord(result) &&
    Array.isArray(result.moves) &&
    Array.isArray(result.pairs)
  );
}

export const loadTransitionTakes = (storage: StorageLike | null): LoadedTakesOf<TransitionTake> =>
  readTakeFile(storage, TRANSITION_TAKES_KEY, isTransitionTake);

/** Write every transition take back. Returns a note for the player when the browser refuses. */
export const saveTransitionTakes = (storage: StorageLike | null, file: TransitionTakeFile): string =>
  writeTakeFile(storage, TRANSITION_TAKES_KEY, file);

/**
 * How much nearer the example a number is than in the take before, in its
 * own unit: "1 beat closer". Empty when there is nothing to compare, or the
 * change is too small to mean anything.
 */
export function transitionChange(stat: TransitionStat, before: TransitionSummary | null): string {
  const was = before?.stats.find((x) => x.key === stat.key);
  if (!was || stat.missing || was.missing) return "";
  const gained = was.distance - stat.distance;
  if (stat.unit === "share") return Math.abs(gained) < 0.1 ? "" : `${gained > 0 ? "closer" : "further"} to the example's length`;
  if (stat.unit === "state" || stat.unit === "presses" || Math.abs(gained) < 0.25) return "";
  const r = Math.round(Math.abs(gained) * 4) / 4;
  return `${r} ${stat.unit === "turns" ? "turn" : "beat"}${r === 1 ? "" : "s"} ${gained > 0 ? "closer" : "further"}`;
}

/* ------------------------------------------------- what is heard and shown -- */

export interface TransitionOptions {
  /** The two practice tracks, played in the page through the player's own mixer moves. Off for blending in DJ software. */
  readonly tracks: boolean;
  /** Clicks in the count-in. */
  readonly countInClicks: boolean;
  /** Clicks kept going through the transition. */
  readonly clickThrough: boolean;
  /** The example's moves shown on the picture during a take. */
  readonly guide: boolean;
}

export const DEFAULT_TRANSITION_OPTIONS: TransitionOptions = { tracks: true, countInClicks: true, clickThrough: false, guide: true };

export function loadTransitionOptions(storage: StorageLike | null): TransitionOptions {
  if (!storage) return DEFAULT_TRANSITION_OPTIONS;
  try {
    const stored: unknown = JSON.parse(storage.getItem(TRANSITION_OPTIONS_KEY) ?? "{}");
    if (!isRecord(stored)) return DEFAULT_TRANSITION_OPTIONS;
    const flag = (key: keyof TransitionOptions): boolean => {
      const value = stored[key];
      return typeof value === "boolean" ? value : DEFAULT_TRANSITION_OPTIONS[key];
    };
    return { tracks: flag("tracks"), countInClicks: flag("countInClicks"), clickThrough: flag("clickThrough"), guide: flag("guide") };
  } catch {
    return DEFAULT_TRANSITION_OPTIONS;
  }
}

export function saveTransitionOptions(storage: StorageLike | null, options: TransitionOptions): void {
  try {
    storage?.setItem(TRANSITION_OPTIONS_KEY, JSON.stringify(options));
  } catch {
    // Kept for this visit only.
  }
}
