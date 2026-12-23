import type { CueLesson, CueStat, CueSummary, Heard, PressEvent, PressResult, TempoResult } from "./cue-engine.js";
import { summarise } from "./cue-engine.js";
import { readTakeFile, writeTakeFile } from "./takes.js";
import type { LoadedTakesOf, StorageLike, TakeFileOf } from "./takes.js";

/**
 * Saved takes of the cueing and timing lessons, and what the player chose to
 * hear and see while playing them.
 *
 * Kept as the other lessons' takes are (`takes.ts`): in this browser, filed by
 * deck profile and then by lesson, behind guarded storage calls, under a key
 * of their own.
 */

export const CUE_TAKES_KEY = "flowgraph.tutorial.cue-takes.v1";
export const CUE_OPTIONS_KEY = "flowgraph.tutorial.cue-options.v1";

interface CueTakeBase {
  readonly id: number;
  /** When it was played, as an ISO date. */
  readonly at: string;
  readonly lesson: string;
  /** Which of the profile's decks it was played on. */
  readonly deck: string;
  readonly bpm: number;
}

/** A take of button presses. */
export interface PressTake extends CueTakeBase {
  readonly kind: "presses";
  readonly result: PressResult;
  readonly presses: readonly PressEvent[];
  readonly heard: Heard;
}

/** What helped during a tempo take, so one by ear is not read as the same thing as one with the picture. */
export interface CueAids {
  /** The live picture of the match was on show. */
  readonly see: boolean;
  /** The slider's right place was on show. */
  readonly guide: boolean;
  readonly sameKick: boolean;
}

/** One moment of a tempo take: [beat, tempo in percent, beats ahead]. */
export type DriftPoint = readonly [beat: number, tempo: number, apart: number];

/** A take of the tempo lesson. */
export interface TempoTake extends CueTakeBase {
  readonly kind: "tempo";
  readonly result: TempoResult;
  /** Where the slider matched, in percent. */
  readonly goal: number;
  readonly aids: CueAids;
  readonly drift: readonly DriftPoint[];
}

export type CueTake = PressTake | TempoTake;
export type CueTakeFile = TakeFileOf<CueTake>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isDriftPoint = (value: unknown): boolean => Array.isArray(value) && value.length === 3 && value.every((n) => typeof n === "number");
const isPress = (value: unknown): boolean => isRecord(value) && typeof value.beat === "number" && typeof value.control === "string" && typeof value.on === "boolean";

function isCueTake(value: unknown): value is CueTake {
  if (!isRecord(value)) return false;
  const { id, at, bpm, lesson, deck, kind, result } = value;
  if (typeof id !== "number" || typeof at !== "string" || typeof bpm !== "number" || typeof lesson !== "string" || typeof deck !== "string" || !isRecord(result)) return false;
  if (kind === "presses") return Array.isArray(result.hits) && Array.isArray(result.extras) && Array.isArray(value.presses) && value.presses.every(isPress) && isRecord(value.heard);
  return kind === "tempo" && "settledSec" in result && isRecord(value.aids) && Array.isArray(value.drift) && value.drift.every(isDriftPoint);
}

export const loadCueTakes = (storage: StorageLike | null): LoadedTakesOf<CueTake> => readTakeFile(storage, CUE_TAKES_KEY, isCueTake);

/** Write every cueing take back. Returns a note for the player when the browser refuses. */
export const saveCueTakes = (storage: StorageLike | null, file: CueTakeFile): string => writeTakeFile(storage, CUE_TAKES_KEY, file);

export const summaryOfTake = (take: CueTake, lesson: CueLesson): CueSummary => summarise(take.result, lesson, take.kind === "presses" ? take.heard : undefined);

/** Each unit: the least change worth saying, how to write it, and the words for better and worse. */
const CHANGES: Readonly<Record<Exclude<CueStat["unit"], "">, { least: number; text: (by: number) => string; better: string; worse: string }>> = {
  ms: { least: 5, text: (d) => `${Math.round(d)} ms`, better: "closer", worse: "further" },
  count: { least: 1, text: (d) => `${d}`, better: "better", worse: "worse" },
  "%": { least: 0.1, text: (d) => `${d.toFixed(1)}%`, better: "closer", worse: "further" },
  beats: { least: 0.25, text: (d) => `${Math.round(d * 4) / 4} beat`, better: "closer", worse: "further" },
  s: { least: 1, text: (d) => `${Math.round(d)} s`, better: "quicker", worse: "slower" },
};

/**
 * How a number moved since the take before, in its own unit: "12 ms closer".
 * Empty when there is nothing to compare, or the change is too small to mean
 * anything.
 */
export function cueChange(stat: CueStat, before: CueSummary | null): string {
  const was = before?.stats.find((s) => s.key === stat.key);
  if (!was || stat.missing || was.missing || stat.rating === null || stat.unit === "") return "";
  const { least, text, better, worse } = CHANGES[stat.unit];
  const gained = was.distance - stat.distance;
  return Math.abs(gained) < least ? "" : `${text(Math.abs(gained))} ${gained > 0 ? better : worse}`;
}

/* ------------------------------------------------- what is heard and shown -- */

export interface CueOptions {
  /** The track that is already going (both tracks, in the tempo lesson). */
  readonly music: boolean;
  /** What the player's own presses play: a second track, or a note for each pad. */
  readonly mine: boolean;
  /** Clicks in the count-in. */
  readonly countInClicks: boolean;
  /** Clicks kept going through the lesson. */
  readonly clickThrough: boolean;
  /** The next press shown on the picture during a take. */
  readonly guide: boolean;
  /** The tempo lesson: how the match is going, drawn live. */
  readonly see: boolean;
  /** The tempo lesson: where the slider should be, shown during a take. */
  readonly answer: boolean;
  /** The tempo lesson: the same kick on both tracks, as real ones have. */
  readonly sameKick: boolean;
}

export const DEFAULT_CUE_OPTIONS: CueOptions = {
  music: true,
  mine: true,
  countInClicks: true,
  clickThrough: false,
  guide: true,
  see: true,
  answer: false,
  sameKick: false,
};

export function loadCueOptions(storage: StorageLike | null): CueOptions {
  if (!storage) return DEFAULT_CUE_OPTIONS;
  try {
    const stored: unknown = JSON.parse(storage.getItem(CUE_OPTIONS_KEY) ?? "{}");
    if (!isRecord(stored)) return DEFAULT_CUE_OPTIONS;
    const flag = (key: keyof CueOptions): boolean => {
      const value = stored[key];
      return typeof value === "boolean" ? value : DEFAULT_CUE_OPTIONS[key];
    };
    return {
      music: flag("music"),
      mine: flag("mine"),
      countInClicks: flag("countInClicks"),
      clickThrough: flag("clickThrough"),
      guide: flag("guide"),
      see: flag("see"),
      answer: flag("answer"),
      sameKick: flag("sameKick"),
    };
  } catch {
    return DEFAULT_CUE_OPTIONS;
  }
}

export function saveCueOptions(storage: StorageLike | null, options: CueOptions): void {
  try {
    storage?.setItem(CUE_OPTIONS_KEY, JSON.stringify(options));
  } catch {
    // Kept for this visit only.
  }
}
