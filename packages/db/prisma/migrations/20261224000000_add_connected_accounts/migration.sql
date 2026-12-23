-- A service linked to a workspace as an integration (plan §7.1, ADR-0013).
-- Spotify is the only provider. Tokens are stored as AES-256-GCM ciphertext;
-- the plaintext never reaches this table.
CREATE TABLE "connected_accounts" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "externalAccountId" TEXT NOT NULL,
    "displayName" TEXT,
    "accessTokenCiphertext" TEXT NOT NULL,
    "refreshTokenCiphertext" TEXT NOT NULL,
    "scopes" TEXT[],
    "accessTokenExpiresAt" TIMESTAMP(3) NOT NULL,
    "refreshTokenExpiresAt" TIMESTAMP(3),
    "reauthorizationRequiredAt" TIMESTAMP(3),
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "connected_accounts_pkey" PRIMARY KEY ("id")
);

-- One account per provider per workspace: reconnecting replaces the row.
CREATE UNIQUE INDEX "connected_accounts_workspaceId_provider_key"
  ON "connected_accounts"("workspaceId", "provider");

ALTER TABLE "connected_accounts"
  ADD CONSTRAINT "connected_accounts_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- When a track was last checked against its provider, and a digest of what
-- the provider supplied then. Both null on every existing row: nothing has
-- been synced, and a Serato-imported row is not the provider's copy.
ALTER TABLE "tracks" ADD COLUMN "sourceSyncedAt" TIMESTAMP(3);
ALTER TABLE "tracks" ADD COLUMN "sourceMetadataHash" TEXT;
