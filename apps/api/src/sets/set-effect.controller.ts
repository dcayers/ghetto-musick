import {
  Controller,
  Get,
  Post,
  Delete,
  Patch,
  Body,
  Param,
  Req,
  Autowired,
  HttpCode,
  NotFoundException,
  BadRequestException,
  ConflictException,
  UnauthorizedException,
  ForbiddenException,
  type FastifyRequest,
} from "@riktajs/core";
import {
  ApiTags,
  ApiOperation,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiSecurity,
  ApiBody,
  ApiParam,
} from "@riktajs/swagger";
import {
  MAX_EFFECTS_PER_SET,
  createSetEffectSchema,
  updateSetEffectSchema,
  setIdParamSchema,
  setEffectIdParamSchema,
  setEffectSchema,
  setEffectListSchema,
  errorResponseSchema,
  validator,
  type CreateSetEffectInput,
  type UpdateSetEffectInput,
} from "@flowgraph/contracts";
import { SetItemNotFoundError, SetNotFoundError } from "./set.service.js";
import {
  SetEffectLimitError,
  SetEffectNotFoundError,
  SetEffectParamsMismatchError,
  type SetEffectService,
} from "./set-effect.service.js";
import { WRITE_CONFLICT_MESSAGE, WRITE_CONFLICT_RESPONSE, isWriteConflict } from "./write-conflict.js";
import {
  UnauthenticatedError,
  NoWorkspaceError,
  type WorkspaceContext,
  type WorkspaceContextService,
} from "../auth/workspace-context.js";
import { SET_EFFECT_SERVICE, WORKSPACE_CONTEXT } from "../tokens.js";

// Pre-widened so the decorator positions stay shallow (TS2589 with Zod 4).
const setIdParam = validator(setIdParamSchema);
const effectIdParam = validator(setEffectIdParamSchema);
const createEffectBody = validator(createSetEffectSchema);
const updateEffectBody = validator(updateSetEffectSchema);

/**
 * Effect clips on a set's items — ADR-0015.
 *
 * Its own routes rather than a field on the set detail: the timeline saves one
 * clip at a time as it is dragged, and a set's items are read by views that
 * have no use for its effects. Mounted under `/v1/sets` beside the others.
 */
@Controller("/v1/sets")
@ApiTags("Sets")
@ApiSecurity("sessionCookie")
export class SetEffectController {
  @Autowired(SET_EFFECT_SERVICE)
  private readonly effects!: SetEffectService;

  @Autowired(WORKSPACE_CONTEXT)
  private readonly workspaces!: WorkspaceContextService;

  @Get("/:setId/effects")
  @ApiOperation({
    summary: "List a set's effects",
    description:
      "Every effect clip in the set, in running order and by start within each " +
      "track. Times are seconds from the start of the track's own audio.",
  })
  @ApiParam({ name: "setId", type: "string", description: "Set UUID." })
  @ApiOkResponse({ description: "Effects.", schema: setEffectListSchema })
  @ApiNotFoundResponse({ description: "No such set.", schema: errorResponseSchema })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  async listEffects(
    @Param(setIdParam) params: { setId: string },
    @Req() request: FastifyRequest,
  ) {
    const { workspaceId } = await this.requireWorkspace(request);
    return this.translate(async () => ({
      items: await this.effects.listEffects(workspaceId, params.setId),
    }));
  }

