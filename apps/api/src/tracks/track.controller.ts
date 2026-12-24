import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  Req,
  Res,
  Autowired,
  HttpCode,
  HttpException,
  NotFoundException,
  UnauthorizedException,
  ForbiddenException,
  // Rikta re-exports Fastify's types. Importing from "fastify" directly would
  // require adding it as a dependency, which ADR-0002 rule 7 forbids — Rikta
  // runs its own bundled copy, so an app-level pin has no effect anyway.
  type FastifyRequest,
  type FastifyReply,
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
  ApiResponse,
  ApiSecurity,
  ApiBody,
  ApiQuery,
  ApiParam,
} from "@riktajs/swagger";
import {
  createTrackSchema,
  updateTrackSchema,
  listTracksQuerySchema,
  trackIdParamSchema,
  trackSchema,
  trackPageSchema,
  trackAnalysisSchema,
  errorResponseSchema,
  validator,
  type CreateTrackInput,
  type UpdateTrackInput,
  type ListTracksQuery,
} from "@flowgraph/contracts";
import { TrackNotFoundError, type TrackService } from "./track.service.js";
import {
  AudioRangeError,
  TrackAudioUnavailableError,
  type TrackAudioService,
} from "./track-audio.js";
import {
  UnauthenticatedError,
  NoWorkspaceError,
  type WorkspaceContext,
  type WorkspaceContextService,
} from "../auth/workspace-context.js";
import { TRACK_AUDIO_SERVICE, TRACK_SERVICE, WORKSPACE_CONTEXT } from "../tokens.js";

// Pre-widened at module scope so the decorator positions below stay shallow —
// see `validator` for why (TS2589 with Zod 4 + Rikta's generic overloads).
const bodySchema = validator(createTrackSchema);
const updateBodySchema = validator(updateTrackSchema);
const querySchema = validator(listTracksQuerySchema);
const paramSchema = validator(trackIdParamSchema);

/**
 * Track HTTP surface — plan §8.2.
 *
 * One of only two places allowed to import `@riktajs/*` (ADR-0002 rule 2).
 * Its entire job is translating HTTP into service calls and domain errors
 * into HTTP status codes.
 *
 * Workspace scope comes from the session (§8, §16.2) — never from a
 * client-supplied value. The `x-workspace-id` header this replaced let any
 * caller name any workspace.
 */
@Controller("/v1/tracks")
@ApiTags("Tracks")
@ApiSecurity("sessionCookie")
export class TrackController {
  @Autowired(TRACK_SERVICE)
  private readonly tracks!: TrackService;

  @Autowired(TRACK_AUDIO_SERVICE)
  private readonly trackAudio!: TrackAudioService;

  @Autowired(WORKSPACE_CONTEXT)
  private readonly workspaces!: WorkspaceContextService;

  @Post()
  @HttpCode(201)
  @ApiOperation({
    summary: "Create a track",
    description:
      "Creates a track in the caller's workspace. The workspace is derived " +
      "from the session; it cannot be supplied by the client.",
  })
  @ApiBody({ description: "Track to create.", schema: createTrackSchema })
  @ApiCreatedResponse({ description: "Track created.", schema: trackSchema })
  @ApiBadRequestResponse({
    description: "Request body failed validation.",
    schema: errorResponseSchema,
  })
  @ApiUnauthorizedResponse({
    description: "No valid session cookie.",
    schema: errorResponseSchema,
  })
  @ApiForbiddenResponse({
    description: "Authenticated, but the account has no workspace.",
    schema: errorResponseSchema,
  })
  async create(@Body(bodySchema) body: CreateTrackInput, @Req() request: FastifyRequest) {
    const { workspaceId } = await this.requireWorkspace(request);
    return this.tracks.create(workspaceId, body);
  }

  @Get()
  @ApiOperation({
    summary: "List tracks",
    description:
      "Cursor-paginated over (createdAt DESC, id DESC). Pass the previous " +
      "response's `nextCursor` to fetch the following page; a null cursor " +
      "means the last page.",
  })
  @ApiQuery({ name: "query", required: false, type: "string", description: "Case-insensitive match on title or artist." })
  @ApiQuery({ name: "bpmMin", required: false, type: "number", description: "Lower bound on BPM (inclusive)." })
  @ApiQuery({ name: "bpmMax", required: false, type: "number", description: "Upper bound on BPM (inclusive)." })
  @ApiQuery({ name: "cursor", required: false, type: "string", description: "Opaque cursor from a previous response." })
  @ApiQuery({ name: "limit", required: false, type: "integer", description: "Page size, 1-100. Defaults to 50." })
  @ApiOkResponse({ description: "A page of tracks.", schema: trackPageSchema })
  @ApiBadRequestResponse({
    description: "Query parameters failed validation.",
    schema: errorResponseSchema,
  })
  @ApiUnauthorizedResponse({
    description: "No valid session cookie.",
    schema: errorResponseSchema,
  })
  @ApiForbiddenResponse({
    description: "Authenticated, but the account has no workspace.",
    schema: errorResponseSchema,
  })
  async list(@Query(querySchema) query: ListTracksQuery, @Req() request: FastifyRequest) {
    const { workspaceId } = await this.requireWorkspace(request);
    return this.tracks.list(workspaceId, query);
  }

