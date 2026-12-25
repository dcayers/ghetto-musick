import type { Set as SetRecord, SetItem } from "@flowgraph/db";
import { rankBetween, rankForMove } from "@flowgraph/domain";
import {
  TRIM_ORDER_MESSAGE,
  toStoredSeconds,
  trimLeavesAudio,
  type AddSetItemInput,
  type CreateSetInput,
  type ReorderSetItemInput,
  type SetDetail,
  type SetDto,
  type SetItemDto,
  type SetItemTrim,
  type SetSummaryDto,
  type UpdateSetInput,
  type UpdateSetItemInput,
} from "@flowgraph/contracts";
import type {
  SetItemWithTrack,
  SetRepository,
  SetWithItemCount,
} from "./set.repository.js";
import { toTrackDto } from "../tracks/track-dto.js";

/**
 * Set domain service.
 *
 * Where persistence meets `@flowgraph/domain`. Rank arithmetic is pure and
 * lives in the domain package; this layer decides which neighbours a new rank
 * sits between and stores the result.
 *
 * Plain class, plain interfaces, no framework types — ADR-0002 rule 3.
 */

export class SetNotFoundError extends Error {
  constructor(readonly setId: string) {
    super(`Set ${setId} not found`);
    this.name = "SetNotFoundError";
  }
}

export class SetItemNotFoundError extends Error {
  constructor(readonly itemId: string) {
    super(`Set item ${itemId} not found`);
    this.name = "SetItemNotFoundError";
  }
}

export class TrackNotInWorkspaceError extends Error {
  constructor() {
    super("Track does not exist in this workspace");
    this.name = "TrackNotInWorkspaceError";
  }
}

/** Raised when an item's in and out points would leave nothing of it to play. */
export class SetItemTrimError extends Error {
  constructor() {
    super(TRIM_ORDER_MESSAGE);
    this.name = "SetItemTrimError";
  }
}

export class SetService {
  constructor(private readonly repository: SetRepository) {}

  async listSets(workspaceId: string): Promise<SetSummaryDto[]> {
    return (await this.repository.listSets(workspaceId)).map(toSetSummaryDto);
  }

  async createSet(workspaceId: string, input: CreateSetInput): Promise<SetDto> {
    return toSetDto(await this.repository.createSet(workspaceId, input));
  }

  /** Everything the timeline needs in one round trip — plan §9.8. */
  async getSetDetail(workspaceId: string, setId: string): Promise<SetDetail> {
    const set = await this.repository.findSet(workspaceId, setId);
    if (!set) throw new SetNotFoundError(setId);

    const items = await this.repository.listItems(workspaceId, setId);
    return { set: toSetDto(set), items: items.map(toItemDto) };
  }

  async updateSet(
    workspaceId: string,
    setId: string,
    input: UpdateSetInput,
  ): Promise<SetDto> {
    const updated = await this.repository.updateSet(workspaceId, setId, input);
    if (!updated) throw new SetNotFoundError(setId);
    return toSetDto(updated);
  }

  async deleteSet(workspaceId: string, setId: string): Promise<void> {
    if (!(await this.repository.deleteSet(workspaceId, setId))) {
      throw new SetNotFoundError(setId);
    }
  }

  /**
   * Adds a track to the set, appending unless a position is given.
   *
   * The rank is computed inside the repository's transaction from the order as
   * it exists at that moment, so a concurrent add cannot make two items tie.
   */
  async addItem(
    workspaceId: string,
    setId: string,
    input: AddSetItemInput,
  ): Promise<SetItemDto> {
    if (!(await this.repository.trackExists(workspaceId, input.trackId))) {
      throw new TrackNotInWorkspaceError();
    }

    const created = await this.repository.addItem(
      workspaceId,
      setId,
      { trackId: input.trackId, notes: input.notes, ...checkedTrim(input, UNTRIMMED) },
      (ranks) => rankAt(ranks, input.position),
    );

    if (!created) throw new SetNotFoundError(setId);
    return toItemDto(created);
  }

