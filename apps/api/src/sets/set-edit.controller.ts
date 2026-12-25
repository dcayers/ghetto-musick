import {
  Controller,
  Post,
  Body,
  Param,
  Req,
  Autowired,
  HttpCode,
  HttpException,
  UnauthorizedException,
  ForbiddenException,
  type FastifyRequest,
} from "@riktajs/core";
import {
  ApiTags,
  ApiOperation,
  ApiOkResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiUnprocessableEntityResponse,
  ApiSecurity,
  ApiBody,
  ApiParam,
} from "@riktajs/swagger";
import {
  MAX_EFFECTS_PER_SET,
  MAX_SET_EDITS,
  applySetEditsSchema,
  setIdParamSchema,
  setEditsRefusalSchema,
  setEditsResultSchema,
  unreadSetEditsSchema,
  errorResponseSchema,
  validator,
  type SetEditRefusalCode,
  type SetEditsRefusal,
  type UnreadSetEdits,
} from "@flowgraph/contracts";
import { InvalidRankError, RankOrderError } from "@flowgraph/domain";
import { SetChangedError, SetEditListError, SetEditsRefusedError } from "./set-edit-plan.js";
import { InvalidSetEditError, type SetEditService } from "./set-edit.service.js";
import {
  SetEffectLimitError,
  SetEffectNotFoundError,
  SetEffectParamsMismatchError,
} from "./set-effect.service.js";
import {
  SetItemNotFoundError,
  SetItemTrimError,
  SetNotFoundError,
  TrackNotInWorkspaceError,
} from "./set.service.js";
import { WRITE_CONFLICT_MESSAGE, isWriteConflict } from "./write-conflict.js";
import {
  UnauthenticatedError,
  NoWorkspaceError,
  type WorkspaceContext,
  type WorkspaceContextService,
} from "../auth/workspace-context.js";
import { SET_EDIT_SERVICE, WORKSPACE_CONTEXT } from "../tokens.js";

// Pre-widened so the decorator positions stay shallow (TS2589 with Zod 4).
const setIdParam = validator(setIdParamSchema);
const editsBody = validator(unreadSetEditsSchema);

/**
 * A list of edits to a set in one request — ADR-0020.
 *
 * Mounted under `/v1/sets` beside the routes that make one edit each, which
 * stay as they are.
 */
@Controller("/v1/sets")
@ApiTags("Sets")
@ApiSecurity("sessionCookie")
export class SetEditController {
  @Autowired(SET_EDIT_SERVICE)
  private readonly edits!: SetEditService;

  @Autowired(WORKSPACE_CONTEXT)
  private readonly workspaces!: WorkspaceContextService;

