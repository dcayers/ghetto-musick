import type { paths } from "@flowgraph/api-client";

import { api, ApiError } from "./api.js";

/**
 * Published set snapshots, through the generated client — plan §8.5, §10.4.
 *
 * Types are projected out of `paths` rather than restated, for the reason
 * `graph-api.ts` gives: a hand-written wire type absorbs contract changes
 * instead of failing on them.
 */

export type SetVersionSummary =
  paths["/v1/sets/{setId}/versions"]["get"]["responses"][200]["content"]["application/json"]["items"][number];

export type SetVersionDetail =
  paths["/v1/sets/{setId}/versions/{number}"]["get"]["responses"][200]["content"]["application/json"];

export type SetVersionItem = SetVersionDetail["items"][number];
export type SetVersionTransition = SetVersionDetail["transitions"][number];
/** `effects` is null on a version published before effects were recorded. */
export type SetVersionEffect = NonNullable<SetVersionDetail["effects"]>[number];
export type SetValidationIssue = SetVersionDetail["validation"]["issues"][number];

/**
 * The cache key for a set's version list. Shared, so the export dialog and the
 * timeline's history controls read — and a publish refreshes — one list.
 */
export const setVersionsQueryKey = (setId: string | null) => ["set-versions", setId] as const;

function fail(status: number, fallback: string, error: unknown): never {
  const message =
    typeof error === "object" && error && "message" in error
      ? String((error as { message: unknown }).message)
      : fallback;
  throw new ApiError(message, status);
}

/**
 * Freezes the set as its next version.
 *
 * A 409 means the set is identical to its latest version. It is still thrown —
 * the caller decides that it is news rather than a failure.
 */
export async function publishSet(setId: string): Promise<SetVersionDetail> {
  const { data, error, response } = await api.POST("/v1/sets/{setId}/publish", {
    params: { path: { setId } },
    // No `expectedRevision`: the store does not track the set's server
    // revision, and the timeline only offers Publish once every edit has
    // saved, so what the server holds is what is on screen.
    body: {},
  });
  if (error || !data) fail(response.status, "Failed to publish the set", error);
  return data;
}

export async function listSetVersions(setId: string): Promise<SetVersionSummary[]> {
  const { data, error, response } = await api.GET("/v1/sets/{setId}/versions", {
    params: { path: { setId } },
  });
  if (error || !data) fail(response.status, "Failed to load published versions", error);
  return data.items;
}

export async function getSetVersion(setId: string, number: number): Promise<SetVersionDetail> {
  const { data, error, response } = await api.GET("/v1/sets/{setId}/versions/{number}", {
    params: { path: { setId, number } },
  });
  if (error || !data) fail(response.status, `Failed to load version ${number}`, error);
  return data;
}

/** True when a publish was refused because nothing changed since the last one. */
export function isUnchangedSincePublish(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409;
}
