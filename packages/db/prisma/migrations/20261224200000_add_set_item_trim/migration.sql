-- In and out points on set items — ADR-0018. Where one occurrence of a track
-- starts and stops playing, in seconds from the start of that track's audio.

-- AlterTable
--
-- Nullable, with no default and no backfill. Null is an end left where the
-- audio has it, so every item already in a set goes on playing whole.
ALTER TABLE "set_items" ADD COLUMN     "inSeconds" DECIMAL(8,3),
ADD COLUMN     "outSeconds" DECIMAL(8,3);

-- AlterTable
--
-- What a published version copies them into. Null in the versions already
-- there, and true of them: nothing could be trimmed when they were published.
-- Adding the columns rewrites no row, so the trigger that refuses updates to a
-- snapshot has nothing to refuse.
ALTER TABLE "set_version_items" ADD COLUMN     "inSeconds" DECIMAL(8,3),
ADD COLUMN     "outSeconds" DECIMAL(8,3);

-- Plan §7.4's check constraints, which Prisma cannot express. The contract
-- refuses all three before they reach a row; these are for every other writer.
--
-- A check that comes out null passes, so none of them says anything about an
-- end that is not trimmed. No upper bound, as for effects: that is the
-- contract's to widen. Nor anything about the track's length, which is a whole
-- number of seconds or missing.
ALTER TABLE "set_items"
  ADD CONSTRAINT "set_items_in_not_negative" CHECK ("inSeconds" >= 0);

ALTER TABLE "set_items"
  ADD CONSTRAINT "set_items_out_positive" CHECK ("outSeconds" > 0);

ALTER TABLE "set_items"
  ADD CONSTRAINT "set_items_out_after_in" CHECK ("outSeconds" > "inSeconds");
