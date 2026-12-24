import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  buildAuthorizeUrl,
  codeChallengeFor,
  createCodeVerifier,
  createState,
  SPOTIFY_SCOPES,
} from "./pkce.js";

describe("PKCE", () => {
  it("makes a verifier Spotify will accept", () => {
    // RFC 7636: 43–128 characters from the unreserved set.
    expect(createCodeVerifier()).toMatch(/^[A-Za-z0-9._~-]{43,128}$/);
  });

  it("makes a different verifier and state every time", () => {
    expect(createCodeVerifier()).not.toBe(createCodeVerifier());
    expect(createState()).not.toBe(createState());
  });

  it("derives the challenge as unpadded base64url SHA-256", () => {
    // The test vector from RFC 7636 appendix B.
    expect(codeChallengeFor("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  it("never puts the verifier in the URL the browser is sent to", () => {
    const verifier = createCodeVerifier();

    const url = buildAuthorizeUrl({
      clientId: "client-id",
      redirectUri: "http://127.0.0.1:4000/v1/integrations/spotify/callback",
      state: "state-value",
      codeChallenge: codeChallengeFor(verifier),
    });

    expect(url).not.toContain(verifier);
  });

  it("asks Spotify for a code, with S256, for the library and for playback", () => {
    const challenge = createHash("sha256").update("verifier").digest("base64url");

    const url = new URL(
      buildAuthorizeUrl({
        clientId: "client-id",
        redirectUri: "http://127.0.0.1:4000/v1/integrations/spotify/callback",
        state: "state-value",
        codeChallenge: challenge,
      }),
    );

    expect(url.origin + url.pathname).toBe("https://accounts.spotify.com/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "client-id",
      redirect_uri: "http://127.0.0.1:4000/v1/integrations/spotify/callback",
      state: "state-value",
      scope:
        "playlist-read-private playlist-read-collaborative user-library-read " +
        "user-modify-playback-state user-read-playback-state",
      code_challenge_method: "S256",
      code_challenge: challenge,
    });
  });

  it("requests playback control and nothing that can change the user's library", () => {
    // Plan §13.1: no modification scope until a feature needs one. Playing a
    // set needs exactly these two (ADR-0014).
    expect(SPOTIFY_SCOPES.filter((scope) => /modify|write/.test(scope))).toEqual([
      "user-modify-playback-state",
    ]);
    for (const scope of SPOTIFY_SCOPES) {
      // No playlist or library edits, no follows, no uploads, and no
      // `streaming`: the browser is never handed Spotify's audio.
      expect(scope).not.toMatch(/playlist-modify|library-modify|follow|ugc|streaming/);
    }
  });
});