  @Get("/:trackId")
  @ApiOperation({
    summary: "Get a track by id",
    description:
      "Returns 404 rather than 403 for a track in another workspace — a " +
      "distinct status would confirm the row exists and turn the response " +
      "code into a cross-workspace existence oracle.",
  })
  @ApiParam({ name: "trackId", type: "string", description: "Track UUID." })
  @ApiOkResponse({ description: "The track.", schema: trackSchema })
  @ApiNotFoundResponse({
    description: "No such track in the caller's workspace.",
    schema: errorResponseSchema,
  })
  @ApiBadRequestResponse({
    description: "Malformed track id.",
    schema: errorResponseSchema,
  })
  @ApiUnauthorizedResponse({
    description: "No valid session cookie.",
    schema: errorResponseSchema,
  })
  @ApiForbiddenResponse({
    description: "Authenticated, but the account has no workspace.",
    schema: errorResponseSchema,
  })
  async getById(
    @Param(paramSchema) params: { trackId: string },
    @Req() request: FastifyRequest,
  ) {
    const { workspaceId } = await this.requireWorkspace(request);

    try {
      return await this.tracks.getById(workspaceId, params.trackId);
    } catch (error) {
      if (error instanceof TrackNotFoundError) {
        // Deliberately 404, not 403: a track in another workspace must be
        // indistinguishable from one that does not exist, or the response
        // code itself becomes a cross-workspace existence oracle.
        throw new NotFoundException(`Track ${params.trackId} not found`);
      }
      throw error;
    }
  }

  @Get("/:trackId/analysis")
  @ApiOperation({
    summary: "Get a track's beat grid and cue points",
    description:
      "What the Serato import read from inside the track's audio file: the " +
      "beat grid, as marker positions in milliseconds with the tempo from " +
      "each, and the hot cues, with their pad, colour, name and — when there " +
      "is a grid — bar and beat. `status` says what was found: `analysed`, " +
      "`not_analysed` (Serato has not written to the file), `unsupported` " +
      "(a container FlowGraph does not read yet), `unreadable`, or `not_read` " +
      "for a track whose file has never been looked inside, which includes " +
      "every streaming track. Only `analysed` carries a grid or cues. Read " +
      "from what the import stored; this opens no file.",
  })
  @ApiParam({ name: "trackId", type: "string", description: "Track UUID." })
  @ApiOkResponse({ description: "The track's analysis.", schema: trackAnalysisSchema })
  @ApiNotFoundResponse({
    description: "No such track in the caller's workspace.",
    schema: errorResponseSchema,
  })
  @ApiBadRequestResponse({
    description: "Malformed track id.",
    schema: errorResponseSchema,
  })
  @ApiUnauthorizedResponse({
    description: "No valid session cookie.",
    schema: errorResponseSchema,
  })
  @ApiForbiddenResponse({
    description: "Authenticated, but the account has no workspace.",
    schema: errorResponseSchema,
  })
  async analysis(
    @Param(paramSchema) params: { trackId: string },
    @Req() request: FastifyRequest,
  ) {
    const { workspaceId } = await this.requireWorkspace(request);

    try {
      return await this.tracks.getAnalysis(workspaceId, params.trackId);
    } catch (error) {
      if (error instanceof TrackNotFoundError) {
        // 404, not 403, for the reason `getById` gives.
        throw new NotFoundException(`Track ${params.trackId} not found`);
      }
      throw error;
    }
  }

