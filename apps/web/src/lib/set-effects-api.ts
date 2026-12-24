import type { paths } from "@flowgraph/api-client";

import { api, ApiError } from "./api.js";

/**
 * A set's effect clips, through the generated client — ADR-0015.
 *
 * Types are projected out of `paths` rather than restated, for the reason
 * `graph-api.ts` gives: a hand-written wire type absorbs contract changes
 * instead of failing on them.
 */

type EffectsPath = paths["/v1/sets/{setId}/effects"];
type EffectPath = paths["/v1/sets/{setId}/effects/{effectId}"];

/** One clip: a filter, an echo, a reverb, an EQ or a level, over part of one song. */
export type SetEffect =
  EffectsPath["get"]["responses"][200]["content"]["application/json"]["items"][number];

export type EffectKind = SetEffect["kind"];

/** A clip of one kind, with that kind's settings. */
export type EffectOf<K extends EffectKind> = Extract<SetEffect, { kind: K }>;

export type EffectParams<K extends EffectKind = EffectKind> = EffectOf<K>["params"];

type NewEffectBody = EffectsPath["post"]["requestBody"]["content"]["application/json"];
type EffectPatchBody = EffectPath["patch"]["requestBody"]["content"]["application/json"];

/** What an edit can change. A clip's kind is not on the list: it never changes. */
export interface EffectPatch {
  setItemId?: string;
  startSeconds?: number;
  durationSeconds?: number;
  /** Replaces the settings whole. They must be the clip's own kind's. */
  params?: EffectParams;
}

function fail(status: number, fallback: string, error: unknown): never {
  const message =
    typeof error === "object" && error && "message" in error
      ? String((error as { message: unknown }).message)
      : fallback;
  throw new ApiError(message, status);
}

export async function listSetEffects(setId: string): Promise<SetEffect[]> {
  const { data, error, response } = await api.GET("/v1/sets/{setId}/effects", {
    params: { path: { setId } },
  });
  if (error || !data) fail(response.status, "Failed to load the set's effects", error);
  return data.items;
}

/** Takes a whole clip and sends the parts the server does not decide. */
export async function createSetEffect(setId: string, effect: SetEffect): Promise<SetEffect> {
  const { setItemId, startSeconds, durationSeconds, kind, params } = effect;
  const { data, error, response } = await api.POST("/v1/sets/{setId}/effects", {
    params: { path: { setId } },
    // `kind` and `params` come off one clip, so they belong together. Taking
    // them apart is what loses that for the compiler.
    body: { setItemId, startSeconds, durationSeconds, kind, params } as NewEffectBody,
  });
  if (error || !data) fail(response.status, "Failed to add the effect", error);
  return data;
}

export async function updateSetEffect(
  setId: string,
  effectId: string,
  patch: EffectPatch,
): Promise<SetEffect> {
  const { data, error, response } = await api.PATCH("/v1/sets/{setId}/effects/{effectId}", {
    params: { path: { setId, effectId } },
    body: patch satisfies EffectPatchBody,
  });
  if (error || !data) fail(response.status, "Failed to change the effect", error);
  return data;
}

export async function deleteSetEffect(setId: string, effectId: string): Promise<void> {
  const { error, response } = await api.DELETE("/v1/sets/{setId}/effects/{effectId}", {
    params: { path: { setId, effectId } },
  });
  if (error) fail(response.status, "Failed to remove the effect", error);
}
