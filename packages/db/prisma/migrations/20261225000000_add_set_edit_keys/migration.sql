-- The keys of the lists of edits that were applied to a set — ADR-0020 §8. A
-- list that is sent again because its answer was lost is told from a new one
-- by its key, and is answered without being applied twice.
--
-- One new table. No table that is there is changed but for the foreign key
-- that refers to "sets", and no row is read or written.
--
-- Rows are dropped by the API when they are more than a day old, which is what
-- the index is for. Deleting a set takes its keys along.

-- CreateTable
CREATE TABLE "set_edit_keys" (
    "setId" UUID NOT NULL,
    "key" UUID NOT NULL,
    "answer" JSON NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "set_edit_keys_pkey" PRIMARY KEY ("setId","key")
);

-- CreateIndex
CREATE INDEX "set_edit_keys_createdAt_idx" ON "set_edit_keys"("createdAt");

-- AddForeignKey
ALTER TABLE "set_edit_keys" ADD CONSTRAINT "set_edit_keys_setId_fkey" FOREIGN KEY ("setId") REFERENCES "sets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
