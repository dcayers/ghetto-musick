import {
  SPOTIFY_PROVIDER,
  grantsSpotifyTab,
  type SpotifyAuthorizationDto,
  type SpotifyCallbackOutcome,
  type SpotifyCallbackQuery,
  type SpotifyConnectionDto,
} from "@flowgraph/contracts";
import type { ConnectedAccount } from "@flowgraph/db";

import type { SpotifySettings } from "../../config/env.js";
import type {
  ConnectedAccountRepository,
  Connection,
  RefreshedWith,
} from "../connected-account.repository.js";
import { TokenDecryptError, type TokenCipher } from "../token-cipher.js";
import type { PendingAuthorizationStore } from "./pending-authorizations.js";
import { buildAuthorizeUrl, codeChallengeFor, createCodeVerifier, createState } from "./pkce.js";
import {
  SpotifyError,
  SpotifyGrantRejectedError,
  SpotifyUnauthorizedError,
  type SpotifyApi,
} from "./spotify-api.js";

/**
 * The Spotify connection for a workspace — plan §13.1, §13.3, ADR-0013.
 *
 * Owns the three things that involve a token: getting one (the PKCE connect
 * flow), keeping it usable (refresh), and giving it up (disconnect). Nothing
 * outside this class reads a stored token; callers ask for work to be done
 * *with* one through `withAccessToken`, and the token is decrypted for the
 * length of that call. The exception is `tokenForTab`.
 *
 * Plain class, plain interfaces, no framework types — ADR-0002 rule 3.
 */

/** No Spotify app client id in the environment. Only the operator can fix it. */
export class SpotifyNotConfiguredError extends Error {
  constructor() {
    super("Spotify is not set up on this install: SPOTIFY_CLIENT_ID is not configured");
    this.name = "SpotifyNotConfiguredError";
  }
}

export class SpotifyNotConnectedError extends Error {
  constructor() {
    super("Spotify is not connected.");
    this.name = "SpotifyNotConnectedError";
  }
}

/** Connected once, but Spotify no longer honours it. The user has to connect again. */
export class SpotifyReconnectRequiredError extends Error {
  constructor() {
    super("Spotify access has expired or been withdrawn. Connect Spotify again.");
    this.name = "SpotifyReconnectRequiredError";
  }
}

/** This connection, or this user of it, may not play in the browser. */
export class SpotifyTabPermissionError extends Error {
  constructor(isAnotherUser: boolean) {
    super(
      isAnotherUser
        ? "Only the person who connected Spotify can play it in this tab."
        : "Spotify has not given FlowGraph permission to play in this tab. " +
            "Connect Spotify again to allow it.",
    );
    this.name = "SpotifyTabPermissionError";
  }
}

/** How long the user has to get through Spotify's consent screen. */
const PENDING_TTL_MS = 10 * 60 * 1000;

/**
 * Refresh this long before the token actually expires, so one handed out now
 * is still good by the time a slow request has used it.
 */
const EXPIRY_MARGIN_MS = 60 * 1000;

/** The same for one that is given away, to a player that goes on using it. */
const TAB_EXPIRY_MARGIN_MS = 5 * 60 * 1000;

/**
 * Spotify retires a refresh token 180 days after the user authorized, and
 * refreshing does not move that date (Spotify, 2026-06-18).
 */
const REFRESH_TOKEN_LIFETIME_MS = 180 * 24 * 60 * 60 * 1000;

export interface CallbackResult {
  readonly outcome: SpotifyCallbackOutcome;
  /** Why it failed, for the server log. Never contains a code or a token. */
  readonly detail: string | null;
}

export class SpotifyConnectionService {
  /**
   * Refreshes in flight, by connection. Two requests that both find the token
   * stale must not both redeem the refresh token: Spotify may rotate it, and
   * the loser would then be holding one that no longer works. §13.3 asks for
   * a distributed lock; with one process, sharing the promise is that lock.
   */
  private readonly refreshing = new Map<string, Promise<string | null>>();

