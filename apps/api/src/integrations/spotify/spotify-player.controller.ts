import {
  Controller,
  Get,
  Post,
  Put,
  Body,
  Query,
  Req,
  Res,
  Autowired,
  HttpCode,
  HttpException,
  UnauthorizedException,
  ForbiddenException,
  type FastifyReply,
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
  openSpotifyTabSchema,
  spotifyTabSchema,
  spotifyTabTokenQuerySchema,
  spotifyTabTokenSchema,
  errorResponseSchema,
  validator,
  type ListSpotifyDevicesQuery,
  type OpenSpotifyTabInput,
  type SpotifyTabTokenQuery,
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
const tabBody = validator(openSpotifyTabSchema);
const tabTokenQuery = validator(spotifyTabTokenQuerySchema);

const CONNECTION_CONFLICT =
  "Spotify is not connected, has to be connected again, or was connected " +
  "without permission to control playback.";

const TAB_CONFLICT =
  "Spotify is not connected, has to be connected again, was connected by " +
  "somebody else, or without permission to play in the browser.";

const UNAVAILABLE =
  "Not configured, or Spotify is limiting requests. Then " +
  "`details.retryAfterSeconds` is how long it said to wait, and until then " +
  "reads are answered with this and Spotify is not asked.";

/**
 * Spotify playback HTTP surface — ADR-0014.
 *
 * What is playing, which devices are open, play this track, pause. Each is
 * passed to the connected account's own Spotify, which does the playing on
 * one of its devices. No audio goes to the caller, and a Spotify token only for
 * Spotify's own player in the caller's tab (`tabToken`).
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

  @Post("/tab")
  @HttpCode(200)
  @ApiOperation({
    summary: "Name the browser tab as a device",
    description:
      "For a tab in which Spotify's own player has opened. Takes the id that " +
      "Spotify gave the tab, and answers with the `ref` to send with Play to " +
      "play in it. Asks Spotify nothing. Remembered for a day, in memory, so " +
      "that a Play finds the tab before Spotify lists it.",
  })
  @ApiBody({ description: "The tab, by the id Spotify gave it.", schema: openSpotifyTabSchema })
  @ApiOkResponse({ description: "What to call the tab.", schema: spotifyTabSchema })
  @ApiBadRequestResponse({ description: "Invalid body.", schema: errorResponseSchema })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  @ApiConflictResponse({ description: TAB_CONFLICT, schema: errorResponseSchema })
  @ApiResponse({ status: 503, description: "Not configured.", schema: errorResponseSchema })
  async openTab(@Body(tabBody) { deviceId }: OpenSpotifyTabInput, @Req() request: FastifyRequest) {
    const { workspaceId, userId } = await this.requireWorkspace(request);
    return this.translate(() => this.playback.openTab(workspaceId, userId, deviceId));
  }

  /** A POST that changes nothing: what it answers with is not for a cache or a link. */
  @Post("/tab/token")
  @HttpCode(200)
  @ApiOperation({
    summary: "Get a key for Spotify's player in the browser tab",
    description:
      "Spotify's access token for the connected account, which its Web " +
      "Playback SDK asks for. Good for an hour at most, and for everything " +
      "the connection may do. Given only to the user who connected Spotify, " +
      "and only when they allowed playing in the browser. Not to be stored. " +
      "With `fresh` it is a new one, for when Spotify refused the last.",
  })
  @ApiQuery({ name: "fresh", required: false, type: "boolean", description: "Give a new one in any case. Defaults to false." })
  @ApiOkResponse({ description: "The key.", schema: spotifyTabTokenSchema })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  @ApiConflictResponse({ description: TAB_CONFLICT, schema: errorResponseSchema })
  @ApiResponse({ status: 502, description: "Spotify failed.", schema: errorResponseSchema })
  @ApiResponse({
    status: 503,
    description: "Not configured, or Spotify is limiting requests.",
    schema: spotifyPlayerUnavailableSchema,
  })
  async tabToken(
    @Query(tabTokenQuery) { fresh }: SpotifyTabTokenQuery,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    const { workspaceId, userId } = await this.requireWorkspace(request);
    const token = await this.translate(() => this.playback.tabToken(workspaceId, userId, fresh));
    return reply.header("cache-control", "no-store").send(token);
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
