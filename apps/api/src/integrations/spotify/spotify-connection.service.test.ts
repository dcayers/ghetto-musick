import { describe, expect, it } from "vitest";
import type { ConnectedAccount } from "@flowgraph/db";

import type { SpotifySettings } from "../../config/env.js";
import type {
  Connection,
  ConnectedAccountInput,
  ConnectedAccountRepository,
  RefreshedTokens,
  RefreshedWith,
} from "../connected-account.repository.js";
import { TokenCipher } from "../token-cipher.js";
import { InMemoryPendingAuthorizations } from "./pending-authorizations.js";
import { codeChallengeFor } from "./pkce.js";
import { SpotifyUpstreamError } from "./spotify-api.js";
import {
  SpotifyConnectionService,
  SpotifyNotConfiguredError,
  SpotifyNotConnectedError,
  SpotifyReconnectRequiredError,
  SpotifyTabPermissionError,
} from "./spotify-connection.service.js";
import { SpotifyUnauthorizedError } from "./spotify-api.js";
import { APP_ONLY_SCOPES, FakeSpotifyApi } from "./testing/fake-spotify-api.js";

/**
 * The connect flow and the life of a token, against an in-memory Spotify.
 *
 * Most of what is worth testing here is what must *not* happen: a callback
 * accepted twice, a token stored in the clear, a connection declared dead
 * because the network blinked, two requests both spending one refresh token.
 */

const SECRET = "a-test-secret-that-is-at-least-32-characters";
const REDIRECT = "http://127.0.0.1:4000/v1/integrations/spotify/callback";

const configured: SpotifySettings = {
  clientId: "client-id",
  redirectUri: REDIRECT,
  webAppUrl: "http://localhost:3000",
};

/** The repository, in memory. One account per workspace, as the unique index enforces. */
function fakeAccounts() {
  const rows = new Map<string, ConnectedAccount>();
  let connections = 0;
  /** The row, while it is still that connection. */
  const same = (workspaceId: string, { connectedAt }: Connection) => {
    const row = rows.get(workspaceId);
    return row?.connectedAt.getTime() === connectedAt.getTime() ? row : undefined;
  };

  const repository = {
    async find(workspaceId: string) {
      return rows.get(workspaceId) ?? null;
    },
    async connect(workspaceId: string, provider: string, input: ConnectedAccountInput) {
      connections += 1;
      const row: ConnectedAccount = {
        id: `account-${workspaceId}`,
        workspaceId,
        provider,
        ...input,
        scopes: [...input.scopes],
        reauthorizationRequiredAt: null,
        connectedAt: new Date(Date.parse("2026-12-24T00:00:00Z") + connections),
        updatedAt: new Date("2026-12-24T00:00:00Z"),
      };
      rows.set(workspaceId, row);
      return row;
    },
    async saveRefreshedTokens(
      workspaceId: string,
      _provider: string,
      connection: Connection,
      tokens: RefreshedTokens,
    ) {
      const row = same(workspaceId, connection);
      if (!row) return false;
      rows.set(workspaceId, {
        ...row,
        accessTokenCiphertext: tokens.accessTokenCiphertext,
        accessTokenExpiresAt: tokens.accessTokenExpiresAt,
        refreshTokenCiphertext: tokens.refreshTokenCiphertext ?? row.refreshTokenCiphertext,
      });
      return true;
    },
    async markReauthorizationRequired(
      workspaceId: string,
      _provider: string,
      connection: Connection & Partial<RefreshedWith>,
      at: Date,
    ) {
      const row = same(workspaceId, connection);
      const { refreshTokenCiphertext: refused } = connection;
      if (!row || (refused !== undefined && refused !== row.refreshTokenCiphertext)) return false;
      rows.set(workspaceId, { ...row, reauthorizationRequiredAt: at });
      return true;
    },
    async disconnect(workspaceId: string) {
      return rows.delete(workspaceId);
    },
  };

  return { repository: repository as unknown as ConnectedAccountRepository, rows };
}

