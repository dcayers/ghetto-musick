import {
  Controller,
  Get,
  Post,
  Delete,
  Query,
  Req,
  Res,
  Autowired,
  HttpCode,
  HttpException,
  UnauthorizedException,
  ForbiddenException,
  type FastifyRequest,
  type FastifyReply,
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
  ApiQuery,
  ApiExcludeEndpoint,
} from "@riktajs/swagger";
import {
  spotifyConnectionSchema,
  spotifyAuthorizationSchema,
  spotifyCallbackQuerySchema,
  listSpotifyPlaylistsQuerySchema,
  spotifyPlaylistPageSchema,
  errorResponseSchema,
  validator,
  type SpotifyCallbackQuery,
  type ListSpotifyPlaylistsQuery,
} from "@flowgraph/contracts";
import type { SpotifyConnectionService } from "./spotify-connection.service.js";
import type { SpotifyImportService } from "./spotify-import.service.js";
import { spotifyHttpFailure } from "./spotify-http-errors.js";
import {
  UnauthenticatedError,
  NoWorkspaceError,
  type WorkspaceContext,
  type WorkspaceContextService,
} from "../../auth/workspace-context.js";
import {
  SPOTIFY_CONNECTION_SERVICE,
  SPOTIFY_IMPORT_SERVICE,
  WORKSPACE_CONTEXT,
} from "../../tokens.js";

// Pre-widened so the decorator positions stay shallow (TS2589 with Zod 4).
const callbackQuery = validator(spotifyCallbackQuerySchema);
const playlistsQuery = validator(listSpotifyPlaylistsQuerySchema);

/**
 * Spotify connection HTTP surface — plan §8.6, ADR-0013.
 *
 * Connect, browse, disconnect. The import itself is under `/v1/imports`, in
 * `spotify-import.controller.ts`, beside the Serato one.
 *
 * Two departures from the §8.6 route list. `authorize` is a POST that returns
 * the URL instead of a GET that redirects: it creates server-side state, and
 * a GET that does that can be triggered by any page that links to it. And
 * there is no `search` or per-playlist `items` route, because nothing reads
 * them yet.
 */
@Controller("/v1/integrations/spotify")
@ApiTags("Spotify")
export class SpotifyController {
  @Autowired(SPOTIFY_CONNECTION_SERVICE)
  private readonly connection!: SpotifyConnectionService;

  @Autowired(SPOTIFY_IMPORT_SERVICE)
  private readonly imports!: SpotifyImportService;

  @Autowired(WORKSPACE_CONTEXT)
  private readonly workspaces!: WorkspaceContextService;

  @Get()
  @ApiSecurity("sessionCookie")
  @ApiOperation({
    summary: "Get the Spotify connection",
    description:
      "Whether this install has a Spotify app configured, whether the " +
      "workspace has connected an account, and whether that connection " +
      "still works. Makes no request to Spotify.",
  })
  @ApiOkResponse({ description: "Connection state.", schema: spotifyConnectionSchema })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  async status(@Req() request: FastifyRequest) {
    const { workspaceId } = await this.requireWorkspace(request);
    return this.connection.status(workspaceId);
  }

  @Post("/authorize")
  @HttpCode(200)
  @ApiSecurity("sessionCookie")
  @ApiOperation({
    summary: "Start connecting Spotify",
    description:
      "Returns the Spotify URL to send the browser to. Authorization Code " +
      "with PKCE. Asks to read the user's playlists and saved tracks, to " +
      "control and read playback on their Spotify, and to play in the browser, " +
      "for which Spotify also wants their email and subscription to be " +
      "readable. Nothing that can change their library. The attempt is good " +
      "for ten minutes.",
  })
  @ApiOkResponse({ description: "Where to send the browser.", schema: spotifyAuthorizationSchema })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  @ApiResponse({
    status: 503,
    description: "No Spotify app is configured on this install.",
    schema: errorResponseSchema,
  })
  async authorize(@Req() request: FastifyRequest) {
    const { workspaceId, userId } = await this.requireWorkspace(request);
    return this.translate(async () => this.connection.beginAuthorization(workspaceId, userId));
  }

  /**
   * Where Spotify sends the browser back.
   *
   * No session check, on purpose. In development this request arrives on
   * `127.0.0.1`, which Spotify requires, while the session cookie belongs to
   * `localhost`, where the web app is served — so the cookie is not there to
   * check. The `state` value is what identifies the attempt (see
   * `SpotifyConnectionService.completeAuthorization`).
   *
   * Always answers with a redirect to the web app, carrying
   * `?spotify=connected`, `denied`, `expired` or `failed`. The person on the
   * other end is looking at a browser tab, not reading a response body.
   *
   * Left out of the OpenAPI document, like better-auth's own callbacks. It is
   * where a browser lands, not an operation a client calls: it has no session
   * requirement, no JSON, and no success status, so every §8.9 contract gate
   * would have to be bent to describe it, and the generated client would gain
   * a method nobody may call.
   */
  @Get("/callback")
  @ApiExcludeEndpoint()
  async callback(@Query(callbackQuery) query: SpotifyCallbackQuery, @Res() reply: FastifyReply) {
    const result = await this.connection.completeAuthorization(query);
    if (result.detail !== null) {
      console.warn(`Spotify connect ${result.outcome}: ${result.detail}`);
    }

    return reply
      .status(302)
      .header("location", this.connection.redirectAfterCallback(result.outcome))
      // The request URL holds a one-time code. It is spent by now, but it
      // has no business in a cache or in a Referer header either.
      .header("cache-control", "no-store")
      .header("referrer-policy", "no-referrer")
      .send();
  }

  @Delete()
  @HttpCode(204)
  @ApiSecurity("sessionCookie")
  @ApiOperation({
    summary: "Disconnect Spotify",
    description:
      "Deletes the stored tokens and account details. Tracks already " +
      "imported stay in the library. Spotify offers apps no way to revoke " +
      "their own grant, so access on Spotify's side remains until the user " +
      "removes the app in their Spotify account settings.",
  })
  @ApiNoContentResponse({ description: "Disconnected, or was not connected." })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  async disconnect(@Req() request: FastifyRequest) {
    const { workspaceId } = await this.requireWorkspace(request);
    await this.connection.disconnect(workspaceId);
  }

  @Get("/playlists")
  @ApiSecurity("sessionCookie")
  @ApiOperation({
    summary: "List the connected account's playlists",
    description:
      "One page of the playlists the Spotify account owns or follows, in " +
      "Spotify's order. Read live; nothing is stored.",
  })
  @ApiQuery({ name: "offset", required: false, type: "integer", description: "Index of the first playlist. Defaults to 0." })
  @ApiQuery({ name: "limit", required: false, type: "integer", description: "Page size, 1-50. Defaults to 50." })
  @ApiOkResponse({ description: "A page of playlists.", schema: spotifyPlaylistPageSchema })
  @ApiBadRequestResponse({ description: "Invalid paging.", schema: errorResponseSchema })
  @ApiUnauthorizedResponse({ description: "No valid session.", schema: errorResponseSchema })
  @ApiForbiddenResponse({ description: "No workspace.", schema: errorResponseSchema })
  @ApiNotFoundResponse({ description: "Spotify reported nothing there.", schema: errorResponseSchema })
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
  async playlists(
    @Query(playlistsQuery) query: ListSpotifyPlaylistsQuery,
    @Req() request: FastifyRequest,
  ) {
    const { workspaceId } = await this.requireWorkspace(request);
    return this.translate(() => this.imports.listPlaylists(workspaceId, query));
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
