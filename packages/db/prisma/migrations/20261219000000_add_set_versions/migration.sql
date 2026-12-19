-- Published set snapshots — plan §10.4, §26: "publishing creates an immutable
-- snapshot". Three tables: the version header (with its algorithm-versioned
-- validation, §10.5), the ordered items with the track metadata they were
-- published with, and the transition chosen between each adjacent pair.

-- CreateTable
CREATE TABLE "set_versions" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "setId" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "setRevision" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "targetBpm" DECIMAL(6,2),
    "targetKey" TEXT,
    "validationAlgorithm" INTEGER NOT NULL,
    "validationIssues" JSONB NOT NULL,
    "contentHash" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "set_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "set_version_items" (
    "id" UUID NOT NULL,
    "setVersionId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "trackId" UUID NOT NULL,
    "notes" TEXT,
    "title" TEXT NOT NULL,
    "artist" TEXT NOT NULL,
    "album" TEXT,
    "genre" TEXT,
    "bpm" DECIMAL(6,2),
    "keySignature" TEXT,
    "durationSeconds" INTEGER,
    "source" TEXT,

    CONSTRAINT "set_version_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "set_version_transitions" (
    "id" UUID NOT NULL,
    "setVersionId" UUID NOT NULL,
    "fromPosition" INTEGER NOT NULL,
    "transitionId" UUID NOT NULL,
    "technique" TEXT NOT NULL,
    "bars" INTEGER,
    "notes" TEXT,
    "score" DECIMAL(4,3),
    "scoreAlgorithm" INTEGER,

    CONSTRAINT "set_version_transitions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "set_versions_workspaceId_setId_number_idx" ON "set_versions"("workspaceId", "setId", "number" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "set_versions_setId_number_key" ON "set_versions"("setId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "set_version_items_setVersionId_position_key" ON "set_version_items"("setVersionId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "set_version_transitions_setVersionId_fromPosition_key" ON "set_version_transitions"("setVersionId", "fromPosition");

-- AddForeignKey
ALTER TABLE "set_versions" ADD CONSTRAINT "set_versions_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "set_versions" ADD CONSTRAINT "set_versions_setId_fkey" FOREIGN KEY ("setId") REFERENCES "sets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "set_version_items" ADD CONSTRAINT "set_version_items_setVersionId_fkey" FOREIGN KEY ("setVersionId") REFERENCES "set_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "set_version_transitions" ADD CONSTRAINT "set_version_transitions_setVersionId_fkey" FOREIGN KEY ("setVersionId") REFERENCES "set_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Immutability, enforced here rather than only by the repository having no
-- update method: a snapshot is the plan that was played, and nothing —
-- `prisma.setVersion.update`, a stray migration, psql — may rewrite it.
--
-- UPDATE is refused outright. DELETE is refused when issued directly against a
-- snapshot table, and allowed only as a cascade from deleting the set or the
-- workspace that owns it: that is the one way a snapshot is meant to disappear.
-- A cascade runs inside Postgres's referential-integrity trigger, so this
-- function sees a trigger depth above one; a direct DELETE sees exactly one.
--
-- TRUNCATE is not guarded. It is an administrative reset (the integration
-- harness uses it between tests), never something application code issues.
CREATE FUNCTION "reject_set_version_mutation"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Published set snapshots are immutable: % on % refused', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

CREATE TRIGGER "set_versions_immutable"
  BEFORE UPDATE OR DELETE ON "set_versions"
  FOR EACH ROW EXECUTE FUNCTION "reject_set_version_mutation"();

CREATE TRIGGER "set_version_items_immutable"
  BEFORE UPDATE OR DELETE ON "set_version_items"
  FOR EACH ROW EXECUTE FUNCTION "reject_set_version_mutation"();

CREATE TRIGGER "set_version_transitions_immutable"
  BEFORE UPDATE OR DELETE ON "set_version_transitions"
  FOR EACH ROW EXECUTE FUNCTION "reject_set_version_mutation"();