  @Post("/:setId/edits")
  @HttpCode(200)
  @ApiOperation({
    summary: "Apply a list of edits to a set",
    description:
      `Applies up to ${MAX_SET_EDITS} edits in order, all of them or none. Each does what its own ` +
      "route does, under the same rules, and `op` says which. `item`, `changes` and `effect` are " +
      "the bodies of those routes. A row that an edit adds can be given a `ref`, and later edits " +
      "can name it as `{ ref }` wherever they take an id. `after` puts an item right after " +
      "another, or first with null; an index counts in the set as the edits before it leave it. " +
      "`expect` holds what the client last saw of a row (for a new effect, of its item), `before` " +
      "the item it saw behind the one in `after`, and `version` what it last saw of the set. If " +
      "any of it is not so any more, nothing is applied. The set's version goes up by one. " +
      "To send a request again when its answer was lost, give it a `key` and send the same one " +
      "again: a list whose key was applied to this set in the last 24 hours is not applied twice, " +
      "whatever else is in it, and the answer says `repeated`.",
  })
  @ApiParam({ name: "setId", type: "string", description: "Set UUID." })
  @ApiBody({ description: "The edits, in order.", schema: applySetEditsSchema })
  @ApiOkResponse({
    description:
      "The set and its effects as they are now, the id each `ref` got, and in `removed` what the " +
      "set had before the list and has no more. `repeated`: the list was applied before, and " +
      "`ids` and `removed` are from then.",
    schema: setEditsResultSchema,
  })
  @ApiBadRequestResponse({
    description: "The request is not a list of edits, or is too long. Nothing was applied.",
    schema: errorResponseSchema,
  })
  @ApiUnprocessableEntityResponse({
    description: "`invalid-edit`: the edit at `index` is not valid. Nothing was applied.",
    schema: setEditsRefusalSchema,
  })
  @ApiNotFoundResponse({
    description:
      "`not-found`: no such set, or, where there is an `index`, no such item, effect or track. " +
      "Nothing was applied.",
    schema: setEditsRefusalSchema,
  })
  @ApiConflictResponse({
    description:
      "Nothing was applied. `changed`: the set is not what `version` or an `expect` says; `field` " +
      "is what differed and `current` is the set as it is. `effect-limit`: it would hold more than " +
      `${MAX_EFFECTS_PER_SET} effects. \`busy\`: it was being changed by another request; send it again.`,
    schema: setEditsRefusalSchema,
  })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  async applyEdits(
    @Param(setIdParam) params: { setId: string },
    @Body(editsBody) body: UnreadSetEdits,
    @Req() request: FastifyRequest,
  ) {
    const { workspaceId } = await this.requireWorkspace(request);
    try {
      return await this.edits.applyEdits(workspaceId, params.setId, body);
    } catch (error) {
      if (error instanceof SetEditsRefusedError) throw refusal(error);
      if (isWriteConflict(error)) {
        throw refused(409, "busy", WRITE_CONFLICT_MESSAGE, { index: null, current: null });
      }
      throw error;
    }
  }

  private async requireWorkspace(request: FastifyRequest): Promise<WorkspaceContext> {
    try {
      return await this.workspaces.resolve(request.headers);
    } catch (error) {
      if (error instanceof UnauthenticatedError) {
        throw new UnauthorizedException("Authentication required");
      }
      if (error instanceof NoWorkspaceError) {
        throw new ForbiddenException("No workspace available for this account");
      }
      throw error;
    }
  }
}

// --- Error translation ------------------------------------------------------

/**
 * The answer for a list that was refused, from what the single route throws.
 *
 * The statuses are theirs but for one: an edit that is not valid is a 422 and
 * not a 400, which here is a request that is no list of edits at all.
 */
function refusal(error: SetEditsRefusedError): Error {
  const { reason, index, current } = error;
  const about = { index, current };

  if (reason instanceof SetChangedError) {
    return refused(409, "changed", reason.message, { ...about, field: reason.field });
  }
  if (reason instanceof SetEffectLimitError) {
    return refused(409, "effect-limit", reason.message, about);
  }
  if (
    reason instanceof SetNotFoundError ||
    reason instanceof SetItemNotFoundError ||
    reason instanceof SetEffectNotFoundError ||
    reason instanceof TrackNotInWorkspaceError
  ) {
    // One answer for a row that does not exist and for one in another set or
    // workspace, so that it is no way to find out which.
    return refused(404, "not-found", reason.message, about);
  }
  if (reason instanceof InvalidSetEditError) {
    return refused(422, "invalid-edit", reason.message, {
      ...about,
      errors: reason.issues.map((issue) => ({ ...issue, path: [...issue.path] })),
    });
  }
  if (
    reason instanceof SetEditListError ||
    reason instanceof SetItemTrimError ||
    reason instanceof SetEffectParamsMismatchError ||
    // As on the single routes: only where stored ranks are corrupt.
    reason instanceof InvalidRankError ||
    reason instanceof RankOrderError
  ) {
    return refused(422, "invalid-edit", reason.message, about);
  }
  // A fault here and not in the request. It is a 500, with its own stack.
  return reason;
}

function refused(
  status: number,
  code: SetEditRefusalCode,
  message: string,
  details: Omit<SetEditsRefusal["details"], "field"> & { field?: string },
): HttpException {
  return new HttpException({ message, code, details: { field: null, ...details } }, status);
}
