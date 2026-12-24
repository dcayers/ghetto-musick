import { describe, expect, it } from "vitest";

import { HttpSpotifyApi } from "./http-spotify-api.js";
import {
  SpotifyForbiddenError,
  SpotifyGrantRejectedError,
  SpotifyNotFoundError,
  SpotifyRateLimitedError,
  SpotifyUnauthorizedError,
  SpotifyUpstreamError,
} from "./spotify-api.js";

/**
 * The adapter against responses shaped like Spotify's.
 *
 * The payloads below follow the Web API reference as read on 2026-12-24, cut
 * down to synthetic values: no real track, account or token appears here
 * (plan §21.2). What they pin is how this adapter reads a response, which is
 * the part most likely to break when Spotify next renames a field — and the
 * part where what arrives is someone else's text and has to be treated so.
 */

interface Recorded {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
}

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> } | Error;

/** A `fetch` that answers from a queue and records what it was asked. */
function fakeFetch(replies: Reply[]) {
  const requests: Recorded[] = [];
  const queue = [...replies];

  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === "string" ? init.body : null,
    });

    const reply = queue.shift();
    if (reply === undefined) throw new Error("fakeFetch: no reply queued");
    if (reply instanceof Error) throw reply;

    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status ?? 200,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  }) as typeof globalThis.fetch;

  return { fetch, requests };
}

function api(replies: Reply[]) {
  const { fetch, requests } = fakeFetch(replies);
  const waits: number[] = [];
  const spotify = new HttpSpotifyApi({
    fetch,
    sleep: async (milliseconds) => {
      waits.push(milliseconds);
    },
  });
  return { spotify, requests, waits };
}

const page = { offset: 0, limit: 100 };

const track = (over: Record<string, unknown> = {}) => ({
  id: "4uLU6hMCjMI75M1A2tKUQC",
  type: "track",
  name: "Night Drive",
  duration_ms: 301_499,
  is_local: false,
  artists: [{ name: "Ada Vale" }, { name: "Kit Moreno" }],
  album: { name: "Low Sun" },
  ...over,
});

describe("token endpoint", () => {
  it("redeems a code with the verifier and no client secret", async () => {
    const { spotify, requests } = api([
      {
        body: {
          access_token: "access",
          token_type: "Bearer",
          scope: "playlist-read-private user-library-read",
          expires_in: 3600,
          refresh_token: "refresh",
        },
      },
    ]);

    const grant = await spotify.exchangeCode({
      clientId: "client-id",
      code: "the-code",
      codeVerifier: "the-verifier",
      redirectUri: "http://127.0.0.1:4000/v1/integrations/spotify/callback",
    });

    expect(grant).toEqual({
      accessToken: "access",
      refreshToken: "refresh",
      expiresInSeconds: 3600,
      scopes: ["playlist-read-private", "user-library-read"],
    });

    const [request] = requests;
    expect(request?.url).toBe("https://accounts.spotify.com/api/token");
    expect(request?.method).toBe("POST");
    expect(Object.fromEntries(new URLSearchParams(request?.body ?? ""))).toEqual({
      grant_type: "authorization_code",
      code: "the-code",
      redirect_uri: "http://127.0.0.1:4000/v1/integrations/spotify/callback",
      client_id: "client-id",
      code_verifier: "the-verifier",
    });
    // PKCE: nothing identifies the app but its public client id.
    expect(Object.keys(request?.headers ?? {}).map((key) => key.toLowerCase())).not.toContain(
      "authorization",
    );
  });

  it("reports a refresh that did not rotate the refresh token", async () => {
    // "Not always included" in Spotify's words. Null tells the caller to
    // keep the one it has; inventing a value here would overwrite it.
    const { spotify } = api([{ body: { access_token: "access-2", expires_in: 3600 } }]);

    const grant = await spotify.refresh({ clientId: "client-id", refreshToken: "refresh" });

    expect(grant.refreshToken).toBeNull();
    expect(grant.accessToken).toBe("access-2");
  });

  it("tells a refused grant apart from every other failure", async () => {
    // The only token-endpoint failure that reauthorizing fixes.
    const { spotify } = api([
      { status: 400, body: { error: "invalid_grant", error_description: "Refresh token revoked" } },
    ]);

    await expect(
      spotify.refresh({ clientId: "client-id", refreshToken: "refresh" }),
    ).rejects.toBeInstanceOf(SpotifyGrantRejectedError);
  });

  it("does not ask the user to reconnect over a misconfigured app", async () => {
    const { spotify } = api([{ status: 400, body: { error: "invalid_client" } }]);

    const failure = await spotify
      .refresh({ clientId: "wrong", refreshToken: "refresh" })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(SpotifyUpstreamError);
    expect(failure).not.toBeInstanceOf(SpotifyGrantRejectedError);
    expect(String(failure)).toContain("invalid_client");
  });

  it("never repeats a token or code in an error", async () => {
    const { spotify } = api([{ status: 500, body: { error: "the-code leaked the-verifier" } }]);

    const failure = await spotify
      .exchangeCode({
        clientId: "client-id",
        code: "the-code",
        codeVerifier: "the-verifier",
        redirectUri: "http://127.0.0.1:4000/cb",
      })
      .catch((error: unknown) => error);

    expect(String(failure)).not.toContain("the-code");
    expect(String(failure)).not.toContain("the-verifier");
  });
});

