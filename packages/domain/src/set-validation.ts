import { harmonicRelation, parseKey } from "./camelot.js";
import { tempoCompatibility, type TempoOptions } from "./tempo.js";

/**
 * Deterministic set validation — plan §10.5.
 *
 * Runs over a running order and reports what a DJ should know before the set
 * is published. Like transition scoring it is advisory: nothing here blocks a
 * publish. A deliberate key clash is a valid choice (§10.2), and a set with a
 * missing file is still a plan worth keeping — the point is that the snapshot
 * records, with the algorithm version that produced it, what was known to be
 * wrong when it was published.
 *
 * Pure and repeatable (§26): the same entries and options always produce the
 * same issues in the same order, so a stored result can be compared against a
 * fresh run.
 *
 * §10.5 also lists duration tolerance, energy-curve violations, unapproved AI
 * markers, Serato slot conflicts, and unreachable branches. Each needs data
 * that does not exist yet — a target duration, analysed energy, markers, cue
 * export, branches — so they are absent rather than stubbed. Adding one is a
 * bump of `SET_VALIDATION_ALGORITHM_VERSION`.
 */

/**
 * Bumped whenever a rule, a threshold default, or a message changes.
 *
 * Every stored validation records this, so a rule change cannot silently
 * re-grade a set that was published — and played — under the old rules.
 */
export const SET_VALIDATION_ALGORITHM_VERSION = 2;

export type SetValidationCode =
  | "missing-file"
  | "duplicate-track"
  | "missing-transition"
  | "tempo-jump"
  | "key-clash";

/**
 * `error` means the set cannot be played as written (the audio is not there);
 * `warning` means it can, but something deserves a second look.
 */
export type SetValidationSeverity = "error" | "warning";

export interface SetValidationIssue {
  readonly code: SetValidationCode;
  readonly severity: SetValidationSeverity;
  /**
   * Zero-based index of the entry the issue belongs to. For a pair issue
   * (transition, tempo, key) it is the outgoing entry.
   */
  readonly position: number;
  readonly message: string;
}

export interface SetValidation {
  readonly algorithmVersion: number;
  readonly issues: readonly SetValidationIssue[];
}

/** The minimum a validator needs per entry. Deliberately not a persisted row. */
export interface ValidatableSetEntry {
  readonly trackId: string;
  readonly title: string;
  readonly bpm: number | null;
  readonly keySignature: string | null;
  /** True when the track has a local file record and nothing is there now. */
  readonly fileMissing: boolean;
  /**
   * Whether a transition is planned into the next entry. Ignored on the last,
   * and before the same song again: a song is never mixed into itself.
   */
  readonly hasTransitionToNext: boolean;
  /** Where in the song it comes in and goes out. Null or left out is the song's own end. */
  readonly inSeconds?: number | null;
  readonly outSeconds?: number | null;
}

export interface SetValidationOptions extends TempoOptions {
  /**
   * How many positions back a repeat of the same track is flagged. Default 10.
   *
   * A set may legitimately play a track twice (§10.4 calls items occurrences),
   * so a repeat far enough apart is a reprise, not a mistake.
   */
  readonly duplicateWindow?: number;
}

const DEFAULT_DUPLICATE_WINDOW = 10;
const DEFAULT_TOLERANCE = 0.06;

/**
 * Whether an entry is the song before it going on, from where that went out or
 * from further in: one song in two parts, and not a song that is played twice.
 */
function goesOn(before: ValidatableSetEntry | undefined, entry: ValidatableSetEntry): boolean {
  const from = before?.outSeconds ?? null;
  return from !== null && before!.trackId === entry.trackId && (entry.inSeconds ?? 0) >= from;
}

export function validateSet(
  entries: readonly ValidatableSetEntry[],
  options: SetValidationOptions = {},
): SetValidation {
  const window = options.duplicateWindow ?? DEFAULT_DUPLICATE_WINDOW;
  const tolerance = options.tolerance ?? DEFAULT_TOLERANCE;
  const issues: SetValidationIssue[] = [];

  // Last position each track was seen at, so a repeat names its nearest
  // earlier occurrence rather than the first.
  const lastSeen = new Map<string, number>();

  entries.forEach((entry, position) => {
    if (entry.fileMissing) {
      issues.push({
        code: "missing-file",
        severity: "error",
        position,
        message: `${entry.title}: the local file is missing`,
      });
    }

    const earlier = lastSeen.get(entry.trackId);
    if (
      earlier !== undefined &&
      position - earlier <= window &&
      !goesOn(entries[position - 1], entry)
    ) {
      issues.push({
        code: "duplicate-track",
        severity: "warning",
        position,
        message: `${entry.title} also plays at position ${earlier + 1}`,
      });
    }
    lastSeen.set(entry.trackId, position);

    const next = entries[position + 1];
    if (!next) return;

    // A song is not mixed into itself, so between two of the same there is none
    // to plan.
    if (!entry.hasTransitionToNext && entry.trackId !== next.trackId) {
      issues.push({
        code: "missing-transition",
        severity: "warning",
        position,
        message: `No transition planned from ${entry.title} to ${next.title}`,
      });
    }

    // Unknown tempo or key is not a problem to report: unknown is not the same
    // as bad, which is the rule transition scoring already follows.
    if (entry.bpm !== null && next.bpm !== null && entry.bpm > 0 && next.bpm > 0) {
      const match = tempoCompatibility(entry.bpm, next.bpm, options);
      if (!match.withinTolerance) {
        issues.push({
          code: "tempo-jump",
          severity: "warning",
          position,
          message:
            `Tempo change from ${formatBpm(entry.bpm)} to ${formatBpm(next.bpm)} BPM ` +
            `exceeds the ±${formatPercent(tolerance)} pitch tolerance`,
        });
      }
    }

    const fromKey = parseKey(entry.keySignature);
    const toKey = parseKey(next.keySignature);
    if (fromKey && toKey && harmonicRelation(fromKey, toKey) === "distant") {
      issues.push({
        code: "key-clash",
        severity: "warning",
        position,
        message: `Keys ${entry.keySignature} → ${next.keySignature} are harmonically distant`,
      });
    }
  });

  return { algorithmVersion: SET_VALIDATION_ALGORITHM_VERSION, issues };
}

/** "124" for a whole tempo, "123.5" otherwise — never "124.00". */
function formatBpm(bpm: number): string {
  return Number.isInteger(bpm) ? String(bpm) : String(Math.round(bpm * 100) / 100);
}

function formatPercent(fraction: number): string {
  return `${Math.round(fraction * 1000) / 10}%`;
}
