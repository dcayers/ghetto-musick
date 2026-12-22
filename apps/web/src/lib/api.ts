import { createFlowGraphClient, type TrackPage } from "@flowgraph/api-client";

import { walkPages, type WalkResult } from "./track-paging.js";

/**
 * API access — plan §9.1.
 *
 * Every call goes through the client generated from `openapi.json`. Nothing
 * here hand-writes a request or response type: the plan forbids handwritten
 * duplicates because two sources of truth for a wire format drift silently
 * and only surface in production.
 *
 * Same-origin in development via the Vite proxy, so the session cookie rides
 * along without CORS or SameSite=None.
 */
export const api = createFlowGraphClient({
  baseUrl: import.meta.env.VITE_API_URL ?? "",
  credentials: "include",
});

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** True when the caller has no valid session — drives the sign-in gate. */
export function isUnauthenticated(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

/**
 * The API could not be reached, or failed before it could answer.
 *
 * Distinguished from an ordinary request failure because the recovery is
 * completely different: nothing the user does inside the app will help, and
 * telling them their graphs failed to load when the server is not running
 * sends them looking for a problem with their data.
 *
 * A rejected `fetch` — no proxy, connection refused, CORS — never reaches our
 * wrappers, so it arrives as a `TypeError` rather than an `ApiError`.
 */
export function isUnreachable(error: unknown): boolean {
  if (error instanceof ApiError) return error.status >= 500 || error.status === 0;
  return error instanceof TypeError;
}

export async function listTracks(params?: {
  query?: string;
  limit?: number;
  cursor?: string;
}): Promise<TrackPage> {
  const { data, error, response } = await api.GET("/v1/tracks", {
    params: {
      query: {
        ...(params?.query ? { query: params.query } : {}),
        ...(params?.limit !== undefined ? { limit: params.limit } : {}),
        ...(params?.cursor ? { cursor: params.cursor } : {}),
      },
    },
  });

  if (error || !data) {
    throw new ApiError(
      typeof error === "object" && error && "message" in error
        ? String((error as { message: unknown }).message)
        : "Failed to load tracks",
      response.status,
    );
  }

  return data;
}

/**
 * Sets the caller's energy rating for a track, 1–5, or clears it with null.
 *
 * The one field of a track the web app writes: everything else on the row is
 * Serato's, and a re-import would overwrite an edit to it.
 */
export async function updateTrackEnergy(
  trackId: string,
  energy: number | null,
): Promise<TrackPage["items"][number]> {
  const { data, error, response } = await api.PATCH("/v1/tracks/{trackId}", {
    params: { path: { trackId } },
    body: { energy },
  });

  if (error || !data) {
    throw new ApiError(
      typeof error === "object" && error && "message" in error
        ? String((error as { message: unknown }).message)
        : "Failed to save the energy rating",
      response.status,
    );
  }

  return data;
}

/**
 * Every track in the workspace, up to `MAX_LIBRARY_TRACKS`.
 *
 * The library filters and sorts client-side over the full list, so it needs
 * all of it rather than a page. `truncated` says the ceiling stopped the walk;
 * the library panel says so for as long as it holds, because a sort or filter
 * over a partial list otherwise looks like a complete answer.
 */
export function listAllTracks(): Promise<WalkResult<TrackPage["items"][number]>> {
  return walkPages((page) => listTracks(page));
}

export interface SignInInput {
  email: string;
  password: string;
}

/**
 * better-auth routes are not in the OpenAPI document — they are mounted by
 * the auth library rather than declared by a Rikta controller — so these are
 * plain fetches.
 *
 * The `Origin` header is set by the browser automatically and must match
 * AUTH_TRUSTED_ORIGINS, or state-changing routes return 403. That is CSRF
 * protection, not a misconfiguration (ADR-0004).
 */
async function authRequestJson(
  path: string,
  body: unknown,
  // "Authentication failed" is the right words for signing in and the wrong
  // ones for signing out, where nothing was being authenticated.
  fallbackMessage = "Authentication failed",
): Promise<void> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "include",
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const detail = (await response.json().catch(() => null)) as {
      message?: string;
    } | null;
    throw new ApiError(detail?.message ?? fallbackMessage, response.status);
  }
}

export const signIn = (input: SignInInput) =>
  authRequestJson("/api/auth/sign-in/email", input);

export const signUp = (input: SignInInput & { name: string }) =>
  authRequestJson("/api/auth/sign-up/email", input);

/** Who the session belongs to — only what the account menu shows. */
export interface SessionUser {
  name: string;
  email: string;
}

/**
 * Who this browser is signed in as, or `null` when nobody is.
 *
 * A GET, so it needs no `Origin` and can never be the request CSRF protection
 * refuses. better-auth answers a missing session with `200 null` rather than a
 * 401, which is why absence is a value here and not an error: the demo is
 * reachable without an account, and "not signed in" is a true thing to say
 * about it.
 */
export async function getSession(): Promise<SessionUser | null> {
  const response = await fetch("/api/auth/get-session", { credentials: "include" });
  if (!response.ok) throw new ApiError("Could not read the session.", response.status);

  const body = (await response.json().catch(() => null)) as {
    user?: { name?: unknown; email?: unknown };
  } | null;
  const user = body?.user;
  if (!user || typeof user.email !== "string") return null;

  return { name: typeof user.name === "string" ? user.name : "", email: user.email };
}

/**
 * Ends the session.
 *
 * A 401 resolves rather than throws: the session this call exists to destroy
 * is already gone, so the caller's goal is met and reporting a failure would
 * send someone who *is* signed out looking for a problem that is not there.
 * Every other status still throws — the cookie is live, the next person at
 * this laptop still has the library, and the caller must not pretend it went
 * through.
 */
export async function signOut(): Promise<void> {
  try {
    await authRequestJson("/api/auth/sign-out", {}, "Could not sign out.");
  } catch (cause) {
    if (isUnauthenticated(cause)) return;
    throw cause;
  }
}
