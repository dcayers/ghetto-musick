import {
  setValidationSchema,
  setVersionEffectSchema,
  trackSourceSchema,
  type PublishSetInput,
  type SetVersionDetail,
  type SetVersionEffectDto,
  type SetVersionSummary,
} from "@flowgraph/contracts";
import { toCamelot } from "@flowgraph/domain";

import { buildSnapshot } from "./set-snapshot.js";
import { SetNotFoundError, trimOf } from "./set.service.js";
import type {
  SetVersionRepository,
  SetVersionWithContent,
  SetVersionWithCount,
} from "./set-version.repository.js";

/**
 * Publishing and reading set snapshots — plan §10.4, §26.
 *
 * Plain class, plain interfaces, no framework types — ADR-0002 rule 3.
 */

export class SetVersionNotFoundError extends Error {
  constructor(readonly number: number) {
    super(`Set version ${number} not found`);
    this.name = "SetVersionNotFoundError";
  }
}

/**
 * Raised when the set has not changed since its latest version.
 *
 * A second identical snapshot would be a version number that means nothing —
 * and a double-pressed Publish would otherwise mint two of them.
 */
export class SetUnchangedSincePublishError extends Error {
  constructor(readonly number: number) {
    super(`Nothing has changed since version ${number} was published`);
    this.name = "SetUnchangedSincePublishError";
  }
}

/** Raised when the caller's `expectedRevision` is not the set's revision. */
export class PublishRevisionConflictError extends Error {
  constructor(
    readonly expected: number,
    readonly actual: number,
  ) {
    super(`The set changed since revision ${expected}; it is now at revision ${actual}`);
    this.name = "PublishRevisionConflictError";
  }
}

export class SetVersionService {
  constructor(private readonly repository: SetVersionRepository) {}

  async publish(
    workspaceId: string,
    setId: string,
    input: PublishSetInput = {},
  ): Promise<SetVersionDetail> {
    const result = await this.repository.publish(
      workspaceId,
      setId,
      input.expectedRevision,
      (source, latest) => {
        const content = buildSnapshot(source);
        return latest !== null && latest.contentHash === content.contentHash ? null : content;
      },
    );

    if (result.kind === "set-not-found") throw new SetNotFoundError(setId);
    if (result.kind === "revision-conflict") {
      throw new PublishRevisionConflictError(result.expected, result.actual);
    }
    if (result.kind === "unchanged") throw new SetUnchangedSincePublishError(result.number);
    return toDetail(result.version);
  }

  async listVersions(workspaceId: string, setId: string): Promise<SetVersionSummary[]> {
    const versions = await this.repository.listVersions(workspaceId, setId);
    if (versions === null) throw new SetNotFoundError(setId);
    return versions.map(toSummary);
  }

  async getVersion(
    workspaceId: string,
    setId: string,
    number: number,
  ): Promise<SetVersionDetail> {
    const version = await this.repository.findVersion(workspaceId, setId, number);
    // One answer for "no such set" and "no such version": distinguishing them
    // would say whether a set id from another workspace exists.
    if (!version) throw new SetVersionNotFoundError(number);
    return toDetail(version);
  }
}

// --- Mapping ----------------------------------------------------------------

/**
 * The stored issue list, re-validated on the way out.
 *
 * It is JSON in the database, so the type system cannot vouch for it. Parsing
 * here means a malformed row fails loudly at the server rather than reaching a
 * client that trusts the contract.
 */
function issuesOf(version: SetVersionWithCount) {
  return setValidationSchema.shape.issues.parse(version.validationIssues);
}

/**
 * The stored effects, re-validated for the same reason, or null for a version
 * that never recorded any. An empty list would say its set had none.
 */
function effectsOf(version: SetVersionWithContent): SetVersionEffectDto[] | null {
  if (version.effectCount === null) return null;
  return version.effects.map((effect) =>
    setVersionEffectSchema.parse({
      itemPosition: effect.itemPosition,
      kind: effect.kind,
      startSeconds: Number(effect.startSeconds),
      durationSeconds: Number(effect.durationSeconds),
      params: effect.params,
    }),
  );
}

function toSummary(version: SetVersionWithCount): SetVersionSummary {
  const issues = issuesOf(version);
  return {
    id: version.id,
    setId: version.setId,
    number: version.number,
    setRevision: version.setRevision,
    name: version.name,
    targetBpm: version.targetBpm === null ? null : Number(version.targetBpm),
    targetKey: version.targetKey,
    itemCount: version._count.items,
    effectCount: version.effectCount,
    errorCount: issues.filter((issue) => issue.severity === "error").length,
    warningCount: issues.filter((issue) => issue.severity === "warning").length,
    contentHash: version.contentHash,
    publishedAt: version.publishedAt.toISOString(),
  };
}

function toDetail(version: SetVersionWithContent): SetVersionDetail {
  return {
    version: toSummary(version),
    items: version.items.map((item) => ({
      position: item.position,
      trackId: item.trackId,
      notes: item.notes,
      ...trimOf(item),
      title: item.title,
      artist: item.artist,
      album: item.album,
      genre: item.genre,
      bpm: item.bpm === null ? null : Number(item.bpm),
      // As `toTrackDto` does. A published version is frozen, so one that
      // recorded a key as Serato wrote it keeps that spelling in the row; it
      // is read out as the Camelot code it stands for.
      keySignature: toCamelot(item.keySignature),
      durationSeconds: item.durationSeconds,
      source: item.source === null ? null : trackSourceSchema.parse(item.source),
    })),
    transitions: version.transitions.map((transition) => ({
      fromPosition: transition.fromPosition,
      transitionId: transition.transitionId,
      technique: transition.technique,
      bars: transition.bars,
      notes: transition.notes,
      score: transition.score === null ? null : Number(transition.score),
      scoreAlgorithm: transition.scoreAlgorithm,
    })),
    effects: effectsOf(version),
    validation: { algorithmVersion: version.validationAlgorithm, issues: issuesOf(version) },
  };
}
