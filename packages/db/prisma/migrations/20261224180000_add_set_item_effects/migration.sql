-- Effect clips on set items — ADR-0015. A filter sweep, an echo, an EQ cut,
-- laid over a stretch of one track in one set and positioned in seconds from
-- the start of that track's audio.

-- CreateTable
CREATE TABLE "set_item_effects" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "setId" UUID NOT NULL,
    "setItemId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "startSeconds" DECIMAL(8,3) NOT NULL,
    "durationSeconds" DECIMAL(8,3) NOT NULL,
    "params" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "set_item_effects_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "set_item_effects_workspaceId_idx" ON "set_item_effects"("workspaceId");

-- CreateIndex
CREATE INDEX "set_item_effects_setId_idx" ON "set_item_effects"("setId");

-- CreateIndex
CREATE INDEX "set_item_effects_setItemId_idx" ON "set_item_effects"("setItemId");

-- AddForeignKey
ALTER TABLE "set_item_effects" ADD CONSTRAINT "set_item_effects_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "set_item_effects" ADD CONSTRAINT "set_item_effects_setId_fkey" FOREIGN KEY ("setId") REFERENCES "sets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "set_item_effects" ADD CONSTRAINT "set_item_effects_setItemId_fkey" FOREIGN KEY ("setItemId") REFERENCES "set_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Plan §7.4's check constraints, which Prisma cannot express. The contract
-- refuses both before they reach a row; these are for every other writer.
--
-- No upper bound, and nothing about `kind` or `params`: those are the
-- contract's to widen, and a constraint here would make each a migration.
ALTER TABLE "set_item_effects"
  ADD CONSTRAINT "set_item_effects_start_not_negative" CHECK ("startSeconds" >= 0);

ALTER TABLE "set_item_effects"
  ADD CONSTRAINT "set_item_effects_duration_positive" CHECK ("durationSeconds" > 0);