  @Get("/:trackId/audio")
  @ApiOperation({
    summary: "Stream a track's audio",
    description:
      "Sends the track's local audio file, for the workspace's own player. " +
      "Honours a single `Range: bytes=` request with a 206, which is what " +
      "lets a media element seek. Only a track imported with a local file " +
      "has audio: a streaming entry, a file that is not on this computer " +
      "right now, and a track in another workspace all answer 404.",
  })
  @ApiParam({ name: "trackId", type: "string", description: "Track UUID." })
  @ApiOkResponse({ description: "The whole file, as audio bytes." })
  @ApiResponse({ status: 206, description: "The requested byte range of the file." })
  @ApiNotFoundResponse({
    description: "No such track in the caller's workspace, or no audio for it.",
    schema: errorResponseSchema,
  })
  @ApiResponse({
    status: 416,
    description: "The range starts past the end of the file.",
    schema: errorResponseSchema,
  })
  @ApiBadRequestResponse({
    description: "Malformed track id.",
    schema: errorResponseSchema,
  })
  @ApiUnauthorizedResponse({
    description: "No valid session cookie.",
    schema: errorResponseSchema,
  })
  @ApiForbiddenResponse({
    description: "Authenticated, but the account has no workspace.",
    schema: errorResponseSchema,
  })
  async audio(
    @Param(paramSchema) params: { trackId: string },
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    const { workspaceId } = await this.requireWorkspace(request);
    const range = request.headers.range;

    try {
      const audio = await this.trackAudio.open(workspaceId, params.trackId, range);

      reply
        .status(audio.partial ? 206 : 200)
        .header("content-type", audio.contentType)
        .header("content-length", audio.end - audio.start + 1)
        .header("accept-ranges", "bytes")
        .header("last-modified", audio.modifiedAt.toUTCString())
        // The DJ's own file, sent to the DJ: never a shared cache's to keep.
        .header("cache-control", "private, max-age=0, must-revalidate");
      if (audio.partial) {
        reply.header("content-range", `bytes ${audio.start}-${audio.end}/${audio.sizeBytes}`);
      }
      return await reply.send(audio.body);
    } catch (error) {
      if (error instanceof TrackNotFoundError) {
        // 404, not 403, for the reason `getById` gives.
        throw new NotFoundException(`Track ${params.trackId} not found`);
      }
      if (error instanceof TrackAudioUnavailableError) {
        // Also 404: the caller already knows the track is theirs, so saying
        // why there is no audio discloses nothing.
        throw new NotFoundException(error.message);
      }
      if (error instanceof AudioRangeError) {
        reply.header("content-range", `bytes */${error.sizeBytes}`);
        throw new HttpException(error.message, 416);
      }
      throw error;
    }
  }

  @Patch("/:trackId")
  @ApiOperation({
    summary: "Set a track's energy, tempo, key or first beat",
    description:
      "Sets what the caller knows about a track: an energy rating from 1 " +
      "(lowest) to 5 (peak), its tempo in BPM with at most two decimals, its " +
      "key in Camelot notation, and the first beat of a bar, in seconds from " +
      "the start of its audio and kept to the millisecond. A field " +
      "left out stays as it is; at least one is required. A tempo or key set " +
      "here outranks an imported one and no import replaces it. Null clears a " +
      "field: a tempo or key goes back to what the last import said, or to " +
      "unknown. The rest of a track's metadata comes from Serato and is " +
      "overwritten by a re-import. Stored transition scores are snapshots and " +
      "are not recomputed.",
  })
  @ApiParam({ name: "trackId", type: "string", description: "Track UUID." })
  @ApiBody({ description: "The fields to change, null to clear one.", schema: updateTrackSchema })
  @ApiOkResponse({ description: "The track as it is now.", schema: trackSchema })
  @ApiBadRequestResponse({
    description: "Malformed track id, no field to change, or a value out of range.",
    schema: errorResponseSchema,
  })
  @ApiNotFoundResponse({
    description: "No such track in the caller's workspace.",
    schema: errorResponseSchema,
  })
  @ApiUnauthorizedResponse({
    description: "No valid session cookie.",
    schema: errorResponseSchema,
  })
  @ApiForbiddenResponse({
    description: "Authenticated, but the account has no workspace.",
    schema: errorResponseSchema,
  })
  async update(
    @Param(paramSchema) params: { trackId: string },
    @Body(updateBodySchema) body: UpdateTrackInput,
    @Req() request: FastifyRequest,
  ) {
    const { workspaceId } = await this.requireWorkspace(request);

    try {
      return await this.tracks.update(workspaceId, params.trackId, body);
    } catch (error) {
      if (error instanceof TrackNotFoundError) {
        // 404, not 403, for the reason `getById` gives: another workspace's
        // track must look exactly like one that does not exist.
        throw new NotFoundException(`Track ${params.trackId} not found`);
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
