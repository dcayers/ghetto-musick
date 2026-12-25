import type { paths } from "@flowgraph/api-client";

import { api, ApiError } from "./api.js";

/**
 * Set endpoints, through the generated client.
 *
 * Types are projected out of `paths` rather than restated, for the reason
 * `graph-api.ts` explains at length: a hand-written wire type bridged by a
 * cast absorbs contract changes instead of failing on them.
 */

export type SetSummary =
  paths["/v1/sets"]["get"]["responses"][200]["content"]["application/json"]["items"][number];

/** A set as create and rename return it: no item count, because none was asked for. */
export type SetRecord =
  paths["/v1/sets"]["post"]["responses"][201]["content"]["application/json"];

export type SetDetail =
  paths["/v1/sets/{setId}"]["get"]["responses"][200]["content"]["application/json"];

export type SetItemDto = SetDetail["items"][number];

type EditsPath = paths["/v1/sets/{setId}/edits"]["post"];
type SetEditsBody = EditsPath["requestBody"]["content"]["application/json"];

/** One edit of a list that is done whole or not at all — ADR-0020. */
export type SetEdit = SetEditsBody["edits"][number];

/** The set with its effects, and the id that each `ref` of the list got. */
export type SetEditsResult = EditsPath["responses"][200]["content"]["application/json"];

/** The most edits that go in one list. */
export const MAX_SET_EDITS = 200;

/** A list that was turned down. Nothing of it has been done. */
export class SetEditsError extends ApiError {
  constructor(
    message: string,
    status: number,
    readonly code: string,
    /** The edit it is about, counted from 0, or null when it is about the whole list. */
    readonly index: number | null,
    /** With `changed`, what was not as the list expected it. */
    readonly field: string | null,
    /** The set as it is, or null where that was not read. */
    readonly current: Omit<SetEditsResult, "ids"> | null,
  ) {
    super(message, status);
    this.name = "SetEditsError";
  }
}

function fail(status: number, fallback: string, error: unknown): never {
  const message =
    typeof error === "object" && error && "message" in error
      ? String((error as { message: unknown }).message)
      : fallback;
  throw new ApiError(message, status);
}

export async function listSets(): Promise<SetSummary[]> {
  const { data, error, response } = await api.GET("/v1/sets", {});
  if (error || !data) fail(response.status, "Failed to load sets", error);
  return data.items;
}

/**
 * Creates a set.
 *
 * Targets are optional but not nullable here, even though the contract accepts
 * an explicit null to clear them. The generated body type says `number` rather
 * than `number | null` because `@riktajs/swagger` drops Zod's `.nullable()`
 * when it writes the document — the same defect `adapt.test.ts` documents on
 * the response side. Clearing a target needs the PATCH route and that fix.
 */
export async function createSet(input: {
  name: string;
  targetBpm?: number;
  targetKey?: string;
}): Promise<SetRecord> {
  const { data, error, response } = await api.POST("/v1/sets", {
    body: {
      name: input.name,
      ...(input.targetBpm !== undefined ? { targetBpm: input.targetBpm } : {}),
      ...(input.targetKey !== undefined ? { targetKey: input.targetKey } : {}),
    },
  });
  if (error || !data) fail(response.status, "Failed to create set", error);
  return data;
}

/**
 * Renames a set.
 *
 * Name only. The route also takes the targets, but clearing one needs an
 * explicit null the generated body type cannot express yet (see `createSet`).
 */
export async function renameSet(setId: string, name: string): Promise<SetRecord> {
  const { data, error, response } = await api.PATCH("/v1/sets/{setId}", {
    params: { path: { setId } },
    body: { name },
  });
  if (error || !data) fail(response.status, "Failed to rename the set", error);
  return data;
}

/**
 * Deletes a set.
 *
 * The server drops the set's items and every version published from it with
 * the set (`onDelete: Cascade`), and has no way to bring them back. The
 * tracks, the graph and its transitions are not the set's, and are untouched.
 */
export async function deleteSet(setId: string): Promise<void> {
  const { error, response } = await api.DELETE("/v1/sets/{setId}", {
    params: { path: { setId } },
  });
  if (error) fail(response.status, "Failed to delete the set", error);
}

export async function getSet(setId: string): Promise<SetDetail> {
  const { data, error, response } = await api.GET("/v1/sets/{setId}", {
    params: { path: { setId } },
  });
  if (error || !data) fail(response.status, "Failed to load set", error);
  return data;
}

