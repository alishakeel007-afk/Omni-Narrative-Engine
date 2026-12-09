CREATE TABLE "FilmCharacterTrainingJob" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "characterId" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "runId" TEXT NOT NULL,
  "triggerToken" TEXT NOT NULL,
  "trainer" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "phase" TEXT NOT NULL DEFAULT 'upload',
  "progress" INTEGER NOT NULL DEFAULT 0 CHECK ("progress" >= 0 AND "progress" <= 100),
  "currentStep" INTEGER,
  "totalSteps" INTEGER,
  "etaSeconds" INTEGER CHECK ("etaSeconds" IS NULL OR "etaSeconds" >= 0),
  "costEstimate" JSONB,
  "error" TEXT,
  "result" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FilmCharacterTrainingJob_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "FilmCharacterTrainingJob_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "FilmWorkspace"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "FilmCharacterTrainingImage" (
  "id" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "sourceImageId" TEXT,
  "requestId" TEXT,
  "ordinal" INTEGER NOT NULL,
  "objectPath" TEXT NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'uploaded',
  "imageStatus" TEXT NOT NULL DEFAULT 'complete',
  "imageError" TEXT,
  "angle" TEXT,
  "caption" TEXT,
  "captionStatus" TEXT NOT NULL DEFAULT 'ready',
  "captionError" TEXT,
  "preprocessStatus" TEXT NOT NULL DEFAULT 'not_requested',
  "preprocessError" TEXT,
  "reviewStatus" TEXT NOT NULL DEFAULT 'accepted',
  "width" INTEGER NOT NULL,
  "height" INTEGER NOT NULL,
  "sha256" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FilmCharacterTrainingImage_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "FilmCharacterTrainingImage_jobId_fkey"
    FOREIGN KEY ("jobId") REFERENCES "FilmCharacterTrainingJob"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "FilmCharacterTrainingImage_sourceImageId_fkey"
    FOREIGN KEY ("sourceImageId") REFERENCES "FilmCharacterTrainingImage"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "FilmCharacterTrainingJob_runId_key" ON "FilmCharacterTrainingJob"("runId");
CREATE UNIQUE INDEX "FilmCharacterTrainingJob_triggerToken_key" ON "FilmCharacterTrainingJob"("triggerToken");
CREATE UNIQUE INDEX "FilmCharacterTrainingJob_workspaceId_requestId_key" ON "FilmCharacterTrainingJob"("workspaceId", "requestId");
CREATE INDEX "FilmCharacterTrainingJob_userId_workspaceId_characterId_createdAt_idx" ON "FilmCharacterTrainingJob"("userId", "workspaceId", "characterId", "createdAt");
CREATE INDEX "FilmCharacterTrainingJob_userId_status_updatedAt_idx" ON "FilmCharacterTrainingJob"("userId", "status", "updatedAt");
CREATE UNIQUE INDEX "FilmCharacterTrainingImage_requestId_key" ON "FilmCharacterTrainingImage"("requestId");
CREATE UNIQUE INDEX "FilmCharacterTrainingImage_objectPath_key" ON "FilmCharacterTrainingImage"("objectPath");
CREATE UNIQUE INDEX "FilmCharacterTrainingImage_jobId_ordinal_key" ON "FilmCharacterTrainingImage"("jobId", "ordinal");
CREATE INDEX "FilmCharacterTrainingImage_jobId_reviewStatus_ordinal_idx" ON "FilmCharacterTrainingImage"("jobId", "reviewStatus", "ordinal");
CREATE INDEX "FilmCharacterTrainingImage_sourceImageId_idx" ON "FilmCharacterTrainingImage"("sourceImageId");
