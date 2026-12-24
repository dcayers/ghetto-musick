import { describe, expect, it } from "vitest";
import { SET_VALIDATION_ALGORITHM_VERSION } from "@flowgraph/domain";
import type { Set as SetRecord, SetItemEffect } from "@flowgraph/db";

import {
  PublishRevisionConflictError,
  SetUnchangedSincePublishError,
  SetVersionNotFoundError,
  SetVersionService,
} from "./set-version.service.js";
import { SetNotFoundError } from "./set.service.js";
import type {
  PublishResult,
  SetVersionRepository,
  SetVersionWithContent,
  SnapshotContent,
  SnapshotSource,
} from "./set-version.repository.js";

/**
 * The service's decisions, against an in-memory repository.
 *
 * The repository's transaction and locking are the integration suite's job;
 * this covers what the service decides inside them — when a publish is a
 * duplicate, and how each outcome reaches the caller.
 */

const NOW = new Date("2026-12-19T12:00:00.000Z");

const EMPTY_SET: SetRecord = {
  id: "set-1",
  workspaceId: "ws-1",
  name: "Empty",
  targetBpm: null,
  targetKey: null,
  version: 3,
  createdAt: NOW,
  updatedAt: NOW,
};

/** The effects on the one item the set has, when a test gives it any. */
type LiveEffect = Pick<SetItemEffect, "kind" | "params"> & {
  startSeconds: number;
  durationSeconds: number;
};

const FADE: LiveEffect = {
  kind: "gain",
  startSeconds: 60,
  durationSeconds: 15,
  params: { from: 1, to: 0 },
};

/** Stores what `build` produced, the way the real repository would. */
function fakeRepository(setExists = true) {
  const versions: SetVersionWithContent[] = [];
  /** Null leaves the set empty, which most of these need nothing more than. */
  const live: { effects: LiveEffect[] | null; inSeconds: number | null } = {
    effects: null,
    inSeconds: null,
  };

  function store(content: SnapshotContent): SetVersionWithContent {
    const number = versions.length + 1;
    const version = {
      id: `v-${number}`,
      workspaceId: "ws-1",
      setId: "set-1",
      number,
      setRevision: EMPTY_SET.version,
      name: content.name,
      targetBpm: null,
      targetKey: content.targetKey,
      validationAlgorithm: content.validationAlgorithm,
      validationIssues: content.validationIssues,
      contentHash: content.contentHash,
      publishedAt: NOW,
      _count: { items: content.items.length },
      items: [],
      transitions: [],
      effectCount: content.effects.length,
      effects: content.effects,
    } as unknown as SetVersionWithContent;
    versions.unshift(version);
    return version;
  }

  const repository: Pick<SetVersionRepository, "publish" | "listVersions" | "findVersion"> = {
    async publish(_workspaceId, _setId, expectedRevision, build): Promise<PublishResult> {
      if (!setExists) return { kind: "set-not-found" };
      if (expectedRevision !== undefined && expectedRevision !== EMPTY_SET.version) {
        return { kind: "revision-conflict", expected: expectedRevision, actual: EMPTY_SET.version };
      }
      const { effects, inSeconds } = live;
      const items = effects === null ? [] : [{ track: {}, effects, inSeconds, outSeconds: null }];
      const source = { set: EMPTY_SET, items, transitions: [] } as unknown as SnapshotSource;
      const latest = versions[0] ?? null;
      const content = build(source, latest);
      if (content === null) return { kind: "unchanged", number: latest?.number ?? 0 };
      return { kind: "created", version: store(content) };
    },
    async listVersions() {
      return setExists ? versions : null;
    },
    async findVersion(_workspaceId, _setId, number) {
      return versions.find((version) => version.number === number) ?? null;
    },
  };

  return { repository: repository as SetVersionRepository, versions, live };
}