describe("profile", () => {
  it("links on account_id, which Spotify asks integrations to use", async () => {
    const { spotify, requests } = api([
      { body: { id: "legacy-id", account_id: "acct-123", display_name: " Ada " } },
    ]);

    expect(await spotify.getProfile("access")).toEqual({
      accountId: "acct-123",
      displayName: "Ada",
    });
    expect(requests[0]?.headers.authorization).toBe("Bearer access");
  });

  it("falls back to id while account_id is not sent", async () => {
    const { spotify } = api([{ body: { id: "legacy-id", display_name: null } }]);

    expect(await spotify.getProfile("access")).toEqual({
      accountId: "legacy-id",
      displayName: null,
    });
  });
});

describe("playlists", () => {
  it("reads the size from items.total, and from tracks.total where that is all there is", async () => {
    // `tracks` was renamed `items` in February 2026 and both still appear.
    const { spotify, requests } = api([
      {
        body: {
          total: 2,
          next: null,
          items: [
            {
              id: "37i9dQZF1DXcBWIGoYBM5M",
              name: "Warm-up",
              collaborative: false,
              owner: { display_name: "Ada" },
              items: { total: 42 },
              tracks: { total: 7 },
            },
            { id: "1BxfuPKGuaTgP7aM0Bbdwr", name: "Peak", tracks: { total: 12 } },
          ],
        },
      },
    ]);

    const result = await spotify.listPlaylists("access", { offset: 0, limit: 50 });

    expect(result.items).toEqual([
      {
        id: "37i9dQZF1DXcBWIGoYBM5M",
        name: "Warm-up",
        ownerName: "Ada",
        trackCount: 42,
        collaborative: false,
        url: "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M",
      },
      {
        id: "1BxfuPKGuaTgP7aM0Bbdwr",
        name: "Peak",
        ownerName: null,
        trackCount: 12,
        collaborative: false,
        url: "https://open.spotify.com/playlist/1BxfuPKGuaTgP7aM0Bbdwr",
      },
    ]);
    expect(requests[0]?.url).toBe("https://api.spotify.com/v1/me/playlists?limit=50&offset=0");
  });

  it("drops an entry it cannot read instead of failing the page", async () => {
    const { spotify } = api([
      {
        body: {
          total: 3,
          next: null,
          items: [null, { id: "../../me", name: "Path" }, { id: "1BxfuPKGuaTgP7aM0Bbdwr", name: "Kept" }],
        },
      },
    ]);

    const result = await spotify.listPlaylists("access", { offset: 0, limit: 50 });

    expect(result.items.map((playlist) => playlist.name)).toEqual(["Kept"]);
  });

  it("builds the playlist link itself instead of trusting one from the response", async () => {
    // It is rendered as a link. A `javascript:` URL in a response must not be.
    const { spotify } = api([
      {
        body: {
          items: [
            {
              id: "1BxfuPKGuaTgP7aM0Bbdwr",
              name: "Peak",
              external_urls: { spotify: "javascript:alert(1)" },
            },
          ],
        },
      },
    ]);

    const result = await spotify.listPlaylists("access", { offset: 0, limit: 50 });

    expect(result.items[0]?.url).toBe("https://open.spotify.com/playlist/1BxfuPKGuaTgP7aM0Bbdwr");
  });
});

