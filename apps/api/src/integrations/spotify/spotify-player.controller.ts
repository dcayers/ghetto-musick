import {
  Controller,
  Get,
  Put,
  Body,
  Query,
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
  ApiNoContentResponse,
  ApiBadRequestResponse,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiConflictResponse,
  ApiResponse,
  ApiSecurity,
  ApiBody,
  ApiQuery,
} from "@riktajs/swagger";
import {
  listSpotifyDevicesQuerySchema,
  spotifyDeviceListSchema,
  spotifyPlayerConflictSchema,
  spotifyPlayerUnavailableSchema,
  spotifyPlayerStateSchema,
  startSpotifyPlaybackSchema,
  spotifyPlaybackStartedSchema,
  errorResponseSchema,
  validator,
  type ListSpotifyDevicesQuery,
  type StartSpotifyPlaybackInput,
} from "@flowgraph/contracts";
import type { SpotifyPlaybackService } from "./spotify-playback.service.js";
import { spotifyHttpFailure } from "./spotify-http-errors.js";
import {
  UnauthenticatedError,
  NoWorkspaceError,
  type WorkspaceContext,
  type WorkspaceContextService,
} from "../../auth/workspace-context.js";
import { SPOTIFY_PLAYBACK_SERVICE, WORKSPACE_CONTEXT } from "../../tokens.js";

// Pre-widened so the decorator positions stay shallow (TS2589 with Zod 4).
const playBody = validator(startSpotifyPlaybackSchema);
const devicesQuery = validator(listSpotifyDevicesQuerySchema);

const CONNECTION_CONFLICT =
  "Spotify is not connected, has to be connected again, or was connected " +
  "without permission to control playback.";

const UNAVAILABLE =
  "Not configured, or Spotify is limiting requests. Then " +
  "`details.retryAfterSeconds` is how long it said to wait, and until then " +
  "reads are answered with this and Spotify is not asked.";

/**
 * Spotify playback HTTP surface — ADR-0014.
 *
 * What is playing, which devices are open, play this track, pause. Each is
 * passed to the connected account's own Spotify, which does the playing on
 * one of its devices. No audio and no Spotify token goes to the caller.
 *
 * PUT, as Spotify's own player endpoints are: playing the same track from
 * the same position twice leaves the same thing playing, and so does pausing
 * twice.
 */
@Controller("/v1/integrations/spotify/player")
@ApiTags("Spotify")
@ApiSecurity("sessionCookie")
export class SpotifyPlayerController {
  @Autowired(SPOTIFY_PLAYBACK_SERVICE)
  private readonly playback!: SpotifyPlaybackService;

  @Autowired(WORKSPACE_CONTEXT)
  private readonly workspaces!: WorkspaceContextService;

  @Get()
  @ApiOperation({
    summary: "Get what Spotify is playing",
    description:
      "The connected account's playback as Spotify reports it now: the " +
      "device, whether it is playing, how far in, and the track with its " +
      "cover art and a link to it on Spotify. Read live; nothing is stored. " +
      "`device` is null when the account has no Spotify open anywhere.",
  })
  @ApiOkResponse({ description: "Playback state.", schema: spotifyPlayerStateSchema })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  @ApiConflictResponse({ description: CONNECTION_CONFLICT, schema: spotifyPlayerConflictSchema })
  @ApiResponse({ status: 502, description: "Spotify failed.", schema: errorResponseSchema })
  @ApiResponse({
    status: 503,
    description: UNAVAILABLE,
    schema: spotifyPlayerUnavailableSchema,
  })
  async state(@Req() request: FastifyRequest) {
    const { workspaceId } = await this.requireWorkspace(request);
    return this.translate(() => this.playback.state(workspaceId));
  }

