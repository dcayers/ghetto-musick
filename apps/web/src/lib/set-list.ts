/**
 * The list view's rows: the open set as a table, one row per set item.
 *
 * Pure, so the three things the table states that no other surface states as
 * text — when each track starts, what happens on the way into the next one,
 * and what is wrong — are testable without rendering a grid.
 *
 * Nothing here invents a rule. Warnings are the domain's own `validateSet`
 * (plan §10.5) plus the track's file state, which the library, the node and
 * the Serato export already act on. Start times are the set clock's
 * (`set-clock.ts`), the arithmetic the Timeline view lays its cards out on, so
 * the two views state the same time for the same track.
 */

import { validateSet, type SetValidationCode } from "@flowgraph/domain";

import { sameSong, type SameSong } from "./same-song.js";
import { isApproximate, setClock } from "./set-clock.js";
import { clockTenths } from "./set-effect-text.js";
import type { TimelineSlot } from "./timeline-layout.js";
import { playsText } from "./timeline-trim.js";
import { spotifyMessage, spotifyNote, spotifyWord, type PlannedSound } from "./track-source.js";
import {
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
  /** The same song again, which no mix can be planned into. */
  | ({ readonly kind: "same" } & SameSong)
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
  | "streaming-only"
  | "spotify"
  | "spotify-skipped";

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
  /** Seconds from the start of the set. The first row is always 0. */
  readonly startSeconds: number;
  /**
   * True when the start rests on an assumed length: an earlier track has no
   * known length and was counted at the set's median. Printed with "≈".
   */
  readonly startApproximate: boolean;
  /** How much of the track plays, or null when its length is not known. */
  readonly playedSeconds: number | null;
  /** "plays 0:50 of 1:49", or null when all of it plays. */
  readonly playedNote: string | null;
  /** The transition into the next row. */
  readonly transitionOut: SetListTransition;
  readonly warnings: readonly SetListWarning[];
}

const WARNING_LABEL: Readonly<Record<SetListWarningCode, string>> = {
  "missing-file": "File missing",
  "streaming-only": "Streaming only",
  spotify: "Spotify",
  "spotify-skipped": "Spotify · skipped",
  "duplicate-track": "Repeat",
  "tempo-jump": "Tempo jump",
  "key-clash": "Key clash",
};

/**
 * What a streaming-only entry means for the set, as one sentence.
 *
 * Shared because two views say it: the list prints it per row and the
 * Timeline view's header counts the rows it applies to. One wording, so the
 * two cannot describe the same track differently.
 */
export function streamingOnlyMessage(track: Pick<WorkspaceTrack, "title">): string {
  return `${track.title}: streaming only — no local file, so a Serato export leaves it out`;
}

const NO_SOUNDS: ReadonlyMap<string, PlannedSound> = new Map();

/** Errors first, then warnings, then notices: the row is read left to right. */
const SEVERITY_ORDER: Readonly<Record<SetListWarningSeverity, number>> = {
  error: 0,
  warning: 1,
  notice: 2,
};

/** What a slot plays of its track, and in words when that is not the whole of it. */
function played(
  slot: TimelineSlot,
  wholeSeconds: number | null,
): Pick<SetListRow, "playedSeconds" | "playedNote"> {
  if (slot.assumed) return { playedSeconds: null, playedNote: null };
  const stretch = { inSeconds: slot.inSeconds, outSeconds: slot.inSeconds + slot.durationSeconds };
  // Compared as they are printed: a point that takes off less than that is
  // not worth "plays 1:49 of 1:49".
  const isWhole =
    wholeSeconds !== null && clockTenths(slot.durationSeconds) === clockTenths(wholeSeconds);
  return {
    playedSeconds: slot.durationSeconds,
    playedNote: isWhole ? null : playsText(stretch, wholeSeconds),
  };
}

export function setListRows(
  set: WorkspaceSet,
  tracks: readonly WorkspaceTrack[],
  transitions: readonly WorkspaceTransition[],
  /**
   * What Play's plan says of each song, by set item. Without it a song on
   * Spotify is still named as one, and nothing is said of whether Play will
   * skip it.
   */
  sounds: ReadonlyMap<string, PlannedSound> = NO_SOUNDS,
): SetListRow[] {
  // Resolved first, like the timeline's slots: an item whose track the store
  // does not hold has nothing to show, and its neighbours become adjacent.
  const byId = new Map(tracks.map((track) => [track.id, track]));
  const resolved = set.items.flatMap((item, setIndex) => {
    const track = byId.get(item.trackId);
    return track ? [{ itemId: item.id, item, setIndex, track }] : [];
  });

  // The same items in the same order, one slot each. Asked for and not worked
  // out again here: what a track plays and how far a mix overlaps are the
  // clock's to say, and a second copy of that had missed trims.
  const clock = setClock(set, tracks, transitions);
  const playedAt = (index: number) => ({
    trackId: resolved[index]!.track.id,
    ...clock.slots[index]!,
  });

  const outgoing: SetListTransition[] = resolved.map((entry, index) => {
    const next = resolved[index + 1];
    if (!next) return { kind: "end" };
    const same = sameSong(playedAt(index), playedAt(index + 1), entry.track.title);
    if (same !== null) return { kind: "same", ...same };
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
      inSeconds: entry.item.inSeconds ?? null,
      outSeconds: entry.item.outSeconds ?? null,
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
    // The service by name where it is known: "streaming only" left the DJ to
    // work out which songs Play needs Spotify for.
    const note = spotifyNote(entry.track, sounds.get(entry.itemId) ?? null);
    if (note !== null) {
      warnings[index]?.push({
        code: note.isSkipped ? "spotify-skipped" : "spotify",
        severity: "notice",
        label: spotifyWord(note),
        message: spotifyMessage(entry.track.title, note),
      });
      return;
    }
    if (entry.track.source !== "streaming") return;
    warnings[index]?.push({
      code: "streaming-only",
      severity: "notice",
      label: WARNING_LABEL["streaming-only"],
      message: streamingOnlyMessage(entry.track),
    });
  });

  return resolved.map((entry, index) => {
    const transitionOut = outgoing[index] ?? { kind: "end" };
    const slot = clock.slots[index]!;
    const { startSeconds } = slot;

    return {
      itemId: entry.itemId,
      setIndex: entry.setIndex,
      position: index + 1,
      track: entry.track,
      startSeconds,
      startApproximate: isApproximate(startSeconds, clock),
      ...played(slot, entry.track.durationSeconds),
      transitionOut,
      warnings: [...(warnings[index] ?? [])].sort(
        (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity],
      ),
    };
  });
}