describe("playlist entries", () => {
  it("reads a track from `item`", async () => {
    const { spotify, requests } = api([
      { body: { total: 1, next: null, items: [{ added_at: "2026-11-01T00:00:00Z", item: track() }] } },
    ]);

    const result = await spotify.listPlaylistEntries("access", "37i9dQZF1DXcBWIGoYBM5M", page);

    expect(result.items).toEqual([
      {
        kind: "track",
        track: {
          id: "4uLU6hMCjMI75M1A2tKUQC",
          title: "Night Drive",
          artist: "Ada Vale, Kit Moreno",
          album: "Low Sun",
          durationSeconds: 301,
        },
      },
    ]);
    expect(requests[0]?.url).toBe(
      "https://api.spotify.com/v1/playlists/37i9dQZF1DXcBWIGoYBM5M/items" +
        "?additional_types=track%2Cepisode&limit=100&offset=0",
    );
  });

  it("still reads a track from `track`, the name the field had before", async () => {
    const { spotify } = api([{ body: { items: [{ track: track({ name: "Older Shape" }) }] } }]);

    const result = await spotify.listPlaylistEntries("access", "37i9dQZF1DXcBWIGoYBM5M", page);

    expect(result.items[0]).toMatchObject({ kind: "track", track: { title: "Older Shape" } });
  });

  it("names what is on a playlist and is not a Spotify track", async () => {
    const { spotify } = api([
      {
        body: {
          items: [
            { is_local: true, item: track({ id: null }) },
            { item: track({ type: "episode", id: "512ojhOuo1ktJprKbVcKyQ" }) },
            { item: null },
            // Withdrawn tracks keep their slot with the metadata blanked.
            { item: track({ name: "", artists: [{ name: "" }] }) },
            { item: track({ id: "" }) },
            "not even an object",
          ],
        },
      },
    ]);

    const result = await spotify.listPlaylistEntries("access", "37i9dQZF1DXcBWIGoYBM5M", page);

    expect(result.items.map((entry) => entry.kind)).toEqual([
      "local",
      "episode",
      "unavailable",
      "unavailable",
      "unavailable",
      "unavailable",
    ]);
  });

  it("caps the length of text it did not write", async () => {
    const { spotify } = api([{ body: { items: [{ item: track({ name: "x".repeat(5000) }) }] } }]);

    const [entry] = (await spotify.listPlaylistEntries("access", "37i9dQZF1DXcBWIGoYBM5M", page))
      .items;

    expect(entry?.kind === "track" && entry.track.title.length).toBe(500);
  });

  it("leaves album and length empty when Spotify sends none", async () => {
    const { spotify } = api([
      { body: { items: [{ item: track({ album: null, duration_ms: null }) }] } },
    ]);

    const [entry] = (await spotify.listPlaylistEntries("access", "37i9dQZF1DXcBWIGoYBM5M", page))
      .items;

    expect(entry).toMatchObject({ kind: "track", track: { album: null, durationSeconds: null } });
  });

  it("refuses a playlist id that is not an id, without making a request", async () => {
    const { spotify, requests } = api([]);

    await expect(
      spotify.listPlaylistEntries("access", "abc/../../me/player", page),
    ).rejects.toBeInstanceOf(SpotifyNotFoundError);
    expect(requests).toHaveLength(0);
  });

  it("reads saved tracks through the same parser", async () => {
    const { spotify, requests } = api([
      { body: { total: 1, next: null, items: [{ added_at: "2026-11-01T00:00:00Z", track: track() }] } },
    ]);

    const result = await spotify.listSavedEntries("access", { offset: 50, limit: 50 });

    expect(result.items[0]).toMatchObject({ kind: "track", track: { title: "Night Drive" } });
    expect(requests[0]?.url).toBe("https://api.spotify.com/v1/me/tracks?limit=50&offset=50");
  });
});

