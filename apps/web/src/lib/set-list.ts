/**
 * The list view's rows: the open set as a table, one row per set item.
 *
 * Pure, so the three things the table states that no other surface states as
 * text — when each track starts, what happens on the way into the next one,
 * and what is wrong — are testable without rendering a grid.
 *
 * Nothing here invents a rule. Warnings are the domain's own `validateSet`
 * (plan §10.5) plus the track's file state, which the library, the node and
 * the Serato export already act on. Start times are the same estimate the set
 * total is: track lengths minus each planned mix's overlap.
 */

import { validateSet, type SetValidationCode } from "@flowgraph/domain";

import {
  mixOverlapSeconds,
  transitionBetween,
  type WorkspaceSet,
  type WorkspaceTrack,
  type WorkspaceTransition,
} from "./workspace-data.js";

/** What happens between a row and the one after it. */
export type SetListTransition =
  | { readonly kind: "planned"; readonly transition: WorkspaceTransition }
  /** Two adjacent tracks the graph has no edge for — the timeline's "Add". */
  | { readonly kind: "missing" }
  /** The last row. Nothing follows, which is not the same as a gap. */
  | { readonly kind: "end" };

/**
 * The warnings a row can carry.
 *
 * `missing-transition` is left out on purpose: the transition column already
 * states it in words, and the same fact twice on one row is a row that reads
 * as having two problems.
 */
export type SetListWarningCode =
  | Exclude<SetValidationCode, "missing-transition">
  | "streaming-only";

/**
 * `notice` is information that changes what the DJ can do with the track
 * without anything being wrong — a streaming entry plays, it just has no file
 * to export. The domain has no such severity, so it is spelled here.
 */
export type SetListWarningSeverity = "error" | "warning" | "notice";

export interface SetListWarning {
  readonly code: SetListWarningCode;
  readonly severity: SetListWarningSeverity;
  /** The word the cell prints. Short, because it sits in a column. */
  readonly label: string;
  /** The full sentence — the domain's own message where it has one. */
  readonly message: string;
}

export interface SetListRow {
  /** The set item, not the track: a set may play one track twice (§10.4). */
  readonly itemId: string;
  /**
   * Index into `set.items`, which is what `reorderSet` splices on. It differs
   * from the row's place only when an item names a track the store does not
   * hold, and that item has no row.
   */
  readonly setIndex: number;
  /** 1-based place in the table. */
  readonly position: number;
  readonly track: WorkspaceTrack;
  /**
   * Seconds from the start of the set, or null when an earlier track has no
   * length and so nothing after it can be placed. The first row is always 0.
   */
  readonly startSeconds: number | null;
  /** The transition into the next row. */
  readonly transitionOut: SetListTransition;
  readonly warnings: readonly SetListWarning[];
}

const WARNING_LABEL: Readonly<Record<SetListWarningCode, string>> = {
  "missing-file": "File missing",
  "streaming-only": "Streaming only",
  "duplicate-track": "Repeat",
  "tempo-jump": "Tempo jump",
  "key-clash": "Key clash",
};

/** Errors first, then warnings, then notices: the row is read left to right. */
const SEVERITY_ORDER: Readonly<Record<SetListWarningSeverity, number>> = {
  error: 0,
  warning: 1,
  notice: 2,
};

export function setListRows(
  set: WorkspaceSet,
  tracks: readonly WorkspaceTrack[],
  transitions: readonly WorkspaceTransition[],
): SetListRow[] {
  // Resolved first, like the timeline's slots: an item whose track the store
  // does not hold has nothing to show, and its neighbours become adjacent.
  const byId = new Map(tracks.map((track) => [track.id, track]));
  const resolved = set.items.flatMap((item, setIndex) => {
    const track = byId.get(item.trackId);
    return track ? [{ itemId: item.id, setIndex, track }] : [];
  });

  const outgoing: SetListTransition[] = resolved.map((entry, index) => {
    const next = resolved[index + 1];
    if (!next) return { kind: "end" };
    const transition = transitionBetween(transitions, entry.track.id, next.track.id);
    return transition ? { kind: "planned", transition } : { kind: "missing" };
  });

  const warnings: SetListWarning[][] = resolved.map(() => []);

  const validation = validateSet(
    resolved.map((entry, index) => ({
      trackId: entry.track.id,
      title: entry.track.title,
      bpm: entry.track.bpm,
      keySignature: entry.track.keySignature,
      fileMissing: entry.track.source === "missing",
      hasTransitionToNext: outgoing[index]?.kind === "planned",
    })),
  );
  for (const issue of validation.issues) {
    if (issue.code === "missing-transition") continue;
    warnings[issue.position]?.push({
      code: issue.code,
      severity: issue.severity,
      label: WARNING_LABEL[issue.code],
      message: issue.message,
    });
  }

  resolved.forEach((entry, index) => {
    if (entry.track.source !== "streaming") return;
    warnings[index]?.push({
      code: "streaming-only",
      severity: "notice",
      label: WARNING_LABEL["streaming-only"],
      message: `${entry.track.title}: streaming only — no local file, so a Serato export leaves it out`,
    });
  });

  let start: number | null = 0;
  return resolved.map((entry, index) => {
    const startSeconds = start;
    const transitionOut = outgoing[index] ?? { kind: "end" };
    const length = entry.track.durationSeconds;

    // The next track comes in before this one ends, by the mix's length. An
    // unknown length leaves everything after it unplaced rather than placed
    // wrong: a start time is read as a fact, and a guessed one is a lie.
    if (start !== null && length !== null) {
      const overlap =
        transitionOut.kind === "planned" ? mixOverlapSeconds(transitionOut.transition.bars) : 0;
      // A mix longer than the track cannot start the next one before this one
      // did, so the estimate never runs backwards.
      start = start + Math.max(0, length - overlap);
    } else {
      start = null;
    }

    return {
      itemId: entry.itemId,
      setIndex: entry.setIndex,
      position: index + 1,
      track: entry.track,
      startSeconds,
      transitionOut,
      warnings: [...(warnings[index] ?? [])].sort(
        (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity],
      ),
    };
  });
}
