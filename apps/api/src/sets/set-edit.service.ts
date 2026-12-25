import {
  setEditSchema,
  type SetContents,
  type SetEdit,
  type SetEditsResult,
  type UnreadSetEdits,
} from "@flowgraph/contracts";

import { SetEditsRefusedError, planEdits, type EditPlan } from "./set-edit-plan.js";
import type { SetEditRepository, StoredSet } from "./set-edit.repository.js";
import { toEffectDto } from "./set-effect.service.js";
import { SetNotFoundError, toItemDto, toSetDto } from "./set.service.js";

/**
 * A list of edits to a set, applied whole or not at all — ADR-0020.
 *
 * The rules are the single routes' own, by way of `set-edit-plan.ts`. This
 * reads the list, runs it inside the repository's transaction, and has the set
 * as it is ready for the answer, whichever that is.
 *
 * Plain class, plain interfaces, no framework types — ADR-0002 rule 3.
 */

/** What was wrong with one part of an edit, as the contract's validation puts it. */
export interface EditIssue {
  readonly path: ReadonlyArray<string | number>;
  readonly message: string;
  readonly code: string;
  readonly expected?: string;
}

/** Raised for an edit that its contract refuses. */
export class InvalidSetEditError extends Error {
  constructor(readonly issues: readonly EditIssue[]) {
    super(issues[0]?.message ?? "Invalid edit");
    this.name = "InvalidSetEditError";
  }
}

export class SetEditService {
  constructor(private readonly repository: SetEditRepository) {}

  /**
   * Refuses with `SetEditsRefusedError`, which has the reason that the single
   * route would give and the edit it is about. Where the set was read by then,
   * `current` on it is the set as it is.
   */
  async applyEdits(
    workspaceId: string,
    setId: string,
    request: UnreadSetEdits,
  ): Promise<SetEditsResult> {
    const edits = readEdits(request.edits);
    const trackIds = edits.flatMap((edit) => (edit.op === "addItem" ? [edit.item.trackId] : []));

    let ids: EditPlan["ids"] = new Map();
    const after = await this.repository.edit(workspaceId, setId, trackIds, (stored, tracks) => {
      try {
        const plan = planEdits(stored, tracks, edits, request.version);
        ids = plan.ids;
        return plan.writes;
      } catch (error) {
        if (error instanceof SetEditsRefusedError) error.current = toContents(stored);
        throw error;
      }
    });

    if (!after) throw new SetEditsRefusedError(new SetNotFoundError(setId), null);
    return { ...toContents(after), ids: Object.fromEntries(ids) };
  }
}

/**
 * The edits as their contract has them.
 *
 * One at a time, and not with the request, because a client that sent a list
 * has to be told which of them is wrong.
 */
function readEdits(edits: readonly unknown[]): SetEdit[] {
  return edits.map((sent, index) => {
    const read = setEditSchema.safeParse(sent);
    if (read.success) return read.data;
    const issues = read.error.issues.map((issue) => ({
      path: issue.path.map((key) => (typeof key === "symbol" ? String(key) : key)),
      message: issue.message,
      code: issue.code,
      ...("expected" in issue ? { expected: String(issue.expected) } : {}),
    }));
    throw new SetEditsRefusedError(new InvalidSetEditError(issues), index);
  });
}

function toContents({ set, items, effects }: StoredSet): SetContents {
  return { set: toSetDto(set), items: items.map(toItemDto), effects: effects.map(toEffectDto) };
}
