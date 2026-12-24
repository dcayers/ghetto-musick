import { describe, expect, it } from "vitest";

import { loadEnv, redirectUriProblem, spotifySettings } from "./env.js";

const base = {
  DATABASE_URL: "postgresql://localhost/test",
  AUTH_SECRET: "a-test-secret-that-is-at-least-32-characters",
};

describe("Spotify settings", () => {
  it("is unconfigured, and says so without failing, when no client id is set", () => {
    // The rest of the API has to boot on a machine with no Spotify app.
    const settings = spotifySettings(loadEnv({ ...base }));

    expect(settings.clientId).toBeUndefined();
  });

  it("treats an empty client id as not set", () => {
    // `SPOTIFY_CLIENT_ID=` is what an uncommented-but-unfilled line looks like.
    expect(spotifySettings(loadEnv({ ...base, SPOTIFY_CLIENT_ID: "  " })).clientId).toBeUndefined();
  });

  it("defaults the redirect to the callback route on the API's own address", () => {
    const settings = spotifySettings(loadEnv({ ...base, SPOTIFY_CLIENT_ID: "abc" }));

    expect(settings).toEqual({
      clientId: "abc",
      redirectUri: "http://127.0.0.1:4000/v1/integrations/spotify/callback",
      webAppUrl: "http://localhost:3000",
    });
  });

  it("refuses to boot with a redirect URI Spotify would reject", () => {
    // Spotify answers this with an opaque error page long after the mistake.
    const env = loadEnv({
      ...base,
      SPOTIFY_CLIENT_ID: "abc",
      AUTH_BASE_URL: "http://localhost:4000",
    });

    expect(() => spotifySettings(env)).toThrow(/127\.0\.0\.1/);
  });

  it("does not check the redirect URI when Spotify is not configured", () => {
    const env = loadEnv({ ...base, AUTH_BASE_URL: "http://localhost:4000" });

    expect(() => spotifySettings(env)).not.toThrow();
  });
});

describe("redirectUriProblem", () => {
  it.each([
    "https://flowgraph.example/v1/integrations/spotify/callback",
    "http://127.0.0.1:4000/v1/integrations/spotify/callback",
    "http://[::1]:4000/v1/integrations/spotify/callback",
  ])("accepts %s", (uri) => {
    expect(redirectUriProblem(uri)).toBeNull();
  });

  it.each([
    ["http://localhost:4000/callback", /not on "localhost"/],
    ["http://192.168.1.10:4000/callback", /127\.0\.0\.1/],
    ["http://127.0.0.1/callback", /explicit port/],
    ["ftp://127.0.0.1:4000/callback", /http or https/],
    ["/v1/integrations/spotify/callback", /absolute URL/],
  ])("rejects %s", (uri, reason) => {
    expect(redirectUriProblem(uri)).toMatch(reason);
  });
});