  @Get("/devices")
  @ApiOperation({
    summary: "List the devices Spotify is open on",
    description:
      "Every device Spotify lists for the connected account now, with " +
      "whether it is active and whether it takes commands from other apps. " +
      "`ref` is what to send with Play to choose one; it is FlowGraph's own " +
      "name for the device, not Spotify's id. `defaultRef` is where Play " +
      "goes when none is chosen. Read live, or a few seconds ago for " +
      "somebody else in the workspace; nothing is stored. An empty " +
      "list does not prove that no Spotify is open: it is also what an app " +
      "signed in to another account looks like, and Spotify leaves some " +
      "device models out.",
  })
  @ApiQuery({ name: "fresh", required: false, type: "boolean", description: "Ask Spotify in any case. Defaults to false." })
  @ApiOkResponse({ description: "The open devices.", schema: spotifyDeviceListSchema })
  @ApiBadRequestResponse({ description: "Invalid query.", schema: errorResponseSchema })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  @ApiConflictResponse({ description: CONNECTION_CONFLICT, schema: spotifyPlayerConflictSchema })
  @ApiResponse({ status: 502, description: "Spotify failed.", schema: errorResponseSchema })
  @ApiResponse({
    status: 503,
    description: UNAVAILABLE,
    schema: spotifyPlayerUnavailableSchema,
  })
  async devices(
    @Query(devicesQuery) { fresh }: ListSpotifyDevicesQuery,
    @Req() request: FastifyRequest,
  ) {
    const { workspaceId } = await this.requireWorkspace(request);
    return this.translate(() => this.playback.devices(workspaceId, fresh));
  }

  @Put("/play")
  @HttpCode(200)
  @ApiOperation({
    summary: "Play a track on Spotify",
    description:
      "Plays one of the workspace's tracks, from a position, on the " +
      "connected account's Spotify, replacing whatever it was playing. The " +
      "track is named by its FlowGraph id and must be one Spotify has: a " +
      "Spotify import, or a Serato streaming entry from Spotify. Plays on " +
      "the device named by `deviceRef` and on no other, unless " +
      "`mayGoElsewhere` is set and that one has gone. Without a device, a " +
      "press plays on the account's active one, or failing that on a " +
      "computer it has Spotify open on. A start that nobody pressed plays on " +
      "the only computer that is open while no other device is active, or is " +
      "refused with `device-not-chosen`. Spotify allows this only for " +
      "Premium accounts.",
  })
  @ApiBody({ description: "The track, where in it to start, and on which device.", schema: startSpotifyPlaybackSchema })
  @ApiOkResponse({
    description: "Started. Says which Spotify track, and on which device.",
    schema: spotifyPlaybackStartedSchema,
  })
  @ApiBadRequestResponse({ description: "Invalid body.", schema: errorResponseSchema })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  @ApiNotFoundResponse({
    description: "No such track in this workspace.",
    schema: errorResponseSchema,
  })
  @ApiConflictResponse({
    description:
      `${CONNECTION_CONFLICT} Also: the track is not a Spotify track, Spotify ` +
      "no longer has it, the account is not on Premium, or there is no " +
      "device to play on. The message says which. For a device, `code` does " +
      "too, and `details.devices` is what Spotify listed.",
    schema: spotifyPlayerConflictSchema,
  })
  @ApiResponse({ status: 502, description: "Spotify failed.", schema: errorResponseSchema })
  @ApiResponse({
    status: 503,
    description: UNAVAILABLE,
    schema: spotifyPlayerUnavailableSchema,
  })
  async play(
    @Body(playBody) body: StartSpotifyPlaybackInput,
    @Req() request: FastifyRequest,
  ) {
    const { workspaceId } = await this.requireWorkspace(request);
    return this.translate(() => this.playback.play(workspaceId, body));
  }

  @Put("/pause")
  @HttpCode(204)
  @ApiOperation({
    summary: "Pause Spotify",
    description:
      "Pauses the connected account's Spotify. Succeeds when there was " +
      "nothing to pause: Spotify closed, or already paused.",
  })
  @ApiNoContentResponse({ description: "Paused, or was not playing." })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  @ApiConflictResponse({
    description: `${CONNECTION_CONFLICT} Also: the account is not on Premium.`,
    schema: errorResponseSchema,
  })
  @ApiResponse({ status: 502, description: "Spotify failed.", schema: errorResponseSchema })
  @ApiResponse({
    status: 503,
    description: UNAVAILABLE,
    schema: spotifyPlayerUnavailableSchema,
  })
  async pause(@Req() request: FastifyRequest) {
    const { workspaceId } = await this.requireWorkspace(request);
    await this.translate(() => this.playback.pause(workspaceId));
  }

  private async translate<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      const failure = spotifyHttpFailure(error);
      if (failure !== null) {
        const { status, ...body } = failure;
        throw new HttpException(body, status);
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