  constructor(
    private readonly accounts: ConnectedAccountRepository,
    private readonly api: SpotifyApi,
    private readonly cipher: TokenCipher,
    private readonly pending: PendingAuthorizationStore,
    private readonly settings: SpotifySettings,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async status(workspaceId: string): Promise<SpotifyConnectionDto> {
    const configured = this.settings.clientId !== undefined;
    const account = await this.accounts.find(workspaceId, SPOTIFY_PROVIDER);

    if (account === null) {
      return {
        configured,
        connected: false,
        needsReconnect: false,
        displayName: null,
        scopes: [],
        connectedAt: null,
        expiresAt: null,
      };
    }

    return {
      configured,
      connected: true,
      needsReconnect: this.isDead(account),
      displayName: account.displayName,
      scopes: account.scopes,
      connectedAt: account.connectedAt.toISOString(),
      expiresAt: account.refreshTokenExpiresAt?.toISOString() ?? null,
    };
  }

  /**
   * Starts a connect attempt and says where to send the browser.
   *
   * The verifier is kept here, keyed by a state value only this attempt
   * knows. Nothing about the attempt is stored in the database: until
   * Spotify sends the user back there is nothing worth keeping.
   */
  beginAuthorization(workspaceId: string, userId: string): SpotifyAuthorizationDto {
    const clientId = this.requireClientId();

    const state = createState();
    const codeVerifier = createCodeVerifier();
    this.pending.put(state, {
      workspaceId,
      userId,
      codeVerifier,
      expiresAt: new Date(this.now().getTime() + PENDING_TTL_MS),
    });

    return {
      authorizeUrl: buildAuthorizeUrl({
        clientId,
        redirectUri: this.settings.redirectUri,
        state,
        codeChallenge: codeChallengeFor(codeVerifier),
      }),
    };
  }

  /**
   * Finishes a connect attempt from what Spotify appended to the redirect.
   *
   * Never throws. The caller is a browser mid-redirect with no way to show an
   * error body, so every ending — including the unexpected ones — is one of
   * four outcomes the web app has words for.
   *
   * The workspace comes from the pending attempt, not from the request. An
   * attempt is only ever created by an authenticated call, the state is 256
   * random bits and single-use, and the code Spotify issued is worthless
   * without the verifier held here.
   */
  async completeAuthorization(query: SpotifyCallbackQuery): Promise<CallbackResult> {
    if (query.state === undefined) {
      return { outcome: "expired", detail: "callback carried no state" };
    }

    // Taken before anything else is looked at, so a state is spent by its
    // first use whatever that use turns out to be.
    const attempt = this.pending.take(query.state, this.now());
    if (attempt === null) {
      return { outcome: "expired", detail: "unknown, expired or already used state" };
    }

    if (query.error !== undefined) {
      // `access_denied` is the user pressing Cancel. Anything else is a
      // misconfiguration Spotify is reporting through the same parameter.
      return query.error === "access_denied"
        ? { outcome: "denied", detail: null }
        : { outcome: "failed", detail: "Spotify returned an authorization error" };
    }

    const clientId = this.settings.clientId;
    if (query.code === undefined || clientId === undefined) {
      return { outcome: "failed", detail: "callback carried no code" };
    }

    try {
      const grant = await this.api.exchangeCode({
        clientId,
        code: query.code,
        codeVerifier: attempt.codeVerifier,
        redirectUri: this.settings.redirectUri,
      });
      if (grant.refreshToken === null) {
        return { outcome: "failed", detail: "Spotify issued no refresh token" };
      }

      const profile = await this.api.getProfile(grant.accessToken);
      const now = this.now();

      await this.accounts.connect(attempt.workspaceId, SPOTIFY_PROVIDER, {
        userId: attempt.userId,
        externalAccountId: profile.accountId,
        displayName: profile.displayName,
        accessTokenCiphertext: this.cipher.encrypt(grant.accessToken),
        refreshTokenCiphertext: this.cipher.encrypt(grant.refreshToken),
        scopes: grant.scopes,
        accessTokenExpiresAt: new Date(now.getTime() + grant.expiresInSeconds * 1000),
        refreshTokenExpiresAt: new Date(now.getTime() + REFRESH_TOKEN_LIFETIME_MS),
      });

      return { outcome: "connected", detail: null };
    } catch (error) {
      // Only our own error classes are quoted: their messages are fixed
      // strings. Anything else might be carrying a value it should not.
      return {
        outcome: "failed",
        detail: error instanceof SpotifyError ? error.message : "unexpected error",
      };
    }
  }

  /** Where the callback sends the browser, with the outcome for the web app to read. */
  redirectAfterCallback(outcome: SpotifyCallbackOutcome): string {
    const url = new URL(this.settings.webAppUrl);
    url.searchParams.set("spotify", outcome);
    return url.toString();
  }

  /**
   * Forgets the account and its tokens.
   *
   * Tracks already imported stay: they are the user's library now, referenced
   * by their graphs and sets, and plan §26 requires that disconnecting never
   * deletes that work. Spotify has no endpoint for an app to revoke its own
   * grant, so the grant itself lives on until the user removes it under Apps
   * in their Spotify account — the web app says so.
   */
  async disconnect(workspaceId: string): Promise<void> {
    await this.accounts.disconnect(workspaceId, SPOTIFY_PROVIDER);
  }

  /**
   * Runs `call` with a working access token.
   *
   * Refreshes first if the stored token is stale. If Spotify still answers
   * 401 — a token revoked before its time — refreshes once more and retries;
   * a second 401 means the connection is gone, and it is marked so instead of
   * being retried on every request from here on.
   */
  async withAccessToken<T>(
    workspaceId: string,
    call: (accessToken: string) => Promise<T>,
  ): Promise<T> {
    const { token } = await this.accessToken(workspaceId, false);
    try {
      return await call(token);
    } catch (error) {
      if (!(error instanceof SpotifyUnauthorizedError)) throw error;
    }

    const fresh = await this.accessToken(workspaceId, true);
    try {
      return await call(fresh.token);
    } catch (error) {
      if (!(error instanceof SpotifyUnauthorizedError)) throw error;
      // Whatever its refresh token is by now: one was just redeemed.
      const { connectedAt } = fresh.account;
      await this.markEnded(workspaceId, { connectedAt });
      throw new SpotifyReconnectRequiredError();
    }
  }

  /**
   * An access token to give away, for Spotify's player in the user's browser —
   * ADR-0014, amendment on the tab.
   *
   * Only to whoever connected the account: it reads their playlists and controls
   * their Spotify, and being in the same workspace is no reason to hold that. And
   * only when they were asked for playing in the browser. It runs out within the
   * hour, and what makes new ones never leaves this class.
   *
   * The token is that of the connection these questions were asked of, also when
   * another takes its place meanwhile. Then they are asked again.
   *
   * `isFresh` for a new one whatever is left of the last, which Spotify refused.
   */
  async tokenForTab(workspaceId: string, userId: string, isFresh = false): Promise<string> {
    const account = await this.usableInTab(workspaceId, userId);
    const isNew = isFresh || this.leftOf(account) <= TAB_EXPIRY_MARGIN_MS;
    // Null when it has another by now, and that is a new one as well.
    return (await this.tokenOf(account, isNew)) ?? this.tokenForTab(workspaceId, userId);
  }

  /** Rejects as `tokenForTab` does when this user may not play in the browser. */
  async requireTab(workspaceId: string, userId: string): Promise<void> {
    await this.usableInTab(workspaceId, userId);
  }

  private async usableInTab(workspaceId: string, userId: string): Promise<ConnectedAccount> {
    const account = await this.usable(workspaceId);
    if (account.userId !== userId) throw new SpotifyTabPermissionError(true);
    if (!grantsSpotifyTab(account.scopes)) throw new SpotifyTabPermissionError(false);
    return account;
  }

  private async accessToken(
    workspaceId: string,
    forceRefresh: boolean,
  ): Promise<{ token: string; account: ConnectedAccount }> {
    const account = await this.usable(workspaceId);
    const token = await this.tokenOf(account, forceRefresh);
    return token === null ? this.accessToken(workspaceId, false) : { token, account };
  }

  /** The connection there is now, when it is one that works. */
  private async usable(workspaceId: string): Promise<ConnectedAccount> {
    this.requireClientId();
    const account = await this.accounts.find(workspaceId, SPOTIFY_PROVIDER);
    if (account === null) throw new SpotifyNotConnectedError();
    if (this.isDead(account)) throw new SpotifyReconnectRequiredError();
    return account;
  }

  /** For how long its access token is good yet, in ms. */
  private leftOf({ accessTokenExpiresAt }: ConnectedAccount): number {
    return accessTokenExpiresAt.getTime() - this.now().getTime();
  }

  /**
   * Null when this is not how the connection is any more: it was replaced or
   * removed, or another request has renewed it. Then it has to be read again.
   */
  private async tokenOf(account: ConnectedAccount, forceRefresh: boolean): Promise<string | null> {
    const fresh = this.leftOf(account) > EXPIRY_MARGIN_MS;
    if (fresh && !forceRefresh) {
      try {
        return this.cipher.decrypt(account.accessTokenCiphertext);
      } catch (error) {
        if (!(error instanceof TokenDecryptError)) throw error;
        // Falls through to a refresh, which reads the refresh token and
        // reaches the same verdict if that is unreadable too.
      }
    }

    const connection = `${account.workspaceId} ${account.connectedAt.getTime()}`;
    const inFlight = this.refreshing.get(connection);
    if (inFlight !== undefined) return inFlight;

    const refresh = this.refresh(account).finally(() => {
      this.refreshing.delete(connection);
    });
    this.refreshing.set(connection, refresh);
    return refresh;
  }

  private async refresh(account: ConnectedAccount): Promise<string | null> {
    let refreshToken: string;
    try {
      refreshToken = this.cipher.decrypt(account.refreshTokenCiphertext);
    } catch (error) {
      if (!(error instanceof TokenDecryptError)) throw error;
      // The key changed underneath the row (a new AUTH_SECRET). The token is
      // gone as surely as if Spotify had revoked it.
      return this.hasEnded(account);
    }

    try {
      const grant = await this.api.refresh({ clientId: this.requireClientId(), refreshToken });

      const isSaved = await this.accounts.saveRefreshedTokens(
        account.workspaceId,
        SPOTIFY_PROVIDER,
        account,
        {
          accessTokenCiphertext: this.cipher.encrypt(grant.accessToken),
          // Stored before the new access token is used for anything: when
          // Spotify rotates the refresh token the old one is already dead.
          refreshTokenCiphertext:
            grant.refreshToken === null ? null : this.cipher.encrypt(grant.refreshToken),
          accessTokenExpiresAt: new Date(this.now().getTime() + grant.expiresInSeconds * 1000),
        },
      );

      return isSaved ? grant.accessToken : null;
    } catch (error) {
      // Only a refused grant ends the connection. A timeout, a 429 or a 5xx
      // says nothing about the token, and Spotify's guidance is to keep it.
      if (!(error instanceof SpotifyGrantRejectedError)) throw error;
      return this.hasEnded(account);
    }
  }

  /**
   * Its refresh token is not taken any more. When that is still the one it has,
   * the connection is over. When another request has stored a newer one since this
   * was read, nothing is wrong with it, and the answer is null: read it again.
   */
  private async hasEnded(account: ConnectedAccount): Promise<null> {
    const { workspaceId, connectedAt, refreshTokenCiphertext } = account;
    if (await this.markEnded(workspaceId, { connectedAt, refreshTokenCiphertext })) {
      throw new SpotifyReconnectRequiredError();
    }
    return null;
  }

  /** Marked, so that it is not tried on every request. False when it is another by now. */
  private markEnded(
    workspaceId: string,
    connection: Connection & Partial<RefreshedWith>,
  ): Promise<boolean> {
    return this.accounts.markReauthorizationRequired(
      workspaceId,
      SPOTIFY_PROVIDER,
      connection,
      this.now(),
    );
  }

  private isDead(account: ConnectedAccount): boolean {
    if (account.reauthorizationRequiredAt !== null) return true;
    return (
      account.refreshTokenExpiresAt !== null &&
      account.refreshTokenExpiresAt.getTime() <= this.now().getTime()
    );
  }

  private requireClientId(): string {
    if (this.settings.clientId === undefined) throw new SpotifyNotConfiguredError();
    return this.settings.clientId;
  }
}
