import type { Request } from "@playwright/test";

/** One edit of the list that a step in the editor is sent as. */
export interface SentEdit {
  readonly op: string;
  readonly changes?: unknown;
}

/** The edits of the set that this request asks for. None, if it is about anything else. */
export function editsIn(request: Request): readonly SentEdit[] {
  const isList =
    request.method() === "POST" &&
    /^\/v1\/sets\/[^/]+\/edits$/.test(new URL(request.url()).pathname);
  return isList ? (request.postDataJSON() as { edits: SentEdit[] }).edits : [];
}
