import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Req,
  Autowired,
  HttpCode,
  NotFoundException,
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
  ApiConflictResponse,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiSecurity,
  ApiParam,
  ApiBody,
  ApiBadRequestResponse,
} from "@riktajs/swagger";
import {
  publishSetSchema,
  setIdParamSchema,
  setVersionNumberParamSchema,
  setVersionDetailSchema,
  setVersionListSchema,
  errorResponseSchema,
  validator,
  type PublishSetInput,
} from "@flowgraph/contracts";
import { SetNotFoundError } from "./set.service.js";
import {
  PublishRevisionConflictError,
  SetUnchangedSincePublishError,
  SetVersionNotFoundError,
  type SetVersionService,
} from "./set-version.service.js";
import { WRITE_CONFLICT_MESSAGE, WRITE_CONFLICT_RESPONSE, isWriteConflict } from "./write-conflict.js";
import {
  UnauthenticatedError,
  NoWorkspaceError,
  type WorkspaceContext,
  type WorkspaceContextService,
} from "../auth/workspace-context.js";
import { SET_VERSION_SERVICE, WORKSPACE_CONTEXT } from "../tokens.js";

// Pre-widened so the decorator positions stay shallow (TS2589 with Zod 4).
const setIdParam = validator(setIdParamSchema);
const publishBody = validator(publishSetSchema);
const versionParam = validator(setVersionNumberParamSchema);

/**
 * Publish and version history — the `publish` and `versions` routes of §8.5.
 *
 * Its own controller rather than more methods on `SetController`: snapshots
 * have their own service, repository and invariants (they never change), and
 * the live-set controller is busy enough. Both mount under `/v1/sets`.
 *
 * `POST /validate` from §8.5 is not here. The same validation runs on every
 * publish and is returned with the snapshot; a separate dry-run endpoint can
 * come when something needs to validate without publishing.
 */
@Controller("/v1/sets")
@ApiTags("Sets")
@ApiSecurity("sessionCookie")
export class SetVersionController {
  @Autowired(SET_VERSION_SERVICE)
  private readonly versions!: SetVersionService;

  @Autowired(WORKSPACE_CONTEXT)
  private readonly workspaces!: WorkspaceContextService;

  @Post("/:setId/publish")
  @HttpCode(201)
  @ApiOperation({
    summary: "Publish the set as an immutable snapshot",
    description:
      "Freezes the running order, each track's metadata, the transition " +
      "chosen between each adjacent pair, the effects on each track, and the " +
      "deterministic validation (algorithm-versioned) as the set's next " +
      "version. Later edits to the set or its tracks never change a published " +
      "version. Validation is advisory: a set with warnings or errors still " +
      "publishes, and the issues are recorded with it.",
  })
  @ApiParam({ name: "setId", type: "string", description: "Set UUID." })
  @ApiBody({ description: "Publish options; `{}` publishes the set as it stands.", schema: publishSetSchema })
  @ApiCreatedResponse({ description: "Version published.", schema: setVersionDetailSchema })
  @ApiBadRequestResponse({ description: "Invalid body.", schema: errorResponseSchema })
  @ApiNotFoundResponse({ description: "No such set.", schema: errorResponseSchema })
  @ApiConflictResponse({
    description:
      "The set is identical to its latest published version, or it is no " +
      "longer at `expectedRevision`. Or: " +
      WRITE_CONFLICT_RESPONSE.description,
    schema: errorResponseSchema,
  })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  async publish(
    @Param(setIdParam) params: { setId: string },
    @Body(publishBody) body: PublishSetInput,
    @Req() request: FastifyRequest,
  ) {
    const { workspaceId } = await this.requireWorkspace(request);
    return this.translate(() => this.versions.publish(workspaceId, params.setId, body));
  }

  @Get("/:setId/versions")
  @ApiOperation({
    summary: "List published versions",
    description: "The set's published snapshots, newest first, without their contents.",
  })
  @ApiParam({ name: "setId", type: "string", description: "Set UUID." })
  @ApiOkResponse({ description: "Versions.", schema: setVersionListSchema })
  @ApiNotFoundResponse({ description: "No such set.", schema: errorResponseSchema })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  async listVersions(
    @Param(setIdParam) params: { setId: string },
    @Req() request: FastifyRequest,
  ) {
    const { workspaceId } = await this.requireWorkspace(request);
    return this.translate(async () => ({
      items: await this.versions.listVersions(workspaceId, params.setId),
    }));
  }

  @Get("/:setId/versions/:number")
  @ApiOperation({
    summary: "Get a published version",
    description:
      "One snapshot in full: its items, transitions, effects and validation, " +
      "exactly as published. `effects` is null on a version published before " +
      "effects were recorded, which is not the same as having none.",
  })
  @ApiParam({ name: "setId", type: "string", description: "Set UUID." })
  @ApiParam({ name: "number", type: "integer", description: "Version number, from 1." })
  @ApiOkResponse({ description: "Version detail.", schema: setVersionDetailSchema })
  @ApiNotFoundResponse({ description: "No such set or version.", schema: errorResponseSchema })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  async getVersion(
    @Param(versionParam) params: { setId: string; number: number },
    @Req() request: FastifyRequest,
  ) {
    const { workspaceId } = await this.requireWorkspace(request);
    return this.translate(() =>
      this.versions.getVersion(workspaceId, params.setId, params.number),
    );
  }

  // --- Error translation ----------------------------------------------------

  private async translate<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof SetNotFoundError || error instanceof SetVersionNotFoundError) {
        // 404 rather than 403 for cross-workspace ids, so the status code is
        // not an existence oracle.
        throw new NotFoundException(error.message);
      }
      if (
        error instanceof SetUnchangedSincePublishError ||
        error instanceof PublishRevisionConflictError
      ) {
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
