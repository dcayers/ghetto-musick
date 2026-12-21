import type { FaderCal, PlatterSample, ScoreResult, Stat, Summary } from "./scratch-engine.js";

/**
 * Saved takes, and the crossfader cut-in a player has shown the app.
 *
 * Both live in this browser's storage for this first cut of tutorial mode,
 * filed by deck profile and then by lesson (takes) or by deck (cut-in), so a
 * second deck's takes never mix with the first's. Every storage call is
 * guarded: storage throws in private modes and when it is full, and a take
 * that cannot be saved should still be shown for the session.
 */

export const TAKES_KEY = "flowgraph.tutorial.takes.v1";
export const CUT_IN_KEY = "flowgraph.tutorial.cut-in.v1";

/** Kept per lesson, per deck profile. */
export const MAX_TAKES = 40;

/** One point of a saved movement: [beat, degrees] or [beat, crossfader 0 to 1]. */
export type TracePoint = readonly [beat: number, value: number];

export interface Take {
  readonly id: number;
  /** When it was played, as an ISO date. */
  readonly at: string;
  readonly lesson: string;
  /** Which of the profile's decks it was played on. */
  readonly deck: string;
  readonly bpm: number;
  readonly result: ScoreResult;
  readonly trace: readonly TracePoint[];
  readonly faderTrace?: readonly TracePoint[];
}

/** deck profile id → lesson id → takes, oldest first. */
export type TakeFileOf<T> = Readonly<Record<string, Readonly<Record<string, readonly T[]>>>>;
export type TakeFile = TakeFileOf<Take>;

/** deck profile id → deck id → where that deck's sound starts on the crossfader. */
export type CutInFile = Readonly<Record<string, Readonly<Record<string, FaderCal>>>>;

/** The part of `Storage` this needs, so a test can pass a plain object. */
export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTake(value: unknown): value is Take {
  if (!isRecord(value)) return false;
  const { id, bpm, lesson, deck, result, trace } = value;
  return (
    typeof id === "number" &&
    typeof bpm === "number" &&
    typeof lesson === "string" &&
    typeof deck === "string" &&
    Array.isArray(trace) &&
    isRecord(result) &&
    Array.isArray(result.made)
  );
}

export interface LoadedTakesOf<T> {
  readonly file: TakeFileOf<T>;
  /** Something the player should be told about their saved takes, or "". */
  readonly note: string;
}
export type LoadedTakes = LoadedTakesOf<Take>;

/**
 * Read a file of saved takes from one storage key. Anything `isTake` does not
 * recognise is left out rather than trusted.
 */
export function readTakeFile<T>(storage: StorageLike | null, key: string, isTake: (value: unknown) => value is T): LoadedTakesOf<T> {
  if (!storage) return { file: {}, note: "" };
  try {
    const stored: unknown = JSON.parse(storage.getItem(key) ?? "{}");
    if (!isRecord(stored)) return { file: {}, note: "" };
    const file: Record<string, Record<string, T[]>> = {};
    for (const [profileId, lessons] of Object.entries(stored)) {
      if (!isRecord(lessons)) continue;
      const kept: Record<string, T[]> = {};
      for (const [lessonId, takes] of Object.entries(lessons)) {
        if (Array.isArray(takes)) kept[lessonId] = takes.filter(isTake);
      }
      file[profileId] = kept;
    }
    return { file, note: "" };
  } catch {
    return { file: {}, note: "This browser would not open its saved takes, so the list starts empty." };
  }
}

/** Write a file of takes back. Returns a note for the player when the browser refuses. */
export function writeTakeFile<T>(storage: StorageLike | null, key: string, file: TakeFileOf<T>): string {
  try {
    if (!storage) throw new Error("no storage");
    storage.setItem(key, JSON.stringify(file));
    return "";
  } catch {
    return "This browser would not save the takes. They will be gone when the page closes.";
  }
}

/** Read every saved scratch take. */
export const loadTakes = (storage: StorageLike | null): LoadedTakes => readTakeFile(storage, TAKES_KEY, isTake);

/** Write every scratch take back. Returns a note for the player when the browser refuses. */
export const saveTakes = (storage: StorageLike | null, file: TakeFile): string => writeTakeFile(storage, TAKES_KEY, file);

export const takesOf = <T>(file: TakeFileOf<T>, profileId: string, lessonId: string): readonly T[] =>
  file[profileId]?.[lessonId] ?? [];

