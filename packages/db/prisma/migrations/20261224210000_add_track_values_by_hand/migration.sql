-- A tempo, a key and a first beat the DJ sets by hand — ADR-0019.

-- AlterTable
--
-- Beside "bpm" and "keySignature", not in place of them. Those two go on
-- holding what an import last said, and a value here is the one that counts
-- while there is one. So an import can write what it likes and never reach a
-- value the DJ set, which holds for the API code from before this migration
-- too: it does not know these columns, and goes on running with them there.
--
-- Nullable, with no default and no backfill: nothing in the library has been
-- set by hand yet. Adding them rewrites no row.
ALTER TABLE "tracks" ADD COLUMN     "bpmByHand" DECIMAL(6,2),
ADD COLUMN     "firstBeatSeconds" DECIMAL(8,3),
ADD COLUMN     "keySignatureByHand" TEXT;

-- Plan §7.4's check constraints, which Prisma cannot express. The contract
-- refuses all three before they reach a row; these are for every other writer.
--
-- A check that comes out null passes, so none of them says anything about a
-- value that is not set.
ALTER TABLE "tracks"
  ADD CONSTRAINT "tracks_bpm_by_hand_range" CHECK ("bpmByHand" BETWEEN 40 AND 250);

ALTER TABLE "tracks"
  ADD CONSTRAINT "tracks_key_by_hand_camelot"
  CHECK ("keySignatureByHand" ~ '^([1-9]|1[0-2])[AB]$');

-- No upper bound, as for effects and trims: that is the contract's to widen.
-- Nor anything about the track's length, which is a whole number of seconds or
-- missing.
ALTER TABLE "tracks"
  ADD CONSTRAINT "tracks_first_beat_not_negative" CHECK ("firstBeatSeconds" >= 0);
