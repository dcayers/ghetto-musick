import { createHash, randomBytes } from "node:crypto";
import { SPOTIFY_PLAYBACK_SCOPES, SPOTIFY_TAB_SCOPES } from "@flowgraph/contracts";

/**
 * Authorization Code with PKCE — RFC 7636, as Spotify implements it.
 *
 * PKCE instead of a client secret (ADR-0013). The API runs on the DJ's own
 * machine, so a "secret" would be a value sitting in a local `.env`; with
 * PKCE there is none to hold. The proof that the party redeeming the code is
 * the party that asked for it is the verifier, which is made per attempt and
 * never leaves this process.
 */

export const SPOTIFY_AUTHORIZE_URL = "https://accounts.spotify.com/authorize";

/**
 * What the import reads: the user's playlists and their saved tracks.
 * Read-only.
 */
export const SPOTIFY_LIBRARY_SCOPES = [
  "playlist-read-private",
  "playlist-read-collaborative",
  "user-library-read",
] as const;

/**
 * Everything a connection asks for.
 *
 * Plan §13.1 said no modification scope until a feature needs one. Playing a
 * set is that feature (ADR-0014): it takes control of the account's playback
 * and the right to read its state. Playing in the browser tab takes three
 * more. Nothing here can change the user's library, playlists or follows.
 *
 * A connection made before these were added keeps the scopes it was granted.
 * Without the playback ones the playback service asks for a reconnect. Without
 * those of the tab everything else works, and songs play in Spotify's own apps.
 */
export const SPOTIFY_SCOPES = [
  ...SPOTIFY_LIBRARY_SCOPES,
  ...SPOTIFY_PLAYBACK_SCOPES,
  ...SPOTIFY_TAB_SCOPES,
] as const;

/**
 * 64 random bytes as base64url: 86 characters from `A-Z a-z 0-9 - _`, inside
 * the 43–128 the RFC allows and well past the entropy it asks for.
 */
export function createCodeVerifier(): string {
  return randomBytes(64).toString("base64url");
}

/** S256: the base64url SHA-256 of the verifier, unpadded. */
export function codeChallengeFor(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** Unguessable, single-use, and the only thing tying a callback to its request. */
export function createState(): string {
  return randomBytes(32).toString("base64url");
}

export interface AuthorizeUrlInput {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state: string;
  readonly codeChallenge: string;
  readonly scopes?: readonly string[];
}

export function buildAuthorizeUrl(input: AuthorizeUrlInput): string {
  const url = new URL(SPOTIFY_AUTHORIZE_URL);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    state: input.state,
    scope: (input.scopes ?? SPOTIFY_SCOPES).join(" "),
    code_challenge_method: "S256",
    code_challenge: input.codeChallenge,
  }).toString();
  return url.toString();
}
