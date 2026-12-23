-- What Serato stores inside a track's audio file (ADR-0010 §2): whether the
-- file carries an analysis, its beat grid, and its hot cues. Filled in by the
-- Serato import for tracks with a local file.

-- CreateEnum
CREATE TYPE "audio_analysis_status" AS ENUM ('ANALYSED', 'NOT_ANALYSED', 'UNSUPPORTED', 'UNREADABLE');

-- CreateEnum
CREATE TYPE "marker_type" AS ENUM ('HOT_CUE');

-- CreateTable
CREATE TABLE "audio_analyses" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "trackId" UUID NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'serato',
    "status" "audio_analysis_status" NOT NULL,
    "container" TEXT,
    "sourceVersion" TEXT,
    "unparsed" TEXT[],
    "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "audio_analyses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "beat_grid_markers" (
    "id" UUID NOT NULL,
    "analysisId" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "positionMs" DOUBLE PRECISION NOT NULL,
    "bpm" DOUBLE PRECISION NOT NULL,
    "beatsUntilNext" INTEGER,

    CONSTRAINT "beat_grid_markers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "markers" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "trackId" UUID NOT NULL,
    "type" "marker_type" NOT NULL DEFAULT 'HOT_CUE',
    "source" TEXT NOT NULL DEFAULT 'serato',
    "slot" INTEGER NOT NULL,
    "positionMs" INTEGER NOT NULL,
    "bar" INTEGER,
    "beat" INTEGER,
    "beatFraction" DOUBLE PRECISION,
    "label" TEXT,
    "color" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "markers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "audio_analyses_workspaceId_idx" ON "audio_analyses"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "audio_analyses_trackId_source_key" ON "audio_analyses"("trackId", "source");

-- CreateIndex
CREATE UNIQUE INDEX "beat_grid_markers_analysisId_sequence_key" ON "beat_grid_markers"("analysisId", "sequence");

-- CreateIndex
CREATE INDEX "markers_workspaceId_trackId_idx" ON "markers"("workspaceId", "trackId");

-- CreateIndex
CREATE UNIQUE INDEX "markers_trackId_source_type_slot_key" ON "markers"("trackId", "source", "type", "slot");

-- AddForeignKey
ALTER TABLE "audio_analyses" ADD CONSTRAINT "audio_analyses_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audio_analyses" ADD CONSTRAINT "audio_analyses_trackId_fkey" FOREIGN KEY ("trackId") REFERENCES "tracks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "beat_grid_markers" ADD CONSTRAINT "beat_grid_markers_analysisId_fkey" FOREIGN KEY ("analysisId") REFERENCES "audio_analyses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "markers" ADD CONSTRAINT "markers_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "markers" ADD CONSTRAINT "markers_trackId_fkey" FOREIGN KEY ("trackId") REFERENCES "tracks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Plan §7.4's check constraints, which Prisma cannot express. The parser
-- refuses all of these before they reach a row; the constraints are for every
-- writer that is not the import.

-- "BPM > 0". A section with a tempo of zero has no beats to place.
ALTER TABLE "beat_grid_markers"
  ADD CONSTRAINT "beat_grid_markers_bpm_positive" CHECK ("bpm" > 0);

ALTER TABLE "beat_grid_markers"
  ADD CONSTRAINT "beat_grid_markers_beats_positive" CHECK ("beatsUntilNext" IS NULL OR "beatsUntilNext" > 0);

-- No floor on a grid marker's position: nothing says a grid's first anchor
-- cannot sit before the audio starts, and refusing one would fail the import
-- of that whole track.

-- "marker time >= 0".
ALTER TABLE "markers"
  ADD CONSTRAINT "markers_position_not_negative" CHECK ("positionMs" >= 0);

ALTER TABLE "markers"
  ADD CONSTRAINT "markers_slot_not_negative" CHECK ("slot" >= 0);

-- A musical position is all three parts or none: a bar with no beat is not a
-- position. `bar` has no floor — a cue ahead of the grid's first marker is in
-- bar 0 or below.
ALTER TABLE "markers"
  ADD CONSTRAINT "markers_musical_position_whole" CHECK (
    ("bar" IS NULL AND "beat" IS NULL AND "beatFraction" IS NULL)
    OR ("bar" IS NOT NULL AND "beat" IS NOT NULL AND "beatFraction" IS NOT NULL
        AND "beat" >= 1 AND "beatFraction" >= 0 AND "beatFraction" < 1)
  );

ALTER TABLE "markers"
  ADD CONSTRAINT "markers_color_format" CHECK ("color" IS NULL OR "color" ~ '^#[0-9a-f]{6}$');
