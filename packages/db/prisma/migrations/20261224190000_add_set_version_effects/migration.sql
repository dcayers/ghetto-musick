-- Effects in published set snapshots — ADR-0015. A version keeps the effect
-- clips its set held, as it keeps the items and the transitions, each tied to
-- a position in the version's own running order.

-- AlterTable
--
-- Nullable, with no default and no backfill. A version published before this
-- recorded nothing about effects, and null says so; 0 would claim its set had
-- none. Adding the column rewrites no row, so the trigger that refuses updates
-- to a snapshot has nothing to refuse.
ALTER TABLE "set_versions" ADD COLUMN     "effectCount" INTEGER;

-- CreateTable
CREATE TABLE "set_version_effects" (
    "id" UUID NOT NULL,
    "setVersionId" UUID NOT NULL,
    "itemPosition" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "startSeconds" DECIMAL(8,3) NOT NULL,
    "durationSeconds" DECIMAL(8,3) NOT NULL,
    "params" JSONB NOT NULL,

    CONSTRAINT "set_version_effects_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "set_version_effects_setVersionId_itemPosition_idx" ON "set_version_effects"("setVersionId", "itemPosition");

-- AddForeignKey
ALTER TABLE "set_version_effects" ADD CONSTRAINT "set_version_effects_setVersionId_fkey" FOREIGN KEY ("setVersionId") REFERENCES "set_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Immutable like the other three snapshot tables, by the function
-- `20261219000000_add_set_versions` created: UPDATE is refused, and DELETE is
-- refused unless it is the cascade from deleting the set or the workspace.
CREATE TRIGGER "set_version_effects_immutable"
  BEFORE UPDATE OR DELETE ON "set_version_effects"
  FOR EACH ROW EXECUTE FUNCTION "reject_set_version_mutation"();
