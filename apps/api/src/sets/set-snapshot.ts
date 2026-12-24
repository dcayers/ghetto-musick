import { createHash } from "node:crypto";
import { validateSet, type SetValidation } from "@flowgraph/domain";
import { setVersionEffectSchema, type SetVersionEffectDto } from "@flowgraph/contracts";
import type { Transition } from "@flowgraph/db";

import { trimOf } from "./set.service.js";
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

/**
 * The set's effects, each on its item's position in the running order.
 *
 * Read off the items and not matched to them, so a track played twice keeps
 * each occurrence's effects on that occurrence.
 *
 * Validated here as well as on the way out. A live row that does not match the
 * contract can be repaired; copied into a snapshot it could not, and the
 * version holding it would never be readable again.
 */
function snapshotEffects(items: SnapshotSource["items"]): SetVersionEffectDto[] {
  return items
    .flatMap((item, itemPosition) =>
      item.effects.map((effect) =>
        setVersionEffectSchema.parse({
          itemPosition,
          kind: effect.kind,
          startSeconds: Number(effect.startSeconds),
          durationSeconds: Number(effect.durationSeconds),
          params: effect.params,
        }),
      ),
    )
    .sort(compareEffects);
}

/**
 * Running order, then start, then everything else about the clip.
 *
 * The order goes into the hash, so nothing here may depend on which of two
 * clips that start together was made first. Two that still tie are the same
 * clip twice, and either order of those encodes alike.
 */
function compareEffects(a: SetVersionEffectDto, b: SetVersionEffectDto): number {
  if (a.itemPosition !== b.itemPosition) return a.itemPosition - b.itemPosition;
  if (a.startSeconds !== b.startSeconds) return a.startSeconds - b.startSeconds;
  const [left, right] = [canonicalJson(a), canonicalJson(b)];
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * An item as it is hashed: with its in and out points only where it is trimmed.
 *
 * Versions published before items could be trimmed have a hash with no points
 * in it, and a set that trims nothing must still match its own. An in point of
 * 0 is left out with the nulls. Both are the start of the audio, and an edge
 * dragged out and back again has changed nothing.
 */
function hashedItem({ inSeconds, outSeconds, ...item }: SnapshotContent["items"][number]) {
  return {
    ...item,
    ...(inSeconds === null || inSeconds === 0 ? {} : { inSeconds }),
    ...(outSeconds === null ? {} : { outSeconds }),
  };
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
    ...trimOf(item),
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
      inSeconds: item.inSeconds,
      outSeconds: item.outSeconds,
    })),
  );

  const effects = snapshotEffects(items);

  const body = {
    name: set.name,
    targetBpm: set.targetBpm === null ? null : Number(set.targetBpm),
    targetKey: set.targetKey,
    validationAlgorithm: validation.algorithmVersion,
    validationIssues: validation.issues.map((issue) => ({ ...issue })),
    items: snapshotItems,
    transitions: snapshotTransitions,
  };

  return {
    ...body,
    effects,
    contentHash: contentHash({
      ...body,
      items: snapshotItems.map(hashedItem),
      // Left out of the hash when there are none, not hashed as an empty list.
      // Versions published before effects were recorded have a hash with no
      // effects in it, and a set that has none must still match its own.
      ...(effects.length === 0 ? {} : { effects }),
    }),
  };
}

/**
 * SHA-256 over a canonical JSON encoding of the snapshot content.
 *
 * Covers what a DJ would call the plan — name, targets, order, metadata, in and
 * out points, chosen transitions, effects — and the validation result with its
 * algorithm version, so a rule change makes an otherwise identical set
 * publishable again with the new grading. It excludes ids, the version number,
 * the revision, and the time, which differ between two publishes of the same
 * plan by construction.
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
