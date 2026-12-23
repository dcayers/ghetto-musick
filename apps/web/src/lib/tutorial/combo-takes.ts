import type { ChainResult, ComboColumn, ComboSummary, RoutineResult } from "./combo-engine.js";
import type { FaderCal } from "./scratch-engine.js";
import { readTakeFile, writeTakeFile } from "./takes.js";
import type { LoadedTakesOf, StorageLike, TakeFileOf, TracePoint } from "./takes.js";
import type { LaneKey } from "./transition-engine.js";

/**
 * Saved takes of the "put it together" lessons, and what the player chose to
 * hear and see while playing them. Kept as the other lessons' are, under a
 * key of their own, filed by deck profile and then by lesson.
 */

export const COMBO_TAKES_KEY = "flowgraph.tutorial.combo-takes.v1";
export const COMBO_OPTIONS_KEY = "flowgraph.tutorial.combo-options.v1";

/** Kept per lesson, and for all of them together: lessons made from a recipe have no end of names, and a routine's take is long. */
export const MAX_COMBO_TAKES = 20;
export const MAX_ALL_COMBO_TAKES = 120;

interface TakeHead {
  readonly id: number;
  /** When it was played, as an ISO date. */
  readonly at: string;
  readonly lesson: string;
  /** The deck that was scratched, or the one whose track went out first. */
  readonly deck: string;
  readonly bpm: number;
}
export interface RoutineTake extends TakeHead {
  readonly kind: "routine";
  readonly result: RoutineResult;
  readonly cal: FaderCal;
  readonly trace: readonly TracePoint[];
  readonly faderTrace: readonly TracePoint[];
}
export interface ChainTake extends TakeHead {
  readonly kind: "chain";
  readonly result: ChainResult;
  readonly lanes: Readonly<Partial<Record<LaneKey, readonly TracePoint[]>>>;
}
export type ComboTake = RoutineTake | ChainTake;
export type ComboTakeFile = TakeFileOf<ComboTake>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isComboTake(value: unknown): value is ComboTake {
  if (!isRecord(value)) return false;
  const { id, bpm, lesson, deck, kind, result } = value;
  if (typeof id !== "number" || typeof bpm !== "number" || typeof lesson !== "string" || typeof deck !== "string" || !isRecord(result)) return false;
  if (kind === "routine") return Array.isArray(result.parts) && Array.isArray(result.changes) && Array.isArray(value.trace) && Array.isArray(value.faderTrace) && isRecord(value.cal);
  return kind === "chain" && Array.isArray(result.legs) && Array.isArray(result.gaps) && isRecord(value.lanes) && Object.values(value.lanes).every(Array.isArray);
}

export const loadComboTakes = (storage: StorageLike | null): LoadedTakesOf<ComboTake> => readTakeFile(storage, COMBO_TAKES_KEY, isComboTake);

/** Write every take back. Returns a note for the player when the browser refuses. */
export const saveComboTakes = (storage: StorageLike | null, file: ComboTakeFile): string => writeTakeFile(storage, COMBO_TAKES_KEY, file);

/** The file with one lesson's takes replaced, dropping the oldest where there are too many. */
export function withComboTakes(file: ComboTakeFile, profileId: string, lesson: string, takes: readonly ComboTake[]): ComboTakeFile {
  const lessons = { ...file[profileId], [lesson]: takes.slice(-MAX_COMBO_TAKES) };
  const kept = new Set(
    Object.values(lessons)
      .flat()
      .sort((a, b) => a.id - b.id)
      .slice(-MAX_ALL_COMBO_TAKES),
  );
  return { ...file, [profileId]: Object.fromEntries(Object.entries(lessons).map(([id, own]) => [id, own.filter((t) => kept.has(t))])) };
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000;

/** One point per twenty-fifth of a beat is enough to redraw a routine; the scoring used them all. */
export function thinRecord(samples: readonly { beat: number; deg: number }[]): TracePoint[] {
  const out: TracePoint[] = [];
  let bucket: number | null = null;
  for (const s of samples) {
    const b = Math.floor(s.beat * 25);
    if (b === bucket) continue;
    bucket = b;
    out.push([round3(s.beat), Math.round(s.deg * 10) / 10]);
  }
  return out;
}
export const placesOf = (samples: readonly { beat: number; value: number }[]): TracePoint[] => samples.map((s): TracePoint => [round3(s.beat), round3(s.value)]);

/** The smallest change worth a word, by unit. */
const LEAST: Readonly<Record<string, number | undefined>> = { ms: 8, beats: 0.25, "%": 3 };

/** How much nearer its target a number is than in the take before, or "" when there is nothing to say. */
export function comboChange(cell: ComboColumn, before: ComboSummary | null): string {
  const was = before?.columns.find((c) => c.key === cell.key);
  const least = LEAST[cell.unit];
  if (!was || least === undefined) return "";
  const gained = was.distance - cell.distance;
  if (!Number.isFinite(gained) || Math.abs(gained) < least) return "";
  const size = Math.abs(gained);
  if (cell.unit === "%") return `${Math.round(size)}% ${gained > 0 ? "more" : "less"} of it there`;
  const beats = Math.round(size * 4) / 4;
  return `${cell.unit === "beats" ? `${beats} beat${beats === 1 ? "" : "s"}` : `${Math.round(size)} ms`} ${gained > 0 ? "closer" : "further"}`;
}

/* ------------------------------------------------- what is heard and shown -- */

export interface ComboOptions {
  /** Routines: a click on every beat. */
  readonly clicks: boolean;
  /** Routines: the example's scratches, while watching it. */
  readonly exampleSound: boolean;
  /** Routines: a scratch sound made from the player's own hands, during a take. */
  readonly handsSound: boolean;
  /** Transitions: the two practice tracks, played through the player's own mixer moves. */
  readonly tracks: boolean;
  readonly countInClicks: boolean;
  readonly clickThrough: boolean;
  /** Transitions: the example's moves shown on the picture during a take. */
  readonly guide: boolean;
}

export const DEFAULT_COMBO_OPTIONS: ComboOptions = {
  clicks: true,
  exampleSound: true,
  handsSound: false,
  tracks: true,
  countInClicks: true,
  clickThrough: false,
  guide: true,
};

export function loadComboOptions(storage: StorageLike | null): ComboOptions {
  try {
    const stored: unknown = JSON.parse(storage?.getItem(COMBO_OPTIONS_KEY) ?? "{}");
    if (!isRecord(stored)) return DEFAULT_COMBO_OPTIONS;
    const kept = Object.entries(DEFAULT_COMBO_OPTIONS).map(([key, normal]) => [key, typeof stored[key] === "boolean" ? stored[key] : normal]);
    return Object.fromEntries(kept) as ComboOptions;
  } catch {
    return DEFAULT_COMBO_OPTIONS;
  }
}

export function saveComboOptions(storage: StorageLike | null, options: ComboOptions): void {
  try {
    storage?.setItem(COMBO_OPTIONS_KEY, JSON.stringify(options));
  } catch {
    // Kept for this visit only.
  }
}
