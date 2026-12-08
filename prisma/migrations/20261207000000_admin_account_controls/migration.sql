CREATE TABLE "FilmAccountPolicy" (
  "userId" TEXT PRIMARY KEY,
  "blocked" BOOLEAN NOT NULL DEFAULT false,
  "deletedAt" TIMESTAMP(3),
  "dailyVideos" INTEGER CHECK ("dailyVideos" >= 0),
  "dailyImages" INTEGER CHECK ("dailyImages" >= 0),
  "dailyStories" INTEGER CHECK ("dailyStories" >= 0),
  "maxProjects" INTEGER CHECK ("maxProjects" >= 0),
  "version" INTEGER NOT NULL DEFAULT 0,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "FilmAccountUsage" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "requestKey" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "FilmAccountUsage_userId_kind_requestKey_key" ON "FilmAccountUsage"("userId", "kind", "requestKey");
CREATE INDEX "FilmAccountUsage_userId_kind_createdAt_idx" ON "FilmAccountUsage"("userId", "kind", "createdAt");
CREATE INDEX "FilmSceneJob_userId_kind_createdAt_idx" ON "FilmSceneJob"("userId", "kind", "createdAt");
CREATE TABLE "FilmAdminAudit" (
  "id" TEXT PRIMARY KEY,
  "actorId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "details" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "FilmAdminAudit_userId_createdAt_idx" ON "FilmAdminAudit"("userId", "createdAt");
ALTER TABLE "FilmAccountPolicy" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FilmAccountUsage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FilmAdminAudit" ENABLE ROW LEVEL SECURITY;