  @Post("/:setId/effects")
  @HttpCode(201)
  @ApiOperation({
    summary: "Add an effect to a track in the set",
    description:
      "Lays a clip over a stretch of one set item. `startSeconds` is measured " +
      "from the start of the track's audio, so the clip stays on the same moment " +
      "of the music when the item moves in the set. Leave `params` out for the " +
      "kind's defaults. Clips may overlap.",
  })
  @ApiParam({ name: "setId", type: "string", description: "Set UUID." })
  @ApiBody({ description: "Effect to add; `kind` decides `params`.", schema: createSetEffectSchema })
  @ApiCreatedResponse({ description: "Effect added.", schema: setEffectSchema })
  @ApiBadRequestResponse({ description: "Invalid body.", schema: errorResponseSchema })
  @ApiNotFoundResponse({ description: "Set or item not found.", schema: errorResponseSchema })
  @ApiConflictResponse({
    description:
      `The set already holds ${MAX_EFFECTS_PER_SET} effects, the most it can. Or: ` +
      WRITE_CONFLICT_RESPONSE.description,
    schema: errorResponseSchema,
  })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  async createEffect(
    @Param(setIdParam) params: { setId: string },
    @Body(createEffectBody) body: CreateSetEffectInput,
    @Req() request: FastifyRequest,
  ) {
    const { workspaceId } = await this.requireWorkspace(request);
    return this.translate(() => this.effects.createEffect(workspaceId, params.setId, body));
  }

  @Patch("/:setId/effects/:effectId")
  @ApiOperation({
    summary: "Change an effect",
    description:
      "Moves, resizes or adjusts a clip, or moves it onto another item of the " +
      "same set. `params` replaces the parameters whole and must be those of the " +
      "effect's own kind. The kind cannot be changed: delete the effect and add " +
      "another.",
  })
  @ApiParam({ name: "setId", type: "string", description: "Set UUID." })
  @ApiParam({ name: "effectId", type: "string", description: "Effect UUID." })
  @ApiBody({ description: "Fields to change.", schema: updateSetEffectSchema })
  @ApiOkResponse({ description: "Updated effect.", schema: setEffectSchema })
  @ApiBadRequestResponse({
    description: "Invalid body, or parameters of a different kind.",
    schema: errorResponseSchema,
  })
  @ApiNotFoundResponse({ description: "Set, effect or item not found.", schema: errorResponseSchema })
  @ApiConflictResponse(WRITE_CONFLICT_RESPONSE)
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  async updateEffect(
    @Param(effectIdParam) params: { setId: string; effectId: string },
    @Body(updateEffectBody) body: UpdateSetEffectInput,
    @Req() request: FastifyRequest,
  ) {
    const { workspaceId } = await this.requireWorkspace(request);
    return this.translate(() =>
      this.effects.updateEffect(workspaceId, params.setId, params.effectId, body),
    );
  }

  @Delete("/:setId/effects/:effectId")
  @HttpCode(204)
  @ApiOperation({
    summary: "Remove an effect",
    description: "Removes one clip. The track it was laid over is untouched.",
  })
  @ApiParam({ name: "setId", type: "string", description: "Set UUID." })
  @ApiParam({ name: "effectId", type: "string", description: "Effect UUID." })
  @ApiNoContentResponse({ description: "Effect removed." })
  @ApiNotFoundResponse({ description: "Set or effect not found.", schema: errorResponseSchema })
  @ApiConflictResponse(WRITE_CONFLICT_RESPONSE)
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  async deleteEffect(
    @Param(effectIdParam) params: { setId: string; effectId: string },
    @Req() request: FastifyRequest,
  ) {
    const { workspaceId } = await this.requireWorkspace(request);
    await this.translate(() =>
      this.effects.deleteEffect(workspaceId, params.setId, params.effectId),
    );
  }

  // --- Error translation ----------------------------------------------------

  private async translate<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (
        error instanceof SetNotFoundError ||
        error instanceof SetItemNotFoundError ||
        error instanceof SetEffectNotFoundError
      ) {
        // 404 rather than 403 for cross-workspace ids, so the status code is
        // not an existence oracle.
        throw new NotFoundException(error.message);
      }
      if (error instanceof SetEffectParamsMismatchError) {
        throw new BadRequestException(error.message);
      }
      if (error instanceof SetEffectLimitError) {
        // 409, as for a publish the set is not in a state to take: the request
        // is well formed, and removing an effect makes it succeed.
        throw new ConflictException(error.message);
      }
      if (isWriteConflict(error)) throw new ConflictException(WRITE_CONFLICT_MESSAGE);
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
