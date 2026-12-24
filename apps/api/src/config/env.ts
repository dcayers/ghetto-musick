import { z } from "zod";

/**
 * Runtime environment validation.
 *
 * Fails loudly at boot rather than producing an undefined connection string
 * that surfaces as a confusing error on first query.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  API_HOST: z.string().default("127.0.0.1"),
  // Signs session cookies. A weak value here undermines every session in the
  // system, so it is required and length-checked rather than defaulted.
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters"),
  AUTH_BASE_URL: z.string().default("http://127.0.0.1:4000"),
  // Comma-separated origins permitted to carry credentials (the web app).
  AUTH_TRUSTED_ORIGINS: z
    .string()
    .default("http://localhost:3000")
    .transform((value) =>
      value
        .split(",")
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0),
    ),
  /**
   * Extra `_Serato_` directories to offer alongside the standard macOS ones.
   *
   * Comma-separated absolute paths. A DJ's library often lives on an external
   * drive, which is exactly the case `defaultSeratoRoots` misses — and it is
   * what lets an end-to-end test point the import at a fixture instead of
   * reading whatever is on the machine running it.
   */
  SERATO_ROOTS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((root) => root.trim())
        .filter((root) => root.length > 0),
    ),
  /**
   * Client id of the Spotify app this install connects through (ADR-0013).
   *
   * Optional: without it the Spotify endpoints report "not configured" and
   * everything else runs. It is not a secret — the connect flow is PKCE, so
   * there is no client secret to hold — but it is per-developer, which is why
   * it is read from the environment instead of being checked in.
   */
  SPOTIFY_CLIENT_ID: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value === undefined || value.length === 0 ? undefined : value)),
  /**
   * Where Spotify sends the browser back to. Must be registered on the
   * Spotify app exactly, and Spotify rejects `http://localhost`: plain HTTP
   * is only accepted on a loopback IP literal with a port. Defaults to the
   * callback route on `AUTH_BASE_URL`.
   */
  SPOTIFY_REDIRECT_URI: z.string().trim().min(1).optional(),
  /**
   * Where the browser lands after the Spotify callback. Defaults to the
   * first of `AUTH_TRUSTED_ORIGINS`, which is the web app.
   */
  WEB_APP_URL: z.string().trim().min(1).optional(),
  LOG_QUERIES: z
    .string()
    .optional()
    .transform((value) => value === "true"),
});

export type Env = z.infer<typeof envSchema>;

/** The callback route Spotify redirects to, as registered on the Spotify app. */
export const SPOTIFY_CALLBACK_PATH = "/v1/integrations/spotify/callback";

export interface SpotifySettings {
  /** Undefined when no Spotify app has been configured for this install. */
  readonly clientId: string | undefined;
  readonly redirectUri: string;
  readonly webAppUrl: string;
}

/**
 * Resolves the Spotify settings, with their defaults.
 *
 * Checked here instead of at the first connect attempt: a redirect URI
 * Spotify will refuse surfaces as an opaque "INVALID_CLIENT" page on Spotify's
 * side, long after the mistake and with nothing pointing back at it.
 */
export function spotifySettings(env: Env): SpotifySettings {
  const redirectUri =
    env.SPOTIFY_REDIRECT_URI ?? new URL(SPOTIFY_CALLBACK_PATH, env.AUTH_BASE_URL).toString();
  const webAppUrl = env.WEB_APP_URL ?? env.AUTH_TRUSTED_ORIGINS[0] ?? "http://localhost:3000";

  if (env.SPOTIFY_CLIENT_ID !== undefined) {
    const problem = redirectUriProblem(redirectUri);
    if (problem !== null) {
      throw new Error(`Invalid environment configuration:\n  - SPOTIFY_REDIRECT_URI: ${problem}`);
    }
  }

  return { clientId: env.SPOTIFY_CLIENT_ID, redirectUri, webAppUrl };
}

/** Why Spotify would refuse this redirect URI, or null when it would not. */
export function redirectUriProblem(redirectUri: string): string | null {
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    return "must be an absolute URL";
  }

  if (url.protocol === "https:") return null;
  if (url.protocol !== "http:") return "must be http or https";

  const loopback = url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (!loopback) {
    return (
      "Spotify accepts plain http only on 127.0.0.1 or [::1], not on " +
      `"${url.hostname}". Use http://127.0.0.1:<port>${url.pathname}`
    );
  }
  if (url.port === "") return "Spotify requires an explicit port on a loopback address";
  return null;
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);

  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }

  return parsed.data;
}

export function isProduction(env: Env): boolean {
  return env.NODE_ENV === "production";
}
