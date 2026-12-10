-- Additive only: a library record per completed character-training job.
CREATE TABLE "FilmTrainedCharacter" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "trainingJobId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "triggerToken" TEXT NOT NULL,
  "runId" TEXT NOT NULL,
  "checkpointStep" INTEGER,
  "portraitImageId" TEXT,
  "endpointUrl" TEXT,
  "artifactId" TEXT,
  "artifactSha256" TEXT,
  "deployedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "FilmTrainedCharacter_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "FilmTrainedCharacter_sha_check" CHECK ("artifactSha256" IS NULL OR "artifactSha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "FilmTrainedCharacter_endpoint_check" CHECK ("endpointUrl" IS NULL OR "endpointUrl" LIKE 'https://%')
);
CREATE UNIQUE INDEX "FilmTrainedCharacter_trainingJobId_key" ON "FilmTrainedCharacter"("trainingJobId");
CREATE UNIQUE INDEX "FilmTrainedCharacter_triggerToken_key" ON "FilmTrainedCharacter"("triggerToken");
CREATE INDEX "FilmTrainedCharacter_userId_createdAt_idx" ON "FilmTrainedCharacter"("userId", "createdAt");