  /**
   * Changes an item's note, or where it comes in and goes out — ADR-0018.
   *
   * Its effects are not touched. They are in the track's own time, so they stay
   * on the same moment of the music, played or not.
   */
  async updateItem(
    workspaceId: string,
    setId: string,
    itemId: string,
    input: UpdateSetItemInput,
  ): Promise<SetItemDto> {
    const updated = await this.repository.updateItem(workspaceId, setId, itemId, (stored) => ({
      notes: input.notes,
      ...checkedTrim(input, trimOf(stored)),
    }));

    // One answer for "no such set" and "no such item", as for a removal.
    if (!updated) throw new SetItemNotFoundError(itemId);
    return toItemDto(updated);
  }

  async removeItem(workspaceId: string, setId: string, itemId: string): Promise<void> {
    if (!(await this.repository.removeItem(workspaceId, setId, itemId))) {
      // The set may not exist, or the item may not be in it. Both are "that
      // item is not there", and distinguishing them would leak whether a set
      // id in another workspace exists.
      throw new SetItemNotFoundError(itemId);
    }
  }

  async reorderItem(
    workspaceId: string,
    setId: string,
    input: ReorderSetItemInput,
  ): Promise<SetItemDto> {
    const moved = await this.repository.moveItem(
      workspaceId,
      setId,
      input.itemId,
      (ranks, fromIndex) => rankForMove(ranks, fromIndex, input.toIndex),
    );

    if (!moved) throw new SetItemNotFoundError(input.itemId);
    return toItemDto(moved);
  }
}

/** The rank of a new item at a position, or at the end when none is given. */
export function rankAt(ranks: readonly string[], position: number | undefined): string {
  // Clamped rather than rejected: a drop at the end of a list that grew
  // underneath you is still plainly a request to append.
  const at = Math.max(0, Math.min(ranks.length, position ?? ranks.length));
  return rankBetween(ranks[at - 1] ?? null, ranks[at] ?? null);
}

export const UNTRIMMED: SetItemTrim = { inSeconds: null, outSeconds: null };

/**
 * The points an item will have: those sent, and the stored one for any that
 * was not.
 *
 * Rounded here rather than left to the column. What is checked is then what is
 * stored, and two points that round together are refused as a bad request
 * instead of by the database.
 */
export function checkedTrim(
  sent: Pick<UpdateSetItemInput, "inSeconds" | "outSeconds">,
  stored: SetItemTrim,
): SetItemTrim {
  const point = (value: number | null | undefined, kept: number | null) =>
    value === undefined ? kept : value === null ? null : toStoredSeconds(value);

  const trim = {
    inSeconds: point(sent.inSeconds, stored.inSeconds),
    outSeconds: point(sent.outSeconds, stored.outSeconds),
  };
  if (!trimLeavesAudio(trim)) throw new SetItemTrimError();
  return trim;
}

/** Shared with the published copy of an item, which holds the same two columns. */
export function trimOf(item: Pick<SetItem, "inSeconds" | "outSeconds">): SetItemTrim {
  return {
    inSeconds: item.inSeconds === null ? null : Number(item.inSeconds),
    outSeconds: item.outSeconds === null ? null : Number(item.outSeconds),
  };
}

/**
 * Prisma `Decimal` does not survive JSON serialization as a number, so
 * `targetBpm` is widened on the way out — the same conversion the track and
 * transition mappers make.
 */
export function toSetDto(set: SetRecord): SetDto {
  return {
    id: set.id,
    workspaceId: set.workspaceId,
    name: set.name,
    targetBpm: set.targetBpm === null ? null : Number(set.targetBpm),
    targetKey: set.targetKey,
    version: set.version,
    createdAt: set.createdAt.toISOString(),
    updatedAt: set.updatedAt.toISOString(),
  };
}

function toSetSummaryDto(set: SetWithItemCount): SetSummaryDto {
  // Spreads the DTO, never the record, so Prisma's `_count` wrapper and the
  // raw Decimal never reach the wire.
  return { ...toSetDto(set), itemCount: set._count.items };
}

export function toItemDto(item: SetItemWithTrack): SetItemDto {
  return {
    id: item.id,
    trackId: item.trackId,
    rank: item.rank,
    notes: item.notes,
    ...trimOf(item),
    track: toTrackDto(item.track),
  };
}

