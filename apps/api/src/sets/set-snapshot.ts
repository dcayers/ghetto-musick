import { createHash } from "node:crypto";
import { validateSet, type SetValidation } from "@flowgraph/domain";
import type { Transition } from "@flowgraph/db";

import type { SnapshotContent, SnapshotSource } from "./set-version.repository.js";
import { trackSource } from "../tracks/track-dto.js";

/**
 * Builds the content of a published snapshot from the live set — plan §10.4.
 *
 * Pure: rows in, content out. Kept apart from the repository so the rules it
 * encodes (which transition a pair resolves to, what counts as "unchanged")
 * are unit-testable without a database, and apart from the service so they
 * are not tangled with error translation.
 */

/**
 * Resolves the transition used between each adjacent pair.
 *
 * The first matching directed transition, oldest first — the same rule the
 * timeline applies when it draws the link (`transitionBetween` in the web
 * app), so what is published is what the DJ was looking at. Directed: an
 * A→B edge does not serve a B→A pair (§7.2).
 */
export function resolveAdjacentTransitions(
  trackIds: readonly string[],
  transitions: readonly Transition[],
): Array<Transition | null> {
  const first = new Map<string, Transition>();
  for (const transition of transitions) {
    const key = `${transition.fromTrackId}→${transition.toTrackId}`;
    if (!first.has(key)) first.set(key, transition);
  }

  return trackIds.slice(0, -1).map((from, index) => {
    const to = trackIds[index + 1];
    return first.get(`${from}→${to}`) ?? null;
  });
}

export function buildSnapshot(source: SnapshotSource): SnapshotContent {
  const { set, items } = source;
  const chosen = resolveAdjacentTransitions(
    items.map((item) => item.trackId),
    source.transitions,
  );

  const snapshotItems = items.map((item, position) => ({
    position,
    trackId: item.trackId,
    notes: item.notes,
    title: item.track.title,
    artist: item.track.artist,
    album: item.track.album,
    genre: item.track.genre,
    bpm: item.track.bpm === null ? null : Number(item.track.bpm),
    keySignature: item.track.keySignature,
    durationSeconds: item.track.durationSeconds,
    source: trackSource(item.track),
  }));

  const snapshotTransitions = chosen.flatMap((transition, fromPosition) =>
    transition === null
      ? []
      : [
          {
            fromPosition,
            transitionId: transition.id,
            technique: transition.technique,
            bars: transition.bars,
            notes: transition.notes,
            score: transition.score === null ? null : Number(transition.score),
            scoreAlgorithm: transition.scoreAlgorithm,
          },
        ],
  );

  const validation: SetValidation = validateSet(
    snapshotItems.map((item, position) => ({
      trackId: item.trackId,
      title: item.title,
      bpm: item.bpm,
      keySignature: item.keySignature,
      fileMissing: item.source === "missing",
      hasTransitionToNext: chosen[position] != null,
    })),
  );

  const body = {
    name: set.name,
    targetBpm: set.targetBpm === null ? null : Number(set.targetBpm),
    targetKey: set.targetKey,
    validationAlgorithm: validation.algorithmVersion,
    validationIssues: validation.issues.map((issue) => ({ ...issue })),
    items: snapshotItems,
    transitions: snapshotTransitions,
  };

  return { ...body, contentHash: contentHash(body) };
}

/**
 * SHA-256 over a canonical JSON encoding of the snapshot content.
 *
 * Covers what a DJ would call the plan — name, targets, order, metadata,
 * chosen transitions — and the validation result with its algorithm version,
 * so a rule change makes an otherwise identical set publishable again with the
 * new grading. It excludes ids, the version number, the revision, and the
 * time, which differ between two publishes of the same plan by construction.
 */
export function contentHash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

/** JSON with object keys sorted, so equal content always encodes equally. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
}
