import type { ConnectedAccount, PrismaClient } from "@flowgraph/db";
import { newId } from "@flowgraph/contracts";

/**
 * Connected-account persistence.
 *
 * Prisma appears here and nowhere above (ADR-0008), and every method takes
 * `workspaceId` positionally so it cannot be forgotten (plan §16.2).
 *
 * Tokens pass through as ciphertext. This class never sees a plaintext token
 * and has no way to produce one, which keeps the "is it encrypted" question
 * answerable by reading one service instead of every caller.
 */

export interface ConnectedAccountInput {
  readonly userId: string;
  readonly externalAccountId: string;
  readonly displayName: string | null;
  readonly accessTokenCiphertext: string;
  readonly refreshTokenCiphertext: string;
  readonly scopes: readonly string[];
  readonly accessTokenExpiresAt: Date;
  readonly refreshTokenExpiresAt: Date | null;
}

export interface RefreshedTokens {
  readonly accessTokenCiphertext: string;
  /** Null when the provider did not rotate the refresh token. */
  readonly refreshTokenCiphertext: string | null;
  readonly accessTokenExpiresAt: Date;
}

/**
 * One connection, from being made until it is replaced or removed. Another user
 * or another account can take its place while a provider is being asked about it,
 * and what the provider then says is not about the new one.
 */
export type Connection = Pick<ConnectedAccount, "connectedAt">;

/** A connection as it was with this refresh token, which is another after each that is rotated. */
export type RefreshedWith = Connection & Pick<ConnectedAccount, "refreshTokenCiphertext">;

export class ConnectedAccountRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async find(workspaceId: string, provider: string): Promise<ConnectedAccount | null> {
    return this.prisma.connectedAccount.findUnique({
      where: { workspaceId_provider: { workspaceId, provider } },
    });
  }

  /**
   * Stores a fresh authorization, replacing any earlier one.
   *
   * Replacing is the point of reconnecting: the previous tokens are either
   * dead or about to be orphaned, and `reauthorizationRequiredAt` has to
   * clear or the connection would stay marked broken after being fixed.
   */
  async connect(
    workspaceId: string,
    provider: string,
    input: ConnectedAccountInput,
  ): Promise<ConnectedAccount> {
    const data = {
      ...input,
      scopes: [...input.scopes],
      reauthorizationRequiredAt: null,
    };

    return this.prisma.connectedAccount.upsert({
      where: { workspaceId_provider: { workspaceId, provider } },
      create: { id: newId(), workspaceId, provider, ...data },
      update: { ...data, connectedAt: new Date() },
    });
  }

  /** Stores nothing, and answers with false, when the connection is not there any more. */
  async saveRefreshedTokens(
    workspaceId: string,
    provider: string,
    { connectedAt }: Connection,
    tokens: RefreshedTokens,
  ): Promise<boolean> {
    const { count } = await this.prisma.connectedAccount.updateMany({
      where: { workspaceId, provider, connectedAt },
      data: {
        accessTokenCiphertext: tokens.accessTokenCiphertext,
        accessTokenExpiresAt: tokens.accessTokenExpiresAt,
        ...(tokens.refreshTokenCiphertext === null
          ? {}
          : { refreshTokenCiphertext: tokens.refreshTokenCiphertext }),
      },
    });
    return count > 0;
  }

  /**
   * Changes nothing, and answers with false, when the connection is not there any
   * more, or not with the refresh token that was refused.
   */
  async markReauthorizationRequired(
    workspaceId: string,
    provider: string,
    { connectedAt, refreshTokenCiphertext }: Connection & Partial<RefreshedWith>,
    at: Date,
  ): Promise<boolean> {
    const { count } = await this.prisma.connectedAccount.updateMany({
      where: {
        workspaceId,
        provider,
        connectedAt,
        ...(refreshTokenCiphertext === undefined ? {} : { refreshTokenCiphertext }),
      },
      data: { reauthorizationRequiredAt: at },
    });
    return count > 0;
  }

  /** Removes the account and its tokens. Imported tracks are not touched. */
  async disconnect(workspaceId: string, provider: string): Promise<boolean> {
    const { count } = await this.prisma.connectedAccount.deleteMany({
      where: { workspaceId, provider },
    });
    return count > 0;
  }
}
