import {
  Controller,
  Post,
  Body,
  Req,
  Autowired,
  HttpCode,
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
  ForbiddenException,
  InternalServerErrorException,
  type FastifyRequest,
} from "@riktajs/core";
import {
  ApiTags,
  ApiOperation,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiBadRequestResponse,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiConflictResponse,
  ApiInternalServerErrorResponse,
  ApiSecurity,
  ApiBody,
} from "@riktajs/swagger";
import {
  crateExportPreviewRequestSchema,
  crateExportPreviewSchema,
  crateExportRequestSchema,
  crateExportResultSchema,
  errorResponseSchema,
  validator,
  type CrateExportPreviewRequest,
  type CrateExportRequest,
} from "@flowgraph/contracts";
import {
  CrateRootNotFoundError,
  InvalidCrateNameError,
  NothingToExportError,
  StalePreviewError,
  type ExportService,
} from "./export.service.js";
import {
  CrateNameTakenError,
  CrateTargetUnavailableError,
  CrateWriteFailedError,
} from "./crate-target.js";
import { SetNotFoundError } from "../sets/set.service.js";
import { SetVersionNotFoundError } from "../sets/set-version.service.js";
import {
  UnauthenticatedError,
  NoWorkspaceError,
  type WorkspaceContext,
  type WorkspaceContextService,
} from "../auth/workspace-context.js";
import { EXPORT_SERVICE, WORKSPACE_CONTEXT } from "../tokens.js";

// Pre-widened so the decorator positions stay shallow (TS2589 with Zod 4).
const previewBody = validator(crateExportPreviewRequestSchema);
const exportBody = validator(crateExportRequestSchema);

/**
 * Export HTTP surface — plan §8.7, §12.3 S2.
 *
 * The only routes in the API that write to a Serato library, and they can
 * only create a new `.crate` file (ADR-0010). Preview first, then export with
 * the preview's token; see `@flowgraph/contracts`' export module for why.
 */
@Controller("/v1/exports")
@ApiTags("Exports")
@ApiSecurity("sessionCookie")
export class ExportController {
  @Autowired(EXPORT_SERVICE)
  private readonly exports!: ExportService;

  @Autowired(WORKSPACE_CONTEXT)
  private readonly workspaces!: WorkspaceContextService;

  @Post("/serato-crate/preview")
  @HttpCode(200)
  @ApiOperation({
    summary: "Preview a set as a Serato crate",
    description:
      "Writes nothing. Lists every set item with whether it goes into the " +
      "crate and why not, where the crate will be written, and whether the " +
      "name is taken. Give `versionNumber` to preview a published version " +
      "in its frozen order instead of the live set. The returned " +
      "`previewToken` is required to export.",
  })
  @ApiBody({
    description: "The set, optionally a published version of it, a name and a library.",
    schema: crateExportPreviewRequestSchema,
  })
  @ApiOkResponse({ description: "What the export would write.", schema: crateExportPreviewSchema })
  @ApiBadRequestResponse({ description: "Invalid body or unusable name.", schema: errorResponseSchema })
  @ApiNotFoundResponse({
    description: "No such set or version, or no known Serato library.",
    schema: errorResponseSchema,
  })
  @ApiConflictResponse({ description: "The library has no Subcrates folder.", schema: errorResponseSchema })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  async preview(
    @Body(previewBody) body: CrateExportPreviewRequest,
    @Req() request: FastifyRequest,
  ) {
    const { workspaceId } = await this.requireWorkspace(request);
    try {
      return await this.exports.previewCrate(workspaceId, body);
    } catch (error) {
      throw translate(error);
    }
  }

  @Post("/serato-crate")
  @HttpCode(201)
  @ApiOperation({
    summary: "Export a set as a new Serato crate",
    description:
      "Creates `Subcrates/<name>.crate` from the live set, or from the " +
      "published version named by `versionNumber`, and never overwrites one. " +
      "Refused unless `previewToken` still matches what would be written now. The file is " +
      "read back and parsed before success is reported; a crate that does " +
      "not verify is removed.",
  })
  @ApiBody({ description: "The previewed export.", schema: crateExportRequestSchema })
  @ApiCreatedResponse({ description: "The crate that was written.", schema: crateExportResultSchema })
  @ApiBadRequestResponse({ description: "Invalid body or unusable name.", schema: errorResponseSchema })
  @ApiNotFoundResponse({
    description: "No such set or version, or no known Serato library.",
    schema: errorResponseSchema,
  })
  @ApiConflictResponse({
    description:
      "The name is taken, the preview is stale, the set has nothing to export, " +
      "or the library has no Subcrates folder.",
    schema: errorResponseSchema,
  })
  @ApiInternalServerErrorResponse({
    description: "The write failed or did not verify. Nothing was left behind.",
    schema: errorResponseSchema,
  })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  async exportCrate(
    @Body(exportBody) body: CrateExportRequest,
    @Req() request: FastifyRequest,
  ) {
    const { workspaceId } = await this.requireWorkspace(request);
    try {
      return await this.exports.exportCrate(workspaceId, body);
    } catch (error) {
      throw translate(error);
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

function translate(error: unknown): unknown {
  if (
    error instanceof SetNotFoundError ||
    error instanceof SetVersionNotFoundError ||
    error instanceof CrateRootNotFoundError
  ) {
    return new NotFoundException(error.message);
  }
  if (error instanceof InvalidCrateNameError) return new BadRequestException(error.message);
  if (
    error instanceof CrateNameTakenError ||
    error instanceof StalePreviewError ||
    error instanceof NothingToExportError ||
    error instanceof CrateTargetUnavailableError
  ) {
    return new ConflictException(error.message);
  }
  if (error instanceof CrateWriteFailedError) {
    return new InternalServerErrorException(error.message);
  }
  return error;
}