function setup(settings: SpotifySettings = configured) {
  const spotify = new FakeSpotifyApi();
  const { repository, rows } = fakeAccounts();
  const cipher = new TokenCipher(SECRET);
  const clock = { now: new Date("2026-12-24T12:00:00Z") };

  const service = new SpotifyConnectionService(
    repository,
    spotify,
    cipher,
    new InMemoryPendingAuthorizations(),
    settings,
    () => clock.now,
  );

  const advance = (milliseconds: number) => {
    clock.now = new Date(clock.now.getTime() + milliseconds);
  };

  /** Runs the whole connect flow, as a browser going to Spotify and back would. */
  const connect = async (workspaceId = "w1", userId = "u1") => {
    const { authorizeUrl } = service.beginAuthorization(workspaceId, userId);
    const state = new URL(authorizeUrl).searchParams.get("state") ?? "";
    return service.completeAuthorization({ state, code: spotify.code });
  };

  return { service, spotify, rows, cipher, advance, connect };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("connecting", () => {
  it("sends the browser to Spotify with a challenge only this attempt can answer", async () => {
    const { service, spotify } = setup();

    const { authorizeUrl } = service.beginAuthorization("w1", "u1");
    const params = new URL(authorizeUrl).searchParams;
    await service.completeAuthorization({
      state: params.get("state") ?? "",
      code: spotify.code,
    });

    // The verifier sent to redeem the code hashes to the challenge that went
    // out in the URL — which is the whole of PKCE.
    const [exchange] = spotify.exchanges;
    expect(codeChallengeFor(exchange?.codeVerifier ?? "")).toBe(params.get("code_challenge"));
    expect(exchange).toMatchObject({ clientId: "client-id", redirectUri: REDIRECT });
    expect(params.get("redirect_uri")).toBe(REDIRECT);
  });

  it("stores the account against the workspace that started the attempt", async () => {
    const { connect, rows, service } = setup();

    expect(await connect("w1")).toEqual({ outcome: "connected", detail: null });

    expect(rows.get("w1")).toMatchObject({
      userId: "u1",
      provider: "spotify",
      externalAccountId: "spotify-account-1",
      displayName: "Test DJ",
    });
    expect(await service.status("w1")).toMatchObject({
      configured: true,
      connected: true,
      needsReconnect: false,
      displayName: "Test DJ",
      // 180 days from authorization, which is when Spotify retires the grant.
      expiresAt: "2027-06-22T12:00:00.000Z",
    });
    expect((await service.status("w2")).connected).toBe(false);
  });

  it("stores the tokens encrypted", async () => {
    const { connect, rows, cipher } = setup();

    await connect();

    const row = rows.get("w1");
    expect(JSON.stringify(row)).not.toContain("access-1");
    expect(JSON.stringify(row)).not.toContain("refresh-1");
    expect(cipher.decrypt(row?.accessTokenCiphertext ?? "")).toBe("access-1");
    expect(cipher.decrypt(row?.refreshTokenCiphertext ?? "")).toBe("refresh-1");
  });

  it("accepts a state once", async () => {
    // A replayed callback must not redeem anything or overwrite the account.
    const { service, spotify } = setup();
    const { authorizeUrl } = service.beginAuthorization("w1", "u1");
    const state = new URL(authorizeUrl).searchParams.get("state") ?? "";

    await service.completeAuthorization({ state, code: spotify.code });
    const replay = await service.completeAuthorization({ state, code: spotify.code });

    expect(replay.outcome).toBe("expired");
    expect(spotify.exchanges).toHaveLength(1);
  });

  it("rejects a state it never issued", async () => {
    const { service, spotify, rows } = setup();

    const result = await service.completeAuthorization({ state: "forged", code: spotify.code });

    expect(result.outcome).toBe("expired");
    expect(spotify.exchanges).toHaveLength(0);
    expect(rows.size).toBe(0);
  });

  it("rejects a callback with no state at all", async () => {
    const { service, spotify } = setup();

    expect((await service.completeAuthorization({ code: spotify.code })).outcome).toBe("expired");
    expect(spotify.exchanges).toHaveLength(0);
  });

  it("gives an attempt ten minutes", async () => {
    const { service, spotify, advance, rows } = setup();
    const { authorizeUrl } = service.beginAuthorization("w1", "u1");
    const state = new URL(authorizeUrl).searchParams.get("state") ?? "";

    advance(11 * MINUTE);

    expect((await service.completeAuthorization({ state, code: spotify.code })).outcome).toBe(
      "expired",
    );
    expect(rows.size).toBe(0);
  });

  it("reports a refusal as a refusal, and spends the state", async () => {
    const { service, spotify, rows } = setup();
    const { authorizeUrl } = service.beginAuthorization("w1", "u1");
    const state = new URL(authorizeUrl).searchParams.get("state") ?? "";

    const denied = await service.completeAuthorization({ state, error: "access_denied" });

    expect(denied).toEqual({ outcome: "denied", detail: null });
    expect(rows.size).toBe(0);
    // Pressing Cancel and then replaying the callback with a code gets nowhere.
    expect((await service.completeAuthorization({ state, code: spotify.code })).outcome).toBe(
      "expired",
    );
  });

  it("fails without storing anything when Spotify will not redeem the code", async () => {
    const { service, rows } = setup();
    const { authorizeUrl } = service.beginAuthorization("w1", "u1");
    const state = new URL(authorizeUrl).searchParams.get("state") ?? "";

    const result = await service.completeAuthorization({ state, code: "wrong-code" });

    expect(result.outcome).toBe("failed");
    expect(result.detail).not.toContain("wrong-code");
    expect(rows.size).toBe(0);
  });

  it("keeps an unexpected error's text out of the log line", async () => {
    // Only our own errors have fixed messages. Anything else could be
    // carrying the code or a token in its text.
    const { service, spotify } = setup();
    const { authorizeUrl } = service.beginAuthorization("w1", "u1");
    const state = new URL(authorizeUrl).searchParams.get("state") ?? "";
    spotify.failNextWith = new Error(`boom while sending code=${spotify.code}`);

    const result = await service.completeAuthorization({ state, code: spotify.code });

    expect(result).toEqual({ outcome: "failed", detail: "unexpected error" });
  });

  it("replaces the old account when connecting again", async () => {
    const { connect, rows, cipher, spotify } = setup();
    await connect();
    spotify.profile = { accountId: "spotify-account-2", displayName: "Other" };

    await connect();

    expect(rows.size).toBe(1);
    expect(rows.get("w1")).toMatchObject({ externalAccountId: "spotify-account-2" });
    expect(cipher.decrypt(rows.get("w1")?.refreshTokenCiphertext ?? "")).toBe("refresh-2");
  });

  it("sends the browser back to the web app with the outcome", () => {
    const { service } = setup();

    expect(service.redirectAfterCallback("connected")).toBe(
      "http://localhost:3000/?spotify=connected",
    );
  });
});

describe("without a Spotify app configured", () => {
  const unconfigured: SpotifySettings = { ...configured, clientId: undefined };

  it("says so in the status instead of failing", async () => {
    const { service } = setup(unconfigured);

    expect(await service.status("w1")).toMatchObject({ configured: false, connected: false });
  });

  it("will not start a connect attempt", () => {
    const { service } = setup(unconfigured);

    expect(() => service.beginAuthorization("w1", "u1")).toThrow(SpotifyNotConfiguredError);
  });
});

describe("using the connection", () => {
  it("refuses when nothing is connected", async () => {
    const { service } = setup();

    await expect(service.withAccessToken("w1", async (token) => token)).rejects.toBeInstanceOf(
      SpotifyNotConnectedError,
    );
  });

  it("uses the stored token while it is fresh", async () => {
    const { service, spotify, connect } = setup();
    await connect();

    expect(await service.withAccessToken("w1", async (token) => token)).toBe("access-1");
    expect(spotify.refreshCalls).toBe(0);
  });

  it("refreshes a token that is about to expire, and keeps the new one", async () => {
    const { service, spotify, connect, advance, rows, cipher } = setup();
    await connect();
    advance(HOUR - 30_000);

    expect(await service.withAccessToken("w1", async (token) => token)).toBe("access-2");
    expect(cipher.decrypt(rows.get("w1")?.accessTokenCiphertext ?? "")).toBe("access-2");
    // Not rotated, so the refresh token on file must still be the first one.
    expect(cipher.decrypt(rows.get("w1")?.refreshTokenCiphertext ?? "")).toBe("refresh-1");

    // And the next call rides on it instead of refreshing again.
    await service.withAccessToken("w1", async (token) => token);
    expect(spotify.refreshCalls).toBe(1);
  });

  it("keeps a rotated refresh token, because the old one is dead", async () => {
    const { service, spotify, connect, advance, rows, cipher } = setup();
    await connect();
    spotify.rotatesRefreshTokens = true;
    advance(2 * HOUR);

    await service.withAccessToken("w1", async (token) => token);
    expect(cipher.decrypt(rows.get("w1")?.refreshTokenCiphertext ?? "")).toBe("refresh-2");

    // The proof: a second refresh works, which it would not with the old one.
    advance(2 * HOUR);
    expect(await service.withAccessToken("w1", async (token) => token)).toBe("access-3");
  });

  it("refreshes once when several requests find the token stale together", async () => {
    // With rotation on, a second refresh would be spending a dead token.
    const { service, spotify, connect, advance } = setup();
    await connect();
    spotify.rotatesRefreshTokens = true;
    advance(2 * HOUR);

    const tokens = await Promise.all([
      service.withAccessToken("w1", async (token) => token),
      service.withAccessToken("w1", async (token) => token),
      service.withAccessToken("w1", async (token) => token),
    ]);

    expect(new Set(tokens)).toEqual(new Set(["access-2"]));
    expect(spotify.refreshCalls).toBe(1);
  });

  it("recovers when Spotify drops a token before its time", async () => {
    const { service, spotify, connect } = setup();
    await connect();
    spotify.revokeAccessTokens();

    const result = await service.withAccessToken("w1", (token) => spotify.getProfile(token));

    expect(result.accountId).toBe("spotify-account-1");
    expect(spotify.refreshCalls).toBe(1);
  });

  it("marks the connection dead when Spotify refuses the refresh token", async () => {
    const { service, spotify, connect, advance } = setup();
    await connect();
    spotify.revokeGrant();
    advance(2 * HOUR);

    await expect(
      service.withAccessToken("w1", (token) => spotify.getProfile(token)),
    ).rejects.toBeInstanceOf(SpotifyReconnectRequiredError);
    expect(await service.status("w1")).toMatchObject({ connected: true, needsReconnect: true });

    // And it stops asking: a dead grant is not retried on every request.
    const before = spotify.refreshCalls;
    await expect(service.withAccessToken("w1", async (token) => token)).rejects.toBeInstanceOf(
      SpotifyReconnectRequiredError,
    );
    expect(spotify.refreshCalls).toBe(before);
  });

  it("does not declare the connection dead over a failed request", async () => {
    // A timeout or a 5xx says nothing about the token. Spotify: keep it.
    const { service, spotify, connect, advance } = setup();
    await connect();
    advance(2 * HOUR);
    spotify.failNextWith = new SpotifyUpstreamError("Spotify could not be reached");

    await expect(service.withAccessToken("w1", async (token) => token)).rejects.toBeInstanceOf(
      SpotifyUpstreamError,
    );

    expect((await service.status("w1")).needsReconnect).toBe(false);
    expect(await service.withAccessToken("w1", async (token) => token)).toBe("access-2");
  });

  it("treats a grant past 180 days as needing a reconnect, without asking Spotify", async () => {
    const { service, spotify, connect, advance } = setup();
    await connect();
    advance(181 * DAY);

    expect((await service.status("w1")).needsReconnect).toBe(true);
    await expect(service.withAccessToken("w1", async (token) => token)).rejects.toBeInstanceOf(
      SpotifyReconnectRequiredError,
    );
    expect(spotify.refreshCalls).toBe(0);
  });

  it("asks for a reconnect when the stored tokens can no longer be read", async () => {
    // What a changed AUTH_SECRET looks like from here.
    const { service, connect, rows, advance } = setup();
    await connect();
    const row = rows.get("w1");
    if (row) {
      const other = new TokenCipher("another-secret-that-is-also-32-characters-long");
      rows.set("w1", {
        ...row,
        accessTokenCiphertext: other.encrypt("x"),
        refreshTokenCiphertext: other.encrypt("y"),
      });
    }
    advance(MINUTE);

    await expect(service.withAccessToken("w1", async (token) => token)).rejects.toBeInstanceOf(
      SpotifyReconnectRequiredError,
    );
  });

  it("passes through a failure that is not about the token", async () => {
    const { service, connect, spotify } = setup();
    await connect();

    await expect(
      service.withAccessToken("w1", async () => {
        throw new Error("the caller's own problem");
      }),
    ).rejects.toThrow("the caller's own problem");
    expect(spotify.refreshCalls).toBe(0);
  });
});

describe("the key for the browser tab", () => {
  it("is one that Spotify still takes, for the user who connected", async () => {
    const { service, spotify, connect, advance } = setup();
    await connect();
    expect(await service.tokenForTab("w1", "u1")).toBe("access-1");

    // The player asks again when its key has run out, and gets another.
    advance(HOUR);
    const next = await service.tokenForTab("w1", "u1");
    expect(next).toBe("access-2");
    expect(spotify.accessTokens).toContain(next);
  });

  it("is a new one when Spotify refused the last, however much was left of that", async () => {
    const { service, spotify, connect } = setup();
    await connect();
    expect(await service.tokenForTab("w1", "u1", true)).toBe("access-2");
    expect(spotify.refreshCalls).toBe(1);
    // And then that one, for whoever asks.
    expect(await service.tokenForTab("w1", "u1")).toBe("access-2");
    expect(spotify.refreshCalls).toBe(1);
  });

  it("is not one that runs out in a moment", async () => {
    const { service, connect, advance } = setup();
    await connect();
    advance(HOUR - 6 * MINUTE);
    expect(await service.tokenForTab("w1", "u1")).toBe("access-1");
    advance(2 * MINUTE);
    // Good for a call of the server's own, and no more than that.
    expect(await service.withAccessToken("w1", async (token) => token)).toBe("access-1");
    expect(await service.tokenForTab("w1", "u1")).toBe("access-2");
  });

  it("is given to nobody else in the workspace, and neither is the tab let in", async () => {
    const { service, connect } = setup();
    await connect();

    await expect(service.tokenForTab("w1", "u2")).rejects.toThrow(SpotifyTabPermissionError);
    await expect(service.requireTab("w1", "u2")).rejects.toThrow(SpotifyTabPermissionError);
    await expect(service.requireTab("w1", "u1")).resolves.toBeUndefined();
  });

  it("is not given for a connection that was never asked for it", async () => {
    const { service, spotify, connect } = setup();
    spotify.grantedScopes = [...APP_ONLY_SCOPES];
    await connect();

    await expect(service.tokenForTab("w1", "u1")).rejects.toThrow(SpotifyTabPermissionError);
    // Which goes on doing what it could.
    expect(await service.withAccessToken("w1", async (token) => token)).toBe("access-1");
  });

  it("is not there without a connection that works", async () => {
    const { service, spotify, connect, advance } = setup();
    await expect(service.tokenForTab("w1", "u1")).rejects.toThrow(SpotifyNotConnectedError);

    await connect();
    spotify.revokeGrant();
    advance(HOUR);
    await expect(service.tokenForTab("w1", "u1")).rejects.toThrow(SpotifyReconnectRequiredError);
  });
});

describe("a connection that is replaced while Spotify is being asked for a token", () => {
  /** Renewing takes until `answer` is called, as Spotify has it by then. */
  function slowly(spotify: FakeSpotifyApi) {
    const refresh = spotify.refresh.bind(spotify);
    let answer!: () => void;
    const isAnswered = new Promise<void>((resolve) => (answer = resolve));
    spotify.refresh = async (input) => {
      spotify.refresh = refresh;
      await isAnswered;
      return refresh(input);
    };
    return () => answer();
  }
  const stored = ({ rows, cipher }: ReturnType<typeof setup>) => {
    const row = rows.get("w1")!;
    return {
      userId: row.userId,
      access: cipher.decrypt(row.accessTokenCiphertext),
      isMarked: row.reauthorizationRequiredAt !== null,
    };
  };

  it("keeps its own tokens, and nobody is given those of the other", async () => {
    const it = setup();
    const { service, spotify, connect, advance } = it;
    spotify.rotatesRefreshTokens = true;
    await connect("w1", "u1");
    advance(HOUR);
    const answer = slowly(spotify);
    const forTheFirst = service.tokenForTab("w1", "u1");
    const forACall = service.withAccessToken("w1", async (token) => token);
    await Promise.resolve();

    await connect("w1", "u2");
    const { access } = stored(it);
    answer();

    await expect(forTheFirst).rejects.toThrow(SpotifyTabPermissionError);
    expect(await forACall).toBe(access);
    expect(stored(it)).toEqual({ userId: "u2", access, isMarked: false });
    expect(await service.tokenForTab("w1", "u2")).toBe(access);
  });

  it("is not taken to have ended because the other one has", async () => {
    const it = setup();
    const { service, spotify, connect, advance } = it;
    await connect("w1", "u1");
    advance(HOUR);
    const answer = slowly(spotify);
    const late = service.withAccessToken("w1", async (token) => token);
    await Promise.resolve();

    spotify.revokeGrant();
    await connect("w1", "u2");
    answer();

    // It goes on with the one that there is.
    const { access, isMarked } = stored(it);
    expect(await late).toBe(access);
    expect(isMarked).toBe(false);
  });

  it("gives nothing when it was removed", async () => {
    const { service, spotify, connect, advance } = setup();
    await connect();
    advance(HOUR);
    const answer = slowly(spotify);
    const late = service.tokenForTab("w1", "u1");
    await Promise.resolve();

    await service.disconnect("w1");
    answer();

    await expect(late).rejects.toThrow(SpotifyNotConnectedError);
  });
});

describe("two requests that renew the token, one of them from an old reading", () => {
  /** What the next `find` answers with is from now, and comes when it is called for. */
  function readsLate({ rows }: ReturnType<typeof setup>) {
    const row = rows.get("w1")!;
    const get = rows.get.bind(rows);
    rows.get = (key) => {
      rows.get = get;
      return key === "w1" ? row : get(key);
    };
  }

  it("does not take the connection to have ended", async () => {
    const it = setup();
    const { service, spotify, rows, connect, advance } = it;
    spotify.rotatesRefreshTokens = true;
    await connect();
    advance(HOUR);
    const old = rows.get("w1")!;
    const renewed = await service.withAccessToken("w1", async (token) => token);
    const now = rows.get("w1")!;
    expect(now.refreshTokenCiphertext).not.toBe(old.refreshTokenCiphertext);

    // It read the connection before that, and goes on only now.
    rows.set("w1", old);
    readsLate(it);
    rows.set("w1", now);

    expect(await service.tokenForTab("w1", "u1")).toBe(renewed);
    expect(rows.get("w1")!.reauthorizationRequiredAt).toBeNull();
  });

  it("does when Spotify refuses what was just renewed", async () => {
    const { service, spotify, rows, connect } = setup();
    spotify.rotatesRefreshTokens = true;
    await connect();
    await expect(
      service.withAccessToken("w1", async () => {
        throw new SpotifyUnauthorizedError();
      }),
    ).rejects.toThrow(SpotifyReconnectRequiredError);
    expect(rows.get("w1")!.reauthorizationRequiredAt).not.toBeNull();
  });
});

describe("disconnecting", () => {
  it("forgets the account and its tokens", async () => {
    const { service, connect, rows } = setup();
    await connect();

    await service.disconnect("w1");

    expect(rows.size).toBe(0);
    expect(await service.status("w1")).toMatchObject({ connected: false, displayName: null });
    await expect(service.withAccessToken("w1", async (token) => token)).rejects.toBeInstanceOf(
      SpotifyNotConnectedError,
    );
  });

  it("leaves another workspace's connection alone", async () => {
    const { service, connect, rows } = setup();
    await connect("w1");
    await connect("w2");

    await service.disconnect("w1");

    expect([...rows.keys()]).toEqual(["w2"]);
  });
});