describe("SetVersionService", () => {
  it("publishes version 1 with its validation summary", async () => {
    const { repository } = fakeRepository();
    const detail = await new SetVersionService(repository).publish("ws-1", "set-1");

    expect(detail.version).toMatchObject({
      number: 1,
      setRevision: 3,
      name: "Empty",
      itemCount: 0,
      errorCount: 0,
      warningCount: 0,
      publishedAt: NOW.toISOString(),
    });
    expect(detail.validation).toEqual({
      algorithmVersion: SET_VALIDATION_ALGORITHM_VERSION,
      issues: [],
    });
  });

  it("refuses to publish an unchanged set a second time", async () => {
    const { repository, versions } = fakeRepository();
    const service = new SetVersionService(repository);
    await service.publish("ws-1", "set-1");

    const second = service.publish("ws-1", "set-1");
    await expect(second).rejects.toBeInstanceOf(SetUnchangedSincePublishError);
    await expect(second).rejects.toThrow("Nothing has changed since version 1 was published");
    expect(versions).toHaveLength(1);
  });

  it("refuses a publish against a revision the set has moved past", async () => {
    const { repository, versions } = fakeRepository();
    const service = new SetVersionService(repository);

    await expect(service.publish("ws-1", "set-1", { expectedRevision: 2 })).rejects.toBeInstanceOf(
      PublishRevisionConflictError,
    );
    expect(versions).toHaveLength(0);
    await expect(service.publish("ws-1", "set-1", { expectedRevision: 3 })).resolves.toBeDefined();
  });

  it("reports an unknown set as not found, on publish and on list", async () => {
    const service = new SetVersionService(fakeRepository(false).repository);

    await expect(service.publish("ws-1", "set-x")).rejects.toBeInstanceOf(SetNotFoundError);
    await expect(service.listVersions("ws-1", "set-x")).rejects.toBeInstanceOf(SetNotFoundError);
  });

  it("reports an unknown version number as not found", async () => {
    const service = new SetVersionService(fakeRepository().repository);

    await expect(service.getVersion("ws-1", "set-1", 4)).rejects.toBeInstanceOf(
      SetVersionNotFoundError,
    );
  });

  it("counts stored issues by severity", async () => {
    const { repository, versions } = fakeRepository();
    const service = new SetVersionService(repository);
    await service.publish("ws-1", "set-1");
    Object.assign(versions[0]!, {
      validationIssues: [
        { code: "missing-file", severity: "error", position: 0, message: "m" },
        { code: "key-clash", severity: "warning", position: 0, message: "k" },
        { code: "tempo-jump", severity: "warning", position: 1, message: "t" },
      ],
    });

    const [summary] = await service.listVersions("ws-1", "set-1");
    expect(summary).toMatchObject({ errorCount: 1, warningCount: 2 });
  });

  it("publishes again when only an effect has changed, and not when none has", async () => {
    const { repository, live } = fakeRepository();
    const service = new SetVersionService(repository);
    live.effects = [];
    await service.publish("ws-1", "set-1");

    live.effects = [FADE];
    const second = await service.publish("ws-1", "set-1");
    expect(second.version).toMatchObject({ number: 2, effectCount: 1 });
    expect(second.effects).toEqual([{ itemPosition: 0, ...FADE }]);

    live.effects = [{ ...FADE }];
    await expect(service.publish("ws-1", "set-1")).rejects.toBeInstanceOf(
      SetUnchangedSincePublishError,
    );
  });

  it("publishes again when only a trim has changed, and not when none has", async () => {
    const { repository, live } = fakeRepository();
    const service = new SetVersionService(repository);
    live.effects = [];
    await service.publish("ws-1", "set-1");

    live.inSeconds = 12.5;
    expect((await service.publish("ws-1", "set-1")).version.number).toBe(2);
    await expect(service.publish("ws-1", "set-1")).rejects.toBeInstanceOf(
      SetUnchangedSincePublishError,
    );
  });

  it("returns an item's in and out points as numbers", async () => {
    const { repository, versions } = fakeRepository();
    const service = new SetVersionService(repository);
    await service.publish("ws-1", "set-1");
    // Prisma's Decimal, which JSON would send as a string.
    const point = { valueOf: () => "12.500" };
    Object.assign(versions[0]!, {
      items: [{ position: 0, bpm: null, source: null, inSeconds: point, outSeconds: null }],
    });

    const { items } = await service.getVersion("ws-1", "set-1", 1);
    expect(items[0]).toMatchObject({ inSeconds: 12.5, outSeconds: null });
  });

  it("returns an item's key as a Camelot code, whatever the version recorded", async () => {
    const { repository, versions } = fakeRepository();
    const service = new SetVersionService(repository);
    await service.publish("ws-1", "set-1");
    // A version is frozen. One published while the import still stored keys
    // as Serato wrote them holds "Em", and the versions view labels the field
    // "Camelot".
    const item = { bpm: null, source: null, inSeconds: null, outSeconds: null };
    Object.assign(versions[0]!, {
      items: [
        { ...item, position: 0, keySignature: "Em" },
        { ...item, position: 1, keySignature: "8A" },
        { ...item, position: 2, keySignature: null },
      ],
    });

    const { items } = await service.getVersion("ws-1", "set-1", 1);
    expect(items.map((entry) => entry.keySignature)).toEqual(["9A", "8A", null]);
  });

  it("tells a version with no effects from one that never recorded them", async () => {
    const { repository, versions } = fakeRepository();
    const service = new SetVersionService(repository);
    const published = await service.publish("ws-1", "set-1");
    expect(published).toMatchObject({ version: { effectCount: 0 }, effects: [] });

    Object.assign(versions[0]!, { effectCount: null });
    expect(await service.getVersion("ws-1", "set-1", 1)).toMatchObject({
      version: { effectCount: null },
      effects: null,
    });
  });

  it("fails loudly on a stored effect that does not match the contract", async () => {
    const { repository, versions } = fakeRepository();
    const service = new SetVersionService(repository);
    await service.publish("ws-1", "set-1");
    Object.assign(versions[0]!, {
      effectCount: 1,
      effects: [{ itemPosition: 0, ...FADE, kind: "filter" }],
    });

    await expect(service.getVersion("ws-1", "set-1", 1)).rejects.toThrow();
  });

  it("fails loudly on a stored issue list that does not match the contract", async () => {
    const { repository, versions } = fakeRepository();
    const service = new SetVersionService(repository);
    await service.publish("ws-1", "set-1");
    Object.assign(versions[0]!, { validationIssues: [{ code: "invented" }] });

    await expect(service.getVersion("ws-1", "set-1", 1)).rejects.toThrow();
  });
});