describe("paging", () => {
  const entries = (count: number) => Array.from({ length: count }, () => ({ item: track() }));

  it("points at the next page while Spotify says there is one", async () => {
    const { spotify } = api([
      { body: { total: 250, next: "https://api.spotify.com/v1/…", items: entries(100) } },
    ]);

    const result = await spotify.listPlaylistEntries("access", "37i9dQZF1DXcBWIGoYBM5M", {
      offset: 100,
      limit: 100,
    });

    expect(result).toMatchObject({ total: 250, nextOffset: 200 });
  });

  it("ends on the last page", async () => {
    const { spotify } = api([{ body: { total: 3, next: null, items: entries(3) } }]);

    expect(
      (await spotify.listPlaylistEntries("access", "37i9dQZF1DXcBWIGoYBM5M", page)).nextOffset,
    ).toBeNull();
  });

  it("ends on an empty page even if Spotify claims there is more", async () => {
    // Otherwise the caller asks for the same empty page until it is stopped.
    const { spotify } = api([{ body: { total: 9, next: "https://api.spotify.com/v1/…", items: [] } }]);

    expect(
      (await spotify.listPlaylistEntries("access", "37i9dQZF1DXcBWIGoYBM5M", page)).nextOffset,
    ).toBeNull();
  });
});

describe("failures", () => {
  const ok = { body: { items: [] } };
  const call = (spotify: HttpSpotifyApi) => spotify.listSavedEntries("access", page);

  it("waits out a rate limit for as long as Spotify asks, then carries on", async () => {
    const { spotify, waits, requests } = api([
      { status: 429, headers: { "retry-after": "2" }, body: { error: { status: 429 } } },
      ok,
    ]);

    await call(spotify);

    expect(waits).toEqual([2000]);
    expect(requests).toHaveLength(2);
  });

  it("gives up on a rate limit that does not clear", async () => {
    const limited = { status: 429, headers: { "retry-after": "1" }, body: {} };
    const { spotify, requests } = api([limited, limited, limited, limited, limited]);

    const failure = await call(spotify).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(SpotifyRateLimitedError);
    // One attempt and three retries: Spotify asks for "three to five".
    expect(requests).toHaveLength(4);
  });

  it("does not sit through a wait measured in minutes", async () => {
    const { spotify, waits } = api([{ status: 429, headers: { "retry-after": "900" }, body: {} }]);

    const failure = await call(spotify).catch((error: unknown) => error);

    expect(failure).toMatchObject({ retryAfterSeconds: 900, quotaExceeded: false });
    expect(waits).toEqual([]);
  });

  it("does not retry a used-up quota", async () => {
    // Spotify: "stop sending requests … and don't retry automatically."
    const { spotify, requests, waits } = api([
      {
        status: 429,
        headers: { "retry-after": "5" },
        body: { error: { status: 429, reason: "QUOTA_EXCEEDED" } },
      },
    ]);

    const failure = await call(spotify).catch((error: unknown) => error);

    expect(failure).toMatchObject({ quotaExceeded: true });
    expect(requests).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  it.each([
    [401, SpotifyUnauthorizedError],
    [403, SpotifyForbiddenError],
    [404, SpotifyNotFoundError],
    [500, SpotifyUpstreamError],
  ])("turns a %i into the failure its caller acts on", async (status, expected) => {
    const { spotify } = api([{ status, body: { error: { status, message: "…" } } }]);

    await expect(call(spotify)).rejects.toBeInstanceOf(expected);
  });

  it("reports an unreachable Spotify without the request it was making", async () => {
    const { spotify } = api([new Error("getaddrinfo ENOTFOUND api.spotify.com Bearer access")]);

    const failure = await call(spotify).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(SpotifyUpstreamError);
    expect(String(failure)).not.toContain("access");
  });

  it("refuses a response that is not a page", async () => {
    const { spotify } = api([{ body: { unexpected: true } }]);

    await expect(call(spotify)).rejects.toBeInstanceOf(SpotifyUpstreamError);
  });
});