/** The file with one lesson's takes replaced, keeping only the newest `MAX_TAKES`. */
export function withTakes<T>(file: TakeFileOf<T>, profileId: string, lessonId: string, takes: readonly T[]): TakeFileOf<T> {
  return { ...file, [profileId]: { ...file[profileId], [lessonId]: takes.slice(-MAX_TAKES) } };
}

/** One point per hundredth of a beat is plenty to redraw a take. */
export function thin(samples: readonly PlatterSample[]): TracePoint[] {
  const out: TracePoint[] = [];
  let bucket: number | null = null;
  for (const sample of samples) {
    const b = Math.floor(sample.beat * 100);
    if (b === bucket) continue;
    bucket = b;
    out.push([Math.round(sample.beat * 1000) / 1000, Math.round(sample.deg * 10) / 10]);
  }
  return out;
}

/** The take before this one at the same tempo, in a lesson's list. */
export function previousOf<T extends { readonly bpm: number }>(takes: readonly T[], take: T): T | null {
  for (let i = takes.indexOf(take) - 1; i >= 0; i--) {
    const earlier = takes[i];
    if (earlier && earlier.bpm === take.bpm) return earlier;
  }
  return null;
}

/**
 * How much nearer its target a number is than in the take before: "36 ms
 * closer". Empty when there is nothing to compare, or the change is too small
 * to mean anything.
 */
export function changeSince(stat: Stat, before: Summary | null): string {
  const was = before?.stats.find((x) => x.key === stat.key);
  if (!was || !stat.unit || stat.key === "tempo") return "";
  const gained = was.distance - stat.distance;
  if (Math.abs(gained) < (stat.unit === "ms" ? 8 : 3)) return "";
  return `${Math.round(Math.abs(gained))}${stat.unit === "°" ? "°" : ` ${stat.unit}`} ${gained > 0 ? "closer" : "further"}`;
}

/* ------------------------------------------------- where the sound starts -- */

function isCal(value: unknown): value is FaderCal {
  return isRecord(value) && (value.closedEnd === 0 || value.closedEnd === 1) && typeof value.cutIn === "number";
}

export function loadCutIns(storage: StorageLike | null): CutInFile {
  if (!storage) return {};
  try {
    const stored: unknown = JSON.parse(storage.getItem(CUT_IN_KEY) ?? "{}");
    if (!isRecord(stored)) return {};
    const file: Record<string, Record<string, FaderCal>> = {};
    for (const [profileId, decks] of Object.entries(stored)) {
      if (!isRecord(decks)) continue;
      const kept: Record<string, FaderCal> = {};
      for (const [deckId, cal] of Object.entries(decks)) if (isCal(cal)) kept[deckId] = cal;
      file[profileId] = kept;
    }
    return file;
  } catch {
    return {};
  }
}

export function saveCutIns(storage: StorageLike | null, file: CutInFile): void {
  try {
    storage?.setItem(CUT_IN_KEY, JSON.stringify(file));
  } catch {
    // Kept for this visit only.
  }
}

/* ------------------------------------------------------------ what is heard -- */

export const SOUND_KEY = "flowgraph.tutorial.sound.v1";

/** What the page plays while a lesson runs. */
export interface SoundOptions {
  /** A click on every beat. */
  readonly clicks: boolean;
  /** The example's scratch, while watching it. */
  readonly exampleSound: boolean;
  /** The example's scratch kept playing during a take, to play along with. */
  readonly exampleInTake: boolean;
  /** A scratch sound made from the player's own hands. */
  readonly handsSound: boolean;
}

export const DEFAULT_SOUND: SoundOptions = { clicks: true, exampleSound: true, exampleInTake: false, handsSound: false };

export function loadSound(storage: StorageLike | null): SoundOptions {
  if (!storage) return DEFAULT_SOUND;
  try {
    const stored: unknown = JSON.parse(storage.getItem(SOUND_KEY) ?? "{}");
    if (!isRecord(stored)) return DEFAULT_SOUND;
    const flag = (key: keyof SoundOptions): boolean => {
      const value = stored[key];
      return typeof value === "boolean" ? value : DEFAULT_SOUND[key];
    };
    return { clicks: flag("clicks"), exampleSound: flag("exampleSound"), exampleInTake: flag("exampleInTake"), handsSound: flag("handsSound") };
  } catch {
    return DEFAULT_SOUND;
  }
}

export function saveSound(storage: StorageLike | null, sound: SoundOptions): void {
  try {
    storage?.setItem(SOUND_KEY, JSON.stringify(sound));
  } catch {
    // Kept for this visit only.
  }
}
