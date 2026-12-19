import type { paths } from "@flowgraph/api-client";

import { api, ApiError } from "./api.js";

/**
 * Serato crate export, through the generated client.
 *
 * Two calls by design (plan §26): the preview writes nothing and returns a
 * token; the export writes only while that token still describes the set.
 * Types are projected out of `paths` for the reason `graph-api.ts` gives.
 */

export type CratePreview =
  paths["/v1/exports/serato-crate/preview"]["post"]["responses"][200]["content"]["application/json"];

export type CrateEntry = CratePreview["entries"][number];

export type CrateExport =
  paths["/v1/exports/serato-crate"]["post"]["responses"][201]["content"]["application/json"];

function fail(status: number, fallback: string, error: unknown): never {
  const message =
    typeof error === "object" && error && "message" in error
      ? String((error as { message: unknown }).message)
      : fallback;
  throw new ApiError(message, status);
}

/** What to export: the live set, or a published version of it by number. */
export type ExportSource = "live" | number;

export async function previewCrateExport(
  setId: string,
  source: ExportSource,
  name?: string,
): Promise<CratePreview> {
  const { data, error, response } = await api.POST("/v1/exports/serato-crate/preview", {
    body: {
      setId,
      ...(source === "live" ? {} : { versionNumber: source }),
      ...(name === undefined ? {} : { name }),
    },
  });
  if (error || !data) fail(response.status, "Could not prepare the crate preview", error);
  return data;
}

export async function exportCrate(preview: CratePreview): Promise<CrateExport> {
  const { data, error, response } = await api.POST("/v1/exports/serato-crate", {
    // The cleaned name and the root from the preview, not the raw input: the
    // write has to be the one that was shown.
    body: {
      setId: preview.setId,
      ...(preview.versionNumber === null ? {} : { versionNumber: preview.versionNumber }),
      name: preview.crateName,
      root: preview.root,
      previewToken: preview.previewToken,
    },
  });
  if (error || !data) fail(response.status, "Could not write the crate", error);
  return data;
}

/** One line for the status channel once a crate is on disk. */
export function describeExport(result: CrateExport): string {
  const tracks = `${result.trackCount} track${result.trackCount === 1 ? "" : "s"}`;
  const from = result.versionNumber === null ? "" : ` from version ${result.versionNumber}`;
  return `Wrote ${result.fileName} to Serato${from} — ${tracks}, verified by reading it back.`;
}
