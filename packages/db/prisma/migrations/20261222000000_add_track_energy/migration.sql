-- The DJ's own energy rating for a track, 1 (lowest) to 5 (peak).
--
-- Nullable rather than defaulted: "not rated" is a state every existing row
-- is in, and a default of 3 would put a rating on the whole library that
-- nobody gave. The scorer and the set's energy curve both treat null as
-- unknown, not as low.
ALTER TABLE "tracks" ADD COLUMN "energy" SMALLINT;

-- Plan §7.4: "energy within scale". The contract validates the same range at
-- the boundary; this is for every writer that is not the HTTP API.
ALTER TABLE "tracks"
  ADD CONSTRAINT "tracks_energy_range" CHECK ("energy" IS NULL OR "energy" BETWEEN 1 AND 5);
