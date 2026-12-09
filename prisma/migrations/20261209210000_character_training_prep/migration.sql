ALTER TABLE "FilmCharacterTrainingJob"
  ADD COLUMN "prepStatus" TEXT NOT NULL DEFAULT 'idle',
  ADD COLUMN "prepPhase" TEXT NOT NULL DEFAULT 'idle',
  ADD COLUMN "prepProgress" INTEGER NOT NULL DEFAULT 0 CHECK ("prepProgress" >= 0 AND "prepProgress" <= 100),
  ADD COLUMN "prepError" TEXT,
  ADD COLUMN "prepMaxViews" INTEGER NOT NULL DEFAULT 0 CHECK ("prepMaxViews" >= 0 AND "prepMaxViews" <= 3),
  ADD COLUMN "prepLeaseUntil" TIMESTAMP(3);

ALTER TABLE "FilmCharacterTrainingImage"
  ADD COLUMN "variant" TEXT;
