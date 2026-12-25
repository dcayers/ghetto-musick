import {
  OpenApiGenerator,
  type OpenApiDocument,
  type SwaggerConfig,
  type OpenApiSecurityScheme,
} from "@riktajs/swagger";
import { TrackController } from "./tracks/track.controller.js";
import { GraphController } from "./graphs/graph.controller.js";
import { SetController } from "./sets/set.controller.js";
import { SetVersionController } from "./sets/set-version.controller.js";
import { SetEffectController } from "./sets/set-effect.controller.js";
import { SetEditController } from "./sets/set-edit.controller.js";
import { ImportController } from "./imports/import.controller.js";
import { ExportController } from "./exports/export.controller.js";
import { SpotifyController } from "./integrations/spotify/spotify.controller.js";
import { SpotifyImportController } from "./integrations/spotify/spotify-import.controller.js";
import { SpotifyPlayerController } from "./integrations/spotify/spotify-player.controller.js";
import { HealthController } from "./health/health.controller.js";
import { restoreNullability } from "./openapi-nullability.js";

/**
 * OpenAPI document — plan §5.3, §8.9.
 *
 * The document is a checked-in build artifact, not something you have to boot
 * a server to see. `OpenApiGenerator` reads controller metadata directly, so
 * generation needs no HTTP listener, no database, and no environment — which
 * is what lets CI regenerate it and fail on an uncommitted diff.
 *
 * One controller list and one config, shared by the generator and the runtime
 * plugin. Both are exported because the two paths build the document
 * separately; a test asserts they produce the same bytes, since "we pass the
 * same config to both" is an assumption that silently rots otherwise.
 *
 * The document is post-processed by `restoreNullability` before it is
 * returned. Rikta 0.12.0 drops Zod's `nullable` flag on the way out, which
 * would otherwise be inherited by `openapi.json`, by the generated client,
 * and by every consumer that trusts it. See that module for why the repair
 * lives after generation rather than in the controllers.
 *
 * This file imports `@riktajs/swagger`, which the ADR-0002 boundary rule
 * confines to the HTTP binding layer. That is a deliberate, named exception
 * in `eslint.config.mjs`: the file exists solely to describe HTTP surface,
 * contains no domain logic, and would be deleted outright — not ported — if
 * the framework were ever replaced.
 */

export const API_CONTROLLERS = [
  TrackController,
  GraphController,
  SetController,
  SetVersionController,
  SetEffectController,
  SetEditController,
  ImportController,
  SpotifyImportController,
  ExportController,
  SpotifyController,
  SpotifyPlayerController,
  HealthController,
] as const;

const SECURITY_SCHEMES: Record<string, OpenApiSecurityScheme> = {
  sessionCookie: {
    type: "apiKey",
    in: "cookie",
    name: "better-auth.session_token",
    description:
      "Session cookie issued by /api/auth/sign-in/email. State-changing " +
      "auth routes additionally require an Origin header from " +
      "AUTH_TRUSTED_ORIGINS (CSRF protection).",
  },
};

export const OPENAPI_CONFIG: SwaggerConfig = {
  info: {
    title: "FlowGraph API",
    version: "0.1.0",
    description:
      "Visual set-planning for DJs. Tracks are nodes, transitions are " +
      "directed edges, and a set is a versioned path through the graph.\n\n" +
      "Every endpoint is scoped to the caller's workspace, derived from the " +
      "session cookie. Clients never choose a workspace.",
  },
  servers: [{ url: "http://127.0.0.1:4000", description: "Local development" }],
  tags: [
    { name: "Tracks", description: "The track library" },
    { name: "Graphs", description: "Planning canvas: nodes and transitions" },
    { name: "Sets", description: "Running orders over the library" },
    { name: "Imports", description: "Read-only imports from Serato and Spotify" },
    {
      name: "Spotify",
      description:
        "Connect a Spotify account, browse its playlists, and play its tracks on the account's own Spotify",
    },
    { name: "Exports", description: "New Serato crates from sets — never overwrites" },
    { name: "Health", description: "Liveness and readiness probes" },
  ],
  securitySchemes: SECURITY_SCHEMES,
};

export function generateOpenApiDocument(): OpenApiDocument {
  const generator = new OpenApiGenerator(OPENAPI_CONFIG);

  // Security schemes must also go through addSecurityScheme: passing them in
  // the constructor config alone is accepted silently but never reaches
  // `components`, producing operations that reference an undefined scheme.
  for (const [name, scheme] of Object.entries(SECURITY_SCHEMES)) {
    generator.addSecurityScheme(name, scheme);
  }

  return restoreNullability(generator.addControllers([...API_CONTROLLERS]).generate());
}
