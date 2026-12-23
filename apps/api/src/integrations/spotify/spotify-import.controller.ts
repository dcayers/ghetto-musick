import {
  Controller,
  Post,
  Body,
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
  ApiCreatedResponse,
  ApiBadRequestResponse,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiConflictResponse,
  ApiResponse,
  ApiSecurity,
  ApiBody,
} from "@riktajs/swagger";
import {
  startSpotifyPlaylistImportSchema,
  spotifyImportResultSchema,
  errorResponseSchema,
  validator,
  type StartSpotifyPlaylistImportInput,
} from "@flowgraph/contracts";
import type { SpotifyImportService } from "./spotify-import.service.js";
import { spotifyHttpFailure } from "./spotify-http-errors.js";
import {
  UnauthenticatedError,
  NoWorkspaceError,
  type WorkspaceContext,
  type WorkspaceContextService,
} from "../../auth/workspace-context.js";
import { SPOTIFY_IMPORT_SERVICE, WORKSPACE_CONTEXT } from "../../tokens.js";

// Pre-widened so the decorator positions stay shallow (TS2589 with Zod 4).
const playlistImportBody = validator(startSpotifyPlaylistImportSchema);

const IMPORT_DESCRIPTION =
  "Brings each Spotify track in as a streaming track: title, artist, album " +
  "and length. Spotify supplies no tempo or key. Idempotent: a track is " +
  "matched on its Spotify id, which is the id the Serato import stores for " +
  "a streaming entry, so a track either import has seen is updated, never " +
  "duplicated. An existing track only has empty fields filled; its tempo, " +
  "key, energy and tags are never touched. Local files, podcast episodes " +
  "and tracks Spotify has withdrawn are counted and left out.";

/**
 * Spotify import HTTP surface — plan §8.6, §13.4.
 *
 * Under `/v1/imports` beside the Serato import, because the runs they write
 * share one history (`GET /v1/imports`). A separate class from
 * `ImportController` because it has different collaborators, and so that the
 * two imports can change without touching each other's file.
 */
@Controller("/v1/imports")
@ApiTags("Imports")
@ApiSecurity("sessionCookie")
export class SpotifyImportController {
  @Autowired(SPOTIFY_IMPORT_SERVICE)
  private readonly imports!: SpotifyImportService;

  @Autowired(WORKSPACE_CONTEXT)
  private readonly workspaces!: WorkspaceContextService;

  @Post("/spotify-playlist")
  @HttpCode(201)
  @ApiOperation({ summary: "Import a Spotify playlist", description: IMPORT_DESCRIPTION })
  @ApiBody({ description: "The playlist to import.", schema: startSpotifyPlaylistImportSchema })
  @ApiCreatedResponse({ description: "Completed import.", schema: spotifyImportResultSchema })
  @ApiBadRequestResponse({ description: "Invalid body.", schema: errorResponseSchema })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  @ApiNotFoundResponse({
    description: "No such playlist, or not readable from the connected account.",
    schema: errorResponseSchema,
  })
  @ApiConflictResponse({
    description: "Spotify is not connected, or has to be connected again.",
    schema: errorResponseSchema,
  })
  @ApiResponse({ status: 502, description: "Spotify failed.", schema: errorResponseSchema })
  @ApiResponse({
    status: 503,
    description: "Not configured, or Spotify is limiting requests.",
    schema: errorResponseSchema,
  })
  async importPlaylist(
    @Body(playlistImportBody) body: StartSpotifyPlaylistImportInput,
    @Req() request: FastifyRequest,
  ) {
    const { workspaceId } = await this.requireWorkspace(request);
    return this.translate(() => this.imports.importPlaylist(workspaceId, body.playlistId));
  }

  @Post("/spotify-saved-tracks")
  @HttpCode(201)
  @ApiOperation({
    summary: "Import the Spotify account's saved tracks",
    description: `The account's Liked Songs. ${IMPORT_DESCRIPTION}`,
  })
  @ApiCreatedResponse({ description: "Completed import.", schema: spotifyImportResultSchema })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  @ApiConflictResponse({
    description: "Spotify is not connected, or has to be connected again.",
    schema: errorResponseSchema,
  })
  @ApiResponse({ status: 502, description: "Spotify failed.", schema: errorResponseSchema })
  @ApiResponse({
    status: 503,
    description: "Not configured, or Spotify is limiting requests.",
    schema: errorResponseSchema,
  })
  async importSavedTracks(@Req() request: FastifyRequest) {
    const { workspaceId } = await this.requireWorkspace(request);
    return this.translate(() => this.imports.importSavedTracks(workspaceId));
  }

  private async translate<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      const failure = spotifyHttpFailure(error);
      if (failure !== null) throw new HttpException(failure.message, failure.status);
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
