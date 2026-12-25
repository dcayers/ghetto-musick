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

/**
 * The set with its effects, the id that each `ref` of the list got, and what the
 * list has taken out of the set, as it was then.
 */
export type SetEditsResult = EditsPath["responses"][200]["content"]["application/json"];

export type SetContents = Pick<SetEditsResult, "set" | "items" | "effects">;

/**
 * As many effects as the server lets a set have. Restated here because the web app
 * does not depend on `@flowgraph/contracts`.
 */
export const MAX_EFFECTS_PER_SET = 500;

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
    readonly current: SetContents | null,
  ) {
    super(message, status);
    this.name = "SetEditsError";
  }
}

function fail(status: number, fallback: string, error: unknown): never {
  if (typeof error === "object" && error && "message" in error) {
    throw new ApiError(String((error as { message: unknown }).message), status);
  }
  // The server says why it turns something down. A 4xx that does not is somebody
  // else's, on the way there, and says nothing of what became of the request.
  throw new ApiError(fallback, status >= 400 && status < 500 ? 0 : status);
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

/** Where a set brings a song in and takes it out. Null is that end of its audio. */
export interface TrimPoints {
  readonly inSeconds: number | null;
  readonly outSeconds: number | null;
}

/**
 * Does a list of edits to the set, all of them or none, and no more than once for
 * a `key`: sent again with the same one, it is answered with what the first time
 * came to.
 */
export async function applySetEdits(
  setId: string,
  key: string,
  edits: readonly SetEdit[],
): Promise<SetEditsResult> {
  const { data, error, response } = await api.POST("/v1/sets/{setId}/edits", {
    params: { path: { setId } },
    body: { key, edits: [...edits] },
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