/**
 * Adds a track to the set.
 *
 * Omitting `position` appends, which is what a drop past the last card means.
 */
export async function addSetItem(
  setId: string,
  input: {
    trackId: string;
    position?: number;
    notes?: string;
    inSeconds?: number;
    outSeconds?: number;
  },
): Promise<SetItemDto> {
  const { data, error, response } = await api.POST("/v1/sets/{setId}/items", {
    params: { path: { setId } },
    body: {
      trackId: input.trackId,
      ...(input.position !== undefined ? { position: input.position } : {}),
      // Carried so the undo of a removal can put the note back with the item.
      // Omitted rather than sent as null when there was none: the field is
      // optional on the way in, and an explicit null is a different statement.
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      // And the points it was trimmed to, for the same undo.
      ...(input.inSeconds !== undefined ? { inSeconds: input.inSeconds } : {}),
      ...(input.outSeconds !== undefined ? { outSeconds: input.outSeconds } : {}),
    },
  });
  if (error || !data) fail(response.status, "Failed to add the track", error);
  return data;
}

/** Where a set brings a song in and takes it out. Null is that end of its audio. */
export interface TrimPoints {
  readonly inSeconds: number | null;
  readonly outSeconds: number | null;
}

/**
 * Trims one item of the set — ADR-0018.
 *
 * Both points every time, moved or not. The server checks a point sent alone
 * against the other one as it has it stored, so two edits that overtook each
 * other could be refused for crossing when neither did.
 */
export async function trimSetItem(
  setId: string,
  itemId: string,
  points: TrimPoints,
): Promise<SetItemDto> {
  const { data, error, response } = await api.PATCH("/v1/sets/{setId}/items/{itemId}", {
    params: { path: { setId, itemId } },
    body: { inSeconds: points.inSeconds, outSeconds: points.outSeconds },
  });
  if (error || !data) fail(response.status, "Failed to trim the track", error);
  return data;
}

/** Changes the notes on one item of the set, and nothing else about it. */
export async function noteSetItem(
  setId: string,
  itemId: string,
  notes: string | null,
): Promise<SetItemDto> {
  const { data, error, response } = await api.PATCH("/v1/sets/{setId}/items/{itemId}", {
    params: { path: { setId, itemId } },
    body: { notes },
  });
  if (error || !data) fail(response.status, "Failed to change the notes", error);
  return data;
}

export async function removeSetItem(setId: string, itemId: string): Promise<void> {
  const { error, response } = await api.DELETE("/v1/sets/{setId}/items/{itemId}", {
    params: { path: { setId, itemId } },
  });
  if (error) fail(response.status, "Failed to remove the track", error);
}

/**
 * Moves one item to an index.
 *
 * The server recomputes a single rank between the item's new neighbours, so
 * this writes one row however long the set is (plan §7.4).
 */
export async function reorderSetItem(
  setId: string,
  itemId: string,
  toIndex: number,
): Promise<SetItemDto> {
  const { data, error, response } = await api.PATCH("/v1/sets/{setId}/items/reorder", {
    params: { path: { setId } },
    body: { itemId, toIndex },
  });
  if (error || !data) fail(response.status, "Failed to reorder the set", error);
  return data;
}

/**
 * Does a list of edits to the set, all of them or none.
 *
 * `version` is for a list that only adds, and so has no row to expect anything
 * of. Without either, one that is sent again when its answer was lost would add
 * twice.
 */
export async function applySetEdits(
  setId: string,
  edits: readonly SetEdit[],
  version: number | null,
): Promise<SetEditsResult> {
  const { data, error, response } = await api.POST("/v1/sets/{setId}/edits", {
    params: { path: { setId } },
    body: { edits: [...edits], ...(version === null ? {} : { version }) },
  });
  if (data) return data;
  const { code, details } = (error ?? {}) as Partial<{
    code: string;
    details: Partial<Pick<SetEditsError, "index" | "field" | "current">>;
  }>;
  try {
    fail(response.status, "Failed to change the set", error);
  } catch (failure) {
    // A gateway or the session check answers in a shape of its own.
    if (code === undefined || details === undefined) throw failure;
    const { index = null, field = null, current = null } = details;
    const { message } = failure as ApiError;
    throw new SetEditsError(message, response.status, code, index, field, current);
  }
}
