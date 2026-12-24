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

  async saveRefreshedTokens(
    workspaceId: string,
    provider: string,
    tokens: RefreshedTokens,
  ): Promise<void> {
    await this.prisma.connectedAccount.updateMany({
      where: { workspaceId, provider },
      data: {
        accessTokenCiphertext: tokens.accessTokenCiphertext,
        accessTokenExpiresAt: tokens.accessTokenExpiresAt,
        ...(tokens.refreshTokenCiphertext === null
          ? {}
          : { refreshTokenCiphertext: tokens.refreshTokenCiphertext }),
      },
    });
  }

  async markReauthorizationRequired(
    workspaceId: string,
    provider: string,
    at: Date,
  ): Promise<void> {
    await this.prisma.connectedAccount.updateMany({
      where: { workspaceId, provider },
      data: { reauthorizationRequiredAt: at },
    });
  }

  /** Removes the account and its tokens. Imported tracks are not touched. */
  async disconnect(workspaceId: string, provider: string): Promise<boolean> {
    const { count } = await this.prisma.connectedAccount.deleteMany({
      where: { workspaceId, provider },
    });
    return count > 0;
  }
}
